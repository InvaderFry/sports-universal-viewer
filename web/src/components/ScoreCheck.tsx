import { pts } from '../format';
import type { Matchup } from '../types';

export function ScoreCheck({ matchup }: { matchup: Matchup }) {
  const differences = [matchup.me, matchup.opponent].flatMap(side => {
    const scores = side?.scoreDifference;
    if (!side || !scores) return [];
    const fields = [
      ['Starters', scores.starters], ['Roster', scores.roster],
      ['Scoring period', scores.period], ['Live total', scores.live],
    ] as const;
    return [<div key={side.teamId}>
      <b>{side.name}</b>
      {fields.map(([label, value]) => value !== undefined &&
        <div className="metric" key={label}><span>{label}</span><b>{pts(value)}</b></div>)}
    </div>];
  });
  if (!differences.length) return null;
  return <details className="score-check">
    <summary>Week {matchup.scoringPeriodId} · ESPN totals differ</summary>
    <p>Updates can arrive at different times. Check ESPN for adjustments if the difference persists.</p>
    {differences}
  </details>;
}
