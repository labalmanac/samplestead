import crypto from 'node:crypto';
import { Ctx, audit } from './audit.js';
import { confirmPassword } from './auth.js';
import { AppError, DB, all, bad, get, notFound, now, run } from './db.js';

/**
 * Electronic signatures.
 *
 * A signature is one row that can never be changed or removed. It holds who signed (the id and the name
 * as it was printed at the time), when, what the signature means, and a fingerprint of the record as it
 * was signed. The signer's password is asked for again at the moment of signing, so a signature is made
 * with both halves of the account: the session that identifies the person and the password only they know.
 * Nothing but a signed-in person can sign: not the assistant, not an MCP client, not an import.
 */

export type Meaning = 'authorship' | 'responsibility' | 'review' | 'approval';
export const MEANINGS: Meaning[] = ['authorship', 'responsibility', 'review', 'approval'];
export interface Signature {
  id: number; entity: 'entry'; entity_id: number; signer_id: number; signer_name: string;
  meaning: Meaning; comment: string; record_hash: string; signed_at: string;
}

/** The content of an entry that a signature covers, as one fingerprint. */
export function entryHash(db: DB, id: number): string {
  const e = get<{ title: string; entry_date: string; body_md: string; protocol_version_id: number | null }>(db, 'SELECT title, entry_date, body_md, protocol_version_id FROM entry WHERE id = ?', id);
  if (!e) throw notFound('Entry');
  const samples = all<{ sample_id: number }>(db, 'SELECT sample_id FROM entry_sample WHERE entry_id = ? ORDER BY sample_id', id).map((r) => r.sample_id);
  const files = all<{ sha256: string; filename: string }>(db, `SELECT sha256, filename FROM attachment WHERE owner_kind = 'entry' AND owner_id = ? ORDER BY id`, id).map((a) => [a.sha256, a.filename]);
  return crypto.createHash('sha256').update(JSON.stringify(['entry', id, e.title, e.entry_date, e.body_md, e.protocol_version_id, samples, files])).digest('hex');
}

/**
 * Check that the person in ctx may sign, and that the password is theirs. Call this before the
 * transaction that writes the signature: a refused password is itself written to the audit log.
 */
export function authorizeSignature(ctx: Ctx, password: unknown): void {
  if (ctx.actor.id == null || ctx.via !== 'user') throw new AppError(403, 'Only a signed-in person can sign a record');
  confirmPassword(ctx.db, ctx.actor.id, password, 'signature');
}

/** Write the signature. Call inside the transaction of the change it belongs to, after authorizeSignature. */
export function writeSignature(ctx: Ctx, entryId: number, meaning: Meaning, comment?: string): Signature {
  if (ctx.actor.id == null) throw new AppError(403, 'Only a signed-in person can sign a record');
  if (!MEANINGS.includes(meaning)) throw bad('Unknown signature meaning');
  if (get(ctx.db, `SELECT 1 FROM signature WHERE entity = 'entry' AND entity_id = ? AND signer_id = ? AND meaning = ?`, entryId, ctx.actor.id, meaning)) throw bad('You have already signed this record');
  const record_hash = entryHash(ctx.db, entryId);
  const text = String(comment ?? '').trim().slice(0, 2000);
  const { id } = run(ctx.db, `INSERT INTO signature (entity, entity_id, signer_id, signer_name, meaning, comment, record_hash, signed_at) VALUES ('entry',?,?,?,?,?,?,?)`,
    entryId, ctx.actor.id, ctx.actor.name, meaning, text, record_hash, now());
  audit(ctx, 'sign', 'entry', entryId, null, { signature_id: id, meaning, record_hash });
  return get<Signature>(ctx.db, 'SELECT * FROM signature WHERE id = ?', id)!;
}

export const listSignatures = (db: DB, entryId: number): Signature[] =>
  all<Signature>(db, `SELECT * FROM signature WHERE entity = 'entry' AND entity_id = ? ORDER BY id`, entryId);

/** Recompute the fingerprint of every signed record. A mismatch means the record changed after it was signed. */
export function verifySignatures(db: DB): { ok: boolean; count: number; mismatched: number[] } {
  const mismatched: number[] = [];
  const rows = all<Signature>(db, 'SELECT * FROM signature ORDER BY id');
  for (const s of rows) {
    let current = '';
    try { current = entryHash(db, s.entity_id); } catch { /* the record is gone */ }
    if (current !== s.record_hash) mismatched.push(s.id);
  }
  return { ok: mismatched.length === 0, count: rows.length, mismatched };
}
