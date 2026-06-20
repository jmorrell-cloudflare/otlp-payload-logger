/**
 * Shared payload helpers: id generation, base64, metadata extraction.
 *
 * Framework-agnostic and binding-free so they can be used from the Worker
 * request handler and from views.
 */

import type {
  PayloadType,
  PayloadMetadata,
  OtlpAttribute,
  TracePayload,
  LogsPayload,
  MetricsPayload,
  OtlpPayload,
} from './types';

/** Generate a unique payload ID. */
export function generatePayloadId(): string {
  return crypto.randomUUID();
}

/** Encode raw bytes to a base64 string (chunked to avoid arg-length limits). */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/** Decode a base64 string back into raw bytes. */
export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Extract service name from OTLP resource attributes. */
function extractServiceName(attributes?: OtlpAttribute[]): string | undefined {
  if (!attributes) return undefined;
  const serviceNameAttr = attributes.find((attr) => attr.key === 'service.name');
  return serviceNameAttr?.value?.stringValue;
}

function countTraceItems(payload: TracePayload): number {
  let count = 0;
  for (const rs of payload.resourceSpans ?? []) {
    for (const ss of rs.scopeSpans ?? []) {
      count += ss.spans?.length ?? 0;
    }
  }
  return count;
}

function countLogItems(payload: LogsPayload): number {
  let count = 0;
  for (const rl of payload.resourceLogs ?? []) {
    for (const sl of rl.scopeLogs ?? []) {
      count += sl.logRecords?.length ?? 0;
    }
  }
  return count;
}

function countMetricItems(payload: MetricsPayload): number {
  let count = 0;
  for (const rm of payload.resourceMetrics ?? []) {
    for (const sm of rm.scopeMetrics ?? []) {
      count += sm.metrics?.length ?? 0;
    }
  }
  return count;
}

function extractServiceNameFromPayload(payload: OtlpPayload, type: PayloadType): string | undefined {
  switch (type) {
    case 'traces':
      return extractServiceName((payload as TracePayload).resourceSpans?.[0]?.resource?.attributes);
    case 'logs':
      return extractServiceName((payload as LogsPayload).resourceLogs?.[0]?.resource?.attributes);
    case 'metrics':
      return extractServiceName((payload as MetricsPayload).resourceMetrics?.[0]?.resource?.attributes);
  }
}

function countItems(payload: OtlpPayload, type: PayloadType): number {
  switch (type) {
    case 'traces':
      return countTraceItems(payload as TracePayload);
    case 'logs':
      return countLogItems(payload as LogsPayload);
    case 'metrics':
      return countMetricItems(payload as MetricsPayload);
  }
}

/** Build metadata for a decoded payload. */
export function buildMetadata(
  payload: unknown,
  type: PayloadType,
  id: string,
  receivedAt: string,
  size: number,
  validationError?: string,
): PayloadMetadata {
  // Payloads that failed to parse (malformed JSON, bad protobuf, empty body,
  // decompression errors) arrive here as `null` or a non-object. Guard against
  // that so metadata extraction never throws — the request should still succeed
  // (200) with the error recorded in `validationError`.
  const isObject = typeof payload === 'object' && payload !== null;
  const otlpPayload = payload as OtlpPayload;
  return {
    id,
    type,
    receivedAt,
    size,
    serviceName: isObject ? extractServiceNameFromPayload(otlpPayload, type) : undefined,
    itemCount: isObject ? countItems(otlpPayload, type) : 0,
    validationError,
  };
}
