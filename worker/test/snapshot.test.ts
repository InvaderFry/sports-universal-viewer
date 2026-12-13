import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AdapterError } from '../src/adapters/errors';
import { LeagueCardSchema, type LeagueConfig, type Matchup, type NflState } from '../src/adapters/types';
import { parseEspnMatchup, summarizeLeagueSettings } from '../src/adapters/espn';
import { parseScoreboard } from '../src/nflState';
import { computeNextPollAt, NflCache, SnapshotService, type KvStore } from '../src/snapshot';
import { WORKER_DIR } from '../scripts/lib';
import { syntheticLive, syntheticSettings } from './synthetic';

const T0 = Date.parse('2026-11-29T20:10:00Z');
const liveNfl = parseScoreboard(JSON.parse(readFileSync(join(WORKER_DIR, 'test/fixtures/nfl/2026-w12-live.json'), 'utf8')), new Date(T0));
const idleNfl: NflState = { ...liveNfl, anyLive: false, games: liveNfl.games.map((g) => ({ ...g, state: 'post' as const })), nextKickoff: '2026-11-29T21:05:00.000Z' };
const league: LeagueConfig = { provider: 'espn', leagueId: '1', season: 2026, myTeamId: '1', displayName: 'Test', scoringLabel: 'Half PPR', sortOrder: 1 };
const matchup: Matchup = parseEspnMatchup(syntheticLive(), summarizeLeagueSettings(syntheticSettings()), { myTeamId: '1', scoringPeriodId: 12, nfl: liveNfl });

function memStore(): KvStore & { data: Map<string, unknown>; writes: number } {
  const data = new Map<string, unknown>();
  const s = {
    data,
    writes: 0,
    get: async (k: string) => structuredClone(data.get(k)) as any,
    put: async (k: string, v: unknown) => {
      s.writes++;
      data.set(k, structuredClone(v));
    },
  };
  return s;
}

function setup(opts: { nfl?: NflState; store?: ReturnType<typeof memStore> } = {}) {
  let now = T0;
  const clock = { advance: (s: number) => (now += s * 1000), get now() { return now; } };
  let calls = 0;
  let behavior: 'ok' | Error = 'ok';
  const store = opts.store ?? memStore();
  const svc = new SnapshotService({
    store,
    now: () => now,
    getNfl: async () => opts.nfl ?? liveNfl,
    fetchMatchup: async () => {
      calls++;
      await Promise.resolve();
      if (behavior !== 'ok') throw behavior;
      return matchup;
    },
    sleep: async () => {},
  });
  return { svc, clock, store, calls: () => calls, fail: (e: Error | 'ok') => (behavior = e) };
}

