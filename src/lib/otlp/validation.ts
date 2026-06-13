/**
 * OTLP Payload Validation
 * 
 * Validates OTLP traces, logs, and metrics payloads according to the OTLP spec.
 */

import type { PayloadType } from '../types';

// Valid span kinds (0-5 per OTLP spec)
const VALID_SPAN_KINDS = new Set([0, 1, 2, 3, 4, 5]);

// Valid status codes (0-2 per OTLP spec)
const VALID_STATUS_CODES = new Set([0, 1, 2]);

// Valid aggregation temporality (0-2)
const VALID_AGGREGATION_TEMPORALITY = new Set([0, 1, 2]);

export interface ValidationResult {
  valid: boolean;
  error?: string;
}

// =============================================================================
// Attribute Validation
// =============================================================================

function validateAttributeValue(value: unknown): ValidationResult {
  if (!value || typeof value !== 'object') {
    return { valid: false, error: 'Attribute value must be an object' };
  }

  const v = value as Record<string, unknown>;
  const valueTypes = ['stringValue', 'intValue', 'doubleValue', 'boolValue', 'arrayValue', 'kvlistValue', 'bytesValue'];
  const hasValueType = valueTypes.some((type) => type in v);

  if (!hasValueType) {
    return { valid: false, error: 'Attribute value must have a value type' };
  }

  return { valid: true };
}

function validateAttributes(attributes: unknown): ValidationResult {
  if (attributes === null || attributes === undefined) {
    return { valid: true };
  }

  if (!Array.isArray(attributes)) {
    return { valid: false, error: 'Attributes must be an array' };
  }

  for (const attr of attributes) {
    if (!attr || typeof attr !== 'object') {
      return { valid: false, error: 'Each attribute must be an object' };
    }

    const a = attr as Record<string, unknown>;
    if (typeof a.key !== 'string') {
      return { valid: false, error: 'Attribute key must be a string' };
    }

    if (a.key === '') {
      return { valid: false, error: 'Attribute key cannot be empty' };
    }

    const valueResult = validateAttributeValue(a.value);
    if (!valueResult.valid) {
      return valueResult;
    }
  }

  return { valid: true };
}

// =============================================================================
// Trace Validation
// =============================================================================

function validateSpan(span: unknown): ValidationResult {
  if (!span || typeof span !== 'object') {
    return { valid: false, error: 'Span must be an object' };
  }

  const s = span as Record<string, unknown>;

  // Validate span kind
  if (s.kind !== undefined && s.kind !== null) {
    if (!VALID_SPAN_KINDS.has(s.kind as number)) {
      return { valid: false, error: 'Invalid span kind' };
    }
  }

  // Validate status code
  if (s.status && typeof s.status === 'object') {
    const status = s.status as Record<string, unknown>;
    if (status.code !== undefined && !VALID_STATUS_CODES.has(status.code as number)) {
      return { valid: false, error: 'Invalid status code' };
    }
  }

  // Validate time ordering (endTime should not be before startTime)
  if (s.startTimeUnixNano && s.endTimeUnixNano) {
    const startTime = BigInt(s.startTimeUnixNano as string | number);
    const endTime = BigInt(s.endTimeUnixNano as string | number);
    if (endTime < startTime) {
      return { valid: false, error: 'endTimeUnixNano cannot be before startTimeUnixNano' };
    }
  }

  // Validate attributes
  const attrResult = validateAttributes(s.attributes);
  if (!attrResult.valid) {
    return attrResult;
  }

  return { valid: true };
}

function validateTracePayload(payload: unknown): ValidationResult {
  if (!payload || typeof payload !== 'object') {
    return { valid: false, error: 'Payload must be an object' };
  }

  const p = payload as Record<string, unknown>;

  // Must have resourceSpans
  if (!('resourceSpans' in p)) {
    return { valid: false, error: 'Missing resourceSpans field' };
  }

  // resourceSpans must be an array
  if (!Array.isArray(p.resourceSpans)) {
    return { valid: false, error: 'resourceSpans must be an array' };
  }

  // Validate each resourceSpan
  for (const rs of p.resourceSpans) {
    if (!rs || typeof rs !== 'object') continue;

    const resourceSpan = rs as Record<string, unknown>;
    if (resourceSpan.scopeSpans && Array.isArray(resourceSpan.scopeSpans)) {
      for (const ss of resourceSpan.scopeSpans) {
        if (!ss || typeof ss !== 'object') continue;

        const scopeSpan = ss as Record<string, unknown>;
        if (scopeSpan.spans && Array.isArray(scopeSpan.spans)) {
          for (const span of scopeSpan.spans) {
            const spanResult = validateSpan(span);
            if (!spanResult.valid) {
              return spanResult;
            }
          }
        }
      }
    }
  }

  return { valid: true };
}

