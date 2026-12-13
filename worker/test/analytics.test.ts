import { expect, it } from 'vitest';
import { completed, contributions, report, summarize, type Result } from '../../web/src/analytics';
import type { LeagueCard, PlayerSlot } from '../src/adapters/types';

const slot = (points: number, position = 'QB', id = '1', label = 'QB'): PlayerSlot => ({
  slot: label, points, player: { name: id, position, providerPlayerId: id, nflTeam: 'KC' },
});
const row: Result = { id: 'a', league: 'A', week: 1, scored: 90, allowed: 89, margin: 1,
  starters: [slot(-1)], bench: [slot(22, 'RB', '3', 'BE'), slot(8, 'QB', '2', 'BE')], faced: [] };

it('separates weeks, completed rounds, inclusive close results and streaks with gaps', () => {
  expect(summarize([row, { ...row, week: 2, scored: 110, margin: 5 },
    { ...row, week: 3, scored: 110, margin: undefined }, { ...row, week: 5, margin: 9 }], 5))
    .toMatchObject({ record: '3–0–0', closeRecord: '2–0–0', longest: 2, mean: 100, deviation: 10 });
  expect(summarize([{ ...row, margin: 0 }], 5).record).toBe('0–0–1');
});

it('uses signed actual scores and restricts hindsight swaps to the same position', () => {
  expect(report(row)).toMatchObject({ bench: 30, swap: { gain: 9 } });
  expect(contributions([row, { ...row, starters: [], faced: [slot(7)] }], true))
    .toEqual([{ name: '1', points: -8, appearances: 2 }]);
});

it('omits stale, other-week, unfinished and bye cards and excludes IR', () => {
  const m = { scoringPeriodId: 1, matchupWeeks: [1], status: 'final', me: { bench: [slot(9, 'RB', '3', 'IR')] }, opponent: {} };
  const cards = [{ matchup: m }, { matchup: m, stale: true }, ...[{ scoringPeriodId: 2 }, { opponent: null },
    { status: 'live' }, { nflStatusStale: true }].map(p => ({ matchup: { ...m, ...p } }))] as LeagueCard[];
  expect(completed(cards, 1)).toMatchObject([{ bench: [] }]);
});
