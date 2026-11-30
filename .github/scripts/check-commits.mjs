#!/usr/bin/env node
/**
 * Repository hygiene check. Fails when a commit, the pull request text or the
 * top level of the tree carries something that should not be published:
 *
 *   - a commit whose author or committer is not on the list below
 *   - co-author trailers, "generated with" lines or links to tool sessions
 *   - top-level dotfiles or all-caps documents that are not on the list below
 *     (editor, assistant and other personal tool settings belong in your home
 *     directory or in .git/info/exclude, not in the repository)
 *
 * Usage:  node .github/scripts/check-commits.mjs [<git range>]
 * Locally the range defaults to origin/main..HEAD. In CI it is taken from the event.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const ALLOWED_EMAILS = new Set([
  '18484487+driftbyte-labs@users.noreply.github.com', // maintainer
  'noreply@github.com', // committer of merges made on github.com
]);

const ALLOWED_TOP_LEVEL = new Set([
  '.dockerignore', '.editorconfig', '.gitattributes', '.github', '.gitignore', '.npmrc', '.nvmrc',
  'README.md', 'LICENSE', 'CHANGELOG.md', 'CONTRIBUTING.md', 'CODE_OF_CONDUCT.md', 'SECURITY.md',
]);

const TEXT_RULES = [
  [/^\s*co-authored-by:/im, 'a co-author trailer'],
  [/generated (with|by)\b/i, 'a "generated with" line'],
  [/^\s*[\w-]*session[\w-]*:\s*\S/im, 'a session trailer'],
  [/https?:\/\/\S*session[_/]\S*/i, 'a link to a tool session'],
];

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const problems = [];

function checkText(where, text) {
  for (const [re, what] of TEXT_RULES) if (re.test(text ?? '')) problems.push(`${where}: contains ${what}`);
}

let event = null;
if (process.env.GITHUB_EVENT_PATH) {
  try { event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')); } catch { /* not in CI */ }
}

let range = process.argv[2];
if (!range && event?.pull_request) range = `${event.pull_request.base.sha}..${event.pull_request.head.sha}`;
if (!range && event?.before && !/^0+$/.test(event.before)) range = `${event.before}..${event.after}`;
if (!range) range = 'origin/main..HEAD';

const SEP = '\x1e';
const log = git('log', '--format=%H%x1f%ae%x1f%ce%x1f%B%x1e', range);
for (const rec of log.split(SEP)) {
  if (!rec.trim()) continue;
  const [sha, ae, ce, body] = rec.trim().split('\x1f');
  const id = sha.slice(0, 7);
  if (!ALLOWED_EMAILS.has(ae.toLowerCase())) problems.push(`${id}: author <${ae}> is not on the allowed list`);
  if (!ALLOWED_EMAILS.has(ce.toLowerCase())) problems.push(`${id}: committer <${ce}> is not on the allowed list`);
  checkText(id, body);
}

if (event?.pull_request) {
  checkText('pull request title', event.pull_request.title);
  checkText('pull request description', event.pull_request.body);
}

const top = new Set(git('ls-files').split('\n').filter(Boolean).map((f) => f.split('/')[0]));
for (const name of top) {
  const special = name.startsWith('.') || /^[A-Z0-9_-]+(\.md)?$/.test(name);
  if (special && !ALLOWED_TOP_LEVEL.has(name)) problems.push(`${name}: not an expected top-level file (see .github/scripts/check-commits.mjs)`);
}

if (problems.length) {
  console.error(`Hygiene check failed for ${range}:\n` + problems.map((p) => `  - ${p}`).join('\n'));
  process.exit(1);
}
console.log(`Hygiene check passed for ${range}.`);