// =============================================================================
// Log Validation
// =============================================================================

function validateLogRecord(logRecord: unknown): ValidationResult {
  if (!logRecord || typeof logRecord !== 'object') {
    return { valid: false, error: 'Log record must be an object' };
  }

  const lr = logRecord as Record<string, unknown>;

  // NOTE: We intentionally do NOT validate severityNumber/severityText here.
  // Per the OTLP spec, severityText is free-form and is not required to match
  // severityNumber. Cloudflare Workers Observability, for example, emits the
  // console method name as severityText (e.g. severityNumber=9 / "log"), which
  // is perfectly valid. Enforcing a mapping here produced spurious rejections.

  // Validate time ordering (observedTime should not be significantly before time)
  if (lr.timeUnixNano && lr.observedTimeUnixNano) {
    const time = BigInt(lr.timeUnixNano as string | number);
    const observedTime = BigInt(lr.observedTimeUnixNano as string | number);
    // Flag if observedTime is way before time (>1 second)
    if (observedTime < time - BigInt(1_000_000_000)) {
      return { valid: false, error: 'observedTimeUnixNano should not be significantly before timeUnixNano' };
    }
  }

  // Validate attributes
  const attrResult = validateAttributes(lr.attributes);
  if (!attrResult.valid) {
    return attrResult;
  }

  return { valid: true };
}

function validateLogPayload(payload: unknown): ValidationResult {
  if (!payload || typeof payload !== 'object') {
    return { valid: false, error: 'Payload must be an object' };
  }

  const p = payload as Record<string, unknown>;

  // Must have resourceLogs
  if (!('resourceLogs' in p)) {
    return { valid: false, error: 'Missing resourceLogs field' };
  }

  // resourceLogs must be an array
  if (!Array.isArray(p.resourceLogs)) {
    return { valid: false, error: 'resourceLogs must be an array' };
  }

  // Validate each resourceLog
  for (const rl of p.resourceLogs) {
    if (!rl || typeof rl !== 'object') continue;

    const resourceLog = rl as Record<string, unknown>;
    if (resourceLog.scopeLogs && Array.isArray(resourceLog.scopeLogs)) {
      for (const sl of resourceLog.scopeLogs) {
        if (!sl || typeof sl !== 'object') continue;

        const scopeLog = sl as Record<string, unknown>;
        if (scopeLog.logRecords && Array.isArray(scopeLog.logRecords)) {
          for (const logRecord of scopeLog.logRecords) {
            const logResult = validateLogRecord(logRecord);
            if (!logResult.valid) {
              return logResult;
            }
          }
        }
      }
    }
  }

  return { valid: true };
}

// =============================================================================
// Metrics Validation
// =============================================================================

