import { ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { Icon } from './brand/icons';

/* ───────── routing (hash based, so the server needs no rewrite rules) ───────── */
export function useRoute(): { path: string[]; query: URLSearchParams } {
  const read = () => {
    const raw = window.location.hash.replace(/^#\/?/, '');
    const [p, q] = raw.split('?');
    return { path: p.split('/').filter(Boolean).map(decodeURIComponent), query: new URLSearchParams(q ?? '') };
  };
  const [r, setR] = useState(read);
  useEffect(() => { const on = () => setR(read()); window.addEventListener('hashchange', on); return () => window.removeEventListener('hashchange', on); }, []);
  return r;
}
export const go = (to: string) => { window.location.hash = to; };
export const href = {
  sample: (ref: string | number) => `#/samples/${encodeURIComponent(String(ref))}`,
  entry: (id: string | number) => `#/notebook/${id}`,
  protocol: (id: string | number) => `#/protocols/${id}`,
  result_set: (id: string | number) => `#/results/${id}`,
  location: (id: string | number) => `#/storage/${id}`,
  equipment: (id: string | number) => `#/equipment/${id}`,
  deviation: (id: string | number) => `#/deviations/${id}`,
  change: (id: string | number) => `#/changes/${id}`,
};

/* ───────── data loading ───────── */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | undefined; error: string | null; loading: boolean; reload: () => void; set: (v: T) => void } {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [n, setN] = useState(0);
  useEffect(() => {
    let dead = false;
    setLoading(true);
    fn().then((d) => { if (!dead) { setData(d); setError(null); } }).catch((e) => { if (!dead) setError(e.message ?? 'Could not load'); }).finally(() => { if (!dead) setLoading(false); });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n]);
  return { data, error, loading, reload: useCallback(() => setN((x) => x + 1), []), set: setData };
}
export function Loading({ what }: { what?: { loading: boolean; error: string | null } }) {
  if (what?.error) return <div className="notice error">{what.error}</div>;
  return <div className="empty"><span className="spinner" /> Loading</div>;
}

/* ───────── toasts ───────── */
type Toast = { id: number; text: string; error?: boolean };
let pushToast: (t: Omit<Toast, 'id'>) => void = () => undefined;
export const toast = (text: string) => pushToast({ text });
export const toastError = (e: unknown) => pushToast({ text: e instanceof Error ? e.message : String(e), error: true });
export function Toasts() {
  const [list, setList] = useState<Toast[]>([]);
  useEffect(() => {
    pushToast = (t) => {
      const id = Date.now() + Math.random();
      setList((l) => [...l, { ...t, id }]);
      setTimeout(() => setList((l) => l.filter((x) => x.id !== id)), t.error ? 7000 : 3500);
    };
  }, []);
  return <div className="toasts" role="status" aria-live="polite">{list.map((t) => <div key={t.id} className={`toast${t.error ? ' error' : ''}`}>{t.text}</div>)}</div>;
}
/** Run an action, show what went wrong if it fails. */
export async function attempt<T>(fn: () => Promise<T>, done?: string): Promise<T | undefined> {
  try { const r = await fn(); if (done) toast(done); return r; } catch (e) { toastError(e); return undefined; }
}

/* ───────── pieces ───────── */
export function Modal({ title, onClose, children, footer, wide }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', on);
    ref.current?.querySelector<HTMLElement>('input, select, textarea, button.primary')?.focus();
    return () => window.removeEventListener('keydown', on);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="modal-head"><h2 style={{ margin: 0 }} className="grow">{title}</h2><button className="ghost" onClick={onClose} aria-label="Close"><Icon name="close" /></button></div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}
export function Page({ title, sub, actions, children }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; children: ReactNode }) {
  return (
    <div>
      <div className="page-head"><div className="grow"><h1>{title}</h1>{sub && <div className="sub">{sub}</div>}</div><div className="row no-print">{actions}</div></div>
      {children}
    </div>
  );
}
export function Status({ value }: { value: string }) { return <span className={`badge ${value}`}>{value.replace(/_/g, ' ')}</span>; }
export function Field({ label, children, wide, hint }: { label: string; children: ReactNode; wide?: boolean; hint?: string }) {
  return <label className={`field${wide ? ' wide' : ''}`}><span>{label}</span>{children}{hint && <span className="muted" style={{ fontWeight: 400 }}>{hint}</span>}</label>;
}
export function Tabs<T extends string>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: [T, string][] }) {
  return <div className="tabs" role="tablist">{options.map(([v, label]) => <button key={v} role="tab" aria-selected={v === value} className={v === value ? 'on' : ''} onClick={() => onChange(v)}>{label}</button>)}</div>;
}

