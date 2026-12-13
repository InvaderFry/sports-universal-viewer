import { useMemo, useState } from 'react';
import type { LeagueCard } from '../types';
import { exposure, type Exposure } from '../exposure';

const counts = {
  rostered: (p: Exposure) => p.starts.length + p.bench.length,
  starting: (p: Exposure) => p.starts.length,
  facing: (p: Exposure) => p.against.length,
  conflict: (p: Exposure) => p.starts.length && p.against.length ? p.starts.length + p.against.length : 0,
};

export function ExposurePanel({ cards, week }: { cards: LeagueCard[]; week: number }) {
  const [sort, setSort] = useState<keyof typeof counts>('rostered');
  const [open, setOpen] = useState(false);
  const { leagues, players } = useMemo(() => exposure(cards, week), [cards, week]);
  if (!leagues) return null;
  const count = counts[sort];
  const rows = players.filter(count).sort((a, b) => count(b) - count(a) || a.name.localeCompare(b.name));
  return (
    <details className="exposure" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>Player exposure · week {week}</summary>
      {open && <>
        <p className="muted">Across {leagues} of {cards.length} leagues with fresh scores for this week. Rostered includes your bench. Expand a player for league names.</p>
        <select aria-label="Rank exposure" value={sort} onChange={e => setSort(e.target.value as typeof sort)}>
          <option value="rostered">Most rostered</option>
          <option value="starting">Most started</option>
          <option value="facing">Facing most often</option>
          <option value="conflict">Starting on both sides</option>
        </select>
        {!rows.length && <p>No players in this group.</p>}
        {rows.map(p => (
          <details key={p.id}>
            <summary>
              <b>{p.name}</b> · {p.team}
              <span>{Math.round(counts.rostered(p) * 100 / leagues)}% rostered · {p.starts.length} starting · {p.against.length} against</span>
            </summary>
            {p.starts.length > 0 && <p>Starting for you · {p.starts.join(', ')}</p>}
            {p.bench.length > 0 && <p>On your bench · {p.bench.join(', ')}</p>}
            {p.against.length > 0 && <p>Starting against you · {p.against.join(', ')}</p>}
          </details>
        ))}
      </>}
    </details>
  );
}
