import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Ctx, audit } from './audit.js';
import { AppError, DB, all, bad, get, notFound, now, run, tx } from './db.js';
import { reindex } from './search.js';
import { loadSecurity } from './auth.js';
import { checkEquipmentForEntry, entryEquipment } from './equipment.js';
import { checkTrainingForEntry } from './training.js';
import { Signature, authorizeSignature, signaturesOf, writeSignature } from './signatures.js';

/* ───────────────────────── protocols ───────────────────────── */

export interface ProtocolVersion { id: number; protocol_id: number; version: number; body_md: string; change_note: string; created_by: number | null; created_at: string; retrain: number }
export interface Protocol { id: number; name: string; archived: number; created_at: string }

export function listProtocols(db: DB) {
  return all<Protocol & { latest_version: number; latest_version_id: number; updated_at: string; used_by: number; latest_approved: number; approved_version_id: number | null; approved_version: number | null }>(db, `
    SELECT p.*, v.version latest_version, v.id latest_version_id, v.created_at updated_at,
      EXISTS (SELECT 1 FROM signature g WHERE g.entity = 'protocol_version' AND g.entity_id = v.id AND g.meaning = 'approval') latest_approved,
      (SELECT a.id FROM protocol_version a WHERE a.protocol_id = p.id AND EXISTS (SELECT 1 FROM signature g WHERE g.entity = 'protocol_version' AND g.entity_id = a.id AND g.meaning = 'approval') ORDER BY a.version DESC LIMIT 1) approved_version_id,
      (SELECT a.version FROM protocol_version a WHERE a.protocol_id = p.id AND EXISTS (SELECT 1 FROM signature g WHERE g.entity = 'protocol_version' AND g.entity_id = a.id AND g.meaning = 'approval') ORDER BY a.version DESC LIMIT 1) approved_version,
      (SELECT count(*) FROM entry e JOIN protocol_version pv ON pv.id = e.protocol_version_id WHERE pv.protocol_id = p.id) used_by
    FROM protocol p JOIN protocol_version v ON v.protocol_id = p.id
    WHERE p.archived = 0 AND v.version = (SELECT max(version) FROM protocol_version WHERE protocol_id = p.id) ORDER BY p.name`);
}
export function getProtocol(db: DB, id: number) {
  const p = get<Protocol>(db, 'SELECT * FROM protocol WHERE id = ?', id);
  if (!p) throw notFound('Protocol');
  const versions = all<ProtocolVersion & { author: string | null }>(db, `
    SELECT v.*, u.display_name author FROM protocol_version v LEFT JOIN person u ON u.id = v.created_by WHERE protocol_id = ? ORDER BY version DESC`, id);
  return { ...p, versions: versions.map((v) => ({ ...v, approvals: signaturesOf(db, 'protocol_version', v.id) as Signature[] })) };
}
export const isApproved = (db: DB, versionId: number): boolean =>
  !!get(db, `SELECT 1 FROM signature WHERE entity = 'protocol_version' AND entity_id = ? AND meaning = 'approval'`, versionId);
/**
 * Approve a protocol version for use. This is a signature, and only an admin can give it.
 * The text of a version never changes, so the approval holds for exactly what was read.
 */
