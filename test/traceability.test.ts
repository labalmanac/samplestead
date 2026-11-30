import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Keeps the validation pack and the compliance documents honest.
 * The requirements list, the traceability matrix and the tests must name the same requirement ids,
 * and the documents must describe what the software does without claiming that it meets a regulation.
 */
const root = path.resolve(__dirname, '..');
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8');
const ID = /URS-[A-Z]{2}-\d{2}/g;
const rowsOf = (md: string) => md.split('\n').filter((l) => /^\| URS-[A-Z]{2}-\d{2} \|/.test(l)).map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));

const requirements = rowsOf(read('docs/validation/requirements.md')).map((r) => r[0]!);
const matrix = rowsOf(read('docs/validation/traceability-matrix.md'));
const tests = new Map([...read('test/compliance.test.ts').matchAll(/\bit\('(URS-[A-Z]{2}-\d{2}) ((?:[^'\\]|\\.)*)'/g)].map((m) => [m[1]!, m[2]!.replace(/\\'/g, "'")]));
const docs = ['README.md', 'SECURITY.md', 'CHANGELOG.md', 'CONTRIBUTING.md', ...['docs/compliance', 'docs/validation'].flatMap((d) => fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith('.md')).map((f) => `${d}/${f}`))];

describe('requirements, matrix and tests agree', () => {
  it('lists each requirement once', () => {
    expect(requirements.length).toBeGreaterThan(20);
    expect(new Set(requirements).size).toBe(requirements.length);
  });
  it('has one matrix row for every requirement and none for anything else', () => {
    expect(matrix.map((r) => r[0]).sort()).toEqual([...requirements].sort());
  });
  it('has a test named after every requirement, and no test for a requirement that is not listed', () => {
    expect([...tests.keys()].sort()).toEqual([...requirements].sort());
  });
  it('quotes each test name in the matrix as it is in the test file', () => {
    for (const [id, , , name] of matrix) expect(name, id).toBe(tests.get(id!));
  });
  it('relates every requirement to a clause and to a manual qualification step that exists', () => {
    const steps = new Set([...read('docs/validation/oq-template.md').matchAll(/^\| (OQ-[A-Z]{2}-\d+) \|/gm), ...read('docs/validation/iq-template.md').matchAll(/^\| (IQ-\d+) \|/gm)].map((m) => m[1]));
    for (const [id, part11, , , step] of matrix) {
      expect(part11, id).toMatch(/§11\.\d+/);
      expect(steps.has(step!), `${id} points at ${step}`).toBe(true);
    }
  });
  it('covers every requirement in a manual OQ or IQ step', () => {
    const inSteps = new Set([...(read('docs/validation/oq-template.md') + matrix.filter((r) => r[4]!.startsWith('IQ')).map((r) => r[0]).join(' ')).matchAll(ID)].map((m) => m[0]));
    expect(requirements.filter((r) => !inSteps.has(r))).toEqual([]);
  });
  it('refers only to requirements that exist, in every document', () => {
    const known = new Set(requirements);
    for (const f of docs) expect([...read(f).matchAll(ID)].map((m) => m[0]).filter((id) => !known.has(id)), f).toEqual([]);
  });
});

describe('wording', () => {
  it('never says the software is compliant, certified or validated', () => {
    const claims = /\b(compliant|certified|part 11 ready|gxp ready|fully validated|pre-?validated|validated system|guarantees? compliance|ensures? compliance)\b/i;
    const hits = docs.flatMap((f) => read(f).split('\n').flatMap((line, i) => (claims.test(line) ? [`${f}:${i + 1}: ${line.trim().slice(0, 120)}`] : [])));
    expect(hits).toEqual([]);
  });
  it('says plainly, where a buyer will look, that it has not been validated', () => {
    for (const f of ['README.md', 'docs/compliance/README.md', 'docs/validation/README.md']) expect(read(f), f).toMatch(/has not been validated/);
    for (const f of ['docs/validation/iq-template.md', 'docs/validation/oq-template.md', 'docs/validation/pq-template.md']) expect(read(f), f).toMatch(/does not by itself make an installation validated/);
  });
  it('keeps the links between the documents working', () => {
    const broken: string[] = [];
    for (const f of docs) for (const m of read(f).matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)(#[^)]*)?\)/g)) {
      if (!fs.existsSync(path.resolve(root, path.dirname(f), m[1]!))) broken.push(`${f} -> ${m[1]}`);
    }
    expect(broken).toEqual([]);
  });
});