describe('SnapshotService freshness (plan §3.1)', () => {
  it('fetches once, then serves the cached snapshot for 30 s while games are live', async () => {
    const t = setup();
    const r1 = await t.svc.getCard({ league });
    expect(r1.refreshed).toBe(true);
    expect(LeagueCardSchema.safeParse(r1.card).success).toBe(true);
    expect(r1.card).toMatchObject({ error: null, stale: false, failCount: 0, nextRetryAt: null });
    expect(r1.freshUntil).toBe(T0 + 30_000);
    t.clock.advance(29);
    expect((await t.svc.getCard({ league })).refreshed).toBe(false);
    t.clock.advance(2);
    expect((await t.svc.getCard({ league })).refreshed).toBe(true);
    expect(t.calls()).toBe(2);
  });

  it('idle TTL is capped by the next kickoff', async () => {
    const t = setup({ nfl: idleNfl });
    const r = await t.svc.getCard({ league });
    // 20:10 → 21:05 kickoff = 55 min away → capped at 15 min.
    expect(r.freshUntil).toBe(T0 + 15 * 60_000);
    const t2 = setup({ nfl: { ...idleNfl, nextKickoff: '2026-11-29T20:12:00.000Z' } });
    expect((await t2.svc.getCard({ league })).freshUntil).toBe(T0 + 120_000);
  });

  it('refreshes fantasy scores once a minute when the scoreboard refresh fails', async () => {
    const t = setup({ nfl: { ...liveNfl, stale: true } });
    expect((await t.svc.getCard({ league })).freshUntil).toBe(T0 + 60_000);
    t.clock.advance(31);
    expect((await t.svc.getCard({ league })).refreshed).toBe(false);
    t.clock.advance(30);
    expect((await t.svc.getCard({ league })).refreshed).toBe(true);
    expect(t.calls()).toBe(2);
  });

  it('coalesces concurrent requests (iPad + phone) into one upstream fetch', async () => {
    const t = setup();
    const rs = await Promise.all([t.svc.getCard({ league }), t.svc.getCard({ league }), t.svc.getCard({ league })]);
    expect(t.calls()).toBe(1);
    expect(rs.every((r) => r.card.matchup)).toBe(true);
  });

  it('survives a restart (Durable Object eviction) via storage', async () => {
    const store = memStore();
    const a = setup({ store });
    await a.svc.getCard({ league });
    const b = setup({ store });
    const r = await b.svc.getCard({ league });
    expect(r.refreshed).toBe(false);
    expect(r.card.matchup?.me.points).toBe(matchup.me.points);
  });

  it('reuses a legacy snapshot only for the season recorded by the league settings', async () => {
    const store = memStore();
    await store.put('last:current', { matchup, lastSuccessAt: new Date(T0).toISOString(), fetchedAt: T0, freshUntil: T0 + 30_000 });
    const svc = new SnapshotService({
      store, now: () => T0, legacySeason: async () => 2026, getNfl: async () => liveNfl,
      fetchMatchup: async () => { throw new AdapterError('upstream', 'ESPN down'); },
    });
    expect((await svc.getCard({ league })).card.matchup?.margin).toBe(matchup.margin);
    expect((await svc.getCard({ league: { ...league, season: 2027 } })).card.matchup).toBeNull();
  });

  it('writes storage only on change (free tier: 100k rows/day)', async () => {
    const t = setup();
    await t.svc.getCard({ league });
    for (let i = 0; i < 5; i++) await t.svc.getCard({ league });
    // The snapshot plus one forecast-calibration sample (this matchup is mid-game).
    expect(t.store.writes).toBe(2);
    expect([...t.store.data.keys()].filter(k => k.startsWith('calib:'))).toEqual(['calib:2026:mp12']);
  });

  it('checks a new week immediately even if the previous snapshot was still fresh', async () => {
    let week = 12;
    const touched: number[] = [];
    const svc = new SnapshotService({
      store: memStore(), now: () => T0,
      getNfl: async () => ({ ...idleNfl, week }),
      fetchMatchup: async () => {
        touched.push(week);
        return { ...matchup, scoringPeriodId: week };
      },
    });
    expect((await svc.getCard({ league })).card.matchup?.scoringPeriodId).toBe(12);
    week = 13;
    expect((await svc.getCard({ league })).card.matchup?.scoringPeriodId).toBe(13);
    await svc.getCard({ league });
    expect(touched).toEqual([12, 13]);
  });
});

describe('SnapshotService errors and backoff (plan §3.1, §3.3)', () => {
  it('keeps last-good data, marks it stale, and backs off 30 → 60 → 120 → 300 s', async () => {
    const t = setup();
    await t.svc.getCard({ league });
    t.fail(new AdapterError('upstream', 'HTTP 503'));
    const gaps: number[] = [];
    t.clock.advance(31);
    for (let i = 0; i < 5; i++) {
      const r = await t.svc.getCard({ league });
      expect(r.card.matchup).not.toBeNull(); // last good stays visible
      expect(r.card).toMatchObject({ stale: true, error: 'upstream', failCount: i + 1 });
      gaps.push((r.nextRetryAt! - t.clock.now) / 1000);
      // Polling during backoff does not hit ESPN.
      const before = t.calls();
      await t.svc.getCard({ league });
      expect(t.calls()).toBe(before);
      t.clock.advance(gaps[i] + 1);
    }
    expect(gaps).toEqual([30, 60, 120, 300, 300]);
  });

  it('recovers and resets the backoff on success', async () => {
    const t = setup();
    t.fail(new AdapterError('timeout', 'slow'));
    const r1 = await t.svc.getCard({ league });
    expect(r1.card).toMatchObject({ matchup: null, lastSuccessAt: null, error: 'timeout', failCount: 1 });
    t.clock.advance(31);
    t.fail('ok');
    const r2 = await t.svc.getCard({ league });
    expect(r2.card).toMatchObject({ error: null, stale: false, failCount: 0, nextRetryAt: null });
    expect(r2.card.lastSuccessAt).toBe(new Date(t.clock.now).toISOString());
  });

  it('classifies non-adapter errors as upstream and auth as auth', async () => {
    const t = setup();
    t.fail(new Error('boom'));
    expect((await t.svc.getCard({ league })).card.error).toBe('upstream');
    const t2 = setup();
    t2.fail(new AdapterError('auth', 'HTTP 401'));
    expect((await t2.svc.getCard({ league })).card.error).toBe('auth');
  });

  it('simulate never persists and covers each Phase 1 failure mode', async () => {
    const t = setup();
    await t.svc.getCard({ league });
    const writes = t.store.writes;
    expect((await t.svc.getCard({ league, simulate: 'error' })).card).toMatchObject({ error: 'upstream', stale: true, failCount: 1 });
    expect((await t.svc.getCard({ league, simulate: 'error' })).card.matchup).not.toBeNull();
    expect((await t.svc.getCard({ league, simulate: 'never' })).card).toMatchObject({ matchup: null, lastSuccessAt: null, error: 'upstream' });
    expect((await t.svc.getCard({ league, simulate: 'auth' })).card.error).toBe('auth');
    expect((await t.svc.getCard({ league, simulate: 'hang' })).card.error).toBe('timeout');
    expect(t.store.writes).toBe(writes);
    expect((await t.svc.getCard({ league })).card.error).toBeNull();
  });

  it('peek returns last-good without fetching', async () => {
    const t = setup();
    await t.svc.getCard({ league });
    t.clock.advance(60);
    const before = t.calls();
    const r = await t.svc.peek({ league });
    expect(t.calls()).toBe(before);
    expect(r.card).toMatchObject({ error: 'timeout', stale: true });
    expect(r.card.matchup).not.toBeNull();
  });
});

