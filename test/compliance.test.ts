import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/api.js';
import { audit, listAudit, verifyAudit } from '../src/server/audit.js';
import { confirmPassword, createUser, login, logout, saveSecurity, updateUser, userFromToken } from '../src/server/auth.js';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { DB, SCHEMA_VERSION, migrate, openDb } from '../src/server/db.js';
import { reviewEntry } from '../src/server/extras.js';
import { addAttachment, addProtocolVersion, approveProtocolVersion, createEntry, createProtocol, getProtocol, listProtocols, lockEntry, updateEntry, verifyAttachments } from '../src/server/notebook.js';
import { QueryRunner } from '../src/server/queryrunner.js';
import { createResultSet } from '../src/server/results.js';
import { createSample, createType, updateSample } from '../src/server/samples.js';
import { guardSql } from '../src/server/sqlguard.js';
import { entryHash, listSignatures, recordHash, signAttachment, signaturesOf, verifySignatures } from '../src/server/signatures.js';
import { Ctx } from '../src/server/audit.js';
import { makeLab } from './helpers.js';

/**
 * Tests for the controls described in docs/compliance. Each test name starts with the id of the
 * requirement it checks, and docs/validation/traceability-matrix.md lists the same ids:
 * test/traceability.test.ts fails when the two drift apart.
 */

let lab: ReturnType<typeof makeLab>;
let bob: Ctx;
const PW = 'correct horse', BOB_PW = 'bobs long password';
const rows = (db: DB, sql: string, ...p: unknown[]) => db.prepare(sql).all(...(p as never[])) as Record<string, any>[];

beforeAll(() => {
  lab = makeLab();
  const b = createUser(lab.ctx, { username: 'bob', display_name: 'Bob Bench', password: BOB_PW, role: 'member' });
  bob = { db: lab.db, actor: { id: b.id, name: b.display_name, role: 'member' }, via: 'user', dataDir: lab.dataDir };
});
afterAll(() => lab.close());

