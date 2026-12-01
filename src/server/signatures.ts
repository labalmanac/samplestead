import crypto from 'node:crypto';
import { Ctx, audit } from './audit.js';
import { confirmPassword } from './auth.js';
import { AppError, DB, all, bad, get, notFound, now, run, tx } from './db.js';

/**
 * Electronic signatures.
 *
 * A signature is one row that can never be changed or removed. It holds who signed (the id and the name
 * as it was printed at the time), when, what the signature means, and a fingerprint of the record as it
 * was signed. The signer's password is asked for again at the moment of signing, so a signature is made
 * with both halves of the account: the session that identifies the person and the password only they know.
 * Nothing but a signed-in person can sign: not the assistant, not an MCP client, not an import.
 *
 * These kinds of record can be signed: a notebook entry (when it is locked and when it is reviewed),
 * a protocol version (approval before use), an attached file (a report, a certificate, a raw data file),
 * a training record (the trainer's sign-off), a deviation (when it is closed) and a change request (when it is approved).
 */

export type Meaning = 'authorship' | 'responsibility' | 'review' | 'approval';
export const MEANINGS: Meaning[] = ['authorship', 'responsibility', 'review', 'approval'];
export type SignedEntity = 'entry' | 'protocol_version' | 'attachment' | 'training_record' | 'deviation' | 'change_request';
export const SIGNED_ENTITIES: SignedEntity[] = ['entry', 'protocol_version', 'attachment', 'training_record', 'deviation', 'change_request'];
export interface Signature {
  id: number; entity: SignedEntity; entity_id: number; signer_id: number; signer_name: string;
  meaning: Meaning; comment: string; record_hash: string; signed_at: string;
}
const sha = (parts: unknown[]) => crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');

