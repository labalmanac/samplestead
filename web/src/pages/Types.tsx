import { useState } from 'react';
import { useSession } from '../App';
import { api } from '../api';
import { Field, FieldDef, Loading, Modal, Page, SampleType, attempt, useLoad } from '../ui';
import { Icon } from '../brand/icons';

interface Row { key: string; title: string; kind: string; options: string; unit: string; required: boolean; existing: boolean }
const KINDS: [string, string][] = [['string', 'Text'], ['textarea', 'Long text'], ['number', 'Number'], ['integer', 'Whole number'], ['date', 'Date'], ['boolean', 'Yes or no'], ['enum', 'Choice from a list']];
const toKey = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'f_$1').slice(0, 40);

function TypeForm({ initial, onClose, onSaved }: { initial?: SampleType; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ name: initial?.name ?? '', prefix: initial?.prefix ?? '', description: initial?.description ?? '', is_inventory: !!initial?.is_inventory });
  const [rows, setRows] = useState<Row[]>(() => Object.entries(initial?.schema.properties ?? {}).map(([key, d]) => ({
    key, title: d.title ?? key, kind: d.enum ? 'enum' : d.format === 'date' ? 'date' : d.format === 'textarea' ? 'textarea' : d.type, options: d.enum?.join(', ') ?? '', unit: d.unit ?? '', required: !!initial?.schema.required.includes(key), existing: true,
  })));
  const set = (i: number, p: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const save = async () => {
    const properties: Record<string, FieldDef> = {};
    const required: string[] = [];
    for (const r of rows) {
      const key = r.existing ? r.key : toKey(r.title);
      if (!key) continue;
      const d: FieldDef = { type: r.kind === 'enum' || r.kind === 'date' || r.kind === 'textarea' ? 'string' : (r.kind as FieldDef['type']), title: r.title.trim() || key };
      if (r.kind === 'enum') d.enum = r.options.split(',').map((o) => o.trim()).filter(Boolean);
      if (r.kind === 'date') d.format = 'date';
      if (r.kind === 'textarea') d.format = 'textarea';
      if (r.unit.trim()) d.unit = r.unit.trim();
      properties[key] = d;
      if (r.required) required.push(key);
    }
    const body = { ...f, schema: { type: 'object', properties, required } };
    if (await attempt(() => (initial ? api.patch(`/types/${initial.id}`, body) : api.post('/types', body)), 'Saved')) onSaved();
  };
  return (
    <Modal wide title={initial ? `Edit ${initial.name}` : 'New sample type'} onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" disabled={!f.name.trim() || !f.prefix.trim()} onClick={() => void save()}>Save</button></>}>
      <div className="form-grid">
        <Field label="Name *"><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Code prefix *" hint={`Codes will look like ${(f.prefix || 'XX').toUpperCase()}-0001`}><input value={f.prefix} disabled={!!initial} maxLength={8} onChange={(e) => setF({ ...f, prefix: e.target.value.toUpperCase() })} /></Field>
        <Field label="Description" wide><input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
        <label className="check wide"><input type="checkbox" checked={f.is_inventory} onChange={(e) => setF({ ...f, is_inventory: e.target.checked })} />This is inventory: reagents or consumables with stock levels, lots and expiry dates</label>
      </div>
      <h3 style={{ marginTop: 18 }}>Fields</h3>
      <p className="muted small">Every sample already has a name, status, location, quantity, lot, expiry date and notes. Add what is special about this type.</p>
      <div className="table-wrap"><table>
        <thead><tr><th>Label</th><th>Kind</th><th>Choices or unit</th><th>Required</th><th /></tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={i}>
            <td><input value={r.title} aria-label="Field label" onChange={(e) => set(i, { title: e.target.value })} />{r.existing && <div className="muted small mono">{r.key}</div>}</td>
            <td><select value={r.kind} aria-label="Kind" disabled={r.existing} onChange={(e) => set(i, { kind: e.target.value })}>{KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></td>
            <td>{r.kind === 'enum' ? <input placeholder="human, mouse, rat" aria-label="Choices" value={r.options} onChange={(e) => set(i, { options: e.target.value })} style={{ width: '100%' }} /> : r.kind === 'number' || r.kind === 'integer' ? <input placeholder="unit, e.g. ng/µL" aria-label="Unit" value={r.unit} onChange={(e) => set(i, { unit: e.target.value })} /> : null}</td>
            <td><input type="checkbox" aria-label="Required" checked={r.required} onChange={(e) => set(i, { required: e.target.checked })} /></td>
            <td><button className="ghost sm" aria-label="Remove field" onClick={() => setRows(rows.filter((_, j) => j !== i))}><Icon name="close" /></button></td>
          </tr>
        ))}</tbody>
      </table></div>
      <button className="sm" style={{ marginTop: 8 }} onClick={() => setRows([...rows, { key: '', title: '', kind: 'string', options: '', unit: '', required: false, existing: false }])}>Add a field</button>
      {initial && <p className="muted small" style={{ marginTop: 10 }}>A field that already holds data cannot be removed, and its kind cannot change.</p>}
    </Modal>
  );
}

export function TypesPage() {
  const { me } = useSession();
  const types = useLoad<SampleType[]>(() => api.get('/types?archived=1'), []);
  const [form, setForm] = useState<{ initial?: SampleType } | null>(null);
  if (!types.data) return <Loading what={types} />;
  const admin = me.role === 'admin';
  return (
    <Page title="Sample types" sub="Each type has its own fields. Define the kinds of things your lab keeps." actions={admin ? <button className="primary" onClick={() => setForm({})}>New type</button> : undefined}>
      {!admin && <div className="notice" style={{ marginBottom: 12 }}>Only an admin can change sample types.</div>}
      <div className="card flush"><div className="table-wrap"><table>
        <thead><tr><th>Type</th><th>Prefix</th><th>Fields</th><th className="num">Samples</th><th /></tr></thead>
        <tbody>{types.data.map((t) => (
          <tr key={t.id} style={t.archived ? { opacity: 0.55 } : undefined}>
            <td><a href={`#/samples?type=${t.id}`}><b>{t.name}</b></a>{t.is_inventory ? <span className="badge plain" style={{ marginLeft: 6 }}>inventory</span> : null}{t.archived ? <span className="badge plain" style={{ marginLeft: 6 }}>archived</span> : null}<div className="muted small">{t.description}</div></td>
            <td className="mono">{t.prefix}</td>
            <td className="small">{Object.values(t.schema.properties).map((d) => d.title).join(', ') || <span className="muted">none</span>}</td>
            <td className="num">{t.sample_count}</td>
            <td className="right nowrap">{admin && <><button className="sm" onClick={() => setForm({ initial: t })}>Edit</button> <button className="sm ghost" onClick={async () => { await attempt(() => api.patch(`/types/${t.id}`, { archived: !t.archived }), t.archived ? 'Restored' : 'Archived'); types.reload(); }}>{t.archived ? 'Restore' : 'Archive'}</button></>}</td>
          </tr>
        ))}</tbody>
      </table></div></div>
      {form && <TypeForm initial={form.initial} onClose={() => setForm(null)} onSaved={() => { setForm(null); types.reload(); }} />}
    </Page>
  );
}