describe('audit trail', () => {
  it('URS-AT-01 records who, when, what and the values before and after every change', () => {
    const t = createType(lab.ctx, { name: 'Buffer', prefix: 'BF', is_inventory: true, schema: { type: 'object', properties: {}, required: [] } });
    const s = createSample(lab.ctx, { type_id: t.id, name: 'PBS', quantity: 500, unit: 'mL' });
    updateSample(bob, s.id, { quantity: 450 });
    const [upd, crt] = rows(lab.db, `SELECT * FROM audit WHERE entity = 'sample' AND entity_id = ? ORDER BY id DESC`, s.id);
    expect(crt).toMatchObject({ action: 'create', actor_name: 'Ada Admin', via: 'user', before: null });
    expect(upd).toMatchObject({ action: 'update', actor_id: bob.actor.id, actor_name: 'Bob Bench' });
    expect(JSON.parse(upd.before).quantity).toBe(500);
    expect(JSON.parse(upd.after).quantity).toBe(450);
    // the time is the server's clock in UTC, to the millisecond
    expect(upd.at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(Math.abs(Date.now() - Date.parse(upd.at))).toBeLessThan(60_000);
  });

  it('URS-AT-02 refuses to change or remove an audit entry', () => {
    expect(() => lab.db.exec(`UPDATE audit SET actor_name = 'someone else' WHERE id = 1`)).toThrow(/append-only/);
    expect(() => lab.db.exec('DELETE FROM audit WHERE id = 1')).toThrow(/append-only/);
  });

  it('URS-AT-03 detects an audit entry altered behind the application', () => {
    const other = makeLab();
    try {
      audit(other.ctx, 'note', 'settings', null, null, { a: 1 });
      audit({ ...other.ctx, reason: 'with a reason' }, 'note', 'settings', null, null, { a: 2 });
      expect(verifyAudit(other.db)).toMatchObject({ ok: true, brokenAt: null });
      // someone with the database file removes the protection and edits a row
      other.db.exec(`DROP TRIGGER audit_no_update; UPDATE audit SET after = '{"a":99}' WHERE id = 2`);
      expect(verifyAudit(other.db)).toMatchObject({ ok: false, brokenAt: 2 });
      // changing only the reason is caught as well
      other.db.exec(`UPDATE audit SET after = '{"a":1}' WHERE id = 2; UPDATE audit SET reason = 'another reason' WHERE id = 3`);
      expect(verifyAudit(other.db)).toMatchObject({ ok: false, brokenAt: 3 });
    } finally { void other.close(); }
  });

  it('URS-AT-04 keeps the reason for a change with the audit entry', () => {
    const t = rows(lab.db, `SELECT id FROM sample_type WHERE name = 'Buffer'`)[0]!;
    const s = createSample(lab.ctx, { type_id: t.id, name: 'TBS' });
    updateSample({ ...lab.ctx, reason: '  Recounted after the spill  ' }, s.id, { quantity: 3 });
    const last = rows(lab.db, `SELECT * FROM audit WHERE entity = 'sample' AND entity_id = ? ORDER BY id DESC LIMIT 1`, s.id)[0]!;
    expect(last.reason).toBe('Recounted after the spill');
    expect(listAudit(lab.db, { entity: 'sample' }).rows[0]!.reason).toBe('Recounted after the spill');
    expect(verifyAudit(lab.db).ok).toBe(true);
  });
});

describe('electronic signatures', () => {
  let entryId = 0;
  it('URS-ES-01 asks for the password again at signing, and refuses and records a wrong one', () => {
    const e = createEntry(lab.ctx, { title: 'Signed work', body_md: 'What was done.' });
    entryId = e.id;
    expect(() => lockEntry(lab.ctx, e.id, { password: '' })).toThrow(/Enter your password/);
    expect(() => lockEntry(lab.ctx, e.id, { password: 'not the password' })).toThrow(/password is not correct/);
    expect(rows(lab.db, 'SELECT status FROM entry WHERE id = ?', e.id)[0]!.status).toBe('draft');
    expect(listSignatures(lab.db, e.id)).toHaveLength(0);
    const refused = rows(lab.db, `SELECT * FROM audit WHERE action = 'password_refused' ORDER BY id DESC LIMIT 1`)[0]!;
    expect(refused).toMatchObject({ entity: 'session', actor_name: 'Ada Admin' });
    expect(JSON.parse(refused.after).purpose).toBe('signature');
    expect(lockEntry(lab.ctx, e.id, { password: PW, comment: 'Complete' }).status).toBe('locked');
  });

  it('URS-ES-02 stores the printed name, the date and time and the meaning of each signature', () => {
    reviewEntry(bob, entryId, { password: BOB_PW, comment: 'Checked against the raw data' });
    const [a, r] = listSignatures(lab.db, entryId);
    expect(a).toMatchObject({ signer_name: 'Ada Admin', signer_id: lab.admin.id, meaning: 'authorship', comment: 'Complete' });
    expect(r).toMatchObject({ signer_name: 'Bob Bench', meaning: 'review', comment: 'Checked against the raw data' });
    for (const s of [a!, r!]) expect(s.signed_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    // a name changed later does not change what was signed
    updateUser(lab.ctx, bob.actor.id!, { display_name: 'Robert Bench' });
    expect(listSignatures(lab.db, entryId)[1]!.signer_name).toBe('Bob Bench');
    // someone who closes an entry they did not write signs for responsibility, not authorship
    const other = createEntry(lab.ctx, { title: 'Closed by a colleague' });
    lockEntry(bob, other.id, { password: BOB_PW });
    expect(listSignatures(lab.db, other.id)[0]!.meaning).toBe('responsibility');
    expect(rows(lab.db, `SELECT count(*) n FROM audit WHERE action = 'sign' AND entity = 'entry' AND entity_id = ?`, entryId)[0]!.n).toBe(2);
  });

  it('URS-ES-03 binds a signature to its record: it cannot be changed, removed or left on an altered record', () => {
    const sig = listSignatures(lab.db, entryId)[0]!;
    expect(sig.record_hash).toBe(entryHash(lab.db, entryId));
    expect(() => lab.db.exec(`UPDATE signature SET entity_id = entity_id + 1 WHERE id = ${sig.id}`)).toThrow(/cannot be changed/);
    expect(() => lab.db.exec(`DELETE FROM signature WHERE id = ${sig.id}`)).toThrow(/cannot be removed/);
    expect(verifySignatures(lab.db)).toMatchObject({ ok: true, mismatched: [] });
    const other = makeLab();
    try {
      const e = createEntry(other.ctx, { title: 'Original', body_md: 'as signed' });
      lockEntry(other.ctx, e.id, { password: PW });
      other.db.exec(`DROP TRIGGER entry_locked_no_update; UPDATE entry SET body_md = 'rewritten later' WHERE id = ${e.id}`);
      expect(verifySignatures(other.db)).toMatchObject({ ok: false, count: 1, mismatched: [1] });
    } finally { void other.close(); }
  });

  it('URS-ES-04 lets only a signed-in person sign: not the assistant, an MCP client, an import or the system', () => {
    const e = createEntry(lab.ctx, { title: 'Not for machines' });
    for (const via of ['agent', 'mcp', 'import', 'system'] as const) expect(() => lockEntry({ ...lab.ctx, via }, e.id, { password: PW })).toThrow(/Only a signed-in person/);
    expect(() => lockEntry({ ...lab.ctx, actor: { id: null, name: 'system' } }, e.id, { password: PW })).toThrow(/Only a signed-in person/);
    // one person cannot sign with another person's password
    expect(() => lockEntry(bob, e.id, { password: PW })).toThrow(/password is not correct/);
    expect(rows(lab.db, 'SELECT status FROM entry WHERE id = ?', e.id)[0]!.status).toBe('draft');
  });

  it('URS-ES-05 takes a review only from a second person, once, and only on a locked entry', () => {
    const e = createEntry(lab.ctx, { title: 'For review' });
    expect(() => reviewEntry(bob, e.id, { password: BOB_PW })).toThrow(/Only a locked entry/);
    lockEntry(lab.ctx, e.id, { password: PW });
    expect(() => reviewEntry(lab.ctx, e.id, { password: PW })).toThrow(/someone else/);
    reviewEntry(bob, e.id, { password: BOB_PW });
    expect(() => reviewEntry(bob, e.id, { password: BOB_PW })).toThrow(/already reviewed/);
    expect(listSignatures(lab.db, e.id).map((s) => s.meaning)).toEqual(['authorship', 'review']);
  });
});

describe('signed documents', () => {
  it('URS-ES-07 lets an admin, and only an admin, approve a protocol version by signing it', () => {
    const p = createProtocol(bob, { name: 'Staining', body_md: 'v1 steps' });
    const v1 = p.versions[0]!.id;
    expect(listProtocols(lab.db).find((x) => x.id === p.id)).toMatchObject({ latest_approved: 0, approved_version_id: null });
    expect(() => approveProtocolVersion(bob, v1, { password: BOB_PW })).toThrow(/Only an admin/);
    expect(() => approveProtocolVersion(lab.ctx, v1, { password: 'wrong' })).toThrow(/password is not correct/);
    expect(() => approveProtocolVersion({ ...lab.ctx, via: 'agent' }, v1, { password: PW })).toThrow(/Only a signed-in person/);
    expect(signaturesOf(lab.db, 'protocol_version', v1)).toHaveLength(0);
    const after = approveProtocolVersion(lab.ctx, v1, { password: PW, comment: 'Fit for use' });
    expect(after.versions[0]!.approvals[0]).toMatchObject({ signer_name: 'Ada Admin', meaning: 'approval', comment: 'Fit for use', record_hash: recordHash(lab.db, 'protocol_version', v1) });
    expect(() => approveProtocolVersion(lab.ctx, v1, { password: PW })).toThrow(/already approved/);
    // an approval covers one version: a new version starts without one, and the approved one stays on offer
    addProtocolVersion(bob, p.id, { body_md: 'v2 steps' });
    expect(getProtocol(lab.db, p.id).versions.map((v) => v.approvals.length)).toEqual([0, 1]);
    expect(listProtocols(lab.db).find((x) => x.id === p.id)).toMatchObject({ latest_version: 2, latest_approved: 0, approved_version_id: v1, approved_version: 1 });
    expect(rows(lab.db, `SELECT actor_name, after FROM audit WHERE action = 'approve' AND entity = 'protocol' AND entity_id = ?`, p.id)).toHaveLength(1);
    expect(verifySignatures(lab.db).ok).toBe(true);
  });

  it('URS-ES-08 signs an attached file with a meaning, bound to the content of that file', () => {
    const e = createEntry(lab.ctx, { title: 'Report holder' });
    const a = addAttachment(lab.ctx, 'entry', e.id, 'report.pdf', 'application/pdf', Buffer.from('%PDF report'));
    expect(() => signAttachment(bob, a.id, { password: 'wrong', meaning: 'review' })).toThrow(/password is not correct/);
    expect(() => signAttachment(bob, a.id, { password: BOB_PW, meaning: 'responsibility' })).toThrow(/author, its reviewer or its approver/);
    expect(() => signAttachment(bob, 99999, { password: BOB_PW })).toThrow(/not found/);
    expect(() => signAttachment({ ...bob, via: 'mcp' }, a.id, { password: BOB_PW })).toThrow(/Only a signed-in person/);
    signAttachment(lab.ctx, a.id, { password: PW, meaning: 'authorship' });
    const g = signAttachment(bob, a.id, { password: BOB_PW, meaning: 'approval', comment: 'Released' });
    expect(g).toMatchObject({ entity: 'attachment', entity_id: a.id, meaning: 'approval', comment: 'Released', signer_id: bob.actor.id });
    expect(() => signAttachment(bob, a.id, { password: BOB_PW, meaning: 'approval' })).toThrow(/already signed/);
    expect(signaturesOf(lab.db, 'attachment', a.id).map((x) => x.meaning)).toEqual(['authorship', 'approval']);
    // the same bytes attached again are a different record and carry no signature
    const again = addAttachment(lab.ctx, 'entry', e.id, 'report.pdf', 'application/pdf', Buffer.from('%PDF report'));
    expect(signaturesOf(lab.db, 'attachment', again.id)).toHaveLength(0);
    expect(recordHash(lab.db, 'attachment', again.id)).not.toBe(g.record_hash);
    expect(() => lab.db.exec(`UPDATE signature SET comment = 'x' WHERE id = ${g.id}`)).toThrow(/cannot be changed/);
    expect(rows(lab.db, `SELECT count(*) n FROM audit WHERE action = 'sign' AND entity = 'attachment' AND entity_id = ?`, a.id)[0]!.n).toBe(2);
    expect(verifySignatures(lab.db).ok).toBe(true);
  });

  it('URS-ES-09 can hold entries to approved protocol versions', () => {
    const p = createProtocol(bob, { name: 'Extraction', body_md: 'v1' });
    const v1 = p.versions[0]!.id;
    // off by default: an unapproved version can be followed
    const early = createEntry(bob, { title: 'Before the rule', protocol_version_id: v1 });
    saveSecurity(lab.ctx, { require_approved_protocols: true });
    try {
      expect(() => createEntry(bob, { title: 'Refused', protocol_version_id: v1 })).toThrow(/has not been approved/);
      const plain = createEntry(bob, { title: 'No protocol yet' });
      expect(() => updateEntry(bob, plain.id, { protocol_version_id: v1 })).toThrow(/has not been approved/);
      // an entry that already follows the version can still be written, but not finished
      expect(updateEntry(bob, early.id, { body_md: 'more notes', protocol_version_id: v1 }).body_md).toBe('more notes');
      expect(() => lockEntry(bob, early.id, { password: BOB_PW })).toThrow(/has not been approved/);
      approveProtocolVersion(lab.ctx, v1, { password: PW });
      expect(updateEntry(bob, plain.id, { protocol_version_id: v1 }).protocol_version_id).toBe(v1);
      expect(lockEntry(bob, early.id, { password: BOB_PW }).status).toBe('locked');
      expect(() => saveSecurity(lab.ctx, { require_approved_protocols: 'yes' as never })).toThrow(/on or off/);
    } finally { saveSecurity(lab.ctx, { require_approved_protocols: false }); }
    expect(JSON.parse(rows(lab.db, `SELECT after FROM audit WHERE entity = 'settings' ORDER BY id DESC LIMIT 1`)[0]!.after).security.require_approved_protocols).toBe(false);
  });
});

describe('record integrity', () => {
  let locked = 0;
  it('URS-RI-01 refuses any edit of a locked entry through the application', () => {
    const e = createEntry(lab.ctx, { title: 'Finished', body_md: 'final text' });
    locked = e.id;
    lockEntry(lab.ctx, e.id, { password: PW });
    expect(() => updateEntry(lab.ctx, e.id, { body_md: 'changed' })).toThrow(/locked/);
    expect(() => addAttachment(lab.ctx, 'entry', e.id, 'late.txt', 'text/plain', Buffer.from('x'))).toThrow(/locked/);
    expect(() => lockEntry(lab.ctx, e.id, { password: PW })).toThrow(/already locked/);
  });

  it('URS-RI-02 holds a locked entry, its sample links and its files in the database itself', () => {
    const sample = rows(lab.db, 'SELECT id FROM sample LIMIT 1')[0]!.id;
    expect(() => lab.db.exec(`UPDATE entry SET body_md = 'tamper' WHERE id = ${locked}`)).toThrow(/locked entry cannot be changed/);
    expect(() => lab.db.exec(`UPDATE entry SET status = 'draft' WHERE id = ${locked}`)).toThrow(/locked entry cannot be changed/);
    expect(() => lab.db.exec(`DELETE FROM entry WHERE id = ${locked}`)).toThrow(/locked entry cannot be removed/);
    expect(() => lab.db.exec(`INSERT INTO entry_sample (entry_id, sample_id) VALUES (${locked}, ${sample})`)).toThrow(/locked entry cannot be changed/);
    expect(() => lab.db.exec(`INSERT INTO attachment (filename, mime, size, sha256, owner_kind, owner_id, created_at) VALUES ('x', 'text/plain', 1, 'aa', 'entry', ${locked}, 'now')`)).toThrow(/locked entry cannot be changed/);
    expect(() => lab.db.exec(`UPDATE entry_review SET comment = 'x'`)).toThrow(/review cannot be changed/);
    expect(() => lab.db.exec('DELETE FROM entry_review')).toThrow(/review cannot be removed/);
    // a draft stays editable
    const d = createEntry(lab.ctx, { title: 'Draft', sample_ids: [sample] });
    expect(updateEntry(lab.ctx, d.id, { body_md: 'still open', sample_ids: [] }).body_md).toBe('still open');
  });

  it('URS-RI-03 never edits protocol text in place: a change is a new version and old versions stay', () => {
    const p = createProtocol(lab.ctx, { name: 'Lysis', body_md: 'v1 text' });
    const p2 = addProtocolVersion(bob, p.id, { body_md: 'v2 text', change_note: 'longer incubation' });
    expect(p2.versions.map((v) => [v.version, v.body_md])).toEqual([[2, 'v2 text'], [1, 'v1 text']]);
    expect(() => lab.db.exec(`UPDATE protocol_version SET body_md = 'x' WHERE protocol_id = ${p.id}`)).toThrow(/protocol version cannot be changed/);
    expect(() => lab.db.exec(`DELETE FROM protocol_version WHERE protocol_id = ${p.id}`)).toThrow(/protocol version cannot be removed/);
  });

  it('URS-RI-04 stores each attachment under its SHA-256 and never changes or removes it', () => {
    const e = createEntry(lab.ctx, { title: 'With a file' });
    const a = addAttachment(lab.ctx, 'entry', e.id, 'raw.csv', 'text/csv', Buffer.from('a,b\n1,2\n'));
    expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.readFileSync(path.join(lab.dataDir, 'attachments', a.sha256), 'utf8')).toBe('a,b\n1,2\n');
    expect(() => lab.db.exec(`UPDATE attachment SET sha256 = 'x' WHERE id = ${a.id}`)).toThrow(/attachment cannot be changed/);
    expect(() => lab.db.exec(`DELETE FROM attachment WHERE id = ${a.id}`)).toThrow(/attachment cannot be removed/);
    // a file attached to the entry is part of what a signature covers
    const before = entryHash(lab.db, e.id);
    addAttachment(lab.ctx, 'entry', e.id, 'second.txt', 'text/plain', Buffer.from('more'));
    expect(entryHash(lab.db, e.id)).not.toBe(before);
  });

  it('URS-RI-08 detects an attached file that was changed or removed on disk', () => {
    const other = makeLab();
    try {
      const e = createEntry(other.ctx, { title: 'Files' });
      const a = addAttachment(other.ctx, 'entry', e.id, 'a.txt', 'text/plain', Buffer.from('first'));
      const b = addAttachment(other.ctx, 'entry', e.id, 'b.txt', 'text/plain', Buffer.from('second'));
      expect(verifyAttachments(other.db, other.dataDir)).toEqual({ ok: true, count: 2, missing: [], altered: [] });
      fs.writeFileSync(path.join(other.dataDir, 'attachments', a.sha256), 'edited');
      fs.rmSync(path.join(other.dataDir, 'attachments', b.sha256));
      expect(verifyAttachments(other.db, other.dataDir)).toEqual({ ok: false, count: 2, missing: [b.id], altered: [a.id] });
    } finally { void other.close(); }
  });

  it('URS-RI-05 never changes a result value in place', () => {
    const rs = createResultSet(lab.ctx, { name: 'Plate 1' }, [{ analyte: 'OD', value: 0.41, well: 'A1' }]);
    expect(() => lab.db.exec(`UPDATE result SET value = 0.99 WHERE result_set_id = ${rs.id}`)).toThrow(/result value cannot be changed/);
  });
});

describe('access control', () => {
  it('URS-AC-01 keeps usernames unique and deactivates accounts instead of deleting them', () => {
    expect(() => createUser(lab.ctx, { username: 'BOB', display_name: 'Another Bob', password: 'long enough pw', role: 'member' })).toThrow(/taken/);
    const c = createUser(lab.ctx, { username: 'carol', display_name: 'Carol', password: 'carols password', role: 'member' });
    const s = login(lab.db, 'carol', 'carols password');
    updateUser(lab.ctx, c.id, { active: false });
    expect(userFromToken(lab.db, s.token)).toBeNull();
    expect(() => login(lab.db, 'carol', 'carols password')).toThrow(/Wrong username/);
    // the account and its name stay, so old records keep their author
    expect(rows(lab.db, 'SELECT active FROM auth_user WHERE id = ?', c.id)[0]!.active).toBe(0);
    expect(() => createUser(lab.ctx, { username: 'carol', display_name: 'New Carol', password: 'long enough pw', role: 'member' })).toThrow(/taken/);
  });

  it('URS-AC-03 stores passwords only as salted scrypt hashes and refuses short ones', () => {
    const [a, b] = rows(lab.db, `SELECT pw_hash FROM auth_user WHERE username IN ('ada', 'bob') ORDER BY username`);
    for (const r of [a!, b!]) { expect(r.pw_hash).toMatch(/^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/); expect(r.pw_hash).not.toContain(PW); }
    const twin = createUser(lab.ctx, { username: 'twin', display_name: 'Twin', password: PW, role: 'member' });
    expect(rows(lab.db, 'SELECT pw_hash FROM auth_user WHERE id = ?', twin.id)[0]!.pw_hash).not.toBe(a!.pw_hash);
    expect(() => createUser(lab.ctx, { username: 'short', display_name: 'Short', password: '1234567', role: 'member' })).toThrow(/at least 8/);
    expect(JSON.stringify(rows(lab.db, 'SELECT before, after FROM audit'))).not.toContain('scrypt$');
  });

  it('URS-AC-04 writes sign-ins, sign-outs and failed attempts to the audit trail', () => {
    const d = createUser(lab.ctx, { username: 'dev', display_name: 'Dev Patel', password: 'devs password', role: 'member' });
    const s = login(lab.db, 'dev', 'devs password');
    logout(lab.db, s.token);
    expect(() => login(lab.db, 'dev', 'guess')).toThrow(/Wrong username/);
    expect(() => login(lab.db, 'MySecretTypedInTheWrongBox', 'x')).toThrow(/Wrong username/);
    const log = rows(lab.db, `SELECT action, actor_id, actor_name, after FROM audit WHERE entity = 'session' ORDER BY id DESC LIMIT 4`).reverse();
    expect(log.map((r) => [r.action, r.actor_name])).toEqual([['sign_in', 'Dev Patel'], ['sign_out', 'Dev Patel'], ['sign_in_failed', 'Dev Patel'], ['sign_in_failed', 'unknown account']]);
    expect(log[0]!.actor_id).toBe(d.id);
    expect(JSON.parse(log[2]!.after).why).toBe('wrong password');
    // what was typed as the name of an unknown account is not kept
    expect(JSON.stringify(rows(lab.db, 'SELECT * FROM audit'))).not.toContain('MySecretTypedInTheWrongBox');
    expect(verifyAudit(lab.db).ok).toBe(true);
  });

  it('URS-AC-05 pauses sign-in and signing after eight wrong passwords', () => {
    const e = createUser(lab.ctx, { username: 'eve', display_name: 'Eve', password: 'eves password', role: 'member' });
    for (let i = 0; i < 8; i++) expect(() => login(lab.db, 'eve', `guess ${i}`)).toThrow(/Wrong username/);
    expect(() => login(lab.db, 'eve', 'eves password')).toThrow(/Too many failed sign-ins/);
    expect(() => confirmPassword(lab.db, e.id, 'eves password', 'signature')).toThrow(/Too many wrong passwords/);
    const last = rows(lab.db, `SELECT after FROM audit WHERE action = 'sign_in_failed' AND actor_id = ? ORDER BY id DESC LIMIT 1`, e.id)[0]!;
    expect(JSON.parse(last.after).paused_minutes).toBe(10);
  });

  it('URS-AC-06 signs a person out after the idle time an admin has set', () => {
    const f = createUser(lab.ctx, { username: 'finn', display_name: 'Finn', password: 'finns password', role: 'member' });
    const s = login(lab.db, 'finn', 'finns password');
    const back = (minutes: number) => lab.db.prepare('UPDATE auth_session SET last_seen_at = ? WHERE user_id = ?').run(new Date(Date.now() - minutes * 60_000).toISOString(), f.id);
    back(600);
    expect(userFromToken(lab.db, s.token)?.id).toBe(f.id); // no idle limit by default
    expect(() => saveSecurity(lab.ctx, { session_idle_minutes: -1 })).toThrow(/idle time/);
    saveSecurity(lab.ctx, { session_idle_minutes: 15 });
    back(10);
    expect(userFromToken(lab.db, s.token)?.id).toBe(f.id);
    back(16);
    expect(userFromToken(lab.db, s.token)).toBeNull();
    expect(rows(lab.db, 'SELECT count(*) n FROM auth_session WHERE user_id = ?', f.id)[0]!.n).toBe(0);
    expect(rows(lab.db, `SELECT actor_name FROM audit WHERE action = 'session_timed_out' ORDER BY id DESC LIMIT 1`)[0]!.actor_name).toBe('Finn');
    saveSecurity(lab.ctx, { session_idle_minutes: 0 });
    expect(JSON.parse(rows(lab.db, `SELECT after FROM audit WHERE entity = 'settings' ORDER BY id DESC LIMIT 1`)[0]!.after)).toMatchObject({ security: { session_idle_minutes: 0 } });
  });

  it('URS-AC-07 ends every session of an account when its password changes', () => {
    const g = createUser(lab.ctx, { username: 'gus', display_name: 'Gus', password: 'first password', role: 'member' });
    const s = login(lab.db, 'gus', 'first password');
    updateUser(lab.ctx, g.id, { password: 'second password' });
    expect(userFromToken(lab.db, s.token)).toBeNull();
    expect(() => login(lab.db, 'gus', 'first password')).toThrow(/Wrong username/);
    expect(login(lab.db, 'gus', 'second password').user.id).toBe(g.id);
    expect(rows(lab.db, `SELECT action FROM audit WHERE entity = 'user' AND entity_id = ? ORDER BY id DESC LIMIT 1`, g.id)[0]!.action).toBe('update_with_password');
  });

  it('URS-AC-08 keeps credentials, sessions and settings out of reach of the assistant', () => {
    for (const sql of ['SELECT * FROM auth_user', 'SELECT token_hash FROM auth_session', 'SELECT * FROM app_setting', `SELECT * FROM "auth_user"`]) expect(() => guardSql(sql)).toThrow(/not available/);
    expect(() => guardSql(`UPDATE entry SET status = 'draft'`)).toThrow(/Only SELECT/);
    expect(guardSql('SELECT signer_name, meaning, signed_at FROM signature')).toContain('signature');
  });
});

describe('upgrading', () => {
  it('URS-RI-07 upgrades a lab from the previous release without breaking its audit trail, and protects its locked entries', () => {
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    const db = new DatabaseSync(':memory:');
    migrate(db, 2);
    // two audit entries and a locked entry, written the way release 0.2.0 wrote them
    let prev = '0'.repeat(64);
    for (const [i, action] of ['create', 'lock'].entries()) {
      const r = [`2026-01-0${i + 1}T10:00:00.000Z`, 1, 'Old Hand', 'user', action, 'entry', 1, null, '{"status":"x"}', prev];
      const hash = crypto.createHash('sha256').update(JSON.stringify(r)).digest('hex');
      db.prepare('INSERT INTO audit (at, actor_id, actor_name, via, action, entity, entity_id, before, after, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(...(r as never[]), hash);
      prev = hash;
    }
    db.exec(`INSERT INTO entry (title, entry_date, body_md, status, locked_at, created_at, updated_at) VALUES ('Old entry', '2026-01-01', 'old text', 'locked', 'x', 'x', 'x')`);
    migrate(db);
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION);
    expect(verifyAudit(db)).toMatchObject({ ok: true, count: 2 });
    audit({ db, actor: { id: 1, name: 'New Hand' }, via: 'user', dataDir: '', reason: 'after the upgrade' }, 'note', 'entry', 1, null, null);
    expect(verifyAudit(db)).toMatchObject({ ok: true, count: 3 });
    expect(() => db.exec(`UPDATE entry SET body_md = 'tamper' WHERE id = 1`)).toThrow(/locked entry cannot be changed/);
    expect(verifySignatures(db)).toMatchObject({ ok: true, count: 0 });
    db.close();
  });

  it('URS-RI-09 keeps every signature, and its protection, when the signature table is rebuilt in an upgrade', () => {
    const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');
    const db = new DatabaseSync(':memory:');
    migrate(db, 3);
    db.exec(`INSERT INTO auth_user (username, display_name, role, pw_hash, created_at) VALUES ('old', 'Old Hand', 'admin', 'x', 'x');
      INSERT INTO entry (title, entry_date, body_md, created_at, updated_at) VALUES ('Signed in 0.3.0', '2026-11-30', 'text', 'x', 'x')`);
    const hash = entryHash(db, 1);
    db.prepare(`INSERT INTO signature (entity, entity_id, signer_id, signer_name, meaning, comment, record_hash, signed_at) VALUES ('entry', 1, 1, 'Old Hand', 'authorship', 'kept', ?, '2026-11-30T10:00:00.000Z')`).run(hash);
    expect(() => db.exec(`INSERT INTO signature (entity, entity_id, signer_id, signer_name, meaning, record_hash, signed_at) VALUES ('attachment', 1, 1, 'x', 'review', 'x', 'x')`)).toThrow(/CHECK/);
    migrate(db);
    expect(db.prepare('SELECT * FROM signature').all()).toEqual([{ id: 1, entity: 'entry', entity_id: 1, signer_id: 1, signer_name: 'Old Hand', meaning: 'authorship', comment: 'kept', record_hash: hash, signed_at: '2026-11-30T10:00:00.000Z' }]);
    expect(verifySignatures(db)).toMatchObject({ ok: true, count: 1 });
    expect(() => db.exec(`UPDATE signature SET signer_name = 'x'`)).toThrow(/cannot be changed/);
    expect(() => db.exec('DELETE FROM signature')).toThrow(/cannot be removed/);
    expect(() => db.exec(`INSERT INTO signature (entity, entity_id, signer_id, signer_name, meaning, record_hash, signed_at) VALUES ('sample', 1, 1, 'x', 'review', 'x', 'x')`)).toThrow(/CHECK/);
    db.close();
  });
});

/* the same controls, through the web API */
describe('controls at the API', () => {
  let db: DB, runner: QueryRunner, dataDir: string, app: ReturnType<typeof createApp>;
  const jar: Record<string, string> = {};
  let who = 'ada';
  async function req(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
    const h: Record<string, string> = { host: 'localhost', ...(method !== 'GET' ? { 'x-samplestead': '1', origin: 'http://localhost', 'content-type': 'application/json' } : {}), ...(jar[who] ? { cookie: jar[who]! } : {}), ...headers };
    const res = await app.request(`http://localhost/api${url}`, { method, headers: h, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    const set = res.headers.get('set-cookie');
    if (set && set.includes('samplestead_session=') && !/Max-Age=0/i.test(set)) jar[who] = set.split(';')[0]!;
    const text = await res.text();
    let data: any = text;
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    return { status: res.status, data, res };
  }
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-compliance-'));
    const file = path.join(dataDir, 'lab.db');
    db = openDb(file);
    runner = new QueryRunner(file);
    app = createApp({ db, dataDir, runner, llmOverride: null });
    await req('POST', '/setup', { username: 'ada', display_name: 'Ada Admin', password: PW });
    await req('POST', '/users', { username: 'mel', display_name: 'Mel Member', password: 'mels password', role: 'member' });
    who = 'mel';
    await req('POST', '/login', { username: 'mel', password: 'mels password' });
    who = 'ada';
  });
  afterAll(async () => { await runner.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

  it('URS-AC-02 serves nothing without a sign-in and keeps admin functions from members', async () => {
    who = 'nobody';
    for (const url of ['/samples', '/entries', '/audit', '/export/all.json', '/export/audit.csv', '/users']) expect((await req('GET', url)).status, url).toBe(401);
    who = 'mel';
    for (const url of ['/users', '/export/all.json', '/export/audit.csv', '/export/backup.db', '/backups', '/settings/security', '/settings/llm']) expect((await req('GET', url)).status, url).toBe(403);
    expect((await req('POST', '/users', { username: 'x1', display_name: 'X', password: 'long enough pw', role: 'admin' })).status).toBe(403);
    expect((await req('PUT', '/settings/security', { session_idle_minutes: 0 })).status).toBe(403);
    expect((await req('PATCH', '/users/1', { role: 'member' })).status).toBe(403);
    who = 'ada';
    expect((await req('GET', '/users')).status).toBe(200);
  });

  it('URS-AT-05 gives an admin the whole audit trail as a file, and records that it was taken', async () => {
    const r = await req('GET', '/export/audit.csv');
    expect(r.status).toBe(200);
    expect(r.res.headers.get('content-disposition')).toMatch(/samplestead-audit-\d{4}-\d{2}-\d{2}\.csv/);
    const lines = String(r.data).trim().split('\n');
    expect(lines[0]).toContain('id,at,actor_id,actor_name,via,action,entity,entity_id,reason,before,after,prev_hash,hash');
    const n = (db.prepare('SELECT count(*) n FROM audit').get() as { n: number }).n;
    expect(lines.length).toBeGreaterThanOrEqual(n); // the export itself is the newest entry
    expect((db.prepare('SELECT action, entity FROM audit ORDER BY id DESC LIMIT 1').get() as any)).toMatchObject({ action: 'export', entity: 'audit' });
    const v = (await req('GET', '/audit/verify')).data;
    expect(v).toMatchObject({ ok: true, signatures: { ok: true } });
  });

  it('URS-AT-06 asks for a reason before a result set is deleted and keeps it with the deletion', async () => {
    const rs = (await req('POST', '/results', { meta: { name: 'To delete' }, rows: [{ analyte: 'OD', value: 1 }, { analyte: 'OD', value: 2 }] })).data;
    const refused = await req('DELETE', `/results/${rs.id}`);
    expect(refused.status).toBe(400);
    expect(refused.data.error).toMatch(/reason/);
    expect((await req('GET', `/results/${rs.id}`)).status).toBe(200);
    expect((await req('DELETE', `/results/${rs.id}`, {}, { 'x-change-reason': encodeURIComponent('Wrong plate was read: Sören confirmed') })).status).toBe(200);
    const row = db.prepare(`SELECT * FROM audit WHERE entity = 'result_set' AND action = 'delete' ORDER BY id DESC LIMIT 1`).get() as any;
    expect(row.reason).toBe('Wrong plate was read: Sören confirmed');
    expect(JSON.parse(row.before)).toMatchObject({ name: 'To delete', row_count: 2 });
    expect(row.actor_name).toBe('Ada Admin');
  });

  it('URS-ES-06 shows the signatures with the entry and takes none without the signer\'s own password', async () => {
    const e = (await req('POST', '/entries', { title: 'API signed', body_md: 'done' })).data;
    expect((await req('POST', `/entries/${e.id}/lock`, {})).status).toBe(400);
    expect((await req('POST', `/entries/${e.id}/lock`, { password: 'mels password' })).status).toBe(403);
    const lockedEntry = await req('POST', `/entries/${e.id}/lock`, { password: PW, comment: 'Final' });
    expect(lockedEntry.status).toBe(200);
    expect(lockedEntry.data.signatures).toHaveLength(1);
    who = 'mel';
    expect((await req('POST', `/entries/${e.id}/review`, { password: PW })).status).toBe(403);
    expect((await req('POST', `/entries/${e.id}/review`, { password: 'mels password', comment: 'Agreed' })).status).toBe(200);
    const back = (await req('GET', `/entries/${e.id}`)).data;
    expect(back.signatures.map((s: any) => [s.signer_name, s.meaning, s.comment])).toEqual([['Ada Admin', 'authorship', 'Final'], ['Mel Member', 'review', 'Agreed']]);
    expect((await req('PATCH', `/entries/${e.id}`, { body_md: 'edit after signing' })).status).toBe(400);
    who = 'ada';
  });

  it('URS-ES-10 takes approvals and file signatures at the web API only with the right role and password, and shows them', async () => {
    const p = (await req('POST', '/protocols', { name: 'API protocol', body_md: 'steps' })).data;
    const v = p.versions[0].id;
    who = 'mel';
    expect((await req('POST', `/protocols/versions/${v}/approve`, { password: 'a new password' })).status).toBe(403);
    who = 'ada';
    expect((await req('POST', `/protocols/versions/${v}/approve`, {})).status).toBe(400);
    const approved = await req('POST', `/protocols/versions/${v}/approve`, { password: PW, comment: 'OK' });
    expect(approved.status).toBe(200);
    expect(approved.data.versions[0].approvals.map((g: any) => [g.signer_name, g.meaning])).toEqual([['Ada Admin', 'approval']]);
    expect((await req('GET', '/protocols')).data.find((x: any) => x.id === p.id).latest_approved).toBe(1);

    const e = (await req('POST', '/entries', { title: 'Holder' })).data;
    const form = new FormData();
    form.append('file', new File(['certificate text'], 'certificate.txt', { type: 'text/plain' }));
    const up = await app.request(`http://localhost/api/attachments?owner_kind=entry&owner_id=${e.id}`, { method: 'POST', headers: { host: 'localhost', 'x-samplestead': '1', origin: 'http://localhost', cookie: jar.ada! }, body: form });
    const a = await up.json() as { id: number };
    expect((await req('POST', `/attachments/${a.id}/sign`, { password: 'nope', meaning: 'review' })).status).toBe(403);
    expect((await req('POST', `/attachments/${a.id}/sign`, { password: PW, meaning: 'approval', comment: 'Checked' })).status).toBe(200);
    const listed = (await req('GET', `/attachments?owner_kind=entry&owner_id=${e.id}`)).data;
    expect(listed[0].signatures.map((g: any) => [g.signer_name, g.meaning, g.comment])).toEqual([['Ada Admin', 'approval', 'Checked']]);
    expect((await req('GET', '/audit/verify')).data.signatures.ok).toBe(true);
  });

  it('URS-AC-09 checks the current password, without opening a session, before a password change', async () => {
    who = 'mel';
    const sessions = () => (db.prepare(`SELECT count(*) n FROM auth_session s JOIN auth_user u ON u.id = s.user_id WHERE u.username = 'mel'`).get() as { n: number }).n;
    const me = (await req('GET', '/state')).data.user.id;
    expect(sessions()).toBe(1);
    expect((await req('PATCH', `/users/${me}`, { password: 'a new password', current_password: 'wrong' })).status).toBe(400);
    expect(sessions()).toBe(1);
    expect((await req('PATCH', `/users/${me}`, { password: 'a new password', current_password: 'mels password' })).status).toBe(200);
    expect(sessions()).toBe(1); // the old session ended and one new one began
    expect((await req('GET', '/state')).data.user.username).toBe('mel');
    who = 'ada';
  });

  it('URS-RI-06 hands every record out in open formats, with the audit trail and the signatures', async () => {
    const all = (await req('GET', '/export/all.json')).data;
    for (const t of ['sample', 'entry', 'protocol_version', 'attachment', 'result', 'entry_review', 'signature', 'audit']) expect(Array.isArray(all[t]), t).toBe(true);
    expect(all.signature.length).toBeGreaterThanOrEqual(2);
    expect(all.audit.length).toBeGreaterThan(5);
    expect(JSON.stringify(all)).not.toContain('scrypt$');
    expect((await req('GET', '/export/samples.csv')).status).toBe(200);
  });
});
