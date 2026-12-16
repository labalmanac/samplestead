import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildSite, slug } from '../docs/site/build.mjs';

/** The documentation site is built from the Markdown in the repository. A broken link fails here. */
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'samplestead-docs-'));
afterAll(() => fs.rmSync(out, { recursive: true, force: true }));
const { pages, problems } = buildSite({ out });
const html = (rel: string) => fs.readFileSync(path.join(out, rel), 'utf8');

describe('documentation site', () => {
  it('builds with every relative link and anchor pointing at something that exists', () => {
    expect(problems).toEqual([]);
  });
  it('has a page for the README, every document under docs/ and the project documents', () => {
    const made = pages.map((p: { out: string }) => p.out);
    for (const page of ['index.html', 'compliance/index.html', 'validation/index.html', 'releases.html', 'citing.html', 'project/changelog.html', 'project/security.html', 'project/contributing.html']) {
      expect(made, page).toContain(page);
      expect(fs.existsSync(path.join(out, page)), page).toBe(true);
    }
  });
  it('turns links between documents into links between pages, and other files into links to the repository', () => {
    const home = html('index.html');
    expect(home).toContain('href="compliance/index.html"');
    expect(home).toContain('href="project/security.html"');
    expect(home).toMatch(/href="https:\/\/github\.com\/[^"]+\/blob\/main\/LICENSE"/);
    expect(html('compliance/index.html')).toContain('href="../validation/index.html"');
    for (const page of pages as { out: string }[]) expect(html(page.out), page.out).not.toMatch(/href="(?!https?:)[^"#]*\.md(#[^"]*)?"/);
  });
  it('copies the images a page shows', () => {
    for (const m of html('index.html').matchAll(/<img src="([^"]+)"/g)) {
      if (!/^https?:/.test(m[1]!)) expect(fs.existsSync(path.join(out, m[1]!)), m[1]).toBe(true);
    }
  });
  it('marks the current page in the navigation and takes its look from the brand tokens', () => {
    expect(html('releases.html')).toMatch(/<a href="releases\.html" aria-current="page">/);
    expect(html('assets/tokens.css')).toBe(fs.readFileSync(path.resolve(__dirname, '../web/src/brand/tokens.css'), 'utf8'));
    // colours and fonts are defined in the token file only, as in the web app
    const css = fs.readFileSync(path.resolve(__dirname, '../docs/site/site.css'), 'utf8');
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(/);
    expect(css).not.toMatch(/font-family\s*:\s*(?!\s|var\()/);
  });
  it('gives headings the anchors GitHub gives them', () => {
    const seen = new Map<string, number>();
    expect(slug('Try it in two minutes', seen)).toBe('try-it-in-two-minutes');
    expect(slug('What has been tested, and what has not', seen)).toBe('what-has-been-tested-and-what-has-not');
    expect(slug('A DOI through Zenodo (maintainers)', seen)).toBe('a-doi-through-zenodo-maintainers');
    expect(slug('Try it in two minutes', seen)).toBe('try-it-in-two-minutes-1');
  });
});