export function approveProtocolVersion(ctx: Ctx, versionId: number, sign: { password: unknown; comment?: string }) {
  const v = getProtocolVersion(ctx.db, versionId);
  if (ctx.actor.role !== 'admin') throw new AppError(403, 'Only an admin can approve a protocol');
  if (get(ctx.db, `SELECT 1 FROM signature WHERE entity = 'protocol_version' AND entity_id = ? AND signer_id = ? AND meaning = 'approval'`, versionId, ctx.actor.id)) throw bad('You have already approved this version');
  authorizeSignature(ctx, sign?.password);
  return tx(ctx.db, () => {
    writeSignature(ctx, 'protocol_version', versionId, 'approval', sign.comment);
    audit(ctx, 'approve', 'protocol', v.protocol_id, null, { version: v.version, approved_by: ctx.actor.name });
    return getProtocol(ctx.db, v.protocol_id);
  });
}
/** When the lab asks for it, an entry can only follow a protocol version that has been approved. */
function checkProtocolForEntry(db: DB, versionId: number | null | undefined): void {
  if (versionId == null) return;
  const v = getProtocolVersion(db, versionId);
  if (loadSecurity(db).require_approved_protocols && !isApproved(db, versionId)) throw bad(`Version ${v.version} of "${v.name}" has not been approved yet. Ask an admin to approve it, or choose an approved version`);
}
export function getProtocolVersion(db: DB, versionId: number) {
  const v = get<ProtocolVersion & { name: string }>(db, 'SELECT v.*, p.name FROM protocol_version v JOIN protocol p ON p.id = v.protocol_id WHERE v.id = ?', versionId);
  if (!v) throw notFound('Protocol version');
  return v;
}
export function createProtocol(ctx: Ctx, input: { name: string; body_md: string }) {
  const name = String(input.name ?? '').trim();
  if (!name) throw bad('Protocol name is required');
  return tx(ctx.db, () => {
    if (get(ctx.db, 'SELECT 1 FROM protocol WHERE name = ?', name)) throw bad(`A protocol named "${name}" already exists`);
    const { id } = run(ctx.db, 'INSERT INTO protocol (name, created_at) VALUES (?,?)', name, now());
    run(ctx.db, 'INSERT INTO protocol_version (protocol_id, version, body_md, change_note, created_by, created_at) VALUES (?,?,?,?,?,?)',
      id, 1, input.body_md ?? '', 'First version', ctx.actor.id, now());
    reindex(ctx.db, 'protocol', id, name, input.body_md ?? '');
    const p = getProtocol(ctx.db, id);
    audit(ctx, 'create', 'protocol', id, null, { name, version: 1, body_md: input.body_md ?? '' });
    return p;
  });
}
/**
 * Protocol text is never edited in place. Saving creates the next version. Where the lab asks for change
 * control, a version is only written by the approval of a change request, which passes its code in `via`.
 */
export function addProtocolVersion(ctx: Ctx, protocolId: number, input: { body_md: string; change_note?: string }, via: { change?: string; retrain?: boolean } = {}) {
  return tx(ctx.db, () => {
    const p = getProtocol(ctx.db, protocolId);
    if (!via.change && loadSecurity(ctx.db).require_change_control) throw bad(`"${p.name}" is under change control. Ask for the change under Change control, and an admin's approval writes the new version`);
    const latest = p.versions[0];
    if (latest.body_md === input.body_md) throw bad('Nothing changed since the latest version');
    const version = latest.version + 1;
    run(ctx.db, 'INSERT INTO protocol_version (protocol_id, version, body_md, change_note, created_by, created_at, retrain) VALUES (?,?,?,?,?,?,?)',
      protocolId, version, input.body_md, input.change_note ?? '', ctx.actor.id, now(), via.retrain ? 1 : 0);
    reindex(ctx.db, 'protocol', protocolId, p.name, input.body_md);
    audit(ctx, 'new_version', 'protocol', protocolId, { version: latest.version, body_md: latest.body_md },
      { version, body_md: input.body_md, change_note: input.change_note ?? '', ...(via.change ? { change_request: via.change, retrain: !!via.retrain } : {}) });
    return getProtocol(ctx.db, protocolId);
  });
}
export function archiveProtocol(ctx: Ctx, id: number, archived: boolean) {
  return tx(ctx.db, () => {
    const p = getProtocol(ctx.db, id);
    run(ctx.db, 'UPDATE protocol SET archived = ? WHERE id = ?', archived ? 1 : 0, id);
    audit(ctx, archived ? 'archive' : 'restore', 'protocol', id, { archived: p.archived }, { archived: archived ? 1 : 0 });
    return getProtocol(ctx.db, id);
  });
}

/* ───────────────────────── notebook entries ───────────────────────── */

export interface Entry {
  id: number; title: string; entry_date: string; body_md: string; protocol_version_id: number | null;
  status: 'draft' | 'locked'; locked_at: string | null; created_by: number | null; created_at: string; updated_at: string;
}
export interface EntryInput { title: string; entry_date?: string; body_md?: string; protocol_version_id?: number | null; sample_ids?: number[]; equipment_ids?: number[] }

