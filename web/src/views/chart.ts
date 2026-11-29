import type { Block, FitResult, QueryResult } from '../../../src/shared/viewspec';
import { cssVar } from './format';

type ChartBlock = Extract<Block, { type: 'chart' }>;
type DoseBlock = Extract<Block, { type: 'dose_response' }>;
type Axis = ChartBlock['x'];
type VL = Record<string, any>;

const TIME_UNIT: Record<string, string> = { day: 'yearmonthdate', week: 'yearweek', month: 'yearmonth', year: 'year' };

/** Series are told apart by shape as well as colour, so a chart still reads in greyscale print and for colour-blind readers. */
const SHAPES = ['circle', 'square', 'triangle-up', 'diamond', 'cross', 'triangle-down', 'triangle-right', 'triangle-left'];

export function palette() {
  return {
    series: [1, 2, 3, 4, 5, 6, 7, 8].map((i) => cssVar(`--s${i}`)),
    seq: [cssVar('--seq-lo'), cssVar('--seq-hi')],
    surface: cssVar('--surface'), text: cssVar('--text'), text2: cssVar('--text-2'), grid: cssVar('--grid'), axis: cssVar('--border-strong'), font: cssVar('--font'), mono: cssVar('--mono'),
  };
}

/** The chart theme. Every chart in the app, hand-built or built by the assistant, is drawn with it. See docs/brand.md. */
function config(p: ReturnType<typeof palette>): VL {
  return {
    background: 'transparent', font: p.font,
    view: { stroke: null },
    axis: { labelColor: p.text2, titleColor: p.text2, titleFont: p.font, titleFontWeight: 500, titleFontSize: 12, labelFontSize: 11.5, gridColor: p.grid, domainColor: p.axis, tickColor: p.axis, tickSize: 4, labelLimit: 150, titlePadding: 8 },
    axisQuantitative: { labelFont: p.mono, labelFontSize: 10.5 },
    axisTemporal: { labelFont: p.mono, labelFontSize: 10.5 },
    axisX: { grid: false, labelAngle: 0, labelOverlap: 'parity' },
    axisY: { domain: false, ticks: false, labelPadding: 6 },
    legend: { labelColor: p.text, titleColor: p.text2, titleFontWeight: 500, labelFontSize: 12, symbolSize: 70, symbolStrokeWidth: 1.5, orient: 'top', direction: 'horizontal', title: null, labelLimit: 180 },
    header: { labelColor: p.text, titleColor: p.text2, labelFontWeight: 600 },
    range: { category: p.series, heatmap: p.seq, ramp: p.seq, symbol: SHAPES },
    bar: { cornerRadius: 0 },
    line: { strokeWidth: 1.75, strokeCap: 'butt', strokeJoin: 'round' },
    point: { size: 60, filled: true, stroke: p.surface, strokeWidth: 1.25, opacity: 1 },
    boxplot: { size: 22, median: { color: p.surface, strokeWidth: 2 }, ticks: true },
    errorbar: { ticks: { size: 5 }, color: p.text2 },
  };
}

function enc(a: Axis, name: string, extra: VL = {}): VL {
  const e: VL = { field: name, type: a.kind, title: a.label ?? a.field };
  if (a.aggregate) { e.aggregate = a.aggregate; if (a.aggregate === 'count') { delete e.field; e.type = 'quantitative'; e.title = a.label ?? 'Count'; } }
  if (a.scale === 'log' && a.kind === 'quantitative') e.scale = { type: 'log' };
  if (a.bin && a.kind === 'quantitative') e.bin = { maxbins: 24 };
  if (a.time_unit && a.kind === 'temporal') e.timeUnit = TIME_UNIT[a.time_unit];
  return { ...e, ...extra };
}

/** Rows become objects keyed f0, f1 … so column names with odd characters cannot break the chart. */
export function toRecords(q: QueryResult): { values: Record<string, unknown>[]; key: (field: string) => string } {
  const key = (field: string) => `f${q.columns.indexOf(field)}`;
  const values = q.rows.map((r) => Object.fromEntries(r.map((v, i) => [`f${i}`, v])));
  return { values, key };
}

