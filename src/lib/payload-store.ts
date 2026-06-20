/**
 * PayloadStore Durable Object
 *
 * Stores received OTLP payloads in the DO's embedded SQLite database. A single
 * global instance is used (volume is low — handfuls of payloads/second at most),
 * which keeps listing trivial and reads/writes instant.
 *
 * Retention is bounded two ways:
 *   - a hard row cap enforced on every insert (newest N kept)
 *   - an age-based sweep run via an alarm
 *
 * The original (decompressed) request body is stored base64-encoded together
 * with its content type, so the exact original OTLP payload can be recreated.
 */

import { DurableObject } from 'cloudflare:workers';
import type { PayloadType, PayloadMetadata, OtlpContentType } from './types';

/** A full stored row, including the raw payload bytes (base64). */
export interface StoredRow {
  id: string;
  receivedAt: string;
  type: PayloadType;
  serviceName: string;
  itemCount: number;
  size: number;
  contentType: OtlpContentType;
  payloadB64: string;
  validationError?: string;
}

type PayloadRow = {
  id: string;
  received_at: number;
  received_at_iso: string;
  type: string;
  service_name: string | null;
  item_count: number;
  size: number;
  content_type: string;
  payload_b64: string;
  validation_error: string | null;
};

const DEFAULT_MAX_PAYLOADS = 5000;
const DEFAULT_RETENTION_HOURS = 168; // 7 days
const PRUNE_INTERVAL_MS = 60 * 60 * 1000; // hourly age sweep
/**
 * Max characters per payload chunk row. The base64 body is split across rows so
 * that no single SQLite value approaches the Durable Object cell-size limit
 * (~2 MB), which otherwise throws `SQLITE_TOOBIG` and drops the payload.
 */
const CHUNK_SIZE = 900_000;

