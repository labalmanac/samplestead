/*
 * The samplestead icon set. Drawn for this app on a 16 px grid: one 1.25 px line, square ends, mitred corners,
 * no fills except a single solid square where a thing is "held". The rules are in docs/brand.md. Add an icon here
 * (never inline in a page, never from an icon library) so the set stays one hand.
 */
const PATHS = {
  // places in the app
  today: 'M2.5 3.5h11v10h-11zM2.5 6.5h11M5.5 2v3M10.5 2v3',
  ask: 'M2.5 3.5h11v9h-11zM5 6.5l2 1.5-2 1.5M8.5 9.5H11',
  dash: 'M2.5 2.5h5v6h-5zM9.5 2.5h4v3h-4zM9.5 7.5h4v6h-4zM2.5 10.5h5v3h-5z',
  samples: 'M5.5 2.5h5v2h-5zM6.5 4.5V12L8 13.5 9.5 12V4.5M6.5 7.5h3',
  scan: 'M2.5 5.5v-3h3M10.5 2.5h3v3M13.5 10.5v3h-3M5.5 13.5h-3v-3M4.5 8h7',
  storage: 'M2.5 2.5h11v11h-11zM6.5 2.5v11M9.5 2.5v11M2.5 6.5h11M2.5 9.5h11',
  inventory: 'M6.5 1.5h3M6.5 1.5V4l-2 2v7.5h7V6l-2-2V1.5M4.5 9.5h7',
  orders: 'M2.5 5.5h11v8h-11zM2.5 5.5l2-3h7l2 3M8 2.5v5',
  notebook: 'M3.5 2.5h9v11h-9zM5.5 2.5v11M7.5 5.5h3M7.5 8.5h3',
  protocols: 'M2.5 3.5H4M2.5 8H4M2.5 12.5H4M6 3.5h7.5M6 8h7.5M6 12.5h5',
  results: 'M2.5 2v11.5H14M4.5 4.5h1.5c3 0 2 6.5 5 6.5h2.5',
  import: 'M8 2v7.5M5 6.5l3 3 3-3M2.5 10.5v3h11v-3',
  types: 'M2.5 3.5h7l4 4.5-4 4.5h-7zM5 7.25h1.5v1.5H5z',
  audit: 'M2.5 2.5h4v4h-4zM9.5 9.5h4v4h-4zM6.5 4.5h5v5',
  equipment: 'M2.5 4.5h11v9h-11zM5 4.5v-2h6v2M5 8h6M8 8v3',
  training: 'M2.5 3.5h11v7h-11zM8 10.5v3M5.5 13.5h5M5 7l2 1.5 4-3',
  deviations: 'M2.5 13.5h11M4.5 13.5v-9h7l-2 2.5 2 2.5h-7',
  changes: 'M2.5 5.5h9M8.5 2.5l3 3-3 3M13.5 10.5h-9M7.5 7.5l-3 3 3 3',
  settings: 'M2.5 4.5H5M7.5 4.5h6M5 3h2.5v3H5zM2.5 11.5H9M11.5 11.5h2M9 10h2.5v3H9z',
  // actions and signs
  close: 'M4 4l8 8M12 4l-8 8',
  up: 'M8 13V3.5M4.5 7L8 3.5 11.5 7',
  down: 'M8 3v9.5M4.5 9L8 12.5 11.5 9',
  go: 'M3 8h9.5M9 4.5L12.5 8 9 11.5',
  check: 'M3 8.5L6.5 12 13 4.5',
  warning: 'M8 2.5l6 11H2zM8 7v3M8 11.5v.5',
  info: 'M2.5 2.5h11v11h-11zM8 7.5v4M8 4.5V5',
} as const;
export type IconName = keyof typeof PATHS;

export function Icon({ name, label }: { name: IconName; label?: string }) {
  return (
    <svg className="ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="square" strokeLinejoin="miter" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <path d={PATHS[name]} />
    </svg>
  );
}

/** The mark: a freezer box seen from above, with one slot held. Every sample has a place. */
export function Mark() {
  const at = [1, 6.5, 12];
  return (
    <svg className="mark" viewBox="0 0 16 16" aria-hidden>
      {at.flatMap((y, r) => at.map((x, c) => <rect key={`${r}${c}`} x={x} y={y} width="3" height="3" className={r === 0 && c === 2 ? 'slot-held' : 'slot-empty'} />))}
    </svg>
  );
}
export function Wordmark() {
  return <><Mark />samplestead</>;
}
