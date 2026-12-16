import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { changelogSections, check, citationField } from '../.github/scripts/release-check.mjs';

/** What a release and a citation rest on: the version files agree, and the workflows are pinned. */
const root = path.resolve(__dirname, '..');
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8');
const workflows = fs.readdirSync(path.join(root, '.github/workflows')).filter((f) => f.endsWith('.yml')).map((f) => `.github/workflows/${f}`);

describe('version files', () => {
  it('agree on the version: package.json, package-lock.json, CITATION.cff and CHANGELOG.md', () => {
    expect(check().problems).toEqual([]);
  });
  it('refuses a tag that is not the version', () => {
    expect(check('v0.0.0').problems.join('\n')).toMatch(/the tag is v0\.0\.0/);
  });
  it('reads the changelog into sections with a version and a date', () => {
    const sections = changelogSections('# Changelog\n\n## Unreleased\n\n- a note\n\n## 1.2.0 (2026-01-02)\n\nText.\n\n## 1.1.0\n\nOlder.\n');
    expect(sections).toEqual([
      { version: 'Unreleased', date: null, body: '- a note' },
      { version: '1.2.0', date: '2026-01-02', body: 'Text.' },
      { version: '1.1.0', date: null, body: 'Older.' },
    ]);
  });
  it('names the supported release line in the security policy', () => {
    const [major, minor] = JSON.parse(read('package.json')).version.split('.');
    expect(read('SECURITY.md')).toContain(`| ${major}.${minor}.x | Yes |`);
  });
});

describe('citation file', () => {
  it('names the software, its license and its repository as package.json does', () => {
    const pkg = JSON.parse(read('package.json'));
    expect(citationField('title')).toBe(pkg.name);
    expect(citationField('license')).toBe(pkg.license);
    expect(`git+${citationField('repository-code')}.git`).toBe(pkg.repository.url);
  });
});

describe('workflows', () => {
  it('pin every action to a commit', () => {
    const loose = workflows.flatMap((f) => [...read(f).matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)/gm)].filter((m) => !/@[0-9a-f]{40}$/.test(m[1]!)).map((m) => `${f}: ${m[1]}`));
    expect(loose).toEqual([]);
  });
  it('start with read-only permissions', () => {
    for (const f of workflows) expect(read(f), f).toMatch(/^permissions:\s*(read-all|\n\s+contents: read\s*$)/m);
  });
});

describe('paper draft', () => {
  const paper = read('paper/paper.md');
  it('has the sections the journal requires', () => {
    for (const section of ['Summary', 'Statement of need', 'State of the field', 'Software design', 'Research impact statement', 'AI usage disclosure', 'Acknowledgements', 'References']) {
      expect(paper, section).toMatch(new RegExp(`^# ${section}$`, 'm'));
    }
  });
  it('stays within the length the journal allows', () => {
    const words = paper.replace(/^---[\s\S]*?^---$/m, '').replace(/<!--[\s\S]*?-->/g, '').split(/\s+/).filter(Boolean).length;
    expect(words).toBeGreaterThan(750);
    expect(words).toBeLessThanOrEqual(1750);
  });
  it('cites only entries that are in the bibliography, and every entry is cited', () => {
    const keys = new Set([...read('paper/paper.bib').matchAll(/^@\w+\{([^,]+),/gm)].map((m) => m[1]));
    const cited = new Set([...paper.matchAll(/@([a-z][a-z0-9]+)/g)].map((m) => m[1]));
    expect([...cited].filter((k) => !keys.has(k))).toEqual([]);
    expect([...keys].filter((k) => !cited.has(k!))).toEqual([]);
  });
  it('makes no claim that the software meets a regulation', () => {
    const claims = /\b(compliant|certified|part 11 ready|gxp ready|fully validated|pre-?validated|validated system|guarantees? compliance|ensures? compliance)\b/i;
    for (const f of ['paper/paper.md', 'docs/releases.md', 'docs/citing.md']) expect(read(f).split('\n').filter((l) => claims.test(l)), f).toEqual([]);
    expect(paper).toMatch(/has not been validated/);
  });
});
