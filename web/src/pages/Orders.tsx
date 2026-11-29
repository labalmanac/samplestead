import { useState } from 'react';
import { api } from '../api';
import { Field, Loading, Loc, Modal, Page, SampleType, Tabs, attempt, href, toast, useLoad } from '../ui';
import { fmtNumber } from '../views/format';

interface Order {
  id: number; name: string; sample_id: number | null; sample_code: string | null; supplier: string; catalog_number: string; quantity: number | null; unit: string | null; note: string;
  status: 'requested' | 'ordered' | 'received' | 'cancelled'; requested_by_name: string | null; requested_at: string; ordered_at: string | null; received_at: string | null; received_code: string | null;
}
const BADGE: Record<string, string> = { requested: 'pending', ordered: 'ok', received: 'locked', cancelled: 'depleted' };

export function OrdersPage() {
  const list = useLoad<Order[]>(() => api.get('/orders'), []);
  const [tab, setTab] = useState<'open' | 'done'>('open');
  const [form, setForm] = useState<{ name: string; supplier: string; catalog_number: string; quantity: string; unit: string; note: string } | null>(null);
  const [receive, setReceive] = useState<Order | null>(null);
  if (!list.data) return <Loading what={list} />;
  const open = list.data.filter((o) => o.status === 'requested' || o.status === 'ordered');
  const shown = tab === 'open' ? open : list.data.filter((o) => o.status === 'received' || o.status === 'cancelled');
  const set = async (o: Order, status: string, done: string) => { if (await attempt(() => api.patch(`/orders/${o.id}`, { status }), done)) list.reload(); };
  const save = async () => {
    if (!form) return;
    if (await attempt(() => api.post('/orders', { ...form, quantity: form.quantity === '' ? null : Number(form.quantity), unit: form.unit || null }), 'Added to the order list')) { setForm(null); list.reload(); }
  };
  return (
    <Page title="Orders" sub="What the lab needs to buy. Anyone can ask for something, and receiving a delivery books it into inventory as a new lot."
      actions={<button className="primary" onClick={() => setForm({ name: '', supplier: '', catalog_number: '', quantity: '', unit: '', note: '' })}>Request an item</button>}>
      <Tabs value={tab} onChange={setTab} options={[['open', `Open (${open.length})`], ['done', 'Received and cancelled']]} />
      <div className="card flush">
        {shown.length === 0 ? <div className="empty">{tab === 'open' ? <>Nothing is on the order list. Use "Order more" on a low item in <a href="#/inventory">Inventory</a>, or request an item here.</> : 'No finished orders yet.'}</div> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Item</th><th>Supplier</th><th className="num">Amount</th><th>Asked by</th><th>Status</th><th /></tr></thead>
            <tbody>{shown.map((o) => (
              <tr key={o.id}>
                <td><b>{o.name}</b>{o.sample_code && <> <a className="small" href={href.sample(o.sample_code)}>restocks {o.sample_code}</a></>}{o.note && <div className="muted small">{o.note}</div>}</td>
                <td>{o.supplier}<div className="muted small">{o.catalog_number}</div></td>
                <td className="num">{o.quantity != null ? `${fmtNumber(o.quantity)} ${o.unit ?? ''}` : ''}</td>
                <td className="small">{o.requested_by_name ?? ''}<div className="muted">{o.requested_at.slice(0, 10)}</div></td>
                <td><span className={`badge ${BADGE[o.status]}`}>{o.status}</span>{o.received_code && <div className="small"><a className="code" href={href.sample(o.received_code)}>{o.received_code}</a></div>}{o.status === 'ordered' && o.ordered_at && <div className="muted small">{o.ordered_at.slice(0, 10)}</div>}</td>
                <td className="right nowrap">
                  {o.status === 'requested' && <button className="sm" onClick={() => void set(o, 'ordered', 'Marked as ordered')}>Mark ordered</button>}
                  {(o.status === 'requested' || o.status === 'ordered') && <> <button className="sm primary" onClick={() => setReceive(o)}>Receive</button> <button className="sm ghost" onClick={() => { if (window.confirm(`Cancel the order for ${o.name}?`)) void set(o, 'cancelled', 'Cancelled'); }}>Cancel</button></>}
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </div>
      {form && (
        <Modal title="Request an item" onClose={() => setForm(null)} footer={<><button onClick={() => setForm(null)}>Cancel</button><button className="primary" disabled={!form.name.trim()} onClick={() => void save()}>Add to the list</button></>}>
          <div className="form-grid">
            <Field label="What *" wide><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
            <Field label="Supplier"><input value={form.supplier} onChange={(e) => setForm({ ...form, supplier: e.target.value })} /></Field>
            <Field label="Catalog number"><input value={form.catalog_number} onChange={(e) => setForm({ ...form, catalog_number: e.target.value })} /></Field>
            <Field label="Amount"><input type="number" step="any" min={0} value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })} /></Field>
            <Field label="Unit"><input value={form.unit} placeholder="mL, kit, box" onChange={(e) => setForm({ ...form, unit: e.target.value })} /></Field>
            <Field label="Note" wide><input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
          </div>
        </Modal>
      )}
      {receive && <ReceiveModal order={receive} onClose={() => setReceive(null)} onDone={() => { setReceive(null); list.reload(); }} />}
    </Page>
  );
}

function ReceiveModal({ order, onClose, onDone }: { order: Order; onClose: () => void; onDone: () => void }) {
  const types = useLoad<SampleType[]>(() => api.get('/types'), []);
  const locations = useLoad<Loc[]>(() => api.get('/locations'), []);
  const [f, setF] = useState({ quantity: order.quantity == null ? '' : String(order.quantity), lot: '', expires_on: '', location_id: '' as string, type_id: '' as string });
  const inv = types.data?.filter((t) => t.is_inventory) ?? [];
  const save = async () => {
    const body: Record<string, unknown> = { quantity: f.quantity === '' ? null : Number(f.quantity), lot: f.lot || null, expires_on: f.expires_on || null };
    if (f.location_id) body.location_id = Number(f.location_id);
    if (!order.sample_id && f.type_id) body.type_id = Number(f.type_id);
    const r = await attempt(() => api.post(`/orders/${order.id}/receive`, body));
    if (r) { toast(r.sample ? `Received. Booked in as ${r.sample.code}` : 'Received'); onDone(); }
  };
  return (
    <Modal title={`Receive ${order.name}`} onClose={onClose} footer={<><button onClick={onClose}>Cancel</button><button className="primary" onClick={() => void save()}>Receive</button></>}>
      <p className="muted">{order.sample_id ? `The delivery becomes a new lot, copied from ${order.sample_code}. The old lot stays as it is until it is used up.` : 'Pick an inventory type to book the delivery into inventory, or leave it empty to only close the order.'}</p>
      <div className="form-grid">
        {!order.sample_id && <Field label="Book in as" wide><select value={f.type_id} onChange={(e) => setF({ ...f, type_id: e.target.value })}><option value="">Do not add to inventory</option>{inv.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>}
        <Field label={`Amount received${order.unit ? ` (${order.unit})` : ''}`}><input type="number" step="any" min={0} value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value })} /></Field>
        <Field label="Lot"><input value={f.lot} onChange={(e) => setF({ ...f, lot: e.target.value })} /></Field>
        <Field label="Expires on"><input type="date" value={f.expires_on} onChange={(e) => setF({ ...f, expires_on: e.target.value })} /></Field>
        <Field label="Store in"><select value={f.location_id} onChange={(e) => setF({ ...f, location_id: e.target.value })}><option value="">{order.sample_id ? 'Same place as the old lot' : 'Not in storage'}</option>{locations.data?.filter((l) => !l.archived).map((l) => <option key={l.id} value={l.id}>{l.path}</option>)}</select></Field>
      </div>
    </Modal>
  );
}
