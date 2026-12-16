#!/usr/bin/env node
/**
 * Checks that the files which state the version agree, and prints the release notes.
 *
 *   node .github/scripts/release-check.mjs              check package.json, CITATION.cff and CHANGELOG.md
 *   node .github/scripts/release-check.mjs v0.5.0       the same, and the tag must be that version
 *   node .github/scripts/release-check.mjs v0.5.0 --notes FILE   also write that version's changelog section to FILE
 *
 * The release workflow runs this before it builds anything, and test/release.test.ts runs the
 * first form on every change, so a version bump that misses a file fails early.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

/** The sections of CHANGELOG.md, newest first: { version, date, body }. The top one may be "Unreleased". */
export function changelogSections(text = read('CHANGELOG.md')) {
  const parts = text.split(/^## /m).slice(1);
  return parts.map((part) => {
    const [head, ...rest] = part.split('\n');
    const m = /^(\S+)(?:\s+\((\d{4}-\d{2}-\d{2})\))?\s*$/.exec(head.trim());
    return { version: m ? m[1] : head.trim(), date: m?.[2] ?? null, body: rest.join('\n').trim() };
  });
}

/** One field of CITATION.cff. The file is flat enough that a full YAML parser is not needed for these. */
export function citationField(name, text = read('CITATION.cff')) {
  const m = new RegExp(`^${name}:\\s*"?([^"\\n]+?)"?\\s*$`, 'm').exec(text);
  return m ? m[1] : null;
}

/** Returns a list of problems. Empty means the files agree. */
export function check(tag) {
  const problems = [];
  const version = JSON.parse(read('package.json')).version;
  const lock = JSON.parse(read('package-lock.json')).version;
  if (lock !== version) problems.push(`package-lock.json says ${lock}, package.json says ${version}`);

  const cited = citationField('version');
  if (cited !== version) problems.push(`CITATION.cff says version ${cited}, package.json says ${version}`);

  const sections = changelogSections();
  const released = sections.filter((s) => s.date);
  const section = released.find((s) => s.version === version);
  if (!section) problems.push(`CHANGELOG.md has no dated section for ${version}`);
  else {
    if (released[0] !== section) problems.push(`CHANGELOG.md: ${version} is not the newest dated section (${released[0].version} is)`);
    const date = citationField('date-released');
    if (date !== section.date) problems.push(`CITATION.cff says date-released ${date}, CHANGELOG.md says ${section.date} for ${version}`);
  }

  if (tag !== undefined) {
    if (tag !== `v${version}`) problems.push(`the tag is ${tag}, but package.json says ${version}, so the tag should be v${version}`);
    const unreleased = sections.find((s) => /^unreleased$/i.test(s.version));
    if (unreleased?.body) problems.push(`CHANGELOG.md still has notes under "${unreleased.version}": move them under ${version} before tagging`);
  }
  return { version, problems, notes: section?.body ?? '' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const i = args.indexOf('--notes');
  const notesFile = i >= 0 ? args.splice(i, 2)[1] : null;
  const tag = args[0];
  const { version, problems, notes } = check(tag);
  if (problems.length) {
    console.error(`Not ready to release:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
    process.exit(1);
  }
  if (notesFile) {
    // a release page has no folder to resolve a relative link against, so point links at the tagged files
    const repo = String(JSON.parse(read('package.json')).repository?.url ?? '').replace(/^git\+/, '').replace(/\.git$/, '');
    const absolute = notes.replace(/\]\((?!https?:|#|mailto:)([^)\s]+)\)/g, (_, target) => `](${repo}/blob/${tag ?? 'main'}/${target})`);
    fs.writeFileSync(notesFile, `${absolute}\n`);
  }
  console.log(`Version ${version}: package.json, package-lock.json, CITATION.cff and CHANGELOG.md agree.`);
}
