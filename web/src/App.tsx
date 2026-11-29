import { ReactNode, createContext, useContext, useEffect, useState } from 'react';
import { api } from './api';
import { AskPage } from './pages/Ask';
import { AuditPage } from './pages/Audit';
import { DashboardsPage } from './pages/Dashboards';
import { ImportPage } from './pages/Import';
import { InventoryPage } from './pages/Inventory';
import { LabelsPage } from './pages/Labels';
import { LoginPage } from './pages/Login';
import { OrdersPage } from './pages/Orders';
import { ScanPage } from './pages/Scan';
import { TodayPage } from './pages/Today';
import { EntryPage, NotebookPage } from './pages/Notebook';
import { ProtocolsPage } from './pages/Protocols';
import { ResultPage, ResultsPage } from './pages/Results';
import { SamplePage } from './pages/Sample';
import { SamplesPage } from './pages/Samples';
import { SettingsPage } from './pages/Settings';
import { StoragePage } from './pages/Storage';
import { TypesPage } from './pages/Types';
import { LlmState, Me, Toasts, href, useRoute } from './ui';
import { ViewEnvProvider } from './views/View';

interface AppState { version: string; setup_needed: boolean; user: Me | null; llm: LlmState | null }
const Session = createContext<{ me: Me; llm: LlmState; refresh: () => void }>(null as never);
export const useSession = () => useContext(Session);

const ICON: Record<string, string> = {
  today: 'M3 9l7-6 7 6v8h-5v-5H8v5H3z', scan: 'M3 7V4h3M14 4h3v3M17 13v3h-3M6 16H3v-3M6 8v4M9 8v4M12 8v4M14.5 8v4', orders: 'M3 4h2l2 9h8l2-6H6M8 16.5h.01M14 16.5h.01',
  ask: 'M3 4h14v9H9l-4 3v-3H3z', dash: 'M3 3h6v6H3zM11 3h6v4h-6zM11 9h6v8h-6zM3 11h6v6H3z', samples: 'M7 2h6v2l-1 1v4l4 7a1 1 0 0 1-1 2H5a1 1 0 0 1-1-2l4-7V5L7 4z',
  storage: 'M3 3h14v4H3zM3 8h14v4H3zM3 13h14v4H3z', inventory: 'M3 6l7-3 7 3v8l-7 3-7-3zM3 6l7 3 7-3M10 9v8', notebook: 'M5 2h10v16H5zM8 6h4M8 9h4M8 12h2',
  protocols: 'M4 4h12M4 8h12M4 12h8M4 16h6', results: 'M3 17V7M8 17V3M13 17v-6M18 17V9', import: 'M10 3v9M6 8l4 4 4-4M4 16h12', types: 'M3 5h6v4H3zM11 5h6v4h-6zM3 12h6v4H3zM11 12h6v4h-6z',
  audit: 'M10 2l6 3v5c0 4-3 7-6 8-3-1-6-4-6-8V5zM7 10l2 2 4-4', settings: 'M10 7a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM10 2v3M10 15v3M2 10h3M15 10h3M4.5 4.5l2 2M13.5 13.5l2 2M4.5 15.5l2-2M13.5 6.5l2-2',
};
const Ico = ({ d }: { d: string }) => <svg className="ico" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>;

const NAV: ([string, string, string] | null)[] = [
  ['today', 'Today', 'today'], ['ask', 'Ask', 'ask'], ['dashboards', 'Dashboards', 'dash'], null,
  ['samples', 'Samples', 'samples'], ['scan', 'Scan', 'scan'], ['storage', 'Storage', 'storage'], ['inventory', 'Inventory', 'inventory'], ['orders', 'Orders', 'orders'], null,
  ['notebook', 'Notebook', 'notebook'], ['protocols', 'Protocols', 'protocols'], ['results', 'Results', 'results'], null,
  ['import', 'Import', 'import'], ['types', 'Sample types', 'types'], ['audit', 'History', 'audit'], ['settings', 'Settings', 'settings'],
];

