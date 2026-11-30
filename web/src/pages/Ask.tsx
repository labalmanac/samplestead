import { FormEvent, ReactNode, useEffect, useRef, useState } from 'react';
import type { ViewData } from '../../../src/shared/viewspec';
import { useSession } from '../App';
import { api, stream } from '../api';
import { Modal, Page, Status, attempt, go, href, toastError, useLoad } from '../ui';
import { SpecEditor } from '../views/SpecEditor';
import { View } from '../views/View';
import { Icon } from '../brand/icons';

interface Step { tool: string; summary: string; ok: boolean; sql?: string }
interface PreviewRow { label: string; change: string; before?: Record<string, unknown>; after: Record<string, unknown> }
export interface Proposal { id: number; kind: string; summary: string; preview: PreviewRow[]; status: string; result: string | null; created_at: string }
interface Msg { role: 'user' | 'assistant'; text: string; views?: ViewData[]; proposals?: Proposal[]; steps?: Step[]; stopped?: string; model?: string; pending?: boolean; error?: string }

const DEFAULT_SUGGESTIONS = [
  'Where are the HEK293 vials, and which ones are still available?',
  'Which reagents have expired or expire in the next 30 days?',
  'Fit the dose-response curves from the latest viability screen',
  'Show the lineage of CL-0008 and what it was used for',
  'How has HEK293 viability changed with passage number?',
  'What happened in the lab in the last two weeks?',
];
const TOOL: Record<string, string> = { run_sql: 'Queried the database', search_records: 'Searched the records', get_record: 'Read a record', show_view: 'Built a view', propose_change: 'Prepared a change' };

/** The assistant's text is shown as plain text. Only [[kind:ref]] record links become links. */
export function ReplyText({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  const re = /\[\[(sample|entry|protocol|result_set):([^\]\n]{1,40})\]\]/g;
  let last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    parts.push(text.slice(last, m.index));
    const kind = m[1] as keyof typeof href, ref = m[2];
    parts.push(<a key={m.index} href={href[kind](ref)}>{kind === 'sample' ? ref : `${kind.replace('_', ' ')} ${ref}`}</a>);
    last = m.index + m[0].length;
  }
  parts.push(text.slice(last));
  return <div className="msg-text">{parts}</div>;
}

/** Open the spec behind an answer, change it by hand, and pin the result. */
function EditViewButton({ spec }: { spec: unknown }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="sm ghost no-print" onClick={() => setOpen(true)}>Edit</button>
      {open && <SpecEditor title="Edit this view" initial={spec} onClose={() => setOpen(false)} footer={(s) => <PinButton spec={s} label="Pin the edited view" primary />} />}
    </>
  );
}

export function PinButton({ spec, label = 'Pin', primary }: { spec: unknown; label?: string; primary?: boolean }) {
  const [open, setOpen] = useState(false);
  const [boards, setBoards] = useState<{ id: number; name: string }[]>([]);
  const [name, setName] = useState('');
  useEffect(() => { if (open) api.get('/dashboards').then(setBoards).catch(toastError); }, [open]);
  const pin = async (id: number) => { if (await attempt(() => api.post(`/dashboards/${id}/pins`, { spec }), 'Pinned. It will show current data each time you open the dashboard')) setOpen(false); };
  return (
    <>
      <button className={primary ? 'primary' : 'sm ghost no-print'} disabled={!spec} onClick={() => setOpen(true)}>{label}</button>
      {open && (
        <Modal title="Pin this view to a dashboard" onClose={() => setOpen(false)}>
          <div className="col">
            <p className="muted">A pinned view keeps its queries, not its numbers. It is run again every time the dashboard opens, without the language model.</p>
            {boards.map((b) => <button key={b.id} onClick={() => void pin(b.id)}>{b.name}</button>)}
            <form className="row" onSubmit={async (e) => { e.preventDefault(); const d = await attempt(() => api.post('/dashboards', { name })); if (d) void pin(d.id); }}>
              <input className="grow" placeholder="Or name a new dashboard" value={name} onChange={(e) => setName(e.target.value)} required />
              <button>Create and pin</button>
            </form>
          </div>
        </Modal>
      )}
    </>
  );
}

