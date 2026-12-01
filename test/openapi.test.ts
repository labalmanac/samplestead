import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/api.js';
import { DB, openDb } from '../src/server/db.js';
import { DOCUMENTED, allOperations, buildOpenApi, toOpenApiPath } from '../src/server/openapi.js';
import { QueryRunner } from '../src/server/queryrunner.js';
import { VERSION } from '../src/server/version.js';

let db: DB, runner: QueryRunner, dataDir: string, app: ReturnType<typeof createApp>;
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
/** the routes the server really has, written the OpenAPI way */
const served = () => new Set(app.routes.filter((r) => r.method !== 'ALL' && r.path.startsWith('/api/') && !r.path.includes('*')).map((r) => `${r.method} ${toOpenApiPath(r.path)}`));

beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-openapi-'));
  db = openDb(path.join(dataDir, 'lab.db'));
  runner = new QueryRunner(path.join(dataDir, 'lab.db'));
  app = createApp({ db, dataDir, runner, llmOverride: null });
});
afterAll(async () => { await runner.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

describe('the description of the API', () => {
  it('describes no operation that the server does not have', () => {
    const real = served();
    expect(DOCUMENTED.map((o) => `${o.method} ${o.path}`).filter((k) => !real.has(k))).toEqual([]);
    expect(new Set(DOCUMENTED.map((o) => `${o.method} ${o.path}`)).size).toBe(DOCUMENTED.length);
  });

  it('leaves out no route: one that is not described yet is listed as such', () => {
    const real = served();
    const all = allOperations(app.routes);
    expect(new Set(all.map((o) => `${o.method} ${o.path}`))).toEqual(real);
    // when this drops, describe the new routes in src/server/openapi.ts
    const described = all.filter((o) => o.tag !== 'Other').length;
    expect(described / all.length).toBeGreaterThanOrEqual(0.9);
    const withExtra = allOperations([...app.routes, { method: 'POST', path: '/api/equipment/:id/calibrate' }, { method: 'ALL', path: '/api/*' }]);
    expect(withExtra.at(-1)).toMatchObject({ method: 'POST', path: '/equipment/{id}/calibrate', tag: 'Other' });
    expect(withExtra).toHaveLength(all.length + 1);
  });

  it('is a well-formed OpenAPI 3.1 document', () => {
    const doc = buildOpenApi(app.routes) as Record<string, any>;
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info).toMatchObject({ title: 'samplestead API', version: VERSION });
    const text = JSON.stringify(doc);
    // every reference leads to something in the document
    for (const [, ref] of text.matchAll(/"\$ref":"#\/([^"]+)"/g)) expect(ref!.split('/').reduce((o: any, k) => o?.[k], doc), ref).toBeTruthy();
    const ids = new Set<string>();
    const tags = new Set((doc.tags as { name: string }[]).map((t) => t.name));
    for (const [p, item] of Object.entries(doc.paths as Record<string, Record<string, any>>)) {
      expect(p.startsWith('/')).toBe(true);
      for (const [method, op] of Object.entries(item)) {
        const where = `${method} ${p}`;
        expect(METHODS, where).toContain(method);
        expect(ids.has(op.operationId), `${where}: ${op.operationId}`).toBe(false);
        ids.add(op.operationId);
        expect(op.operationId, where).toMatch(/^[a-z][A-Za-z0-9]+$/);
        expect(op.summary, where).toBeTruthy();
        expect(op.tags.every((t: string) => tags.has(t)), where).toBe(true);
        // each {name} in the path is declared as a parameter, and nothing else is
        const inPath = (op.parameters ?? []).filter((x: any) => x.in === 'path').map((x: any) => x.name).sort();
        expect(inPath, where).toEqual([...p.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort());
        expect(Object.keys(op.responses).length, where).toBeGreaterThan(0);
        // whatever changes something says that it needs the header
        const needsHeader = (op.parameters ?? []).some((x: any) => x.$ref === '#/components/parameters/ChangeHeader');
        expect(needsHeader, where).toBe(method !== 'get');
      }
    }
    expect(doc.paths['/samples/{id}'].patch.requestBody.content['application/json'].schema.properties).toHaveProperty('location_id', { type: 'integer' });
    expect(doc.paths['/samples'].post.requestBody.content['application/json'].schema.required).toEqual(['type_id', 'name']);
    expect(doc.paths['/users'].get).toMatchObject({ 'x-samplestead-role': 'admin', security: [{ session: [] }] });
    expect(doc.paths['/login'].post.security).toEqual([]);
    expect(doc.paths['/export/backup.tar'].get.responses['200'].content).toHaveProperty('application/x-tar');
    expect(doc.paths['/attachments'].post.requestBody.content).toHaveProperty('multipart/form-data');
  });

  it('says of every admin operation that a member is refused, and the server agrees', async () => {
    const res = async (url: string, init?: RequestInit) => app.request(`http://localhost/api${url}`, { ...init, headers: { host: 'localhost', 'x-samplestead': '1', 'content-type': 'application/json', ...(init?.headers ?? {}) } });
    const setup = await res('/setup', { method: 'POST', body: JSON.stringify({ username: 'ada', display_name: 'Ada', password: 'correct horse' }) });
    const admin = setup.headers.get('set-cookie')!.split(';')[0]!;
    await res('/users', { method: 'POST', headers: { cookie: admin }, body: JSON.stringify({ username: 'mel', display_name: 'Mel', password: 'mels password', role: 'member' }) });
    const member = (await res('/login', { method: 'POST', body: JSON.stringify({ username: 'mel', password: 'mels password' }) })).headers.get('set-cookie')!.split(';')[0]!;
    const fill = (p: string) => p.replace(/\{\w+\}/g, '1');
    for (const o of DOCUMENTED) {
      const init = { method: o.method, ...(o.method === 'GET' ? {} : { body: '{}' }) };
      const anonymous = await res(fill(o.path), init);
      const askedToSignIn = anonymous.status === 401 && (await anonymous.text()).includes('Please sign in');
      expect(askedToSignIn, `${o.method} ${o.path}`).toBe(o.access !== 'public');
      if (o.access === 'admin') expect((await res(fill(o.path), { ...init, headers: { cookie: member } })).status, `${o.method} ${o.path}`).toBe(403);
    }
  });
});

describe('the API as served', () => {
  it('gives the document and a page without a sign-in, and a health check', async () => {
    const doc = await app.request('http://localhost/api/openapi.json');
    expect(doc.status).toBe(200);
    expect(await doc.json()).toEqual(JSON.parse(JSON.stringify(buildOpenApi(app.routes))));
    const health = await app.request('http://localhost/api/health');
    expect(await health.json()).toEqual({ ok: true, version: VERSION });
  });

  it('renders a page that runs no script and loads nothing from elsewhere', async () => {
    const page = await app.request('http://localhost/api/docs');
    expect(page.headers.get('content-type')).toMatch(/text\/html/);
    expect(page.headers.get('content-security-policy')).toMatch(/script-src 'self'/);
    const html = await page.text();
    expect(html).not.toMatch(/<script|<link|<img|<iframe|\bsrc=|url\(|@import/i);
    expect([...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]).filter((h) => !h!.startsWith('#') && h !== '/api/openapi.json')).toEqual([]);
    for (const o of DOCUMENTED) expect(html, `${o.method} ${o.path}`).toContain(`<code>/api${o.path.replace(/&/g, '&amp;')}</code>`);
    // every link in the list of sections leads to a section
    for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) expect(html).toContain(`id="${id}"`);
    expect(html).toContain('x-samplestead: 1');
  });
});
