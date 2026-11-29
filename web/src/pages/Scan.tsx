import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { Loc, Modal, Field, Page, Status, attempt, go, href, toast, toastError, useLoad } from '../ui';
import { STATUSES } from './Samples';
import { Icon } from '../brand/icons';

interface Scanned { id: number; code: string; name: string; type: string; status: string; location_path: string; position: string | null }
const KEY = 'samplestead.scan';
const load = (): Scanned[] => { try { return JSON.parse(sessionStorage.getItem(KEY) ?? '[]'); } catch { return []; } };

/** A label holds the sample code. A code printed elsewhere may be a link to the sample page, so take the last part. */
export function codeFromScan(text: string): string {
  const t = text.trim();
  const m = /samples\/([^/?#\s]+)/.exec(t);
  return decodeURIComponent(m ? m[1] : t).toUpperCase();
}

function beep(ok: boolean) {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const a = new Ctx(); const o = a.createOscillator(); const g = a.createGain();
    o.frequency.value = ok ? 880 : 220; g.gain.value = 0.05; o.connect(g); g.connect(a.destination); o.start(); o.stop(a.currentTime + (ok ? 0.08 : 0.25));
    setTimeout(() => void a.close(), 400);
  } catch { /* no sound available */ }
}

function Camera({ onCode, onClose }: { onCode: (text: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let stream: MediaStream | null = null, timer = 0, last = '', lastAt = 0, dead = false;
    const Detector = (window as unknown as { BarcodeDetector?: new (o: { formats: string[] }) => { detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]> } }).BarcodeDetector;
    if (!Detector) { setError('This browser cannot read codes from the camera. Chrome and Edge can. A handheld scanner works in every browser: it types into the box above.'); return; }
    if (!navigator.mediaDevices?.getUserMedia) { setError('The camera is only available on this computer (localhost) or over HTTPS.'); return; }
    const det = new Detector({ formats: ['qr_code', 'code_128', 'code_39', 'data_matrix', 'ean_13'] });
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then((s) => {
      if (dead) { s.getTracks().forEach((t) => t.stop()); return; }
      stream = s;
      if (video.current) { video.current.srcObject = s; void video.current.play(); }
      timer = window.setInterval(async () => {
        if (!video.current || video.current.readyState < 2) return;
        try {
          const found = await det.detect(video.current);
          const v = found[0]?.rawValue;
          // the same code held in front of the camera counts once
          if (v && (v !== last || Date.now() - lastAt > 3000)) { last = v; lastAt = Date.now(); onCode(v); }
        } catch { /* a frame that cannot be read is skipped */ }
      }, 250);
    }).catch(() => setError('The camera could not be opened. Check that the browser is allowed to use it.'));
    return () => { dead = true; window.clearInterval(timer); stream?.getTracks().forEach((t) => t.stop()); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="card col" style={{ maxWidth: 420 }}>
      {error ? <div className="notice warning">{error}</div> : <video ref={video} muted playsInline style={{ width: '100%', borderRadius: 'var(--radius-ctl)', background: 'black', aspectRatio: '4 / 3' }} />}
      <div><button onClick={onClose}>Close the camera</button></div>
    </div>
  );
}

export function ScanPage() {
  const [list, setList] = useState<Scanned[]>(load);
  const [text, setText] = useState('');
  const [camera, setCamera] = useState(false);
  const [modal, setModal] = useState<'move' | 'status' | 'thaw' | null>(null);
  const [target, setTarget] = useState('');
  const [status, setStatus] = useState('in_use');
  const [note, setNote] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef(list);
  listRef.current = list;
  const locations = useLoad<Loc[]>(() => api.get('/locations'), []);
  useEffect(() => { sessionStorage.setItem(KEY, JSON.stringify(list)); }, [list]);
  useEffect(() => { if (!modal) input.current?.focus(); }, [modal]);

  const add = async (raw: string) => {
    // several codes can be pasted at once, one per line or separated by commas
    for (const part of raw.split(/[\n,;\t]+/).map(codeFromScan).filter(Boolean)) {
      if (listRef.current.some((s) => s.code === part)) { toast(`${part} is already on the list`); continue; }
      try {
        const s = await api.get(`/samples/code/${encodeURIComponent(part)}`);
        const row: Scanned = { id: s.id, code: s.code, name: s.name, type: s.type.name, status: s.status, location_path: s.location_path ?? '', position: s.position };
        if (!listRef.current.some((x) => x.id === row.id)) { listRef.current = [row, ...listRef.current]; setList(listRef.current); beep(true); }
      } catch { beep(false); toastError(new Error(`No sample has the code "${part}"`)); }
    }
  };
  const refresh = async () => {
    if (!listRef.current.length) return;
    const r = await api.get(`/samples?ids=${listRef.current.map((s) => s.id).join(',')}&limit=500`);
    const by = new Map<number, any>(r.rows.map((x: any) => [x.id, x]));
    setList(listRef.current.map((s) => { const n = by.get(s.id); return n ? { ...s, status: n.status, location_path: n.location_path, position: n.position, name: n.name } : s; }));
  };
  const ids = list.map((s) => s.id);
  const done = async (p: Promise<unknown>) => { if (await p) { setModal(null); await refresh(); } };
  const box = locations.data?.find((l) => String(l.id) === target);

  return (
    <Page title="Scan" sub="Scan labels with a handheld scanner or the camera, or type codes. Then act on the whole list at once."
      actions={list.length > 0 ? <button className="ghost" onClick={() => setList([])}>Clear the list</button> : undefined}>
      <form className="row" style={{ marginBottom: 12 }} onSubmit={(e) => { e.preventDefault(); const t = text; setText(''); void add(t); }}>
        <input ref={input} autoFocus className="mono" style={{ width: 300, fontSize: 15 }} placeholder="Scan or type a code" aria-label="Sample code" value={text} onChange={(e) => setText(e.target.value)}
          onPaste={(e) => { const t = e.clipboardData.getData('text'); if (/[\n,;\t]/.test(t.trim())) { e.preventDefault(); void add(t); } }} />
        <button className="primary" disabled={!text.trim()}>Add</button>
        <button type="button" onClick={() => setCamera(!camera)}>{camera ? 'Close the camera' : 'Use the camera'}</button>
        <span className="muted small">A handheld scanner types the code and presses Enter for you.</span>
      </form>
      {camera && <div style={{ marginBottom: 12 }}><Camera onCode={(t) => void add(t)} onClose={() => setCamera(false)} /></div>}
      <div className="card flush">
        {list.length === 0 ? <div className="empty">Nothing scanned yet. Labels printed from samplestead carry the sample code as a QR code.</div> : (
          <>
            <div className="row" style={{ padding: '10px 12px', borderBottom: '1px solid var(--border)' }}>
              <b>{list.length} sample{list.length === 1 ? '' : 's'}</b><span className="grow" />
              <button onClick={() => { setTarget(''); setModal('move'); }}>Move to</button>
              <button onClick={() => setModal('status')}>Set status</button>
              <button onClick={() => { setNote(''); setModal('thaw'); }}>Record a thaw</button>
              <button onClick={() => go(`/samples/labels?ids=${ids.join(',')}`)}>Print labels</button>
              <button className="primary" onClick={() => go(`/notebook/new?sample=${ids.join(',')}`)}>Start an entry</button>
            </div>
            <div className="table-wrap"><table>
              <thead><tr><th>Code</th><th>Name</th><th>Type</th><th>Where</th><th>Status</th><th /></tr></thead>
              <tbody>{list.map((s) => (
                <tr key={s.id}><td><a className="code" href={href.sample(s.code)}>{s.code}</a></td><td>{s.name}</td><td>{s.type}</td>
                  <td className="small">{s.location_path ? `${s.location_path.split(' / ').slice(-2).join(' / ')}${s.position ? `, ${s.position}` : ''}` : <span className="muted">Not in storage</span>}</td>
                  <td><Status value={s.status} /></td>
                  <td className="right"><button className="ghost sm" aria-label={`Remove ${s.code}`} onClick={() => setList(list.filter((x) => x.id !== s.id))}><Icon name="close" /></button></td></tr>
              ))}</tbody>
            </table></div>
          </>
        )}
      </div>
      {modal === 'move' && (
        <Modal title={`Move ${list.length} sample${list.length === 1 ? '' : 's'}`} onClose={() => setModal(null)} footer={<><button onClick={() => setModal(null)}>Cancel</button><button className="primary" onClick={() => void done(attempt(() => api.post('/samples/place', { ids: [...ids].reverse(), location_id: target ? Number(target) : null }), 'Moved'))}>Move</button></>}>
          <Field label="To">
            <select value={target} onChange={(e) => setTarget(e.target.value)}><option value="">Out of storage</option>{locations.data?.filter((l) => !l.archived).map((l) => <option key={l.id} value={l.id}>{l.path}</option>)}</select>
          </Field>
          {box?.grid_rows ? <p className="muted">This is a box. The samples take its free slots in the order you scanned them. If there is not enough room, nothing is moved.</p> : null}
        </Modal>
      )}
      {modal === 'status' && (
        <Modal title="Set status" onClose={() => setModal(null)} footer={<><button onClick={() => setModal(null)}>Cancel</button><button className="primary" onClick={() => void done(attempt(() => api.post('/samples/bulk', { ids, patch: { status } }), 'Status changed'))}>Apply to {list.length}</button></>}>
          <Field label="Status"><select value={status} onChange={(e) => setStatus(e.target.value)}>{STATUSES.map((s) => <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>)}</select></Field>
        </Modal>
      )}
      {modal === 'thaw' && (
        <Modal title="Record a thaw" onClose={() => setModal(null)} footer={<><button onClick={() => setModal(null)}>Cancel</button><button className="primary" onClick={() => void done(attempt(() => api.post('/samples/events', { ids, kind: 'thaw', note }), 'Thaw recorded'))}>Record for {list.length}</button></>}>
          <p className="muted">Each sample gets one more freeze-thaw cycle in its use log.</p>
          <Field label="Note"><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional, for example what it was thawed for" /></Field>
        </Modal>
      )}
    </Page>
  );
}
