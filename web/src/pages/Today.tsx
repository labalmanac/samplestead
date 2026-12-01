import { ReactNode } from 'react';
import { useSession } from '../App';
import { api } from '../api';
import { Loading, Page, attempt, href, useLoad } from '../ui';
import { fmtNumber } from '../views/format';

interface Item { id: number; code: string; name: string; expires_on: string | null; quantity: number | null; unit: string | null; low_stock_at: number | null; order_status?: string | null }
interface TodayData {
  counts: { samples: number; entries: number; result_sets: number; in_use: number };
  expired: Item[]; expiring: Item[]; low_stock: Item[];
  my_drafts: { id: number; title: string; entry_date: string }[];
  to_review: { id: number; title: string; entry_date: string; author: string | null }[];
  proposals: number;
  open_orders: { id: number; name: string; status: string; quantity: number | null; unit: string | null }[];
  equipment_due: { schedule_id: number; equipment_id: number; code: string; equipment: string; kind: string; name: string; next_due: string; overdue: number }[];
  training_expiring: { id: number; person: string; protocol: string; expires_on: string }[];
  my_actions: { id: number; deviation_id: number; code: string; description: string; due_on: string | null; overdue: number }[];
  open_deviations: number;
  changes_to_decide: { id: number; code: string; title: string; protocol: string; requested_by_name: string }[];
  recent: { id: number; at: string; actor_name: string; action: string; entity: string; entity_id: number | null; via: string }[];
}

const VERB: Record<string, string> = { create: 'added', update: 'changed', move: 'moved', lock: 'locked', aliquot: 'aliquoted', use: 'used', thaw: 'thawed', note: 'noted on', review: 'reviewed', receive: 'received', delete: 'deleted', import: 'imported', attach: 'attached a file to', archive: 'archived', cancel: 'cancelled', sign: 'signed', withdraw: 'withdrew', update_schedule: 'rescheduled work on', cancel_action: 'cancelled an action of', log: 'logged work on', close: 'closed', approve: 'approved', reject: 'rejected', add_action: 'added an action to', complete_action: 'finished an action of', add_schedule: 'scheduled work on' };
const NOUN: Record<string, string> = { sample: 'a sample', entry: 'an entry', protocol: 'a protocol', result_set: 'a result set', order: 'an order', equipment: 'an instrument', deviation: 'a deviation', change_request: 'a change request' };
const LINK: Record<string, (id: number) => string> = { sample: href.sample, entry: href.entry, protocol: href.protocol, result_set: href.result_set, order: () => '#/orders', equipment: href.equipment, deviation: href.deviation, change_request: href.change };

function Block({ title, count, tone, children, more }: { title: string; count: number; tone?: 'critical' | 'warning'; children: ReactNode; more?: ReactNode }) {
  if (!count) return null;
  return (
    <div className="card">
      <h2 className="section-head"><span className={`dot ${tone ?? ''}`} />{title}<span className="count">{count}</span><span className="grow" />{more}</h2>
      <div className="lines">{children}</div>
    </div>
  );
}

