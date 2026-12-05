import { describe, expect, it } from 'vitest';
import app from '../src/index';
import { DashboardSchema, type LeagueConfig } from '../src/adapters/types';
import type { CardResult } from '../src/snapshot';
import type { Env } from '../src/env';

const leagues: LeagueConfig[] = [1, 2, 3].map((i) => ({ provider: 'espn', leagueId: String(i), season: 2026, myTeamId: '1', displayName: `L${i}`, sortOrder: i }));
const NOW = Date.now();

function card(l: LeagueConfig, o: Partial<CardResult['card']> = {}): CardResult {
  return {
    card: { provider: 'espn', leagueId: l.leagueId, leagueName: l.displayName, matchup: null, lastSuccessAt: '2026-11-29T20:00:00.000Z', stale: false, error: null, failCount: 0, nextRetryAt: null, ...o },
    freshUntil: NOW + 30_000, nextRetryAt: null, nfl: { week: 12, anyLive: true, nextKickoff: null }, refreshed: true, feed: [],
  };
}

/** Fake DurableObjectNamespace keyed by league id. */
function fakeNamespace(behavior: Record<string, 'ok' | 'hang' | 'throw' | 'auth'>) {
  const stubFor = (id: string) => ({
    async getCard(req: any) {
      const l = req.league as LeagueConfig;
      const b = behavior[l.leagueId] ?? 'ok';
      if (b === 'hang') return new Promise(() => {});
      if (b === 'throw') throw new Error('DO crashed');
      if (b === 'auth') return { ...card(l, { error: 'auth', stale: true, failCount: 1 }), freshUntil: null, nextRetryAt: NOW + 30_000 };
      return card(l);
    },
    async peek(req: any) {
      return { ...card(req.league, { stale: true, error: 'timeout' }), freshUntil: null };
    },
    async health() {
      return {};
    },
  });
  return { idFromName: (name: string) => name.split(':').pop()!, get: (id: string) => stubFor(id) } as any;
}

const env = (behavior: Record<string, 'ok' | 'hang' | 'throw' | 'auth'>): Env => ({
  ENV: 'dev', ESPN_S2: 's2', ESPN_SWID: '{x}', ALLOWED_EMAIL: 'me@example.com',
  LEAGUES_JSON: JSON.stringify(leagues), LEAGUE_CALL_TIMEOUT_MS: '200',
  LEAGUE: fakeNamespace(behavior), NFL: fakeNamespace({}),
});

const get = async (e: Env, q = '') => {
  const res = await app.request(`http://localhost:8787/api/dashboard${q}`, {}, e);
  return { status: res.status, body: (await res.json()) as any };
};

describe('/api/dashboard', () => {
  it.each(['ESPN_S2', 'ESPN_SWID'] as const)('names the missing %s secret in a setup error', async (secret) => {
    const e = env({});
    delete e[secret];
    const { status, body } = await get(e);
    expect(status).toBe(500);
    expect(body).toEqual({ error: 'config', detail: expect.stringContaining(secret) });
  });

  it('returns one card per configured league and a nextPollAt, matching the contract', async () => {
    const { status, body } = await get(env({}));
    expect(status).toBe(200);
    expect(DashboardSchema.safeParse(body).success).toBe(true);
    expect(body.leagues.map((l: any) => l.leagueId)).toEqual(['1', '2', '3']);
    expect(body.nflWeek).toBe(12);
    const next = Date.parse(body.nextPollAt) - Date.now();
    expect(next).toBeGreaterThan(14_000);
    expect(next).toBeLessThan(35_000);
  });

  it('a hanging league does not hold up the others: it times out and shows its last-good data', async () => {
    const started = Date.now();
    const { body } = await get(env({ '2': 'hang' }));
    expect(Date.now() - started).toBeLessThan(2000);
    expect(body.leagues[1]).toMatchObject({ leagueId: '2', error: 'timeout', stale: true });
    expect(body.leagues[0].error).toBeNull();
    expect(body.leagues[2].error).toBeNull();
  });

  it('a crashing league still gets a card', async () => {
    const { body } = await get(env({ '3': 'throw' }));
    expect(body.leagues).toHaveLength(3);
    expect(body.leagues[2]).toMatchObject({ leagueId: '3', error: 'upstream' });
  });

  it('reports a shared ESPN login failure once, at the top', async () => {
    const { body } = await get(env({ '1': 'auth' }));
    expect(body.globalError).toBe('auth');
  });
});

describe('/api/rooting', () => {
  it('returns players + counts and keeps working when a league hangs', async () => {
    const res = await app.request('http://localhost:8787/api/rooting', {}, env({ '2': 'hang' }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(Array.isArray(body.players)).toBe(true);
    expect(body.counts).toMatchObject({ forMe: expect.any(Number), against: expect.any(Number) });
    expect(body.nextPollAt).toBeTruthy();
  });
});