const val = (v: unknown) => (v == null || v === '' ? '–' : typeof v === 'object' ? JSON.stringify(v) : String(v));
export function ProposalCard({ p, onChange }: { p: Proposal; onChange: (p: Proposal) => void }) {
  const [busy, setBusy] = useState(false);
  const act = async (what: 'confirm' | 'reject') => { setBusy(true); const r = await attempt(() => api.post(`/proposals/${p.id}/${what}`), what === 'confirm' ? 'Saved' : 'Discarded'); setBusy(false); if (r) onChange(r); };
  const pending = p.status === 'pending';
  return (
    <div className={`proposal${pending ? '' : ' done'}`}>
      <div className="proposal-head">
        <div className="grow"><b>{pending ? 'Proposed change, waiting for you' : 'Proposed change'}</b><div>{p.summary}</div></div>
        {pending ? <><button disabled={busy} onClick={() => void act('reject')}>Discard</button><button className="primary" disabled={busy} onClick={() => void act('confirm')}>Confirm and save</button></> : <Status value={p.status} />}
      </div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Record</th><th>Change</th><th>Details</th></tr></thead>
          <tbody>{p.preview.slice(0, 60).map((r, i) => {
            const keys = Object.keys(r.after).filter((k) => !r.before || val(r.before[k]) !== val(r.after[k]));
            return (
              <tr key={i}><td className="nowrap"><b>{r.label}</b></td><td>{r.change}</td>
                <td className="diff">{keys.length === 0 ? <span className="muted">no difference</span> : keys.map((k) => <span key={k} style={{ marginRight: 12 }}>{k}: {r.before ? <><del>{val(r.before[k])}</del> </> : null}<ins>{val(r.after[k]).slice(0, 160)}</ins></span>)}</td></tr>
            );
          })}</tbody>
        </table>
      </div>
      {p.preview.length > 60 && <div className="pager">and {p.preview.length - 60} more</div>}
      {p.status === 'failed' && p.result && <div className="notice error" style={{ margin: 10 }}>{p.result}</div>}
    </div>
  );
}

function Steps({ steps, live }: { steps: Step[]; live?: boolean }) {
  if (!steps.length) return live ? <div className="steps row"><span className="spinner" /> Thinking</div> : null;
  const last = steps[steps.length - 1];
  return (
    <details className="steps" open={live}>
      <summary>{live ? <><span className="spinner" style={{ verticalAlign: -2, marginRight: 6 }} />{TOOL[last.tool] ?? last.tool}</> : `How this was worked out: ${steps.length} step${steps.length === 1 ? '' : 's'}`}</summary>
      <ol>{steps.map((s, i) => <li key={i} className={s.ok ? '' : 'bad'}>{TOOL[s.tool] ?? s.tool}: {s.summary}{s.ok ? '' : ' (the assistant then corrected this)'}{s.sql && <pre className="muted">{s.sql}</pre>}</li>)}</ol>
    </details>
  );
}

