import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/api.js';
import { audit, verifyAudit } from '../src/server/audit.js';
import { login, userFromToken } from '../src/server/auth.js';
import { BackupManifest, describeReport, listBackupArchives, pruneBackupArchives, restoreBackupArchive, verifyBackupArchive, writeBackupArchive } from '../src/server/backup.js';
import { DB, SCHEMA_VERSION, migrate, openDb } from '../src/server/db.js';
import { addAttachment, readAttachment, verifyAttachments } from '../src/server/notebook.js';
import { QueryRunner } from '../src/server/queryrunner.js';
import { DEMO_PASSWORD, DEMO_USER, seedDemo } from '../src/server/seed.js';
import { verifySignatures } from '../src/server/signatures.js';
import { TarWriter, readTar, writeEntry } from '../src/server/tar.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

let lab: { db: DB; dataDir: string; runner: QueryRunner };
let work: string, good: string, manifest: BackupManifest, token: string;
const BIG = crypto.randomBytes(3 * 1024 * 1024 + 123); // spans several read chunks and does not end on a block
const sha = (b: Uint8Array) => crypto.createHash('sha256').update(b).digest('hex');
const fresh = (name: string) => path.join(work, `${name}-${crypto.randomBytes(4).toString('hex')}`);

/** Unpack an archive, let the test change the files, and pack it again. `fixManifest` makes the manifest agree with the changed files. */
function repack(src: string, change: (dir: string, m: BackupManifest) => void, opts: { fixManifest?: boolean } = {}): string {
  const dir = fresh('unpacked');
  readTar(src, (e, read) => { writeEntry(dir, e, read); });
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BackupManifest;
  change(dir, m);
  if (opts.fixManifest) for (const f of m.files) { const b = fs.readFileSync(path.join(dir, f.path)); f.size = b.length; f.sha256 = sha(b); }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
  const out = `${dir}.tar`;
  const tar = new TarWriter(out);
  const walk = (rel: string) => { for (const f of fs.readdirSync(path.join(dir, rel))) { const r = rel ? `${rel}/${f}` : f; if (fs.statSync(path.join(dir, r)).isDirectory()) walk(r); else tar.addFile(r, path.join(dir, r)); } };
  walk('');
  tar.close();
  return out;
}

beforeAll(() => {
  // a lab with signed entries, approved protocols and results, plus files of awkward sizes
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-backup-'));
  const dataDir = path.join(work, 'lab');
  const file = path.join(dataDir, 'lab.db');
  const db = openDb(file);
  const demo = seedDemo(db, dataDir);
  lab = { db, dataDir, runner: new QueryRunner(file) };
  const ctx = { db, actor: { id: 1, name: 'Demo', role: 'admin' as const }, via: 'user' as const, dataDir };
  const e = db.prepare(`SELECT id FROM entry WHERE status = 'draft' LIMIT 1`).get() as { id: number };
  addAttachment(ctx, 'entry', e.id, 'gel photo.png', 'image/png', BIG);
  addAttachment(ctx, 'entry', e.id, 'empty.txt', 'text/plain', Buffer.alloc(0));
  addAttachment(ctx, 'entry', e.id, 'notes.txt', 'text/plain', Buffer.from('ladder in lane 1'));
  fs.mkdirSync(path.join(dataDir, 'anchors'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'anchors', 'audit-3.ots'), Buffer.from('a proof kept as a file'));
  token = login(db, demo.username, demo.password).token;
  good = path.join(work, 'good.tar');
  manifest = writeBackupArchive(db, dataDir, good);
});
afterAll(async () => { await lab.runner.close(); lab.db.close(); fs.rmSync(work, { recursive: true, force: true }); });

