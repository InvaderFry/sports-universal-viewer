import { remainingProjection } from '../../worker/src/gameClock';
import type { LeagueCard, PlayerSlot } from './types';

function remainingStarters(starters: PlayerSlot[]): PlayerSlot[] {
  return starters.filter((s) => s.player && (s.game?.state === 'pre' || s.game?.state === 'in' || s.gameStatus === 'unknown'));
}

export function winScenarios(cards: LeagueCard[], week?: number) {
  const scenarios = cards.flatMap((card) => {
    const matchup = card.matchup;
    if (!matchup?.opponent || matchup.status === 'final' || matchup.scoringPeriodComplete || (week && matchup.scoringPeriodId !== week)) return [];
    const mine = remainingStarters(matchup.me.starters);
    const theirs = remainingStarters(matchup.opponent.starters);
    const starters = [...mine, ...theirs];
    const swing = starters.reduce((total, starter) => total + Math.abs(remainingProjection(starter)), 0);
    return [{
      card, matchup, mine, theirs, swing,
      pointsToLead: (Math.round(Math.abs(matchup.margin) * 100) + 1) / 100,
      incompleteProjection: starters.some((s) => s.projected === undefined || s.gameStatus === 'unknown'),
    }];
  });
  return scenarios.sort((a, b) => b.swing - a.swing ||
    (b.mine.length + b.theirs.length) - (a.mine.length + a.theirs.length) ||
    Math.abs(a.matchup.margin) - Math.abs(b.matchup.margin));
}
