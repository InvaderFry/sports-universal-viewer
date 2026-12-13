import { useState } from 'react';
import type { MarginChange } from '../../../worker/src/recap';
import { pts } from '../format';

function describe(value: number) {
  return value === 0 ? 'Tied' : (value > 0 ? 'Up ' : 'Down ') + pts(Math.abs(value));
}

export function MarginHistory({ changes }: { changes: MarginChange[] }) {
  const [selected, setSelected] = useState<{ at: string; occurrence: number }>();
  if (!changes.length) return null;
  // Keep the chosen occurrence when a new observation arrives, even when
  // multiple refreshes have the same timestamp. Undefined follows the latest.
  let occurrence = 0;
  const index = selected ? changes.findIndex(c => c.at === selected.at && occurrence++ === selected.occurrence) : -1;
  const i = index === -1 ? changes.length - 1 : index;
  const change = changes[i];
  const values = [changes[0].from, ...changes.map(c => c.to)];
  const extent = Math.max(1, ...values.map(Math.abs));
  const x = (n: number) => 5 + 310 * n / changes.length;
  const y = (v: number) => 48 - 42 * v / extent;
  const stamp = new Date(change.at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  const text = stamp + ' · ' + describe(change.from) + ' → ' + describe(change.to);
  return (
    <figure className="margin-history">
      <figcaption>Margin over the last {changes.length} recorded {changes.length === 1 ? 'change' : 'changes'}</figcaption>
      <svg viewBox="0 0 320 96" role="img" aria-label={'Matchup margin from ' + describe(values[0]) + ' to ' + describe(values[changes.length])}>
        <path d="M5 48H315" stroke="var(--muted)" strokeDasharray="4 4" />
        <polyline points={values.map((v, n) => x(n) + ',' + y(v)).join(' ')}
          stroke="var(--accent)" strokeWidth="2" fill="none" strokeLinejoin="round" />
        <circle cx={x(i + 1)} cy={y(change.to)} r="4" fill="var(--text)" />
      </svg>
      <div>{text}</div>
      {changes.length > 1 && (
        <input type="range" aria-label="Explore margin changes" aria-valuetext={text}
          min={0} max={changes.length - 1} value={i}
          onChange={e => {
            const n = e.target.valueAsNumber;
            const at = changes[n].at;
            setSelected(n === changes.length - 1 ? undefined : {
              at, occurrence: changes.slice(0, n).filter(c => c.at === at).length,
            });
          }} />
      )}
      <small className="muted">Dashed line marks a tie. Changes are evenly spaced in refresh order.</small>
    </figure>
  );
}