function entrySnapshot(db: DB, id: number) {
  const e = get<Entry>(db, 'SELECT * FROM entry WHERE id = ?', id);
  if (!e) throw notFound('Entry');
  const sample_ids = all<{ sample_id: number }>(db, 'SELECT sample_id FROM entry_sample WHERE entry_id = ? ORDER BY sample_id', id).map((r) => r.sample_id);
  const equipment_ids = all<{ equipment_id: number }>(db, 'SELECT equipment_id FROM entry_equipment WHERE entry_id = ? ORDER BY equipment_id', id).map((r) => r.equipment_id);
  // the key appears once an entry names equipment, so the history of entries without any reads as before
  return { ...e, sample_ids, ...(equipment_ids.length ? { equipment_ids } : {}) };
}
export function getEntry(db: DB, id: number) {
  const e = entrySnapshot(db, id);
  const samples = all<{ id: number; code: string; name: string; type: string; status: string }>(db, `
    SELECT s.id, s.code, s.name, t.name type, s.status FROM entry_sample es JOIN sample s ON s.id = es.sample_id JOIN sample_type t ON t.id = s.type_id WHERE es.entry_id = ? ORDER BY s.code`, id);
  const protocol = e.protocol_version_id ? getProtocolVersion(db, e.protocol_version_id) : null;
  const author = e.created_by ? get<{ display_name: string }>(db, 'SELECT display_name FROM person WHERE id = ?', e.created_by)?.display_name ?? null : null;
  const result_sets = all<{ id: number; name: string; assay: string }>(db, 'SELECT id, name, assay FROM result_set WHERE entry_id = ? ORDER BY id', id);
  return { ...e, samples, equipment: entryEquipment(db, id), protocol, author, attachments: listAttachments(db, 'entry', id), result_sets };
}
export function listEntries(db: DB, opts: { q?: string; sample_id?: number; limit?: number; offset?: number } = {}) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.sample_id) { where.push('e.id IN (SELECT entry_id FROM entry_sample WHERE sample_id = ?)'); params.push(opts.sample_id); }
  if (opts.q?.trim()) {
    const fts = opts.q.trim().split(/\s+/).map((w) => `"${w.replace(/"/g, '""')}"*`).join(' ');
    where.push(`(e.title LIKE ? OR e.id IN (SELECT ref_id FROM search_index WHERE kind = 'entry' AND search_index MATCH ?))`);
    params.push(`%${opts.q.trim()}%`, fts);
  }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = get<{ n: number }>(db, `SELECT count(*) n FROM entry e ${w}`, ...params)!.n;
  const rows = all<Entry & { author: string | null; sample_count: number; protocol_name: string | null }>(db, `
    SELECT e.id, e.title, e.entry_date, e.status, e.locked_at, e.created_at, e.updated_at, e.protocol_version_id, substr(e.body_md, 1, 200) body_md,
      u.display_name author, (SELECT count(*) FROM entry_sample es WHERE es.entry_id = e.id) sample_count,
      (SELECT p.name FROM protocol_version pv JOIN protocol p ON p.id = pv.protocol_id WHERE pv.id = e.protocol_version_id) protocol_name
    FROM entry e LEFT JOIN person u ON u.id = e.created_by ${w} ORDER BY e.entry_date DESC, e.id DESC LIMIT ? OFFSET ?`,
    ...params, Math.min(opts.limit ?? 100, 1000), opts.offset ?? 0);
  return { rows, total };
}
const DATE = /^\d{4}-\d{2}-\d{2}$/;
function setEntrySamples(db: DB, id: number, sampleIds: number[]): void {
  run(db, 'DELETE FROM entry_sample WHERE entry_id = ?', id);
  for (const sid of [...new Set(sampleIds)]) {
    if (!get(db, 'SELECT 1 FROM sample WHERE id = ?', sid)) throw bad(`Sample ${sid} does not exist`);
    run(db, 'INSERT INTO entry_sample (entry_id, sample_id) VALUES (?,?)', id, sid);
  }
}
/** Name the equipment an entry used. Instruments that are newly named are checked: in service, and in calibration where the lab asks. */
export function setEntryEquipment(db: DB, id: number, equipmentIds: number[], entryDate: string): void {
  const next = [...new Set(equipmentIds)];
  const had = new Set(all<{ equipment_id: number }>(db, 'SELECT equipment_id FROM entry_equipment WHERE entry_id = ?', id).map((r) => r.equipment_id));
  checkEquipmentForEntry(db, next.filter((e) => !had.has(e)), entryDate);
  run(db, 'DELETE FROM entry_equipment WHERE entry_id = ?', id);
  for (const eid of next) run(db, 'INSERT INTO entry_equipment (entry_id, equipment_id) VALUES (?,?)', id, eid);
}
export function createEntry(ctx: Ctx, input: EntryInput) {
  const title = String(input.title ?? '').trim();
  if (!title) throw bad('Entry title is required');
  const date = input.entry_date ?? now().slice(0, 10);
  if (!DATE.test(date)) throw bad('Entry date must be YYYY-MM-DD');
  return tx(ctx.db, () => {
    checkProtocolForEntry(ctx.db, input.protocol_version_id);
    checkTrainingForEntry(ctx, input.protocol_version_id, 'write an entry that follows it');
    const t = now();
    const { id } = run(ctx.db, 'INSERT INTO entry (title, entry_date, body_md, protocol_version_id, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?)',
      title, date, input.body_md ?? '', input.protocol_version_id ?? null, ctx.actor.id, t, t);
    setEntrySamples(ctx.db, id, input.sample_ids ?? []);
    if (input.equipment_ids?.length) setEntryEquipment(ctx.db, id, input.equipment_ids, date);
    reindex(ctx.db, 'entry', id, title, input.body_md ?? '');
    audit(ctx, 'create', 'entry', id, null, entrySnapshot(ctx.db, id));
    return getEntry(ctx.db, id);
  });
}
export function updateEntry(ctx: Ctx, id: number, patch: Partial<EntryInput>) {
  return tx(ctx.db, () => {
    const before = entrySnapshot(ctx.db, id);
    if (before.status === 'locked') throw bad('This entry is locked and can no longer be edited');
    const title = patch.title !== undefined ? String(patch.title).trim() : before.title;
    if (!title) throw bad('Entry title is required');
    const date = patch.entry_date ?? before.entry_date;
    if (!DATE.test(date)) throw bad('Entry date must be YYYY-MM-DD');
    if (patch.protocol_version_id != null && patch.protocol_version_id !== before.protocol_version_id) { checkProtocolForEntry(ctx.db, patch.protocol_version_id); checkTrainingForEntry(ctx, patch.protocol_version_id, 'write an entry that follows it'); }
    else if (patch.protocol_version_id != null) getProtocolVersion(ctx.db, patch.protocol_version_id);
    run(ctx.db, 'UPDATE entry SET title = ?, entry_date = ?, body_md = ?, protocol_version_id = ?, updated_at = ? WHERE id = ?',
      title, date, patch.body_md ?? before.body_md, patch.protocol_version_id === undefined ? before.protocol_version_id : patch.protocol_version_id, now(), id);
    if (patch.sample_ids) setEntrySamples(ctx.db, id, patch.sample_ids);
    if (patch.equipment_ids) setEntryEquipment(ctx.db, id, patch.equipment_ids, date);
    reindex(ctx.db, 'entry', id, title, patch.body_md ?? before.body_md);
    audit(ctx, 'update', 'entry', id, before, entrySnapshot(ctx.db, id));
    return getEntry(ctx.db, id);
  });
}
/**
 * Locking is one-way. A locked entry is a finished record, and locking it is a signature:
 * the person gives their password again, and the signature is stored with the entry.
 */