/** The content of an entry that a signature covers, as one fingerprint. */
export function entryHash(db: DB, id: number): string {
  const e = get<{ title: string; entry_date: string; body_md: string; protocol_version_id: number | null }>(db, 'SELECT title, entry_date, body_md, protocol_version_id FROM entry WHERE id = ?', id);
  if (!e) throw notFound('Entry');
  const samples = all<{ sample_id: number }>(db, 'SELECT sample_id FROM entry_sample WHERE entry_id = ? ORDER BY sample_id', id).map((r) => r.sample_id);
  const files = all<{ sha256: string; filename: string }>(db, `SELECT sha256, filename FROM attachment WHERE owner_kind = 'entry' AND owner_id = ? ORDER BY id`, id).map((a) => [a.sha256, a.filename]);
  const parts: unknown[] = ['entry', id, e.title, e.entry_date, e.body_md, e.protocol_version_id, samples, files];
  // entries signed before equipment could be linked carry none, and keep the fingerprint they were given
  const equipment = all<{ equipment_id: number }>(db, 'SELECT equipment_id FROM entry_equipment WHERE entry_id = ? ORDER BY equipment_id', id).map((r) => r.equipment_id);
  if (equipment.length) parts.push(equipment);
  return sha(parts);
}
/** The fingerprint of any record that can be signed. */
export function recordHash(db: DB, entity: SignedEntity, id: number): string {
  if (entity === 'entry') return entryHash(db, id);
  if (entity === 'protocol_version') {
    const v = get<{ protocol_id: number; version: number; body_md: string }>(db, 'SELECT protocol_id, version, body_md FROM protocol_version WHERE id = ?', id);
    if (!v) throw notFound('Protocol version');
    return sha(['protocol_version', id, v.protocol_id, v.version, v.body_md]);
  }
  if (entity === 'attachment') {
    // the file's own SHA-256 stands for its content; verifyAttachments checks the file on disk against it
    const a = get<{ sha256: string; filename: string; size: number }>(db, 'SELECT sha256, filename, size FROM attachment WHERE id = ?', id);
    if (!a) throw notFound('Attachment');
    return sha(['attachment', id, a.sha256, a.filename, a.size]);
  }
  if (entity === 'training_record') {
    // a withdrawal is added later and is not part of what the trainer signed
    const t = get<Record<string, unknown>>(db, 'SELECT user_id, protocol_id, protocol_version_id, trained_on, expires_on, trainer_name, note FROM training_record WHERE id = ?', id);
    if (!t) throw notFound('Training record');
    return sha(['training_record', id, t.user_id, t.protocol_id, t.protocol_version_id, t.trained_on, t.expires_on, t.trainer_name, t.note]);
  }
  if (entity === 'deviation') {
    const d = get<Record<string, unknown>>(db, 'SELECT code, title, description, occurred_on, severity, root_cause, entry_id, equipment_id, protocol_id, sample_id FROM deviation WHERE id = ?', id);
    if (!d) throw notFound('Deviation');
    const actions = all<Record<string, unknown>>(db, 'SELECT id, kind, description, owner_id, due_on, status, outcome, done_at, done_by FROM capa_action WHERE deviation_id = ? ORDER BY id', id).map((a) => Object.values(a));
    return sha(['deviation', id, ...Object.values(d), actions]);
  }
  if (entity === 'change_request') {
    const r = get<Record<string, unknown>>(db, 'SELECT code, protocol_id, base_version, title, reason, impact, proposed_body_md, retraining FROM change_request WHERE id = ?', id);
    if (!r) throw notFound('Change request');
    return sha(['change_request', id, ...Object.values(r)]);
  }
  throw bad('This kind of record cannot be signed');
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
export function writeSignature(ctx: Ctx, entity: SignedEntity, entityId: number, meaning: Meaning, comment?: string): Signature {
  if (ctx.actor.id == null) throw new AppError(403, 'Only a signed-in person can sign a record');
  if (!MEANINGS.includes(meaning)) throw bad('Unknown signature meaning');
  if (get(ctx.db, 'SELECT 1 FROM signature WHERE entity = ? AND entity_id = ? AND signer_id = ? AND meaning = ?', entity, entityId, ctx.actor.id, meaning)) throw bad('You have already signed this record');
  const record_hash = recordHash(ctx.db, entity, entityId);
  const text = String(comment ?? '').trim().slice(0, 2000);
  const { id } = run(ctx.db, 'INSERT INTO signature (entity, entity_id, signer_id, signer_name, meaning, comment, record_hash, signed_at) VALUES (?,?,?,?,?,?,?,?)',
    entity, entityId, ctx.actor.id, ctx.actor.name, meaning, text, record_hash, now());
  audit(ctx, 'sign', entity, entityId, null, { signature_id: id, meaning, record_hash });
  return get<Signature>(ctx.db, 'SELECT * FROM signature WHERE id = ?', id)!;
}

export const signaturesOf = (db: DB, entity: SignedEntity, entityId: number): Signature[] =>
  all<Signature>(db, 'SELECT * FROM signature WHERE entity = ? AND entity_id = ? ORDER BY id', entity, entityId);
export const listSignatures = (db: DB, entryId: number): Signature[] => signaturesOf(db, 'entry', entryId);

/** Sign an attached file: a report, a certificate, a raw data file. Anyone signed in can, once per meaning. */
export function signAttachment(ctx: Ctx, attachmentId: number, sign: { password: unknown; meaning?: unknown; comment?: string }): Signature {
  const meaning = String(sign?.meaning ?? 'review') as Meaning;
  if (!['authorship', 'review', 'approval'].includes(meaning)) throw bad('Sign a file as its author, its reviewer or its approver');
  recordHash(ctx.db, 'attachment', attachmentId);
  authorizeSignature(ctx, sign?.password);
  return tx(ctx.db, () => writeSignature(ctx, 'attachment', attachmentId, meaning, sign.comment));
}

/** Recompute the fingerprint of every signed record. A mismatch means the record changed after it was signed. */
export function verifySignatures(db: DB): { ok: boolean; count: number; mismatched: number[] } {
  const mismatched: number[] = [];
  const rows = all<Signature>(db, 'SELECT * FROM signature ORDER BY id');
  for (const s of rows) {
    let current = '';
    try { current = recordHash(db, s.entity, s.entity_id); } catch { /* the record is gone */ }
    if (current !== s.record_hash) mismatched.push(s.id);
  }
  return { ok: mismatched.length === 0, count: rows.length, mismatched };
}
