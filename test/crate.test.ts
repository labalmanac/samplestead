import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strFromU8, unzipSync } from 'fflate';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/api.js';
import { createUser, login } from '../src/server/auth.js';
import { buildCrate, exportCrateZip, exportableTables, writeCrateFolder } from '../src/server/crate.js';
import { DB, openDb } from '../src/server/db.js';
import { addAttachment } from '../src/server/notebook.js';
import { QueryRunner } from '../src/server/queryrunner.js';
import { DEMO_PASSWORD, DEMO_USER, seedDemo } from '../src/server/seed.js';
import { parseDelimited } from '../src/server/tabular.js';

let db: DB, runner: QueryRunner, dataDir: string, work: string, out: string;
const PNG = crypto.randomBytes(5000);
const sha = (b: Uint8Array) => crypto.createHash('sha256').update(b).digest('hex');
const read = (rel: string) => fs.readFileSync(path.join(out, rel));
const json = (rel: string) => JSON.parse(read(rel).toString('utf8'));
const walk = (dir: string, rel = ''): string[] => fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(dir, path.posix.join(rel, e.name)) : [path.posix.join(rel, e.name)]));

beforeAll(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-crate-'));
  dataDir = path.join(work, 'lab');
  db = openDb(path.join(dataDir, 'lab.db'));
  runner = new QueryRunner(path.join(dataDir, 'lab.db'));
  seedDemo(db, dataDir);
  const ctx = { db, actor: { id: 1, name: 'Demo', role: 'admin' as const }, via: 'user' as const, dataDir };
  const e = db.prepare(`SELECT id FROM entry WHERE status = 'draft' LIMIT 1`).get() as { id: number };
  addAttachment(ctx, 'entry', e.id, 'gel photo (1).png', 'image/png', PNG);
  addAttachment(ctx, 'entry', e.id, '../../etc/passwd', 'text/plain', Buffer.from('a file with a hostile name'));
  createUser(ctx, { username: 'mel', display_name: 'Mel Member', password: 'mels password', role: 'member' });
  // things that must never leave: a model key, a single sign-on secret, an identity, a conversation
  db.prepare(`INSERT INTO app_setting (key, value) VALUES ('llm', '{"api_key":"sk-do-not-export"}'), ('oidc', '{"client_secret":"oidc-do-not-export"}')`).run();
  db.prepare(`INSERT INTO auth_identity (user_id, issuer, subject, email, created_at) VALUES (1, 'https://id.example', 'subject-do-not-export', 'x@example.org', '2026-01-01')`).run();
  out = path.join(work, 'crate');
  writeCrateFolder(db, dataDir, out);
});
afterAll(async () => { await runner.close(); db.close(); fs.rmSync(work, { recursive: true, force: true }); });

