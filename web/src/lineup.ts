import type { LeagueCard } from './types';
import { gameWhen } from './format';

export const unavailable = (status?: string) =>
  !!status && ['OUT', 'INACTIVE', 'INJURY_RESERVE', 'IR', 'SUSPENDED', 'SUSPENSION', 'PUP'].includes(status);

export function lineupWarnings(card: LeagueCard, week: number) {
  const m = card.matchup;
  if (card.stale || !m?.opponent || m.scoringPeriodId !== week || m.nflStatusStale ||
      m.scoringPeriodComplete || !['live', 'pre'].includes(m.status)) return [];
  return m.me.starters.flatMap(({ slot, player, game, gameStatus }) => {
    if (!player) return [slot + ' is empty'];
    if (gameStatus === 'unknown') return [];
    if (!game) return [player.name + ' · no game scheduled'];
    if (game.state !== 'pre') return [];
    const status = player.injuryStatus;
    if (!status || (!unavailable(status) && !['QUESTIONABLE', 'DOUBTFUL', 'DAY_TO_DAY'].includes(status))) return [];
    return [player.name + ' · ' + status.replaceAll('_', ' ').toLowerCase() + ' · ' + gameWhen(game)];
  });
}
