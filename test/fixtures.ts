/**
 * Test fixtures for OTLP payloads
 * These fixtures represent valid OTLP JSON payloads for traces, logs, and metrics
 */

// Helper to generate hex-encoded trace/span IDs
export function hexToBase64(hex: string): string {
  const bytes = new Uint8Array(hex.match(/.{1,2}/g)!.map(byte => parseInt(byte, 16)));
  return btoa(String.fromCharCode(...bytes));
}

// Sample trace ID (32 hex chars = 16 bytes)
export const TRACE_ID = '0af7651916cd43dd8448eb211c80319c';
// Sample span ID (16 hex chars = 8 bytes)  
export const SPAN_ID = 'b7ad6b7169203331';
export const PARENT_SPAN_ID = 'a1b2c3d4e5f60718';

// Current timestamp in nanoseconds (as string for JSON compatibility with 64-bit integers)
export const NOW_NS = String(Date.now() * 1_000_000);
export const LATER_NS = String(BigInt(NOW_NS) + BigInt(1_000_000_000)); // 1 second later
export const MUCH_EARLIER_NS = String(BigInt(NOW_NS) - BigInt(1_000_000_000_000)); // 1000 seconds before

/**
 * Valid OTLP Trace Export Request (JSON format)
 * Based on https://opentelemetry.io/docs/specs/otlp/#otlphttp-request
 */
export const validTracePayload = {
  resourceSpans: [
    {
      resource: {
        attributes: [
          {
            key: 'service.name',
            value: { stringValue: 'test-service' }
          },
          {
            key: 'service.version',
            value: { stringValue: '1.0.0' }
          }
        ]
      },
      scopeSpans: [
        {
          scope: {
            name: 'test-library',
            version: '1.0.0'
          },
          spans: [
            {
              traceId: hexToBase64(TRACE_ID),
              spanId: hexToBase64(SPAN_ID),
              parentSpanId: hexToBase64(PARENT_SPAN_ID),
              name: 'test-span',
              kind: 1, // SPAN_KIND_INTERNAL
              startTimeUnixNano: NOW_NS,
              endTimeUnixNano: LATER_NS,
              attributes: [
                {
                  key: 'http.method',
                  value: { stringValue: 'GET' }
                },
                {
                  key: 'http.status_code',
                  value: { intValue: '200' }
                }
              ],
              status: {
                code: 1, // STATUS_CODE_OK
                message: 'Success'
              },
              events: [
                {
                  timeUnixNano: NOW_NS,
                  name: 'test-event',
                  attributes: [
                    {
                      key: 'event.attr',
                      value: { stringValue: 'value' }
                    }
                  ]
                }
              ],
              links: []
            }
          ]
        }
      ],
      schemaUrl: 'https://opentelemetry.io/schemas/1.21.0'
    }
  ]
};

/**
 * Valid OTLP Log Export Request (JSON format)
 */
export const validLogPayload = {
  resourceLogs: [
    {
      resource: {
        attributes: [
          {
            key: 'service.name',
            value: { stringValue: 'test-service' }
          }
        ]
      },
      scopeLogs: [
        {
          scope: {
            name: 'test-logger',
            version: '1.0.0'
          },
          logRecords: [
            {
              timeUnixNano: NOW_NS,
              observedTimeUnixNano: NOW_NS,
              severityNumber: 9, // INFO
              severityText: 'INFO',
              body: {
                stringValue: 'This is a test log message'
              },
              attributes: [
                {
                  key: 'log.attr',
                  value: { stringValue: 'value' }
                }
              ],
              traceId: hexToBase64(TRACE_ID),
              spanId: hexToBase64(SPAN_ID),
              flags: 1
            }
          ]
        }
      ],
      schemaUrl: 'https://opentelemetry.io/schemas/1.21.0'
    }
  ]
};

/**
 * Valid OTLP Metrics Export Request (JSON format)
 */
