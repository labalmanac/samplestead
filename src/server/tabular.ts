import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { bad } from './db.js';

/* A small, dependency-light reader and writer for CSV, TSV and XLSX. */

export interface Table { headers: string[]; rows: string[][] }

export function parseDelimited(text: string, delimiter?: string): string[][] {
  let src = text.replace(/^﻿/, '');
  if (!delimiter) {
    const first = src.slice(0, 5000).split(/\r?\n/)[0] ?? '';
    const counts: [string, number][] = [[',', 0], ['\t', 0], [';', 0]];
    for (const c of counts) c[1] = first.split(c[0]).length - 1;
    delimiter = counts.sort((a, b) => b[1] - a[1])[0][0];
  }
  const rows: string[][] = [];
  let row: string[] = [], cell = '', inQ = false;
  if (!src.endsWith('\n')) src += '\n';
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQ) {
      if (c === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else inQ = false;
      } else cell += c;
    } else if (c === '"' && cell === '') inQ = true;
    else if (c === delimiter) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  return rows;
}

export function toTable(grid: string[][]): Table {
  if (!grid.length) return { headers: [], rows: [] };
  const width = Math.max(...grid.map((r) => r.length));
  const seen = new Map<string, number>();
  const headers = Array.from({ length: width }, (_, i) => {
    let h = (grid[0][i] ?? '').trim() || `column_${i + 1}`;
    const n = (seen.get(h.toLowerCase()) ?? 0) + 1;
    seen.set(h.toLowerCase(), n);
    if (n > 1) h = `${h} (${n})`;
    return h;
  });
  const rows = grid.slice(1).map((r) => Array.from({ length: width }, (_, i) => (r[i] ?? '').trim()));
  return { headers, rows };
}

/** Cells that could be run as formulas by a spreadsheet are prefixed with a quote on export. */
function csvCell(v: unknown): string {
  if (v == null) return '';
  let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s) && typeof v !== 'number') s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/* ───────── XLSX ───────── */

const unescapeXml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&');
const escapeXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