export class PayloadStore extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS payloads (
          id TEXT PRIMARY KEY,
          received_at INTEGER NOT NULL,
          received_at_iso TEXT NOT NULL,
          type TEXT NOT NULL,
          service_name TEXT,
          item_count INTEGER NOT NULL,
          size INTEGER NOT NULL,
          content_type TEXT NOT NULL,
          payload_b64 TEXT NOT NULL,
          validation_error TEXT
        )
      `);
      this.ctx.storage.sql.exec(
        `CREATE INDEX IF NOT EXISTS idx_payloads_received_at ON payloads(received_at)`,
      );
      // Raw payload bytes (base64) are stored here, split into bounded chunks so
      // a single SQLite value never hits the cell-size limit (SQLITE_TOOBIG).
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS payload_chunks (
          id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          chunk TEXT NOT NULL,
          PRIMARY KEY (id, seq)
        )
      `);
      // Defensive migration for DBs created before validation_error existed.
      try {
        this.ctx.storage.sql.exec(`ALTER TABLE payloads ADD COLUMN validation_error TEXT`);
      } catch {
        // Column already exists — ignore.
      }
    });
  }

  private get maxPayloads(): number {
    const v = parseInt(this.env.PAYLOAD_MAX_COUNT ?? '', 10);
    return Number.isFinite(v) && v > 0 ? v : DEFAULT_MAX_PAYLOADS;
  }

  private get retentionMs(): number {
    const v = parseInt(this.env.PAYLOAD_RETENTION_HOURS ?? '', 10);
    const hours = Number.isFinite(v) && v > 0 ? v : DEFAULT_RETENTION_HOURS;
    return hours * 60 * 60 * 1000;
  }

  /** Insert a payload and enforce the row cap. */
  async put(row: StoredRow): Promise<void> {
    const ts = new Date(row.receivedAt).getTime();
    const sql = this.ctx.storage.sql;

    // Metadata row. The raw payload is kept in payload_chunks (see below), so the
    // legacy inline payload_b64 column is written empty for new rows.
    sql.exec(
      `INSERT OR REPLACE INTO payloads
        (id, received_at, received_at_iso, type, service_name, item_count, size, content_type, payload_b64, validation_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?)`,
      row.id,
      ts,
      row.receivedAt,
      row.type,
      row.serviceName || null,
      row.itemCount,
      row.size,
      row.contentType,
      row.validationError || null,
    );

    // Replace any prior chunks for this id, then store the payload split into
    // bounded chunks so no single SQLite value exceeds the cell-size limit.
    sql.exec(`DELETE FROM payload_chunks WHERE id = ?`, row.id);
    const b64 = row.payloadB64;
    for (let seq = 0, off = 0; off < b64.length; seq++, off += CHUNK_SIZE) {
      sql.exec(
        `INSERT INTO payload_chunks (id, seq, chunk) VALUES (?, ?, ?)`,
        row.id,
        seq,
        b64.slice(off, off + CHUNK_SIZE),
      );
    }

    // Enforce hard cap (keep newest N), then drop chunks for any evicted ids.
    sql.exec(
      `DELETE FROM payloads WHERE id NOT IN (
         SELECT id FROM payloads ORDER BY received_at DESC LIMIT ?
       )`,
      this.maxPayloads,
    );
    sql.exec(`DELETE FROM payload_chunks WHERE id NOT IN (SELECT id FROM payloads)`);

    // Make sure the age-based sweep is scheduled.
    if ((await this.ctx.storage.getAlarm()) === null) {
      await this.ctx.storage.setAlarm(Date.now() + PRUNE_INTERVAL_MS);
    }
  }

  /** List payload metadata (newest first), optionally filtered by service. */
  list(limit = 100, service?: string): PayloadMetadata[] {
    const lim = Math.max(1, Math.min(limit, 10000));
    const rows = service
      ? this.ctx.storage.sql
          .exec<PayloadRow>(
            `SELECT id, received_at_iso, type, service_name, item_count, size, validation_error
             FROM payloads WHERE service_name = ? ORDER BY received_at DESC LIMIT ?`,
            service,
            lim,
          )
          .toArray()
      : this.ctx.storage.sql
          .exec<PayloadRow>(
            `SELECT id, received_at_iso, type, service_name, item_count, size, validation_error
             FROM payloads ORDER BY received_at DESC LIMIT ?`,
            lim,
          )
          .toArray();

    return rows.map((r) => ({
      id: r.id,
      type: r.type as PayloadType,
      receivedAt: r.received_at_iso,
      size: Number(r.size),
      serviceName: r.service_name ?? undefined,
      itemCount: Number(r.item_count),
      validationError: r.validation_error ?? undefined,
    }));
  }

  /** The set of distinct service names currently stored (sorted). */
  services(): string[] {
    const rows = this.ctx.storage.sql
      .exec<{ service_name: string | null }>(
        `SELECT DISTINCT service_name FROM payloads WHERE service_name IS NOT NULL ORDER BY service_name ASC`,
      )
      .toArray();
    return rows.map((r) => r.service_name as string);
  }

  /** Fetch a single full row by id, or null. */
  get(id: string): StoredRow | null {
    const rows = this.ctx.storage.sql
      .exec<PayloadRow>(
        `SELECT id, received_at_iso, type, service_name, item_count, size, content_type, payload_b64, validation_error
         FROM payloads WHERE id = ? LIMIT 1`,
        id,
      )
      .toArray();
    if (rows.length === 0) return null;
    const r = rows[0];

    // Reassemble the payload from its chunks (ordered). Fall back to the legacy
    // inline column for rows written before chunked storage.
    const chunkRows = this.ctx.storage.sql
      .exec<{ chunk: string }>(
        `SELECT chunk FROM payload_chunks WHERE id = ? ORDER BY seq ASC`,
        id,
      )
      .toArray();
    const payloadB64 = chunkRows.length > 0 ? chunkRows.map((c) => c.chunk).join('') : r.payload_b64;

    return {
      id: r.id,
      receivedAt: r.received_at_iso,
      type: r.type as PayloadType,
      serviceName: r.service_name ?? '',
      itemCount: Number(r.item_count),
      size: Number(r.size),
      contentType: r.content_type as OtlpContentType,
      payloadB64,
      validationError: r.validation_error ?? undefined,
    };
  }

  /** Delete all payloads. Returns the number removed. */
  clear(): number {
    const before = this.count();
    this.ctx.storage.sql.exec(`DELETE FROM payloads`);
    this.ctx.storage.sql.exec(`DELETE FROM payload_chunks`);
    return before;
  }

  /** Total number of stored payloads. */
  count(): number {
    return Number(
      this.ctx.storage.sql.exec<{ c: number }>(`SELECT COUNT(*) AS c FROM payloads`).one().c,
    );
  }

  /** Age-based retention sweep. */
  async alarm(): Promise<void> {
    const cutoff = Date.now() - this.retentionMs;
    this.ctx.storage.sql.exec(`DELETE FROM payloads WHERE received_at < ?`, cutoff);
    this.ctx.storage.sql.exec(`DELETE FROM payload_chunks WHERE id NOT IN (SELECT id FROM payloads)`);
    if (this.count() > 0) {
      await this.ctx.storage.setAlarm(Date.now() + PRUNE_INTERVAL_MS);
    }
  }
}
