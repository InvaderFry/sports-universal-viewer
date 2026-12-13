import type { Coverage, Matchup } from './adapters/types';

function liveGames(m: Matchup) {
  if (m.nflStatusStale) return [];
  return [...m.me.starters, ...(m.opponent?.starters ?? [])].flatMap(s =>
    s.game?.state === 'in' ? [s.game.nflGameId] : []);
}

/** Count successful observations, independent of scoring activity. */
export function observe(previous: Matchup | undefined, prior: Coverage | undefined, m: Matchup, at: string, scheduled = false): Coverage {
  const same = previous && previous.scoringPeriodId === m.scoringPeriodId &&
    previous.matchupPeriodId === m.matchupPeriodId && previous.me.teamId === m.me.teamId &&
    previous.opponent?.teamId === m.opponent?.teamId;
  const base = same ? prior : undefined;
  const next: Coverage = base ? { ...base, last: at, count: base.count + 1 }
    : { first: at, last: at, count: 1, gaps: 0 };
  if (scheduled) next.scheduled = at;
  // Ignore breaks between game windows. A long interval only counts
  // when the same starter's NFL game was live at both ends.
  if (base && previous && Date.parse(at) - Date.parse(base.last) > 300_000) {
    const games = liveGames(m);
    if (liveGames(previous).some(id => games.includes(id))) {
      next.gaps++;
      next.latestGap = { from: base.last, to: at };
    }
  }
  if (!next.firstFinal && m.opponent && m.status === 'final' && !m.nflStatusStale) {
    next.firstFinal = { me: m.me.points, opponent: m.opponent.points, at };
  }
  return next;
}