function validateMetric(metric: unknown): ValidationResult {
  if (!metric || typeof metric !== 'object') {
    return { valid: false, error: 'Metric must be an object' };
  }

  const m = metric as Record<string, unknown>;

  // Check that metric has exactly one data type
  const dataTypes = ['gauge', 'sum', 'histogram', 'summary', 'exponentialHistogram'];
  const presentTypes = dataTypes.filter((type) => type in m && m[type] !== null && m[type] !== undefined);

  if (presentTypes.length === 0) {
    return { valid: false, error: 'Metric must have a data type (gauge, sum, histogram, etc.)' };
  }

  if (presentTypes.length > 1) {
    return { valid: false, error: 'Metric cannot have multiple data types' };
  }

  // Validate sum metrics
  if (m.sum && typeof m.sum === 'object') {
    const sum = m.sum as Record<string, unknown>;

    // Validate aggregation temporality
    if (sum.aggregationTemporality !== undefined) {
      if (!VALID_AGGREGATION_TEMPORALITY.has(sum.aggregationTemporality as number)) {
        return { valid: false, error: 'Invalid aggregation temporality' };
      }
    }

    // Validate monotonic sum doesn't decrease (for cumulative temporality)
    if (sum.isMonotonic === true && sum.aggregationTemporality === 2) {
      const dataPoints = sum.dataPoints as Array<Record<string, unknown>>;
      if (Array.isArray(dataPoints) && dataPoints.length > 1) {
        for (let i = 1; i < dataPoints.length; i++) {
          const prev = dataPoints[i - 1];
          const curr = dataPoints[i];
          const prevVal = BigInt((prev.asInt as string | number) || (prev.asDouble as string | number) || '0');
          const currVal = BigInt((curr.asInt as string | number) || (curr.asDouble as string | number) || '0');
          if (currVal < prevVal) {
            return { valid: false, error: 'Monotonic sum cannot decrease' };
          }
        }
      }
    }
  }

  // Validate histogram metrics
  if (m.histogram && typeof m.histogram === 'object') {
    const histogram = m.histogram as Record<string, unknown>;

    // Validate aggregation temporality
    if (histogram.aggregationTemporality !== undefined) {
      if (!VALID_AGGREGATION_TEMPORALITY.has(histogram.aggregationTemporality as number)) {
        return { valid: false, error: 'Invalid aggregation temporality' };
      }
    }

    // Validate data points
    const dataPoints = histogram.dataPoints as Array<Record<string, unknown>>;
    if (Array.isArray(dataPoints)) {
      for (const dp of dataPoints) {
        // Validate count is non-negative
        if (dp.count !== undefined) {
          const count = BigInt(dp.count as string | number);
          if (count < 0) {
            return { valid: false, error: 'Histogram count cannot be negative' };
          }
        }

        // Validate bucket counts match explicit bounds
        if (dp.bucketCounts && dp.explicitBounds) {
          const bucketCounts = dp.bucketCounts as unknown[];
          const explicitBounds = dp.explicitBounds as unknown[];
          const expectedCount = explicitBounds.length + 1;
          // bucketCounts must be exactly explicitBounds.length + 1
          if (bucketCounts.length !== expectedCount) {
            return {
              valid: false,
              error: 'bucketCounts length must be explicitBounds length + 1',
            };
          }
        }
      }
    }
  }

  return { valid: true };
}

function validateMetricsPayload(payload: unknown): ValidationResult {
  if (!payload || typeof payload !== 'object') {
    return { valid: false, error: 'Payload must be an object' };
  }

  const p = payload as Record<string, unknown>;

  // Must have resourceMetrics
  if (!('resourceMetrics' in p)) {
    return { valid: false, error: 'Missing resourceMetrics field' };
  }

  // resourceMetrics must be an array
  if (!Array.isArray(p.resourceMetrics)) {
    return { valid: false, error: 'resourceMetrics must be an array' };
  }

  // Validate each resourceMetric
  for (const rm of p.resourceMetrics) {
    if (!rm || typeof rm !== 'object') continue;

    const resourceMetric = rm as Record<string, unknown>;
    if (resourceMetric.scopeMetrics && Array.isArray(resourceMetric.scopeMetrics)) {
      for (const sm of resourceMetric.scopeMetrics) {
        if (!sm || typeof sm !== 'object') continue;

        const scopeMetric = sm as Record<string, unknown>;
        if (scopeMetric.metrics && Array.isArray(scopeMetric.metrics)) {
          for (const metric of scopeMetric.metrics) {
            const metricResult = validateMetric(metric);
            if (!metricResult.valid) {
              return metricResult;
            }
          }
        }
      }
    }
  }

  return { valid: true };
}

// =============================================================================
// Combined Validation
// =============================================================================

export function validatePayload(payload: unknown, endpointType: PayloadType): ValidationResult {
  switch (endpointType) {
    case 'traces':
      return validateTracePayload(payload);
    case 'logs':
      return validateLogPayload(payload);
    case 'metrics':
      return validateMetricsPayload(payload);
  }
}