export function lockEntry(ctx: Ctx, id: number, sign: { password: unknown; comment?: string }) {
  authorizeSignature(ctx, sign?.password);
  return tx(ctx.db, () => {
    const before = entrySnapshot(ctx.db, id);
    if (before.status === 'locked') throw bad('This entry is already locked');
    checkProtocolForEntry(ctx.db, before.protocol_version_id);
    checkTrainingForEntry(ctx, before.protocol_version_id, 'lock an entry that follows it');
    run(ctx.db, `UPDATE entry SET status = 'locked', locked_at = ?, updated_at = ? WHERE id = ?`, now(), now(), id);
    audit(ctx, 'lock', 'entry', id, { status: 'draft' }, { status: 'locked' });
    // the author signs for having written it; anyone else who closes it signs for taking responsibility
    writeSignature(ctx, 'entry', id, before.created_by === ctx.actor.id ? 'authorship' : 'responsibility', sign.comment);
    return getEntry(ctx.db, id);
  });
}

/* ───────────────────────── attachments ───────────────────────── */

export interface Attachment { id: number; filename: string; mime: string; size: number; sha256: string; owner_kind: string; owner_id: number; created_by: number | null; created_at: string }
export const MAX_ATTACHMENT = 50 * 1024 * 1024;
const attachDir = (dataDir: string) => path.join(dataDir, 'attachments');