describe('a full backup', () => {
  it('holds the database, every attached file, the anchor proofs and a manifest with their fingerprints', () => {
    const names = readTar(good, () => {}).map((e) => e.name);
    expect(names[0]).toBe('lab.db');
    expect(names.at(-1)).toBe('manifest.json');
    expect(names).toContain(`attachments/${sha(BIG)}`);
    expect(names).toContain('anchors/audit-3.ots');
    expect(manifest).toMatchObject({ format: 'samplestead-backup', format_version: 1, schema_version: SCHEMA_VERSION, missing_attachments: [] });
    expect(manifest.audit.count).toBe(verifyAudit(lab.db).count);
    expect(manifest.audit.head_hash).toBe((lab.db.prepare('SELECT hash FROM audit ORDER BY id DESC LIMIT 1').get() as { hash: string }).hash);
    expect(manifest.counts.attachments).toBe(3);
    expect(manifest.files.find((f) => f.path === `attachments/${sha(BIG)}`)).toMatchObject({ size: BIG.length, sha256: sha(BIG) });
    expect(manifest.files.map((f) => f.path).sort()).toEqual(names.filter((n) => n !== 'manifest.json').sort());
    expect(fs.readdirSync(work).filter((f) => f.includes('.tmp'))).toEqual([]);
  });

  it('is a plain tar archive that the tar command reads', () => {
    let listed: string;
    try { listed = execFileSync('tar', ['-tf', good], { encoding: 'utf8' }); } catch { return; /* no tar on this machine */ }
    expect(listed.trim().split('\n').sort()).toEqual(readTar(good, () => {}).map((e) => e.name).sort());
    const out = fresh('system-tar');
    fs.mkdirSync(out);
    execFileSync('tar', ['-xf', good, '-C', out]);
    expect(sha(fs.readFileSync(path.join(out, 'attachments', sha(BIG))))).toBe(sha(BIG));
  });

  it('passes every check, and the check leaves nothing behind', () => {
    const r = verifyBackupArchive(good);
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.checks).toMatchObject({ files: { ok: true, count: manifest.files.length }, database: { ok: true }, audit: { ok: true, head_matches: true, count: manifest.audit.count }, signatures: { ok: true }, attachments: { ok: true, count: 3 }, anchors: { ok: true } });
    expect(r.checks!.signatures.count).toBeGreaterThan(5);
    expect(describeReport(r).at(-1)).toBe('The backup is good.');
    expect(fs.readdirSync(work).filter((f) => f.startsWith('.samplestead-verify'))).toEqual([]);
  });

  it('can be taken while the lab is being written to, and stays consistent', () => {
    const ctx = { db: lab.db, actor: { id: 1, name: 'Demo', role: 'admin' as const }, via: 'user' as const, dataDir: lab.dataDir };
    const e = lab.db.prepare(`SELECT id FROM entry WHERE status = 'draft' LIMIT 1`).get() as { id: number };
    const out = path.join(work, 'later.tar');
    const m = writeBackupArchive(lab.db, lab.dataDir, out);
    // a file that arrives after the copy was taken is not named by that copy
    addAttachment(ctx, 'entry', e.id, 'late.txt', 'text/plain', Buffer.from('written after the backup'));
    expect(m.counts.attachments).toBe(3);
    expect(verifyBackupArchive(out).ok).toBe(true);
  });
});

