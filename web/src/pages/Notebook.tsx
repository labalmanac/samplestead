import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { Markdown } from '../md';
import { useSession } from '../App';
import { Field, Loading, Modal, Page, SampleSearch, Status, Tabs, attempt, go, href, toast, toastError, today, useLoad } from '../ui';
import { HistoryList } from '../views/View';
import { Icon } from '../brand/icons';

const linkCode = (code: string) => href.sample(code);

export function Attachments({ ownerKind, ownerId, readOnly }: { ownerKind: 'entry' | 'sample' | 'result_set'; ownerId: number; readOnly?: boolean }) {
  const { me } = useSession();
  const list = useLoad<{ id: number; filename: string; mime: string; size: number; created_at: string; signatures: Signature[] }[]>(() => api.get(`/attachments?owner_kind=${ownerKind}&owner_id=${ownerId}`), [ownerKind, ownerId]);
  const input = useRef<HTMLInputElement>(null);
  const [signing, setSigning] = useState<{ id: number; filename: string } | null>(null);
  const size = (n: number) => (n > 1e6 ? `${(n / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1000))} kB`);
  const add = async (files: FileList | null) => {
    for (const f of Array.from(files ?? [])) await attempt(() => api.upload(`/attachments?owner_kind=${ownerKind}&owner_id=${ownerId}`, f), `${f.name} attached`);
    list.reload();
    if (input.current) input.current.value = '';
  };
  const sign = async (password: string, comment: string, meaning: string) => {
    if (!(await attempt(() => api.post(`/attachments/${signing!.id}/sign`, { password, comment, meaning }), 'File signed'))) return false;
    setSigning(null);
    list.reload();
    return true;
  };
  return (
    <div className="col" style={{ gap: 6 }}>
      {signing && <SignDialog title="Sign a file" action="Sign" what="file" name={me.display_name} meanings={[['review', 'Reviewer'], ['approval', 'Approver'], ['authorship', 'Author']]} lead={`You sign ${signing.filename} exactly as it is stored. A signature cannot be withdrawn.`} onClose={() => setSigning(null)} onSign={sign} />}
      {list.data?.length === 0 && <div className="muted">No files attached.</div>}
      {list.data?.map((a) => (
        <div key={a.id}>
          <div className="row">
            <a href={`/api/attachments/${a.id}`} target="_blank" rel="noreferrer">{a.filename}</a><span className="muted small">{size(a.size)} · {a.created_at.slice(0, 10)}</span>
            {a.mime.startsWith('image/') && a.mime !== 'image/svg+xml' && <img src={`/api/attachments/${a.id}`} alt={a.filename} style={{ maxHeight: 60, borderRadius: 'var(--radius-ctl)', border: '1px solid var(--border)' }} />}
            <span className="grow" /><button className="sm ghost no-print" aria-label={`Sign ${a.filename}`} onClick={() => setSigning({ id: a.id, filename: a.filename })}>Sign</button>
          </div>
          {a.signatures.map((g) => <div key={g.id} className="small"><b>{g.signer_name}</b> <span className="badge plain">{MEANING[g.meaning] ?? g.meaning}</span> <span className="muted nowrap">{signedAt(g.signed_at)}</span>{g.comment && <span className="muted"> {g.comment}</span>}</div>)}
        </div>
      ))}
      {!readOnly && <div><input ref={input} type="file" multiple aria-label="Attach files" onChange={(e) => void add(e.target.files)} /><div className="muted small">Up to 50 MB each. Files cannot be removed once attached, so the record stays complete.</div></div>}
    </div>
  );
}

interface Template { id: number; name: string; body_md: string }
export interface Signature { id: number; signer_id: number; signer_name: string; meaning: string; comment: string; signed_at: string; record_hash: string }

