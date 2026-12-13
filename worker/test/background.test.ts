import { expect, it, vi } from 'vitest';
import type { NflState } from '../src/adapters/types';
import { collectScores, inGameWindow } from '../src/background';
import type { Env } from '../src/env';

const now = Date.parse('2026-12-13T18:00:00Z');
const nfl: NflState = {
  season: 2026, seasonType: 2, week: 14, fetchedAt: new Date(now).toISOString(),
  games: [{ id: '1', state: 'pre', kickoff: new Date(now).toISOString(),
    home: { teamId: '1', abbr: 'ATL' }, away: { teamId: '2', abbr: 'BUF' } }],
  anyLive: false, nextKickoff: new Date(now).toISOString(),
};

it('limits collection to regular season game windows and fresh scoreboards', () => {
  expect(inGameWindow(nfl, now - 16 * 60000)).toBe(false);
  expect(inGameWindow(nfl, now - 10 * 60000)).toBe(true);
  expect(inGameWindow({ ...nfl, stale: true }, now)).toBe(false);
  expect(inGameWindow({ ...nfl, seasonType: 3 }, now)).toBe(false);
  const ended = { ...nfl, games: [{ ...nfl.games[0], state: 'post' as const }] };
  expect(inGameWindow(ended, now + 4 * 3600000)).toBe(true);
  expect(inGameWindow(ended, now + 7 * 3600000)).toBe(false);
  expect(inGameWindow({ ...nfl, anyLive: true }, now + 7 * 3600000)).toBe(true);
});

it('shares owner snapshots, skips replay and missing setup, and isolates league failures', async () => {
  const state = vi.fn(async () => nfl);
  const getCard = vi.fn(async () => ({ card: { error: null } }));
  const idFromName = vi.fn((id: string) => id);
  const env = {
    ENV: 'prod', BACKGROUND_SCORES: 'true', LEAGUE_IDS: '1,2', SEASON: '2026',
    ALLOWED_EMAIL: 'test@example.org', ACCESS_TEAM: 'team', ACCESS_AUD: 'aud', ESPN_S2: 's', ESPN_SWID: 'w',
    NFL: { idFromName: () => 'global', get: () => ({ state }) },
    LEAGUE: { idFromName, get: (id: string) => {
      if (id.endsWith(':1')) throw new Error('offline');
      return { getCard };
    } },
  } as unknown as Env;
  await collectScores({ ...env, ENV: 'dev' }, now);
  await collectScores({ ...env, BACKGROUND_SCORES: 'false' }, now);
  await collectScores({ ...env, ACCESS_AUD: undefined }, now);
  expect(state).not.toHaveBeenCalled();
  await collectScores({ ...env, SEASON: '2025' }, now);
  expect(getCard).not.toHaveBeenCalled();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await collectScores(env, now);
    expect(idFromName).toHaveBeenCalledWith('user:owner:espn:2');
    expect(getCard).toHaveBeenCalledTimes(1);
    expect(getCard).toHaveBeenCalledWith(expect.objectContaining({ scheduled: true }));
    expect(warn).toHaveBeenCalledWith('Background refresh failures', 1, 'of', 2);
  } finally { warn.mockRestore(); }
});
