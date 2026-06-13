#!/bin/bash

# Send test OTLP payloads (traces, logs, metrics) to a specified endpoint
# Usage: ./scripts/send-test-payloads.sh [base_url]
# Default: http://localhost:8787

BASE_URL="${1:-http://localhost:8787}"

# Current timestamp in nanoseconds
NOW_NS=$(($(date +%s) * 1000000000))
LATER_NS=$((NOW_NS + 1000000000))

# Sample trace ID (32 hex chars = 16 bytes) and span ID (16 hex chars = 8 bytes)
# Pre-computed base64 values for consistent IDs
TRACE_ID_B64="CvdlGRbNQ92ESOshHIAxnA=="
SPAN_ID_B64="t61rcWkgMzE="
PARENT_SPAN_ID_B64="obLD1OX2BxE="

echo "Sending test payloads to: $BASE_URL"
echo "==========================================="
echo

# Send trace payload
echo "1. Sending trace payload to $BASE_URL/v1/traces"
TRACE_RESPONSE=$(curl -s -w "\n%{http_code}" -X POST "$BASE_URL/v1/traces" \
  -H "Content-Type: application/json" \
  -d @- << EOF
{
  "resourceSpans": [
    {
      "resource": {
        "attributes": [
          {"key": "service.name", "value": {"stringValue": "test-service"}},
          {"key": "service.version", "value": {"stringValue": "1.0.0"}}
        ]
      },
      "scopeSpans": [
        {
          "scope": {"name": "test-library", "version": "1.0.0"},
          "spans": [
            {
              "traceId": "$TRACE_ID_B64",
              "spanId": "$SPAN_ID_B64",
              "parentSpanId": "$PARENT_SPAN_ID_B64",
              "name": "test-span",
              "kind": 1,
              "startTimeUnixNano": "$NOW_NS",
              "endTimeUnixNano": "$LATER_NS",
              "attributes": [
                {"key": "http.method", "value": {"stringValue": "GET"}},
                {"key": "http.status_code", "value": {"intValue": "200"}}
              ],
              "status": {"code": 1, "message": "Success"}
            }
          ]
        }
      ]
    }
  ]
}
EOF
)
TRACE_STATUS=$(echo "$TRACE_RESPONSE" | tail -n 1)
TRACE_BODY=$(echo "$TRACE_RESPONSE" | sed '$d')
echo "   Status: $TRACE_STATUS"
echo "   Response: $TRACE_BODY"
echo

# Send logs payload
echo "2. Sending logs payload to $BASE_URL/v1/logs"
LOGS_RESPONSE=$(curl -s -w "\n%{http_code}" -X POST "$BASE_URL/v1/logs" \
  -H "Content-Type: application/json" \
  -d @- << EOF
{
  "resourceLogs": [
    {
      "resource": {
        "attributes": [
          {"key": "service.name", "value": {"stringValue": "test-service"}}
        ]
      },
      "scopeLogs": [
        {
          "scope": {"name": "test-logger", "version": "1.0.0"},
          "logRecords": [
            {
              "timeUnixNano": "$NOW_NS",
              "observedTimeUnixNano": "$NOW_NS",
              "severityNumber": 9,
              "severityText": "INFO",
              "body": {"stringValue": "This is a test log message"},
              "attributes": [
                {"key": "log.attr", "value": {"stringValue": "value"}}
              ],
              "traceId": "$TRACE_ID_B64",
              "spanId": "$SPAN_ID_B64"
            }
          ]
        }
      ]
    }
  ]
}
EOF
)
LOGS_STATUS=$(echo "$LOGS_RESPONSE" | tail -n 1)
LOGS_BODY=$(echo "$LOGS_RESPONSE" | sed '$d')
echo "   Status: $LOGS_STATUS"
echo "   Response: $LOGS_BODY"
echo

# Send metrics payload
echo "3. Sending metrics payload to $BASE_URL/v1/metrics"
METRICS_RESPONSE=$(curl -s -w "\n%{http_code}" -X POST "$BASE_URL/v1/metrics" \
  -H "Content-Type: application/json" \
  -d @- << EOF
{
  "resourceMetrics": [
    {
      "resource": {
        "attributes": [
          {"key": "service.name", "value": {"stringValue": "test-service"}}
        ]
      },
      "scopeMetrics": [
        {
          "scope": {"name": "test-meter", "version": "1.0.0"},
          "metrics": [
            {
              "name": "http.server.request.duration",
              "description": "Duration of HTTP server requests",
              "unit": "ms",
              "histogram": {
                "dataPoints": [
                  {
                    "startTimeUnixNano": "$NOW_NS",
                    "timeUnixNano": "$NOW_NS",
                    "count": "10",
                    "sum": 150.5,
                    "bucketCounts": ["2", "3", "3", "2"],
                    "explicitBounds": [10, 50, 100],
                    "attributes": [
                      {"key": "http.method", "value": {"stringValue": "GET"}}
                    ]
                  }
                ],
                "aggregationTemporality": 2
              }
            },
            {
              "name": "http.server.active_requests",
              "description": "Number of active HTTP requests",
              "unit": "{request}",
              "gauge": {
                "dataPoints": [
                  {
                    "timeUnixNano": "$NOW_NS",
                    "asInt": "5",
                    "attributes": []
                  }
                ]
              }
            },
            {
              "name": "http.server.request.count",
              "description": "Total HTTP requests",
              "unit": "{request}",
              "sum": {
                "dataPoints": [
                  {
                    "startTimeUnixNano": "$NOW_NS",
                    "timeUnixNano": "$NOW_NS",
                    "asInt": "100",
                    "attributes": []
                  }
                ],
                "aggregationTemporality": 2,
                "isMonotonic": true
              }
            }
          ]
        }
      ]
    }
  ]
}
EOF
)
METRICS_STATUS=$(echo "$METRICS_RESPONSE" | tail -n 1)
METRICS_BODY=$(echo "$METRICS_RESPONSE" | sed '$d')
echo "   Status: $METRICS_STATUS"
echo "   Response: $METRICS_BODY"
echo

echo "==========================================="
echo "Done!"
