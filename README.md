# OTLP Payload Logger

A Cloudflare Worker that receives, validates, and stores OpenTelemetry Protocol (OTLP) payloads, with a web UI to browse them. Useful for debugging and testing OTLP exporters.

Incoming payloads are stored in a Durable Object (embedded SQLite), so they're queryable instantly and the original payload is preserved byte-for-byte. It's a plain TypeScript Worker — no web framework.

## Features

- Accepts OTLP data over HTTP at the canonical endpoints (`/v1/traces`, `/v1/logs`, `/v1/metrics`)
- Supports both JSON (`application/json`) and Protobuf (`application/x-protobuf`) content types, plus `gzip`/`deflate` compression
- Validates payloads and returns appropriate error messages for invalid data
- Stores payloads in a Durable Object with bounded retention (row cap + age-based sweep); the original body is preserved so payloads can be recreated exactly
- Web UI to browse received payloads (list + detail), with service filtering and an optional live-refresh mode
- JSON read API and a "Copy agent instructions" button for handing the send/verify/reset loop to an AI agent
- Logs valid payloads as JSON via `console.log` (visible in Cloudflare dashboard)
- Returns responses in JSON or Protobuf based on the `Accept` header

## Example Usage

### Send a trace

```bash
curl -X POST https://your-worker.your-subdomain.workers.dev/v1/traces \
  -H "Content-Type: application/json" \
  -d '{
    "resourceSpans": [{
      "resource": {
        "attributes": [{"key": "service.name", "value": {"stringValue": "my-service"}}]
      },
      "scopeSpans": [{
        "scope": {"name": "my-library"},
        "spans": [{
          "traceId": "CvdlGRbNQ92ESOshHIAxnA==",
          "spanId": "t61rcWkgMzE=",
          "name": "my-span",
          "kind": 1,
          "startTimeUnixNano": "1700000000000000000",
          "endTimeUnixNano": "1700000001000000000",
          "status": {"code": 1}
        }]
      }]
    }]
  }'
```

### Send a log

```bash
curl -X POST https://your-worker.your-subdomain.workers.dev/v1/logs \
  -H "Content-Type: application/json" \
  -d '{
    "resourceLogs": [{
      "resource": {
        "attributes": [{"key": "service.name", "value": {"stringValue": "my-service"}}]
      },
      "scopeLogs": [{
        "scope": {"name": "my-logger"},
        "logRecords": [{
          "timeUnixNano": "1700000000000000000",
          "severityNumber": 9,
          "severityText": "INFO",
          "body": {"stringValue": "Hello, world!"}
        }]
      }]
    }]
  }'
```

### Send metrics

```bash
curl -X POST https://your-worker.your-subdomain.workers.dev/v1/metrics \
  -H "Content-Type: application/json" \
  -d '{
    "resourceMetrics": [{
      "resource": {
        "attributes": [{"key": "service.name", "value": {"stringValue": "my-service"}}]
      },
      "scopeMetrics": [{
        "scope": {"name": "my-meter"},
        "metrics": [{
          "name": "requests.count",
          "sum": {
            "dataPoints": [{
              "timeUnixNano": "1700000000000000000",
              "asInt": "100"
            }],
            "aggregationTemporality": 2,
            "isMonotonic": true
          }
        }]
      }]
    }]
  }'
```

## Viewing & Querying Payloads

### Web UI

- `GET /` or `GET /payloads` — list of received payloads (newest first). Supports
  `?service=<name>` filtering and `?live=1` (auto-refreshes every 2s).
- `GET /payloads/:id` — payload detail: metadata, a compact overview, and the raw JSON.

The list header has a **Copy agent instructions** button that copies a self-contained
prompt (base URL, ingest endpoints, payload format, and the read API) you can paste to
an AI agent so it can send OTLP and verify the result.

### JSON read API

No authentication is required.

```bash
# List payload metadata (newest first); supports ?service=<name>&limit=<1-10000>
curl https://your-worker.your-subdomain.workers.dev/api/payloads

# Fetch a single payload, including the decoded OTLP object
curl https://your-worker.your-subdomain.workers.dev/api/payloads/<id>

# Clear all stored payloads
curl -X DELETE https://your-worker.your-subdomain.workers.dev/api/clear
```

## Local Development

```bash
# Install dependencies
npm install

# Start local dev server
npm run dev

# Run tests
npm test

# Send test payloads to the local dev server (default)
npm run send-test-payloads

# Or target a specific URL (e.g. your deployed worker)
npm run send-test-payloads -- https://your-worker.your-subdomain.workers.dev
```

## Deployment

```bash
npm run deploy
```