function colIndex(ref: string): number {
  let n = 0;
  for (const ch of ref.replace(/\d/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
function colName(i: number): string {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
function excelDate(serial: number): string {
  const ms = Math.round((serial - 25569) * 86400_000);
  const d = new Date(ms);
  return serial % 1 === 0 ? d.toISOString().slice(0, 10) : d.toISOString().replace('T', ' ').slice(0, 19);
}

const MAX_XLSX_UNZIPPED = 200 * 1024 * 1024;

/** Read the first (or named) sheet of an .xlsx file into a grid of strings. */
export function readXlsx(data: Uint8Array, sheetName?: string): { grid: string[][]; sheets: string[] } {
  let files: Record<string, Uint8Array>;
  let total = 0;
  try {
    files = unzipSync(data, {
      filter: (f) => {
        total += f.originalSize;
        if (total > MAX_XLSX_UNZIPPED) throw new Error('too large');
        return /^xl\/(workbook\.xml|sharedStrings\.xml|styles\.xml|_rels\/workbook\.xml\.rels|worksheets\/[^/]+\.xml)$/.test(f.name);
      },
    });
  } catch {
    throw bad('This file could not be read as an Excel workbook');
  }
  const text = (name: string) => (files[name] ? strFromU8(files[name]) : '');
  const wb = text('xl/workbook.xml');
  if (!wb) throw bad('This file could not be read as an Excel workbook');
  const rels = new Map<string, string>();
  for (const m of text('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\b[^>]*>/g)) {
    const id = /Id="([^"]+)"/.exec(m[0])?.[1], target = /Target="([^"]+)"/.exec(m[0])?.[1];
    if (id && target) rels.set(id, target.replace(/^\/?xl\//, '').replace(/^\//, ''));
  }
  const sheets: { name: string; path: string }[] = [];
  for (const m of wb.matchAll(/<sheet\b[^>]*>/g)) {
    const name = unescapeXml(/name="([^"]*)"/.exec(m[0])?.[1] ?? '');
    const rid = /r:id="([^"]+)"/.exec(m[0])?.[1] ?? '';
    const target = rels.get(rid);
    if (target) sheets.push({ name, path: `xl/${target}` });
  }
  if (!sheets.length) throw bad('The workbook has no sheets');
  const sheet = (sheetName && sheets.find((s) => s.name === sheetName)) || sheets[0];

  const shared: string[] = [];
  for (const m of text('xl/sharedStrings.xml').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    shared.push(unescapeXml([...m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')));
  }
  // which cell styles are dates
  const styles = text('xl/styles.xml');
  const customDate = new Set<number>();
  for (const m of styles.matchAll(/<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)) {
    if (/[dmyh]/i.test(m[2].replace(/\[[^\]]*\]|"[^"]*"/g, ''))) customDate.add(Number(m[1]));
  }
  const dateStyle: boolean[] = [];
  const xfs = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(styles)?.[1] ?? '';
  for (const m of xfs.matchAll(/<xf\b[^>]*>/g)) {
    const id = Number(/numFmtId="(\d+)"/.exec(m[0])?.[1] ?? 0);
    dateStyle.push((id >= 14 && id <= 22) || (id >= 45 && id <= 47) || customDate.has(id));
  }

  const grid: string[][] = [];
  const xml = text(sheet.path);
  for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = [];
    let next = 0;
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1], inner = cm[2] ?? '';
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs)?.[1];
      const idx = ref ? colIndex(ref) : next;
      next = idx + 1;
      if (idx > 2000) continue;
      const t = /\bt="([^"]+)"/.exec(attrs)?.[1];
      const s = Number(/\bs="(\d+)"/.exec(attrs)?.[1] ?? -1);
      const v = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(inner)?.[1];
      let val = '';
      if (t === 's') val = shared[Number(v)] ?? '';
      else if (t === 'inlineStr') val = unescapeXml([...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((x) => x[1]).join(''));
      else if (t === 'b') val = v === '1' ? 'TRUE' : 'FALSE';
      else if (v != null) {
        val = unescapeXml(v);
        if (t !== 'str' && t !== 'e' && s >= 0 && dateStyle[s] && /^\d+(\.\d+)?$/.test(val)) val = excelDate(Number(val));
        else if (t !== 'str' && /^-?\d+\.\d{10,}$/.test(val)) val = String(Number(Number(val).toPrecision(12)));
      }
      while (row.length < idx) row.push('');
      row[idx] = val;
    }
    if (row.some((c) => c.trim() !== '')) grid.push(row);
    if (grid.length > 200_000) throw bad('This sheet has more than 200,000 rows');
  }
  return { grid, sheets: sheets.map((s) => s.name) };
}

/** Write one or more sheets to an .xlsx file. Numbers stay numbers, everything else is text. */
export function writeXlsx(sheets: { name: string; headers: string[]; rows: unknown[][] }[]): Uint8Array {
  const sheetXml = (headers: string[], rows: unknown[][]) => {
    const cell = (v: unknown, r: number, c: number, header = false) => {
      const ref = `${colName(c)}${r}`;
      if (v == null || v === '') return '';
      if (typeof v === 'number' && Number.isFinite(v) && !header) return `<c r="${ref}"><v>${v}</v></c>`;
      const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
      return `<c r="${ref}" t="inlineStr"${header ? ' s="1"' : ''}><is><t xml:space="preserve">${escapeXml(s)}</t></is></c>`;
    };
    const lines = [`<row r="1">${headers.map((h, c) => cell(h, 1, c, true)).join('')}</row>`];
    rows.forEach((row, i) => lines.push(`<row r="${i + 2}">${row.map((v, c) => cell(v, i + 2, c)).join('')}</row>`));
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${lines.join('')}</sheetData></worksheet>`;
  };
  const names = sheets.map((s, i) => (s.name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || `Sheet${i + 1}`));
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((n, i) => `<sheet name="${escapeXml(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>`),
    'xl/_rels/workbook.xml.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    'xl/styles.xml': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>`),
  };
  sheets.forEach((s, i) => { files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s.headers, s.rows)); });
  return zipSync(files, { level: 6 });
}

/** Read an uploaded CSV, TSV or XLSX file into a table. */
export function readTabular(filename: string, data: Uint8Array, sheet?: string): Table & { sheets?: string[] } {
  const isZip = data.length > 3 && data[0] === 0x50 && data[1] === 0x4b;
  if (isZip || /\.xlsx$/i.test(filename)) {
    const { grid, sheets } = readXlsx(data, sheet);
    return { ...toTable(grid), sheets };
  }
  if (/\.xls$/i.test(filename)) throw bad('Old .xls files are not supported. Save the file as .xlsx or .csv');
  return toTable(parseDelimited(new TextDecoder('utf-8').decode(data)));
}

/**
 * Plate reader exports often hold a grid: a header row of 1..12 and rows labelled A..H.
 * Returns well and value pairs when the table looks like that, otherwise null.
 */
export function detectPlateGrid(grid: string[][]): { well: string; value: string }[] | null {
  for (let r = 0; r < Math.min(grid.length, 60); r++) {
    const row = grid[r];
    for (let c = 0; c < Math.min(row.length, 6); c++) {
      let n = 0;
      while (String(row[c + 1 + n] ?? '').trim() === String(n + 1)) n++;
      if (![3, 4, 6, 8, 12, 24].includes(n)) continue;
      const out: { well: string; value: string }[] = [];
      let k = 0;
      for (; k < 16; k++) {
        const line = grid[r + 1 + k];
        if (!line || String(line[c] ?? '').trim().toUpperCase() !== String.fromCharCode(65 + k)) break;
        for (let j = 0; j < n; j++) {
          const v = String(line[c + 1 + j] ?? '').trim();
          if (v !== '') out.push({ well: `${String.fromCharCode(65 + k)}${j + 1}`, value: v });
        }
      }
      if (k >= 2 && out.length) return out;
    }
  }
  return null;
}
