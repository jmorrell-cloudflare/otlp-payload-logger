# AGENTS.md - Guidance for AI Coding Agents

This document provides context and guidelines for AI coding agents working on this project.

## Project Overview

**OTLP Payload Logger** is a Cloudflare Worker that receives OpenTelemetry Protocol (OTLP) traces, logs, and metrics, stores them in a Durable Object, and provides a web UI to view and debug them. It's designed as a debugging tool for OpenTelemetry instrumentation.

## Tech Stack

- **Runtime**: Cloudflare Workers (plain TypeScript Worker, no web framework)
- **Storage**: a single Durable Object (`PayloadStore`) using its embedded SQLite
- **UI**: server-rendered static HTML (inline CSS, no client framework)
- **Language**: TypeScript, bundled by Wrangler
- **Testing**: Vitest with `@cloudflare/vitest-pool-workers`

## Project Structure

```
src/
├── index.ts            # Worker entry: router + default fetch handler; re-exports PayloadStore
└── lib/
    ├── otlp/           # OTLP handling (parsing, validation, response, request handler)
    ├── payload-store.ts# PayloadStore Durable Object (SQLite storage + retention)
    ├── store.ts        # Thin client over the DO (store/list/get/clear)
    ├── payload.ts      # Metadata extraction, base64, id generation
    ├── views.ts        # Server-rendered HTML (list + detail pages)
    └── types.ts        # TypeScript type definitions

scripts/                # Utility scripts (send-test-payloads.sh)
test/                   # Vitest test files
```

## Key Commands

```bash
npm run dev        # wrangler dev (local Worker + DO)
npm run build      # wrangler deploy --dry-run (validate bundling)
npm run deploy     # wrangler deploy
npm run test       # Run tests with vitest
npm run cf-typegen # Regenerate binding types

# Send test data to the OTLP endpoints
bash ./scripts/send-test-payloads.sh http://localhost:8787
```

## Development Notes

### Running Locally

- `npm run dev` starts `wrangler dev` (defaults to port 8787). The Durable Object
  and its SQLite storage are emulated locally.

### OTLP Endpoints

The worker accepts OTLP payloads at:
- `POST /v1/traces` - Trace data
- `POST /v1/logs` - Log data
- `POST /v1/metrics` - Metrics data

Supports both `application/json` and `application/x-protobuf` content types, with optional `gzip`/`deflate` compression.

### UI routes

- `GET /` and `GET /payloads` — list of received payloads (newest first). Supports
  `?service=<name>` filtering and `?live=1` (meta-refresh every 2s; reads are served
  from the nearby DO so a refresh is effectively instant). The list header has a
  **Copy agent instructions** button that copies a self-contained prompt (base URL,
  ingest endpoints, payload format, and the read API) for handing to an AI agent.
- `GET /payloads/:id` — payload detail (metadata, a compact overview, raw JSON).
- `DELETE /api/clear` — remove all stored payloads.

### JSON read API (programmatic / agent use)

- `GET /api/payloads` — JSON array of metadata (newest first). Supports
  `?service=<name>&limit=<1-10000>`.
- `GET /api/payloads/:id` — JSON of a single payload including the decoded `payload`.

These power the "Copy agent instructions" flow: an agent can POST OTLP to
`/v1/{traces,logs,metrics}` and then read it back via `/api/payloads` to verify.
The instruction text is generated in `agentInstructions()` in `src/lib/views.ts`.

### Protobuf Import Pattern

Due to ESM/CJS interop issues, protobuf definitions are loaded via dynamic import
(see `src/lib/otlp/parsing.ts` and `response.ts`):

```typescript
let proto: any = null;

async function getProto() {
  if (!proto) {
    const module = await import('@opentelemetry/otlp-transformer/build/esm/generated/root.js');
    const root = module.default || module;
    proto = root.opentelemetry.proto;
  }
  return proto;
}
```

## Storage Architecture

All payloads live in a single Durable Object (`PayloadStore`, bound as
`PAYLOAD_STORE`), addressed by the fixed name `global`. Volume is low (handfuls of
payloads/second at most), so one DO with SQLite is plenty and keeps reads/writes
instant.

1. **On receive** (`src/lib/otlp/handler.ts`): the request body is decompressed and
   decoded once for validation/metadata/logging, then a row is written to the DO via
   `src/lib/store.ts`. The row stores the original decompressed body **base64-encoded**
   (`payloadB64`) plus its `contentType`, so the exact original OTLP payload can be
   recreated byte-for-byte (important for protobuf, which is lossy once decoded to JSON).
   Storage is best-effort (`ctx.waitUntil`) — a write failure never fails the OTLP request.
2. **SQLite schema** (`src/lib/payload-store.ts`): `id, received_at, received_at_iso,
   type, service_name, item_count, size, content_type, payload_b64`, indexed by
   `received_at`.
3. **Retention**: bounded two ways — a hard row cap enforced on every insert
   (`PAYLOAD_MAX_COUNT`, default 5000) and an age-based sweep run via a DO alarm
   (`PAYLOAD_RETENTION_HOURS`, default 168 = 7 days).
4. **On view** (`src/lib/store.ts` + `views.ts`): the list reads metadata; the detail
   page reads `payloadB64` + `contentType` and decodes the bytes back into the OTLP
   object for rendering.

There are no external bindings to provision — `wrangler deploy` creates the DO via the
`migrations` entry in `wrangler.jsonc`.

## Testing

```bash
npm run test           # Run all tests
npm run test -- --ui   # Run with UI
```

Tests use `@cloudflare/vitest-pool-workers` (a realistic Workers environment with a
local DO). They import the Worker via `import worker from '../src/index'` and exercise
`worker.fetch(...)` for routing, validation, content-type, and compression handling.

### Taking Screenshots

To take screenshots of the running app using Chrome DevTools MCP:

1. Start the dev server: `npm run dev &`
2. Wait for it to be ready (check with `curl -s -o /dev/null -w "%{http_code}" http://localhost:8787`)
3. Use `chrome-devtools_navigate_page` to navigate to `http://localhost:8787`
4. Use `chrome-devtools_take_screenshot` to capture the page
