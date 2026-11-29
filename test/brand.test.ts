import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/** The brand rules that a machine can check. The rest are in docs/brand.md. */
const root = path.resolve(__dirname, '../web');
const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : /\.(tsx?|css|html)$/.test(e.name) ? [path.join(dir, e.name)] : []));
const sources = [...files(path.join(root, 'src')), ...files(path.join(root, 'mcp-app')), path.join(root, 'index.html')].map((f) => ({ name: path.relative(root, f), text: fs.readFileSync(f, 'utf8') }));
const offenders = (re: RegExp, skip: string[] = []) => sources.filter((f) => !skip.includes(f.name)).flatMap((f) => f.text.split('\n').flatMap((line, i) => (re.test(line) ? [`${f.name}:${i + 1}: ${line.trim()}`] : [])));

describe('brand rules', () => {
  it('defines colours only in the token file', () => {
    expect(offenders(/#[0-9a-fA-F]{3,8}\b(?![-\w/])|rgba?\(|hsla?\(/, ['src/brand/tokens.css'])).toEqual([]);
  });
  it('names fonts only in the token file', () => {
    expect(offenders(/font-family\s*:\s*(?!\s|var\(|inherit)|fontFamily\s*:\s*['"](?!var\()/, ['src/brand/tokens.css'])).toEqual([]);
  });
  it('draws icons only in the icon set', () => {
    // Labels.tsx draws QR codes, which are data, not icons
    expect(offenders(/<svg\b/, ['src/brand/icons.tsx', 'src/pages/Labels.tsx'])).toEqual([]);
  });
  it('uses no emoji, dingbats or arrow characters as decoration', () => {
    expect(offenders(/[←-⇿☀-➿⬀-⯿]|\p{Extended_Pictographic}/u)).toEqual([]);
  });
  it('keeps shadows and gradients to the few places the guide allows', () => {
    const shadows = offenders(/box-shadow\s*:/).filter((l) => !/box-shadow: var\(--shadow\)|\.timeline \.ev::before|\.spinner|^src\/styles\.css:\d+: (0%|33%|66%)/.test(l));
    expect(shadows).toEqual([]);
    const gradients = offenders(/gradient\(/).filter((l) => !/\.badge|\.ramp i/.test(l));
    expect(gradients).toEqual([]);
  });
  it('gives the dark theme every colour the light theme has', () => {
    const css = fs.readFileSync(path.join(root, 'src/brand/tokens.css'), 'utf8');
    const [light, ...dark] = css.split(/\n\s*(?=color-scheme: dark)/);
    const names = (s: string) => new Set([...s.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
    const fixed = new Set(['--radius', '--radius-ctl', '--font', '--mono', '--data-ink-dark', '--data-ink-light', '--scrim', ...[...names(light)].filter((n) => /^--(fs|sp)-/.test(n))]);
    for (const block of dark) expect([...names(light)].filter((n) => !fixed.has(n) && !names(block).has(n))).toEqual([]);
  });
});
