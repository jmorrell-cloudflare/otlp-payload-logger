/**
 * Protobuf encoding helpers for tests
 * Uses the protobuf definitions from @opentelemetry/otlp-transformer
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const root = require('@opentelemetry/otlp-transformer/build/esm/generated/root.js');

// Get the protobuf types from the root namespace
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const proto = (root as any).opentelemetry.proto;

export const ExportTraceServiceRequest = proto.collector.trace.v1.ExportTraceServiceRequest;
export const ExportLogsServiceRequest = proto.collector.logs.v1.ExportLogsServiceRequest;
export const ExportMetricsServiceRequest = proto.collector.metrics.v1.ExportMetricsServiceRequest;

/**
 * Encode a trace payload to protobuf bytes
 */
export function encodeTracePayload(payload: unknown): Uint8Array {
  const message = ExportTraceServiceRequest.fromObject(payload);
  return ExportTraceServiceRequest.encode(message).finish();
}

/**
 * Encode a logs payload to protobuf bytes
 */
export function encodeLogsPayload(payload: unknown): Uint8Array {
  const message = ExportLogsServiceRequest.fromObject(payload);
  return ExportLogsServiceRequest.encode(message).finish();
}

/**
 * Encode a metrics payload to protobuf bytes
 */
export function encodeMetricsPayload(payload: unknown): Uint8Array {
  const message = ExportMetricsServiceRequest.fromObject(payload);
  return ExportMetricsServiceRequest.encode(message).finish();
}

/**
 * Decode a trace payload from protobuf bytes
 */
export function decodeTracePayload(bytes: Uint8Array): unknown {
  const message = ExportTraceServiceRequest.decode(bytes);
  return ExportTraceServiceRequest.toObject(message);
}

/**
 * Decode a logs payload from protobuf bytes
 */
export function decodeLogsPayload(bytes: Uint8Array): unknown {
  const message = ExportLogsServiceRequest.decode(bytes);
  return ExportLogsServiceRequest.toObject(message);
}

/**
 * Decode a metrics payload from protobuf bytes
 */
export function decodeMetricsPayload(bytes: Uint8Array): unknown {
  const message = ExportMetricsServiceRequest.decode(bytes);
  return ExportMetricsServiceRequest.toObject(message);
}

/**
 * Verify a trace payload structure
 */
export function verifyTracePayload(payload: unknown): string | null {
  return ExportTraceServiceRequest.verify(payload);
}

/**
 * Verify a logs payload structure
 */
export function verifyLogsPayload(payload: unknown): string | null {
  return ExportLogsServiceRequest.verify(payload);
}

/**
 * Verify a metrics payload structure
 */
export function verifyMetricsPayload(payload: unknown): string | null {
  return ExportMetricsServiceRequest.verify(payload);
}
