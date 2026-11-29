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
