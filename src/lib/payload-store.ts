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
    this.ctx.storage.sql.exec(
      `INSERT OR REPLACE INTO payloads
        (id, received_at, received_at_iso, type, service_name, item_count, size, content_type, payload_b64, validation_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      row.id,
      ts,
      row.receivedAt,
      row.type,
      row.serviceName || null,
      row.itemCount,
      row.size,
      row.contentType,
      row.payloadB64,
      row.validationError || null,
    );

    // Enforce hard cap (keep newest N).
    this.ctx.storage.sql.exec(
      `DELETE FROM payloads WHERE id NOT IN (
         SELECT id FROM payloads ORDER BY received_at DESC LIMIT ?
       )`,
      this.maxPayloads,
    );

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
    return {
      id: r.id,
      receivedAt: r.received_at_iso,
      type: r.type as PayloadType,
      serviceName: r.service_name ?? '',
      itemCount: Number(r.item_count),
      size: Number(r.size),
      contentType: r.content_type as OtlpContentType,
      payloadB64: r.payload_b64,
      validationError: r.validation_error ?? undefined,
    };
  }

  /** Delete all payloads. Returns the number removed. */
  clear(): number {
    const before = this.count();
    this.ctx.storage.sql.exec(`DELETE FROM payloads`);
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
    if (this.count() > 0) {
      await this.ctx.storage.setAlarm(Date.now() + PRUNE_INTERVAL_MS);
    }
  }
}
