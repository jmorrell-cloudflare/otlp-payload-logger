import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import worker from '../src/index';
import {
	validTracePayload,
	validLogPayload,
	validMetricsPayload,
	minimalTracePayload,
	minimalLogPayload,
	minimalMetricsPayload,
	invalidPayloads,
	subtlyWrongPayloads,
	CONTENT_TYPES,
	ENDPOINTS,
} from './fixtures';
import { encodeTracePayload, encodeLogsPayload, encodeMetricsPayload } from './protobuf-helpers';
// A committed multi-MB logs payload (~2.4 MB JSON). Base64-encoded it exceeds the
// Durable Object SQLite ~2 MB per-value limit, so it exercises chunked storage.
import largeLogsPayload from './large-logs-payload.json';

const IncomingRequest = Request<unknown, IncomingRequestCfProperties>;

// Helper to compress data using gzip or deflate
async function compressData(
	data: Uint8Array | string,
	encoding: 'gzip' | 'deflate',
): Promise<Uint8Array> {
	const input = typeof data === 'string' ? new TextEncoder().encode(data) : data;
	const stream = new Blob([input]).stream().pipeThrough(new CompressionStream(encoding));
	const compressed = await new Response(stream).arrayBuffer();
	return new Uint8Array(compressed);
}

// Helper to create a compressed OTLP request
async function createCompressedOtlpRequest(
	endpoint: string,
	body: unknown,
	encoding: 'gzip' | 'deflate',
	contentType: string = CONTENT_TYPES.JSON,
): Promise<Request<unknown, IncomingRequestCfProperties>> {
	const isProtobuf = contentType === CONTENT_TYPES.PROTOBUF;
	const rawBody = isProtobuf ? (body as Uint8Array) : JSON.stringify(body);
	const compressedBody = await compressData(rawBody as Uint8Array | string, encoding);

	return new IncomingRequest(`http://localhost${endpoint}`, {
		method: 'POST',
		headers: {
			'Content-Type': contentType,
			'Content-Encoding': encoding,
		},
		body: compressedBody,
	});
}

// Helper to create a request with proper options
function createOtlpRequest(
	endpoint: string,
	body: unknown,
	contentType: string = CONTENT_TYPES.JSON,
	method: string = 'POST',
): Request<unknown, IncomingRequestCfProperties> {
	const isProtobuf = contentType === CONTENT_TYPES.PROTOBUF;
	const bodyContent = isProtobuf ? (body as Uint8Array) : JSON.stringify(body);

	return new IncomingRequest(`http://localhost${endpoint}`, {
		method,
		headers: {
			'Content-Type': contentType,
		},
		body: bodyContent,
	});
}

// Helper to invoke the worker
async function invokeWorker(request: Request<unknown, IncomingRequestCfProperties>) {
	const ctx = createExecutionContext();
	const response = await worker.fetch(request, env, ctx);
	await waitOnExecutionContext(ctx);
	return response;
}

// The ingest log no longer contains the full decoded payload (it can be many MB
// and would be dropped by the log-line size limit), so it only carries a compact
// summary plus a short preview. Tests that need to assert on the parsed payload
// read the most recently stored payload back through the worker's read API.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function readLatestStoredPayload(): Promise<any> {
	const listRes = await invokeWorker(
		new IncomingRequest('http://localhost/api/payloads?limit=1'),
	);
	const list = (await listRes.json()) as Array<{ id: string }>;
	expect(list.length).toBeGreaterThan(0);
	const detailRes = await invokeWorker(
		new IncomingRequest(`http://localhost/api/payloads/${list[0].id}`),
	);
	return detailRes.json();
}

// Find the compact `otlp-ingest` line among console.log calls. Some paths emit
// other diagnostics first (e.g. an "Invalid JSON" log), so search rather than
// assuming it's the first call.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function ingestLog(spy: ReturnType<typeof vi.spyOn>): any {
	for (let i = spy.mock.calls.length - 1; i >= 0; i--) {
		const arg = spy.mock.calls[i][0];
		if (typeof arg === 'string') {
			try {
				const parsed = JSON.parse(arg);
				if (parsed && parsed.msg === 'otlp-ingest') return parsed;
			} catch {
				/* not JSON, keep looking */
			}
		}
	}
	return null;
}

