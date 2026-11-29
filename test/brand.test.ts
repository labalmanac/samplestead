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
  // The colours machine-made interfaces fall into, from the survey recorded in docs/brand.md.
  const tokens = fs.readFileSync(path.join(root, 'src/brand/tokens.css'), 'utf8');
  const decls = [...tokens.matchAll(/(--[\w-]+)\s*:\s*(#[0-9a-fA-F]{6})\b/g)].map((m) => ({ name: m[1], hex: m[2].toLowerCase() }));
  const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const hue = (hex: string) => {
    const [r, g, b] = rgb(hex).map((v) => v / 255), max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    if (d === 0) return null;
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return (h * 60 + 360) % 360;
  };
  const spread = (hex: string) => Math.max(...rgb(hex)) - Math.min(...rgb(hex));
  it('keeps the page, sheet, rules and ink neutral: no cream and no blue-grey', () => {
    const neutral = decls.filter((d) => /^--(bg|surface|surface-2|border|border-strong|text|text-2|text-3|rule-ink|accent|accent-ink|accent-soft|grid)$/.test(d.name));
    expect(neutral.length).toBeGreaterThan(20);
    expect(neutral.filter((d) => spread(d.hex) > 6).map((d) => `${d.name}: ${d.hex}`)).toEqual([]);
  });
  it('keeps every interface colour out of the teal-to-violet band', () => {
    // data series are exempt: a chart needs hues from the whole circle to keep series apart
    const chrome = decls.filter((d) => !/^--s\d$/.test(d.name) && spread(d.hex) > 24);
    const banned = chrome.filter((d) => { const h = hue(d.hex); return h != null && h >= 150 && h <= 300; });
    expect(banned.map((d) => `${d.name}: ${d.hex}`)).toEqual([]);
  });
  it('never uses the stock colours of machine-made interfaces', () => {
    const stock = ['#6366f1', '#4f46e5', '#8b5cf6', '#7c3aed', '#a855f7', '#667eea', '#764ba2', '#3b82f6', '#2563eb', '#0ea5e9', '#14b8a6', '#0d9488', '#10b981', '#00ffff'];
    expect(offenders(new RegExp(stock.join('|'), 'i'))).toEqual([]);
    expect(offenders(/\b(indigo|violet|purple|slate|zinc|teal|emerald)-\d{2,3}\b/)).toEqual([]);
  });
  it('gives the dark theme every colour the light theme has', () => {
    const css = fs.readFileSync(path.join(root, 'src/brand/tokens.css'), 'utf8');
    const [light, ...dark] = css.split(/\n\s*(?=color-scheme: dark)/);
    const names = (s: string) => new Set([...s.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
    const fixed = new Set(['--radius', '--radius-ctl', '--font', '--mono', '--data-ink-dark', '--data-ink-light', '--scrim', ...[...names(light)].filter((n) => /^--(fs|sp)-/.test(n))]);
    for (const block of dark) expect([...names(light)].filter((n) => !fixed.has(n) && !names(block).has(n))).toEqual([]);
  });
});
