import { useState } from 'react';
import { api } from '../api';
import { useSession } from '../App';
import { Loading, Page, href, useLoad } from '../ui';
import { AuditDiff, AuditRow } from '../views/View';
import { fmtDate } from '../views/format';

const ENTITIES = ['sample', 'entry', 'protocol', 'location', 'sample_type', 'result_set', 'dashboard', 'user', 'session', 'settings', 'proposal', 'audit'];
const PAGE = 100;

export function AuditPage() {
  const [entity, setEntity] = useState('');
  const [via, setVia] = useState('');
  const [page, setPage] = useState(0);
  const list = useLoad<{ rows: AuditRow[]; total: number }>(() => api.get(`/audit?limit=${PAGE}&offset=${page * PAGE}&entity=${entity}&via=${via}`), [entity, via, page]);
  const { me } = useSession();
  const [check, setCheck] = useState<{ ok: boolean; count: number; brokenAt: number | null; signatures?: { ok: boolean; count: number; mismatched: number[] }; attachments?: { ok: boolean; count: number; missing: number[]; altered: number[] } } | null>(null);
  const link = (r: AuditRow) => (r.entity_id == null ? null : r.entity === 'sample' ? href.sample(r.entity_id) : r.entity === 'entry' ? href.entry(r.entity_id) : r.entity === 'protocol' ? href.protocol(r.entity_id) : r.entity === 'location' ? href.location(r.entity_id) : r.entity === 'result_set' ? href.result_set(r.entity_id) : null);
  return (
    <Page title="History" sub="Every change to every record: who, when, and what it was before. Entries can be added but never edited or removed."
      actions={<>{me.role === 'admin' && <a className="btn" href="/api/export/audit.csv">Download as CSV</a>}<button onClick={() => api.get('/audit/verify').then(setCheck)}>Verify the log</button></>}>
      {check && <div className={`notice ${check.ok ? 'success' : 'error'}`} style={{ marginBottom: 12 }}>{check.ok ? `All ${check.count} entries are intact. Each one carries a fingerprint of the one before it, and the chain is unbroken.` : `The chain breaks at entry ${check.brokenAt}. Something changed the log outside samplestead.`}</div>}
      {check?.signatures && check.signatures.count > 0 && <div className={`notice ${check.signatures.ok ? 'success' : 'error'}`} style={{ marginBottom: 12 }}>{check.signatures.ok ? `All ${check.signatures.count} signatures still match the records they were made on.` : `${check.signatures.mismatched.length} signed records have changed since they were signed. Something changed them outside samplestead.`}</div>}
      {check?.attachments && check.attachments.count > 0 && <div className={`notice ${check.attachments.ok ? 'success' : 'error'}`} style={{ marginBottom: 12 }}>{check.attachments.ok ? `All ${check.attachments.count} attached files match the fingerprints taken when they were attached.` : `${check.attachments.missing.length} attached files are missing and ${check.attachments.altered.length} have changed on disk.`}</div>}
      <div className="row" style={{ marginBottom: 12 }}>
        <select aria-label="Record kind" value={entity} onChange={(e) => { setEntity(e.target.value); setPage(0); }}><option value="">All records</option>{ENTITIES.map((e) => <option key={e} value={e}>{e.replace('_', ' ')}</option>)}</select>
        <select aria-label="Made through" value={via} onChange={(e) => { setVia(e.target.value); setPage(0); }}><option value="">Any route</option><option value="user">People, in the app</option><option value="agent">Confirmed assistant proposals</option><option value="import">Imports</option><option value="mcp">MCP</option><option value="system">System</option></select>
      </div>
      <div className="card flush">
        {!list.data ? <Loading what={list} /> : (
          <div className="table-wrap"><table>
            <thead><tr><th>When</th><th>Who</th><th>What</th><th>Record</th><th>Change</th></tr></thead>
            <tbody>{list.data.rows.map((r) => (
              <tr key={r.id}><td className="nowrap muted">{fmtDate(r.at, true)}</td><td className="nowrap">{r.actor_name}{r.via !== 'user' && <span className="badge plain" style={{ marginLeft: 6 }}>{r.via}</span>}</td><td className="nowrap">{r.action.replace(/_/g, ' ')}</td>
                <td className="nowrap">{link(r) ? <a href={link(r)!}>{r.entity.replace('_', ' ')} {r.entity_id}</a> : `${r.entity.replace('_', ' ')} ${r.entity_id ?? ''}`}</td><td><AuditDiff row={r} />{r.reason && <div className="muted small">Reason: {r.reason}</div>}</td></tr>
            ))}</tbody>
          </table></div>
        )}
        {list.data && <div className="pager"><span>{list.data.total} entries</span><span className="grow" /><button className="sm ghost" disabled={page === 0} onClick={() => setPage(page - 1)}>Newer</button><button className="sm ghost" disabled={(page + 1) * PAGE >= list.data.total} onClick={() => setPage(page + 1)}>Older</button></div>}
      </div>
    </Page>
  );
}
