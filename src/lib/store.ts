/**
 * Thin client over the PayloadStore Durable Object.
 *
 * A single global DO instance holds everything (low volume), so routing is a
 * fixed name. The detail read recreates the decoded OTLP object from the stored
 * raw bytes.
 */

import type { PayloadMetadata, StoredPayload } from './types';
import type { PayloadStore, StoredRow } from './payload-store';
import { base64ToBytes } from './payload';
import { decodePayload } from './otlp/parsing';

const GLOBAL_INSTANCE = 'global';

function stub(env: Env): DurableObjectStub<PayloadStore> {
  return env.PAYLOAD_STORE.getByName(GLOBAL_INSTANCE);
}

/** Persist a payload row. */
export async function storePayload(env: Env, row: StoredRow): Promise<void> {
  await stub(env).put(row);
}

/** List payload metadata (newest first), optionally filtered by service. */
export async function listPayloads(
  env: Env,
  limit = 100,
  service?: string,
): Promise<PayloadMetadata[]> {
  return stub(env).list(limit, service);
}

/** Distinct service names currently stored. */
export async function listServices(env: Env): Promise<string[]> {
  return stub(env).services();
}

/** Fetch one payload and recreate the decoded OTLP object from stored bytes. */
export async function getPayload(env: Env, id: string): Promise<StoredPayload | null> {
  const row = await stub(env).get(id);
  if (!row) return null;

  let payload: unknown = null;
  if (row.payloadB64) {
    const bytes = base64ToBytes(row.payloadB64);
    const { payload: decoded } = await decodePayload(bytes, row.contentType, row.type);
    payload = decoded;
  }

  return {
    id: row.id,
    type: row.type,
    receivedAt: row.receivedAt,
    size: row.size,
    serviceName: row.serviceName || undefined,
    itemCount: row.itemCount,
    validationError: row.validationError,
    payload,
  };
}

/** Delete all payloads; returns the number removed. */
export async function clearPayloads(env: Env): Promise<number> {
  return stub(env).clear();
}