export function AskPage({ conversationId }: { conversationId: number | null }) {
  const { llm, me } = useSession();
  // in demo mode the chips are the questions that have a recorded answer
  const SUGGESTIONS = llm.replay && llm.examples?.length ? llm.examples : DEFAULT_SUGGESTIONS;
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [convId, setConvId] = useState<number | null>(conversationId);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const convs = useLoad<{ id: number; title: string }[]>(() => api.get('/conversations'), []);
  const waiting = useLoad<Proposal[]>(() => api.get('/proposals?status=pending'), []);
  const end = useRef<HTMLDivElement>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    if (conversationId === convId && msgs.length) return;
    setConvId(conversationId);
    if (conversationId == null) { setMsgs([]); return; }
    api.get(`/conversations/${conversationId}`).then((c) => setMsgs(c.messages)).catch((e) => { toastError(e); go('/ask'); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }, [msgs.length, busy]);

  const ask = async (question: string) => {
    if (!question.trim() || busy) return;
    setQ(''); setBusy(true);
    setMsgs((m) => [...m, { role: 'user', text: question }, { role: 'assistant', text: '', steps: [], pending: true }]);
    const patch = (fn: (m: Msg) => Msg) => setMsgs((m) => m.map((x, i) => (i === m.length - 1 ? fn(x) : x)));
    abort.current = new AbortController();
    try {
      let finished = false;
      await stream('/ask', { question, conversation_id: convId }, (event, data) => {
        if (event === 'step') patch((m) => ({ ...m, steps: [...(m.steps ?? []), data] }));
        else if (event === 'done') {
          finished = true;
          patch(() => ({ role: 'assistant', ...data }));
          if (data.conversation_id && data.conversation_id !== convId) { setConvId(data.conversation_id); window.history.replaceState(null, '', `#/ask/${data.conversation_id}`); window.dispatchEvent(new HashChangeEvent('hashchange')); convs.reload(); }
        } else if (event === 'error') { finished = true; patch((m) => ({ ...m, pending: false, error: data.error })); }
      }, abort.current.signal);
      if (!finished) patch((m) => ({ ...m, pending: false, error: 'The connection closed before the answer arrived. Try again.' }));
    } catch (e) {
      patch((m) => ({ ...m, pending: false, error: (e as Error).name === 'AbortError' ? 'Stopped.' : e instanceof Error ? e.message : 'The assistant failed' }));
    } finally { setBusy(false); }
  };
  const submit = (e: FormEvent) => { e.preventDefault(); void ask(q); };
  const setProposal = (mi: number, p: Proposal) => { setMsgs((m) => m.map((x, i) => (i === mi ? { ...x, proposals: x.proposals?.map((y) => (y.id === p.id ? p : y)) } : x))); waiting.reload(); };
  const inThread = new Set(msgs.flatMap((m) => m.proposals?.map((p) => p.id) ?? []));
  const elsewhere = (waiting.data ?? []).filter((p) => !inThread.has(p.id));

  return (
    <Page title="Ask" sub={llm.replay ? <>Answers are built from queries on the demo lab's data. No language model is connected, so a fixed set of recorded answers is replayed.</> : llm.configured ? <>Answers are built from queries on your lab's data. Using {llm.label}{llm.local ? ', running on this network' : ''}.</> : undefined}>
      <div className="ask">
        <div className="convs no-print">
          <a href="#/ask" className={conversationId == null ? 'on' : ''} onClick={() => { setMsgs([]); setConvId(null); }}><b>New question</b></a>
          {(convs.data ?? []).map((c) => (
            <div key={c.id} className="row" style={{ flexWrap: 'nowrap', gap: 0 }}>
              <a className={`grow${c.id === convId ? ' on' : ''}`} href={`#/ask/${c.id}`} title={c.title}>{c.title}</a>
              <button className="ghost sm" aria-label={`Delete conversation ${c.title}`} onClick={async () => { if (!window.confirm('Delete this conversation? Pinned views and saved changes are kept.')) return; await attempt(() => api.del(`/conversations/${c.id}`)); convs.reload(); if (c.id === convId) go('/ask'); }}><Icon name="close" /></button>
            </div>
          ))}
        </div>
        <div>
          {!llm.configured && (
            <div className="notice warning" style={{ marginBottom: 14 }}>
              No language model is connected yet, so questions cannot be answered. {me.role === 'admin' ? <>Add one in <a href="#/settings">Settings</a>: an Anthropic API key, or a model running on your own computer through Ollama.</> : 'Ask a lab admin to add one in Settings.'} Everything else works without it, including <a href="#/dashboards">dashboards</a>.
            </div>
          )}
          {llm.replay && (
            <div className="notice" style={{ marginBottom: 14 }}>
              <b>Demo mode.</b> This lab has no language model, so Ask replays recorded answers to the questions below. The steps and the wording are replayed. The tables, charts, box maps and curve fits are built from the demo data each time, as they are with a model. Other questions get no answer here. {me.role === 'admin' ? <>To ask anything, connect a model in <a href="#/settings">Settings</a>, or use the MCP server from a desktop assistant.</> : null}
            </div>
          )}
          {elsewhere.length > 0 && (
            <div className="col" style={{ marginBottom: 16 }}>
              <h2>Waiting for you</h2>
              {elsewhere.map((p) => <ProposalCard key={p.id} p={p} onChange={() => waiting.reload()} />)}
            </div>
          )}
          {msgs.length === 0 && (
            <div className="card col">
              <div><h2>Ask about your lab in plain words</h2><p className="muted" style={{ margin: 0 }}>The assistant reads your records, never changes them on its own, and answers with a view you can check, sort, export and pin. Every view shows the queries behind it.</p></div>
              <div className="chips">{SUGGESTIONS.map((s) => <button key={s} className="chip" disabled={!llm.configured || busy} onClick={() => void ask(s)}>{s}<Icon name="go" /></button>)}</div>
            </div>
          )}
          <div className="msgs">
            {msgs.map((m, i) => (m.role === 'user' ? <div key={i} className="msg-user">{m.text}</div> : (
              <div key={i} className="msg-bot">
                <Steps steps={m.steps ?? []} live={m.pending} />
                {m.views?.map((v, vi) => <View key={vi} data={v} actions={<span className="row no-print"><EditViewButton spec={v.spec} /><PinButton spec={v.spec} /></span>} />)}
                {m.proposals?.map((p) => <ProposalCard key={p.id} p={p} onChange={(np) => setProposal(i, np)} />)}
                {m.text && <ReplyText text={m.text} />}
                {m.error && <div className="notice error" role="alert">{m.error}</div>}
                {m.stopped === 'max_steps' && <div className="muted small">The assistant stopped after its step limit.</div>}
              </div>
            )))}
            <div ref={end} />
          </div>
          <div className="composer no-print">
            <form onSubmit={submit}>
              <textarea aria-label="Your question" placeholder={llm.replay ? 'Pick one of the recorded questions, or type one of them' : llm.configured ? 'Ask about samples, storage, experiments or results' : 'Connect a language model in Settings to ask questions'} value={q} disabled={!llm.configured} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void ask(q); } }} />
              {busy ? <button type="button" onClick={() => abort.current?.abort()}>Stop</button> : <button className="primary" disabled={!llm.configured || !q.trim()}>Ask</button>}
            </form>
          </div>
        </div>
      </div>
    </Page>
  );
}
