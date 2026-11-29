import { useState } from 'react';
import { useSession } from '../App';
import { api } from '../api';
import { Field, Loc, Page, SampleType, Tabs, attempt, go, today, toastError, useLoad } from '../ui';

interface Upload { upload_id: string; filename: string; headers: string[]; row_count: number; preview: string[][]; sheets?: string[]; is_plate_grid: boolean }
const TARGETS: [string, string][] = [['name', 'Name'], ['code', 'Code (existing identifier)'], ['parent_code', 'Parent sample code'], ['location', 'Location'], ['position', 'Slot in box'], ['quantity', 'Quantity'], ['unit', 'Unit'], ['lot', 'Lot'], ['expires_on', 'Expiry date'], ['status', 'Status'], ['notes', 'Notes']];

function FileDrop({ onFile, label }: { onFile: (f: File) => void; label: string }) {
  const [over, setOver] = useState(false);
  return (
    <label className="card empty" style={{ display: 'block', borderStyle: 'dashed', cursor: 'pointer', background: over ? 'var(--accent-soft)' : undefined }}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) onFile(f); }}>
      <input type="file" accept=".csv,.tsv,.txt,.xlsx" style={{ position: 'absolute', opacity: 0, width: 1, height: 1 }} onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); e.target.value = ''; }} />
      <b>{label}</b><div>Drop a CSV, TSV or Excel file here, or click to choose one.</div>
    </label>
  );
}
function Preview({ up }: { up: Upload }) {
  return (
    <div className="card flush">
      <div className="card-head"><h3 className="grow">{up.filename}</h3><span className="muted small">{up.row_count} rows, {up.headers.length} columns</span></div>
      <div className="table-wrap" style={{ maxHeight: 220 }}><table><thead><tr>{up.headers.map((h, i) => <th key={i}>{h}</th>)}</tr></thead><tbody>{up.preview.slice(0, 6).map((r, i) => <tr key={i}>{up.headers.map((_, j) => <td key={j}>{r[j]}</td>)}</tr>)}</tbody></table></div>
    </div>
  );
}