/** Turn a chart block into a Vega-Lite spec. The model picks from fixed options; this code writes the grammar. */
export function chartSpec(b: ChartBlock, q: QueryResult): VL {
  const p = palette();
  const { values, key } = toRecords(q);
  const horizontalBars = b.mark === 'bar' && b.x.kind === 'quantitative' && b.y.kind !== 'quantitative';
  const catAxis = horizontalBars ? b.y : b.x;
  const valAxis = horizontalBars ? b.x : b.y;
  const sortFor = (a: Axis, other: 'x' | 'y'): VL => {
    if (a.kind === 'quantitative' || a.kind === 'temporal') return {};
    if (a.sort === 'by_value') return { sort: `-${other}` };
    if (a.sort === 'ascending' || a.sort === 'descending') return { sort: a.sort };
    return { sort: null }; // keep the order the query returned
  };
  const x = enc(b.x, key(b.x.field), sortFor(b.x, 'y'));
  const y = enc(b.y, key(b.y.field), sortFor(b.y, 'x'));
  if (b.x.kind === 'nominal' || b.x.kind === 'ordinal') x.axis = { labelAngle: new Set(values.map((v) => v[key(b.x.field)])).size > 8 ? -40 : 0 };
  if (b.mark !== 'heatmap' && valAxis.kind === 'quantitative' && valAxis.scale !== 'log' && b.mark !== 'bar' && b.mark !== 'area') (horizontalBars ? x : y).scale = { zero: false };

  const encoding: VL = { x, y };
  const seriesCount = b.color ? new Set(values.map((v) => v[key(b.color!.field)])).size : 1;
  if (b.mark === 'heatmap') {
    const c = b.color ?? { field: b.y.field };
    encoding.color = { field: key(c.field), type: 'quantitative', title: ('label' in c && c.label) || c.field, legend: { orient: 'right', direction: 'vertical', gradientLength: 120, title: ('label' in c && c.label) || c.field } };
  } else if (b.color) {
    const kind = b.color.kind ?? 'nominal';
    encoding.color = { field: key(b.color.field), type: kind, title: b.color.label ?? b.color.field, ...(kind === 'quantitative' ? { legend: { orient: 'right', direction: 'vertical' } } : {}) };
    if (b.mark === 'point' && kind !== 'quantitative') {
      const inLegend = { expr: "scale('color', datum.value)" };
      encoding.shape = { field: key(b.color.field), type: 'nominal', title: b.color.label ?? b.color.field, legend: { symbolFillColor: inLegend, symbolStrokeColor: inLegend, symbolOpacity: 1 } };
      encoding.color.legend = null;
    }
    if (b.mark === 'bar' && b.stack === false && kind !== 'quantitative') encoding[horizontalBars ? 'yOffset' : 'xOffset'] = { field: key(b.color.field) };
    if (b.mark === 'bar' || b.mark === 'area') (horizontalBars ? x : y).stack = b.stack === false ? null : 'zero';
  } else {
    encoding.color = { value: p.text }; // one series is drawn in ink: there is nothing to tell apart, so no colour is spent
  }

  let mark: VL;
  switch (b.mark) {
    case 'bar': {
      // thin bars: capped at 24px, so a chart with three categories does not turn into three slabs
      const discrete = catAxis.kind !== 'quantitative' && catAxis.kind !== 'temporal' && !catAxis.bin;
      const grouped = !!b.color && b.stack === false;
      mark = { type: 'bar', tooltip: true, ...(discrete ? (grouped ? { [horizontalBars ? 'height' : 'width']: { band: 0.8 } } : { size: horizontalBars ? 16 : 24 }) : {}), ...(b.color ? { stroke: p.surface, strokeWidth: 1 } : {}) };
      break;
    }
    case 'line': mark = { type: 'line', tooltip: true, point: values.length <= 60 ? { size: 50, filled: true, stroke: p.surface, strokeWidth: 1.25 } : false }; break;
    case 'area': mark = { type: 'area', tooltip: true, opacity: b.color ? 0.75 : 0.15, line: { strokeWidth: 1.75 } }; break;
    case 'point': mark = { type: 'point', tooltip: true }; break;
    case 'boxplot': mark = { type: 'boxplot', extent: 'min-max' }; break;
    case 'heatmap': mark = { type: 'rect', tooltip: true, stroke: p.surface, strokeWidth: 2 }; break;
  }

  let inner: VL = { mark, encoding };
  if (b.error_bars && b.mark !== 'boxplot' && b.mark !== 'heatmap' && valAxis.kind === 'quantitative') {
    const v = horizontalBars ? 'x' : 'y';
    const meanEnc = { ...encoding, [v]: { ...encoding[v], aggregate: 'mean', title: `${valAxis.label ?? valAxis.field} (mean ± SD)` } };
    const errEnc: VL = { x: { ...encoding.x }, y: { ...encoding.y } };
    delete errEnc[v].aggregate; delete errEnc[v].stack;
    errEnc[v].title = meanEnc[v].title;
    if (b.color && encoding.xOffset) errEnc.xOffset = encoding.xOffset;
    if (b.color && b.mark !== 'bar') errEnc.color = encoding.color;
    inner = { layer: [{ mark, encoding: meanEnc }, { mark: { type: 'errorbar', extent: 'stdev' }, encoding: errEnc }] };
  }

  const height = horizontalBars ? { step: 30 } : 280;
  const base: VL = { $schema: 'https://vega.github.io/schema/vega-lite/v5.json', data: { values }, config: config(p) };
  if (seriesCount < 2 && b.mark !== 'heatmap') base.config.legend.disable = true;
  if (b.facet) return { ...base, facet: { field: key(b.facet.field), type: 'nominal', title: null }, columns: 3, spec: { ...inner, width: 230, height: 180 }, resolve: { scale: { y: 'shared' } } };
  return { ...base, ...inner, width: 'container', height, autosize: { type: 'fit-x', contains: 'padding' } };
}

