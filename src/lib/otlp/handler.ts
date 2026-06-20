/**
 * OTLP Request Handler
 *
 * Shared handler for all OTLP endpoints (traces, logs, metrics).
 * Handles validation, parsing, persistence to the PayloadStore DO, and the
 * OTLP success/error response.
 */

import type { PayloadType, OtlpContentType } from '../types';
import { buildMetadata, generatePayloadId, bytesToBase64 } from '../payload';
import { storePayload } from '../store';
import type { StoredRow } from '../payload-store';
import {
  validatePayload,
  parseRequestBody,
  parseContentType,
  acceptsProtobuf,
  jsonErrorResponse,
  successResponse,
  CONTENT_TYPES,
} from './index';

/**
 * Handle an OTLP request for any endpoint type.
 */
export async function handleOtlpRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  endpointType: PayloadType,
): Promise<Response> {
  // Validate Content-Type
  const contentType = parseContentType(request.headers.get('Content-Type'));
  if (contentType !== CONTENT_TYPES.JSON && contentType !== CONTENT_TYPES.PROTOBUF) {
    return jsonErrorResponse('Unsupported Content-Type', 415);
  }

  // Parse the body (decoded payload + raw decompressed bytes).
  //
  // NOTE: This logger intentionally does NOT reject payloads that fail to
  // parse or validate. The whole point is to capture exactly what an exporter
  // sent — rejecting with a 4xx hides the payload and (for retrying exporters)
  // just produces a delivery-error loop. Instead we record the parse/validation
  // error on the stored row, surface it in the UI/API, and still return 200.
  const { payload, raw, error: parseError } = await parseRequestBody(request, contentType, endpointType);

  // Validate the decoded payload (skipped if it could not be decoded at all).
  let validationError: string | undefined = parseError;
  if (!parseError) {
    const validationResult = validatePayload(payload, endpointType);
    if (!validationResult.valid) {
      validationError = validationResult.error || 'Invalid payload';
    }
  }

  // Build metadata and log (core observability behaviour, independent of storage)
  const id = generatePayloadId();
  const receivedAt = new Date().toISOString();
  const size = raw ? raw.byteLength : 0;
  const metadata = buildMetadata(payload, endpointType, id, receivedAt, size, validationError);
  // Compact ingest log. Do NOT log the full decoded `payload`: it can be many MB,
  // which exceeds the Workers per-log-line size limit and gets dropped entirely —
  // making the whole ingest path invisible in observability. Log a summary plus a
  // short preview (first 500 chars, taken from the raw bytes so we never stringify
  // a multi-MB payload just to truncate it).
  const preview = raw ? new TextDecoder().decode(raw.subarray(0, 500)) : '';
  console.log(
    JSON.stringify({
      msg: 'otlp-ingest',
      id,
      type: endpointType,
      bytes: size,
      itemCount: metadata.itemCount,
      serviceName: metadata.serviceName ?? null,
      validationError: validationError ?? null,
      preview,
    }),
  );

  // Persist to the Durable Object. Storage failure must not fail the OTLP request.
  if (env.PAYLOAD_STORE && raw) {
    const row: StoredRow = {
      ...metadata,
      serviceName: metadata.serviceName ?? '',
      contentType: contentType as OtlpContentType,
      payloadB64: bytesToBase64(raw),
      validationError,
    };
    const storePromise = storePayload(env, row).catch((e) => {
      // Surface storage failures compactly. A large payload can exceed the
      // Worker→Durable Object RPC argument limit (and/or the DO SQLite per-value
      // limit), in which case `put(row)` rejects here. Previously this logged the
      // raw error object, which could be dropped/lost; log a small structured line
      // including sizes so the failure is visible alongside the 200 response.
      console.error(
        JSON.stringify({
          msg: 'otlp-store-failed',
          id,
          type: endpointType,
          bytes: size,
          b64Bytes: row.payloadB64.length,
          error: e instanceof Error ? `${e.name}: ${e.message}` : String(e),
        }),
      );
    });
    if (ctx?.waitUntil) {
      ctx.waitUntil(storePromise);
    } else {
      await storePromise;
    }
  }

  // OTLP success response
  return await successResponse(acceptsProtobuf(request), endpointType);
}
