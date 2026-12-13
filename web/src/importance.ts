import type { RootingImpact, RootingPlayer } from '../../worker/src/rooting';
import type { LeagueCard } from './types';

export interface WinImpact { total: number; weighted: boolean; effects: Map<RootingImpact, number> }

export function importance(cards: LeagueCard[], players: RootingPlayer[], weights: Record<string, number> = {}) {
  const byLeague = new Map(cards.map(c => [c.leagueId, c]));
  const result = new Map<RootingPlayer, WinImpact>();
  for (const player of players) {
    if (player.state !== 'in' && player.state !== 'pre') continue;
    const effects = new Map<RootingImpact, number>();
    // The six-point scenario applies simultaneously to both lineups.
    // If they share a player in one league, the matchup margin cannot change.
    const sides = new Map<string, number>();
    for (const i of player.impacts) {
      sides.set(i.leagueId, (sides.get(i.leagueId) ?? 0) + (i.side === 'me' ? 1 : -1));
    }
    let total = 0;
    let weighted = false;
    for (const impact of player.impacts) {
      const card = byLeague.get(impact.leagueId);
      if (card?.matchup?.scoringPeriodId !== player.scoringPeriodId) continue;
      if (sides.get(impact.leagueId) === 0) {
        effects.set(impact, 0);
        continue;
      }
      const model = card.stale ? undefined : card.estimate;
      if (!model) continue;
      const effect = impact.side === 'me' ? model.gain : model.loss;
      const weight = weights[impact.leagueId] ?? 1;
      weighted ||= weight !== 1;
      total += effect * weight;
      effects.set(impact, effect);
    }
    if (effects.size) result.set(player, { total, weighted, effects });
  }
  return result;
}
