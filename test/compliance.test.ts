import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { Fetch, anchorDue, anchorNow, anchorProof, checkProofFile, listAnchors, readOts, readTimestamp, saveAnchoring, verifyAnchors } from '../src/server/anchor.js';
import { createApp } from '../src/server/api.js';
import { audit, listAudit, verifyAudit } from '../src/server/audit.js';
import { confirmPassword, createUser, login, logout, saveSecurity, updateUser, userFromToken } from '../src/server/auth.js';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { DB, SCHEMA_VERSION, migrate, openDb } from '../src/server/db.js';
import { addSchedule, createEquipment, getEquipment, logEquipmentEvent, updateEquipment, updateSchedule } from '../src/server/equipment.js';
import { reviewEntry } from '../src/server/extras.js';
import { importInstrumentFile } from '../src/server/instrument.js';
import { addAction, closeDeviation, decideChange, getChange, getDeviation, raiseDeviation, requestChange, resolveAction, updateDeviation } from '../src/server/quality.js';
import { isTrained, recordTraining, withdrawTraining } from '../src/server/training.js';
import { addAttachment, addProtocolVersion, approveProtocolVersion, createEntry, createProtocol, getProtocol, listProtocols, lockEntry, updateEntry, verifyAttachments } from '../src/server/notebook.js';
import { QueryRunner } from '../src/server/queryrunner.js';
import { createResultSet } from '../src/server/results.js';
import { createSample, createType, updateSample } from '../src/server/samples.js';
import { guardSql } from '../src/server/sqlguard.js';
import { entryHash, listSignatures, recordHash, signAttachment, signaturesOf, verifySignatures } from '../src/server/signatures.js';
import { Ctx } from '../src/server/audit.js';
import { restoreBackupArchive, verifyBackupArchive, writeBackupArchive } from '../src/server/backup.js';
import { beginSignIn, finishSignIn, loadOidc, resetOidcState, saveOidc } from '../src/server/oidc.js';
import { TarWriter, readTar, writeEntry } from '../src/server/tar.js';
import { authorize, fakeIdp } from './fake-idp.js';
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

