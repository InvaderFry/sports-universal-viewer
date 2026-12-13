import type { RootingPlayer } from '../../worker/src/rooting';
import { forecast } from './forecast';
import type { LeagueCard } from './types';

export interface WinImpact { total: number; effects: Map<string, number> }

export function importance(cards: LeagueCard[], players: RootingPlayer[]) {
  const byLeague = new Map(cards.map(c => [c.leagueId, c]));
  const result = new Map<RootingPlayer, WinImpact>();
  for (const player of players) {
    if (player.state !== 'in' && player.state !== 'pre') continue;
    const effects = new Map<string, number>();
    let total = 0;
    for (const impact of player.impacts) {
      const card = byLeague.get(impact.leagueId);
      if (card?.matchup?.scoringPeriodId !== player.scoringPeriodId) continue;
      const model = forecast(card);
      if (!model) continue;
      const effect = impact.side === 'me' ? model.gain : model.loss;
      total += effect;
      effects.set(impact.leagueId, effect);
    }
    if (effects.size) result.set(player, { total, effects });
  }
  return result;
}
