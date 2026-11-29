import { useState } from 'react';

export interface BoxCell { position: string; sample: { id: number; code: string; name: string; type: string; status: string } | null }
export interface BoxData { location: { id: number; name: string; path?: string }; rows: number; cols: number; cells: BoxCell[]; unplaced?: { id: number; code: string; name: string }[] }

const rowLabel = (i: number) => String.fromCharCode(65 + i);

export function BoxGrid({ box, highlight = [], selected, targets, onCell }: {
  box: BoxData; highlight?: (number | string)[]; selected?: string | null; targets?: boolean; onCell?: (cell: BoxCell) => void;
}) {
  const [hover, setHover] = useState<BoxCell | null>(null);
  const hl = new Set(highlight.map(String));
  const by = new Map(box.cells.map((c) => [c.position, c]));
  const dense = box.cols > 12;
  return (
    <div>
      <div className={`gridbox${dense ? ' dense' : ''}`} style={{ gridTemplateColumns: `18px repeat(${box.cols}, max-content)` }} role="grid" aria-label={`${box.location.name}, ${box.rows} by ${box.cols}`}>
        <div />
        {Array.from({ length: box.cols }, (_, c) => <div key={c} className="hdr">{c + 1}</div>)}
        {Array.from({ length: box.rows }, (_, r) => [
          <div key={`h${r}`} className="hdr">{rowLabel(r)}</div>,
          ...Array.from({ length: box.cols }, (_, c) => {
            const pos = `${rowLabel(r)}${c + 1}`;
            const cell = by.get(pos) ?? { position: pos, sample: null };
            const s = cell.sample;
            const isHl = !!s && (hl.has(String(s.id)) || hl.has(s.code));
            const cls = ['slot', s ? 'full' : '', s && (s.status === 'depleted' || s.status === 'discarded') ? 'off' : '', isHl ? 'hl' : '', !s && targets ? 'target' : '', selected === pos ? 'sel' : ''].filter(Boolean).join(' ');
            const clickable = !!onCell && (!!s || targets);
            return (
              <button key={pos} type="button" className={cls} disabled={!clickable} style={clickable ? undefined : { cursor: 'default', opacity: 1 }} aria-label={s ? `${pos}: ${s.code} ${s.name}, ${s.status}` : `${pos}: empty`}
                onMouseEnter={() => setHover(cell)} onFocus={() => setHover(cell)} onMouseLeave={() => setHover(null)} onClick={() => onCell?.(cell)}>
                {s ? s.code.replace(/^([A-Z]+)-0*/, '$1 ') : ''}
              </button>
            );
          }),
        ])}
      </div>
      <div className="hover-read" aria-live="polite">
        {hover ? (hover.sample ? <><b>{hover.position}</b> · {hover.sample.code} · {hover.sample.name} · {hover.sample.status.replace('_', ' ')}</> : <><b>{hover.position}</b> · empty</>) : <span>{box.cells.filter((c) => c.sample).length} of {box.rows * box.cols} slots used{hl.size ? ' · filled slots are the ones this view is about' : ''}</span>}
      </div>
    </div>
  );
}
