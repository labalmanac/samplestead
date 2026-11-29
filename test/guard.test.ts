import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fit4pl } from '../src/server/fit.js';
import { guardSql, SqlGuardError } from '../src/server/sqlguard.js';
import { seedDemo, DEMO_IC50 } from '../src/server/seed.js';
import { runView, viewProblems } from '../src/server/viewrun.js';
import { parseViewSpec, ViewSpecError, FitResult } from '../src/shared/viewspec.js';
import { openDb } from '../src/server/db.js';
import { QueryRunner } from '../src/server/queryrunner.js';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

describe('sql guard', () => {
  const ok = ['SELECT 1', '  select * from sample;  ', 'WITH x AS (SELECT 1) SELECT * FROM x', "SELECT replace(name, 'a', 'b') FROM sample -- trailing comment",
    "SELECT 'drop table; delete' AS note", 'SELECT updated_at, created_at FROM sample /* c */', 'SELECT "name" FROM [sample]'];
  const blocked: [string, RegExp][] = [
    ['DELETE FROM sample', /Only SELECT/], ['SELECT 1; DROP TABLE sample', /one statement/], ['select * from auth_user', /not available/],
    ['SELECT * FROM "auth_user"', /not available/], ['SELECT * FROM [auth_session]', /not available/], ['select * from app_setting', /not available/],
    ['SELECT sql FROM sqlite_master', /not available/], ['SELECT * FROM pragma_table_info(\'sample\')', /not available/],
    ['PRAGMA table_info(sample)', /Only SELECT/], ["ATTACH DATABASE '/tmp/x.db' AS x", /Only SELECT/],
    ['WITH x AS (SELECT 1) INSERT INTO sample(name) SELECT 1', /read-only/], ['WITH x AS (SELECT 1) DELETE FROM sample', /read-only/],
    ['SELECT 1 /* unterminated', /Unterminated/], ["SELECT 'abc", /Unterminated/], ['', /empty/], ['SELECT * FROM AUTH_USER', /not available/],
    ['SELECT 1 -- hide\n; DELETE FROM sample', /one statement/], ['REPLACE INTO sample (id) VALUES (1)', /Only SELECT/],
    ["SELECT * FROM sample WHERE name = 'x' UNION SELECT username, pw_hash FROM auth_user", /not available/],
  ];
  it.each(ok)('allows %s', (sql) => { expect(() => guardSql(sql)).not.toThrow(); });
  it.each(blocked)('blocks %s', (sql, why) => { expect(() => guardSql(sql)).toThrow(SqlGuardError); expect(() => guardSql(sql)).toThrow(why); });
});

describe('four-parameter fit', () => {
  const curve = (ic50: number, hill: number, top = 100, bottom = 5) => [0.001, 0.003, 0.01, 0.03, 0.1, 0.3, 1, 3, 10, 30].map((dose) => ({ dose, response: bottom + (top - bottom) / (1 + Math.pow(dose / ic50, hill)) }));
  it('recovers known parameters from clean data', () => {
    for (const [ic50, hill] of [[0.05, 1], [1.7, 2.2], [0.004, 0.8]]) {
      const f = fit4pl(curve(ic50, hill));
      expect(f.ok).toBe(true);
      expect(f.ic50! / ic50).toBeCloseTo(1, 2);
      expect(f.hill!).toBeCloseTo(hill, 1);
      expect(f.r2!).toBeGreaterThan(0.999);
    }
  });
  it('fits rising curves too', () => {
    const pts = curve(0.2, 1.4).map((p) => ({ dose: p.dose, response: 105 - p.response }));
    const f = fit4pl(pts);
    expect(f.ok).toBe(true);
    expect(f.ic50! / 0.2).toBeCloseTo(1, 1);
  });
  it('refuses to report a midpoint for flat, sparse or unbracketed data', () => {
    expect(fit4pl([1, 2, 3, 4, 5].map((dose) => ({ dose, response: 50 }))).reason).toMatch(/does not change/);
    expect(fit4pl([{ dose: 1, response: 1 }, { dose: 2, response: 2 }, { dose: 3, response: 5 }]).reason).toMatch(/at least 4/);
    // the response only starts to fall at the top dose: the midpoint is beyond the tested range
    const partial = [0.001, 0.003, 0.01, 0.03, 0.1].map((dose) => ({ dose, response: 5 + 95 / (1 + Math.pow(dose / 500, 1)) }));
    expect(fit4pl(partial).ok).toBe(false);
    const noisy = [1, 2, 3, 4, 5, 6, 7, 8].map((dose, i) => ({ dose, response: [10, 90, 20, 80, 15, 85, 30, 70][i] }));
    expect(fit4pl(noisy).ok).toBe(false);
  });
});

