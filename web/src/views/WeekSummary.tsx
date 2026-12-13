import { lineupWarnings } from '../lineup';
import { useContext } from 'react';
import { Preferences } from '../preferences';

import type { LeagueCard, Matchup } from '../types';

function record(margins: number[]) {
  const wins = margins.filter(m => m > 0).length;
  const losses = margins.filter(m => m < 0).length;
  const ties = margins.length - wins - losses;
  return [wins, losses, ...(ties ? [ties] : [])].join('–');
}

export function WeekSummary({ cards, week }: { cards: LeagueCard[]; week: number }) {
  const { close } = useContext(Preferences);
  const games: Matchup[] = [];
  let excluded = 0;
  for (const card of cards) {
    const m = card.matchup;
    if (!m || m.scoringPeriodId !== week || card.stale) excluded++;
    else if (m.opponent) games.push(m);
  }
  if (!games.length) return null;

  const finals = games.filter(m => m.status === 'final');
  const live = games.filter(m => m.status === 'live' && !m.scoringPeriodComplete);
  const projections = games.flatMap(m => {
    if (m.status === 'final') return [m.margin];
    if (m.projectedMargin === undefined || m.status === 'unknown' ||
        m.matchupWeeks.some(w => w > week)) return [];
    return [m.projectedMargin];
  });
  return (
    <section className="week-summary" aria-label="Weekly summary">
      <div className="week-stats">
        <div>Final record<strong>{finals.length ? record(finals.map(m => m.margin)) : '—'}</strong></div>
        <div>Projected record<strong>{projections.length ? record(projections) : '—'}</strong></div>
        <div>Leading live<strong>{live.filter(m => m.margin > 0).length} of {live.length}</strong></div>
        <div>Within {close} live<strong>{live.filter(m => Math.abs(m.margin) <= close).length}</strong></div>
      </div>
      {projections.length < games.length && <small>Projected record covers {projections.length} of {games.length} matchups. </small>}
      {excluded > 0 && <small>Excluded {excluded} with stale, missing or other-week scores.</small>}
      {cards.map(card => {
        const warnings = lineupWarnings(card, week);
        return warnings.length > 0 && (
          <div className="lineup-check" key={card.leagueId}>
            <a href={`#/m/${encodeURIComponent(card.leagueId)}`}>Check lineup · {card.leagueName}</a>
            <ul>{warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>
          </div>
        );
      })}
    </section>
  );
}
