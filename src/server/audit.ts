import crypto from 'node:crypto';
import { DB, all, get, now, run } from './db.js';

export type Via = 'user' | 'agent' | 'import' | 'system' | 'mcp';
export interface Actor {
  id: number | null;
  name: string;
  role?: 'admin' | 'member';
}
export interface Ctx {
  db: DB;
  actor: Actor;
  via: Via;
  dataDir: string;
  /** why the change is made, when the person gave a reason; stored with the audit row */
  reason?: string;
}

export const systemCtx = (db: DB, dataDir: string): Ctx => ({ db, actor: { id: null, name: 'system' }, via: 'system', dataDir });

const GENESIS = '0'.repeat(64);

function rowHash(r: {
  at: string; actor_id: number | null; actor_name: string; via: string; action: string; entity: string;
  entity_id: number | null; before: string | null; after: string | null; prev_hash: string; reason?: string | null;
}): string {
  const fields: unknown[] = [r.at, r.actor_id, r.actor_name, r.via, r.action, r.entity, r.entity_id, r.before, r.after, r.prev_hash];
  // rows written before reasons existed carry none, and keep the fingerprint they were given
  if (r.reason != null) fields.push(r.reason);
  const payload = JSON.stringify(fields);
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export const MAX_REASON = 500;
export function cleanReason(reason: unknown): string | null {
  const r = typeof reason === 'string' ? reason.trim().slice(0, MAX_REASON) : '';
  return r || null;
}

/** Append one row to the audit log. Call inside the same transaction as the change it records. */
export function audit(ctx: Ctx, action: string, entity: string, entityId: number | null, before: unknown, after: unknown): void {
  const last = get<{ hash: string }>(ctx.db, 'SELECT hash FROM audit ORDER BY id DESC LIMIT 1');
  const row = {
    at: now(),
    actor_id: ctx.actor.id,
    actor_name: ctx.actor.name,
    via: ctx.via,
    action,
    entity,
    entity_id: entityId,
    before: before === undefined || before === null ? null : JSON.stringify(before),
    after: after === undefined || after === null ? null : JSON.stringify(after),
    prev_hash: last?.hash ?? GENESIS,
    reason: cleanReason(ctx.reason),
  };
  run(
    ctx.db,
    'INSERT INTO audit (at, actor_id, actor_name, via, action, entity, entity_id, before, after, prev_hash, hash, reason) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    row.at, row.actor_id, row.actor_name, row.via, row.action, row.entity, row.entity_id, row.before, row.after, row.prev_hash, rowHash(row), row.reason,
  );
}

export interface AuditRow {
  id: number; at: string; actor_id: number | null; actor_name: string; via: Via; action: string; entity: string;
  entity_id: number | null; before: string | null; after: string | null; prev_hash: string; hash: string; reason: string | null;
}

/** Recompute the hash chain. Returns the first row id where the chain is broken, if any. */
export function verifyAudit(db: DB): { ok: boolean; count: number; brokenAt: number | null } {
  let prev = GENESIS;
  let count = 0;
  const stmt = db.prepare('SELECT * FROM audit ORDER BY id');
  for (const r of stmt.iterate() as Iterable<AuditRow>) {
    count++;
    if (r.prev_hash !== prev || rowHash(r) !== r.hash) return { ok: false, count, brokenAt: r.id };
    prev = r.hash;
  }
  return { ok: true, count, brokenAt: null };
}

export function history(db: DB, entity: string, entityId: number): AuditRow[] {
  return all<AuditRow>(db, 'SELECT * FROM audit WHERE entity = ? AND entity_id = ? ORDER BY id DESC', entity, entityId);
}

export function listAudit(db: DB, opts: { limit?: number; offset?: number; entity?: string; actor?: string; via?: string } = {}): { rows: AuditRow[]; total: number } {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.entity) { where.push('entity = ?'); params.push(opts.entity); }
  if (opts.actor) { where.push('actor_name = ?'); params.push(opts.actor); }
  if (opts.via) { where.push('via = ?'); params.push(opts.via); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = get<{ n: number }>(db, `SELECT count(*) n FROM audit ${w}`, ...params)!.n;
  const rows = all<AuditRow>(db, `SELECT * FROM audit ${w} ORDER BY id DESC LIMIT ? OFFSET ?`, ...params, Math.min(opts.limit ?? 100, 500), opts.offset ?? 0);
  return { rows, total };
}

/** The whole log, oldest first, as a table for an inspector or an archive. */
export function auditTable(db: DB): { headers: string[]; rows: unknown[][] } {
  const headers = ['id', 'at', 'actor_id', 'actor_name', 'via', 'action', 'entity', 'entity_id', 'reason', 'before', 'after', 'prev_hash', 'hash'];
  const rows = all<AuditRow>(db, 'SELECT * FROM audit ORDER BY id').map((r) => headers.map((h) => (r as unknown as Record<string, unknown>)[h]));
  return { headers, rows };
}
