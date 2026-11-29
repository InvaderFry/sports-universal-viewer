import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { parseLeagues } from '../src/config';
import { LeagueConfigSchema } from '../src/adapters/types';

describe('parseLeagues', () => {
  const good = [
    { provider: 'espn', leagueId: '2', season: 2026, myTeamId: '1', displayName: 'B', sortOrder: 2 },
    { provider: 'espn', leagueId: '1', season: 2026, myTeamId: '', displayName: 'A', scoringLabel: 'PPR', sortOrder: 1 },
  ];
  it('accepts valid config, sorted, and agrees with the zod schema', () => {
    const out = parseLeagues(JSON.stringify(good));
    expect(out.map((l) => l.leagueId)).toEqual(['1', '2']);
    expect(z.array(LeagueConfigSchema).safeParse(out).success).toBe(true);
  });
  it.each([
    ['missing', undefined],
    ['not JSON', '{'],
    ['not array', '{}'],
    ['numeric leagueId', JSON.stringify([{ ...good[0], leagueId: 2 }])],
    ['bad provider', JSON.stringify([{ ...good[0], provider: 'nfl' }])],
  ])('rejects %s', (_n, v) => {
    expect(() => parseLeagues(v)).toThrow();
  });
});

import { defaultSeason, leaguesFromEnv, parseLeagueIds } from '../src/config';
import { SnapshotService } from '../src/snapshot';
import { parseEspnMatchup, summarizeLeagueSettings } from '../src/adapters/espn';
import { parseScoreboard } from '../src/nflState';
import { syntheticLive, syntheticSettings } from './synthetic';

describe('LEAGUE_IDS (simple setup)', () => {
  it('accepts commas, spaces or newlines and de-duplicates', () => {
    const l = parseLeagueIds(' 467688, 1432513303\n82802875  467688 ', 2026);
    expect(l.map((x) => x.leagueId)).toEqual(['467688', '1432513303', '82802875']);
    expect(l[0]).toMatchObject({ provider: 'espn', season: 2026, myTeamId: '', displayName: '', sortOrder: 1 });
  });
  it('rejects things that are not league IDs, with a readable message', () => {
    expect(() => parseLeagueIds('https://fantasy.espn.com/football/league?leagueId=1')).toThrow(/not a league ID/);
    expect(() => parseLeagueIds(' , ')).toThrow(/empty/);
  });
  it('season follows the fantasy calendar', () => {
    expect(defaultSeason(new Date('2026-11-29T00:00:00Z'))).toBe(2026);
    expect(defaultSeason(new Date('2027-01-05T00:00:00Z'))).toBe(2026);
    expect(defaultSeason(new Date('2027-08-20T00:00:00Z'))).toBe(2027);
  });
  it('LEAGUES_JSON wins over LEAGUE_IDS; neither is a clear error', () => {
    const json = JSON.stringify([{ provider: 'espn', leagueId: '9', season: 2026, myTeamId: '1', displayName: 'X', sortOrder: 1 }]);
    expect(leaguesFromEnv({ LEAGUES_JSON: json, LEAGUE_IDS: '1, 2' }).map((l) => l.leagueId)).toEqual(['9']);
    expect(leaguesFromEnv({ LEAGUE_IDS: '1, 2', SEASON: '2025' })[0].season).toBe(2025);
    expect(() => leaguesFromEnv({})).toThrow(/LEAGUE_IDS/);
  });
  it('cards show ESPN’s league name and detected scoring when the config has none', async () => {
    const nfl = parseScoreboard({ season: { year: 2026, type: 2 }, week: { number: 12 }, events: [] });
    const m = parseEspnMatchup(syntheticLive(), summarizeLeagueSettings(syntheticSettings()), { myTeamId: '1', scoringPeriodId: 12, nfl });
    const d = new Map<string, unknown>();
    const svc = new SnapshotService({ store: { get: async (k) => d.get(k) as any, put: async (k, v) => void d.set(k, v) }, now: () => 0, getNfl: async () => nfl, fetchMatchup: async () => m });
    const [league] = parseLeagueIds('100001', 2026);
    const r = await svc.getCard({ league });
    expect(r.card).toMatchObject({ leagueName: 'Synthetic League', scoringLabel: 'Half PPR' });
  });
});