export function listAttachments(db: DB, ownerKind: string, ownerId: number): Attachment[] {
  return all<Attachment>(db, 'SELECT * FROM attachment WHERE owner_kind = ? AND owner_id = ? ORDER BY id', ownerKind, ownerId);
}
export function addAttachment(ctx: Ctx, ownerKind: 'entry' | 'sample' | 'result_set', ownerId: number, filename: string, mime: string, data: Buffer): Attachment {
  if (data.length > MAX_ATTACHMENT) throw bad('Attachments are limited to 50 MB');
  const safeName = path.basename(String(filename || 'file')).replace(/[^\w.\- ()]/g, '_').slice(0, 200) || 'file';
  return tx(ctx.db, () => {
    const table = ownerKind === 'entry' ? 'entry' : ownerKind === 'sample' ? 'sample' : 'result_set';
    const owner = get<{ status?: string }>(ctx.db, `SELECT * FROM ${table} WHERE id = ?`, ownerId);
    if (!owner) throw notFound('Record');
    if (ownerKind === 'entry' && owner.status === 'locked') throw bad('This entry is locked and can no longer be edited');
    const sha256 = crypto.createHash('sha256').update(data).digest('hex');
    fs.mkdirSync(attachDir(ctx.dataDir), { recursive: true });
    const file = path.join(attachDir(ctx.dataDir), sha256);
    if (!fs.existsSync(file)) fs.writeFileSync(file, data);
    const { id } = run(ctx.db, 'INSERT INTO attachment (filename, mime, size, sha256, owner_kind, owner_id, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
      safeName, mime || 'application/octet-stream', data.length, sha256, ownerKind, ownerId, ctx.actor.id, now());
    const a = get<Attachment>(ctx.db, 'SELECT * FROM attachment WHERE id = ?', id)!;
    audit(ctx, 'attach', ownerKind, ownerId, null, { attachment_id: id, filename: safeName, sha256, size: data.length });
    return a;
  });
}
export function readAttachment(db: DB, dataDir: string, id: number): { meta: Attachment; data: Buffer } {
  const meta = get<Attachment>(db, 'SELECT * FROM attachment WHERE id = ?', id);
  if (!meta) throw notFound('Attachment');
  if (!/^[0-9a-f]{64}$/.test(meta.sha256)) throw notFound('Attachment');
  const file = path.join(attachDir(dataDir), meta.sha256);
  if (!fs.existsSync(file)) throw notFound('Attachment file');
  return { meta, data: fs.readFileSync(file) };
}

/** Read every attachment file again and compare it with the SHA-256 kept in the database. */
export function verifyAttachments(db: DB, dataDir: string): { ok: boolean; count: number; missing: number[]; altered: number[] } {
  const missing: number[] = [], altered: number[] = [];
  const seen = new Map<string, 'ok' | 'missing' | 'altered'>();
  const rows = all<{ id: number; sha256: string }>(db, 'SELECT id, sha256 FROM attachment ORDER BY id');
  for (const a of rows) {
    let state = seen.get(a.sha256);
    if (!state) {
      const file = path.join(attachDir(dataDir), a.sha256);
      state = !/^[0-9a-f]{64}$/.test(a.sha256) || !fs.existsSync(file) ? 'missing' : crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') === a.sha256 ? 'ok' : 'altered';
      seen.set(a.sha256, state);
    }
    if (state === 'missing') missing.push(a.id);
    if (state === 'altered') altered.push(a.id);
  }
  return { ok: !missing.length && !altered.length, count: rows.length, missing, altered };
}
