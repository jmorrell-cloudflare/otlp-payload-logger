/**
 * Server-rendered HTML views for the payload browser UI.
 *
 * Plain HTML + inline CSS (no framework). Reads are served from the nearby
 * PayloadStore DO, so a refresh is effectively instant; the list page offers an
 * opt-in "Live" mode that uses a meta-refresh.
 */

import type { PayloadType, PayloadMetadata, StoredPayload } from './types';

const STYLES = `
  :root {
    --bg: #0d1117; --bg-2: #161b22; --surface: #e6edf3; --label: #8b949e;
    --border: #30363d; --accent: #58a6ff; --error: #f85149;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: var(--bg); color: var(--surface);
    font: 14px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  .wrap { max-width: 1100px; margin: 0 auto; padding: 24px 20px 64px; }
  header.top { display: flex; align-items: baseline; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
  h1 { font-size: 20px; margin: 0; }
  h2 { font-size: 15px; margin: 0; }
  .muted { color: var(--label); font-size: 13px; }
  .row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .card { background: var(--bg-2); border: 1px solid var(--border); border-radius: 10px; }
  .card .hd { padding: 10px 14px; border-bottom: 1px solid var(--border); font-weight: 600; }
  .card .bd { padding: 14px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { text-align: left; padding: 9px 14px; border-bottom: 1px solid var(--border); }
  th { color: var(--label); font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: .03em; }
  tbody tr { cursor: pointer; }
  tbody tr:hover { background: rgba(255,255,255,.03); }
  tbody tr:last-child td { border-bottom: none; }
  .badge { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; }
  .b-traces { background: #1f6feb33; color: #79c0ff; }
  .b-logs { background: #9e6a0333; color: #e3b341; }
  .b-metrics { background: #23863633; color: #56d364; }
  .pill { display:inline-block; padding:1px 7px; border:1px solid var(--border); border-radius:999px; font-size:12px; color: var(--label); }
  .pill.err { border-color: var(--error); color: var(--error); }
  .btn { display:inline-block; padding:5px 12px; border:1px solid var(--border); border-radius:7px;
          background: var(--bg-2); color: var(--surface); cursor:pointer; font-size:13px; }
  .btn:hover { border-color: var(--accent); text-decoration:none; }
  .btn.danger:hover { border-color: var(--error); color: var(--error); }
  .btn.on { border-color: var(--accent); color: var(--accent); }
  select { background: var(--bg-2); color: var(--surface); border:1px solid var(--border);
           border-radius:7px; padding:5px 8px; font-size:13px; }
  .grid { display:grid; grid-template-columns: repeat(4, 1fr); gap: 14px; }
  .grid .k { font-size:11px; text-transform:uppercase; color:var(--label); letter-spacing:.03em; }
  .grid .v { margin-top:4px; }
  pre.json { margin:0; padding:14px; background:#010409; border-radius:8px; overflow:auto;
             font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size:12.5px; line-height:1.55; }
  .j-key { color:#7ee787; } .j-str { color:#a5d6ff; } .j-num { color:#79c0ff; } .j-kw { color:#ff7b72; }
  .res { border:1px solid var(--border); border-radius:8px; margin-bottom:10px; }
  .res .rh { padding:8px 12px; border-bottom:1px solid var(--border); display:flex; gap:10px; align-items:center; }
  .res .item { padding:6px 12px; border-top:1px solid rgba(255,255,255,.04); display:flex; gap:10px; align-items:center; flex-wrap:wrap; }
  .res .item:first-child { border-top:none; }
  .empty { text-align:center; color:var(--label); padding:48px 0; }
  .spacer { flex:1; }
`;

