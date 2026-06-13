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
  console.log(JSON.stringify({ error: validationError ?? null, payload, metadata }));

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
      console.error('Failed to store payload:', e);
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
