#!/usr/bin/env node
/**
 * Builds the documentation site from the Markdown that is already in the repository.
 *
 *   node docs/site/build.mjs [--out _site]
 *
 * There is no second copy of the documentation. The pages are README.md, every .md under docs/
 * and the changelog, security policy and contributing guide. A new .md file under docs/ shows
 * up in the navigation without any change here.
 *
 * Links are rewritten so the same Markdown reads correctly on GitHub and on the site:
 *   - a link to another page becomes a link to its .html
 *   - a link to an image or file under docs/ is copied along
 *   - a link to any other file in the repository points at that file on GitHub
 * The build fails when a relative link or an anchor points at something that does not exist.
 *
 * The look follows docs/brand.md: the colour tokens and the fonts are copied from the web app.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Marked } from 'marked';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const posix = (p) => p.split(path.sep).join('/');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));
const escapeHtml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const plain = (html) => html.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

/** The same anchors GitHub gives headings, so a link with a fragment works in both places. */
export function slug(text, seen) {
  const base = text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
  const n = seen.get(base) ?? 0;
  seen.set(base, n + 1);
  return n ? `${base}-${n}` : base;
}

/** Top-level documents that are pages of the site, and where they go. */
const PROJECT_PAGES = [
  ['CHANGELOG.md', 'project/changelog.html'],
  ['SECURITY.md', 'project/security.html'],
  ['CONTRIBUTING.md', 'project/contributing.html'],
];
/** Folders under docs/ that are not documentation. */
const SKIP_DIRS = new Set(['site']);

function walk(dir) {
  return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = `${dir}/${e.name}`;
    if (e.isDirectory()) return dir === 'docs' && SKIP_DIRS.has(e.name) ? [] : walk(rel);
    return e.name.endsWith('.md') ? [rel] : [];
  });
}

function collectPages() {
  const pages = [{ src: 'README.md', out: 'index.html', section: '' }];
  for (const src of walk('docs').sort()) {
    const rel = src.slice('docs/'.length);
    const dir = path.posix.dirname(rel);
    const out = path.posix.basename(rel) === 'README.md' ? `${dir}/index.html` : rel.replace(/\.md$/, '.html');
    pages.push({ src, out, section: dir === '.' ? 'guide' : dir.split('/')[0] });
  }
  for (const [src, out] of PROJECT_PAGES) if (exists(src)) pages.push({ src, out, section: 'project' });
  return pages;
}

function repoUrl() {
  const pkg = JSON.parse(read('package.json'));
  return String(pkg.repository?.url ?? '').replace(/^git\+/, '').replace(/\.git$/, '');
}

