import { useEffect, useState } from 'react';
import type { ViewData } from '../../../src/shared/viewspec';
import { useSession } from '../App';
import { api } from '../api';
import { Loading, Page, attempt, go, href, useLoad } from '../ui';
import { View } from '../views/View';
import { PinButton } from './Ask';
import { Attachments } from './Notebook';

export function ResultsPage() {
  const list = useLoad<any[]>(() => api.get('/results'), []);
  return (
    <Page title="Results" sub="Measurements imported from instruments and spreadsheets, linked to samples and to the entry that produced them." actions={<a className="btn primary" href="#/import/results">Import results</a>}>
      <div className="card flush">
        {!list.data ? <Loading what={list} /> : list.data.length === 0 ? <div className="empty">No results yet. Import a CSV or Excel file, or a plate reader grid.</div> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Name</th><th>Assay</th><th>Run date</th><th>Measured</th><th className="num">Values</th><th>Imported by</th></tr></thead>
            <tbody>{list.data.map((r) => <tr key={r.id}><td><a href={href.result_set(r.id)}><b>{r.name}</b></a></td><td>{r.assay}</td><td className="nowrap">{r.run_date ?? ''}</td><td>{r.analytes}</td><td className="num">{r.row_count}</td><td>{r.author}</td></tr>)}</tbody>
          </table></div>
        )}
      </div>
    </Page>
  );
}

/** A result set is shown with the same view catalog the assistant uses: plate map, curve fit and table. */
export function ResultPage({ id }: { id: number }) {
  const { me } = useSession();
  const rs = useLoad<any>(() => api.get(`/results/${id}`), [id]);
  const [view, setView] = useState<ViewData | null>(null);
  useEffect(() => {
    if (!rs.data) return;
    const rows: any[] = rs.data.rows;
    const analytes = [...new Set(rows.map((r) => r.analyte))].slice(0, 3);
    const hasWells = rows.some((r) => r.well), hasDose = rows.some((r) => r.dose != null && r.value != null);
    const maxCol = Math.max(0, ...rows.map((r) => Number(/\d+$/.exec(r.well ?? '')?.[0] ?? 0)));
    const maxRow = Math.max(0, ...rows.map((r) => (r.well ? r.well.charCodeAt(0) - 64 : 0)));
    const size = maxCol > 12 || maxRow > 8 ? 384 : maxCol > 8 || maxRow > 6 ? 96 : maxCol > 6 || maxRow > 4 ? 48 : maxCol > 4 || maxRow > 3 ? 24 : maxCol > 3 || maxRow > 2 ? 12 : 6;
    const queries: { id: string; sql: string }[] = [{ id: 'all', sql: `SELECT s.code AS sample, r.well, r.analyte, r.value, r.text_value, r.unit, r.compound, r.dose, r.dose_unit, r.replicate FROM result r LEFT JOIN sample s ON s.id = r.sample_id WHERE r.result_set_id = ${id} ORDER BY r.id` }];
    const blocks: any[] = [];
    analytes.forEach((a, i) => {
      const lit = `'${String(a).replace(/'/g, "''")}'`;
      if (hasDose) {
        queries.push({ id: `d${i}`, sql: `SELECT compound, dose, value FROM result WHERE result_set_id = ${id} AND analyte = ${lit} AND dose IS NOT NULL AND value IS NOT NULL` });
        blocks.push({ type: 'dose_response', query: `d${i}`, title: `Dose-response: ${a}`.slice(0, 100), dose: 'dose', response: 'value', group: 'compound', dose_label: `Dose${rows.find((r) => r.dose_unit)?.dose_unit ? ` (${rows.find((r) => r.dose_unit).dose_unit})` : ''}`, response_label: String(a).slice(0, 60) });
      }
      if (hasWells) {
        queries.push({ id: `p${i}`, sql: `SELECT well, value, coalesce(compound, '') || CASE WHEN dose IS NOT NULL THEN ' ' || dose || ' ' || coalesce(dose_unit, '') ELSE '' END AS label FROM result WHERE result_set_id = ${id} AND analyte = ${lit} AND well IS NOT NULL` });
        blocks.push({ type: 'plate', query: `p${i}`, title: `Plate map: ${a}`.slice(0, 100), well: 'well', value: 'value', label: 'label', size });
      }
    });
    blocks.push({ type: 'table', query: 'all', title: 'All values' });
    api.post<ViewData>('/views/run', { spec: { title: rs.data.name, queries, blocks } }).then(setView).catch(() => setView(null));
  }, [rs.data, id]);
  const d = rs.data;
  if (!d) return <Loading what={rs} />;
  const canDelete = me.role === 'admin' || d.created_by === me.id;
  return (
    <Page title={d.name} sub={<span className="row"><span>{d.assay}</span>{d.run_date && <span>run {d.run_date}</span>}<span>{d.total} values</span>{d.entry_id && <a href={href.entry(d.entry_id)}>from entry {d.entry_id}</a>}</span>}
      actions={<>
        <a className="btn" href={`/api/export/results/${id}.csv`}>Export CSV</a>
        {canDelete && <button className="danger" onClick={async () => { const reason = window.prompt('Delete this result set and its values? Give the reason. It is recorded in the history with the deletion.')?.trim(); if (!reason) return; if (await attempt(() => api.delWithReason(`/results/${id}`, reason), 'Deleted')) go('/results'); }}>Delete</button>}
      </>}>
      <div className="col gap-lg">
        {d.notes && <div className="card">{d.notes}</div>}
        {view ? <View data={view} title="Overview" actions={<PinButton spec={view.spec} />} /> : <Loading />}
        <div className="card"><h2>Source files</h2><Attachments ownerKind="result_set" ownerId={id} /></div>
      </div>
    </Page>
  );
}