describe('views on the demo lab', () => {
  let db: ReturnType<typeof openDb>, runner: QueryRunner, dir: string;
  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-view-'));
    db = openDb(path.join(dir, 'lab.db'));
    seedDemo(db, dir);
    runner = new QueryRunner(path.join(dir, 'lab.db'));
  });
  afterAll(async () => { await runner.close(); db.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  it('rejects specs that are not in the catalog', () => {
    expect(() => parseViewSpec({ title: 'x', blocks: [{ type: 'html', html: '<script>' }] })).toThrow(ViewSpecError);
    expect(() => parseViewSpec({ title: 'x', blocks: [{ type: 'table', query: 'missing' }] })).toThrow(/not defined/);
    expect(() => parseViewSpec({ title: 'x', queries: [{ id: 'q', sql: 'select 1' }], blocks: [{ type: 'table', query: 'q', onclick: 'x' }] })).toThrow(ViewSpecError);
    expect(() => parseViewSpec({ title: 'x', queries: [{ id: 'q', sql: 'select 1' }], blocks: [{ type: 'chart', query: 'q', mark: 'bar', x: { field: 'a; drop', kind: 'nominal' }, y: { field: 'b', kind: 'quantitative' } }] })).toThrow(/plain column name/);
  });
  it('recovers the planted IC50 values from the demo plate', async () => {
    const data = await runView({ db, runner }, {
      title: 'Dose response',
      queries: [{ id: 'q', sql: `SELECT compound, dose, value FROM result r JOIN result_set rs ON rs.id = r.result_set_id WHERE rs.name = 'Viability screen plate 1' AND dose IS NOT NULL` }],
      blocks: [{ type: 'dose_response', query: 'q', dose: 'dose', response: 'value', group: 'compound' }],
    });
    expect(viewProblems(data)).toEqual([]);
    const fits = data.blocks[0]!.fits as FitResult[];
    expect(fits).toHaveLength(3);
    for (const f of fits) {
      expect(f.ok).toBe(true);
      const truth = DEMO_IC50[f.group as keyof typeof DEMO_IC50];
      expect(Math.abs(Math.log10(f.ic50! / truth))).toBeLessThan(0.12); // within about 30 percent on noisy triplicates
      expect(f.r2!).toBeGreaterThan(0.97);
    }
  });
  it('reports what is wrong with a view in words the agent can act on', async () => {
    const data = await runView({ db, runner }, {
      title: 'Broken', queries: [{ id: 'q', sql: 'SELECT code, nam FROM sample' }, { id: 'q2', sql: 'SELECT code FROM sample LIMIT 3' }],
      blocks: [{ type: 'table', query: 'q' }, { type: 'plate', query: 'q2', well: 'well', value: 'value' }, { type: 'lineage', sample: 'NOPE-1' }, { type: 'box', location_id: 9999 }],
    });
    const p = viewProblems(data).join('\n');
    expect(p).toMatch(/no such column: nam/);
    expect(p).toMatch(/no column "well", "value"/);
    expect(p).toMatch(/Sample "NOPE-1" does not exist/);
    expect(p).toMatch(/Location 9999 does not exist/);
  });
  it('stops a runaway query and keeps serving afterwards', async () => {
    const slow = await runner.run('WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c) SELECT count(*) FROM c', { timeoutMs: 400 });
    expect(slow.error).toMatch(/took longer/);
    const next = await runner.run('SELECT count(*) n FROM sample');
    expect(next.error).toBeUndefined();
    expect(next.rows[0][0]).toBeGreaterThan(50);
  });
  it('caps rows and never writes, even when the guard is bypassed', async () => {
    const capped = await runner.run('WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 5000) SELECT x FROM c', { maxRows: 100 });
    expect(capped.row_count).toBe(100);
    expect(capped.truncated).toBe(true);
    // talk to the worker directly, skipping guardSql: the read-only connection must still refuse
    const w = (runner as unknown as { ensure(): import('node:worker_threads').Worker }).ensure();
    const res = await new Promise<{ error?: string }>((resolve) => { w.once('message', resolve); w.postMessage({ id: 999999, sql: `UPDATE sample SET name = 'pwned'` }); });
    expect(res.error).toMatch(/readonly|read-only|query_only/i);
  });
});