describe('computeNextPollAt (plan §3.4)', () => {
  const r = (o: Partial<{ freshUntil: number | null; nextRetryAt: number | null; nextKickoff: string | null }>) => ({
    freshUntil: o.freshUntil ?? null,
    nextRetryAt: o.nextRetryAt ?? null,
    nfl: { week: 12, anyLive: false, nextKickoff: o.nextKickoff ?? null },
  });
  it('lands just after the earliest cache expiry', () => {
    const t = computeNextPollAt([r({ freshUntil: T0 + 30_000 }), r({ freshUntil: T0 + 20_000 })], T0, () => 0);
    expect(t).toBe(T0 + 21_500);
  });
  it('considers retries and kickoffs, and clamps to [15 s, 15 min]', () => {
    expect(computeNextPollAt([r({ freshUntil: T0 + 900_000, nextRetryAt: T0 + 40_000 })], T0, () => 0)).toBe(T0 + 40_500);
    expect(computeNextPollAt([r({ freshUntil: T0 + 3_600_000, nextKickoff: new Date(T0 + 600_000).toISOString() })], T0, () => 0)).toBe(T0 + 602_000);
    expect(computeNextPollAt([r({ freshUntil: T0 + 2_000 })], T0, () => 0)).toBe(T0 + 15_000);
    expect(computeNextPollAt([r({ freshUntil: T0 + 3_600_000 })], T0, () => 0)).toBe(T0 + 900_000);
    expect(computeNextPollAt([], T0)).toBe(T0 + 60_000);
  });
});

describe('NflCache', () => {
  it('caches per week with the freshness rule and falls back to last-good on failure', async () => {
    let now = T0;
    let fail = false;
    let calls = 0;
    const cache = new NflCache({ store: memStore(), now: () => now, fetch: async () => { calls++; if (fail) throw new Error('down'); return liveNfl; } });
    await cache.get();
    await cache.get();
    expect(calls).toBe(1);
    now += 31_000;
    fail = true;
    expect(await cache.get()).toMatchObject({ week: 12, stale: true });
    await expect(cache.get(13)).rejects.toThrow('down');
  });
});

describe('replay mode: each replayed week has its own live slot', () => {
  const service = (store: ReturnType<typeof memStore>, currentKey: string, fetchMatchup: () => Promise<Matchup>) =>
    new SnapshotService({ store, now: () => T0, getNfl: async () => liveNfl, fetchMatchup, sleep: async () => {}, maxTtlS: 3, currentKey });

  it("a --keep-state run of another week doesn't show the last week's matchup, retries or plays", async () => {
    const store = memStore();
    const w14 = await service(store, 'current-replay-w14', async () => matchup).getCard({ league });
    expect(w14.card.matchup).not.toBeNull();
    // Week 13 has no recording for this league: it must fail cleanly, not fall back to week 14.
    const w13 = await service(store, 'current-replay-w13', async () => { throw new AdapterError('upstream', 'HTTP 404', 404); }).getCard({ league });
    expect(w13.card).toMatchObject({ matchup: null, error: 'upstream', failCount: 1 });
    expect(w13.feed).toEqual([]);
    // Back to week 14 with the same storage: its own snapshot is still there, untouched by week 13's failure.
    const again = await service(store, 'current-replay-w14', async () => { throw new AdapterError('upstream', 'down', 502); }).peek({ league });
    expect(again.card.matchup?.scoringPeriodId).toBe(matchup.scoringPeriodId);
    expect(again.card.failCount).toBe(0);
    expect([...store.data.keys()].some((k) => k.includes(':current-replay-w14'))).toBe(true);
    expect([...store.data.keys()].some((k) => k.endsWith(':current'))).toBe(false);
  });
});