/* ───────── shared lab types ───────── */
export interface FieldDef { type: 'string' | 'number' | 'integer' | 'boolean'; title?: string; description?: string; enum?: string[]; format?: 'date' | 'textarea'; unit?: string }
export interface TypeSchema { type: 'object'; properties: Record<string, FieldDef>; required: string[] }
export interface SampleType { id: number; name: string; prefix: string; description: string; schema: TypeSchema; is_inventory: number; archived: number; sample_count: number }
export interface Loc { id: number; parent_id: number | null; name: string; kind: string; grid_rows: number | null; grid_cols: number | null; notes: string; archived: number; path: string; sample_count: number }
export interface Me { id: number; username: string; display_name: string; role: 'admin' | 'member'; has_password?: boolean }
export interface LlmState { configured: boolean; label: string | null; local: boolean; provider: string; replay?: boolean; examples?: string[] | null }

/** Inputs for a sample type's own fields, built from its schema. */
export function SchemaFields({ schema, value, onChange }: { schema: TypeSchema; value: Record<string, unknown>; onChange: (v: Record<string, unknown>) => void }) {
  const set = (k: string, v: unknown) => onChange({ ...value, [k]: v });
  return (
    <>
      {Object.entries(schema.properties).map(([k, d]) => {
        const label = `${d.title ?? k}${d.unit ? ` (${d.unit})` : ''}${schema.required.includes(k) ? ' *' : ''}`;
        const v = value[k];
        if (d.type === 'boolean') return <label key={k} className="check" style={{ alignSelf: 'end', paddingBottom: 6 }}><input type="checkbox" checked={!!v} onChange={(e) => set(k, e.target.checked)} />{d.title ?? k}</label>;
        if (d.enum) return <Field key={k} label={label}><select value={v == null ? '' : String(v)} onChange={(e) => set(k, e.target.value || null)}><option value="" />{d.enum.map((o) => <option key={o}>{o}</option>)}</select></Field>;
        if (d.type === 'number' || d.type === 'integer') return <Field key={k} label={label}><input type="number" step={d.type === 'integer' ? 1 : 'any'} value={v == null ? '' : String(v)} onChange={(e) => set(k, e.target.value === '' ? null : Number(e.target.value))} /></Field>;
        if (d.format === 'date') return <Field key={k} label={label}><input type="date" value={v == null ? '' : String(v)} onChange={(e) => set(k, e.target.value || null)} /></Field>;
        if (d.format === 'textarea') return <Field key={k} label={label} wide><textarea value={v == null ? '' : String(v)} onChange={(e) => set(k, e.target.value || null)} /></Field>;
        return <Field key={k} label={label}><input value={v == null ? '' : String(v)} onChange={(e) => set(k, e.target.value || null)} /></Field>;
      })}
    </>
  );
}

/** Pick a storage location and, for a box, one of its free slots. */
export function LocationPick({ locations, locationId, position, onChange }: { locations: Loc[]; locationId: number | null; position: string | null; onChange: (locationId: number | null, position: string | null) => void }) {
  const loc = locations.find((l) => l.id === locationId);
  const [free, setFree] = useState<string[]>([]);
  useEffect(() => { if (loc?.grid_rows) api.get<string[]>(`/locations/${loc.id}/free`).then(setFree).catch(() => setFree([])); else setFree([]); }, [loc?.id, loc?.grid_rows]);
  return (
    <>
      <Field label="Location">
        <select value={locationId ?? ''} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null, null)}>
          <option value="">Not in storage</option>
          {locations.filter((l) => !l.archived).map((l) => <option key={l.id} value={l.id}>{l.path}</option>)}
        </select>
      </Field>
      {loc?.grid_rows ? (
        <Field label="Slot" hint={`${free.length} free`}>
          <select value={position ?? ''} onChange={(e) => onChange(locationId, e.target.value || null)}>
            <option value="">No slot</option>
            {position && !free.includes(position) && <option>{position}</option>}
            {free.map((p) => <option key={p}>{p}</option>)}
          </select>
        </Field>
      ) : null}
    </>
  );
}

/** Find samples by typing. Used to link samples to an entry. */
export function SampleSearch({ onPick, exclude = [] }: { onPick: (s: { id: number; code: string; name: string }) => void; exclude?: number[] }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<{ id: number; code: string; name: string; type: string }[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) { setHits([]); return; }
    const t = setTimeout(() => api.get(`/samples?limit=8&q=${encodeURIComponent(q)}`).then((r) => setHits(r.rows)).catch(() => setHits([])), 180);
    return () => clearTimeout(t);
  }, [q]);
  return (
    <div className="topsearch">
      <input placeholder="Find a sample by code or name" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: '100%' }} />
      {hits.length > 0 && <div className="search-pop" style={{ right: 0 }}>{hits.filter((h) => !exclude.includes(h.id)).map((h) => <a key={h.id} href="#" onClick={(e) => { e.preventDefault(); onPick(h); setQ(''); setHits([]); }}><span className="code">{h.code}</span> {h.name} <span className="muted">{h.type}</span></a>)}</div>}
    </div>
  );
}
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
