import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verifyAnchors } from './anchor.js';
import { audit, verifyAudit } from './audit.js';
import { DB, SCHEMA_VERSION, get, openDb, openReadOnly, run, tx } from './db.js';
import { verifyAttachments } from './notebook.js';
import { verifySignatures } from './signatures.js';
import { TarWriter, readTar, writeEntry } from './tar.js';
import { VERSION } from './version.js';

/**
 * Full backups: one plain tar archive holding a consistent copy of the database, every attached file,
 * every anchor proof, and a manifest with the SHA-256 of each file and the newest hash of the audit trail.
 *
 * The audit trail is a hash chain, so its newest hash stands for the whole history. An archive is only
 * called good when the chain inside it recomputes from the first entry and ends in the hash the manifest
 * names. A restore runs the same check before it touches the data folder and once more on the restored lab.
 */
export const BACKUP_FORMAT = 'samplestead-backup';
export const BACKUP_FORMAT_VERSION = 1;

export interface BackupFile { path: string; size: number; sha256: string }
export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  format_version: number;
  app_version: string;
  schema_version: number;
  created_at: string;
  /** the audit trail as it was when the copy was taken */
  audit: { count: number; head_id: number | null; head_hash: string | null };
  counts: { samples: number; entries: number; attachments: number; signatures: number; anchors: number };
  /** attachments the database names whose file was already missing when the backup was taken */
  missing_attachments: string[];
  files: BackupFile[];
}

const SHA = /^[0-9a-f]{64}$/;
const stampOf = (d: Date) => `${d.toISOString().slice(0, 10)}-${d.toISOString().slice(11, 19).replace(/:/g, '')}`;
export const backupArchiveName = (d = new Date()) => `samplestead-backup-${stampOf(d)}.tar`;
const ARCHIVE_NAME = /^samplestead-backup-\d{4}-\d{2}-\d{2}-\d{6}\.tar$/;

function hashFile(file: string): string {
  const h = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(1 << 20);
    for (let n = fs.readSync(fd, buf, 0, buf.length, null); n > 0; n = fs.readSync(fd, buf, 0, buf.length, null)) h.update(buf.subarray(0, n));
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

const plainFiles = (dir: string): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => fs.statSync(path.join(dir, f)).isFile()).sort() : []);

function auditHead(db: DB): BackupManifest['audit'] {
  const head = get<{ id: number; hash: string }>(db, 'SELECT id, hash FROM audit ORDER BY id DESC LIMIT 1');
  return { count: get<{ n: number }>(db, 'SELECT count(*) n FROM audit')!.n, head_id: head?.id ?? null, head_hash: head?.hash ?? null };
}
const count = (db: DB, table: string): number => get<{ n: number }>(db, `SELECT count(*) n FROM ${table}`)!.n;

