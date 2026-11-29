import { Ctx, audit } from './audit.js';
import { DB, all, bad, get, notFound, now, run, tx } from './db.js';
import { parseViewSpec, ViewSpec } from '../shared/viewspec.js';

export interface Dashboard { id: number; name: string; created_by: number | null; created_at: string }
export interface PinnedView { id: number; dashboard_id: number; title: string; spec: ViewSpec; sort: number; created_at: string }

export function listDashboards(db: DB) {
  return all<Dashboard & { view_count: number }>(db, 'SELECT d.*, (SELECT count(*) FROM pinned_view p WHERE p.dashboard_id = d.id) view_count FROM dashboard d ORDER BY d.name');
}
export function getDashboard(db: DB, id: number) {
  const d = get<Dashboard>(db, 'SELECT * FROM dashboard WHERE id = ?', id);
  if (!d) throw notFound('Dashboard');
  const views = all(db, 'SELECT * FROM pinned_view WHERE dashboard_id = ? ORDER BY sort, id', id).map((v) => ({ ...v, spec: JSON.parse(v.spec as string) })) as unknown as PinnedView[];
  return { ...d, views };
}
export function createDashboard(ctx: Ctx, name: string): Dashboard {
  const n = String(name ?? '').trim();
  if (!n) throw bad('Dashboard name is required');
  return tx(ctx.db, () => {
    const { id } = run(ctx.db, 'INSERT INTO dashboard (name, created_by, created_at) VALUES (?,?,?)', n, ctx.actor.id, now());
    audit(ctx, 'create', 'dashboard', id, null, { name: n });
    return get<Dashboard>(ctx.db, 'SELECT * FROM dashboard WHERE id = ?', id)!;
  });
}
export function renameDashboard(ctx: Ctx, id: number, name: string): void {
  const n = String(name ?? '').trim();
  if (!n) throw bad('Dashboard name is required');
  tx(ctx.db, () => {
    const d = getDashboard(ctx.db, id);
    run(ctx.db, 'UPDATE dashboard SET name = ? WHERE id = ?', n, id);
    audit(ctx, 'update', 'dashboard', id, { name: d.name }, { name: n });
  });
}
export function deleteDashboard(ctx: Ctx, id: number): void {
  tx(ctx.db, () => {
    const d = getDashboard(ctx.db, id);
    run(ctx.db, 'DELETE FROM pinned_view WHERE dashboard_id = ?', id);
    run(ctx.db, 'DELETE FROM dashboard WHERE id = ?', id);
    audit(ctx, 'delete', 'dashboard', id, { name: d.name, views: d.views.map((v) => v.title) }, null);
  });
}
/** Pin a view. The spec is validated again here, so a stored view can always be re-run. */
export function pinView(ctx: Ctx, dashboardId: number, rawSpec: unknown, title?: string): PinnedView {
  const spec = parseViewSpec(rawSpec);
  return tx(ctx.db, () => {
    getDashboard(ctx.db, dashboardId);
    const sort = (get<{ m: number | null }>(ctx.db, 'SELECT max(sort) m FROM pinned_view WHERE dashboard_id = ?', dashboardId)!.m ?? 0) + 1;
    const t = (title ?? spec.title).trim() || 'Untitled view';
    const { id } = run(ctx.db, 'INSERT INTO pinned_view (dashboard_id, title, spec, sort, created_by, created_at) VALUES (?,?,?,?,?,?)',
      dashboardId, t, JSON.stringify(spec), sort, ctx.actor.id, now());
    audit(ctx, 'pin', 'dashboard', dashboardId, null, { pinned_view_id: id, title: t });
    return { id, dashboard_id: dashboardId, title: t, spec, sort, created_at: now() };
  });
}
/** Replace the spec or title of a pinned view, for example after editing it by hand. */
export function updatePin(ctx: Ctx, viewId: number, input: { spec?: unknown; title?: string }): { id: number; title: string; spec: ViewSpec } {
  return tx(ctx.db, () => {
    const v = get<{ dashboard_id: number; title: string; spec: string }>(ctx.db, 'SELECT dashboard_id, title, spec FROM pinned_view WHERE id = ?', viewId);
    if (!v) throw notFound('Pinned view');
    const spec = input.spec === undefined ? (JSON.parse(v.spec) as ViewSpec) : parseViewSpec(input.spec);
    const title = (input.title ?? (input.spec === undefined ? v.title : spec.title)).trim() || 'Untitled view';
    run(ctx.db, 'UPDATE pinned_view SET title = ?, spec = ? WHERE id = ?', title, JSON.stringify(spec), viewId);
    audit(ctx, 'update', 'dashboard', v.dashboard_id, { pinned_view_id: viewId, title: v.title }, { pinned_view_id: viewId, title });
    return { id: viewId, title, spec };
  });
}
export function unpinView(ctx: Ctx, viewId: number): void {
  tx(ctx.db, () => {
    const v = get<{ dashboard_id: number; title: string }>(ctx.db, 'SELECT dashboard_id, title FROM pinned_view WHERE id = ?', viewId);
    if (!v) throw notFound('Pinned view');
    run(ctx.db, 'DELETE FROM pinned_view WHERE id = ?', viewId);
    audit(ctx, 'unpin', 'dashboard', v.dashboard_id, { pinned_view_id: viewId, title: v.title }, null);
  });
}
export function reorderViews(ctx: Ctx, dashboardId: number, order: number[]): void {
  tx(ctx.db, () => {
    order.forEach((id, i) => run(ctx.db, 'UPDATE pinned_view SET sort = ? WHERE id = ? AND dashboard_id = ?', i + 1, id, dashboardId));
  });
}
