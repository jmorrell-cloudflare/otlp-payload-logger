/**
 * OTLP Request Parsing
 * 
 * Handles parsing of OTLP requests in both JSON and protobuf formats,
 * including decompression of gzip/deflate encoded bodies.
 */

import type { PayloadType } from '../types';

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
 * Get the protobuf request type for the given endpoint type
 */
async function getRequestType(endpointType: PayloadType) {
  const p = await getProto();
  switch (endpointType) {
    case 'traces':
      return p.collector.trace.v1.ExportTraceServiceRequest;
    case 'logs':
      return p.collector.logs.v1.ExportLogsServiceRequest;
    case 'metrics':
      return p.collector.metrics.v1.ExportMetricsServiceRequest;
  }
}

// Content-Type constants
export const CONTENT_TYPES = {
  JSON: 'application/json',
  PROTOBUF: 'application/x-protobuf',
} as const;

// Supported Content-Encoding values
const SUPPORTED_ENCODINGS = ['gzip', 'deflate'] as const;
type SupportedEncoding = (typeof SUPPORTED_ENCODINGS)[number];

function isSupportedEncoding(encoding: string): encoding is SupportedEncoding {
  return SUPPORTED_ENCODINGS.includes(encoding as SupportedEncoding);
}

/**
 * Parse the Content-Type header, extracting the media type without parameters
 */
export function parseContentType(header: string | null): string | null {
  if (!header) return null;
  return header.split(';')[0].trim().toLowerCase();
}

/**
 * Check if the request accepts protobuf responses
 */
export function acceptsProtobuf(request: Request): boolean {
  const accept = request.headers.get('Accept');
  return accept === CONTENT_TYPES.PROTOBUF;
}

/**
 * Decompresses the request body if Content-Encoding header indicates compression.
 * Supports gzip and deflate encodings using the standard Web API DecompressionStream.
 */
async function decompressBody(request: Request): Promise<{ data: ArrayBuffer; error?: string }> {
  const encoding = request.headers.get('Content-Encoding')?.toLowerCase();

  // No compression - return body as-is
  if (!encoding) {
    return { data: await request.arrayBuffer() };
  }

  // Unsupported encoding
  if (!isSupportedEncoding(encoding)) {
    return {
      data: new ArrayBuffer(0),
      error: `Unsupported Content-Encoding: ${encoding}. Supported: gzip, deflate`,
    };
  }

  // No body to decompress
  if (!request.body) {
    return { data: new ArrayBuffer(0) };
  }

  try {
    // Pipe explicitly (instead of pipeThrough) so the pipe's rejection on
    // corrupt/truncated input is observed here rather than surfacing as an
    // unhandled promise rejection. The failure is reported via the read below.
    const ds = new DecompressionStream(encoding);
    const pipe = request.body.pipeTo(ds.writable).catch(() => {});
    const data = await new Response(ds.readable).arrayBuffer();
    await pipe;
    return { data };
  } catch (e) {
    return {
      data: new ArrayBuffer(0),
      error: `Failed to decompress ${encoding} body: ${e}`,
    };
  }
}

/**
 * Decode raw OTLP bytes (JSON or protobuf) into a plain JS object.
 *
 * Shared by the ingest path (parseRequestBody) and the read path (recreating a
 * payload stored in the data catalog from its raw base64 bytes).
 */
export async function decodePayload(
  bytes: Uint8Array,
  contentType: string,
  endpointType: PayloadType,
): Promise<{ payload: unknown; error?: string }> {
  if (contentType === CONTENT_TYPES.PROTOBUF) {
    const RequestType = await getRequestType(endpointType);
    try {
      const message = RequestType.decode(bytes);
      return { payload: RequestType.toObject(message) };
    } catch {
      return { payload: null, error: 'Invalid protobuf payload' };
    }
  }

  // JSON
  const text = new TextDecoder().decode(bytes);
  if (!text || text.trim() === '') {
    return { payload: null, error: 'Empty body' };
  }

  try {
    return { payload: JSON.parse(text) };
  } catch (e) {
    console.log({ message: `Invalid JSON: ${e}`, text });
    return { payload: null, error: `Invalid JSON: ${e}` };
  }
}

/**
 * Parse the request body, handling both JSON and protobuf formats.
 *
 * Returns both the decoded `payload` (for validation / metadata / display) and
 * the `raw` decompressed bytes (persisted base64-encoded so the original
 * payload can be recreated exactly).
 */
export async function parseRequestBody(
  request: Request,
  contentType: string,
  endpointType: PayloadType,
): Promise<{ payload: unknown; raw?: Uint8Array; error?: string }> {
  try {
    // Decompress the body if Content-Encoding is set
    const { data, error: decompressError } = await decompressBody(request);
    if (decompressError) {
      return { payload: null, error: decompressError };
    }

    // Always surface the raw (decompressed) bytes, even when decoding fails, so
    // the caller can persist and inspect exactly what was sent.
    const bytes = new Uint8Array(data);
    const { payload, error: decodeError } = await decodePayload(bytes, contentType, endpointType);
    if (decodeError) {
      return { payload: null, raw: bytes, error: decodeError };
    }

    return { payload, raw: bytes };
  } catch (e) {
    return { payload: null, error: `Failed to parse body: ${e}` };
  }
}
