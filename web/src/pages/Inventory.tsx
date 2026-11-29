import { useState } from 'react';
import { api } from '../api';
import { Loading, Modal, Field, Page, attempt, href, toast, useLoad } from '../ui';
import { fmtNumber } from '../views/format';

const day = (offset = 0) => new Date(Date.now() + offset * 86400_000).toISOString().slice(0, 10);

export function InventoryPage() {
  const list = useLoad<{ rows: any[] }>(() => api.get('/samples?inventory=1&limit=1000&sort=expires_on:asc'), []);
  const [filter, setFilter] = useState<'all' | 'attention'>('all');
  const [use, setUse] = useState<any | null>(null);
  const [amount, setAmount] = useState('1');
  const [note, setNote] = useState('');
  const orders = useLoad<{ sample_id: number | null; status: string }[]>(() => api.get('/orders'), []);
  if (!list.data) return <Loading what={list} />;
  const today = day(), soon = day(30);
  const rows = list.data.rows.map((r) => ({ ...r, expired: !!r.expires_on && r.expires_on < today, soon: !!r.expires_on && r.expires_on >= today && r.expires_on <= soon, low: r.low_stock_at != null && r.quantity != null && r.quantity <= r.low_stock_at }));
  const flagged = rows.filter((r) => r.expired || r.soon || r.low);
  const shown = (filter === 'attention' ? flagged : rows).sort((a, b) => Number(b.expired) * 4 + Number(b.low) * 2 + Number(b.soon) - (Number(a.expired) * 4 + Number(a.low) * 2 + Number(a.soon)));
  const take = async () => {
    const n = Number(amount);
    if (!(n > 0)) return;
    const r = await attempt(() => api.post(`/samples/${use.id}/events`, { kind: 'use', amount: n, note }));
    if (r) { toast(`${use.name}: ${fmtNumber(r.sample.quantity)} ${use.unit ?? ''} left`); setUse(null); list.reload(); }
  };
  const onOrder = new Map((orders.data ?? []).filter((o) => o.sample_id != null && (o.status === 'requested' || o.status === 'ordered')).map((o) => [o.sample_id, o.status]));
  const order = async (r: any) => { if (await attempt(() => api.post('/orders', { sample_id: r.id }), `${r.name} is on the order list`)) orders.reload(); };
  return (
    <Page title="Inventory" sub="Reagents and consumables: sample types marked as inventory. Stock, lots and expiry dates in one list." actions={<><a className="btn" href="#/orders">Order list</a><a className="btn" href="/api/export/samples.csv?inventory=1&limit=1000">Export CSV</a></>}>
      <div className="tiles" style={{ marginBottom: 14 }}>
        <div className="tile"><div className="label">Items</div><div className="value">{rows.length}</div></div>
        <div className="tile"><div className="label">Expired</div><div className="value">{rows.filter((r) => r.expired).length}</div></div>
        <div className="tile"><div className="label">Expiring within 30 days</div><div className="value">{rows.filter((r) => r.soon).length}</div></div>
        <div className="tile"><div className="label">Low on stock</div><div className="value">{rows.filter((r) => r.low).length}</div></div>
      </div>
      <div className="tabs"><button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>Everything</button><button className={filter === 'attention' ? 'on' : ''} onClick={() => setFilter('attention')}>Needs attention ({flagged.length})</button></div>
      <div className="card flush">
        {shown.length === 0 ? <div className="empty">{rows.length === 0 ? <>No inventory yet. Mark a sample type as inventory in <a href="#/types">Sample types</a>, then add items.</> : 'Nothing needs attention.'}</div> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Code</th><th>Item</th><th>Lot</th><th className="num">In stock</th><th>Expires</th><th>Where</th><th>Flags</th><th /></tr></thead>
            <tbody>{shown.map((r) => (
              <tr key={r.id}>
                <td><a className="code" href={href.sample(r.code)}>{r.code}</a></td><td>{r.name}<div className="muted small">{[r.fields.supplier, r.fields.catalog_number].filter(Boolean).join(' · ')}</div></td><td>{r.lot ?? ''}</td>
                <td className="num">{r.quantity == null ? '' : `${fmtNumber(r.quantity)} ${r.unit ?? ''}`}{r.low_stock_at != null && <div className="muted small">warn at {fmtNumber(r.low_stock_at)}</div>}</td>
                <td className="nowrap">{r.expires_on ?? ''}</td><td className="small">{r.location_path.split(' / ').slice(-2).join(' / ')}</td>
                <td><span className="row">{r.expired && <span className="badge expired">expired</span>}{r.soon && <span className="badge soon">expires soon</span>}{r.low && <span className="badge low">low stock</span>}{onOrder.has(r.id) && <span className="badge pending">{onOrder.get(r.id)}</span>}</span></td>
                <td className="right nowrap">{r.quantity != null && r.quantity > 0 && <button className="sm" onClick={() => { setUse(r); setAmount('1'); setNote(''); }}>Use</button>} {!onOrder.has(r.id) && <button className="sm ghost" onClick={() => void order(r)}>Order more</button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      {use && (
        <Modal title={`Use ${use.name}`} onClose={() => setUse(null)} footer={<><button onClick={() => setUse(null)}>Cancel</button><button className="primary" onClick={() => void take()}>Record use</button></>}>
          <p>In stock: {fmtNumber(use.quantity)} {use.unit ?? ''}</p>
          <Field label={`Amount used${use.unit ? ` (${use.unit})` : ''}`}><input type="number" step="any" min={0} value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label="What for"><input value={note} placeholder="Optional" onChange={(e) => setNote(e.target.value)} /></Field>
          <p className="muted small">The use goes into the item's log with your name and the time.</p>
        </Modal>
      )}
    </Page>
  );
}