describe('the open-format export', () => {
  it('is an RO-Crate 1.1 whose description names every file, with its size and fingerprint', () => {
    const meta = json('ro-crate-metadata.json');
    expect(meta['@context']).toBe('https://w3id.org/ro/crate/1.1/context');
    const graph = meta['@graph'] as Record<string, any>[];
    const byId = new Map(graph.map((g) => [g['@id'], g]));
    expect(byId.size).toBe(graph.length);
    expect(byId.get('ro-crate-metadata.json')).toMatchObject({ '@type': 'CreativeWork', about: { '@id': './' }, conformsTo: { '@id': 'https://w3id.org/ro/crate/1.1' } });
    const root = byId.get('./')!;
    expect(root['@type']).toBe('Dataset');
    for (const k of ['name', 'description', 'datePublished']) expect(root[k], k).toBeTruthy();
    expect(new Date(root.datePublished).toISOString()).toBe(root.datePublished);
    const parts = (root.hasPart as { '@id': string }[]).map((p) => p['@id']);
    const onDisk = walk(out).filter((f) => f !== 'ro-crate-metadata.json' && f !== 'ro-crate-preview.html');
    expect([...parts].sort()).toEqual([...onDisk].sort());
    for (const id of parts) {
      const e = byId.get(id)!;
      const bytes = read(id);
      expect(e['@type'], id).toBe('File');
      expect(e.name, id).toBeTruthy();
      expect(e.encodingFormat, id).toBeTruthy();
      expect(e.contentSize, id).toBe(String(bytes.length));
      expect(e.sha256, id).toBe(sha(bytes));
    }
    // every reference inside the description leads somewhere
    const refs = graph.flatMap((g) => Object.values(g).flatMap((v) => (Array.isArray(v) ? v : [v])).filter((v) => v && typeof v === 'object' && '@id' in v).map((v) => (v as { '@id': string })['@id']));
    expect(refs.filter((r) => !byId.has(r) && !/^https?:/.test(r))).toEqual([]);
    expect(graph.filter((g) => g['@type'] === 'Person').map((g) => g.name).sort()).toEqual(db.prepare('SELECT display_name FROM person ORDER BY display_name').all().map((r: any) => r.display_name));
  });

  it('holds every table as a CSV with as many rows as the lab has', () => {
    const tables = exportableTables(db);
    expect(tables).toEqual(expect.arrayContaining(['sample', 'sample_type', 'location', 'entry', 'protocol_version', 'attachment', 'result', 'signature', 'audit', 'anchor', 'order_item', 'sample_event']));
    for (const t of tables) {
      const grid = parseDelimited(read(`tables/${t}.csv`).toString('utf8'));
      const cols = (db.prepare(`PRAGMA table_info("${t}")`).all() as { name: string }[]).map((c) => c.name);
      expect(grid[0], t).toEqual(cols);
      expect(grid.length - 1, t).toBe((db.prepare(`SELECT count(*) n FROM "${t}"`).get() as { n: number }).n);
    }
    const samples = parseDelimited(read('tables/sample.csv').toString('utf8'));
    const first = db.prepare('SELECT * FROM sample ORDER BY id LIMIT 1').get() as Record<string, any>;
    const row = Object.fromEntries(samples[0]!.map((h, i) => [h, samples[1]![i]]));
    expect(row).toMatchObject({ id: String(first.id), code: first.code, name: first.name, fields: first.fields });
    // the audit trail travels with its chain
    const auditRows = parseDelimited(read('tables/audit.csv').toString('utf8'));
    const h = auditRows[0]!;
    expect(auditRows[2]![h.indexOf('prev_hash')]).toBe(auditRows[1]![h.indexOf('hash')]);
  });

  it('describes the tables as a Frictionless data package, with types and keys', () => {
    const dp = json('datapackage.json');
    expect(dp.profile).toBe('tabular-data-package');
    const res = new Map((dp.resources as Record<string, any>[]).map((r) => [r.path, r]));
    expect([...res.keys()].sort()).toEqual(walk(out).filter((f) => f.startsWith('tables/')).sort());
    for (const r of res.values()) {
      expect(r.name, r.path).toMatch(/^[a-z0-9-]+$/);
      const header = parseDelimited(read(r.path).toString('utf8'))[0];
      expect(r.schema.fields.map((f: any) => f.name), r.path).toEqual(header);
    }
    const sample = res.get('tables/sample.csv')!.schema;
    expect(sample.primaryKey).toEqual(['id']);
    expect(sample.fields.find((f: any) => f.name === 'quantity').type).toBe('number');
    expect(sample.fields.find((f: any) => f.name === 'type_id')).toMatchObject({ type: 'integer', constraints: { required: true } });
    expect(sample.foreignKeys).toEqual(expect.arrayContaining([{ fields: ['type_id'], reference: { resource: 'sample-type', fields: ['id'] } }, { fields: ['created_by'], reference: { resource: 'person', fields: ['id'] } }]));
    const names = new Set((dp.resources as any[]).map((r) => r.name));
    for (const r of dp.resources as any[]) for (const fk of r.schema.foreignKeys ?? []) expect(names.has(fk.reference.resource), `${r.name} -> ${fk.reference.resource}`).toBe(true);
    expect(res.get('tables/anchor.csv')!.schema.fields.find((f: any) => f.name === 'proof')).toMatchObject({ type: 'string', format: 'binary' });
  });

  it('writes entries and protocols as Markdown and attached files as they were uploaded', () => {
    const e = db.prepare(`SELECT * FROM entry WHERE status = 'locked' LIMIT 1`).get() as Record<string, any>;
    const md = read(`entries/${e.id}.md`).toString('utf8');
    expect(md.startsWith(`# ${e.title}\n`)).toBe(true);
    expect(md).toContain(e.body_md);
    expect(md).toMatch(/- Status: locked \(locked \d{4}-/);
    const versions = (db.prepare('SELECT count(*) n FROM protocol_version').get() as { n: number }).n;
    expect(walk(out).filter((f) => f.startsWith('protocols/')).length).toBe(versions);
    const att = walk(out).filter((f) => f.startsWith('attachments/'));
    expect(att).toHaveLength(2);
    expect(att.every((f) => /^attachments\/\d+-[A-Za-z0-9._-]+$/.test(f))).toBe(true);
    expect(att.some((f) => read(f).equals(PNG))).toBe(true);
    expect(fs.existsSync(path.join(work, 'etc'))).toBe(false);
    expect(read('ro-crate-preview.html').toString()).toContain('tables/sample.csv');
    expect(read('README.md').toString()).toMatch(/samplestead restore/);
  });

  it('leaves out passwords, sessions, identities, settings and conversations', () => {
    const everything = walk(out).map((f) => read(f).toString('latin1')).join('\n');
    for (const secret of ['scrypt$', 'sk-do-not-export', 'oidc-do-not-export', 'subject-do-not-export', 'pw_hash', 'token_hash']) expect(everything.includes(secret), secret).toBe(false);
    expect(walk(out).filter((f) => /auth_|app_|search_index/.test(f))).toEqual([]);
    expect(parseDelimited(read('tables/person.csv').toString('utf8'))[0]).toEqual(['id', 'display_name', 'role', 'active']);
  });

  it('comes as one zip with the same files, and refuses to write into a folder that holds something', () => {
    const zip = unzipSync(exportCrateZip(db, dataDir));
    const names = Object.keys(zip);
    const root = names[0]!.split('/')[0]!;
    expect(root).toMatch(/^samplestead-export-\d{4}-\d{2}-\d{2}$/);
    expect(names.map((n) => n.slice(root.length + 1)).sort()).toEqual(walk(out).sort());
    expect(JSON.parse(strFromU8(zip[`${root}/ro-crate-metadata.json`]!))['@graph'].length).toBeGreaterThan(40);
    expect(() => writeCrateFolder(db, dataDir, out)).toThrow(/not empty/);
    expect([...buildCrate(db, dataDir).keys()].sort()).toEqual(walk(out).sort());
  });

  it('is handed to admins only over the web API, and taking it is recorded', async () => {
    const app = createApp({ db, dataDir, runner, llmOverride: null });
    const get = (who: string, pw: string) => app.request('http://localhost/api/export/all.crate.zip', { headers: { host: 'localhost', cookie: `samplestead_session=${login(db, who, pw).token}` } });
    expect((await app.request('http://localhost/api/export/all.crate.zip')).status).toBe(401);
    expect((await get('mel', 'mels password')).status).toBe(403);
    const res = await get(DEMO_USER, DEMO_PASSWORD);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toMatch(/samplestead-\d{4}-\d{2}-\d{2}\.crate\.zip/);
    expect(Object.keys(unzipSync(new Uint8Array(await res.arrayBuffer()))).some((n) => n.endsWith('/tables/audit.csv'))).toBe(true);
    expect(db.prepare('SELECT action, entity FROM audit ORDER BY id DESC LIMIT 1').get()).toEqual({ action: 'export', entity: 'crate' });
  });
});
