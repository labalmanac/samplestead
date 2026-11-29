import qrcode from 'qrcode-generator';
import { useMemo } from 'react';
import { api } from '../api';
import { Loading, Page, useLoad } from '../ui';
import type { SampleRow } from './Samples';

function Qr({ text }: { text: string }) {
  const { n, path } = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(text); qr.make();
    const n = qr.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    return { n, path: d };
  }, [text]);
  return <svg viewBox={`-1 -1 ${n + 2} ${n + 2}`} shapeRendering="crispEdges" role="img" aria-label={`QR code for ${text}`}><rect x={-1} y={-1} width={n + 2} height={n + 2} fill="white" /><path d={path} fill="black" /></svg>;
}

export function LabelsPage({ ids }: { ids: string }) {
  const list = useLoad<{ rows: SampleRow[] }>(() => api.get(`/samples?ids=${ids.split(',').filter((x) => /^\d+$/.test(x)).join(',')}&limit=500&sort=code:asc`), [ids]);
  if (!list.data) return <Loading what={list} />;
  return (
    <Page title="Labels" sub="62 × 29 mm labels. The QR code holds the sample code, so any scanner or phone camera reads it back." actions={<button className="primary" onClick={() => window.print()}>Print</button>}>
      <div className="qr-labels">
        {list.data.rows.map((s) => (
          <div className="qr-label" key={s.id}>
            <Qr text={s.code} />
            <div className="t"><b>{s.code}</b>{s.name.slice(0, 40)}<br />{s.type}{s.lot ? ` · lot ${s.lot}` : ''}<br />{s.created_at.slice(0, 10)}{s.expires_on ? ` · exp ${s.expires_on}` : ''}</div>
          </div>
        ))}
      </div>
      {list.data.rows.length === 0 && <div className="card empty">Select samples on the Samples page, then choose Print labels.</div>}
    </Page>
  );
}
