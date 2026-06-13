/**
 * OTLP Response Helpers
 * 
 * Generates appropriate OTLP responses in JSON or protobuf format.
 */

import type { PayloadType } from '../types';
import { CONTENT_TYPES } from './parsing';

// Lazy-load protobuf definitions to handle ESM/CJS interop in different environments
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let proto: any = null;

async function getProto() {
  if (!proto) {
    // Dynamic import handles both ESM and CJS module formats
    const module = await import('@opentelemetry/otlp-transformer/build/esm/generated/root.js');
    // Handle both default export and module.exports patterns
    const root = module.default || module;
    proto = root.opentelemetry.proto;
  }
  return proto;
}

/**
 * Get the protobuf response type for the given endpoint type
 */
async function getResponseType(endpointType: PayloadType) {
  const p = await getProto();
  switch (endpointType) {
    case 'traces':
      return p.collector.trace.v1.ExportTraceServiceResponse;
    case 'logs':
      return p.collector.logs.v1.ExportLogsServiceResponse;
    case 'metrics':
      return p.collector.metrics.v1.ExportMetricsServiceResponse;
  }
}

/**
 * Create a JSON error response
 */
export function jsonErrorResponse(message: string, status: number): Response {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': CONTENT_TYPES.JSON },
  });
}

/**
 * Create a success response in the appropriate format (JSON or protobuf)
 */
export async function successResponse(useProtobuf: boolean, endpointType: PayloadType): Promise<Response> {
  if (useProtobuf) {
    const ResponseType = await getResponseType(endpointType);
    const message = ResponseType.create({});
    const bytes = ResponseType.encode(message).finish();
    return new Response(bytes, {
      status: 200,
      headers: { 'Content-Type': CONTENT_TYPES.PROTOBUF },
    });
  }
  return new Response(JSON.stringify({}), {
    status: 200,
    headers: { 'Content-Type': CONTENT_TYPES.JSON },
  });
}
