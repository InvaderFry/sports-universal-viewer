// Regression tests for the four code-review findings on 84baa40.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LeagueCard, LeagueConfig, Matchup, NflState } from '../src/adapters/types';
import { makeEspnAdapter, parseEspnMatchup, summarizeLeagueSettings } from '../src/adapters/espn';
import { AdapterError } from '../src/adapters/errors';
import { parseScoreboard } from '../src/nflState';
import { SnapshotService, type KvStore } from '../src/snapshot';
import { buildRooting, filterRooting } from '../src/rooting';
import { WORKER_DIR } from '../scripts/lib';
import { syntheticLive, syntheticSettings } from './synthetic';

const T0 = Date.parse('2026-11-29T20:10:00Z');
const liveNfl = parseScoreboard(JSON.parse(readFileSync(join(WORKER_DIR, 'test/fixtures/nfl/2026-w12-live.json'), 'utf8')), new Date(T0));
const league: LeagueConfig = { provider: 'espn', leagueId: '1', season: 2026, myTeamId: '1', displayName: 'Test', sortOrder: 1 };
const mem = (): KvStore => {
  const d = new Map<string, unknown>();
  return { get: async (k) => structuredClone(d.get(k)) as any, put: async (k, v) => void d.set(k, structuredClone(v)) };
};
const matchupFor = (week: number, mp = week): Matchup =>
  parseEspnMatchup(syntheticLive(week, mp), summarizeLeagueSettings(syntheticSettings()), { myTeamId: '1', scoringPeriodId: week, nfl: { ...liveNfl, week } });

describe('#1 scoreboard outage does not block ESPN scores', () => {
  it('keeps the degraded fallback when the week-specific scoreboard also fails', async () => {
    const settings = syntheticSettings();
    const client = {
      fetchSettings: async () => settings,
      getLive: async () => ({ json: syntheticLive(12, 12), status: 200, upstreamMs: 1, bytes: 1 }),
    } as any;
    // What SnapshotService passes when the scoreboard is down with no cache: week 0, no games.
    const fallback: NflState = { season: 2026, seasonType: 2, week: 0, fetchedAt: new Date(T0).toISOString(), games: [], anyLive: false, nextKickoff: null };
    const adapter = makeEspnAdapter(client, {
      nflForWeek: async () => {
        throw new AdapterError('upstream', 'scoreboard down');
      },
    });
    const m = await adapter.getMatchup(league, undefined, null, fallback);
    expect(m.me.points).toBe(51.8);
    expect(m.status).toBe('unknown');
    expect(m.me.starters.every((s) => s.game === undefined)).toBe(true);
    expect(m.me.starters.every((s) => s.gameStatus === 'unknown')).toBe(true);
    expect(m.me.startersDone).toBe(0);
  });
});

describe('#2 retry state is per week', () => {
  it('a failing past week neither delays nor resets the live week', async () => {
    let now = T0;
    let failWeek: number | undefined | 'none' = 11;
    let liveFails = false;
    const calls: string[] = [];
    const svc = new SnapshotService({
      store: mem(),
      now: () => now,
      getNfl: async () => liveNfl,
      fetchMatchup: async (_l, week) => {
        calls.push(week ? `w${week}` : 'current');
        if (week === failWeek || (!week && liveFails)) throw new AdapterError('parse', 'no schedule entry');
        return matchupFor(week ?? 12);
      },
    });
    // Past week fails repeatedly → its own backoff.
    expect((await svc.getCard({ league, week: 11 })).card.error).toBe('parse');
    // Live week is unaffected: fetched immediately, no error.
    const live = await svc.getCard({ league });
    expect(live.card).toMatchObject({ error: null, failCount: 0 });
    expect(calls).toEqual(['w11', 'current']);

    // Conversely: live week in backoff; a past-week success must not reset it.
    now += 31_000;
    liveFails = true;
    failWeek = 'none';
    expect((await svc.getCard({ league })).card.failCount).toBe(1);
    await svc.getCard({ league, week: 10 });
    const before = calls.length;
    const again = await svc.getCard({ league });
    expect(calls.length).toBe(before); // still backing off, no upstream call
    expect(again.card).toMatchObject({ error: 'parse', failCount: 1 });
  });
});

describe('#3 feed is cleared at the weekly rollover', () => {
  it('drops last week’s plays when the current snapshot moves to a new scoring period', async () => {
    let now = T0;
    const w11a = matchupFor(11);
    const w11b: Matchup = { ...w11a, me: { ...w11a.me, starters: w11a.me.starters.map((s, i) => (i === 0 ? { ...s, points: s.points + 6 } : s)) } };
    const seq = [w11a, w11b, matchupFor(12)];
    const svc = new SnapshotService({ store: mem(), now: () => now, getNfl: async () => liveNfl, fetchMatchup: async () => seq.shift()! });
    await svc.getCard({ league });
    now += 31_000;
    const r = await svc.getCard({ league });
    expect(r.feed.map((e) => e.scoringPeriodId)).toEqual([11]);
    now += 31_000;
    const rolled = await svc.getCard({ league }); // week 12, no diff possible
    expect(rolled.card.matchup?.scoringPeriodId).toBe(12);
    expect(rolled.feed).toEqual([]);
  });
});

describe('#4 rooting takes game state from the freshest league snapshot', () => {
  it('a stale pregame league does not hide a player who is live in a fresher league', () => {
    const base = matchupFor(12);
    const qb = base.me.starters[0]; // CIN QB, live in the fixture
    const pregame = { ...qb, game: { ...qb.game!, state: 'pre' as const, clock: undefined, period: undefined } };
    const card = (id: string, slot: typeof qb, at: string): LeagueCard => ({
      provider: 'espn', leagueId: id, leagueName: id, lastSuccessAt: at, stale: false, error: null, failCount: 0, nextRetryAt: null,
      matchup: { ...base, me: { ...base.me, starters: [slot] }, opponent: { ...base.opponent!, starters: [] } },
    });
    const stale = card('stale', pregame, '2026-11-29T19:55:00.000Z');
    const fresh = card('fresh', qb, '2026-11-29T20:10:00.000Z');
    for (const order of [[stale, fresh], [fresh, stale]]) {
      const r = buildRooting(order);
      const p = r.players.find((x) => x.name === 'Me QB')!;
      expect(p.state).toBe('in');
      expect(p.game?.period).toBe(4);
      expect(filterRooting(r.players, 'live').map((x) => x.name)).toContain('Me QB');
      expect(p.impacts).toHaveLength(2);
    }
  });
});
