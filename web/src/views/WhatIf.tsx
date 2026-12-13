import { useState } from 'react';
import { remainingProjection } from '../../../worker/src/gameClock';
import type { PlayerSlot } from '../types';
import { pts } from '../format';

function rows(slots: PlayerSlot[], side: string) {
  return slots.map(s => ({
    id: side + s.player!.providerPlayerId,
    name: s.player!.name,
    estimate: s.projected === undefined || !s.game ? '' : pts(remainingProjection(s)),
  }));
}

export function WhatIf({ mine, theirs, margin }: { mine: PlayerSlot[]; theirs: PlayerSlot[]; margin: number }) {
  const [edits, setEdits] = useState<Record<string, string>>({});
  const groups = [
    { label: 'Your players', sign: 1, players: rows(mine, 'me') },
    { label: 'Opponent', sign: -1, players: rows(theirs, 'opp') },
  ];
  if (!mine.length && !theirs.length) return null;
  let cents = Math.round(margin * 100);
  let missing = false;
  for (const group of groups) {
    for (const p of group.players) {
      const value = edits[p.id] ?? p.estimate;
      if (!value || !Number.isFinite(Number(value))) missing = true;
      else cents += group.sign * Math.round(Number(value) * 100);
    }
  }
  return (
    <details className="scenario">
      <summary>What if?</summary>
      <p>Adjust points still to come this week. Your edits apply only here. Live scores and unedited estimates keep updating.</p>
      {groups.map(group => group.players.length > 0 && (
        <fieldset key={group.label}>
          <legend>{group.label}</legend>
          {group.players.map(p => (
            <label key={p.id}>{p.name}
              <input type="number" step="0.01" placeholder="Points" value={edits[p.id] ?? p.estimate}
                onChange={e => setEdits({ ...edits, [p.id]: e.target.value })} />
            </label>
          ))}
        </fieldset>
      ))}
      <div>
        <output className={missing || !cents ? '' : cents > 0 ? 'up' : 'down'}>
          {missing ? 'Enter all remaining points' : cents === 0 ? 'Tied' :
            (cents > 0 ? 'Ahead by ' : 'Behind by ') + pts(Math.abs(cents) / 100)}
        </output>
        <button className="btn" onClick={() => setEdits({})}>Reset estimates</button>
      </div>
    </details>
  );
}
