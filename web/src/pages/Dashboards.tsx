import { useEffect, useState } from 'react';
import type { ViewData, ViewSpec } from '../../../src/shared/viewspec';
import { api } from '../api';
import { Loading, Page, attempt, go, useLoad } from '../ui';
import { STARTER_SPEC, SpecEditor } from '../views/SpecEditor';
import { View } from '../views/View';
import { Icon } from '../brand/icons';

interface Pin { id: number; title: string; spec: ViewSpec }
interface Board { id: number; name: string; views: Pin[] }

function PinnedView({ pin, tick, actions }: { pin: Pin; tick: number; actions: React.ReactNode }) {
  const [data, setData] = useState<ViewData | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { let dead = false; api.post<ViewData>('/views/run', { spec: pin.spec }).then((d) => { if (!dead) { setData(d); setErr(null); } }).catch((e) => { if (!dead) setErr(e.message); }); return () => { dead = true; }; }, [pin.id, tick, pin.spec]);
  if (err) return <div className="view"><div className="view-head"><h2>{pin.title}</h2>{actions}</div><div className="view-body"><div className="notice error">{err}</div></div></div>;
  if (!data) return <div className="view"><div className="view-head"><h2>{pin.title}</h2></div><div className="view-body"><Loading /></div></div>;
  return <View data={data} title={pin.title} actions={actions} />;
}

export function DashboardsPage({ id }: { id: number | null }) {
  const boards = useLoad<{ id: number; name: string; view_count: number }[]>(() => api.get('/dashboards'), []);
  const current = id ?? boards.data?.[0]?.id ?? null;
  const board = useLoad<Board | null>(() => (current ? api.get(`/dashboards/${current}`) : Promise.resolve(null)), [current]);
  const [tick, setTick] = useState(0);
  const [edit, setEdit] = useState<Pin | 'new' | null>(null);
  if (!boards.data) return <Loading what={boards} />;
  const b = board.data;
  const move = async (i: number, d: -1 | 1) => {
    if (!b) return;
    const order = b.views.map((v) => v.id);
    [order[i], order[i + d]] = [order[i + d], order[i]];
    await attempt(() => api.patch(`/dashboards/${b.id}`, { order })); board.reload();
  };
  return (
    <Page title="Dashboards" sub="Pinned views run their saved queries again each time, so they always show current data. No language model is involved."
      actions={<>
        {b && <button onClick={() => setTick(tick + 1)}>Refresh</button>}
        {b && <button onClick={() => setEdit('new')}>Write a view</button>}
        <button onClick={async () => { const name = window.prompt('Name of the new dashboard'); if (!name) return; const d = await attempt(() => api.post('/dashboards', { name })); if (d) { boards.reload(); go(`/dashboards/${d.id}`); } }}>New dashboard</button>
      </>}>
      {boards.data.length === 0 && <div className="card empty">No dashboards yet. Ask a question, then use Pin on the answer.</div>}
      {boards.data.length > 0 && <div className="tabs">{boards.data.map((x) => <button key={x.id} className={x.id === current ? 'on' : ''} onClick={() => go(`/dashboards/${x.id}`)}>{x.name}</button>)}</div>}
      {b && (
        <div className="col gap-lg">
          {b.views.length === 0 && <div className="card empty">Nothing is pinned here yet. Ask a question and use Pin on the answer, or write a view by hand.</div>}
          {b.views.map((p, i) => (
            <PinnedView key={p.id} pin={p} tick={tick} actions={<span className="row no-print">
              <button className="sm ghost" disabled={i === 0} onClick={() => void move(i, -1)} aria-label="Move up"><Icon name="up" /></button>
              <button className="sm ghost" disabled={i === b.views.length - 1} onClick={() => void move(i, 1)} aria-label="Move down"><Icon name="down" /></button>
              <button className="sm ghost" onClick={() => setEdit(p)}>Edit</button>
              <button className="sm ghost" onClick={async () => { if (!window.confirm(`Remove "${p.title}" from this dashboard?`)) return; await attempt(() => api.del(`/pins/${p.id}`)); board.reload(); }}>Unpin</button>
            </span>} />
          ))}
          <div className="row no-print">
            <button className="ghost sm" onClick={async () => { const name = window.prompt('New name', b.name); if (!name) return; await attempt(() => api.patch(`/dashboards/${b.id}`, { name })); boards.reload(); }}>Rename this dashboard</button>
            <button className="ghost sm" onClick={async () => { if (!window.confirm(`Delete the dashboard "${b.name}" and its pinned views?`)) return; await attempt(() => api.del(`/dashboards/${b.id}`)); boards.reload(); go('/dashboards'); }}>Delete this dashboard</button>
          </div>
        </div>
      )}
      {edit && b && (
        <SpecEditor title={edit === 'new' ? 'Write a view' : `Edit "${edit.title}"`} initial={edit === 'new' ? STARTER_SPEC : edit.spec} onClose={() => setEdit(null)}
          footer={(spec) => <button className="primary" disabled={!spec} title={spec ? undefined : 'Run the view first'} onClick={async () => {
            const ok = await attempt(() => (edit === 'new' ? api.post(`/dashboards/${b.id}/pins`, { spec }) : api.patch(`/pins/${edit.id}`, { spec })), edit === 'new' ? 'Pinned' : 'Saved');
            if (ok) { setEdit(null); board.reload(); boards.reload(); setTick(tick + 1); }
          }}>{edit === 'new' ? 'Pin to this dashboard' : 'Save'}</button>} />
      )}
    </Page>
  );
}