describe('a backup that is not what it says', () => {
  const problemsOf = (file: string) => { const r = verifyBackupArchive(file); expect(r.ok).toBe(false); expect(describeReport(r).at(-1)).toMatch(/NOT good/); return r.problems.join('\n'); };

  it('is caught when a file was changed', () => {
    const bad = repack(good, (dir) => { const f = path.join(dir, 'attachments', sha(BIG)); const b = fs.readFileSync(f); b[1000] ^= 1; fs.writeFileSync(f, b); });
    expect(problemsOf(bad)).toMatch(new RegExp(`attachments/${sha(BIG)} does not match its fingerprint`));
  });

  it('is caught when a file was removed or added', () => {
    expect(problemsOf(repack(good, (dir) => fs.rmSync(path.join(dir, 'anchors', 'audit-3.ots'))))).toMatch(/anchors\/audit-3\.ots is named in the manifest and missing/);
    expect(problemsOf(repack(good, (dir) => fs.writeFileSync(path.join(dir, 'attachments', 'f'.repeat(64)), 'slipped in')))).toMatch(/is in the archive and not in the manifest/);
    expect(problemsOf(repack(good, (dir) => fs.writeFileSync(path.join(dir, 'run-me.sh'), 'echo')))).toMatch(/a file a backup never contains: run-me\.sh/);
  });

  it('is caught when the audit trail inside was altered, also when the manifest was made to agree with the files', () => {
    const alter = (sql: string) => repack(good, (dir) => { const db = openDb(path.join(dir, 'lab.db')); db.exec(sql); db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); db.close(); for (const x of ['-wal', '-shm']) fs.rmSync(path.join(dir, `lab.db${x}`), { force: true }); }, { fixManifest: true });
    expect(problemsOf(alter(`DROP TRIGGER audit_no_update; UPDATE audit SET actor_name = 'nobody' WHERE id = 5`))).toMatch(/audit trail in the backup has been altered at entry 5/);
    // the newest entries cut off: the chain that is left is whole, and it no longer ends where the manifest says
    expect(problemsOf(alter(`DROP TRIGGER audit_no_delete; DELETE FROM audit WHERE id > (SELECT max(id) - 3 FROM audit)`))).toMatch(/does not end where the manifest says/);
    expect(problemsOf(alter(`DROP TRIGGER entry_locked_no_update; UPDATE entry SET body_md = 'rewritten' WHERE status = 'locked'`))).toMatch(/Signed records in the backup have changed/);
  });

  it('is caught when it is cut short, is not an archive, or lacks its manifest', () => {
    const cut = fresh('cut') + '.tar';
    fs.writeFileSync(cut, fs.readFileSync(good).subarray(0, 700_000));
    expect(problemsOf(cut)).toMatch(/cut short/);
    const junk = fresh('junk') + '.tar';
    fs.writeFileSync(junk, crypto.randomBytes(4096));
    expect(problemsOf(junk)).toMatch(/damaged|cut short/);
    const bare = fresh('bare') + '.tar';
    const t = new TarWriter(bare); t.addBytes('lab.db', Buffer.from('x')); t.close();
    expect(problemsOf(bare)).toMatch(/no manifest\.json/);
  });

  it('is refused when it tries to write outside the folder it is unpacked into', () => {
    for (const name of ['../escape.txt', 'attachments/../../escape.txt', '/etc/escape.txt']) {
      const evil = fresh('evil') + '.tar';
      const t = new TarWriter(evil); t.addBytes(name, Buffer.from('x')); t.close();
      expect(problemsOf(evil), name).toMatch(/file name that is not allowed/);
    }
    expect(fs.existsSync(path.join(work, 'escape.txt'))).toBe(false);
    const linked = fresh('link') + '.tar';
    const t = new TarWriter(linked); t.addBytes('lab.db', Buffer.from('x')); t.close();
    const raw = fs.readFileSync(linked);
    raw[156] = '2'.charCodeAt(0); // mark the entry as a symbolic link
    let sum = 0; for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : raw[i]!;
    raw.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'latin1');
    fs.writeFileSync(linked, raw);
    expect(problemsOf(linked)).toMatch(/something other than a plain file/);
  });

  it('is refused when a newer samplestead made it', () => {
    const newer = repack(good, (_dir, m) => { m.schema_version = SCHEMA_VERSION + 1; m.app_version = '99.0.0'; });
    expect(problemsOf(newer)).toMatch(/made by a newer samplestead \(99\.0\.0/);
  });

  it('says so when the lab had already lost an attached file', () => {
    const dir = fresh('lossy');
    fs.cpSync(lab.dataDir, dir, { recursive: true });
    const db = openDb(path.join(dir, 'lab.db'));
    fs.rmSync(path.join(dir, 'attachments', sha(Buffer.from('ladder in lane 1'))));
    const out = `${dir}.tar`;
    const m = writeBackupArchive(db, dir, out);
    db.close();
    expect(m.missing_attachments).toEqual([sha(Buffer.from('ladder in lane 1'))]);
    const r = verifyBackupArchive(out);
    expect(r.ok).toBe(true);
    expect(r.notes.join(' ')).toMatch(/1 attached file\(s\) were already missing/);
  });
});