describe('equipment, training, deviations and change control', () => {
  const day = (offset: number) => new Date(Date.now() + offset * 86400_000).toISOString().slice(0, 10);
  const rules = (r: Record<string, boolean>) => saveSecurity(lab.ctx, r);
  afterAll(() => { rules({ require_change_control: false, require_training: false, require_equipment_in_calibration: false }); });

  it('URS-EQ-01 keeps a log for each instrument that can only grow, and moves a due date on when the work is logged', () => {
    const eq = createEquipment(bob, { name: 'Balance', kind: 'Balance', serial: 'B-1' });
    expect(eq.code).toMatch(/^EQ-\d{4}$/);
    const s = addSchedule(bob, eq.id, { kind: 'calibration', name: 'Yearly calibration', interval_days: 365, next_due: day(-2) }).schedules[0]!;
    expect(() => logEquipmentEvent(bob, eq.id, { schedule_id: s.id })).toThrow(/pass, adjusted or fail/);
    expect(() => logEquipmentEvent(bob, eq.id, { schedule_id: s.id, result: 'pass', performed_on: day(2) })).toThrow(/before it is done/);
    const after = logEquipmentEvent(bob, eq.id, { schedule_id: s.id, result: 'pass', performed_on: day(-1), certificate: 'CAL-77', performed_by: 'Calibration service' });
    expect(after.schedules[0]!.next_due).toBe(day(364));
    expect(after.events[0]).toMatchObject({ kind: 'calibration', result: 'pass', certificate: 'CAL-77', performed_by: 'Calibration service', actor_name: 'Bob Bench' });
    const log = rows(lab.db, `SELECT * FROM audit WHERE entity = 'equipment' AND entity_id = ? AND action = 'log'`, eq.id);
    expect(JSON.parse(log[0]!.after)).toMatchObject({ result: 'pass', due_before: day(-2), next_due: day(364) });
    expect(() => lab.db.exec(`UPDATE equipment_event SET result = 'fail'`)).toThrow(/cannot be changed/);
    expect(() => lab.db.exec('DELETE FROM equipment_event')).toThrow(/cannot be removed/);
    // a due date moves by logging work. Moving it by hand needs a reason, which is kept
    expect(() => updateSchedule(bob, s.id, { next_due: day(400) })).toThrow(/reason/);
    updateSchedule({ ...bob, reason: 'Service visit booked for next month' }, s.id, { next_due: day(400) });
    expect(rows(lab.db, `SELECT reason FROM audit WHERE entity = 'equipment' AND action = 'update_schedule' ORDER BY id DESC LIMIT 1`)[0]!.reason).toBe('Service visit booked for next month');
    expect(verifyAudit(lab.db).ok).toBe(true);
  });

  it('URS-EQ-02 keeps equipment that is out of service, or overdue for calibration where the lab asks, out of new entries', () => {
    const eq = createEquipment(bob, { name: 'Pipette P20' });
    const s = addSchedule(bob, eq.id, { kind: 'calibration', interval_days: 180, next_due: day(-10) }).schedules[0]!;
    const e = createEntry(bob, { title: 'Dilutions', equipment_ids: [eq.id] });
    expect(e.equipment.map((x) => x.code)).toEqual([eq.code]);
    // with the rule on, an instrument whose calibration is overdue cannot be named
    rules({ require_equipment_in_calibration: true });
    expect(() => createEntry(bob, { title: 'More dilutions', equipment_ids: [eq.id] })).toThrow(/due for calibration/);
    expect(() => updateEntry(bob, createEntry(bob, { title: 'Later' }).id, { equipment_ids: [eq.id] })).toThrow(/due for calibration/);
    // a failed calibration takes it out of service, and it stays out until someone says why it is fit again
    expect(logEquipmentEvent(bob, eq.id, { schedule_id: s.id, result: 'fail' })).toMatchObject({ status: 'out_of_service' });
    expect(getEquipment(lab.db, eq.id).schedules[0]!.next_due).toBe(day(-10));
    rules({ require_equipment_in_calibration: false });
    expect(() => createEntry(bob, { title: 'More dilutions', equipment_ids: [eq.id] })).toThrow(/out of service/);
    // the entry that used it before it failed keeps naming it: that link is how the affected work is found
    expect(updateEntry(bob, e.id, { body_md: 'Done before the failed calibration.' }).equipment).toHaveLength(1);
    expect(getEquipment(lab.db, eq.id).entries.map((n) => n.id)).toEqual([e.id]);
    expect(lockEntry(bob, e.id, { password: BOB_PW }).status).toBe('locked');
    expect(() => updateEquipment(bob, eq.id, { status: 'in_service' })).toThrow(/reason/);
    logEquipmentEvent(bob, eq.id, { schedule_id: s.id, result: 'adjusted' });
    updateEquipment({ ...bob, reason: 'Seal replaced, recalibrated' }, eq.id, { status: 'in_service' });
    rules({ require_equipment_in_calibration: true });
    expect(createEntry(bob, { title: 'More dilutions', equipment_ids: [eq.id] }).equipment).toHaveLength(1);
    rules({ require_equipment_in_calibration: false });
  });

  it('URS-EQ-03 covers the equipment an entry names with its signature and holds it once the entry is locked', () => {
    const eq = createEquipment(bob, { name: 'Centrifuge' }), other = createEquipment(bob, { name: 'Vortex' });
    const plain = createEntry(bob, { title: 'No equipment' });
    const e = createEntry(bob, { title: 'Spin' });
    const before = entryHash(lab.db, e.id);
    updateEntry(bob, e.id, { equipment_ids: [eq.id] });
    expect(entryHash(lab.db, e.id)).not.toBe(before);
    lockEntry(bob, e.id, { password: BOB_PW });
    expect(() => updateEntry(bob, e.id, { equipment_ids: [other.id] })).toThrow(/locked/);
    expect(() => lab.db.prepare('INSERT INTO entry_equipment (entry_id, equipment_id) VALUES (?,?)').run(e.id, other.id)).toThrow(/locked entry cannot be changed/);
    expect(() => lab.db.prepare('DELETE FROM entry_equipment WHERE entry_id = ?').run(e.id)).toThrow(/locked entry cannot be changed/);
    expect(verifySignatures(lab.db).ok).toBe(true);
    // an entry without equipment keeps the fingerprint that earlier releases gave it
    const p = lab.db.prepare('SELECT title, entry_date, body_md, protocol_version_id FROM entry WHERE id = ?').get(plain.id) as Record<string, unknown>;
    expect(entryHash(lab.db, plain.id)).toBe(crypto.createHash('sha256').update(JSON.stringify(['entry', plain.id, p.title, p.entry_date, p.body_md, p.protocol_version_id, [], []])).digest('hex'));
  });

  it('URS-TR-01 takes a training record only from an admin, by signature, and never changes it: it can only be withdrawn with a reason', () => {
    const p = createProtocol(bob, { name: 'Weighing', body_md: 'v1' });
    const input = { user_id: bob.actor.id!, protocol_id: p.id, trained_on: day(-5), expires_on: day(360) };
    expect(() => recordTraining(bob, input, { password: BOB_PW })).toThrow(/Only an admin/);
    expect(() => recordTraining(lab.ctx, input, { password: 'wrong' })).toThrow(/password is not correct/);
    expect(() => recordTraining({ ...lab.ctx, via: 'agent' }, input, { password: PW })).toThrow(/Only a signed-in person/);
    expect(() => recordTraining(lab.ctx, { ...input, trained_on: day(3) }, { password: PW })).toThrow(/before it has taken place/);
    expect(rows(lab.db, 'SELECT count(*) n FROM training_record WHERE protocol_id = ?', p.id)[0]!.n).toBe(0);
    const t = recordTraining(lab.ctx, input, { password: PW, comment: 'Watched two weighings' });
    expect(t).toMatchObject({ user_id: bob.actor.id, protocol: 'Weighing', trained_version: 1, trainer_name: 'Ada Admin' });
    expect(t.signatures[0]).toMatchObject({ signer_name: 'Ada Admin', meaning: 'approval', comment: 'Watched two weighings', record_hash: recordHash(lab.db, 'training_record', t.id) });
    expect(() => lab.db.prepare(`UPDATE training_record SET expires_on = '2099-01-01' WHERE id = ?`).run(t.id)).toThrow(/cannot be changed/);
    expect(() => lab.db.prepare('DELETE FROM training_record WHERE id = ?').run(t.id)).toThrow(/cannot be removed/);
    expect(isTrained(lab.db, bob.actor.id!, p.versions[0]!.id)).toBe(true);
    expect(() => withdrawTraining(bob, t.id, 'x')).toThrow(/Only an admin/);
    expect(() => withdrawTraining(lab.ctx, t.id, ' ')).toThrow(/reason/);
    expect(withdrawTraining(lab.ctx, t.id, 'Weighed without the draught shield twice')).toMatchObject({ withdrawn_by: 'Ada Admin', withdrawn_reason: 'Weighed without the draught shield twice' });
    expect(isTrained(lab.db, bob.actor.id!, p.versions[0]!.id)).toBe(false);
    expect(() => lab.db.prepare('UPDATE training_record SET withdrawn_at = NULL WHERE id = ?').run(t.id)).toThrow(/cannot be changed/);
    expect(rows(lab.db, `SELECT reason FROM audit WHERE entity = 'training_record' AND action = 'withdraw' AND entity_id = ?`, t.id)[0]!.reason).toMatch(/draught shield/);
    // a withdrawal is not part of what the trainer signed, so the signature still matches
    expect(verifySignatures(lab.db).ok).toBe(true);
  });

  it('URS-TR-02 can hold entries to people whose training on the protocol is current', () => {
    const p = createProtocol(lab.ctx, { name: 'Titration', body_md: 'v1' });
    const v1 = p.versions[0]!.id;
    const draft = createEntry(bob, { title: 'Written before the rule', protocol_version_id: v1 });
    const done = createEntry(lab.ctx, { title: 'For review', protocol_version_id: v1 });
    lockEntry(lab.ctx, done.id, { password: PW });
    rules({ require_training: true });
    expect(() => createEntry(bob, { title: 'Run 1', protocol_version_id: v1 })).toThrow(/no current training on "Titration"/);
    expect(() => lockEntry(bob, draft.id, { password: BOB_PW })).toThrow(/no current training/);
    expect(() => reviewEntry(bob, done.id, { password: BOB_PW })).toThrow(/no current training/);
    expect(createEntry(bob, { title: 'No protocol' }).id).toBeGreaterThan(0);
    // training that has run out does not count
    recordTraining(lab.ctx, { user_id: bob.actor.id!, protocol_id: p.id, trained_on: day(-400), expires_on: day(-35) }, { password: PW });
    expect(() => createEntry(bob, { title: 'Run 1', protocol_version_id: v1 })).toThrow(/no current training/);
    recordTraining(lab.ctx, { user_id: bob.actor.id!, protocol_id: p.id, trained_on: day(-1) }, { password: PW });
    expect(lockEntry(bob, draft.id, { password: BOB_PW }).status).toBe('locked');
    expect(reviewEntry(bob, done.id, { password: BOB_PW }).reviewer_name).toBe('Bob Bench');
    // it carries over to a new version, until a change asks for retraining
    const v2 = addProtocolVersion(lab.ctx, p.id, { body_md: 'v2, wording only' }).versions[0]!.id;
    expect(isTrained(lab.db, bob.actor.id!, v2)).toBe(true);
    const v3 = addProtocolVersion(lab.ctx, p.id, { body_md: 'v3, new endpoint' }, { change: 'CHG-TEST', retrain: true }).versions[0]!.id;
    expect(isTrained(lab.db, bob.actor.id!, v3)).toBe(false);
    expect(isTrained(lab.db, bob.actor.id!, v2)).toBe(true);
    expect(() => createEntry(bob, { title: 'Run 2', protocol_version_id: v3 })).toThrow(/version 3/);
    recordTraining(lab.ctx, { user_id: bob.actor.id!, protocol_id: p.id }, { password: PW });
    expect(createEntry(bob, { title: 'Run 2', protocol_version_id: v3 }).protocol?.version).toBe(3);
    rules({ require_training: false });
    expect(createEntry(lab.ctx, { title: 'Rule off', protocol_version_id: v3 }).id).toBeGreaterThan(0);
  });

  it('URS-DV-01 closes a deviation only by an admin\'s signature, once it has a root cause and no open action', () => {
    const d = raiseDeviation(bob, { title: 'Plate left on the bench overnight', severity: 'major', occurred_on: day(-1) });
    expect(d).toMatchObject({ code: expect.stringMatching(/^DEV-\d{4}$/), status: 'open', raised_by: bob.actor.id });
    const withAction = addAction(bob, d.id, { kind: 'corrective', description: 'Add a step to the checklist', owner_id: bob.actor.id, due_on: day(7) });
    expect(() => closeDeviation(bob, d.id, { password: BOB_PW })).toThrow(/Only an admin/);
    expect(() => closeDeviation(lab.ctx, d.id, { password: PW })).toThrow(/root cause/);
    updateDeviation(bob, d.id, { root_cause: 'The end-of-day checklist does not mention plates.' });
    expect(() => closeDeviation(lab.ctx, d.id, { password: PW })).toThrow(/1 action is still open/);
    expect(() => resolveAction(bob, withAction.actions[0]!.id, { status: 'done' })).toThrow(/what was done/);
    resolveAction(bob, withAction.actions[0]!.id, { status: 'done', outcome: 'Checklist changed and read out at the meeting.' });
    expect(() => closeDeviation(lab.ctx, d.id, { password: 'wrong' })).toThrow(/password is not correct/);
    expect(getDeviation(lab.db, d.id).status).toBe('open');
    const closed = closeDeviation(lab.ctx, d.id, { password: PW, comment: 'Effective' });
    expect(closed).toMatchObject({ status: 'closed' });
    expect(closed.signatures[0]).toMatchObject({ signer_name: 'Ada Admin', meaning: 'approval', comment: 'Effective', record_hash: recordHash(lab.db, 'deviation', d.id) });
    const trail = rows(lab.db, `SELECT action, actor_name FROM audit WHERE entity = 'deviation' AND entity_id = ? ORDER BY id`, d.id).map((r) => `${r.actor_name} ${r.action}`);
    expect(trail).toEqual(['Bob Bench create', 'Bob Bench add_action', 'Bob Bench update', 'Bob Bench complete_action', 'Ada Admin close', 'Ada Admin sign']);
  });

  it('URS-DV-02 holds a closed deviation and its actions in the database itself, and never removes a deviation', () => {
    const d = raiseDeviation(bob, { title: 'Wrong buffer lot', root_cause: 'Two lots shared a shelf.' });
    const a = addAction(bob, d.id, { kind: 'correction', description: 'Repeat the run' }).actions[0]!;
    expect(() => lab.db.prepare('DELETE FROM deviation WHERE id = ?').run(d.id)).toThrow(/cannot be removed/);
    expect(() => lab.db.prepare('DELETE FROM capa_action WHERE id = ?').run(a.id)).toThrow(/cannot be removed/);
    resolveAction(bob, a.id, { status: 'cancelled', outcome: 'The run was not affected.' });
    closeDeviation(lab.ctx, d.id, { password: PW });
    expect(() => updateDeviation(bob, d.id, { title: 'x' })).toThrow(/closed/);
    expect(() => addAction(bob, d.id, { description: 'late' })).toThrow(/closed/);
    expect(() => lab.db.prepare(`UPDATE deviation SET root_cause = 'x' WHERE id = ?`).run(d.id)).toThrow(/closed deviation cannot be changed/);
    expect(() => lab.db.prepare(`UPDATE capa_action SET outcome = 'x' WHERE id = ?`).run(a.id)).toThrow(/closed deviation cannot be changed/);
    expect(() => lab.db.prepare(`INSERT INTO capa_action (deviation_id, kind, description, created_at) VALUES (?, 'corrective', 'x', 'x')`).run(d.id)).toThrow(/closed deviation cannot be changed/);
    expect(verifySignatures(lab.db).ok).toBe(true);
  });

  it('URS-CC-01 approves a change only by the signature of an admin who did not ask for it, and writes the approved text as the next version', () => {
    const p = createProtocol(bob, { name: 'Buffer preparation', body_md: 'v1 text' });
    expect(() => requestChange(bob, { protocol_id: p.id, title: 'pH', reason: '', proposed_body_md: 'v2 text' })).toThrow(/why/);
    expect(() => requestChange(bob, { protocol_id: p.id, title: 'pH', reason: 'x', proposed_body_md: 'v1 text' })).toThrow(/same as the current/);
    const c = requestChange(bob, { protocol_id: p.id, title: 'Adjust pH at room temperature', reason: 'pH drifted when adjusted cold.', impact: 'None on stored buffer.', proposed_body_md: 'v2 text', retraining: true });
    expect(c).toMatchObject({ code: expect.stringMatching(/^CHG-\d{4}$/), status: 'open', base_version: 1, requested_by_name: 'Bob Bench' });
    expect(() => decideChange(bob, c.id, { approve: true, password: BOB_PW })).toThrow(/Only an admin/);
    expect(() => decideChange(lab.ctx, c.id, { approve: true, password: 'wrong' })).toThrow(/password is not correct/);
    expect(() => decideChange(lab.ctx, c.id, { approve: false })).toThrow(/why the change is rejected/);
    expect(getProtocol(lab.db, p.id).versions).toHaveLength(1);
    const done = decideChange(lab.ctx, c.id, { approve: true, password: PW, note: 'Agreed at the lab meeting' });
    expect(done).toMatchObject({ status: 'approved', decided_by_name: 'Ada Admin', new_version: 2 });
    expect(done.signatures[0]).toMatchObject({ signer_name: 'Ada Admin', meaning: 'approval', record_hash: recordHash(lab.db, 'change_request', c.id) });
    const v2 = getProtocol(lab.db, p.id).versions[0]!;
    expect(v2).toMatchObject({ version: 2, body_md: 'v2 text', retrain: 1, change_note: `${c.code}: Adjust pH at room temperature` });
    expect(v2.approvals.map((g) => [g.signer_name, g.meaning])).toEqual([['Ada Admin', 'approval']]);
    // a decided request is held by the database, and cannot be decided twice
    expect(() => decideChange(lab.ctx, c.id, { approve: false, note: 'second thoughts' })).toThrow(/already been approved/);
    expect(() => lab.db.prepare(`UPDATE change_request SET proposed_body_md = 'x' WHERE id = ?`).run(c.id)).toThrow(/decided change request cannot be changed/);
    expect(() => lab.db.prepare('DELETE FROM change_request WHERE id = ?').run(c.id)).toThrow(/cannot be removed/);
    // the person who asked cannot approve, and a request written against an old version cannot be approved at all
    const own = requestChange(lab.ctx, { protocol_id: p.id, title: 'Own idea', reason: 'x', proposed_body_md: 'v3 by ada' });
    expect(() => decideChange(lab.ctx, own.id, { approve: true, password: PW })).toThrow(/another admin/);
    const stale = requestChange(bob, { protocol_id: p.id, title: 'Stale', reason: 'x', proposed_body_md: 'v3 by bob' });
    addProtocolVersion(bob, p.id, { body_md: 'v3 direct' });
    expect(() => decideChange(lab.ctx, stale.id, { approve: true, password: PW })).toThrow(/moved to version 3/);
    expect(decideChange(lab.ctx, stale.id, { approve: false, note: 'Out of date' })).toMatchObject({ status: 'rejected', decision_note: 'Out of date', new_version: null });
    expect(verifySignatures(lab.db).ok).toBe(true);
  });

  it('URS-CC-02 can hold protocol changes to approved change requests', () => {
    const p = createProtocol(bob, { name: 'Autoclave run', body_md: 'v1' });
    rules({ require_change_control: true });
    expect(() => addProtocolVersion(bob, p.id, { body_md: 'v2 direct' })).toThrow(/under change control/);
    expect(() => addProtocolVersion(lab.ctx, p.id, { body_md: 'v2 direct' })).toThrow(/under change control/);
    const c = requestChange(bob, { protocol_id: p.id, title: 'Longer cycle', reason: 'Indicator strips failed twice.', proposed_body_md: 'v2 by request' });
    expect(getProtocol(lab.db, p.id).versions).toHaveLength(1);
    decideChange(lab.ctx, c.id, { approve: true, password: PW });
    expect(getProtocol(lab.db, p.id).versions[0]).toMatchObject({ version: 2, body_md: 'v2 by request' });
    expect(getChange(lab.db, c.id).protocol_version_id).toBe(getProtocol(lab.db, p.id).versions[0]!.id);
    const row = rows(lab.db, `SELECT after FROM audit WHERE entity = 'protocol' AND entity_id = ? AND action = 'new_version'`, p.id)[0]!;
    expect(JSON.parse(row.after)).toMatchObject({ version: 2, change_request: c.code });
    rules({ require_change_control: false });
    expect(addProtocolVersion(bob, p.id, { body_md: 'v3 direct' }).versions[0]!.version).toBe(3);
  });

  it('URS-IF-01 attaches an instrument file unchanged and reads its values into a result set tied to the entry, the file and the instrument, all or nothing', () => {
    const reader = createEquipment(bob, { name: 'Plate reader' });
    const s = createSample(bob, { type_id: createType(lab.ctx, { name: 'Lysate', prefix: 'LY' }).id, name: 'Lysate 1' });
    const e = createEntry(bob, { title: 'Absorbance run' });
    const csv = ['Instrument: Reader 3000', 'Wavelength: 450 nm', '', 'Read 1,,,', ',1,2,3', 'A,0.11,0.12,0.13', 'B,0.21,0.22,0.23', '', 'Read 2,,,', ',1,2,3', 'A,1.11,1.12,1.13', 'B,1.21,1.22,'].join('\n');
    const bytes = Buffer.from(csv);
    const layout = { filename: 'layout.csv', bytes: Buffer.from(`Well,Sample\nA1,${s.code}\nB3,NOT-A-CODE`) };
    const out = importInstrumentFile(bob, e.id, { filename: 'run 7.csv', mime: 'text/csv', bytes, equipment_id: reader.id, unit: 'AU', layout });
    expect(out.reads).toEqual([{ label: 'Read 1', wells: 6 }, { label: 'Read 2', wells: 5 }]);
    expect(out.meta).toEqual([['Instrument', 'Reader 3000'], ['Wavelength', '450 nm']]);
    expect(out.attachment).toMatchObject({ owner_kind: 'entry', owner_id: e.id, size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
    expect(fs.readFileSync(path.join(lab.dataDir, 'attachments', out.attachment.sha256))).toEqual(bytes);
    expect(out.result_set).toMatchObject({ entry_id: e.id, source_attachment_id: out.attachment.id, equipment_id: reader.id, row_count: 11, run_date: e.entry_date });
    const values = rows(lab.db, 'SELECT well, analyte, value, unit, sample_id FROM result WHERE result_set_id = ? ORDER BY analyte, well', out.result_set.id);
    expect(values[0]).toEqual({ well: 'A1', analyte: 'Read 1', value: 0.11, unit: 'AU', sample_id: s.id });
    expect(values.filter((v) => v.analyte === 'Read 2').map((v) => v.value)).toEqual([1.11, 1.12, 1.13, 1.21, 1.22]);
    expect(out.entry.equipment.map((x) => x.id)).toEqual([reader.id]);
    expect(out.entry.result_sets.map((r) => r.id)).toEqual([out.result_set.id]);
    const trail = rows(lab.db, `SELECT action, via, after FROM audit WHERE entity = 'entry' AND entity_id = ? ORDER BY id`, e.id);
    expect(trail.map((r) => r.action)).toEqual(['create', 'attach', 'instrument_file']);
    expect(JSON.parse(trail[2]!.after)).toMatchObject({ sha256: out.attachment.sha256, result_set_id: out.result_set.id, rows: 11, equipment: reader.code });
    // a file that cannot be read, or an instrument that is out of service, leaves nothing behind
    const counts = () => rows(lab.db, `SELECT (SELECT count(*) FROM attachment) a, (SELECT count(*) FROM result_set) r, (SELECT count(*) FROM audit) n`)[0];
    const before = counts();
    expect(() => importInstrumentFile(bob, e.id, { filename: 'notes.csv', mime: 'text/csv', bytes: Buffer.from('just,some\nwords,here') })).toThrow(/No plate grid/);
    updateEquipment({ ...bob, reason: 'Lamp failed' }, reader.id, { status: 'out_of_service' });
    expect(() => importInstrumentFile(bob, e.id, { filename: 'run 8.csv', mime: 'text/csv', bytes, equipment_id: reader.id })).toThrow(/out of service/);
    expect({ ...counts(), n: 0 }).toEqual({ ...before, n: 0 });
    expect(counts()!.n).toBe(before!.n + 1);
    // the file is part of what the author signs, and a locked entry takes no more files
    lockEntry(bob, e.id, { password: BOB_PW });
    expect(() => importInstrumentFile(bob, e.id, { filename: 'late.csv', mime: 'text/csv', bytes })).toThrow(/locked/);
    expect(verifySignatures(lab.db).ok).toBe(true);
    expect(verifyAttachments(lab.db, lab.dataDir).ok).toBe(true);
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
    // the fingerprint of the same entry, as this release computes it
    const now = new DatabaseSync(':memory:');
    migrate(now);
    now.exec(`INSERT INTO entry (title, entry_date, body_md, created_at, updated_at) VALUES ('Signed in 0.3.0', '2026-11-30', 'text', 'x', 'x')`);
    const hash = entryHash(now, 1);
    now.close();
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

  it('URS-ES-11 takes a training record, the closing of a deviation and the approval of a change at the web API only from an admin with their own password', async () => {
    const p = (await req('POST', '/protocols', { name: 'Controlled protocol', body_md: 'v1' })).data;
    who = 'mel';
    const mel = (await req('GET', '/state')).data.user.id;
    const dev = (await req('POST', '/deviations', { title: 'Seen at the API', root_cause: 'Known' })).data;
    const chg = (await req('POST', '/changes', { protocol_id: p.id, title: 'Reword', reason: 'Clearer', proposed_body_md: 'v2' })).data;
    expect((await req('POST', '/training', { user_id: mel, protocol_id: p.id, password: 'mels password' })).status).toBe(403);
    expect((await req('POST', `/deviations/${dev.id}/close`, { password: 'mels password' })).status).toBe(403);
    expect((await req('POST', `/changes/${chg.id}/approve`, { password: 'mels password' })).status).toBe(403);
    expect((await req('POST', `/changes/${chg.id}/reject`, { note: 'no' })).status).toBe(403);
    who = 'ada';
    for (const [url, body] of [['/training', { user_id: mel, protocol_id: p.id }], [`/deviations/${dev.id}/close`, {}], [`/changes/${chg.id}/approve`, {}]] as const) {
      expect((await req('POST', url, body)).status, url).toBe(400);
      expect((await req('POST', url, { ...body, password: 'mels password' })).status, url).toBe(403);
    }
    expect(db.prepare(`SELECT count(*) n FROM signature WHERE entity IN ('training_record','deviation','change_request')`).get()).toEqual({ n: 0 });
    const t = await req('POST', '/training', { user_id: mel, protocol_id: p.id, password: PW });
    expect(t.data.signatures.map((g: any) => [g.signer_name, g.meaning])).toEqual([['Ada Admin', 'approval']]);
    expect((await req('GET', '/training/matrix')).data.protocols.find((x: any) => x.id === p.id).trained).toEqual([mel]);
    expect((await req('POST', `/deviations/${dev.id}/close`, { password: PW })).data.signatures).toHaveLength(1);
    const approved = await req('POST', `/changes/${chg.id}/approve`, { password: PW });
    expect(approved.data).toMatchObject({ status: 'approved', new_version: 2 });
    expect((await req('GET', `/protocols/${p.id}`)).data.versions[0]).toMatchObject({ version: 2, body_md: 'v2' });
    // the three rules are settings that only an admin can change, and a change is recorded
    who = 'mel';
    expect((await req('PUT', '/settings/security', { require_training: true })).status).toBe(403);
    who = 'ada';
    expect((await req('PUT', '/settings/security', { require_training: true })).data).toMatchObject({ require_training: true, require_change_control: false });
    expect((await req('PUT', '/settings/security', { require_training: false })).data.require_training).toBe(false);
    expect(db.prepare(`SELECT count(*) n FROM audit WHERE entity = 'settings' AND after LIKE '%require_training%'`).get()).toEqual({ n: 2 });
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

/* Stand-ins for the two kinds of timestamping service. Nothing in these tests leaves the machine. */
const CALENDAR = 'https://calendar.test', TSA = 'http://tsa.test/tsr';
const sha256 = (b: Buffer) => crypto.createHash('sha256').update(b).digest();
const lenPrefixed = (b: Buffer) => Buffer.concat([Buffer.from([b.length]), b]);
const reply = (status: number, body: Buffer = Buffer.alloc(0)) => ({ ok: status >= 200 && status < 300, status, arrayBuffer: async () => new Uint8Array(body).buffer as ArrayBuffer });

/** An OpenTimestamps calendar, written out byte by byte from the file format so that it does not lean on the code under test. */
function fakeCalendar() {
  const nonce = Buffer.from('00112233445566778899aabbccddeeff', 'hex'), pre = Buffer.from('5e1f', 'hex'), txPrefix = Buffer.from('0100000001abcdef', 'hex');
  const height = 812345;
  const state = { confirmed: false, commitment: Buffer.alloc(0) };
  const commit = (digest: Buffer) => sha256(Buffer.concat([pre, sha256(Buffer.concat([digest, nonce]))]));
  const handle = (url: string, init?: { method?: string; body?: Uint8Array }) => {
    if (url === `${CALENDAR}/digest` && init?.method === 'POST') {
      state.commitment = commit(Buffer.from(init.body!));
      // append(nonce), sha256, prepend(pre), sha256, then "pending at this calendar"
      return reply(200, Buffer.concat([Buffer.from([0xf0]), lenPrefixed(nonce), Buffer.from([0x08, 0xf1]), lenPrefixed(pre), Buffer.from([0x08, 0x00]), Buffer.from('83dfe30d2ef90c8e', 'hex'), lenPrefixed(lenPrefixed(Buffer.from(CALENDAR)))]));
    }
    if (url === `${CALENDAR}/timestamp/${state.commitment.toString('hex')}`) {
      if (!state.confirmed) return reply(404);
      // prepend(txPrefix), sha256, sha256, then "in the Bitcoin block of this height" (the height as a varuint)
      return reply(200, Buffer.concat([Buffer.from([0xf1]), lenPrefixed(txPrefix), Buffer.from([0x08, 0x08, 0x00]), Buffer.from('0588960d73d71901', 'hex'), lenPrefixed(Buffer.from([(height & 0x7f) | 0x80, ((height >> 7) & 0x7f) | 0x80, height >> 14]))]));
    }
    return null;
  };
  const merkleRoot = () => Buffer.from(sha256(sha256(Buffer.concat([txPrefix, state.commitment])))).reverse().toString('hex');
  return { state, handle, height, merkleRoot };
}

/** An RFC 3161 timestamp authority: OpenSSL signs each request with a throwaway certificate. */
function fakeTsa() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-tsa-'));
  const f = (n: string) => path.join(dir, n);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', f('tsa.key'), '-out', f('tsa.crt'), '-days', '2', '-subj', '/CN=Test Timestamp Authority', '-addext', 'extendedKeyUsage=critical,timeStamping', '-addext', 'keyUsage=critical,digitalSignature'], { stdio: 'ignore' });
  fs.writeFileSync(f('serial'), '01\n');
  fs.writeFileSync(f('tsa.cnf'), ['[t]', `dir = ${dir}`, 'serial = $dir/serial', 'crypto_device = builtin', 'signer_cert = $dir/tsa.crt', 'signer_key = $dir/tsa.key', 'signer_digest = sha256', 'default_policy = 1.2.3.4.1', 'digests = sha256', 'accuracy = secs:1', 'ordering = no', 'tsa_name = no', 'ess_cert_id_chain = no', 'ess_cert_id_alg = sha256', ''].join('\n'));
  const sign = (request: Buffer): Buffer => {
    fs.writeFileSync(f('req.tsq'), request);
    execFileSync('openssl', ['ts', '-reply', '-config', f('tsa.cnf'), '-section', 't', '-queryfile', f('req.tsq'), '-out', f('resp.tsr')], { stdio: 'ignore' });
    return fs.readFileSync(f('resp.tsr'));
  };
  const requests: Buffer[] = [];
  const handle = (url: string, init?: { method?: string; body?: Uint8Array }) => {
    if (url !== TSA || init?.method !== 'POST') return null;
    requests.push(Buffer.from(init.body!));
    return reply(200, sign(requests[requests.length - 1]!));
  };
  /** OpenSSL's own verdict on a stored proof, as an independent check of what samplestead kept */
  const opensslVerifies = (digestHex: string, proof: Buffer): boolean => {
    fs.writeFileSync(f('check.tsr'), proof);
    try { return /Verification: OK/.test(execFileSync('openssl', ['ts', '-verify', '-digest', digestHex, '-in', f('check.tsr'), '-CAfile', f('tsa.crt')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })); } catch { return false; }
  };
  return { handle, sign, requests, opensslVerifies, close: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

describe('anchoring the audit trail', () => {
  let al: ReturnType<typeof makeLab>, cal: ReturnType<typeof fakeCalendar>, tsa: ReturnType<typeof fakeTsa>;
  const sent: { url: string; body: Buffer | null }[] = [];
  const net: Fetch = async (url, init) => {
    sent.push({ url, body: init?.body ? Buffer.from(init.body) : null });
    const r = cal.handle(url, init) ?? tsa.handle(url, init);
    if (!r) throw new Error(`unexpected request to ${url}`);
    return r;
  };
  const head = () => rows(al.db, 'SELECT id, hash FROM audit ORDER BY id DESC LIMIT 1')[0]!;
  beforeAll(() => { al = makeLab(); cal = fakeCalendar(); tsa = fakeTsa(); });
  afterAll(async () => { tsa.close(); await al.close(); });

  it('URS-AT-07 sends only the hash of the newest audit entry to the services an admin set up, and keeps the proofs where they cannot be removed', async () => {
    // off until an admin gives an address, and then nothing is sent
    expect(anchorDue(al.db)).toBe(false);
    await expect(anchorNow(al.ctx, { fetch: net })).rejects.toThrow(/switched off/);
    expect(sent).toHaveLength(0);
    expect(() => saveAnchoring(al.ctx, { opentimestamps_url: 'http://plain.test' })).toThrow(/https/);
    saveAnchoring(al.ctx, { opentimestamps_url: CALENDAR, rfc3161_url: TSA });
    expect(anchorDue(al.db)).toBe(true);

    const t = createType(al.ctx, { name: 'Plasmid', prefix: 'PL', schema: [] });
    createSample(al.ctx, { type_id: t.id, name: 'pUC19' });
    const h = head();
    const r = await anchorNow(al.ctx, { fetch: net });
    expect(r.errors).toEqual([]);
    expect(r.made.map((a) => [a.kind, a.audit_id, a.audit_hash, a.status])).toEqual([['opentimestamps', h.id, h.hash, 'pending'], ['rfc3161', h.id, h.hash, 'complete']]);

    // what left the machine: the 32-byte hash to the calendar, and a timestamp request that holds the same hash and no record content
    expect(sent.map((s) => s.url)).toEqual([`${CALENDAR}/digest`, TSA]);
    expect(sent[0]!.body!.toString('hex')).toBe(h.hash);
    expect(sent[1]!.body!.length).toBeLessThan(80);
    expect(sent[1]!.body!.includes(Buffer.from(h.hash, 'hex'))).toBe(true);
    expect(sent.some((s) => s.body?.includes('pUC19'))).toBe(false);

    // each anchor is in the audit trail, on disk as a standard proof file, and write-protected
    expect(rows(al.db, "SELECT action, entity_id, after FROM audit WHERE action = 'anchor' ORDER BY id").map((a) => [a.entity_id, JSON.parse(a.after).kind])).toEqual([[h.id, 'opentimestamps'], [h.id, 'rfc3161']]);
    expect(fs.readdirSync(path.join(al.dataDir, 'anchors')).sort()).toEqual([`audit-${h.id}.ots`, `audit-${h.id}.tsr`]);
    expect(() => al.db.exec('DELETE FROM anchor')).toThrow(/cannot be removed/);
    expect(() => al.db.exec("UPDATE anchor SET audit_hash = 'x'")).toThrow(/cannot be changed/);
    expect(() => al.db.exec("UPDATE anchor SET proof = x'00' WHERE status = 'complete'")).toThrow(/cannot be changed/);

    // a second run with nothing new written anchors nothing, and a day must pass before the daily job asks again
    const again = await anchorNow(al.ctx, { fetch: net });
    expect(again.made).toEqual([]);
    expect(again.skipped).toEqual(['opentimestamps', 'rfc3161']);
    expect(verifyAnchors(al.db)).toMatchObject({ ok: true, count: 2, complete: 1, pending: 1, uncovered: 0, latest: { audit_id: h.id } });
  });

  it('URS-AT-08 follows an OpenTimestamps proof to its Bitcoin block once the calendar has committed it', async () => {
    const a = listAnchors(al.db).find((x) => x.kind === 'opentimestamps')!;
    expect(readOts(anchorProof(al.db, a.id)!.proof)).toEqual({ digest: a.audit_hash, bitcoin: [], pending: [CALENDAR] });
    cal.state.confirmed = true;
    const r = await anchorNow(al.ctx, { fetch: net });
    expect(r.confirmed.map((x) => x.id)).toEqual([a.id]);
    const proof = anchorProof(al.db, a.id)!;
    expect(proof.anchor).toMatchObject({ status: 'complete', detail: { bitcoin: [{ height: cal.height, merkle_root: cal.merkleRoot() }] } });
    // the stored file is the longer proof, and every step from the audit hash to the block's merkle root is recomputed on reading
    expect(readOts(proof.proof)).toEqual({ digest: a.audit_hash, bitcoin: [{ height: cal.height, merkle_root: cal.merkleRoot() }], pending: [CALENDAR] });
    expect(fs.readFileSync(path.join(al.dataDir, 'anchors', `audit-${a.audit_id}.ots`)).equals(proof.proof)).toBe(true);
    expect(rows(al.db, "SELECT after FROM audit WHERE action = 'anchor_confirm'").map((x) => JSON.parse(x.after).bitcoin[0].height)).toEqual([cal.height]);
    // a proof with one byte changed no longer leads from the hash to the same block
    const bent = Buffer.from(proof.proof);
    bent[bent.length - 30] ^= 1;
    let same = true;
    try { same = JSON.stringify(readOts(bent)) === JSON.stringify(readOts(proof.proof)); } catch { same = false; }
    expect(same).toBe(false);
  });

  it('URS-AT-09 accepts an RFC 3161 timestamp only when it is signed and is about the hash that was sent', async () => {
    const a = listAnchors(al.db).find((x) => x.kind === 'rfc3161')!;
    const proof = anchorProof(al.db, a.id)!.proof;
    const t = readTimestamp(proof);
    expect(t).toMatchObject({ digest: a.audit_hash, signature_ok: true, signer: 'CN=Test Timestamp Authority' });
    expect(Math.abs(Date.parse(t.time) - Date.parse(a.created_at))).toBeLessThan(120_000);
    expect(a.attested_at).toBe(t.time);
    // OpenSSL reads the request samplestead built and accepts the proof samplestead stored
    expect(tsa.opensslVerifies(a.audit_hash, proof)).toBe(true);
    expect(tsa.opensslVerifies('00'.repeat(32), proof)).toBe(false);

    // a changed signature is seen on reading
    const forged = Buffer.from(proof);
    forged[forged.length - 1] ^= 1;
    expect(readTimestamp(forged).signature_ok).toBe(false);

    // an authority that answers for another hash, replays an old answer, or sends a broken signature is refused, and nothing is stored
    createSample(al.ctx, { type_id: 1, name: 'pBR322' });
    const before = listAnchors(al.db).length;
    saveAnchoring(al.ctx, { opentimestamps_url: '' });
    const bad = (answer: (req: Buffer) => Buffer): Fetch => async (_url, init) => reply(200, answer(Buffer.from(init!.body!)));
    const otherHash = (req: Buffer) => { const r = Buffer.from(req); r[r.indexOf(Buffer.from(head().hash, 'hex'))] ^= 1; return tsa.sign(r); };
    const brokenSig = (req: Buffer) => { const r = tsa.sign(req); r[r.length - 1] ^= 1; return r; };
    expect((await anchorNow(al.ctx, { fetch: bad(otherHash) })).errors[0]!.message).toMatch(/different hash/);
    expect((await anchorNow(al.ctx, { fetch: bad(() => proof) })).errors[0]!.message).toMatch(/different hash|different request/);
    expect((await anchorNow(al.ctx, { fetch: bad(brokenSig) })).errors[0]!.message).toMatch(/signature on the timestamp is not valid/);
    expect((await anchorNow(al.ctx, { fetch: async () => reply(503) })).errors[0]!.message).toMatch(/status 503/);
    expect(listAnchors(al.db)).toHaveLength(before);
    expect((await anchorNow(al.ctx, { fetch: net })).made.map((x) => x.kind)).toEqual(['rfc3161']);
  });

  it('lets only an admin take an anchor or change the services, and hands out the proof files', async () => {
    const app = createApp({ db: al.db, dataDir: al.dataDir, runner: al.runner, llmOverride: null, anchorFetch: net });
    createUser(al.ctx, { username: 'mel', display_name: 'Mel Member', password: BOB_PW, role: 'member' });
    const session = async (username: string, password: string) => {
      const res = await app.request('http://localhost/api/login', { method: 'POST', headers: { host: 'localhost', 'content-type': 'application/json', 'x-samplestead': '1', origin: 'http://localhost' }, body: JSON.stringify({ username, password }) });
      const cookie = res.headers.get('set-cookie')!.split(';')[0]!;
      return (p: string, method = 'GET', body?: unknown) => app.request(`http://localhost/api${p}`, { method, headers: { host: 'localhost', cookie, 'content-type': 'application/json', 'x-samplestead': '1', origin: 'http://localhost' }, body: body === undefined ? undefined : JSON.stringify(body) });
    };
    const mel = await session('mel', BOB_PW), ada = await session('ada', PW);
    expect((await mel('/audit/anchors', 'POST', {})).status).toBe(403);
    expect((await mel('/settings/anchoring')).status).toBe(403);
    expect((await mel('/settings/anchoring', 'PUT', { rfc3161_url: '' })).status).toBe(403);
    const list = await (await mel('/audit/anchors')).json() as { enabled: boolean; anchors: { id: number; kind: string }[] };
    expect(list.enabled).toBe(true);
    const made = await (await ada('/audit/anchors', 'POST', {})).json() as { made: { kind: string }[]; errors: unknown[] };
    expect(made.errors).toEqual([]);
    expect(made.made.map((m) => m.kind)).toEqual(['rfc3161']);
    const proof = await ada(`/audit/anchors/${list.anchors[0]!.id}/proof`);
    expect(proof.headers.get('content-disposition')).toMatch(/audit-\d+\.(ots|tsr)/);
    expect(Buffer.from(await proof.arrayBuffer()).equals(anchorProof(al.db, list.anchors[0]!.id)!.proof)).toBe(true);
    expect(((await (await ada('/audit/verify')).json()) as { anchors: { ok: boolean } }).anchors.ok).toBe(true);
  });

  it('URS-AT-10 detects an audit trail that was rewritten after it was anchored, from the stored anchors and from a proof file kept elsewhere', async () => {
    const kept = fs.readFileSync(path.join(al.dataDir, 'anchors', `audit-${listAnchors(al.db).at(-1)!.audit_id}.tsr`));
    const keptOts = fs.readFileSync(path.join(al.dataDir, 'anchors', `audit-${listAnchors(al.db).at(-1)!.audit_id}.ots`));
    expect(verifyAnchors(al.db).ok).toBe(true);
    expect(checkProofFile(al.db, kept)).toMatchObject({ kind: 'rfc3161', chain_intact: true, audit: { id: listAnchors(al.db).at(-1)!.audit_id } });
    expect(checkProofFile(al.db, keptOts)).toMatchObject({ kind: 'opentimestamps', audit: { id: listAnchors(al.db).at(-1)!.audit_id } });
    expect(() => checkProofFile(al.db, Buffer.from('not a proof'))).toThrow(/neither/);

    // someone with the database file rewrites history and rebuilds the whole hash chain, so the chain alone looks intact
    al.db.exec('DROP TRIGGER audit_no_update');
    al.db.prepare("UPDATE audit SET actor_name = 'Somebody Else' WHERE id = 2").run();
    // before the chain is rebuilt, the anchored entry still carries its old hash, and the broken chain before it is reported
    expect(checkProofFile(al.db, kept)).toMatchObject({ audit: { id: listAnchors(al.db).at(-1)!.audit_id }, chain_intact: false });
    let prev = rows(al.db, 'SELECT hash FROM audit WHERE id = 1')[0]!.hash as string;
    for (const r of rows(al.db, 'SELECT * FROM audit WHERE id >= 2 ORDER BY id')) {
      const fields: unknown[] = [r.at, r.actor_id, r.actor_name, r.via, r.action, r.entity, r.entity_id, r.before, r.after, prev];
      if (r.reason != null) fields.push(r.reason);
      const hash = crypto.createHash('sha256').update(JSON.stringify(fields)).digest('hex');
      al.db.prepare('UPDATE audit SET prev_hash = ?, hash = ? WHERE id = ?').run(prev, hash, r.id);
      prev = hash;
    }
    expect(verifyAudit(al.db).ok).toBe(true);

    const v = verifyAnchors(al.db);
    expect(v.ok).toBe(false);
    expect(v.mismatched).toEqual(listAnchors(al.db).map((a) => a.id).sort((a, b) => a - b));
    // the proofs kept outside the database say the same, even if the anchor table had been replaced as well
    expect(checkProofFile(al.db, kept).audit).toBeNull();
    expect(checkProofFile(al.db, keptOts).audit).toBeNull();
  });
});

describe('backup and restore', () => {
  let bl: ReturnType<typeof makeLab>, archive: string, lockedId = 0;
  const FILE = Buffer.from('raw instrument output');
  beforeAll(() => {
    bl = makeLab();
    const e = createEntry(bl.ctx, { title: 'Backed up', body_md: 'A signed record' });
    addAttachment(bl.ctx, 'entry', e.id, 'run.csv', 'text/csv', FILE);
    lockEntry(bl.ctx, e.id, { password: PW });
    lockedId = e.id;
    archive = path.join(bl.dataDir, 'out', 'full.tar');
    writeBackupArchive(bl.db, bl.dataDir, archive);
  });
  afterAll(() => bl.close());
  /** the same archive with one thing changed in the database inside it, and a manifest that agrees with the changed file */
  const doctored = (sql: string): string => {
    const dir = fs.mkdtempSync(path.join(bl.dataDir, 'doctored-'));
    readTar(archive, (e, read) => { writeEntry(dir, e, read); });
    const d = openDb(path.join(dir, 'lab.db'));
    d.exec(`${sql}; PRAGMA wal_checkpoint(TRUNCATE)`);
    d.close();
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    const bytes = fs.readFileSync(path.join(dir, 'lab.db'));
    Object.assign(m.files.find((f: { path: string }) => f.path === 'lab.db'), { size: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
    const tar = new TarWriter(`${dir}.tar`);
    for (const f of m.files as { path: string }[]) tar.addFile(f.path, path.join(dir, f.path));
    tar.addFile('manifest.json', path.join(dir, 'manifest.json'));
    tar.close();
    return `${dir}.tar`;
  };

  it('URS-RI-10 checks a full backup file by file and record by record, and restores nothing from one that fails', () => {
    const good = verifyBackupArchive(archive);
    expect(good).toMatchObject({ ok: true, problems: [], checks: { files: { ok: true }, database: { ok: true }, audit: { ok: true, head_matches: true }, signatures: { ok: true, count: 1 }, attachments: { ok: true, count: 1 } } });
    expect(good.manifest!.files.map((f) => f.path)).toEqual(['lab.db', `attachments/${crypto.createHash('sha256').update(FILE).digest('hex')}`]);
    const cases: [string, RegExp][] = [
      [`DROP TRIGGER audit_no_update; UPDATE audit SET actor_name = 'x' WHERE id = 2`, /audit trail in the backup has been altered at entry 2/],
      [`DROP TRIGGER audit_no_delete; DELETE FROM audit WHERE id = (SELECT max(id) FROM audit)`, /does not end where the manifest says/],
      [`DROP TRIGGER entry_locked_no_update; UPDATE entry SET body_md = 'rewritten' WHERE id = ${lockedId}`, /Signed records in the backup have changed/],
    ];
    for (const [sql, problem] of cases) {
      const bad = doctored(sql);
      const r = verifyBackupArchive(bad);
      expect(r.ok, sql).toBe(false);
      expect(r.problems.join(' '), sql).toMatch(problem);
      const target = fs.mkdtempSync(path.join(bl.dataDir, 'target-'));
      expect(() => restoreBackupArchive(bad, target), sql).toThrow(/nothing was restored/);
      expect(fs.readdirSync(target), sql).toEqual([]);
    }
    // a changed file is caught by its fingerprint
    const raw = fs.readFileSync(archive);
    raw[raw.indexOf(FILE) + 1] ^= 1;
    fs.writeFileSync(path.join(bl.dataDir, 'flipped.tar'), raw);
    expect(verifyBackupArchive(path.join(bl.dataDir, 'flipped.tar')).problems.join(' ')).toMatch(/does not match its fingerprint/);
  });

  it('URS-RI-11 restores a lab with its audit trail unchanged, records the restore, and never replaces a lab unasked', () => {
    const target = path.join(bl.dataDir, 'restored');
    const before = rows(bl.db, 'SELECT id, hash FROM audit ORDER BY id');
    const r = restoreBackupArchive(archive, target);
    const db = openDb(path.join(target, 'lab.db'));
    try {
      const n = r.report.manifest!.audit.count;
      expect(verifyAudit(db)).toMatchObject({ ok: true, count: n + 1 });
      expect(rows(db, 'SELECT id, hash FROM audit WHERE id <= ? ORDER BY id', n)).toEqual(before.slice(0, n));
      expect(rows(db, 'SELECT action, via, actor_name, prev_hash FROM audit ORDER BY id DESC LIMIT 1')[0]).toEqual({ action: 'restore', via: 'system', actor_name: 'command line', prev_hash: r.report.manifest!.audit.head_hash });
      expect(verifySignatures(db)).toMatchObject({ ok: true, count: 1 });
      expect(verifyAttachments(db, target)).toMatchObject({ ok: true, count: 1 });
      expect(rows(db, 'SELECT count(*) n FROM auth_session')[0]!.n).toBe(0);
      expect(() => updateEntry({ ...bl.ctx, db, dataDir: target }, lockedId, { title: 'x' })).toThrow(/locked/);
    } finally { db.close(); }
    expect(() => restoreBackupArchive(archive, target)).toThrow(/already holds a lab/);
    const again = restoreBackupArchive(archive, target, { force: true });
    expect(fs.existsSync(path.join(again.setAside!, 'lab.db'))).toBe(true);
  });
});

describe('single sign-on', () => {
  let sl: ReturnType<typeof makeLab>;
  const idp = fakeIdp('lab-client');
  const origin = 'https://lab.example.org';
  const attempt = async (bend: { state?: string; cookie?: string } = {}) => {
    const { url, state } = await beginSignIn(sl.db, origin, idp.fetch);
    const back = authorize(idp, url);
    return finishSignIn(sl.db, sl.dataDir, { code: back.code, state: bend.state ?? back.state, cookieState: bend.cookie ?? state }, idp.fetch);
  };
  beforeAll(() => { sl = makeLab(); resetOidcState(); });
  afterAll(() => sl.close());

  it('URS-AC-10 is off until an admin sets it up, and then gives a session only for an ID token it can verify', async () => {
    expect(loadOidc(sl.db).enabled).toBe(false);
    await expect(beginSignIn(sl.db, origin, idp.fetch)).rejects.toThrow(/not switched on/);
    await expect(finishSignIn(sl.db, sl.dataDir, { code: 'x', state: 'y', cookieState: 'y' }, idp.fetch)).rejects.toThrow(/not switched on/);
    saveOidc(sl.ctx, { enabled: true, issuer: idp.issuer, client_id: 'lab-client', client_secret: 'the-secret' });
    expect(JSON.stringify(rows(sl.db, `SELECT after FROM audit WHERE entity = 'settings'`))).not.toContain('the-secret');
    const sessions = () => rows(sl.db, 'SELECT count(*) n FROM auth_session')[0]!.n as number;
    const n = sessions();
    const refused: [string, () => void][] = [
      ['another key', () => { idp.tamper = { signWith: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey }; }],
      ['no signature', () => { idp.tamper = { header: { alg: 'none' } }; }],
      ['another issuer', () => { idp.tamper = { claims: (c) => ({ ...c, iss: 'https://evil.example' }) }; }],
      ['another application', () => { idp.tamper = { claims: (c) => ({ ...c, aud: 'other' }) }; }],
      ['expired', () => { idp.tamper = { claims: (c) => ({ ...c, exp: 1 }) }; }],
      ['another sign-in', () => { idp.tamper = { claims: (c) => ({ ...c, nonce: 'other' }) }; }],
    ];
    for (const [what, bend] of refused) { bend(); await expect(attempt(), what).rejects.toThrow(/ID token was refused/); }
    idp.tamper = {};
    await expect(attempt({ cookie: 'another-browser' })).rejects.toThrow(/did not start in this browser/);
    await expect(attempt({ state: 'made-up' })).rejects.toThrow(/did not start in this browser/);
    expect(sessions()).toBe(n);
    const ok = await attempt();
    expect(ok.user.username).toBe('ada');
    expect(userFromToken(sl.db, ok.token)?.username).toBe('ada');
  });

  it('URS-AC-11 ties an identity to one account, records sign-ins and refusals, and still asks for a password to sign', async () => {
    saveOidc(sl.ctx, { enabled: true, issuer: idp.issuer, client_id: 'lab-client', auto_create: true });
    idp.tamper = {};
    idp.person = { sub: 'sub-1', preferred_username: 'ada' };
    await attempt();
    expect(rows(sl.db, 'SELECT user_id, subject FROM auth_identity')).toEqual([{ user_id: sl.admin.id, subject: 'sub-1' }]);
    expect(JSON.parse(rows(sl.db, `SELECT after FROM audit WHERE action = 'sign_in' ORDER BY id DESC LIMIT 1`)[0]!.after)).toEqual({ method: 'sso', issuer: idp.issuer });
    // someone else with the same name at the provider does not get Ada's account
    idp.person = { sub: 'sub-2', preferred_username: 'ada', name: 'Another Ada' };
    const other = await attempt();
    expect(other.user).toMatchObject({ username: 'ada-2', role: 'member' });
    expect(rows(sl.db, `SELECT count(*) n FROM audit WHERE action = 'link_identity'`)[0]!.n).toBe(2);
    saveOidc(sl.ctx, { auto_create: false });
    idp.person = { sub: 'sub-3', preferred_username: 'stranger' };
    await expect(attempt()).rejects.toThrow(/No account matches/);
    expect(JSON.parse(rows(sl.db, `SELECT after FROM audit WHERE action = 'sign_in_failed' ORDER BY id DESC LIMIT 1`)[0]!.after)).toMatchObject({ method: 'sso' });
    // an account made by single sign-on has no password, so it cannot sign a record until it has one
    const ctx: Ctx = { db: sl.db, actor: { id: other.user.id, name: other.user.display_name, role: 'member' }, via: 'user', dataDir: sl.dataDir };
    const e = createEntry(ctx, { title: 'By an SSO account', body_md: 'x' });
    expect(() => lockEntry(ctx, e.id, { password: '!' })).toThrow(/no password yet/);
    expect(() => login(sl.db, 'ada-2', '!')).toThrow(/Wrong username or password/);
    updateUser(sl.ctx, other.user.id, { password: 'a signing password' });
    expect(lockEntry(ctx, e.id, { password: 'a signing password' }).status).toBe('locked');
  });
});