/** Write a full backup of the lab to `out`. The file appears under its final name only when it is complete. */
export function writeBackupArchive(db: DB, dataDir: string, out: string): BackupManifest {
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmpDb = `${out}.db.tmp`, tmpTar = `${out}.tmp`;
  fs.rmSync(tmpDb, { force: true });
  fs.rmSync(tmpTar, { force: true });
  try {
    // SQLite writes the copy itself, so it is consistent while the server keeps running
    db.prepare('VACUUM INTO ?').run(tmpDb);
    const snap = openReadOnly(tmpDb);
    let manifest: BackupManifest;
    let wanted: string[];
    try {
      manifest = {
        format: BACKUP_FORMAT, format_version: BACKUP_FORMAT_VERSION, app_version: VERSION,
        schema_version: (snap.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
        created_at: new Date().toISOString(), audit: auditHead(snap),
        counts: { samples: count(snap, 'sample'), entries: count(snap, 'entry'), attachments: count(snap, 'attachment'), signatures: count(snap, 'signature'), anchors: count(snap, 'anchor') },
        missing_attachments: [], files: [],
      };
      wanted = (snap.prepare('SELECT DISTINCT sha256 FROM attachment ORDER BY sha256').all() as { sha256: string }[]).map((r) => r.sha256);
    } finally { snap.close(); }

    const tar = new TarWriter(tmpTar);
    try {
      const add = (name: string, source: string) => {
        tar.addFile(name, source);
        manifest.files.push({ path: name, size: fs.statSync(source).size, sha256: hashFile(source) });
      };
      add('lab.db', tmpDb);
      // attachments are stored under their own SHA-256 and never change, so files written since the copy was taken do no harm
      const attachDir = path.join(dataDir, 'attachments');
      const present = new Set(plainFiles(attachDir).filter((f) => SHA.test(f)));
      for (const sha of wanted) if (!present.has(sha)) manifest.missing_attachments.push(sha);
      for (const f of present) add(`attachments/${f}`, path.join(attachDir, f));
      for (const f of plainFiles(path.join(dataDir, 'anchors'))) add(`anchors/${f}`, path.join(dataDir, 'anchors', f));
      tar.addBytes('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2)));
    } finally { tar.close(); }
    fs.renameSync(tmpTar, out);
    return manifest;
  } finally {
    fs.rmSync(tmpDb, { force: true });
    fs.rmSync(tmpTar, { force: true });
  }
}

/** A scratch folder next to the archive, where there is room for it, or in the system's temporary folder when that place cannot be written. */
function workFolder(preferred: string): string {
  try { return fs.mkdtempSync(path.join(preferred, '.samplestead-verify-')); } catch { return fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-verify-')); }
}

export interface BackupReport {
  ok: boolean;
  file: string;
  manifest: BackupManifest | null;
  /** what is wrong, in plain sentences. Empty when the archive is good */
  problems: string[];
  /** things worth knowing that do not make the archive unusable */
  notes: string[];
  checks: {
    files: { count: number; bytes: number; ok: boolean };
    database: { ok: boolean };
    audit: { ok: boolean; count: number; brokenAt: number | null; head_matches: boolean };
    signatures: { ok: boolean; count: number };
    attachments: { ok: boolean; count: number };
    anchors: { ok: boolean; count: number };
  } | null;
}

/**
 * Check a backup archive without touching any lab: every file against the manifest, then the database inside it
 * (SQLite's own integrity check, the audit chain from its first entry, the signatures, the attached files, the anchors).
 * With `keepIn`, the unpacked files stay in that folder for a restore to use.
 */
export function verifyBackupArchive(file: string, opts: { workDir?: string; keepIn?: string } = {}): BackupReport {
  const report: BackupReport = { ok: false, file, manifest: null, problems: [], notes: [], checks: null };
  const dir = opts.keepIn ?? workFolder(opts.workDir ?? path.dirname(path.resolve(file)));
  fs.mkdirSync(dir, { recursive: true });
  try {
    const seen = new Map<string, { size: number; sha256: string }>();
    try {
      readTar(file, (entry, read) => {
        if (seen.has(entry.name)) throw new Error(`The archive holds ${entry.name} twice`);
        if (!(entry.name === 'manifest.json' || entry.name === 'lab.db' || /^(attachments|anchors)\/[^/]+$/.test(entry.name))) throw new Error(`The archive holds a file a backup never contains: ${entry.name}`);
        const h = crypto.createHash('sha256');
        writeEntry(dir, entry, (sink) => read((chunk) => { h.update(chunk); sink(chunk); }));
        seen.set(entry.name, { size: entry.size, sha256: h.digest('hex') });
      });
    } catch (e) {
      report.problems.push(e instanceof Error ? e.message : String(e));
      return report;
    }
    if (!seen.has('manifest.json')) { report.problems.push('The archive has no manifest.json, so it is not a complete samplestead backup'); return report; }
    let manifest: BackupManifest;
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as BackupManifest;
      if (manifest.format !== BACKUP_FORMAT || !Array.isArray(manifest.files) || !manifest.audit) throw new Error('not a backup manifest');
    } catch { report.problems.push('manifest.json cannot be read as a samplestead backup manifest'); return report; }
    report.manifest = manifest;
    if (manifest.format_version > BACKUP_FORMAT_VERSION) report.problems.push(`The backup uses archive format ${manifest.format_version}, which this version of samplestead (${VERSION}) does not know. Use a newer samplestead`);
    if (manifest.schema_version > SCHEMA_VERSION) report.problems.push(`The backup was made by a newer samplestead (${manifest.app_version}, schema ${manifest.schema_version}). This one is ${VERSION} with schema ${SCHEMA_VERSION}. Use that version or a newer one`);

    // every file the manifest names is there with the same bytes, and nothing else is
    const listed = new Set<string>();
    let bytes = 0, filesOk = true;
    for (const f of manifest.files) {
      listed.add(f.path);
      const got = seen.get(f.path);
      bytes += f.size;
      if (!got) { report.problems.push(`${f.path} is named in the manifest and missing from the archive`); filesOk = false; }
      else if (got.size !== f.size || got.sha256 !== f.sha256) { report.problems.push(`${f.path} does not match its fingerprint in the manifest`); filesOk = false; }
    }
    for (const name of seen.keys()) if (name !== 'manifest.json' && !listed.has(name)) { report.problems.push(`${name} is in the archive and not in the manifest`); filesOk = false; }
    if (!listed.has('lab.db')) { report.problems.push('The backup holds no database'); return report; }
    if (report.problems.length) { report.checks = null; return report; }

    // the checks run on a copy, so the database that a restore puts in place is byte for byte the archived one
    const probe = path.join(dir, 'lab.verify.db');
    fs.copyFileSync(path.join(dir, 'lab.db'), probe);
    let db: DB | null = null;
    try {
      db = openDb(probe);
      const integrity = (db.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[]).map((r) => r.integrity_check);
      const dbOk = integrity.length === 1 && integrity[0] === 'ok';
      if (!dbOk) report.problems.push(`SQLite reports damage in the database: ${integrity.slice(0, 3).join('; ')}`);
      const chain = verifyAudit(db);
      const head = auditHead(db);
      const headMatches = head.count === manifest.audit.count && head.head_id === manifest.audit.head_id && head.head_hash === manifest.audit.head_hash;
      if (!chain.ok) report.problems.push(`The audit trail in the backup has been altered at entry ${chain.brokenAt}`);
      if (!headMatches) report.problems.push('The audit trail in the backup does not end where the manifest says it ended when the backup was taken');
      const sig = verifySignatures(db);
      if (!sig.ok) report.problems.push(`Signed records in the backup have changed since they were signed. Signatures: ${sig.mismatched.join(', ')}`);
      const att = verifyAttachments(db, dir);
      const known = new Set(manifest.missing_attachments ?? []);
      const lost = att.missing.length ? (db.prepare(`SELECT id, sha256 FROM attachment WHERE id IN (${att.missing.join(',')})`).all() as { id: number; sha256: string }[]) : [];
      const newlyLost = lost.filter((a) => !known.has(a.sha256)).map((a) => a.id);
      if (newlyLost.length) report.problems.push(`Attached files are missing from the backup. Attachments: ${newlyLost.join(', ')}`);
      if (att.altered.length) report.problems.push(`Attached files in the backup do not match their fingerprints. Attachments: ${att.altered.join(', ')}`);
      if (known.size) report.notes.push(`${known.size} attached file(s) were already missing from the lab when the backup was taken, so the backup does not hold them`);
      const anchors = verifyAnchors(db);
      if (!anchors.ok) report.problems.push(`The audit trail in the backup no longer matches what was anchored. Anchors: ${anchors.mismatched.join(', ')}`);
      report.checks = {
        files: { count: manifest.files.length, bytes, ok: filesOk },
        database: { ok: dbOk },
        audit: { ok: chain.ok, count: chain.count, brokenAt: chain.brokenAt, head_matches: headMatches },
        signatures: { ok: sig.ok, count: sig.count },
        attachments: { ok: !newlyLost.length && !att.altered.length, count: att.count },
        anchors: { ok: anchors.ok, count: anchors.count },
      };
    } catch (e) {
      report.problems.push(`The database in the backup cannot be opened: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      db?.close();
      for (const ext of ['', '-wal', '-shm']) fs.rmSync(probe + ext, { force: true });
    }
    report.ok = report.problems.length === 0;
    return report;
  } finally {
    if (!opts.keepIn) fs.rmSync(dir, { recursive: true, force: true });
  }
}

export interface RestoreResult { report: BackupReport; dataDir: string; setAside: string | null; audit: { count: number; head_hash: string | null } }

export class RestoreError extends Error {
  constructor(message: string, public report?: BackupReport) { super(message); }
}

/**
 * Put a backup in place as the lab in `dataDir`. The archive is unpacked next to the target and checked first;
 * a backup that fails any check is not restored. An existing lab is only replaced with `force`, and then it is
 * moved into a `before-restore-…` folder, not deleted. The server must not be running on this data folder.
 */
export function restoreBackupArchive(file: string, dataDir: string, opts: { force?: boolean } = {}): RestoreResult {
  if (!fs.existsSync(file)) throw new RestoreError(`There is no file at ${file}`);
  fs.mkdirSync(dataDir, { recursive: true });
  const target = path.join(dataDir, 'lab.db');
  const exists = fs.existsSync(target);
  if (exists && !opts.force) throw new RestoreError(`${dataDir} already holds a lab. Restore into an empty folder, or add --force to move the existing lab aside and replace it`);
  const stage = path.join(dataDir, `.restore-${crypto.randomBytes(6).toString('hex')}`);
  try {
    const report = verifyBackupArchive(file, { keepIn: stage });
    if (!report.ok || !report.manifest) throw new RestoreError(`The backup did not pass its checks, so nothing was restored:\n${report.problems.map((p) => `  - ${p}`).join('\n')}`, report);

    let setAside: string | null = null;
    if (exists) {
      setAside = path.join(dataDir, `before-restore-${stampOf(new Date())}`);
      fs.mkdirSync(setAside);
      for (const name of ['lab.db', 'lab.db-wal', 'lab.db-shm', 'attachments', 'anchors']) {
        if (fs.existsSync(path.join(dataDir, name))) fs.renameSync(path.join(dataDir, name), path.join(setAside, name));
      }
    }
    for (const folder of ['attachments', 'anchors']) {
      const from = path.join(stage, folder);
      if (!fs.existsSync(from)) continue;
      fs.mkdirSync(path.join(dataDir, folder), { recursive: true });
      for (const f of fs.readdirSync(from)) fs.renameSync(path.join(from, f), path.join(dataDir, folder, f));
    }
    fs.renameSync(path.join(stage, 'lab.db'), target);

    // the restored lab: brought to this version's schema, checked again, and the restore itself goes into its history
    const db = openDb(target);
    try {
      const before = auditHead(db);
      const m = report.manifest;
      if (!verifyAudit(db).ok || before.head_hash !== m.audit.head_hash || before.count !== m.audit.count) throw new RestoreError('The restored audit trail does not match the backup. The data folder was left as restored, for inspection', report);
      tx(db, () => {
        // sessions that were open when the backup was taken do not come back to life
        run(db, 'DELETE FROM auth_session');
        audit({ db, actor: { id: null, name: 'command line' }, via: 'system', dataDir }, 'restore', 'settings', null, null,
          { backup: path.basename(file), backup_created_at: m.created_at, backup_app_version: m.app_version, audit_entries: m.audit.count, audit_head_hash: m.audit.head_hash });
      });
      const after = verifyAudit(db);
      if (!after.ok) throw new RestoreError('The audit trail could not be continued after the restore', report);
      return { report, dataDir, setAside, audit: { count: after.count, head_hash: auditHead(db).head_hash } };
    } finally { db.close(); }
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

export interface ArchiveInfo { file: string; size: number; at: string }
/** Full backups in a folder, newest first. */
export function listBackupArchives(dir: string): ArchiveInfo[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => ARCHIVE_NAME.test(f)).map((f) => { const st = fs.statSync(path.join(dir, f)); return { file: f, size: st.size, at: st.mtime.toISOString() }; }).sort((a, b) => b.file.localeCompare(a.file));
}
/** True when the folder holds no full backup written today (UTC). */
export function fullBackupDue(dir: string, at = new Date()): boolean {
  return !listBackupArchives(dir).some((b) => b.file.startsWith(`samplestead-backup-${at.toISOString().slice(0, 10)}`));
}
/** Keep the newest `keep` full backups in a folder and remove the older ones. Only files this program named are touched. */
export function pruneBackupArchives(dir: string, keep: number): string[] {
  const gone: string[] = [];
  for (const old of listBackupArchives(dir).slice(Math.max(1, keep))) { fs.rmSync(path.join(dir, old.file), { force: true }); gone.push(old.file); }
  return gone;
}

/** One line per check, for the command line. */
export function describeReport(r: BackupReport): string[] {
  const lines: string[] = [];
  const m = r.manifest;
  if (m) lines.push(`Backup of ${m.created_at}, made by samplestead ${m.app_version}: ${m.counts.samples} samples, ${m.counts.entries} entries, ${m.counts.attachments} attachments.`);
  if (r.checks) {
    const c = r.checks;
    lines.push(`Every file matches the manifest (${c.files.count} files, ${Math.max(1, Math.round(c.files.bytes / 1024))} KB).`);
    if (c.audit.ok && c.audit.head_matches) lines.push(`The audit trail is intact and ends where it did when the backup was taken (${c.audit.count} entries).`);
    if (c.signatures.ok) lines.push(`Every signed record matches its signature (${c.signatures.count} signatures).`);
    if (c.attachments.ok) lines.push(`Every attached file matches its fingerprint (${c.attachments.count} attachments).`);
    if (c.anchors.count && c.anchors.ok) lines.push(`Every anchor matches the audit trail (${c.anchors.count} anchors).`);
  }
  for (const n of r.notes) lines.push(`Note: ${n}.`);
  for (const p of r.problems) lines.push(`Problem: ${p}.`);
  lines.push(r.ok ? 'The backup is good.' : 'The backup is NOT good. Do not rely on it.');
  return lines;
}
