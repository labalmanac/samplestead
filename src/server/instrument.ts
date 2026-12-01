import { Ctx, audit } from './audit.js';
import { bad, get, notFound, run, tx } from './db.js';
import { checkEquipmentForEntry } from './equipment.js';
import { ResultMapping, applyResultImport, buildResultRows, suggestResultMapping } from './importers.js';
import { addAttachment, getEntry } from './notebook.js';
import { Table, parseDelimited, readTabular, readXlsx, toTable } from './tabular.js';

/**
 * Instrument files on notebook entries.
 *
 * A file that an instrument wrote, such as a plate reader export, is taken into an entry in one step:
 * the raw file is attached to the entry, unchanged and stored under its SHA-256, and the numbers in it
 * become a result set that points back at the entry, at the file and at the instrument that made it.
 *
 * Plate reader exports differ by vendor, but nearly all of them hold one or more plate grids (a header
 * row 1 to 12 or 24, then rows A, B, C) with free lines of settings around them. Every grid in the file
 * is read, each under the label printed above it. A file without a grid is read as a table with a well
 * or sample column.
 */

export interface PlateRead { label: string; wells: { well: string; value: string }[] }
export interface InstrumentFile {
  kind: 'plate' | 'table';
  /** one per grid found in a plate file */
  reads: PlateRead[];
  /** settings lines such as "Wavelength: 450 nm", in file order */
  meta: [string, string][];
  /** the numbers as one table, a row per well or per line */
  table: Table;
  mapping: ResultMapping;
}

const COLS = [3, 4, 6, 8, 12, 24];
const cell = (row: string[] | undefined, i: number) => String(row?.[i] ?? '').trim();

/** Find every plate grid in a sheet, top to bottom. */
export function detectPlateGrids(grid: string[][]): (PlateRead & { row: number; end: number })[] {
  const found: (PlateRead & { row: number; end: number })[] = [];
  for (let r = 0; r < Math.min(grid.length, 5000); r++) {
    const row = grid[r] ?? [];
    for (let c = 0; c < Math.min(row.length, 6); c++) {
      let n = 0;
      while (cell(row, c + 1 + n) === String(n + 1)) n++;
      if (!COLS.includes(n)) continue;
      const wells: PlateRead['wells'] = [];
      let k = 0;
      for (; k < 16; k++) {
        const line = grid[r + 1 + k];
        if (!line || cell(line, c).toUpperCase() !== String.fromCharCode(65 + k)) break;
        for (let j = 0; j < n; j++) { const v = cell(line, c + 1 + j); if (v !== '') wells.push({ well: `${String.fromCharCode(65 + k)}${j + 1}`, value: v }); }
      }
      if (k < 2 || !wells.length) continue;
      // the label is the nearest line of text above the grid, or the cell in its top-left corner
      let label = cell(row, c);
      for (let up = r - 1; !label && up >= Math.max(0, r - 3, found.length ? found[found.length - 1]!.end : 0); up--) {
        const words = (grid[up] ?? []).map((x) => String(x ?? '').trim()).filter(Boolean);
        if (words.length && words.length <= 3 && !/^-?\d+([.,]\d+)?$/.test(words[0]!)) label = words.join(' ').replace(/[:\s]+$/, '');
      }
      found.push({ label: label.slice(0, 80), wells, row: r, end: r + 1 + k });
      r += k;
      break;
    }
  }
  const seen = new Map<string, number>();
  for (const [i, f] of found.entries()) {
    if (!f.label) f.label = found.length === 1 ? 'Signal' : `Read ${i + 1}`;
    const n = (seen.get(f.label) ?? 0) + 1;
    seen.set(f.label, n);
    if (n > 1) f.label = `${f.label} (${n})`;
  }
  return found;
}

/** Settings lines outside the grids: "Key: value" in one cell, or a key cell followed by a value cell. */
function readMeta(grid: string[][], grids: { row: number; end: number }[]): [string, string][] {
  const out: [string, string][] = [];
  const inGrid = (r: number) => grids.some((g) => r >= g.row && r < g.end);
  for (let r = 0; r < Math.min(grid.length, 400) && out.length < 40; r++) {
    if (inGrid(r)) continue;
    const words = (grid[r] ?? []).map((x) => String(x ?? '').trim()).filter(Boolean);
    if (!words.length || words.length > 2) continue;
    const m = words.length === 1 ? /^([^:]{2,40}):\s*(.+)$/.exec(words[0]!) : null;
    const pair: [string, string] | null = m ? [m[1]!.trim(), m[2]!.trim()] : words.length === 2 && /^[A-Za-z][^:]{1,40}:?$/.test(words[0]!) ? [words[0]!.replace(/:$/, '').trim(), words[1]!] : null;
    if (pair) out.push([pair[0].slice(0, 60), pair[1].slice(0, 200)]);
  }
  return out;
}