export function TodayPage() {
  const { llm } = useSession();
  const t = useLoad<TodayData>(() => api.get('/today'), []);
  if (!t.data) return <Loading what={t} />;
  const d = t.data;
  const order = async (it: Item) => { if (await attempt(() => api.post('/orders', { sample_id: it.id }), `${it.name} is on the order list`)) t.reload(); };
  const nothing = !d.expired.length && !d.expiring.length && !d.low_stock.length && !d.my_drafts.length && !d.to_review.length && !d.proposals && !d.open_orders.length && !d.equipment_due.length && !d.training_expiring.length && !d.my_actions.length && !d.changes_to_decide.length;
  const item = (it: Item, right: ReactNode) => <div key={it.id} className="line"><a className="code" href={href.sample(it.code)}>{it.code}</a><span className="grow">{it.name}</span><span className="muted small nowrap">{right}</span></div>;
  return (
    <Page title="Today" sub={`What needs attention in the lab today. ${new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}.`}
      actions={<><a className="btn" href="#/scan">Scan samples</a><a className="btn" href="#/notebook/new">New entry</a><a className="btn primary" href="#/ask">{llm.configured ? 'Ask a question' : 'Ask'}</a></>}>
      <div className="tiles" style={{ marginBottom: 16 }}>
        <a className="tile" href="#/samples"><div className="label">Samples</div><div className="value">{d.counts.samples}</div></a>
        <a className="tile" href="#/samples?status=in_use"><div className="label">In use right now</div><div className="value">{d.counts.in_use}</div></a>
        <a className="tile" href="#/notebook"><div className="label">Notebook entries</div><div className="value">{d.counts.entries}</div></a>
        <a className="tile" href="#/results"><div className="label">Result sets</div><div className="value">{d.counts.result_sets}</div></a>
      </div>
      <div className="grid-2">
        <div className="col">
          {nothing && <div className="card empty">Nothing needs attention. Stock is in date, nothing is running low, and no entry is waiting for you.</div>}
          {d.proposals > 0 && <div className="notice warning">The assistant has {d.proposals} proposed change{d.proposals === 1 ? '' : 's'} waiting for your decision. <a href="#/ask">Review on the Ask page</a></div>}
          <Block title="Expired" count={d.expired.length} tone="critical" more={<a className="small" href="#/inventory">Inventory</a>}>
            {d.expired.map((it) => item(it, `expired ${it.expires_on}`))}
          </Block>
          <Block title="Equipment due" count={d.equipment_due.length} tone={d.equipment_due.some((s) => s.overdue) ? 'critical' : 'warning'} more={<a className="small" href="#/equipment">Equipment</a>}>
            {d.equipment_due.map((s) => <div key={s.schedule_id} className="line"><a className="code" href={href.equipment(s.equipment_id)}>{s.code}</a><span className="grow">{s.equipment}<span className="muted small"> · {s.name}</span></span><span className={`badge ${s.overdue ? 'expired' : 'soon'}`}>{s.overdue ? `overdue since ${s.next_due}` : `due ${s.next_due}`}</span></div>)}
          </Block>
          <Block title="Your actions" count={d.my_actions.length} tone={d.my_actions.some((a) => a.overdue) ? 'critical' : undefined} more={<a className="small" href="#/deviations">{d.open_deviations} open {d.open_deviations === 1 ? 'deviation' : 'deviations'}</a>}>
            {d.my_actions.map((a) => <div key={a.id} className="line"><a className="code" href={href.deviation(a.deviation_id)}>{a.code}</a><span className="grow">{a.description}</span><span className="muted small nowrap">{a.due_on ? `${a.overdue ? 'was due' : 'due'} ${a.due_on}` : ''}</span></div>)}
          </Block>
          <Block title="Changes waiting for a decision" count={d.changes_to_decide.length}>
            {d.changes_to_decide.map((c) => <div key={c.id} className="line"><a className="code" href={href.change(c.id)}>{c.code}</a><span className="grow">{c.title}</span><span className="muted small nowrap">{c.protocol} · {c.requested_by_name}</span></div>)}
          </Block>
          <Block title="Training running out" count={d.training_expiring.length} tone="warning" more={<a className="small" href="#/training">Training</a>}>
            {d.training_expiring.map((t) => <div key={t.id} className="line"><span className="grow">{t.person}<span className="muted small"> · {t.protocol}</span></span><span className="muted small nowrap">{t.expires_on}</span></div>)}
          </Block>
          <Block title="Low on stock" count={d.low_stock.length} tone="critical">
            {d.low_stock.map((it) => (
              <div key={it.id} className="line"><a className="code" href={href.sample(it.code)}>{it.code}</a><span className="grow">{it.name}</span>
                <span className="muted small nowrap">{fmtNumber(it.quantity ?? 0)} {it.unit ?? ''} left</span>
                {it.order_status ? <span className="badge pending">{it.order_status}</span> : <button className="sm" onClick={() => void order(it)}>Order more</button>}
              </div>
            ))}
          </Block>
          <Block title="Expiring within 30 days" count={d.expiring.length} tone="warning">
            {d.expiring.map((it) => item(it, `expires ${it.expires_on}`))}
          </Block>
          <Block title="Your drafts" count={d.my_drafts.length} more={<span className="muted small" style={{ fontWeight: 400 }}>Lock an entry when it is finished</span>}>
            {d.my_drafts.map((e) => <div key={e.id} className="line"><a className="grow" href={href.entry(e.id)}>{e.title}</a><span className="muted small">{e.entry_date}</span></div>)}
          </Block>
          <Block title="Waiting for a reviewer" count={d.to_review.length}>
            {d.to_review.map((e) => <div key={e.id} className="line"><a className="grow" href={href.entry(e.id)}>{e.title}</a><span className="muted small nowrap">{e.author ?? ''} · {e.entry_date}</span></div>)}
          </Block>
          <Block title="On the order list" count={d.open_orders.length} more={<a className="small" href="#/orders">Orders</a>}>
            {d.open_orders.map((o) => <div key={o.id} className="line"><span className="grow">{o.name}</span><span className="muted small">{o.quantity != null ? `${fmtNumber(o.quantity)} ${o.unit ?? ''}` : ''}</span><span className={`badge ${o.status === 'ordered' ? 'ok' : 'pending'}`}>{o.status}</span></div>)}
          </Block>
        </div>
        <div className="col">
          <div className="card">
            <h2 className="section-head">Recent activity</h2>
            {d.recent.length === 0 && <div className="muted">Nothing yet.</div>}
            <div className="lines">
              {d.recent.map((r) => (
                <div key={r.id} className="line small">
                  <span className="grow"><b>{r.actor_name}</b> {VERB[r.action] ?? r.action} {r.entity_id != null && LINK[r.entity] ? <a href={LINK[r.entity](r.entity_id)}>{NOUN[r.entity] ?? r.entity}</a> : NOUN[r.entity] ?? r.entity}{r.via !== 'user' ? <span className="muted"> via {r.via}</span> : null}</span>
                  <span className="muted nowrap mono">{r.at.slice(5, 16).replace('T', ' ')}</span>
                </div>
              ))}
            </div>
            <div style={{ marginTop: 8 }}><a className="small" href="#/audit">Full history</a></div>
          </div>
        </div>
      </div>
    </Page>
  );
}
