import { FitResult } from '../shared/viewspec.js';

/**
 * Four-parameter logistic fit for dose-response data:
 *   y = bottom + (top - bottom) / (1 + (x / ic50) ^ hill)
 * Fitted with Levenberg-Marquardt on (bottom, top, log10 ic50, hill).
 * This is plain tested arithmetic. The language model never computes a fit.
 */
export interface Point { dose: number; response: number }

type P = [number, number, number, number];
const model = (x: number, p: P): number => p[0] + (p[1] - p[0]) / (1 + Math.pow(x / Math.pow(10, p[2]), p[3]));

function sse(pts: Point[], p: P): number {
  let s = 0;
  for (const pt of pts) {
    const r = pt.response - model(pt.dose, p);
    s += r * r;
  }
  return s;
}

function solve4(a: number[][], b: number[]): number[] | null {
  const n = 4;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[piv][c])) piv = r;
    if (Math.abs(m[piv][c]) < 1e-14) return null;
    [m[c], m[piv]] = [m[piv], m[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k <= n; k++) m[r][k] -= f * m[c][k];
    }
  }
  return m.map((row, i) => row[n] / m[i][i]);
}

function lm(pts: Point[], start: P): { p: P; err: number; converged: boolean } {
  let p = [...start] as P;
  let err = sse(pts, p);
  let lambda = 1e-2;
  let converged = false;
  for (let iter = 0; iter < 200; iter++) {
    const jtj = Array.from({ length: 4 }, () => [0, 0, 0, 0]);
    const jtr = [0, 0, 0, 0];
    for (const pt of pts) {
      const f0 = model(pt.dose, p);
      const r = pt.response - f0;
      const g = [0, 0, 0, 0];
      for (let k = 0; k < 4; k++) {
        const h = 1e-6 * Math.max(1, Math.abs(p[k]));
        const q = [...p] as P;
        q[k] += h;
        g[k] = (model(pt.dose, q) - f0) / h;
      }
      for (let i = 0; i < 4; i++) {
        jtr[i] += g[i] * r;
        for (let j = 0; j < 4; j++) jtj[i][j] += g[i] * g[j];
      }
    }
    let improved = false;
    for (let tries = 0; tries < 12; tries++) {
      const a = jtj.map((row, i) => row.map((v, j) => (i === j ? v * (1 + lambda) + 1e-12 : v)));
      const step = solve4(a, jtr);
      if (step) {
        const q = p.map((v, i) => v + step[i]) as P;
        const e = sse(pts, q);
        if (Number.isFinite(e) && e < err) {
          const rel = (err - e) / Math.max(err, 1e-300);
          p = q; err = e; lambda = Math.max(lambda / 4, 1e-9); improved = true;
          if (rel < 1e-10) converged = true;
          break;
        }
      }
      lambda *= 4;
    }
    if (!improved) { converged = true; break; }
    if (converged) break;
  }
  return { p, err, converged };
}

export function fit4pl(points: Point[], group = ''): FitResult {
  const pts = points.filter((p) => Number.isFinite(p.dose) && Number.isFinite(p.response) && p.dose > 0);
  const base: FitResult = { group, n: pts.length, ok: false, points: pts };
  const doses = [...new Set(pts.map((p) => p.dose))].sort((a, b) => a - b);
  if (doses.length < 4) return { ...base, reason: 'A fit needs at least 4 different doses above zero' };
  const ys = pts.map((p) => p.response);
  const ymin = Math.min(...ys), ymax = Math.max(...ys);
  if (ymax - ymin < 1e-12) return { ...base, reason: 'The response does not change with dose' };

  // mean response at the lowest and highest dose tells the direction of the curve
  const meanAt = (d: number) => { const v = pts.filter((p) => p.dose === d).map((p) => p.response); return v.reduce((a, b) => a + b, 0) / v.length; };
  const falling = meanAt(doses[0]) > meanAt(doses[doses.length - 1]);
  const logLo = Math.log10(doses[0]), logHi = Math.log10(doses[doses.length - 1]);
  let best: { p: P; err: number; converged: boolean } | null = null;
  for (const frac of [0.5, 0.25, 0.75, 0.1, 0.9]) {
    for (const h of [1, 2, 0.5]) {
      const start: P = [ymin, ymax, logLo + frac * (logHi - logLo), falling ? h : -h];
      const r = lm(pts, start);
      if (!best || r.err < best.err) best = r;
    }
  }
  if (!best) return { ...base, reason: 'The fit did not converge' };
  const [bottom, top, logIc50, hill] = best.p;
  const mean = ys.reduce((a, b) => a + b, 0) / ys.length;
  const sst = ys.reduce((a, y) => a + (y - mean) * (y - mean), 0);
  const r2 = 1 - best.err / sst;
  const ic50 = Math.pow(10, logIc50);
  if (![bottom, top, ic50, hill, r2].every(Number.isFinite)) return { ...base, reason: 'The fit did not converge' };
  // refuse to report a midpoint the data does not bracket
  if (logIc50 < logLo - 1 || logIc50 > logHi + 1) return { ...base, reason: 'The curve midpoint lies outside the tested dose range, so no IC50 is reported', r2 };
  if (r2 < 0.5) return { ...base, reason: `The data does not follow a dose-response curve (R² ${r2.toFixed(2)})`, r2 };
  const curve: Point[] = [];
  for (let i = 0; i <= 60; i++) {
    const d = Math.pow(10, logLo + (i / 60) * (logHi - logLo));
    curve.push({ dose: d, response: model(d, best.p) });
  }
  // report bottom < top regardless of curve direction
  return { ...base, ok: true, bottom: Math.min(bottom, top), top: Math.max(bottom, top), ic50, hill: Math.abs(hill), r2, curve };
}
