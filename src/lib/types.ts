/**
 * Shared types for OTLP Payload Logger
 */

/** OTLP payload types */
export type PayloadType = 'traces' | 'logs' | 'metrics';

/** Wire format of the original OTLP request body */
export type OtlpContentType = 'application/json' | 'application/x-protobuf';

/** Metadata stored alongside each payload */
export interface PayloadMetadata {
  /** Unique identifier for this payload */
  id: string;
  /** Type of OTLP payload */
  type: PayloadType;
  /** ISO timestamp when the payload was received */
  receivedAt: string;
  /** Size of the original (decompressed) request body in bytes */
  size: number;
  /** Service name extracted from resource attributes (if available) */
  serviceName?: string;
  /** Count of items (spans for traces, log records for logs, metrics for metrics) */
  itemCount: number;
  /**
   * Parse or validation error, if the received payload failed to decode or did
   * not conform to the OTLP shape this logger expects. Undefined when the
   * payload was accepted cleanly. The payload is stored regardless.
   */
  validationError?: string;
}

/** Full payload including the decoded OTLP data (used by the detail UI) */
export interface StoredPayload extends PayloadMetadata {
  /** The decoded OTLP payload (parsed JSON / decoded protobuf object) */
  payload: unknown;
}

/** List entry - just metadata without the full payload */
export type PayloadListEntry = PayloadMetadata;

/**
 * OTLP Resource Attributes structure
 * Used to extract service name
 */
export interface OtlpAttribute {
  key: string;
  value: {
    stringValue?: string;
    intValue?: string | number;
    doubleValue?: number;
    boolValue?: boolean;
    arrayValue?: { values: unknown[] };
    kvlistValue?: { values: OtlpAttribute[] };
    bytesValue?: string;
  };
}

export interface OtlpResource {
  attributes?: OtlpAttribute[];
}

/** Trace payload structure (simplified) */
export interface TracePayload {
  resourceSpans?: Array<{
    resource?: OtlpResource;
    scopeSpans?: Array<{
      spans?: unknown[];
    }>;
  }>;
}

/** Logs payload structure (simplified) */
export interface LogsPayload {
  resourceLogs?: Array<{
    resource?: OtlpResource;
    scopeLogs?: Array<{
      logRecords?: unknown[];
    }>;
  }>;
}

/** Metrics payload structure (simplified) */
export interface MetricsPayload {
  resourceMetrics?: Array<{
    resource?: OtlpResource;
    scopeMetrics?: Array<{
      metrics?: unknown[];
    }>;
  }>;
}

export type OtlpPayload = TracePayload | LogsPayload | MetricsPayload;