export function parseInstrumentFile(filename: string, bytes: Uint8Array, opts: { analyte?: string; unit?: string } = {}): InstrumentFile {
  const isXlsx = (bytes[0] === 0x50 && bytes[1] === 0x4b) || /\.xlsx$/i.test(filename);
  const grid = isXlsx ? readXlsx(bytes).grid : parseDelimited(new TextDecoder().decode(bytes).replace(/^﻿/, ''));
  const grids = detectPlateGrids(grid);
  const unit = opts.unit?.trim() || null;
  if (grids.length) {
    // one analyte per grid: a single read takes the name the person gave, several keep the labels from the file
    const names = grids.map((g) => (grids.length === 1 ? opts.analyte?.trim() || g.label : opts.analyte?.trim() ? `${opts.analyte.trim()} ${g.label}` : g.label));
    const wells = [...new Set(grids.flatMap((g) => g.wells.map((w) => w.well)))];
    const byRead = grids.map((g) => new Map(g.wells.map((w) => [w.well, w.value])));
    const table: Table = { headers: ['Well', ...names], rows: wells.map((w) => [w, ...byRead.map((m) => m.get(w) ?? '')]) };
    return { kind: 'plate', reads: grids.map(({ label, wells: ws }) => ({ label, wells: ws })), meta: readMeta(grid, grids), table, mapping: { well: 'Well', values: names.map((n) => ({ column: n, analyte: n, unit })) } };
  }
  const table = isXlsx ? toTable(grid) : readTabular(filename, bytes);
  const mapping = suggestResultMapping(table);
  if (!table.headers.length || !table.rows.length) throw bad('The file is empty');
  if (!mapping.values.length || (!mapping.well && !mapping.sample)) throw bad('No plate grid and no table with a well or sample column was found in this file. Use Import, Results to map its columns by hand');
  if (unit) mapping.values = mapping.values.map((v) => ({ ...v, unit: v.unit ?? unit }));
  return { kind: 'table', reads: [], meta: [], table, mapping };
}

export interface InstrumentImportInput {
  filename: string; mime: string; bytes: Buffer;
  equipment_id?: number | null; name?: string; assay?: string; analyte?: string; unit?: string; run_date?: string | null;
  /** an optional plate layout: well, sample, compound, dose */
  layout?: { filename: string; bytes: Buffer } | null;
}
/** What an import would do, without doing it. */
export function previewInstrumentFile(input: InstrumentImportInput) {
  const f = parseInstrumentFile(input.filename, input.bytes, input);
  const layout = input.layout ? readTabular(input.layout.filename, input.layout.bytes) : null;
  const { rows, errors } = buildResultRows({ table: f.table, mapping: f.mapping, layout, meta: { name: 'preview' } });
  return {
    kind: f.kind, reads: f.reads.map((r) => ({ label: r.label, wells: r.wells.length })), meta: f.meta, analytes: f.mapping.values.map((v) => v.analyte),
    row_count: rows.length, with_sample: rows.filter((r) => r.sample_code).length, with_compound: rows.filter((r) => r.compound).length, errors, preview: rows.slice(0, 8),
  };
}
/** Attach an instrument file to a draft entry and turn its numbers into a result set. All or nothing. */
export function importInstrumentFile(ctx: Ctx, entryId: number, input: InstrumentImportInput) {
  const f = parseInstrumentFile(input.filename, input.bytes, input);
  const layout = input.layout ? readTabular(input.layout.filename, input.layout.bytes) : null;
  return tx(ctx.db, () => {
    const entry = getEntry(ctx.db, entryId);
    if (entry.status === 'locked') throw bad('This entry is locked and can no longer be edited');
    const eq = input.equipment_id == null ? null : get<{ id: number; code: string; name: string }>(ctx.db, 'SELECT id, code, name FROM equipment WHERE id = ?', input.equipment_id);
    if (input.equipment_id != null && !eq) throw notFound('Equipment');
    if (eq) checkEquipmentForEntry(ctx.db, [eq.id], input.run_date || entry.entry_date);
    const file = addAttachment(ctx, 'entry', entryId, input.filename, input.mime, input.bytes);
    const notes = [eq ? `Instrument: ${eq.code} ${eq.name}` : '', ...f.meta.map(([k, v]) => `${k}: ${v}`)].filter(Boolean).join('\n');
    const rs = applyResultImport(ctx, {
      table: f.table, mapping: f.mapping, layout,
      meta: { name: input.name?.trim() || file.filename, assay: input.assay?.trim() ?? '', run_date: input.run_date || entry.entry_date, entry_id: entryId, source_attachment_id: file.id, notes },
    });
    if (eq) {
      run(ctx.db, 'UPDATE result_set SET equipment_id = ? WHERE id = ?', eq.id, rs.id);
      run(ctx.db, 'INSERT OR IGNORE INTO entry_equipment (entry_id, equipment_id) VALUES (?,?)', entryId, eq.id);
    }
    audit(ctx, 'instrument_file', 'entry', entryId, null, { attachment_id: file.id, sha256: file.sha256, result_set_id: rs.id, rows: rs.row_count, reads: f.reads.map((r) => r.label), equipment: eq?.code ?? null });
    return { attachment: file, result_set: { ...rs, equipment_id: eq?.id ?? null }, reads: f.reads.map((r) => ({ label: r.label, wells: r.wells.length })), meta: f.meta, entry: getEntry(ctx.db, entryId) };
  });
}
