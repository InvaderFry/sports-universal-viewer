import type { LeagueCard } from './types';

export interface Exposure {
  id: string;
  name: string;
  team: string;
  starts: string[];
  bench: string[];
  against: string[];
}

export function exposure(cards: LeagueCard[], week: number) {
  const players = new Map<string, Exposure>();
  let leagues = 0;
  for (const { matchup: m, leagueName, stale, error } of cards) {
    if (stale || error || !m || m.scoringPeriodId !== week) continue;
    leagues++;
    for (const [key, slots] of [
      ['starts', m.me.starters], ['bench', m.me.bench], ['against', m.opponent?.starters ?? []],
    ] as const) {
      for (const { player } of slots) {
        if (!player) continue;
        const id = player.providerPlayerId;
        const row: Exposure = players.get(id) ?? {
          id, name: player.name, team: player.nflTeam, starts: [], bench: [], against: [],
        };
        row[key].push(leagueName);
        players.set(id, row);
      }
    }
  }
  return { leagues, players: [...players.values()] };
}