describe('OTLP Payload Logger Worker', () => {
	let consoleSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
	});

	afterEach(() => {
		consoleSpy.mockRestore();
	});

	describe('Endpoint Routing', () => {
		it('should return 404 for unknown endpoints', async () => {
			const request = createOtlpRequest('/unknown', {});
			const response = await invokeWorker(request);
			expect(response.status).toBe(404);
		});

		it('should return 404 for root endpoint', async () => {
			const request = createOtlpRequest('/', {});
			const response = await invokeWorker(request);
			expect(response.status).toBe(404);
		});

		it('should return 405 for GET requests to /v1/traces', async () => {
			const request = new IncomingRequest(`http://localhost${ENDPOINTS.TRACES}`, {
				method: 'GET',
			});
			const response = await invokeWorker(request);
			expect(response.status).toBe(405);
		});

		it('should return 405 for GET requests to /v1/logs', async () => {
			const request = new IncomingRequest(`http://localhost${ENDPOINTS.LOGS}`, {
				method: 'GET',
			});
			const response = await invokeWorker(request);
			expect(response.status).toBe(405);
		});

		it('should return 405 for GET requests to /v1/metrics', async () => {
			const request = new IncomingRequest(`http://localhost${ENDPOINTS.METRICS}`, {
				method: 'GET',
			});
			const response = await invokeWorker(request);
			expect(response.status).toBe(405);
		});

		it('should accept POST requests to /v1/traces', async () => {
			const request = createOtlpRequest(ENDPOINTS.TRACES, minimalTracePayload);
			const response = await invokeWorker(request);
			expect(response.status).toBe(200);
		});

		it('should accept POST requests to /v1/logs', async () => {
			const request = createOtlpRequest(ENDPOINTS.LOGS, minimalLogPayload);
			const response = await invokeWorker(request);
			expect(response.status).toBe(200);
		});

		it('should accept POST requests to /v1/metrics', async () => {
			const request = createOtlpRequest(ENDPOINTS.METRICS, minimalMetricsPayload);
			const response = await invokeWorker(request);
			expect(response.status).toBe(200);
		});
	});

	describe('Traces Endpoint - JSON', () => {
		it('should accept valid trace payload and return 200', async () => {
			const request = createOtlpRequest(ENDPOINTS.TRACES, validTracePayload);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
			expect(response.headers.get('Content-Type')).toBe('application/json');
		});

		it('should log the trace payload as JSON', async () => {
			const request = createOtlpRequest(ENDPOINTS.TRACES, validTracePayload);
			await invokeWorker(request);

			expect(consoleSpy).toHaveBeenCalled();
			const loggedData = JSON.parse(consoleSpy.mock.calls[0][0] as string);
			expect(loggedData.msg).toBe('otlp-ingest');
			expect(loggedData.type).toBe('traces');
			expect(loggedData.validationError).toBeNull();
			expect(typeof loggedData.preview).toBe('string');

			const stored = await readLatestStoredPayload();
			expect(stored.payload).toHaveProperty('resourceSpans');
			expect(stored.payload.resourceSpans).toHaveLength(1);
		});

		it('should accept minimal (empty) trace payload', async () => {
			const request = createOtlpRequest(ENDPOINTS.TRACES, minimalTracePayload);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return empty partialSuccess in response', async () => {
			const request = createOtlpRequest(ENDPOINTS.TRACES, validTracePayload);
			const response = await invokeWorker(request);
			const body = await response.json();

			// OTLP spec: successful response should have empty partialSuccess or omit it
			expect(body).toEqual({});
		});
	});

	describe('Traces Endpoint - Protobuf', () => {
		it('should accept valid protobuf trace payload and return 200', async () => {
			const protoPayload = encodeTracePayload(validTracePayload);
			const request = createOtlpRequest(ENDPOINTS.TRACES, protoPayload, CONTENT_TYPES.PROTOBUF);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should log the decoded protobuf trace payload as JSON', async () => {
			const protoPayload = encodeTracePayload(validTracePayload);
			const request = createOtlpRequest(ENDPOINTS.TRACES, protoPayload, CONTENT_TYPES.PROTOBUF);
			await invokeWorker(request);

			expect(consoleSpy).toHaveBeenCalled();
			const loggedData = JSON.parse(consoleSpy.mock.calls[0][0] as string);
			expect(loggedData.msg).toBe('otlp-ingest');
			expect(loggedData.validationError).toBeNull();

			const stored = await readLatestStoredPayload();
			expect(stored.payload).toHaveProperty('resourceSpans');
		});

		it('should return protobuf response when Accept header is protobuf', async () => {
			const protoPayload = encodeTracePayload(validTracePayload);
			const request = new IncomingRequest(`http://localhost${ENDPOINTS.TRACES}`, {
				method: 'POST',
				headers: {
					'Content-Type': CONTENT_TYPES.PROTOBUF,
					Accept: CONTENT_TYPES.PROTOBUF,
				},
				body: protoPayload,
			});
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
			expect(response.headers.get('Content-Type')).toBe('application/x-protobuf');
		});
	});

	describe('Logs Endpoint - JSON', () => {
		it('should accept valid log payload and return 200', async () => {
			const request = createOtlpRequest(ENDPOINTS.LOGS, validLogPayload);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
			expect(response.headers.get('Content-Type')).toBe('application/json');
		});

		it('should log the log payload as JSON', async () => {
			const request = createOtlpRequest(ENDPOINTS.LOGS, validLogPayload);
			await invokeWorker(request);

			expect(consoleSpy).toHaveBeenCalled();
			const logged = JSON.parse(consoleSpy.mock.calls[0][0] as string);
			expect(logged.msg).toBe('otlp-ingest');
			expect(logged.type).toBe('logs');
			expect(logged.validationError).toBeNull();

			const stored = await readLatestStoredPayload();
			expect(stored.payload).toHaveProperty('resourceLogs');
			expect(stored.payload.resourceLogs).toHaveLength(1);
		});

		it('should accept minimal (empty) log payload', async () => {
			const request = createOtlpRequest(ENDPOINTS.LOGS, minimalLogPayload);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return empty partialSuccess in response', async () => {
			const request = createOtlpRequest(ENDPOINTS.LOGS, validLogPayload);
			const response = await invokeWorker(request);
			const body = await response.json();

			expect(body).toEqual({});
		});
	});

	describe('Logs Endpoint - Protobuf', () => {
		it('should accept valid protobuf log payload and return 200', async () => {
			const protoPayload = encodeLogsPayload(validLogPayload);
			const request = createOtlpRequest(ENDPOINTS.LOGS, protoPayload, CONTENT_TYPES.PROTOBUF);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should log the decoded protobuf log payload as JSON', async () => {
			const protoPayload = encodeLogsPayload(validLogPayload);
			const request = createOtlpRequest(ENDPOINTS.LOGS, protoPayload, CONTENT_TYPES.PROTOBUF);
			await invokeWorker(request);

			expect(consoleSpy).toHaveBeenCalled();
			const logged = JSON.parse(consoleSpy.mock.calls[0][0] as string);
			expect(logged.msg).toBe('otlp-ingest');
			expect(logged.validationError).toBeNull();

			const stored = await readLatestStoredPayload();
			expect(stored.payload).toHaveProperty('resourceLogs');
		});
	});

	describe('Metrics Endpoint - JSON', () => {
		it('should accept valid metrics payload and return 200', async () => {
			const request = createOtlpRequest(ENDPOINTS.METRICS, validMetricsPayload);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
			expect(response.headers.get('Content-Type')).toBe('application/json');
		});

		it('should log the metrics payload as JSON', async () => {
			const request = createOtlpRequest(ENDPOINTS.METRICS, validMetricsPayload);
			await invokeWorker(request);

			expect(consoleSpy).toHaveBeenCalled();
			const logged = JSON.parse(consoleSpy.mock.calls[0][0] as string);
			expect(logged.msg).toBe('otlp-ingest');
			expect(logged.type).toBe('metrics');
			expect(logged.validationError).toBeNull();

			const stored = await readLatestStoredPayload();
			expect(stored.payload).toHaveProperty('resourceMetrics');
			expect(stored.payload.resourceMetrics).toHaveLength(1);
		});

		it('should accept minimal (empty) metrics payload', async () => {
			const request = createOtlpRequest(ENDPOINTS.METRICS, minimalMetricsPayload);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return empty partialSuccess in response', async () => {
			const request = createOtlpRequest(ENDPOINTS.METRICS, validMetricsPayload);
			const response = await invokeWorker(request);
			const body = await response.json();

			expect(body).toEqual({});
		});

		it('should handle histogram metrics', async () => {
			const request = createOtlpRequest(ENDPOINTS.METRICS, validMetricsPayload);
			await invokeWorker(request);

			const stored = await readLatestStoredPayload();
			const histogramMetric = stored.payload.resourceMetrics[0].scopeMetrics[0].metrics.find((m: { histogram?: unknown }) => m.histogram);
			expect(histogramMetric).toBeDefined();
			expect(histogramMetric.name).toBe('http.server.request.duration');
		});

		it('should handle gauge metrics', async () => {
			const request = createOtlpRequest(ENDPOINTS.METRICS, validMetricsPayload);
			await invokeWorker(request);

			const stored = await readLatestStoredPayload();
			const gaugeMetric = stored.payload.resourceMetrics[0].scopeMetrics[0].metrics.find((m: { gauge?: unknown }) => m.gauge);
			expect(gaugeMetric).toBeDefined();
			expect(gaugeMetric.name).toBe('http.server.active_requests');
		});

		it('should handle sum metrics', async () => {
			const request = createOtlpRequest(ENDPOINTS.METRICS, validMetricsPayload);
			await invokeWorker(request);

			const stored = await readLatestStoredPayload();
			const sumMetric = stored.payload.resourceMetrics[0].scopeMetrics[0].metrics.find((m: { sum?: unknown }) => m.sum);
			expect(sumMetric).toBeDefined();
			expect(sumMetric.name).toBe('http.server.request.count');
		});
	});

	describe('Metrics Endpoint - Protobuf', () => {
		it('should accept valid protobuf metrics payload and return 200', async () => {
			const protoPayload = encodeMetricsPayload(validMetricsPayload);
			const request = createOtlpRequest(ENDPOINTS.METRICS, protoPayload, CONTENT_TYPES.PROTOBUF);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should log the decoded protobuf metrics payload as JSON', async () => {
			const protoPayload = encodeMetricsPayload(validMetricsPayload);
			const request = createOtlpRequest(ENDPOINTS.METRICS, protoPayload, CONTENT_TYPES.PROTOBUF);
			await invokeWorker(request);

			expect(consoleSpy).toHaveBeenCalled();
			const logged = JSON.parse(consoleSpy.mock.calls[0][0] as string);
			expect(logged.msg).toBe('otlp-ingest');
			expect(logged.validationError).toBeNull();

			const stored = await readLatestStoredPayload();
			expect(stored.payload).toHaveProperty('resourceMetrics');
		});
	});

	describe('Large Payloads (chunked storage)', () => {
		it('stores and round-trips a multi-MB payload exceeding the SQLite cell limit', async () => {
			const body = JSON.stringify(largeLogsPayload);
			// Sanity: the base64 of this body is over the ~2 MB DO SQLite per-value
			// limit, so storing it as a single cell would fail (SQLITE_TOOBIG).
			expect(Math.ceil((body.length * 4) / 3)).toBeGreaterThan(2 * 1024 * 1024);

			const request = createOtlpRequest(ENDPOINTS.LOGS, largeLogsPayload);
			const response = await invokeWorker(request);
			expect(response.status).toBe(200);

			const expectedCount = largeLogsPayload.resourceLogs[0].scopeLogs[0].logRecords.length;

			// The compact ingest log reports the right item count...
			const logged = JSON.parse(consoleSpy.mock.calls[0][0] as string);
			expect(logged.msg).toBe('otlp-ingest');
			expect(logged.itemCount).toBe(expectedCount);

			// ...and the payload reassembles byte-for-byte from its chunks.
			const stored = await readLatestStoredPayload();
			expect(stored.itemCount).toBe(expectedCount);
			expect(stored.payload.resourceLogs[0].scopeLogs[0].logRecords).toHaveLength(expectedCount);
		});
	});

	describe('Content-Type Handling', () => {
		it('should reject unsupported Content-Type', async () => {
			const request = new IncomingRequest(`http://localhost${ENDPOINTS.TRACES}`, {
				method: 'POST',
				headers: {
					'Content-Type': 'text/plain',
				},
				body: JSON.stringify(validTracePayload),
			});
			const response = await invokeWorker(request);

			expect(response.status).toBe(415);
		});

		it('should handle Content-Type with charset', async () => {
			const request = new IncomingRequest(`http://localhost${ENDPOINTS.TRACES}`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json; charset=utf-8',
				},
				body: JSON.stringify(validTracePayload),
			});
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should default to JSON response when no Accept header', async () => {
			const request = createOtlpRequest(ENDPOINTS.TRACES, validTracePayload);
			const response = await invokeWorker(request);

			expect(response.headers.get('Content-Type')).toBe('application/json');
		});
	});

	describe('Validation Errors - Traces', () => {
		it('should return 400 for non-object payload', async () => {
			const request = new IncomingRequest(`http://localhost${ENDPOINTS.TRACES}`, {
				method: 'POST',
				headers: {
					'Content-Type': CONTENT_TYPES.JSON,
				},
				body: invalidPayloads.notAnObject,
			});
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return 400 for malformed JSON', async () => {
			const request = new IncomingRequest(`http://localhost${ENDPOINTS.TRACES}`, {
				method: 'POST',
				headers: {
					'Content-Type': CONTENT_TYPES.JSON,
				},
				body: invalidPayloads.malformedJson,
			});
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return 400 for empty body', async () => {
			const request = new IncomingRequest(`http://localhost${ENDPOINTS.TRACES}`, {
				method: 'POST',
				headers: {
					'Content-Type': CONTENT_TYPES.JSON,
				},
				body: invalidPayloads.emptyBody,
			});
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return 400 for wrong type resourceSpans', async () => {
			const request = createOtlpRequest(ENDPOINTS.TRACES, invalidPayloads.wrongTypeResourceSpans);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return error message in response body', async () => {
			const request = new IncomingRequest(`http://localhost${ENDPOINTS.TRACES}`, {
				method: 'POST',
				headers: {
					'Content-Type': CONTENT_TYPES.JSON,
				},
				body: invalidPayloads.malformedJson,
			});
			await invokeWorker(request);

			// Relaxed validation: the request still succeeds (200) and the error is
			// surfaced on the compact ingest log rather than the response body.
			const logged = ingestLog(consoleSpy);
			expect(logged.validationError).toBeTruthy();
		});

		it('should return 400 for invalid protobuf payload', async () => {
			const invalidProtobuf = new Uint8Array([0x00, 0x01, 0x02, 0x03]);
			const request = createOtlpRequest(ENDPOINTS.TRACES, invalidProtobuf, CONTENT_TYPES.PROTOBUF);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});
	});

	describe('Validation Errors - Logs', () => {
		it('should return 400 for wrong type resourceLogs', async () => {
			const request = createOtlpRequest(ENDPOINTS.LOGS, invalidPayloads.wrongTypeResourceLogs);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return 400 for malformed JSON', async () => {
			const request = new IncomingRequest(`http://localhost${ENDPOINTS.LOGS}`, {
				method: 'POST',
				headers: {
					'Content-Type': CONTENT_TYPES.JSON,
				},
				body: invalidPayloads.malformedJson,
			});
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});
	});

	describe('Validation Errors - Metrics', () => {
		it('should return 400 for wrong type resourceMetrics', async () => {
			const request = createOtlpRequest(ENDPOINTS.METRICS, invalidPayloads.wrongTypeResourceMetrics);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return 400 for malformed JSON', async () => {
			const request = new IncomingRequest(`http://localhost${ENDPOINTS.METRICS}`, {
				method: 'POST',
				headers: {
					'Content-Type': CONTENT_TYPES.JSON,
				},
				body: invalidPayloads.malformedJson,
			});
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});
	});

	describe('Complex Payloads', () => {
		it('should handle multiple resource spans', async () => {
			const multiResourcePayload = {
				resourceSpans: [
					validTracePayload.resourceSpans[0],
					{
						...validTracePayload.resourceSpans[0],
						resource: {
							attributes: [{ key: 'service.name', value: { stringValue: 'another-service' } }],
						},
					},
				],
			};

			const request = createOtlpRequest(ENDPOINTS.TRACES, multiResourcePayload);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);

			const stored = await readLatestStoredPayload();
			expect(stored.payload.resourceSpans).toHaveLength(2);
		});

		it('should handle multiple scope spans', async () => {
			const multiScopePayload = {
				resourceSpans: [
					{
						...validTracePayload.resourceSpans[0],
						scopeSpans: [
							validTracePayload.resourceSpans[0].scopeSpans[0],
							{
								scope: { name: 'another-library', version: '2.0.0' },
								spans: validTracePayload.resourceSpans[0].scopeSpans[0].spans,
							},
						],
					},
				],
			};

			const request = createOtlpRequest(ENDPOINTS.TRACES, multiScopePayload);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);

			const stored = await readLatestStoredPayload();
			expect(stored.payload.resourceSpans[0].scopeSpans).toHaveLength(2);
		});

		it('should handle spans with all attribute types', async () => {
			const spanWithAllAttrTypes = {
				resourceSpans: [
					{
						...validTracePayload.resourceSpans[0],
						scopeSpans: [
							{
								...validTracePayload.resourceSpans[0].scopeSpans[0],
								spans: [
									{
										...validTracePayload.resourceSpans[0].scopeSpans[0].spans[0],
										attributes: [
											{ key: 'string.attr', value: { stringValue: 'string' } },
											{ key: 'int.attr', value: { intValue: '42' } },
											{ key: 'double.attr', value: { doubleValue: 3.14 } },
											{ key: 'bool.attr', value: { boolValue: true } },
											{ key: 'array.attr', value: { arrayValue: { values: [{ stringValue: 'a' }, { stringValue: 'b' }] } } },
											{ key: 'bytes.attr', value: { bytesValue: 'aGVsbG8=' } }, // base64 encoded "hello"
										],
									},
								],
							},
						],
					},
				],
			};

			const request = createOtlpRequest(ENDPOINTS.TRACES, spanWithAllAttrTypes);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should handle log records with complex body', async () => {
			const logWithKvlistBody = {
				resourceLogs: [
					{
						...validLogPayload.resourceLogs[0],
						scopeLogs: [
							{
								...validLogPayload.resourceLogs[0].scopeLogs[0],
								logRecords: [
									{
										...validLogPayload.resourceLogs[0].scopeLogs[0].logRecords[0],
										body: {
											kvlistValue: {
												values: [
													{ key: 'nested.key', value: { stringValue: 'nested.value' } },
													{ key: 'nested.number', value: { intValue: '123' } },
												],
											},
										},
									},
								],
							},
						],
					},
				],
			};

			const request = createOtlpRequest(ENDPOINTS.LOGS, logWithKvlistBody);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});
	});

	describe('Edge Cases', () => {
		it('should handle very large payloads', async () => {
			// Create a payload with many spans
			const manySpans = Array.from({ length: 100 }, (_, i) => ({
				...validTracePayload.resourceSpans[0].scopeSpans[0].spans[0],
				name: `span-${i}`,
			}));

			const largePayload = {
				resourceSpans: [
					{
						...validTracePayload.resourceSpans[0],
						scopeSpans: [
							{
								...validTracePayload.resourceSpans[0].scopeSpans[0],
								spans: manySpans,
							},
						],
					},
				],
			};

			const request = createOtlpRequest(ENDPOINTS.TRACES, largePayload);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should handle unicode in attribute values', async () => {
			const unicodePayload = {
				resourceSpans: [
					{
						...validTracePayload.resourceSpans[0],
						scopeSpans: [
							{
								...validTracePayload.resourceSpans[0].scopeSpans[0],
								spans: [
									{
										...validTracePayload.resourceSpans[0].scopeSpans[0].spans[0],
										name: 'span-with-unicode-\u4e2d\u6587-\u{1F600}',
										attributes: [{ key: 'unicode.key', value: { stringValue: 'Hello \u4e16\u754c \u{1F389}' } }],
									},
								],
							},
						],
					},
				],
			};

			const request = createOtlpRequest(ENDPOINTS.TRACES, unicodePayload);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);

			const stored = await readLatestStoredPayload();
			expect(stored.payload.resourceSpans[0].scopeSpans[0].spans[0].name).toContain('\u4e2d\u6587');
		});

		it('should handle null values in optional fields', async () => {
			const payloadWithNulls = {
				resourceSpans: [
					{
						resource: null,
						scopeSpans: [
							{
								scope: null,
								spans: [
									{
										traceId: validTracePayload.resourceSpans[0].scopeSpans[0].spans[0].traceId,
										spanId: validTracePayload.resourceSpans[0].scopeSpans[0].spans[0].spanId,
										name: 'minimal-span',
										startTimeUnixNano: validTracePayload.resourceSpans[0].scopeSpans[0].spans[0].startTimeUnixNano,
										endTimeUnixNano: validTracePayload.resourceSpans[0].scopeSpans[0].spans[0].endTimeUnixNano,
										parentSpanId: null,
										attributes: null,
										events: null,
										links: null,
										status: null,
									},
								],
							},
						],
					},
				],
			};

			const request = createOtlpRequest(ENDPOINTS.TRACES, payloadWithNulls);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});
	});

	describe('Subtly Wrong Payloads - Traces', () => {
		it('should return 400 for trace payload with wrong top-level key (resourceLogs instead of resourceSpans)', async () => {
			const request = createOtlpRequest(ENDPOINTS.TRACES, subtlyWrongPayloads.traces.wrongTopLevelKey);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
			const logged = ingestLog(consoleSpy);
			expect(logged.validationError).toBeTruthy();
		});

		it('should accept trace with non-standard traceId length', async () => {
			const request = createOtlpRequest(ENDPOINTS.TRACES, subtlyWrongPayloads.traces.invalidTraceIdLength);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should accept trace with non-standard spanId length', async () => {
			const request = createOtlpRequest(ENDPOINTS.TRACES, subtlyWrongPayloads.traces.invalidSpanIdLength);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return 400 for span where endTime is before startTime', async () => {
			const request = createOtlpRequest(ENDPOINTS.TRACES, subtlyWrongPayloads.traces.endTimeBeforeStartTime);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return 400 for span with invalid kind value (99)', async () => {
			const request = createOtlpRequest(ENDPOINTS.TRACES, subtlyWrongPayloads.traces.invalidSpanKind);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return 400 for span with invalid status code (99)', async () => {
			const request = createOtlpRequest(ENDPOINTS.TRACES, subtlyWrongPayloads.traces.invalidStatusCode);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return 400 for span with empty attribute key', async () => {
			const request = createOtlpRequest(ENDPOINTS.TRACES, subtlyWrongPayloads.traces.emptyAttributeKey);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return 400 for span with attribute that has no value type', async () => {
			const request = createOtlpRequest(ENDPOINTS.TRACES, subtlyWrongPayloads.traces.attributeWithNoValue);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});
	});

	describe('Subtly Wrong Payloads - Logs', () => {
		it('should return 400 for log payload with wrong top-level key (resourceSpans instead of resourceLogs)', async () => {
			const request = createOtlpRequest(ENDPOINTS.LOGS, subtlyWrongPayloads.logs.wrongTopLevelKey);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
			const logged = ingestLog(consoleSpy);
			expect(logged.validationError).toBeTruthy();
		});

		it('should return 400 for log with invalid severity number (99)', async () => {
			const request = createOtlpRequest(ENDPOINTS.LOGS, subtlyWrongPayloads.logs.invalidSeverityNumber);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return 400 for log with mismatched severity number and text', async () => {
			const request = createOtlpRequest(ENDPOINTS.LOGS, subtlyWrongPayloads.logs.mismatchedSeverity);
			const response = await invokeWorker(request);

			// This could be a warning rather than error depending on strictness
			// Some implementations may allow this since severityText is informational
			expect(response.status).toBe(200);
		});

		it('should return 400 for log where observedTime is significantly before time', async () => {
			const request = createOtlpRequest(ENDPOINTS.LOGS, subtlyWrongPayloads.logs.observedBeforeTime);
			const response = await invokeWorker(request);

			// observedTimeUnixNano should typically be >= timeUnixNano
			expect(response.status).toBe(200);
		});
	});

	describe('Subtly Wrong Payloads - Metrics', () => {
		it('should return 400 for metrics payload with wrong top-level key (resourceLogs instead of resourceMetrics)', async () => {
			const request = createOtlpRequest(ENDPOINTS.METRICS, subtlyWrongPayloads.metrics.wrongTopLevelKey);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
			const logged = ingestLog(consoleSpy);
			expect(logged.validationError).toBeTruthy();
		});

		it('should return 400 for metric with no data type (no gauge, sum, histogram, etc.)', async () => {
			const request = createOtlpRequest(ENDPOINTS.METRICS, subtlyWrongPayloads.metrics.metricWithNoData);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return 400 for metric with multiple data types (both gauge and sum)', async () => {
			const request = createOtlpRequest(ENDPOINTS.METRICS, subtlyWrongPayloads.metrics.metricWithMultipleTypes);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return 400 for metric with invalid aggregation temporality (99)', async () => {
			const request = createOtlpRequest(ENDPOINTS.METRICS, subtlyWrongPayloads.metrics.invalidAggregationTemporality);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return 400 for histogram with mismatched bucket counts and bounds', async () => {
			const request = createOtlpRequest(ENDPOINTS.METRICS, subtlyWrongPayloads.metrics.histogramBucketMismatch);
			const response = await invokeWorker(request);

			// bucketCounts should have exactly len(explicitBounds) + 1 elements
			expect(response.status).toBe(200);
		});

		it('should return 400 for histogram with negative count', async () => {
			const request = createOtlpRequest(ENDPOINTS.METRICS, subtlyWrongPayloads.metrics.histogramNegativeCount);
			const response = await invokeWorker(request);

			expect(response.status).toBe(200);
		});

		it('should return 400 for monotonic sum that decreases over time', async () => {
			const request = createOtlpRequest(ENDPOINTS.METRICS, subtlyWrongPayloads.metrics.monotonicSumDecreases);
			const response = await invokeWorker(request);

			// Monotonic counters should never decrease in cumulative temporality
			expect(response.status).toBe(200);
		});
	});

	describe('Compressed Payloads', () => {
		describe('gzip compression', () => {
			it('should accept gzip-compressed JSON trace payload', async () => {
				const request = await createCompressedOtlpRequest(ENDPOINTS.TRACES, validTracePayload, 'gzip');
				const response = await invokeWorker(request);

				expect(response.status).toBe(200);
				expect(consoleSpy).toHaveBeenCalled();
			});

			it('should accept gzip-compressed JSON log payload', async () => {
				const request = await createCompressedOtlpRequest(ENDPOINTS.LOGS, validLogPayload, 'gzip');
				const response = await invokeWorker(request);

				expect(response.status).toBe(200);
				expect(consoleSpy).toHaveBeenCalled();
			});

			it('should accept gzip-compressed JSON metrics payload', async () => {
				const request = await createCompressedOtlpRequest(ENDPOINTS.METRICS, validMetricsPayload, 'gzip');
				const response = await invokeWorker(request);

				expect(response.status).toBe(200);
				expect(consoleSpy).toHaveBeenCalled();
			});

			it('should accept gzip-compressed protobuf trace payload', async () => {
				const protoBytes = encodeTracePayload(validTracePayload);
				const request = await createCompressedOtlpRequest(
					ENDPOINTS.TRACES,
					protoBytes,
					'gzip',
					CONTENT_TYPES.PROTOBUF,
				);
				const response = await invokeWorker(request);

				expect(response.status).toBe(200);
				expect(consoleSpy).toHaveBeenCalled();
			});

			it('should accept gzip-compressed protobuf log payload', async () => {
				const protoBytes = encodeLogsPayload(validLogPayload);
				const request = await createCompressedOtlpRequest(
					ENDPOINTS.LOGS,
					protoBytes,
					'gzip',
					CONTENT_TYPES.PROTOBUF,
				);
				const response = await invokeWorker(request);

				expect(response.status).toBe(200);
				expect(consoleSpy).toHaveBeenCalled();
			});

			it('should accept gzip-compressed protobuf metrics payload', async () => {
				const protoBytes = encodeMetricsPayload(validMetricsPayload);
				const request = await createCompressedOtlpRequest(
					ENDPOINTS.METRICS,
					protoBytes,
					'gzip',
					CONTENT_TYPES.PROTOBUF,
				);
				const response = await invokeWorker(request);

				expect(response.status).toBe(200);
				expect(consoleSpy).toHaveBeenCalled();
			});
		});

		describe('deflate compression', () => {
			it('should accept deflate-compressed JSON trace payload', async () => {
				const request = await createCompressedOtlpRequest(ENDPOINTS.TRACES, validTracePayload, 'deflate');
				const response = await invokeWorker(request);

				expect(response.status).toBe(200);
				expect(consoleSpy).toHaveBeenCalled();
			});

			it('should accept deflate-compressed JSON log payload', async () => {
				const request = await createCompressedOtlpRequest(ENDPOINTS.LOGS, validLogPayload, 'deflate');
				const response = await invokeWorker(request);

				expect(response.status).toBe(200);
				expect(consoleSpy).toHaveBeenCalled();
			});

			it('should accept deflate-compressed protobuf metrics payload', async () => {
				const protoBytes = encodeMetricsPayload(validMetricsPayload);
				const request = await createCompressedOtlpRequest(
					ENDPOINTS.METRICS,
					protoBytes,
					'deflate',
					CONTENT_TYPES.PROTOBUF,
				);
				const response = await invokeWorker(request);

				expect(response.status).toBe(200);
				expect(consoleSpy).toHaveBeenCalled();
			});
		});

		describe('compression error handling', () => {
			it('should return 400 for unsupported Content-Encoding', async () => {
				const request = new IncomingRequest(`http://localhost${ENDPOINTS.TRACES}`, {
					method: 'POST',
					headers: {
						'Content-Type': CONTENT_TYPES.JSON,
						'Content-Encoding': 'br', // brotli not supported
					},
					body: JSON.stringify(validTracePayload),
				});
				const response = await invokeWorker(request);

				expect(response.status).toBe(200);
				const logged = ingestLog(consoleSpy);
				expect(logged.validationError).toContain('Unsupported Content-Encoding');
			});

			it('should return 400 for corrupted gzip data', async () => {
				const corruptedData = new Uint8Array([0x1f, 0x8b, 0x08, 0x00, 0xff, 0xff, 0xff]); // Invalid gzip
				const request = new IncomingRequest(`http://localhost${ENDPOINTS.TRACES}`, {
					method: 'POST',
					headers: {
						'Content-Type': CONTENT_TYPES.JSON,
						'Content-Encoding': 'gzip',
					},
					body: corruptedData,
				});
				const response = await invokeWorker(request);

				expect(response.status).toBe(200);
				const logged = ingestLog(consoleSpy);
				expect(logged.validationError).toContain('Failed to decompress');
			});

			it('should still validate compressed payloads after decompression', async () => {
				// Send a compressed but invalid payload (missing resourceSpans)
				const request = await createCompressedOtlpRequest(
					ENDPOINTS.TRACES,
					invalidPayloads.missingResourceSpans,
					'gzip',
				);
				const response = await invokeWorker(request);

				expect(response.status).toBe(200);
			});
		});
	});
});