export const MEANING: Record<string, string> = { authorship: 'Author', responsibility: 'Responsible', review: 'Reviewer', approval: 'Approver' };
export const signedAt = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`;

/** Signing asks for the password again. The name, the time and the meaning are stored with the record. */
export function SignDialog({ title, lead, name, meaning, meanings, what = 'entry', action, onClose, onSign }: { title: string; lead: string; name: string; meaning?: string; meanings?: [string, string][]; what?: string; action: string; onClose: () => void; onSign: (password: string, comment: string, meaning: string) => Promise<boolean> }) {
  const [password, setPassword] = useState('');
  const [comment, setComment] = useState('');
  const [chosen, setChosen] = useState(meanings?.[0]?.[0] ?? '');
  const [busy, setBusy] = useState(false);
  const close = useCallback(onClose, []);
  const submit = async () => { setBusy(true); const ok = await onSign(password, comment, chosen); setBusy(false); if (!ok) setPassword(''); };
  return (
    <Modal title={title} onClose={close} footer={<><button onClick={close}>Cancel</button><button className="primary" disabled={!password || busy} onClick={() => void submit()}>{action}</button></>}>
      <p style={{ marginTop: 0 }}>{lead}</p>
      <p className="muted">Signing as <b>{name}</b>{meaning ? `, as ${meaning}` : ''}. Your name, the date and time, and what the signature means are stored with the {what} and shown with it.</p>
      <div className="col" style={{ gap: 10 }}>
        <Field label="Your password"><input type="password" autoComplete="current-password" value={password} onChange={(ev) => setPassword(ev.target.value)} onKeyDown={(ev) => { if (ev.key === 'Enter' && password && !busy) void submit(); }} /></Field>
        {meanings && <Field label="You sign as"><select value={chosen} onChange={(ev) => setChosen(ev.target.value)}>{meanings.map(([v, label]) => <option key={v} value={v}>{label}</option>)}</select></Field>}
        <Field label="Comment (optional)"><input value={comment} maxLength={2000} onChange={(ev) => setComment(ev.target.value)} /></Field>
      </div>
    </Modal>
  );
}

interface Instrument { id: number; code: string; name: string; status: string; calibration_due: string | null }
interface FilePreview { kind: string; reads: { label: string; wells: number }[]; meta: [string, string][]; analytes: string[]; row_count: number; with_sample: number; errors: string[] }

/** Take a file an instrument wrote into the entry: the raw file is attached, and its numbers become a result set. */
function InstrumentFileDialog({ entryId, instruments, onClose, onDone }: { entryId: number; instruments: Instrument[]; onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [layout, setLayout] = useState<File | null>(null);
  const [f, setF] = useState({ equipment_id: '', name: '', assay: '', analyte: '', unit: '' });
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const fields = (dry: boolean) => ({ file, layout, ...f, ...(dry ? { dry_run: '1' } : {}) });
  useEffect(() => {
    if (!file) { setPreview(null); return; }
    let dead = false;
    api.form<FilePreview>(`/entries/${entryId}/instrument-file`, fields(true)).then((p) => { if (!dead) setPreview(p); }).catch((e) => { if (!dead) { setPreview(null); toastError(e); } });
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, layout, f.analyte, entryId]);
  const close = useCallback(onClose, []);
  const run = async () => {
    setBusy(true);
    const r = await attempt(() => api.form(`/entries/${entryId}/instrument-file`, fields(false)));
    setBusy(false);
    if (r) { toast(`${r.result_set.row_count} values read into "${r.result_set.name}"`); onDone(); }
  };
  return (
    <Modal title="Add an instrument file" onClose={close} footer={<><button onClick={close}>Cancel</button><button className="primary" disabled={!file || !preview || preview.errors.length > 0 || busy} onClick={() => void run()}>Attach and read</button></>}>
      <p className="muted" style={{ marginTop: 0 }}>The file is attached to this entry as the instrument wrote it, and the numbers in it become a result set that points back at the entry, the file and the instrument. Plate reader exports with one or more plate grids are read as they are.</p>
      <div className="form-grid">
        <Field label="Instrument file *" wide><input type="file" accept=".csv,.tsv,.txt,.xlsx" onChange={(ev) => setFile(ev.target.files?.[0] ?? null)} /></Field>
        <Field label="Instrument"><select value={f.equipment_id} onChange={(ev) => setF({ ...f, equipment_id: ev.target.value })}><option value="">Not recorded</option>{instruments.map((x) => <option key={x.id} value={x.id} disabled={x.status !== 'in_service'}>{x.code} {x.name}</option>)}</select></Field>
        <Field label="Name of the result set"><input value={f.name} placeholder="The file name" onChange={(ev) => setF({ ...f, name: ev.target.value })} /></Field>
        <Field label="Assay"><input value={f.assay} onChange={(ev) => setF({ ...f, assay: ev.target.value })} /></Field>
        <Field label="What was measured" hint="Left empty, the label in the file is used"><input value={f.analyte} placeholder="Luminescence" onChange={(ev) => setF({ ...f, analyte: ev.target.value })} /></Field>
        <Field label="Unit"><input value={f.unit} placeholder="RLU" onChange={(ev) => setF({ ...f, unit: ev.target.value })} /></Field>
        <Field label="Plate layout (optional)" wide hint="A table with a well column and sample, compound or dose columns"><input type="file" accept=".csv,.tsv,.txt,.xlsx" onChange={(ev) => setLayout(ev.target.files?.[0] ?? null)} /></Field>
      </div>
      {preview && (
        <div className={`notice${preview.errors.length ? ' error' : ''}`} style={{ marginTop: 12 }}>
          {preview.errors.length ? preview.errors.slice(0, 5).join('. ') : <>
            <b>{preview.row_count} values</b> found{preview.kind === 'plate' ? ` in ${preview.reads.length} plate ${preview.reads.length === 1 ? 'read' : 'reads'}` : ' in a table'}: {preview.analytes.join(', ')}.
            {layout ? ` ${preview.with_sample} of them are matched to a sample.` : ''}
            {preview.meta.length > 0 && <div className="small muted">{preview.meta.slice(0, 6).map(([k, v]) => `${k}: ${v}`).join(' · ')}</div>}
          </>}
        </div>
      )}
    </Modal>
  );
}

export function NotebookPage() {
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  useEffect(() => { const t = setTimeout(() => setDq(q), 220); return () => clearTimeout(t); }, [q]);
  const list = useLoad<{ rows: any[]; total: number }>(() => api.get(`/entries?limit=200&q=${encodeURIComponent(dq)}`), [dq]);
  const [showTemplates, setShowTemplates] = useState(false);
  const templates = useLoad<Template[]>(() => api.get('/templates'), [showTemplates]);
  return (
    <Page title="Notebook" sub="Dated entries, linked to the samples and protocol they used. Lock an entry when it is finished." actions={<><button onClick={() => setShowTemplates(true)}>Templates</button><button className="primary" onClick={() => go('/notebook/new')}>New entry</button></>}>
      {showTemplates && (
        <Modal title="Entry templates" onClose={() => setShowTemplates(false)}>
          <p className="muted" style={{ marginTop: 0 }}>A template is a starting text for a new entry. To make one, open any entry and use "Save as template".</p>
          {templates.data?.length === 0 && <div className="muted">No templates yet.</div>}
          <div className="lines">{templates.data?.map((t) => (
            <div key={t.id} className="line"><b className="grow">{t.name}</b><a className="btn sm" href={`#/notebook/new?template=${t.id}`} onClick={() => setShowTemplates(false)}>Use</a>
              <button className="sm ghost" onClick={async () => { if (window.confirm(`Delete the template "${t.name}"? Entries written from it are not affected.`) && await attempt(() => api.del(`/templates/${t.id}`), 'Deleted')) templates.reload(); }}>Delete</button></div>
          ))}</div>
        </Modal>
      )}
      <div className="row" style={{ marginBottom: 12 }}><input type="search" placeholder="Search entries" aria-label="Search entries" value={q} onChange={(e) => setQ(e.target.value)} style={{ width: 280 }} /></div>
      <div className="card flush">
        {!list.data ? <Loading what={list} /> : list.data.rows.length === 0 ? <div className="empty">No entries yet.</div> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Date</th><th>Title</th><th>Author</th><th>Protocol</th><th className="num">Samples</th><th>Status</th></tr></thead>
            <tbody>{list.data.rows.map((e) => (
              <tr key={e.id}><td className="nowrap">{e.entry_date}</td><td><a href={href.entry(e.id)}><b>{e.title}</b></a><div className="muted small">{String(e.body_md).slice(0, 140)}</div></td><td className="nowrap">{e.author}</td><td>{e.protocol_name ?? ''}</td><td className="num">{e.sample_count || ''}</td><td><Status value={e.status} /></td></tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
    </Page>
  );
}

export function EntryPage({ id, sampleId, templateId }: { id: number | null; sampleId?: string | null; templateId?: string | null }) {
  const { me } = useSession();
  const templates = useLoad<Template[]>(() => (id ? Promise.resolve([]) : api.get('/templates')), [id]);
  const area = useRef<HTMLTextAreaElement>(null);
  const [signing, setSigning] = useState<'lock' | 'review' | null>(null);
  const entry = useLoad<any>(() => (id ? api.get(`/entries/${id}`) : Promise.resolve(null)), [id]);
  const protocols = useLoad<{ id: number; name: string; latest_version: number; latest_version_id: number; archived: number; latest_approved: number; approved_version_id: number | null; approved_version: number | null }[]>(() => api.get('/protocols'), []);
  const [f, setF] = useState<{ title: string; entry_date: string; body_md: string; protocol_version_id: number | null; samples: { id: number; code: string; name: string }[]; equipment: Instrument[] } | null>(null);
  const instruments = useLoad<Instrument[]>(() => api.get('/equipment'), []);
  const [instrumentFile, setInstrumentFile] = useState(false);
  const [mode, setMode] = useState<'write' | 'preview'>('write');
  const [tab, setTab] = useState<'files' | 'history'>('files');
  const [dirty, setDirty] = useState(false);
  const history = useLoad<any[]>(() => (id && tab === 'history' ? api.get(`/history/entry/${id}`) : Promise.resolve([])), [id, tab, entry.data?.updated_at]);
  useEffect(() => {
    if (id == null) {
      setF({ title: '', entry_date: today(), body_md: '', protocol_version_id: null, samples: [], equipment: [] });
      const ids = (sampleId ?? '').split(',').filter((x) => /^\d+$/.test(x));
      if (ids.length) api.get(`/samples?ids=${ids.join(',')}&limit=500&sort=code:asc`).then((r) => setF((x) => (x ? { ...x, samples: r.rows.map((s: any) => ({ id: s.id, code: s.code, name: s.name })) } : x))).catch(() => undefined);
      if (templateId) api.get<Template[]>('/templates').then((ts) => { const t = ts.find((x) => String(x.id) === templateId); if (t) setF((x) => (x ? { ...x, body_md: t.body_md, title: x.title || t.name } : x)); }).catch(() => undefined);
    } else if (entry.data) { const e = entry.data; setF({ title: e.title, entry_date: e.entry_date, body_md: e.body_md, protocol_version_id: e.protocol_version_id, samples: e.samples, equipment: e.equipment ?? [] }); setDirty(false); }
  }, [id, entry.data, sampleId, templateId]);
  useEffect(() => { const on = (e: BeforeUnloadEvent) => { if (dirty) e.preventDefault(); }; window.addEventListener('beforeunload', on); return () => window.removeEventListener('beforeunload', on); }, [dirty]);
  if (!f || (id && !entry.data)) return <Loading what={entry} />;
  const e = entry.data;
  const locked = e?.status === 'locked';
  const upd = (p: Partial<typeof f>) => { setF({ ...f, ...p }); setDirty(true); };
  const save = async () => {
    const body = { title: f.title, entry_date: f.entry_date, body_md: f.body_md, protocol_version_id: f.protocol_version_id, sample_ids: f.samples.map((s) => s.id), equipment_ids: f.equipment.map((x) => x.id) };
    const r = await attempt(() => (id ? api.patch(`/entries/${id}`, body) : api.post('/entries', body)), 'Saved');
    if (r) { setDirty(false); if (!id) go(`/notebook/${r.id}`); else entry.set(r); }
  };
  const lock = () => {
    if (dirty) { window.alert('Save your changes before locking.'); return; }
    setSigning('lock');
  };
  const sign = async (password: string, comment: string) => {
    const r = await attempt(() => api.post(`/entries/${id}/${signing}`, { password, comment }), signing === 'lock' ? 'Locked and signed' : 'Signed as reviewed');
    if (!r) return false;
    setSigning(null);
    entry.reload();
    return true;
  };
  const saveTemplate = async () => {
    const name = window.prompt('Name of the template. An existing template with this name is replaced.', f.title);
    if (name) await attempt(() => api.post('/templates', { name, body_md: f.body_md }), 'Template saved');
  };
  /** Pasted or dropped images are stored as attachments of the entry and shown inline. */
  const addImages = async (files: File[]) => {
    const images = files.filter((x) => /^image\/(png|jpeg|gif|webp)$/.test(x.type));
    if (!images.length) return;
    if (!f.title.trim()) { toastError(new Error('Give the entry a title first, so the image has an entry to belong to')); return; }
    const at = area.current?.selectionStart ?? f.body_md.length;
    try {
      let entryId = id;
      const fields = { title: f.title, entry_date: f.entry_date, protocol_version_id: f.protocol_version_id, sample_ids: f.samples.map((s) => s.id) };
      if (!entryId) entryId = (await api.post('/entries', { ...fields, body_md: f.body_md })).id as number;
      let insert = '';
      for (const img of images) {
        const named = img.name && img.name !== 'image.png' ? img : new File([img], `pasted-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${img.type.split('/')[1]}`, { type: img.type });
        const a = await api.upload(`/attachments?owner_kind=entry&owner_id=${entryId}`, named);
        insert += `\n![${named.name.replace(/[\[\]]/g, '')}](/api/attachments/${a.id})\n`;
      }
      const body_md = f.body_md.slice(0, at) + insert + f.body_md.slice(at);
      // saved straight away, so the entry never points at an image it does not hold
      const saved = await api.patch(`/entries/${entryId}`, { ...fields, body_md });
      toast(images.length === 1 ? 'Image added' : `${images.length} images added`);
      if (!id) go(`/notebook/${entryId}`); else { entry.set({ ...saved, reviews: e?.reviews ?? [] }); }
    } catch (err) { toastError(err); }
  };
  const reviews: { id: number; reviewer_id: number; reviewer_name: string; comment: string; created_at: string }[] = e?.reviews ?? [];
  const signatures: Signature[] = e?.signatures ?? [];
  // entries reviewed before signatures existed keep their review line
  const unsignedReviews = reviews.filter((r) => !signatures.some((s) => s.meaning === 'review' && s.signer_id === r.reviewer_id));
  const usedProtocol = e?.protocol;
  return (
    <Page title={id ? (locked ? e.title : 'Edit entry') : 'New entry'} sub={e ? <span className="row"><Status value={e.status} /><span>{e.author}</span>{locked && <span>locked {String(e.locked_at).slice(0, 10)}</span>}</span> : undefined}
      actions={locked ? <><button onClick={() => void saveTemplate()}>Save as template</button><button onClick={() => window.print()}>Print</button><a className="btn" href="#/notebook">Back to the notebook</a></> : <>
        {!id && templates.data && templates.data.length > 0 && (
          <select aria-label="Start from a template" value="" onChange={(ev) => { const t = templates.data!.find((x) => String(x.id) === ev.target.value); if (t && (!f.body_md.trim() || window.confirm('Replace what you have written with the template?'))) upd({ body_md: t.body_md, title: f.title || t.name }); }}>
            <option value="">Start from a template</option>{templates.data.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        )}
        {f.body_md.trim() && <button onClick={() => void saveTemplate()}>Save as template</button>}
        {id && <button onClick={() => window.print()}>Print</button>}
        {id && <a className="btn" href={`#/import/results?entry=${id}`}>Import results</a>}
        {id && !locked && <button disabled={dirty} title={dirty ? 'Save the entry first' : undefined} onClick={() => setInstrumentFile(true)}>Add instrument file</button>}
        {id && <button onClick={lock}>Lock</button>}
        <button className="primary" disabled={!f.title.trim()} onClick={() => void save()}>Save</button>
      </>}>
      {signing === 'lock' && <SignDialog title="Lock and sign" action="Lock and sign" name={me.display_name} meaning={e?.created_by === me.id ? 'its author' : 'the person responsible for closing it'} lead="A locked entry can never be edited again. It becomes the finished record, and locking it is your signature on it." onClose={() => setSigning(null)} onSign={sign} />}
      {signing === 'review' && <SignDialog title="Sign as reviewed" action="Sign as reviewed" name={me.display_name} meaning="its reviewer" lead="You sign that you have read this entry. A review cannot be withdrawn." onClose={() => setSigning(null)} onSign={sign} />}
      <div className="grid-2">
        <div className="col">
          <div className="card col">
            {locked ? <div className="muted">{e.entry_date}</div> : (
              <div className="form-grid">
                <Field label="Title *" wide><input value={f.title} onChange={(ev) => upd({ title: ev.target.value })} /></Field>
                <Field label="Date"><input type="date" value={f.entry_date} onChange={(ev) => upd({ entry_date: ev.target.value })} /></Field>
                <Field label="Protocol followed">
                  <select value={f.protocol_version_id ?? ''} onChange={(ev) => upd({ protocol_version_id: ev.target.value ? Number(ev.target.value) : null })}>
                    <option value="">None</option>
                    {usedProtocol && !protocols.data?.some((p) => p.latest_version_id === usedProtocol.id || (!p.latest_approved && p.approved_version_id === usedProtocol.id)) && <option value={usedProtocol.id}>{usedProtocol.name ?? 'Protocol'} (version {usedProtocol.version})</option>}
                    {protocols.data?.filter((p) => !p.archived).flatMap((p) => [
                      <option key={p.id} value={p.latest_version_id}>{p.name} (version {p.latest_version}{p.latest_approved ? ', approved' : ', not approved'})</option>,
                      ...(!p.latest_approved && p.approved_version_id ? [<option key={`a${p.id}`} value={p.approved_version_id}>{p.name} (version {p.approved_version}, approved)</option>] : []),
                    ])}
                  </select>
                </Field>
              </div>
            )}
            {locked ? <Markdown text={e.body_md} linkCodes={linkCode} /> : (
              <div>
                <Tabs value={mode} onChange={setMode} options={[['write', 'Write'], ['preview', 'Preview']]} />
                {mode === 'write'
                  ? <textarea ref={area} style={{ minHeight: 320, fontFamily: 'var(--mono)', fontSize: 13 }} placeholder="What you did, what you saw. Markdown works: # headings, lists, tables, **bold**. Sample codes such as CL-0001 become links. Paste or drop an image to put it in the text." value={f.body_md} onChange={(ev) => upd({ body_md: ev.target.value })}
                      onPaste={(ev) => { const files = Array.from(ev.clipboardData.files); if (files.some((x) => x.type.startsWith('image/'))) { ev.preventDefault(); void addImages(files); } }}
                      onDragOver={(ev) => { if (ev.dataTransfer.types.includes('Files')) ev.preventDefault(); }}
                      onDrop={(ev) => { const files = Array.from(ev.dataTransfer.files); if (files.length) { ev.preventDefault(); void addImages(files); } }} />
                  : <Markdown text={f.body_md || '*Nothing written yet.*'} linkCodes={linkCode} />}
              </div>
            )}
          </div>
          {locked && (
            <div className="card col" style={{ gap: 8 }}>
              <h2 style={{ margin: 0 }}>Signatures</h2>
              {signatures.length === 0 && unsignedReviews.length === 0 && <div className="muted">This entry was locked before signatures were kept, so it carries none.</div>}
              {signatures.map((s) => <div key={s.id} className="signed"><b>{s.signer_name}</b> <span className="badge plain">{MEANING[s.meaning] ?? s.meaning}</span> <span className="muted nowrap">{signedAt(s.signed_at)}</span>{s.comment && <div className="muted">{s.comment}</div>}</div>)}
              {unsignedReviews.map((r) => <div key={`r${r.id}`}><b>{r.reviewer_name}</b> signed as reviewed on {r.created_at.slice(0, 10)}{r.comment && <div className="muted">{r.comment}</div>}</div>)}
              {reviews.length === 0 && <div className="muted">Not reviewed yet. A second person can sign here that they have read this entry.</div>}
              {e.created_by !== me.id && !reviews.some((r) => r.reviewer_id === me.id) && (
                <div className="row no-print"><button className="primary" onClick={() => setSigning('review')}>Sign as reviewed</button></div>
              )}
              <div className="print-only signature">Entry {e.id} &nbsp; Author: {e.author} &nbsp; Locked: {signedAt(String(e.locked_at))}{signatures.length > 0 && <> &nbsp; Record fingerprint: {signatures[0]!.record_hash.slice(0, 16)}</>}</div>
            </div>
          )}
          {id && (
            <div className="card no-print">
              <Tabs value={tab} onChange={setTab} options={[['files', 'Files'], ['history', 'History']]} />
              {tab === 'files' ? <Attachments ownerKind="entry" ownerId={id} readOnly={locked} /> : history.data ? <HistoryList rows={history.data} /> : <Loading what={history} />}
            </div>
          )}
        </div>
        <div className="col">
          <div className="card col" style={{ gap: 8 }}>
            <h2 style={{ margin: 0 }}>Samples used</h2>
            {f.samples.length === 0 && <div className="muted">None linked.</div>}
            {f.samples.map((s) => <div key={s.id} className="row"><a className="code" href={href.sample(s.code)}>{s.code}</a><span className="grow">{s.name}</span>{!locked && <button className="ghost sm" aria-label={`Remove ${s.code}`} onClick={() => upd({ samples: f.samples.filter((x) => x.id !== s.id) })}><Icon name="close" /></button>}</div>)}
            {!locked && <SampleSearch exclude={f.samples.map((s) => s.id)} onPick={(s) => upd({ samples: [...f.samples, s] })} />}
          </div>
          <div className="card col" style={{ gap: 8 }}>
            <h2 style={{ margin: 0 }}>Equipment used</h2>
            {f.equipment.length === 0 && <div className="muted">None named.</div>}
            {f.equipment.map((x) => <div key={x.id} className="row"><a className="code" href={href.equipment(x.id)}>{x.code}</a><span className="grow">{x.name}</span>{x.calibration_due && x.calibration_due < f.entry_date && <span className="badge expired">calibration overdue</span>}{!locked && <button className="ghost sm" aria-label={`Remove ${x.code}`} onClick={() => upd({ equipment: f.equipment.filter((y) => y.id !== x.id) })}><Icon name="close" /></button>}</div>)}
            {!locked && (
              <select aria-label="Add equipment" value="" onChange={(ev) => { const x = instruments.data?.find((y) => String(y.id) === ev.target.value); if (x) upd({ equipment: [...f.equipment, x] }); }}>
                <option value="">Add equipment</option>
                {instruments.data?.filter((x) => !f.equipment.some((y) => y.id === x.id)).map((x) => <option key={x.id} value={x.id} disabled={x.status !== 'in_service'}>{x.code} {x.name}{x.status !== 'in_service' ? ' (out of service)' : ''}</option>)}
              </select>
            )}
          </div>
          {instrumentFile && id && <InstrumentFileDialog entryId={id} instruments={instruments.data ?? []} onClose={() => setInstrumentFile(false)} onDone={() => { setInstrumentFile(false); entry.reload(); }} />}
          {usedProtocol && (
            <div className="card">
              <h2>Protocol: <a href={href.protocol(usedProtocol.protocol_id)}>{usedProtocol.name ?? 'open'}</a></h2>
              <div className="muted small" style={{ marginBottom: 6 }}>Version {usedProtocol.version}, exactly as it was when this entry used it.</div>
              <Markdown text={usedProtocol.body_md} />
            </div>
          )}
          {e?.result_sets?.length > 0 && <div className="card"><h2>Results</h2>{e.result_sets.map((r: any) => <div key={r.id}><a href={href.result_set(r.id)}>{r.name}</a> <span className="muted small">{r.assay}</span></div>)}</div>}
        </div>
      </div>
    </Page>
  );
}