describe('a restore', () => {
  it('brings the lab back whole, with its audit trail unchanged and one new entry for the restore', () => {
    const target = fresh('restored');
    const r = restoreBackupArchive(good, target);
    expect(r.setAside).toBeNull();
    expect(r.audit.count).toBe(manifest.audit.count + 1);
    expect(fs.readdirSync(target).filter((f) => f.startsWith('.restore'))).toEqual([]);
    const db = openDb(path.join(target, 'lab.db'));
    try {
      expect(verifyAudit(db)).toMatchObject({ ok: true, count: manifest.audit.count + 1 });
      // every entry that was in the backup is there, byte for byte
      const was = lab.db.prepare('SELECT id, hash, prev_hash FROM audit WHERE id <= ? ORDER BY id').all(manifest.audit.head_id);
      expect(db.prepare('SELECT id, hash, prev_hash FROM audit WHERE id <= ? ORDER BY id').all(manifest.audit.head_id)).toEqual(was);
      const last = db.prepare('SELECT * FROM audit ORDER BY id DESC LIMIT 1').get() as Record<string, any>;
      expect(last).toMatchObject({ action: 'restore', via: 'system', actor_name: 'command line', prev_hash: manifest.audit.head_hash });
      expect(JSON.parse(last.after)).toMatchObject({ backup: 'good.tar', backup_created_at: manifest.created_at, audit_entries: manifest.audit.count, audit_head_hash: manifest.audit.head_hash });
      expect(verifySignatures(db).ok).toBe(true);
      expect(verifyAttachments(db, target)).toMatchObject({ ok: true, count: 3 });
      const big = db.prepare(`SELECT id FROM attachment WHERE filename = 'gel photo.png'`).get() as { id: number };
      expect(Buffer.compare(readAttachment(db, target, big.id).data, BIG)).toBe(0);
      expect(fs.readFileSync(path.join(target, 'anchors', 'audit-3.ots'), 'utf8')).toBe('a proof kept as a file');
      expect(db.prepare('SELECT count(*) n FROM sample').get()).toEqual(lab.db.prepare('SELECT count(*) n FROM sample').get());
      // a session that was open when the backup was taken does not work on the restored lab, and the password does
      expect(userFromToken(lab.db, token)).not.toBeNull();
      expect(userFromToken(db, token)).toBeNull();
      expect(login(db, DEMO_USER, DEMO_PASSWORD).user.username).toBe(DEMO_USER);
    } finally { db.close(); }
  });

  it('never replaces a lab unless told to, and then moves it aside', () => {
    const target = fresh('occupied');
    restoreBackupArchive(good, target);
    const before = sha(fs.readFileSync(path.join(target, 'lab.db')));
    expect(() => restoreBackupArchive(good, target)).toThrow(/already holds a lab/);
    expect(sha(fs.readFileSync(path.join(target, 'lab.db')))).toBe(before);
    const r = restoreBackupArchive(good, target, { force: true });
    expect(r.setAside).toMatch(/before-restore-\d{4}-\d{2}-\d{2}-\d{6}$/);
    expect(fs.readdirSync(r.setAside!).sort()).toEqual(expect.arrayContaining(['anchors', 'attachments', 'lab.db']));
    const db = openDb(path.join(target, 'lab.db'));
    expect(verifyAudit(db).ok).toBe(true);
    db.close();
  });

  it('restores nothing from a backup that fails its checks', () => {
    const bad = repack(good, (dir) => { const db = openDb(path.join(dir, 'lab.db')); db.exec(`DROP TRIGGER audit_no_update; UPDATE audit SET actor_name = 'x' WHERE id = 2; PRAGMA wal_checkpoint(TRUNCATE)`); db.close(); for (const x of ['-wal', '-shm']) fs.rmSync(path.join(dir, `lab.db${x}`), { force: true }); }, { fixManifest: true });
    const empty = fresh('empty');
    expect(() => restoreBackupArchive(bad, empty)).toThrow(/did not pass its checks, so nothing was restored[\s\S]*altered at entry 2/);
    expect(fs.readdirSync(empty)).toEqual([]);
    // and an existing lab is left exactly as it was, even with --force
    const target = fresh('kept');
    restoreBackupArchive(good, target);
    const before = sha(fs.readFileSync(path.join(target, 'lab.db')));
    expect(() => restoreBackupArchive(bad, target, { force: true })).toThrow(/nothing was restored/);
    expect(sha(fs.readFileSync(path.join(target, 'lab.db')))).toBe(before);
    expect(fs.readdirSync(target).filter((f) => f.startsWith('before-restore') || f.startsWith('.restore'))).toEqual([]);
    expect(() => restoreBackupArchive(path.join(work, 'nope.tar'), empty)).toThrow(/no file/);
  });

  it('brings a backup of an earlier release up to this one', () => {
    // a lab as release 0.5.0 left it: schema 5, before single sign-on and the lab workflow records
    const dir = fresh('earlier');
    fs.mkdirSync(dir, { recursive: true });
    const before = new DatabaseSync(path.join(dir, 'lab.db'));
    migrate(before, 5);
    before.exec(`INSERT INTO auth_user (username, display_name, role, pw_hash, created_at) VALUES ('old', 'Old Hand', 'admin', 'x', 'x');
      INSERT INTO entry (title, entry_date, body_md, created_at, updated_at) VALUES ('Written in 0.5.0', '2026-11-30', 'text', 'x', 'x')`);
    audit({ db: before, actor: { id: 1, name: 'Old Hand' }, via: 'user', dataDir: dir }, 'create', 'entry', 1, null, { title: 'Written in 0.5.0' });
    const old = path.join(work, 'earlier.tar');
    expect(writeBackupArchive(before, dir, old).schema_version).toBe(5);
    before.close();
    expect(verifyBackupArchive(old).problems).toEqual([]);
    const target = fresh('upgraded');
    restoreBackupArchive(old, target);
    const db = openDb(path.join(target, 'lab.db'));
    expect((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(SCHEMA_VERSION);
    expect(db.prepare('SELECT count(*) n FROM auth_identity').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) n FROM equipment').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT title FROM entry').all()).toEqual([{ title: 'Written in 0.5.0' }]);
    expect(verifyAudit(db).ok).toBe(true);
    db.close();
  });
});