function GlobalSearch() {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<{ kind: string; ref_id: number; title: string; snippet: string; code?: string }[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (q.trim().length < 2) { setHits([]); return; }
    const t = setTimeout(() => api.get(`/search?q=${encodeURIComponent(q)}`).then(setHits).catch(() => setHits([])), 200);
    return () => clearTimeout(t);
  }, [q]);
  const link = (h: (typeof hits)[number]) => (h.kind === 'sample' ? href.sample(h.code ?? h.ref_id) : h.kind === 'entry' ? href.entry(h.ref_id) : href.protocol(h.ref_id));
  return (
    <div className="topsearch" style={{ margin: '0 4px 10px' }}>
      <input type="search" placeholder="Search everything" aria-label="Search samples, entries and protocols" value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} />
      {open && q.trim().length >= 2 && (
        <div className="search-pop">
          {hits.length === 0 && <div className="empty">No matches</div>}
          {hits.map((h) => <a key={`${h.kind}${h.ref_id}`} href={link(h)} onClick={() => { setOpen(false); setQ(''); }}><span className="badge plain">{h.kind}</span> <b>{h.title}</b><div className="muted small">{h.snippet.slice(0, 110)}</div></a>)}
        </div>
      )}
    </div>
  );
}

function Shell({ state, children, section }: { state: AppState; children: ReactNode; section: string }) {
  const me = state.user!;
  return (
    <div className="shell">
      <aside className="side no-print">
        <a className="brand" href="#/today"><img src="/favicon.svg" alt="" />samplestead</a>
        <GlobalSearch />
        <nav className="nav" aria-label="Main">
          {NAV.map((n, i) => (n ? <a key={n[0]} href={`#/${n[0]}`} className={section === n[0] ? 'on' : ''} aria-current={section === n[0] ? 'page' : undefined}><Ico d={ICON[n[2]]} />{n[1]}</a> : <div key={i} className="nav-sep" />))}
        </nav>
        <div className="side-foot">
          <div><b style={{ color: 'var(--text)' }}>{me.display_name}</b></div>
          <div className="row" style={{ justifyContent: 'space-between' }}><span>{me.role}</span><button className="ghost sm" onClick={() => api.post('/logout').finally(() => window.location.reload())}>Sign out</button></div>
          <div style={{ marginTop: 6 }}>version {state.version}</div>
        </div>
      </aside>
      <main className="main">{children}</main>
    </div>
  );
}

export function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const route = useRoute();
  const refresh = () => api.get<AppState>('/state').then(setState).catch((e) => setError(e.message));
  useEffect(() => {
    void refresh();
    const out = () => setState((s) => (s ? { ...s, user: null } : s));
    window.addEventListener('samplestead:signed-out', out);
    return () => window.removeEventListener('samplestead:signed-out', out);
  }, []);
  if (error) return <div className="center-page"><div className="notice error">The server cannot be reached: {error}</div></div>;
  if (!state) return <div className="center-page"><span className="spinner" /></div>;
  if (!state.user) return <><LoginPage setup={state.setup_needed} onDone={refresh} /><Toasts /></>;

  const [section = 'today', a, b] = route.path;
  let page: ReactNode;
  switch (section) {
    case 'today': page = <TodayPage />; break;
    case 'scan': page = <ScanPage />; break;
    case 'orders': page = <OrdersPage />; break;
    case 'ask': page = <AskPage conversationId={a ? Number(a) : null} />; break;
    case 'dashboards': page = <DashboardsPage id={a ? Number(a) : null} />; break;
    case 'samples': page = a === 'labels' ? <LabelsPage ids={route.query.get('ids') ?? ''} /> : a ? <SamplePage refOrId={a} /> : <SamplesPage query={route.query} />; break;
    case 'storage': page = <StoragePage id={a ? Number(a) : null} />; break;
    case 'inventory': page = <InventoryPage />; break;
    case 'notebook': page = a ? <EntryPage id={a === 'new' ? null : Number(a)} sampleId={route.query.get('sample')} templateId={route.query.get('template')} /> : <NotebookPage />; break;
    case 'protocols': page = <ProtocolsPage id={a ? (a === 'new' ? 'new' : Number(a)) : null} />; break;
    case 'results': page = a ? <ResultPage id={Number(a)} /> : <ResultsPage />; break;
    case 'import': page = <ImportPage kind={a === 'results' ? 'results' : 'samples'} entryId={b ?? route.query.get('entry')} />; break;
    case 'types': page = <TypesPage />; break;
    case 'audit': page = <AuditPage />; break;
    case 'settings': page = <SettingsPage />; break;
    default: page = <div className="empty">This page does not exist. <a href="#/today">Go to Today</a></div>;
  }
  return (
    <Session.Provider value={{ me: state.user, llm: state.llm ?? { configured: false, label: null, local: false, provider: 'none' }, refresh }}>
      <ViewEnvProvider value={{ href: (kind, ref) => href[kind](ref) }}>
        <Shell state={state} section={section}>{page}</Shell>
        <Toasts />
      </ViewEnvProvider>
    </Session.Provider>
  );
}