export const validMetricsPayload = {
  resourceMetrics: [
    {
      resource: {
        attributes: [
          {
            key: 'service.name',
            value: { stringValue: 'test-service' }
          }
        ]
      },
      scopeMetrics: [
        {
          scope: {
            name: 'test-meter',
            version: '1.0.0'
          },
          metrics: [
            {
              name: 'http.server.request.duration',
              description: 'Duration of HTTP server requests',
              unit: 'ms',
              histogram: {
                dataPoints: [
                  {
                    startTimeUnixNano: NOW_NS,
                    timeUnixNano: NOW_NS,
                    count: '10',
                    sum: 150.5,
                    bucketCounts: ['2', '3', '3', '2'],
                    explicitBounds: [10, 50, 100],
                    attributes: [
                      {
                        key: 'http.method',
                        value: { stringValue: 'GET' }
                      }
                    ]
                  }
                ],
                aggregationTemporality: 2 // AGGREGATION_TEMPORALITY_CUMULATIVE
              }
            },
            {
              name: 'http.server.active_requests',
              description: 'Number of active HTTP requests',
              unit: '{request}',
              gauge: {
                dataPoints: [
                  {
                    timeUnixNano: NOW_NS,
                    asInt: '5',
                    attributes: []
                  }
                ]
              }
            },
            {
              name: 'http.server.request.count',
              description: 'Total HTTP requests',
              unit: '{request}',
              sum: {
                dataPoints: [
                  {
                    startTimeUnixNano: NOW_NS,
                    timeUnixNano: NOW_NS,
                    asInt: '100',
                    attributes: []
                  }
                ],
                aggregationTemporality: 2,
                isMonotonic: true
              }
            }
          ]
        }
      ],
      schemaUrl: 'https://opentelemetry.io/schemas/1.21.0'
    }
  ]
};

/**
 * Minimal valid payloads (empty but structurally correct)
 */
export const minimalTracePayload = {
  resourceSpans: []
};

export const minimalLogPayload = {
  resourceLogs: []
};

export const minimalMetricsPayload = {
  resourceMetrics: []
};

/**
 * Invalid payloads for error testing
 */
export const invalidPayloads = {
  // Not an object
  notAnObject: 'invalid',
  
  // Missing required top-level field
  missingResourceSpans: {},
  missingResourceLogs: {},
  missingResourceMetrics: {},
  
  // Wrong type for top-level field
  wrongTypeResourceSpans: { resourceSpans: 'not-an-array' },
  wrongTypeResourceLogs: { resourceLogs: 'not-an-array' },
  wrongTypeResourceMetrics: { resourceMetrics: 'not-an-array' },
  
  // Invalid nested structure
  invalidSpan: {
    resourceSpans: [
      {
        scopeSpans: [
          {
            spans: [
              {
                // Missing required fields like traceId, spanId
                name: 'incomplete-span'
              }
            ]
          }
        ]
      }
    ]
  },
  
  // Invalid JSON
  malformedJson: '{invalid json}',
  
  // Empty body
  emptyBody: ''
};

/**
 * Subtly wrong payloads - these look almost correct but have semantic issues
 * that should be caught by proper validation
 */
