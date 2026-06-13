/**
 * OTLP Payload Logger — Worker entry.
 *
 * - POST /v1/{traces,logs,metrics} : receive OTLP, validate, store in the DO
 * - GET  /            , /payloads  : list received payloads (HTML)
 * - GET  /payloads/:id            : payload detail (HTML)
 * - DELETE /api/clear             : remove all stored payloads
 */

import type { PayloadType } from './lib/types';
import { handleOtlpRequest } from './lib/otlp/handler';
import { jsonErrorResponse } from './lib/otlp';
import { listPayloads, listServices, getPayload, clearPayloads } from './lib/store';
import { renderListPage, renderDetailPage, renderError } from './lib/views';

export { PayloadStore } from './lib/payload-store';

const OTLP_ENDPOINTS: Record<string, PayloadType> = {
  '/v1/traces': 'traces',
  '/v1/logs': 'logs',
  '/v1/metrics': 'metrics',
};

function html(body: string): Response {
  return new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    // OTLP ingest endpoints
    const endpointType = OTLP_ENDPOINTS[path];
    if (endpointType) {
      if (method !== 'POST') return jsonErrorResponse('Method not allowed', 405);
      return handleOtlpRequest(request, env, ctx, endpointType);
    }

    // Clear all
    if (path === '/api/clear') {
      if (method !== 'DELETE') return jsonErrorResponse('Method not allowed', 405);
      try {
        const deleted = await clearPayloads(env);
        return Response.json({ success: true, deleted });
      } catch (e) {
        console.error('Failed to clear payloads:', e);
        return jsonErrorResponse('Failed to clear payloads', 500);
      }
    }

    // JSON read API (for programmatic / agent use)
    if (path === '/api/payloads') {
      if (method !== 'GET' && method !== 'HEAD') return jsonErrorResponse('Method not allowed', 405);
      try {
        const service = url.searchParams.get('service') || undefined;
        const limit = parseInt(url.searchParams.get('limit') || '100', 10) || 100;
        const payloads = await listPayloads(env, limit, service);
        return Response.json(payloads);
      } catch (e) {
        console.error('Failed to list payloads:', e);
        return jsonErrorResponse('Failed to list payloads', 500);
      }
    }
    const apiDetail = path.match(/^\/api\/payloads\/([^/]+)$/);
    if (apiDetail) {
      if (method !== 'GET' && method !== 'HEAD') return jsonErrorResponse('Method not allowed', 405);
      try {
        const payload = await getPayload(env, decodeURIComponent(apiDetail[1]));
        if (!payload) return jsonErrorResponse('Payload not found', 404);
        return Response.json(payload);
      } catch (e) {
        console.error('Failed to load payload:', e);
        return jsonErrorResponse('Failed to load payload', 500);
      }
    }

    // UI (GET only)
    if (method === 'GET' || method === 'HEAD') {
      if (path === '/' || path === '/payloads') {
        try {
          const service = url.searchParams.get('service') || '';
          const live = url.searchParams.get('live') === '1';
          const [payloads, services] = await Promise.all([
            listPayloads(env, 100, service || undefined),
            listServices(env),
          ]);
          return html(renderListPage(payloads, services, service, live, url.origin));
        } catch (e) {
          console.error('Failed to list payloads:', e);
          return renderError(e instanceof Error ? e.message : 'Failed to load payloads');
        }
      }

      const detailMatch = path.match(/^\/payloads\/([^/]+)$/);
      if (detailMatch) {
        const id = decodeURIComponent(detailMatch[1]);
        try {
          const payload = await getPayload(env, id);
          if (!payload) return renderError('Payload not found', 404);
          return html(renderDetailPage(payload));
        } catch (e) {
          console.error('Failed to load payload:', e);
          return renderError(e instanceof Error ? e.message : 'Failed to load payload');
        }
      }
    }

    return jsonErrorResponse('Not found', 404);
  },
} satisfies ExportedHandler<Env>;