/** Renders one page. Returns its HTML body, title, headings and the links to check afterwards. */
function render(page, bySrc, repo, problems, assets) {
  const seen = new Map();
  const headings = [];
  const links = [];
  const from = path.posix.dirname(page.out);
  const relTo = (out) => path.posix.relative(from, out) || path.posix.basename(out);

  const rewrite = (href, isImage) => {
    if (!href || /^(https?:|mailto:|#)/.test(href)) {
      if (href?.startsWith('#')) links.push({ target: page, anchor: decodeURIComponent(href.slice(1)), href });
      return href;
    }
    const [file, anchor] = href.split('#');
    let target = path.posix.normalize(path.posix.join(path.posix.dirname(page.src), decodeURIComponent(file)));
    if (target.endsWith('/')) target = target.slice(0, -1);
    if (target.startsWith('..')) { problems.push(`${page.src}: link leaves the repository: ${href}`); return href; }
    if (!exists(target)) { problems.push(`${page.src}: broken link: ${href}`); return href; }
    const isDir = fs.statSync(path.join(ROOT, target)).isDirectory();
    const asPage = bySrc.get(isDir ? `${target}/README.md` : target);
    if (asPage && !isImage) {
      if (anchor) links.push({ target: asPage, anchor: decodeURIComponent(anchor), href });
      return relTo(asPage.out) + (anchor ? `#${anchor}` : '');
    }
    if (!isDir && target.startsWith('docs/') && !target.endsWith('.md')) {
      const out = target.slice('docs/'.length);
      assets.set(target, out);
      return relTo(out);
    }
    if (isImage) { problems.push(`${page.src}: image outside docs/ cannot be shown on the site: ${href}`); return href; }
    return `${repo}/${isDir ? 'tree' : 'blob'}/main/${target}${anchor ? `#${anchor}` : ''}`;
  };

  const marked = new Marked({
    gfm: true,
    walkTokens(token) {
      if (token.type === 'link') token.href = rewrite(token.href, false);
      if (token.type === 'image') token.href = rewrite(token.href, true);
    },
    renderer: {
      heading({ tokens, depth }) {
        const html = this.parser.parseInline(tokens);
        const text = plain(html);
        const id = slug(text, seen);
        headings.push({ depth, text, id });
        return `<h${depth} id="${escapeHtml(id)}">${html}</h${depth}>\n`;
      },
    },
  });

  const body = marked.parse(read(page.src))
    .replace(/<table>/g, '<div class="table"><table>').replace(/<\/table>/g, '</table></div>');
  const title = headings.find((h) => h.depth === 1)?.text ?? path.posix.basename(page.src, '.md');
  return { body, title, headings, links };
}

function navigation(pages) {
  const groups = [];
  const guide = pages.filter((p) => p.section === 'guide');
  if (guide.length) groups.push({ title: 'Guides', pages: guide });
  const folders = [...new Set(pages.map((p) => p.section).filter((s) => s && s !== 'guide' && s !== 'project'))];
  for (const folder of folders) {
    const inFolder = pages.filter((p) => p.section === folder);
    const index = inFolder.find((p) => p.out === `${folder}/index.html`);
    const rest = inFolder.filter((p) => p !== index);
    groups.push({ title: index?.title ?? folder, pages: index ? [{ ...index, title: 'Overview' }, ...rest] : rest });
  }
  const project = pages.filter((p) => p.section === 'project');
  if (project.length) groups.push({ title: 'Project', pages: project });
  return groups;
}

function layout(page, pages, groups, repo, version) {
  const from = path.posix.dirname(page.out);
  const rel = (out) => path.posix.relative(from, out) || path.posix.basename(out);
  const item = (p) => `<li><a href="${rel(p.out)}"${p.out === page.out ? ' aria-current="page"' : ''}>${escapeHtml(p.title)}</a></li>`;
  const nav = groups.map((g) => `<h2>${escapeHtml(g.title)}</h2>\n<ul>${g.pages.map(item).join('')}</ul>`).join('\n');
  const sections = page.headings.filter((h) => h.depth === 2);
  const onPage = sections.length > 2
    ? `<nav class="on-page" aria-label="On this page"><h2>On this page</h2><ul>${sections.map((h) => `<li><a href="#${escapeHtml(h.id)}">${escapeHtml(h.text)}</a></li>`).join('')}</ul></nav>`
    : '';
  const home = pages[0];
  const description = page.out === 'index.html' ? 'Documentation for samplestead, a small lab notebook and sample tracker.' : `${page.title}: samplestead documentation.`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(page.out === 'index.html' ? 'samplestead documentation' : `${page.title} · samplestead`)}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="icon" href="${rel('assets/mark.svg')}" type="image/svg+xml">
<link rel="stylesheet" href="${rel('assets/tokens.css')}">
<link rel="stylesheet" href="${rel('assets/site.css')}">
</head>
<body>
<a class="skip" href="#content">Skip to the text</a>
<div class="frame">
<header class="side">
<a class="brand" href="${rel(home.out)}"><img src="${rel('assets/mark.svg')}" alt="" width="20" height="20"><span>samplestead</span></a>
<p class="version">Documentation for ${escapeHtml(version)}</p>
<nav aria-label="Pages">
<ul><li><a href="${rel(home.out)}"${page.out === home.out ? ' aria-current="page"' : ''}>Start here</a></li></ul>
${nav}
</nav>
<p class="source"><a href="${repo}">Source on GitHub</a></p>
</header>
<main id="content">
${onPage}
<article>
${page.body}
</article>
<footer><a href="${repo}/blob/main/${page.src}">This page on GitHub</a><span>samplestead is open source under the MIT license.</span></footer>
</main>
</div>
</body>
</html>
`;
}

/** Builds the site into `out`. Returns the pages and the problems found. Nothing is written when there are problems. */
export function buildSite({ out }) {
  const repo = repoUrl();
  const version = JSON.parse(read('package.json')).version;
  const pages = collectPages();
  const bySrc = new Map(pages.map((p) => [p.src, p]));
  const problems = [];
  const assets = new Map();
  for (const page of pages) Object.assign(page, render(page, bySrc, repo, problems, assets));
  for (const page of pages) {
    for (const link of page.links) {
      if (link.anchor && !link.target.headings.some((h) => h.id === link.anchor)) problems.push(`${page.src}: no heading for the anchor in ${link.href}`);
    }
  }
  if (problems.length) return { pages, problems };

  const groups = navigation(pages);
  fs.rmSync(out, { recursive: true, force: true });
  const write = (rel, data) => {
    const file = path.join(out, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
  };
  for (const page of pages) write(page.out, layout(page, pages, groups, repo, version));
  for (const [src, rel] of assets) write(rel, fs.readFileSync(path.join(ROOT, src)));

  // the look: the web app's own tokens, mark and fonts
  write('assets/tokens.css', read('web/src/brand/tokens.css'));
  write('assets/mark.svg', read('web/public/favicon.svg'));
  const faces = [];
  for (const [family, pkg, weights] of [['IBM Plex Sans', 'ibm-plex-sans', [400, 500, 600]], ['IBM Plex Mono', 'ibm-plex-mono', [400, 500, 600]]]) {
    for (const weight of weights) {
      const name = `${pkg}-latin-${weight}-normal.woff2`;
      const file = path.join(ROOT, 'node_modules/@fontsource', pkg, 'files', name);
      if (!fs.existsSync(file)) continue; // without the font packages the site falls back to system fonts
      write(`assets/fonts/${name}`, fs.readFileSync(file));
      faces.push(`@font-face { font-family: "${family}"; font-style: normal; font-weight: ${weight}; font-display: swap; src: url("fonts/${name}") format("woff2"); }`);
    }
  }
  write('assets/site.css', `${faces.join('\n')}\n${read('docs/site/site.css')}`);
  write('.nojekyll', '');
  return { pages, problems };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--out');
  const out = path.resolve(i > 0 ? process.argv[i + 1] : path.join(ROOT, '_site'));
  const { pages, problems } = buildSite({ out });
  if (problems.length) {
    console.error(`The documentation site was not built:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    process.exit(1);
  }
  console.log(`Built ${pages.length} pages into ${posix(path.relative(process.cwd(), out)) || '.'}`);
}
