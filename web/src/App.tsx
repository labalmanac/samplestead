import { ReactNode, createContext, useContext, useEffect, useState } from 'react';
import { api } from './api';
import { AskPage } from './pages/Ask';
import { AuditPage } from './pages/Audit';
import { ChangesPage } from './pages/Changes';
import { DashboardsPage } from './pages/Dashboards';
import { DeviationsPage } from './pages/Deviations';
import { EquipmentPage } from './pages/Equipment';
import { ImportPage } from './pages/Import';
import { InventoryPage } from './pages/Inventory';
import { LabelsPage } from './pages/Labels';
import { LoginPage } from './pages/Login';
import { OrdersPage } from './pages/Orders';
import { ScanPage } from './pages/Scan';
import { TodayPage } from './pages/Today';
import { TrainingPage } from './pages/Training';
import { EntryPage, NotebookPage } from './pages/Notebook';
import { ProtocolsPage } from './pages/Protocols';
import { ResultPage, ResultsPage } from './pages/Results';
import { SamplePage } from './pages/Sample';
import { SamplesPage } from './pages/Samples';
import { SettingsPage } from './pages/Settings';
import { StoragePage } from './pages/Storage';
import { TypesPage } from './pages/Types';
import { Icon, IconName, Wordmark } from './brand/icons';
import { LlmState, Me, Toasts, href, useRoute } from './ui';
import { ViewEnvProvider } from './views/View';

interface AppState { version: string; setup_needed: boolean; user: Me | null; llm: LlmState | null; sso?: { label: string } | null }
const Session = createContext<{ me: Me; llm: LlmState; refresh: () => void }>(null as never);
export const useSession = () => useContext(Session);

type NavItem = [route: string, label: string, icon: IconName];
const NAV: { group: string; items: NavItem[] }[] = [
  { group: 'bench', items: [['today', 'Today', 'today'], ['ask', 'Ask', 'ask'], ['dashboards', 'Dashboards', 'dash'], ['scan', 'Scan', 'scan']] },
  { group: 'stock', items: [['samples', 'Samples', 'samples'], ['storage', 'Storage', 'storage'], ['inventory', 'Inventory', 'inventory'], ['orders', 'Orders', 'orders']] },
  { group: 'records', items: [['notebook', 'Notebook', 'notebook'], ['protocols', 'Protocols', 'protocols'], ['results', 'Results', 'results'], ['audit', 'History', 'audit']] },
  { group: 'quality', items: [['equipment', 'Equipment', 'equipment'], ['training', 'Training', 'training'], ['deviations', 'Deviations', 'deviations'], ['changes', 'Change control', 'changes']] },
  { group: 'setup', items: [['import', 'Import', 'import'], ['types', 'Sample types', 'types'], ['settings', 'Settings', 'settings']] },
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
    <div className="topsearch">
      <input type="search" placeholder="Search the lab" aria-label="Search samples, entries and protocols" value={q} onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} />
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
        <a className="brand" href="#/today"><Wordmark /></a>
        <GlobalSearch />
        <nav aria-label="Main">
          {NAV.map((g) => (
            <div key={g.group} className="nav" role="group" aria-label={g.group}>
              <div className="nav-group" aria-hidden>{g.group}</div>
              {g.items.map(([route, label, icon]) => <a key={route} href={`#/${route}`} className={section === route ? 'on' : ''} aria-current={section === route ? 'page' : undefined}><Icon name={icon} />{label}</a>)}
            </div>
          ))}
        </nav>
        <div className="side-foot">
          <div className="who">{me.display_name}</div>
          <div className="row" style={{ justifyContent: 'space-between' }}><span>{me.role}</span><button className="ghost sm" onClick={() => api.post('/logout').finally(() => window.location.reload())}>Sign out</button></div>
          <div className="version">v{state.version}</div>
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
  if (!state.user) return <><LoginPage setup={state.setup_needed} sso={state.sso ?? null} onDone={refresh} /><Toasts /></>;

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
    case 'equipment': page = <EquipmentPage id={a ? Number(a) : null} />; break;
    case 'training': page = <TrainingPage />; break;
    case 'deviations': page = <DeviationsPage id={a ? Number(a) : null} query={route.query} />; break;
    case 'changes': page = <ChangesPage id={a ? (a === 'new' ? 'new' : Number(a)) : null} protocolId={route.query.get('protocol')} />; break;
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