describe('keeping and fetching backups', () => {
  it('keeps the newest full backups of a folder and touches nothing else', () => {
    const dir = fresh('many');
    fs.mkdirSync(dir);
    for (const d of ['2026-01-01-010101', '2026-01-02-010101', '2026-01-03-010101']) fs.writeFileSync(path.join(dir, `samplestead-backup-${d}.tar`), 'x');
    fs.writeFileSync(path.join(dir, 'my-own-notes.tar'), 'x');
    fs.writeFileSync(path.join(dir, 'lab-2026-01-01.db'), 'x');
    expect(listBackupArchives(dir).map((b) => b.file)).toEqual(['samplestead-backup-2026-01-03-010101.tar', 'samplestead-backup-2026-01-02-010101.tar', 'samplestead-backup-2026-01-01-010101.tar']);
    expect(pruneBackupArchives(dir, 2)).toEqual(['samplestead-backup-2026-01-01-010101.tar']);
    expect(pruneBackupArchives(dir, 0)).toEqual(['samplestead-backup-2026-01-02-010101.tar']); // the newest is never removed
    expect(fs.readdirSync(dir).sort()).toEqual(['lab-2026-01-01.db', 'my-own-notes.tar', 'samplestead-backup-2026-01-03-010101.tar']);
  });

  it('hands an admin a full backup over the web API, and records that', async () => {
    const app = createApp({ db: lab.db, dataDir: lab.dataDir, runner: lab.runner, llmOverride: null });
    const headers = { host: 'localhost', cookie: `samplestead_session=${token}` };
    expect((await app.request('http://localhost/api/export/backup.tar')).status).toBe(401);
    const res = await app.request('http://localhost/api/export/backup.tar', { headers });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toMatch(/samplestead-backup-\d{4}-\d{2}-\d{2}-\d{6}\.tar/);
    const file = fresh('download') + '.tar';
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    expect(String(fs.statSync(file).size)).toBe(res.headers.get('content-length'));
    const r = verifyBackupArchive(file);
    expect(r.problems).toEqual([]);
    const last = lab.db.prepare(`SELECT action, after FROM audit WHERE action = 'backup' ORDER BY id DESC LIMIT 1`).get() as Record<string, any>;
    expect(JSON.parse(last.after)).toEqual({ kind: 'full', to: 'download' });
    // the note about the backup is inside the backup
    expect(r.manifest!.audit.count).toBe(verifyAudit(lab.db).count);
  });
});

describe('the tar reader and writer', () => {
  it('keeps long names, empty files and sizes off the block boundary', () => {
    const file = fresh('names') + '.tar';
    const long = `${'d'.repeat(90)}/${'e'.repeat(60)}/${'f'.repeat(95)}.bin`;
    const t = new TarWriter(file);
    t.addBytes('empty', Buffer.alloc(0));
    t.addBytes(long, Buffer.from('long'));
    t.addBytes('exact', Buffer.alloc(1024, 7));
    expect(() => t.addBytes('exact', Buffer.alloc(1))).toThrow(/already holds/);
    expect(() => t.addBytes('x'.repeat(300), Buffer.alloc(1))).toThrow(/too long/);
    t.close();
    const got: Record<string, Buffer> = {};
    readTar(file, (e, read) => { const parts: Buffer[] = []; read((c) => parts.push(Buffer.from(c))); got[e.name] = Buffer.concat(parts); });
    expect(Object.keys(got)).toEqual(['empty', long, 'exact']);
    expect(got.empty!.length).toBe(0);
    expect(got[long]!.toString()).toBe('long');
    expect(got.exact!.equals(Buffer.alloc(1024, 7))).toBe(true);
  });
});