export const subtlyWrongPayloads = {
  traces: {
    // Wrong top-level key - using 'resourceLogs' instead of 'resourceSpans'
    wrongTopLevelKey: {
      resourceLogs: [
        {
          resource: {
            attributes: [
              { key: 'service.name', value: { stringValue: 'test-service' } }
            ]
          },
          scopeSpans: [
            {
              spans: [
                {
                  traceId: hexToBase64(TRACE_ID),
                  spanId: hexToBase64(SPAN_ID),
                  name: 'test-span',
                  startTimeUnixNano: NOW_NS,
                  endTimeUnixNano: NOW_NS
                }
              ]
            }
          ]
        }
      ]
    },

    // Invalid traceId length (should be 16 bytes / 32 hex chars, this is 8 bytes)
    invalidTraceIdLength: {
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  traceId: hexToBase64('0af7651916cd43dd'), // Only 8 bytes instead of 16
                  spanId: hexToBase64(SPAN_ID),
                  name: 'test-span',
                  startTimeUnixNano: NOW_NS,
                  endTimeUnixNano: NOW_NS
                }
              ]
            }
          ]
        }
      ]
    },

    // Invalid spanId length (should be 8 bytes / 16 hex chars, this is 4 bytes)
    invalidSpanIdLength: {
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  traceId: hexToBase64(TRACE_ID),
                  spanId: hexToBase64('b7ad6b71'), // Only 4 bytes instead of 8
                  name: 'test-span',
                  startTimeUnixNano: NOW_NS,
                  endTimeUnixNano: NOW_NS
                }
              ]
            }
          ]
        }
      ]
    },

    // endTime before startTime
    endTimeBeforeStartTime: {
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  traceId: hexToBase64(TRACE_ID),
                  spanId: hexToBase64(SPAN_ID),
                  name: 'backwards-span',
                  startTimeUnixNano: LATER_NS,
                  endTimeUnixNano: NOW_NS // End is before start
                }
              ]
            }
          ]
        }
      ]
    },

    // Invalid span kind value (valid values are 0-5)
    invalidSpanKind: {
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  traceId: hexToBase64(TRACE_ID),
                  spanId: hexToBase64(SPAN_ID),
                  name: 'test-span',
                  kind: 99, // Invalid kind
                  startTimeUnixNano: NOW_NS,
                  endTimeUnixNano: NOW_NS
                }
              ]
            }
          ]
        }
      ]
    },

    // Invalid status code (valid values are 0-2)
    invalidStatusCode: {
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  traceId: hexToBase64(TRACE_ID),
                  spanId: hexToBase64(SPAN_ID),
                  name: 'test-span',
                  startTimeUnixNano: NOW_NS,
                  endTimeUnixNano: NOW_NS,
                  status: {
                    code: 99 // Invalid status code
                  }
                }
              ]
            }
          ]
        }
      ]
    },

    // Attribute with empty key
    emptyAttributeKey: {
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  traceId: hexToBase64(TRACE_ID),
                  spanId: hexToBase64(SPAN_ID),
                  name: 'test-span',
                  startTimeUnixNano: NOW_NS,
                  endTimeUnixNano: NOW_NS,
                  attributes: [
                    { key: '', value: { stringValue: 'value-with-empty-key' } }
                  ]
                }
              ]
            }
          ]
        }
      ]
    },

    // Attribute with no value type set
    attributeWithNoValue: {
      resourceSpans: [
        {
          scopeSpans: [
            {
              spans: [
                {
                  traceId: hexToBase64(TRACE_ID),
                  spanId: hexToBase64(SPAN_ID),
                  name: 'test-span',
                  startTimeUnixNano: NOW_NS,
                  endTimeUnixNano: NOW_NS,
                  attributes: [
                    { key: 'empty-value', value: {} } // No value type specified
                  ]
                }
              ]
            }
          ]
        }
      ]
    }
  },

  logs: {
    // Wrong top-level key
    wrongTopLevelKey: {
      resourceSpans: [ // Should be resourceLogs
        {
          scopeLogs: [
            {
              logRecords: [
                {
                  timeUnixNano: NOW_NS,
                  body: { stringValue: 'test' }
                }
              ]
            }
          ]
        }
      ]
    },

    // Invalid severity number (valid range is 1-24)
    invalidSeverityNumber: {
      resourceLogs: [
        {
          scopeLogs: [
            {
              logRecords: [
                {
                  timeUnixNano: NOW_NS,
                  severityNumber: 99, // Invalid severity
                  body: { stringValue: 'test log' }
                }
              ]
            }
          ]
        }
      ]
    },

    // Mismatched severity number and text
    mismatchedSeverity: {
      resourceLogs: [
        {
          scopeLogs: [
            {
              logRecords: [
                {
                  timeUnixNano: NOW_NS,
                  severityNumber: 9, // INFO
                  severityText: 'ERROR', // Says ERROR but number is INFO
                  body: { stringValue: 'confusing log' }
                }
              ]
            }
          ]
        }
      ]
    },

    // observedTimeUnixNano before timeUnixNano (suspicious but technically allowed)
    observedBeforeTime: {
      resourceLogs: [
        {
          scopeLogs: [
            {
              logRecords: [
                {
                  timeUnixNano: NOW_NS,
                  observedTimeUnixNano: MUCH_EARLIER_NS, // 1000 seconds before
                  body: { stringValue: 'time traveler log' }
                }
              ]
            }
          ]
        }
      ]
    }
  },

  metrics: {
    // Wrong top-level key
    wrongTopLevelKey: {
      resourceLogs: [ // Should be resourceMetrics
        {
          scopeMetrics: [
            {
              metrics: [
                {
                  name: 'test.metric',
                  gauge: {
                    dataPoints: [{ timeUnixNano: NOW_NS, asInt: '1' }]
                  }
                }
              ]
            }
          ]
        }
      ]
    },

    // Metric with no data (no gauge, sum, histogram, etc.)
    metricWithNoData: {
      resourceMetrics: [
        {
          scopeMetrics: [
            {
              metrics: [
                {
                  name: 'empty.metric',
                  description: 'A metric with no data points'
                  // Missing gauge, sum, histogram, summary, or exponentialHistogram
                }
              ]
            }
          ]
        }
      ]
    },

    // Metric with multiple data types (should only have one)
    metricWithMultipleTypes: {
      resourceMetrics: [
        {
          scopeMetrics: [
            {
              metrics: [
                {
                  name: 'confused.metric',
                  gauge: {
                    dataPoints: [{ timeUnixNano: NOW_NS, asInt: '1' }]
                  },
                  sum: { // Can't have both gauge AND sum
                    dataPoints: [{ timeUnixNano: NOW_NS, asInt: '1' }],
                    aggregationTemporality: 2,
                    isMonotonic: true
                  }
                }
              ]
            }
          ]
        }
      ]
    },

    // Invalid aggregation temporality (valid values are 0-2)
    invalidAggregationTemporality: {
      resourceMetrics: [
        {
          scopeMetrics: [
            {
              metrics: [
                {
                  name: 'bad.temporality.metric',
                  sum: {
                    dataPoints: [{ timeUnixNano: NOW_NS, asInt: '1' }],
                    aggregationTemporality: 99, // Invalid
                    isMonotonic: true
                  }
                }
              ]
            }
          ]
        }
      ]
    },

    // Histogram with mismatched bucket counts and bounds
    // bucketCounts should have exactly len(explicitBounds) + 1 elements
    histogramBucketMismatch: {
      resourceMetrics: [
        {
          scopeMetrics: [
            {
              metrics: [
                {
                  name: 'bad.histogram',
                  histogram: {
                    dataPoints: [
                      {
                        timeUnixNano: NOW_NS,
                        count: '10',
                        bucketCounts: ['2', '3', '5'], // 3 counts
                        explicitBounds: [10, 50, 100, 500] // 4 bounds - should have 5 counts!
                      }
                    ],
                    aggregationTemporality: 2
                  }
                }
              ]
            }
          ]
        }
      ]
    },

    // Histogram with negative count
    histogramNegativeCount: {
      resourceMetrics: [
        {
          scopeMetrics: [
            {
              metrics: [
                {
                  name: 'negative.histogram',
                  histogram: {
                    dataPoints: [
                      {
                        timeUnixNano: NOW_NS,
                        count: '-5', // Negative count is invalid
                        bucketCounts: ['1', '2'],
                        explicitBounds: [10]
                      }
                    ],
                    aggregationTemporality: 2
                  }
                }
              ]
            }
          ]
        }
      ]
    },

    // Monotonic sum that decreases (data point contradiction)
    monotonicSumDecreases: {
      resourceMetrics: [
        {
          scopeMetrics: [
            {
              metrics: [
                {
                  name: 'decreasing.counter',
                  sum: {
                    dataPoints: [
                      { 
                        startTimeUnixNano: NOW_NS,
                        timeUnixNano: NOW_NS, 
                        asInt: '100' 
                      },
                      { 
                        startTimeUnixNano: NOW_NS,
                        timeUnixNano: LATER_NS, 
                        asInt: '50' // Decreased from 100 to 50 - invalid for monotonic
                      }
                    ],
                    aggregationTemporality: 2, // Cumulative
                    isMonotonic: true
                  }
                }
              ]
            }
          ]
        }
      ]
    }
  }
};

/**
 * Content-Type constants
 */
export const CONTENT_TYPES = {
  JSON: 'application/json',
  PROTOBUF: 'application/x-protobuf'
} as const;

/**
 * OTLP HTTP Endpoints (canonical)
 */
export const ENDPOINTS = {
  TRACES: '/v1/traces',
  LOGS: '/v1/logs',
  METRICS: '/v1/metrics'
} as const;
