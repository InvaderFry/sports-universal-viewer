import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { WORKER_DIR } from '../scripts/lib';
import { parseEspnMatchup, summarizeLeagueSettings } from '../src/adapters/espn';
import { MatchupSchema, type LeagueConfig, type Matchup } from '../src/adapters/types';
import { baselineWin, calibrationReport, compactMatchup, progress, recordSample, type CalibrationRecord } from '../src/calibration';
import { parseScoreboard } from '../src/nflState';
import { SnapshotService, type KvStore } from '../src/snapshot';
import { forecast } from '../../web/src/forecast';
import { syntheticLive, syntheticSettings } from './synthetic';

const nfl = parseScoreboard(JSON.parse(readFileSync(join(WORKER_DIR, 'test/fixtures/nfl/2026-w12-live.json'), 'utf8')), new Date('2026-11-29T20:10:00Z'));
const live = parseEspnMatchup(syntheticLive(), summarizeLeagueSettings(syntheticSettings()), { myTeamId: '1', scoringPeriodId: 12, nfl });

/** Every starter's game in the same state (period/clock for live games). */
function at(state: 'pre' | 'in' | 'post', period?: number, clock?: string, o: Partial<Matchup> = {}): Matchup {
  const side = (t: Matchup['me']) => ({ ...t, starters: t.starters.map(s => s.game ? { ...s, game: { ...s.game, state, period, clock } } : s) });
  const status = state === 'pre' ? 'pre' : state === 'post' ? 'final' : 'live';
  return { ...live, status, me: side(live.me), opponent: side(live.opponent!), ...o };
}

describe('progress', () => {
  it('measures elapsed starter game time', () => {
    expect(progress(at('pre'))).toBe(0);
    expect(progress(at('in', 2, '0:00'))).toBe(0.5);
    expect(progress(at('in', 3, 'Half'))).toBe(0.5);
    expect(progress(at('post'))).toBe(1);
  });
});

describe('recordSample', () => {
  const step = (r: CalibrationRecord | undefined, m: Matchup, t: string) => recordSample(r, m, t, 2026);
  it('keeps the latest pregame sample and the first sample at each later stage', () => {
    let r = step(undefined, at('pre'), 'a');
    r = step(r, at('pre', undefined, undefined, { margin: 0 }), 'b');
    expect(r!.samples.map(s => [s.stage, s.at])).toEqual([['pre', 'b']]);
    r = step(r, at('in', 1, '5:00'), 'c'); // 1/6 played: no stage yet
    expect(r!.samples).toHaveLength(1);
    r = step(r, at('in', 2, '15:00'), 'd'); // 25%
    const unchanged = step(r, at('in', 2, '10:00'), 'e');
    expect(unchanged).toBe(r);
    r = step(r, at('in', 4, '15:00'), 'f'); // 75%; the half stage was passed between observations
    expect(r!.samples.map(s => s.stage)).toEqual(['pre', 'q1', 'q3']);
    r = step(r, at('post'), 'g');
    expect(r!.final).toEqual({ margin: live.margin, at: 'g' });
    expect(step(r, at('in', 4, '1:00'), 'h')).toBe(r); // nothing after a final
    const corrected = step(r, at('post', undefined, undefined, { margin: live.margin + 1 }), 'i');
    expect(corrected!.final).toEqual({ margin: live.margin + 1, at: 'g' });
  });

  it('skips byes, stale NFL status, empty playoff rounds and the first week of two-week rounds', () => {
    expect(step(undefined, { ...at('pre'), opponent: null }, 'a')).toBeUndefined();
    expect(step(undefined, at('in', 2, '15:00', { nflStatusStale: true }), 'a')).toBeUndefined();
    expect(step(undefined, at('pre', undefined, undefined, { matchupWeeks: [12, 13] }), 'a')).toBeUndefined();
    expect(step(undefined, at('post', undefined, undefined, { matchupWeeks: [12, 13] }), 'a')).toBeUndefined();
  });

  it('starts a new record when the teams change', () => {
    const r = step(undefined, at('pre'), 'a');
    const other = at('pre', undefined, undefined, { opponent: { ...live.opponent!, teamId: '9' } });
    expect(step(r, other, 'b')).toMatchObject({ opponent: '9', samples: [{ at: 'b' }] });
  });
});

