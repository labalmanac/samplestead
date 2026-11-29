import { ReactNode, useState } from 'react';
import type { ViewData } from '../../../src/shared/viewspec';
import { ApiError, api } from '../api';
import { Modal } from '../ui';
import { View } from './View';

export const STARTER_SPEC = {
  title: 'Samples by status',
  queries: [{ id: 'q', sql: "SELECT status, count(*) samples FROM sample GROUP BY status ORDER BY samples DESC" }],
  blocks: [{ type: 'chart', query: 'q', mark: 'bar', x: { field: 'status', kind: 'nominal', label: 'Status' }, y: { field: 'samples', kind: 'quantitative', label: 'Samples' } }],
};

/**
 * Write or change a view by hand. The spec goes through the same validation and
 * read-only query runner as one written by the assistant, and no language model is involved.
 */
export function SpecEditor({ initial, title, onClose, footer }: { initial: unknown; title: string; onClose: () => void; footer: (spec: unknown | null) => ReactNode }) {
  const [text, setText] = useState(() => JSON.stringify(initial, null, 2));
  const [data, setData] = useState<ViewData | null>(null);
  const [good, setGood] = useState<unknown | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    let spec: unknown;
    try { spec = JSON.parse(text); } catch (e) { setProblems([`This is not valid JSON: ${(e as Error).message}`]); setGood(null); return; }
    setBusy(true);
    try {
      const d = await api.post<ViewData>('/views/run', { spec });
      setData(d); setGood(spec);
      setProblems(Object.entries(d.queries).flatMap(([qid, q]) => (q.error ? [`Query ${qid}: ${q.error}`] : [])));
    } catch (e) {
      const det = e instanceof ApiError && Array.isArray(e.details) ? (e.details as unknown[]).map((x) => (typeof x === 'string' ? x : JSON.stringify(x))) : [];
      setProblems([(e as Error).message, ...det]); setGood(null);
    } finally { setBusy(false); }
  };
  return (
    <Modal wide title={title} onClose={onClose} footer={<><button onClick={onClose}>Close</button><button onClick={() => void run()} disabled={busy}>{busy ? 'Running' : 'Run'}</button>{footer(good)}</>}>
      <p className="muted" style={{ marginTop: 0 }}>A view is a title, one or more read-only queries, and blocks that draw them: table, chart, stats, plate, box, lineage, timeline, record, history, dose_response, callout. Run it to check it. The catalog is described in the README.</p>
      <textarea aria-label="View spec" spellCheck={false} className="mono" style={{ minHeight: 260, fontSize: 12.5, width: '100%' }} value={text} onChange={(e) => { setText(e.target.value); setGood(null); }} />
      {problems.length > 0 && <div className="notice error" role="alert" style={{ marginTop: 8 }}>{problems.map((p, i) => <div key={i}>{p}</div>)}</div>}
      {data && <div style={{ marginTop: 12 }}><View data={data} /></div>}
    </Modal>
  );
}
