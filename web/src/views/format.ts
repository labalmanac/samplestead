import type { Format, QueryResult } from '../../../src/shared/viewspec';

const nf = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });
const nf0 = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });

export function fmtNumber(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  const a = Math.abs(v);
  if (a !== 0 && (a < 0.001 || a >= 1e9)) return v.toExponential(2);
  return nf.format(v);
}
export function fmtDate(v: unknown, withTime = false): string {
  if (v == null || v === '') return '';
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s;
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return withTime ? `${day} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : day;
}
export function fmt(v: unknown, format?: Format): string {
  if (v == null) return '';
  switch (format) {
    case 'integer': return typeof v === 'number' ? nf0.format(v) : String(v);
    case 'number': return typeof v === 'number' ? fmtNumber(v) : String(v);
    case 'percent': return typeof v === 'number' ? `${fmtNumber(Math.abs(v) <= 1 ? v * 100 : v)}%` : String(v);
    case 'date': return fmtDate(v);
    case 'datetime': return fmtDate(v, true);
    default:
      if (typeof v === 'number') return fmtNumber(v);
      if (typeof v === 'object') return JSON.stringify(v);
      return String(v);
  }
}
/** A column or field name as a label: underscores become spaces, the first letter is capitalised, the rest is left as written. */
export function labelOf(field: string): string {
  const t = field.replace(/_/g, ' ').trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}
export function isNumericColumn(q: QueryResult, i: number): boolean {
  let seen = false;
  for (const r of q.rows) { const v = r[i]; if (v == null) continue; if (typeof v !== 'number') return false; seen = true; }
  return seen;
}
export function col(q: QueryResult, field: string): unknown[] {
  const i = q.columns.indexOf(field);
  return i < 0 ? [] : q.rows.map((r) => r[i]);
}
export function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
/** Mix two hex colours. t is 0..1. */
export function mix(a: string, b: string, t: number): string {
  const p = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [x, y] = [p(a), p(b)];
  return `#${x.map((c, i) => Math.round(c + (y[i] - c) * t).toString(16).padStart(2, '0')).join('')}`;
}
/** Dark or light ink for text set on a filled cell. */
export function inkOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? 'var(--data-ink-dark)' : 'var(--data-ink-light)';
}
export function toCsv(headers: string[], rows: unknown[][]): string {
  const cell = (v: unknown) => {
    let s = v == null ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (/^[=+\-@\t\r]/.test(s) && typeof v === 'string') s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [headers, ...rows].map((r) => r.map(cell).join(',')).join('\r\n');
}
export function downloadText(name: string, text: string, mime = 'text/csv;charset=utf-8'): void {
  const url = URL.createObjectURL(new Blob(['﻿', text], { type: mime }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