describe('compactMatchup', () => {
  it('drops names, bench and owners but keeps the forecast identical', () => {
    const m = at('in', 2, '15:00');
    const c = compactMatchup(m);
    expect(MatchupSchema.parse(c)).toEqual(c);
    expect(JSON.stringify(c)).not.toMatch(/Me QB|Alpha|me_owner/);
    expect(c.me.bench).toEqual([]);
    const card = (matchup: Matchup) => ({ provider: 'espn' as const, leagueId: '1', leagueName: 'L', matchup, lastSuccessAt: null, stale: false, error: null, failCount: 0, nextRetryAt: null });
    expect(forecast(card(c))).toEqual(forecast(card(m)));
    expect(JSON.stringify(c).length).toBeLessThan(JSON.stringify(m).length * 0.8);
  });
});

describe('calibrationReport', () => {
  it('scores the model against the projection baseline by stage and band', () => {
    const r = calibrationReport([
      { stage: 'pre', win: 0.8, projectedMargin: 10, outcome: 1 },
      { stage: 'pre', win: 0.3, projectedMargin: -5, outcome: 0 },
      { stage: 'half', win: 0.95, projectedMargin: 20, outcome: 0 },
      { stage: 'half', win: 1, projectedMargin: 30, outcome: 1 },
    ]);
    expect(r.count).toBe(4);
    expect(r.brier).toBeCloseTo((0.04 + 0.09 + 0.9025 + 0) / 4);
    expect(r.stages.find(s => s.stage === 'pre')).toMatchObject({ count: 2, brier: expect.closeTo(0.065, 9) });
    expect(r.stages.find(s => s.stage === 'q1')).toMatchObject({ count: 0, brier: null });
    expect(r.bands[9]).toMatchObject({ count: 2, observed: 0.5, predicted: 0.975 });
    expect(r.bands[3]).toMatchObject({ count: 1, observed: 0 });
    expect(baselineWin(0)).toBe(0.5);
    expect(baselineWin(undefined)).toBe(0.5);
    expect(baselineWin(10)).toBeCloseTo(0.731, 3);
  });
});

describe('SnapshotService calibration', () => {
  it('records live-week samples and finals and lists them by matchup period', async () => {
    const data = new Map<string, unknown>();
    const store: KvStore = { get: async (k) => structuredClone(data.get(k)) as any, put: async (k, v) => { data.set(k, structuredClone(v)); } };
    const league: LeagueConfig = { provider: 'espn', leagueId: '1', season: 2026, myTeamId: '1', displayName: 'Test', sortOrder: 1 };
    let now = Date.parse('2026-11-29T20:10:00Z');
    let next: Matchup = at('pre');
    const svc = new SnapshotService({ store, now: () => now, getNfl: async () => nfl, fetchMatchup: async () => next, maxTtlS: 1 });
    for (const m of [at('pre'), at('in', 3, '15:00'), at('post')]) {
      next = m;
      await svc.getCard({ league });
      now += 5_000;
    }
    next = { ...at('post'), scoringPeriodId: 11, matchupPeriodId: 11, matchupWeeks: [11] };
    await svc.getCard({ league, week: 11 }); // historical refreshes never record
    const records = await svc.calibration(2026);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ season: 2026, matchupPeriodId: 12, me: '1', final: { margin: live.margin } });
    expect(records[0]!.samples.map(s => s.stage)).toEqual(['pre', 'half']);
    expect(await svc.calibration(2025)).toEqual([]);
  });
});

describe('/api/calibration', () => {
  it('returns each league’s records and isolates a failing league', async () => {
    const { default: app } = await import('../src/index');
    const record = recordSample(undefined, at('pre'), 'a', 2026)!;
    const LEAGUE = {
      idFromName: (n: string) => n,
      get: (id: string) => ({ calibration: async (season: number) => {
        if (id.endsWith(':2')) throw new Error('offline');
        return season === 2026 ? [record] : [];
      } }),
    };
    const env = { ENV: 'dev', ESPN_S2: 's', ESPN_SWID: '{x}', ALLOWED_EMAIL: 'me@example.com', LEAGUE_IDS: '1,2', SEASON: '2026', LEAGUE, NFL: {} } as any;
    const body = await (await app.request('http://localhost:8787/api/calibration', {}, env)).json() as any;
    expect(body.leagues).toMatchObject([
      { leagueId: '1', season: 2026, records: [{ matchupPeriodId: 12 }] },
      { leagueId: '2', records: [], error: 'offline' },
    ]);
    const prior = await (await app.request('http://localhost:8787/api/calibration?season=2025', {}, env)).json() as any;
    expect(prior.leagues[0]).toMatchObject({ season: 2025, records: [] });
  });
});
