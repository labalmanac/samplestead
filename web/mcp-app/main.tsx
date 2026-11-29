import { App as McpApp } from '@modelcontextprotocol/ext-apps';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { ViewData } from '../../src/shared/viewspec';
import '../src/styles.css';
import { View } from '../src/views/View';

/**
 * The samplestead view, as an MCP App. An MCP host loads this page in a sandboxed frame
 * and hands it the result of the show_view tool. It draws with the same components as the web app.
 */
function isViewData(v: unknown): v is ViewData {
  return !!v && typeof v === 'object' && 'spec' in v && 'queries' in v && 'blocks' in v;
}

function Root() {
  const [data, setData] = useState<ViewData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const app = new McpApp({ name: 'samplestead view', version: '0.1.0' }, {}, { autoResize: true });
    const theme = (t?: string) => { if (t === 'dark' || t === 'light') document.documentElement.dataset.theme = t; };
    app.addEventListener('toolresult', (params) => {
      if (isViewData(params.structuredContent)) { setData(params.structuredContent); setError(null); return; }
      const text = (params.content ?? []).map((c) => (c.type === 'text' ? c.text : '')).join('\n');
      setError(text || 'The view could not be built.');
    });
    app.addEventListener('hostcontextchanged', (ctx) => theme(ctx.theme));
    app.connect().then(() => theme(app.getHostContext()?.theme)).catch((e: unknown) => setError(e instanceof Error ? e.message : 'Could not connect to the host'));
    return () => { void app.close(); };
  }, []);
  if (error) return <div className="notice error" style={{ margin: 8 }}>{error}</div>;
  if (!data) return <div className="empty"><span className="spinner" /> Waiting for the view</div>;
  return <div style={{ padding: 2 }}><View data={data} /></div>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><Root /></StrictMode>);