function SampleImport() {
  const { llm, me } = useSession();
  const types = useLoad<SampleType[]>(() => api.get('/types'), []);
  const locations = useLoad<Loc[]>(() => api.get('/locations'), []);
  const [up, setUp] = useState<Upload | null>(null);
  const [typeId, setTypeId] = useState<number | 'new'>('new');
  const [newType, setNewType] = useState<any>(null);
  const [mapping, setMapping] = useState<Record<string, string | null>>({});
  const [notes, setNotes] = useState<string[]>([]);
  const [defLoc, setDefLoc] = useState<number | null>(null);
  const [plan, setPlan] = useState<any>(null);
  const [busy, setBusy] = useState('');
  const [done, setDone] = useState<{ created: number; type_id: number } | null>(null);

  const applySuggestion = (s: any) => { setTypeId(s.type_id ?? 'new'); setNewType(s.new_type ?? newType); setMapping(s.mapping); setNotes(s.notes ?? []); setPlan(null); };
  const suggest = async (id: string, useModel: boolean) => { setBusy(useModel ? 'model' : 'rules'); try { applySuggestion(await api.post('/import/samples/suggest', { upload_id: id, use_model: useModel })); } catch (e) { toastError(e); } setBusy(''); };
  const onFile = async (f: File) => { setDone(null); setPlan(null); const u = await attempt(() => api.upload<Upload>('/import/upload', f)); if (u) { setUp(u); void suggest(u.upload_id, false); } };
  const body = () => ({ upload_id: up!.upload_id, mapping, default_location_id: defLoc, ...(typeId === 'new' ? { new_type: newType } : { type_id: typeId }) });
  const check = async () => { setBusy('check'); const p = await attempt(() => api.post('/import/samples/plan', body())); setPlan(p ?? null); setBusy(''); };
  const run = async () => { setBusy('apply'); const r = await attempt(() => api.post('/import/samples/apply', body())); setBusy(''); if (r) { setDone(r); setUp(null); setPlan(null); } };

  const type = typeId === 'new' ? null : types.data?.find((t) => t.id === typeId);
  const fieldOptions: [string, string][] = Object.entries((type?.schema ?? newType?.schema)?.properties ?? {}).map(([k, d]: [string, any]) => [`field:${k}`, d.title ?? k]);
  const changeTypeChoice = (v: string) => {
    const next = v === 'new' ? 'new' : Number(v);
    setTypeId(next); setPlan(null);
    // field mappings belong to a type, so they are dropped when the type changes
    const keys = new Set(Object.keys((next === 'new' ? newType?.schema : types.data?.find((t) => t.id === next)?.schema)?.properties ?? {}));
    setMapping(Object.fromEntries(Object.entries(mapping).map(([h, t]) => [h, t?.startsWith('field:') && !keys.has(t.slice(6)) ? null : t])));
  };

  if (done) return <div className="card col"><div className="notice success">{done.created} sample{done.created === 1 ? '' : 's'} imported.</div><div className="row"><a className="btn primary" href={`#/samples?type=${done.type_id}`}>See them</a><button onClick={() => setDone(null)}>Import another file</button></div></div>;
  if (!up) return (
    <div className="col">
      <FileDrop onFile={(f) => void onFile(f)} label="Bring in a sample list" />
      <div className="muted">The first row must hold the column names. Nothing is saved until you have checked the result, and an import either goes in completely or not at all.</div>
    </div>
  );
  return (
    <div className="col gap-lg">
      <Preview up={up} />
      <div className="card col">
        <div className="row"><h2 className="grow" style={{ margin: 0 }}>1. What are these?</h2>
          {llm.configured && <button disabled={!!busy} onClick={() => void suggest(up.upload_id, true)}>{busy === 'model' ? <><span className="spinner" /> Asking</> : 'Ask the assistant to map the columns'}</button>}
        </div>
        {notes.map((n, i) => <div key={i} className="notice">{n}</div>)}
        <div className="form-grid">
          <Field label="Sample type"><select value={typeId} onChange={(e) => changeTypeChoice(e.target.value)}>{types.data?.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}{newType && <option value="new">A new type</option>}</select></Field>
          {typeId === 'new' && newType && <>
            <Field label="Name of the new type"><input value={newType.name} onChange={(e) => { setNewType({ ...newType, name: e.target.value }); setPlan(null); }} /></Field>
            <Field label="Code prefix"><input value={newType.prefix} maxLength={8} onChange={(e) => { setNewType({ ...newType, prefix: e.target.value.toUpperCase() }); setPlan(null); }} /></Field>
            <label className="check" style={{ alignSelf: 'end', paddingBottom: 6 }}><input type="checkbox" checked={!!newType.is_inventory} onChange={(e) => setNewType({ ...newType, is_inventory: e.target.checked })} />Inventory (stock and expiry)</label>
          </>}
          <Field label="Put rows without a location in"><select value={defLoc ?? ''} onChange={(e) => { setDefLoc(e.target.value ? Number(e.target.value) : null); setPlan(null); }}><option value="">Nowhere yet</option>{locations.data?.map((l) => <option key={l.id} value={l.id}>{l.path}</option>)}</select></Field>
        </div>
        {typeId === 'new' && me.role !== 'admin' && <div className="notice warning">Only an admin can create a sample type. Choose an existing type, or ask an admin to run this import.</div>}
      </div>
      <div className="card flush">
        <div className="card-head"><h2>2. Which column is what?</h2></div>
        <div className="table-wrap"><table>
          <thead><tr><th>Column in the file</th><th>Example</th><th>Goes to</th></tr></thead>
          <tbody>{up.headers.map((h, i) => (
            <tr key={i}><td><b>{h}</b></td><td className="muted">{up.preview.map((r) => r[i]).filter(Boolean).slice(0, 2).join(', ').slice(0, 60)}</td>
              <td><select aria-label={`Target for ${h}`} value={mapping[h] ?? ''} onChange={(e) => { setMapping({ ...mapping, [h]: e.target.value || null }); setPlan(null); }}>
                <option value="">Skip this column</option>
                <optgroup label="Built in">{TARGETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</optgroup>
                {fieldOptions.length > 0 && <optgroup label={`Fields of ${type?.name ?? newType?.name ?? 'the type'}`}>{fieldOptions.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</optgroup>}
              </select></td></tr>
          ))}</tbody>
        </table></div>
      </div>
      <div className="card col">
        <div className="row"><h2 className="grow" style={{ margin: 0 }}>3. Check, then import</h2><button onClick={() => { setUp(null); setPlan(null); }}>Start over</button><button disabled={!!busy} onClick={() => void check()}>{busy === 'check' ? 'Checking' : 'Check the file'}</button><button className="primary" disabled={!!busy || !plan || plan.invalid > 0 || plan.problems.length > 0 || plan.valid === 0} onClick={() => void run()}>{plan?.valid ? `Import ${plan.valid} samples` : 'Import'}</button></div>
        {!plan && <div className="muted">Checking changes nothing. It shows exactly what would be imported and what is wrong.</div>}
        {plan && <>
          {plan.problems.map((p: string, i: number) => <div key={i} className="notice error">{p}</div>)}
          <div className={`notice ${plan.invalid || plan.problems.length ? 'warning' : 'success'}`}>{plan.valid} of {plan.total} rows are ready{plan.invalid ? `, ${plan.invalid} have problems. Fix the file or the mapping: nothing is imported until every row is clean.` : '.'}{plan.unmapped_columns?.length ? ` Skipped columns: ${plan.unmapped_columns.join(', ')}.` : ''}</div>
          {plan.rows.some((r: any) => r.errors.length || r.warnings.length) && (
            <div className="table-wrap" style={{ maxHeight: 300 }}><table><thead><tr><th>Row</th><th>Name</th><th>Problem</th></tr></thead>
              <tbody>{plan.rows.filter((r: any) => r.errors.length || r.warnings.length).map((r: any) => <tr key={r.row}><td>{r.row}</td><td>{r.input?.name ?? ''}</td><td>{r.errors.map((e: string, i: number) => <div key={i} style={{ color: 'var(--critical-text)' }}>{e}</div>)}{r.warnings.map((e: string, i: number) => <div key={i} className="muted">{e}</div>)}</td></tr>)}</tbody></table></div>
          )}
        </>}
      </div>
    </div>
  );
}

function ResultImport({ entryId }: { entryId: string | null }) {
  const [up, setUp] = useState<Upload | null>(null);
  const [sug, setSug] = useState<{ plate_grid: boolean; headers: string[]; row_count: number; preview: string[][] } | null>(null);
  const [m, setM] = useState<{ well: string | null; sample: string | null; compound: string | null; dose: string | null; replicate: string | null; dose_unit: string | null; values: { column: string; analyte: string; unit: string | null }[] }>({ well: null, sample: null, compound: null, dose: null, replicate: null, dose_unit: null, values: [] });
  const [layout, setLayout] = useState<Upload | null>(null);
  const [meta, setMeta] = useState({ name: '', assay: '', run_date: today(), notes: '', entry_id: entryId && /^\d+$/.test(entryId) ? Number(entryId) : null as number | null });
  const [check, setCheck] = useState<any>(null);
  const entries = useLoad<{ rows: { id: number; title: string; entry_date: string }[] }>(() => api.get('/entries?limit=100'), []);
  const onFile = async (f: File) => {
    const u = await attempt(() => api.upload<Upload>('/import/upload', f));
    if (!u) return;
    const s = await attempt(() => api.post('/import/results/suggest', { upload_id: u.upload_id }));
    if (!s) return;
    setUp(u); setSug(s); setCheck(null);
    setM({ well: s.mapping.well ?? null, sample: s.mapping.sample ?? null, compound: s.mapping.compound ?? null, dose: s.mapping.dose ?? null, replicate: s.mapping.replicate ?? null, dose_unit: s.mapping.dose_unit ?? null, values: s.mapping.values ?? [] });
    setMeta((x) => ({ ...x, name: x.name || f.name.replace(/\.[^.]+$/, '') }));
  };
  const body = (dry: boolean) => ({ upload_id: up!.upload_id, layout_upload_id: layout?.upload_id ?? null, mapping: m, meta, dry_run: dry });
  const run = async (dry: boolean) => {
    const r = await attempt(() => api.post('/import/results/apply', body(dry)));
    if (!r) return;
    if (dry) setCheck(r); else go(`/results/${r.id}`);
  };
  if (!up || !sug) return (
    <div className="col">
      <FileDrop onFile={(f) => void onFile(f)} label="Bring in measurements" />
      <div className="muted">Two shapes work: a table with one row per measurement (a well or a sample code, plus one or more number columns), or the raw grid a plate reader exports, with rows A to H and numbered columns. The original file is kept with the result set.</div>
    </div>
  );
  const pick = (label: string, key: 'well' | 'sample' | 'compound' | 'dose' | 'replicate') => (
    <Field label={label}><select value={m[key] ?? ''} onChange={(e) => { setM({ ...m, [key]: e.target.value || null }); setCheck(null); }}><option value="">Not in this file</option>{sug.headers.map((h) => <option key={h}>{h}</option>)}</select></Field>
  );
  const isValue = (h: string) => m.values.some((v) => v.column === h);
  return (
    <div className="col gap-lg">
      <div className="card flush">
        <div className="card-head"><h3 className="grow">{up.filename}</h3><span className="muted small">{sug.plate_grid ? `Plate grid, ${sug.row_count} wells` : `${sug.row_count} rows`}</span></div>
        <div className="table-wrap" style={{ maxHeight: 200 }}><table><thead><tr>{sug.headers.map((h) => <th key={h}>{h}</th>)}</tr></thead><tbody>{sug.preview.slice(0, 5).map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody></table></div>
      </div>
      <div className="card col">
        <h2 style={{ margin: 0 }}>1. About this run</h2>
        <div className="form-grid">
          <Field label="Name *"><input value={meta.name} onChange={(e) => setMeta({ ...meta, name: e.target.value })} /></Field>
          <Field label="Assay"><input value={meta.assay} placeholder="CellTiter-Glo, qPCR, BCA" onChange={(e) => setMeta({ ...meta, assay: e.target.value })} /></Field>
          <Field label="Run date"><input type="date" value={meta.run_date} onChange={(e) => setMeta({ ...meta, run_date: e.target.value })} /></Field>
          <Field label="Notebook entry"><select value={meta.entry_id ?? ''} onChange={(e) => setMeta({ ...meta, entry_id: e.target.value ? Number(e.target.value) : null })}><option value="">None</option>{entries.data?.rows.map((e) => <option key={e.id} value={e.id}>{e.entry_date} {e.title}</option>)}</select></Field>
          <Field label="Notes" wide><input value={meta.notes} onChange={(e) => setMeta({ ...meta, notes: e.target.value })} /></Field>
        </div>
      </div>
      <div className="card col">
        <h2 style={{ margin: 0 }}>2. Columns</h2>
        <div className="form-grid">
          {pick('Well', 'well')}{pick('Sample code', 'sample')}{pick('Compound', 'compound')}{pick('Dose', 'dose')}
          <Field label="Dose unit"><input value={m.dose_unit ?? ''} placeholder="µM" onChange={(e) => setM({ ...m, dose_unit: e.target.value || null })} /></Field>
          {pick('Replicate', 'replicate')}
        </div>
        <h3 style={{ marginBottom: 0 }}>Measurements</h3>
        {sug.headers.filter((h) => ![m.well, m.sample, m.compound, m.dose, m.replicate].includes(h)).map((h) => {
          const v = m.values.find((x) => x.column === h);
          return (
            <div key={h} className="row">
              <label className="check" style={{ minWidth: 200 }}><input type="checkbox" checked={isValue(h)} onChange={(e) => { setM({ ...m, values: e.target.checked ? [...m.values, { column: h, analyte: h, unit: null }] : m.values.filter((x) => x.column !== h) }); setCheck(null); }} />{h}</label>
              {v && <><input aria-label="Analyte name" placeholder="What was measured" value={v.analyte} onChange={(e) => setM({ ...m, values: m.values.map((x) => (x.column === h ? { ...x, analyte: e.target.value } : x)) })} /><input aria-label="Unit" placeholder="Unit" style={{ width: 90 }} value={v.unit ?? ''} onChange={(e) => setM({ ...m, values: m.values.map((x) => (x.column === h ? { ...x, unit: e.target.value || null } : x)) })} /></>}
            </div>
          );
        })}
        {m.well && !m.compound && !m.sample && (
          <div>
            <h3>Plate layout (optional)</h3>
            {layout ? <div className="row"><span>{layout.filename}, {layout.row_count} wells</span><button className="sm ghost" onClick={() => setLayout(null)}>Remove</button></div> : <FileDrop label="Add a layout file" onFile={async (f) => { const u = await attempt(() => api.upload<Upload>('/import/upload', f)); if (u) { setLayout(u); setCheck(null); } }} />}
            <div className="muted small">A table with a well column plus sample, compound, dose or replicate columns. It tells samplestead what was in each well.</div>
          </div>
        )}
      </div>
      <div className="card col">
        <div className="row"><h2 className="grow" style={{ margin: 0 }}>3. Check, then import</h2><button onClick={() => { setUp(null); setSug(null); setLayout(null); }}>Start over</button><button onClick={() => void run(true)}>Check the file</button><button className="primary" disabled={!check || check.errors.length > 0 || !meta.name.trim()} onClick={() => void run(false)}>Import {check?.row_count ?? ''} values</button></div>
        {check && <>
          {check.errors.map((e: string, i: number) => <div key={i} className="notice error">{e}</div>)}
          {check.errors.length === 0 && <div className="notice success">{check.row_count} values are ready. {check.with_sample} name a sample, {check.with_compound} name a compound.</div>}
        </>}
      </div>
    </div>
  );
}

export function ImportPage({ kind, entryId }: { kind: 'samples' | 'results'; entryId: string | null }) {
  return (
    <Page title="Import" sub="Move in from spreadsheets and instrument exports.">
      <Tabs value={kind} onChange={(v) => go(v === 'samples' ? '/import' : '/import/results')} options={[['samples', 'Samples'], ['results', 'Results']]} />
      {kind === 'samples' ? <SampleImport /> : <ResultImport entryId={entryId} />}
    </Page>
  );
}