it('archives live changes across rollover and restarts without recording later corrections as plays', async () => {
  const store = memStore();
  let now = T0;
  let next = structuredClone(matchup);
  const create = () => new SnapshotService({ store, now: () => now, getNfl: async () => liveNfl,
    fetchMatchup: async () => structuredClone(next), sleep: async () => {} });
  const svc = create();
  await svc.getCard({ league });
  now += 31000;
  next.me.starters[0].points += 7;
  const live = await svc.getCard({ league });
  expect(live.feed[0].delta).toBe(7);
  now += 31000;
  next.scoringPeriodId++;
  expect((await svc.getCard({ league })).feed).toEqual([]);
  next = structuredClone(matchup);
  const past = create();
  const req = { league, week: 12 };
  expect((await past.getCard(req)).feed).toEqual(live.feed);
  now += 31000;
  next.me.starters[0].points += 2;
  expect((await past.getCard(req)).feed).toEqual(live.feed);
  now += 31000;
  next.me.teamId = 'different';
  expect((await past.getCard(req)).feed).toEqual([]);
});

it('counts fresh observations only, tracks scheduled fetches, and retains coverage across restarts', async () => {
  const t = setup();
  await t.svc.getCard({ league });
  const hit = await t.svc.getCard({ league, scheduled: true });
  expect(hit.card.coverage?.count).toBe(1);
  expect(hit.card.coverage?.scheduled).toBeUndefined();
  t.clock.advance(360);
  const next = await t.svc.getCard({ league, scheduled: true });
  expect(next.card.coverage).toMatchObject({ count: 2, scheduled: next.card.lastSuccessAt, gaps: 1,
    latestGap: { from: hit.card.lastSuccessAt, to: next.card.lastSuccessAt } });
  t.clock.advance(31);
  t.fail(new AdapterError('upstream', 'down'));
  expect((await t.svc.getCard({ league })).card.coverage).toEqual(next.card.coverage);
  expect((await setup({ store: t.store }).svc.peek({ league })).card.coverage).toEqual(next.card.coverage);
  expect(t.store.writes).toBe(4); // two snapshots, one retry and one calibration sample; no per-poll coverage writes
});

it('archives quiet weeks and preserves the first final without adding a false play', async () => {
  const store = memStore();
  let now = T0;
  const next = structuredClone(matchup);
  next.status = 'final';
  const svc = new SnapshotService({ store, now: () => now, getNfl: async () => liveNfl,
    fetchMatchup: async () => structuredClone(next) });
  const first = await svc.getCard({ league });
  next.me.points++;
  next.margin++;
  next.me.starters[0].points++;
  now += 31000;
  const changed = await svc.getCard({ league });
  expect(changed.feed).toEqual([]);
  expect(changed.recap).toMatchObject({ finalMargin: next.margin, recentChanges: [], biggestSwings: [], leadChangeCount: 0 });
  expect(changed.card.coverage?.firstFinal?.me).toBe(first.card.matchup?.me.points);
  now += 31000;
  next.scoringPeriodId++;
  expect((await svc.getCard({ league })).card.coverage?.count).toBe(1);
  next.scoringPeriodId--;
  expect((await svc.getCard({ league, week: 12 })).card.coverage).toEqual(changed.card.coverage);
});

it('ignores breaks between NFL games and resets observations when opponents change', async () => {
  let now = T0;
  const next = structuredClone(matchup);
  const svc = new SnapshotService({ store: memStore(), now: () => now, getNfl: async () => liveNfl,
    fetchMatchup: async () => structuredClone(next) });
  await svc.getCard({ league, scheduled: true });
  now += 3600_000;
  for (const s of [...next.me.starters, ...next.opponent!.starters]) {
    if (s.game) s.game.nflGameId += '-late';
  }
  expect((await svc.getCard({ league })).card.coverage).toMatchObject({ count: 2, gaps: 0 });
  now += 31_000;
  next.opponent!.teamId = 'new';
  const reset = await svc.getCard({ league });
  expect(reset.card.coverage?.count).toBe(1);
  expect(reset.card.coverage?.scheduled).toBeUndefined();
});