/** Points come from the query, the curve from the app's own fit. */
export function doseResponseSpec(b: DoseBlock, fits: FitResult[]): VL {
  const p = palette();
  const points = fits.flatMap((f) => f.points.map((pt) => ({ group: f.group || 'all', dose: pt.dose, response: pt.response })).filter((pt) => pt.dose > 0));
  const curve = fits.flatMap((f) => (f.ok && f.curve ? f.curve.map((pt) => ({ group: f.group || 'all', dose: pt.dose, response: pt.response })) : []));
  const mids = fits.filter((f) => f.ok && f.ic50).map((f) => ({ group: f.group || 'all', dose: f.ic50 }));
  const color: VL = { field: 'group', type: 'nominal', title: null, sort: fits.map((f) => f.group || 'all') };
  // one legend: it is drawn from the shapes and takes each entry's colour from the colour scale
  const inLegend = { expr: "scale('color', datum.value)" };
  const shape = { ...color, legend: { symbolFillColor: inLegend, symbolStrokeColor: inLegend, symbolOpacity: 1 } };
  color.legend = null;
  const x = { field: 'dose', type: 'quantitative', scale: { type: 'log' }, title: b.dose_label ?? b.dose, axis: { grid: false, format: '~g', tickCount: 6 } };
  const y = { field: 'response', type: 'quantitative', title: b.response_label ?? b.response, scale: { zero: false } };
  const cfg = config(p);
  if (fits.length < 2) cfg.legend.disable = true;
  return {
    $schema: 'https://vega.github.io/schema/vega-lite/v5.json', config: cfg, width: 'container', height: 300, autosize: { type: 'fit-x', contains: 'padding' },
    layer: [
      { data: { values: mids }, mark: { type: 'rule', strokeDash: [3, 3], strokeWidth: 1, opacity: 0.8 }, encoding: { x: { ...x }, color } },
      { data: { values: curve }, mark: { type: 'line', strokeWidth: 1.75, interpolate: 'monotone' }, encoding: { x, y, color } },
      { data: { values: points }, mark: { type: 'point', tooltip: true, size: 64, filled: true, stroke: p.surface, strokeWidth: 1.25 }, encoding: { x, y, color, shape } },
    ],
  };
}
