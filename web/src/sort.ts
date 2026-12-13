import type { LeagueCard } from './types';

export type SortKey = 'margin' | 'projected' | 'league';

export function sortCards(cards: LeagueCard[], key: SortKey, pinned: ReadonlySet<string> = new Set()): LeagueCard[] {
  const score = (c: LeagueCard) => {
    const m = c.matchup;
    if (!m) return Infinity;
    if (m.noMatchup) return 20_000; // no game this round: below finished games
    const v = key === 'projected' ? m.projectedMargin ?? m.margin : m.margin;
    return Math.abs(v) + (m.status === 'final' ? 10_000 : 0); // finished games sink
  };
  return [...cards].sort((a, b) => Number(pinned.has(b.leagueId)) - Number(pinned.has(a.leagueId)) ||
    (key === 'league' ? 0 : score(a) - score(b)));
}