function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function layout(title: string, body: string, opts: { refreshSeconds?: number } = {}): string {
  const refresh = opts.refreshSeconds ? `<meta http-equiv="refresh" content="${opts.refreshSeconds}">` : '';
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${refresh}
<title>${esc(title)}</title>
<style>${STYLES}</style>
</head><body><div class="wrap">${body}</div></body></html>`;
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

function formatRelative(iso: string): string {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return iso;
  const diff = Date.now() - then;
  const s = Math.round(diff / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return new Date(iso).toLocaleString();
}

function typeBadge(type: PayloadType): string {
  return `<span class="badge b-${type}">${type}</span>`;
}

/* ---------------- List page ---------------- */

/** Self-contained instructions an agent can paste in to send + verify OTLP. */
export function agentInstructions(origin: string): string {
  return `# OTLP Payload Logger — instructions for an agent

This service receives OpenTelemetry (OTLP) traces, logs, and metrics over HTTP
and lets you read them back. There is no authentication.

Base URL: ${origin}

## Send OTLP data
POST to one of:
  ${origin}/v1/traces
  ${origin}/v1/logs
  ${origin}/v1/metrics

Headers:
  Content-Type: application/json        (application/x-protobuf is also accepted)
  Optional: Content-Encoding: gzip      (or deflate)

Body: a standard OTLP/JSON export request
  - /v1/traces  -> { "resourceSpans":   [ ... ] }
  - /v1/logs    -> { "resourceLogs":    [ ... ] }
  - /v1/metrics -> { "resourceMetrics": [ ... ] }

A 200 response with body {} means the payload was accepted. A 4xx response
returns { "error": "<reason>" } (e.g. invalid OTLP structure).

Example (trace):
  curl -X POST ${origin}/v1/traces \\
    -H 'Content-Type: application/json' \\
    -d '{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"my-service"}}]},"scopeSpans":[{"spans":[{"traceId":"5b8efff798038103d269b633813fc60c","spanId":"eee19b7ec3c1b174","name":"my-operation","kind":1,"startTimeUnixNano":"1700000000000000000","endTimeUnixNano":"1700000000500000000"}]}]}]}'

## Read payloads back (JSON, newest first)
List metadata:
  GET ${origin}/api/payloads
  Optional query: ?service=<name>&limit=<1-10000>
  -> [ { "id", "type", "receivedAt", "serviceName", "itemCount", "size" }, ... ]

Fetch one payload (full, decoded):
  GET ${origin}/api/payloads/<id>
  -> { "id", "type", "receivedAt", "serviceName", "itemCount", "size", "payload": { ...original OTLP... } }

Payloads are stored immediately and are queryable right away.

## Clear all stored payloads
  DELETE ${origin}/api/clear
  -> { "success": true, "deleted": <count> }
Use this to reset state before or after a test run.

Human UI: ${origin}/payloads
`;
}

export function renderListPage(
  payloads: PayloadMetadata[],
  services: string[],
  selectedService: string,
  live: boolean,
  origin: string,
): string {
  const totalItems = payloads.reduce((n, p) => n + p.itemCount, 0);
  const totalSize = payloads.reduce((n, p) => n + p.size, 0);

  const serviceOptions = ['<option value="">All services</option>']
    .concat(
      services.map(
        (s) => `<option value="${esc(s)}"${s === selectedService ? ' selected' : ''}>${esc(s)}</option>`,
      ),
    )
    .join('');

  const filterControl =
    services.length >= 2
      ? `<form method="get" class="row" style="gap:6px">
           <select name="service" onchange="this.form.submit()">${serviceOptions}</select>
           ${live ? '<input type="hidden" name="live" value="1">' : ''}
         </form>`
      : '';

  const liveHref = live
    ? `?${selectedService ? `service=${encodeURIComponent(selectedService)}` : ''}`
    : `?${selectedService ? `service=${encodeURIComponent(selectedService)}&` : ''}live=1`;
  const liveToggle = `<a class="btn ${live ? 'on' : ''}" href="${liveHref}">${live ? 'Live ●' : 'Live'}</a>`;
  const refreshBtn = `<a class="btn" href="${live ? liveHref.replace(/&?live=1/, '') || '?' : '?' + (selectedService ? 'service=' + encodeURIComponent(selectedService) : '')}">Refresh</a>`;
  const clearBtn =
    payloads.length > 0
      ? `<button class="btn danger" onclick="fetch('/api/clear',{method:'DELETE'}).then(()=>location.reload())">Clear All</button>`
      : '';

  const rows = payloads
    .map(
      (p) => `<tr onclick="location.href='/payloads/${esc(p.id)}'">
        <td class="muted">${esc(formatRelative(p.receivedAt))}</td>
        <td>${typeBadge(p.type)}${p.validationError ? ' <span class="pill err" title="' + esc(p.validationError) + '">invalid</span>' : ''}</td>
        <td>${p.serviceName ? esc(p.serviceName) : '<span class="muted">—</span>'}</td>
        <td class="mono">${p.itemCount}</td>
        <td class="mono muted">${esc(formatBytes(p.size))}</td>
      </tr>`,
    )
    .join('');

  const table =
    payloads.length === 0
      ? `<div class="empty">No payloads yet. Send OTLP data to <span class="mono">/v1/traces</span>, <span class="mono">/v1/logs</span> or <span class="mono">/v1/metrics</span>.</div>`
      : `<table>
           <thead><tr><th>Time</th><th>Type</th><th>Service</th><th>Items</th><th>Size</th></tr></thead>
           <tbody>${rows}</tbody>
         </table>
         <div class="muted" style="padding:10px 14px">${payloads.length} payloads · ${totalItems} items · ${esc(formatBytes(totalSize))}</div>`;

  const agentBtn = `<button class="btn" onclick="copyAgent(this)">Copy agent instructions</button>`;

  const body = `
    <header class="top">
      <div>
        <h1>Payloads</h1>
        <p class="muted">Recent OTLP traces, logs, and metrics received by this endpoint.</p>
      </div>
      <div class="row">${filterControl}${agentBtn}${liveToggle}${refreshBtn}${clearBtn}</div>
    </header>
    <div class="card" style="margin-top:16px"><div class="bd" style="padding:0">${table}</div></div>
    <pre id="agent-instructions" hidden>${esc(agentInstructions(origin))}</pre>
    <script>
      function copyAgent(btn) {
        var text = document.getElementById('agent-instructions').textContent;
        var done = function () {
          var prev = btn.textContent; btn.textContent = 'Copied \u2713';
          setTimeout(function () { btn.textContent = prev; }, 1500);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done, function () { fallback(text, done); });
        } else { fallback(text, done); }
      }
      function fallback(text, done) {
        var ta = document.createElement('textarea');
        ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.focus(); ta.select();
        try { document.execCommand('copy'); done(); } catch (e) { window.prompt('Copy the instructions:', text); }
        document.body.removeChild(ta);
      }
    </script>`;

  return layout('Payloads', body, { refreshSeconds: live ? 2 : undefined });
}

/* ---------------- Detail page ---------------- */

function attrValue(v: Record<string, unknown> | undefined): string {
  if (!v) return '';
  if (v.stringValue !== undefined) return String(v.stringValue);
  if (v.intValue !== undefined) return String(v.intValue);
  if (v.doubleValue !== undefined) return String(v.doubleValue);
  if (v.boolValue !== undefined) return String(v.boolValue);
  return '';
}

function serviceOf(resource: { attributes?: Array<{ key: string; value: Record<string, unknown> }> } | undefined): string {
  const a = resource?.attributes?.find((x) => x.key === 'service.name');
  return a ? attrValue(a.value) : '';
}

const SPAN_KINDS = ['UNSPECIFIED', 'INTERNAL', 'SERVER', 'CLIENT', 'PRODUCER', 'CONSUMER'];

function renderResource(service: string, count: number, items: string): string {
  return `<div class="res">
    <div class="rh"><strong>${service ? esc(service) : '<span class="muted">unknown service</span>'}</strong>
      <span class="spacer"></span><span class="muted">${count} item${count === 1 ? '' : 's'}</span></div>
    ${items}
  </div>`;
}

function nanosToMs(start?: string, end?: string): string {
  if (!start || !end) return '';
  try {
    const d = (BigInt(end) - BigInt(start)) / 1000n;
    return `${(Number(d) / 1000).toFixed(2)}ms`;
  } catch {
    return '';
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function renderOverview(type: PayloadType, payload: any): string {
  if (!payload) return '<div class="muted">Could not decode payload.</div>';

  if (type === 'traces') {
    return (payload.resourceSpans ?? [])
      .map((rs: any) => {
        const spans = (rs.scopeSpans ?? []).flatMap((ss: any) => ss.spans ?? []);
        const items = spans
          .map((s: any) => {
            const dur = nanosToMs(s.startTimeUnixNano, s.endTimeUnixNano);
            const kind = SPAN_KINDS[s.kind ?? 0] ?? String(s.kind ?? '');
            const err = s.status?.code === 2;
            return renderItemRaw(s.name ?? '(unnamed span)', [kind, dur, err ? '<span class="pill err">ERROR</span>' : '']);
          })
          .join('');
        return renderResource(serviceOf(rs.resource), spans.length, items);
      })
      .join('');
  }

  if (type === 'logs') {
    return (payload.resourceLogs ?? [])
      .map((rl: any) => {
        const logs = (rl.scopeLogs ?? []).flatMap((sl: any) => sl.logRecords ?? []);
        const items = logs
          .map((l: any) => {
            const body = attrValue(l.body) || '';
            const sev = l.severityText || (l.severityNumber ? `SEV ${l.severityNumber}` : '');
            const shown = body.length > 80 ? body.slice(0, 80) + '…' : body;
            return renderItemRaw(shown || '(empty)', [sev]);
          })
          .join('');
        return renderResource(serviceOf(rl.resource), logs.length, items);
      })
      .join('');
  }

  // metrics
  return (payload.resourceMetrics ?? [])
    .map((rm: any) => {
      const metrics = (rm.scopeMetrics ?? []).flatMap((sm: any) => sm.metrics ?? []);
      const items = metrics
        .map((m: any) => {
          const kind = m.gauge
            ? 'gauge'
            : m.sum
              ? 'sum'
              : m.histogram
                ? 'histogram'
                : m.exponentialHistogram
                  ? 'exp.histogram'
                  : m.summary
                    ? 'summary'
                    : 'unknown';
          const dps =
            (m.gauge ?? m.sum ?? m.histogram ?? m.exponentialHistogram ?? m.summary)?.dataPoints?.length ?? 0;
          return renderItemRaw(m.name ?? '(unnamed metric)', [kind, `${dps} dp`]);
        })
        .join('');
      return renderResource(serviceOf(rm.resource), metrics.length, items);
    })
    .join('');
}
/* eslint-enable @typescript-eslint/no-explicit-any */

// Like renderItem but allows pre-formatted badge HTML (e.g. the error pill).
function renderItemRaw(label: string, badges: string[]): string {
  const pills = badges
    .filter(Boolean)
    .map((b) => (b.startsWith('<span') ? b : `<span class="pill">${esc(b)}</span>`))
    .join(' ');
  return `<div class="item"><span class="mono">${esc(label)}</span><span class="spacer"></span>${pills}</div>`;
}

function highlightJson(payload: unknown): string {
  const json = JSON.stringify(payload, null, 2) ?? 'null';
  const escaped = json.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return escaped.replace(
    /("(?:[^"\\]|\\.)*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g,
    (_m, str, colon, kw, num) => {
      if (str) return colon ? `<span class="j-key">${str}</span>${colon}` : `<span class="j-str">${str}</span>`;
      if (kw) return `<span class="j-kw">${kw}</span>`;
      if (num) return `<span class="j-num">${num}</span>`;
      return _m;
    },
  );
}

export function renderDetailPage(p: StoredPayload): string {
  const body = `
    <div class="row" style="margin-bottom:14px">
      <a href="/payloads">← Payloads</a>
      <span class="muted">/</span>
      <span class="mono muted">${esc(p.id.slice(0, 8))}…</span>
    </div>
    <header class="top">
      <div>
        <h1>${p.serviceName ? esc(p.serviceName) : 'Unknown Service'}</h1>
        <p class="muted">Received ${esc(p.receivedAt)} · ${esc(formatRelative(p.receivedAt))}</p>
      </div>
    </header>

    ${
      p.validationError
        ? `<div class="card" style="margin-top:16px; border-color: var(--error)">
             <div class="hd" style="color: var(--error)">⚠ Validation error (payload stored anyway)</div>
             <div class="bd"><pre class="json" style="color: var(--error)">${esc(p.validationError)}</pre></div>
           </div>`
        : ''
    }

    <div class="card" style="margin-top:16px"><div class="bd">
      <div class="grid">
        <div><div class="k">Type</div><div class="v">${typeBadge(p.type)}</div></div>
        <div><div class="k">Items</div><div class="v mono">${p.itemCount}</div></div>
        <div><div class="k">Size</div><div class="v mono">${esc(formatBytes(p.size))}</div></div>
        <div><div class="k">ID</div><div class="v mono muted" style="word-break:break-all">${esc(p.id)}</div></div>
      </div>
    </div></div>

    <div class="card" style="margin-top:16px">
      <div class="hd">Overview</div>
      <div class="bd">${renderOverview(p.type, p.payload)}</div>
    </div>

    <div class="card" style="margin-top:16px">
      <div class="hd">Raw payload</div>
      <div class="bd"><pre class="json">${highlightJson(p.payload)}</pre></div>
    </div>`;

  return layout(p.serviceName || 'Payload', body);
}

export function renderError(message: string, status = 500): Response {
  const body = `<header class="top"><h1>Error</h1></header>
    <div class="card" style="margin-top:16px"><div class="bd">
      <p style="color:var(--error)">${esc(message)}</p>
      <p><a href="/payloads">← Back to payloads</a></p>
    </div></div>`;
  return new Response(layout('Error', body), {
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}
