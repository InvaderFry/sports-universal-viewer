// Replay mode (`pnpm dev:replay`): the fake ESPN server and the Worker's switch to it.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EspnClient, makeEspnAdapter } from '../src/adapters/espn';
import { MatchupSchema } from '../src/adapters/types';
import { fetchNflState } from '../src/nflState';
import { currentKey, replayStatus, settingsKey, upstreamFor } from '../src/replay';
import { computeNextPollAt } from '../src/snapshot';
import { SANITIZED_DIR } from '../scripts/lib';
import {
  applyFantasyFilter, createReplayServer, handle, loadRecording, parseSeek, pickFrame, ReplayClock,
  replayState, retimeScoreboard, settingsForWeek, stampToMs, timeline, waitUntilReady, type Frame,
} from '../scripts/replay-server';

const rec = loadRecording(SANITIZED_DIR);
const frames = timeline(rec, 12);

describe('recording', () => {
  it('reads the sanitized week 12 fixtures, keyed by the league ID inside settings.json', () => {
    expect(rec.leagues.length).toBeGreaterThanOrEqual(2);
    expect(new Set(rec.leagues.map((l) => l.leagueId)).size).toBe(rec.leagues.length);
    for (const l of rec.leagues) {
      expect(l.leagueId).toMatch(/^\d+$|^public-a$/);
      expect(l.weeks.get(12)?.frames.length).toBeGreaterThan(0);
    }
    expect(frames).toEqual([...frames].sort((a, b) => a - b));
    expect(stampToMs('2026-11-29T21-57-47-318Z')).toBe(Date.parse('2026-11-29T21:57:47.318Z'));
  });

  it('picks the newest snapshot at or before the clock', () => {
    const f = (at: number) => ({ at, stamp: String(at), live: '', nfl: '' }) as Frame;
    const list = [f(10), f(20), f(30)];
    expect(pickFrame(list, 5).at).toBe(10);
    expect(pickFrame(list, 20).at).toBe(20);
    expect(pickFrame(list, 29).at).toBe(20);
    expect(pickFrame(list, 99).at).toBe(30);
  });
});

describe('clock', () => {
  it('runs at speed, pauses, seeks, and stops at the end', () => {
    let real = 1_000_000;
    const c = new ReplayClock(0, 3_600_000, { speed: 10, now: () => real });
    real += 60_000;
    expect(c.virtual()).toBe(600_000);
    c.pause();
    real += 60_000;
    expect(c.virtual()).toBe(600_000);
    c.setSpeed(2);
    c.play();
    real += 30_000;
    expect(c.virtual()).toBe(660_000);
    c.seek(-5);
    expect(c.virtual()).toBe(0);
    real += 10 * 3_600_000;
    expect(c.virtual()).toBe(3_600_000);
    expect(c.playing).toBe(false);
    c.play({ restartAtEnd: false }); // startup with --from end: stay on the last snapshot
    expect(c.virtual()).toBe(3_600_000);
    c.play(); // the Play button at the end: restart
    expect(c.virtual()).toBe(0);
  });

  it('maps recorded instants onto real time at the current speed', () => {
    const real = 5_000_000;
    const c = new ReplayClock(0, 10 * 3_600_000, { from: 3_600_000, speed: 10, now: () => real });
    // A kickoff 1 recorded hour away is 6 real minutes away at 10×.
    expect(c.realTimeOf(2 * 3_600_000)).toBe(real + 360_000);
  });

  it('reads seek targets as US Eastern wall times on the recording day', () => {
    const start = Date.parse('2026-11-29T17:45:00Z'); // 12:45 pm ET
    const ctx = { start, end: start + 12 * 3_600_000, current: start + 3_600_000 };
    expect(new Date(parseSeek('13:00', ctx)).toISOString()).toBe('2026-11-29T18:00:00.000Z');
    expect(new Date(parseSeek('4:25pm', ctx)).toISOString()).toBe('2026-11-29T21:25:00.000Z');
    expect(new Date(parseSeek('sun 8:20pm', ctx)).toISOString()).toBe('2026-11-30T01:20:00.000Z');
    expect(new Date(parseSeek('mon 20:15', ctx)).toISOString()).toBe('2026-12-01T01:15:00.000Z');
    expect(parseSeek('+30m', ctx)).toBe(ctx.current + 1_800_000);
    expect(parseSeek('-90s', ctx)).toBe(ctx.current - 90_000);
    expect(parseSeek('start', ctx)).toBe(start);
    expect(parseSeek('2026-11-29T20:00:00Z', ctx)).toBe(Date.parse('2026-11-29T20:00:00Z'));
    expect(() => parseSeek('soon', ctx)).toThrow(/can't read/);
  });
});

describe('response shaping', () => {
  it('re-times kickoffs only', () => {
    const raw = { week: { number: 12 }, events: [{ id: '1', date: '2026-11-29T18:00Z', competitions: [{ date: '2026-11-29T18:00Z', status: { displayClock: '5:00' } }] }] };
    const out = retimeScoreboard(raw, (t) => t + 1000);
    expect(out.events[0].date).toBe('2026-11-29T18:00:01.000Z');
    expect(out.events[0].competitions[0].date).toBe('2026-11-29T18:00:01.000Z');
    expect(out.events[0].competitions[0].status).toEqual({ displayClock: '5:00' });
    expect(raw.events[0].date).toBe('2026-11-29T18:00Z');
  });

  it('applies the X-Fantasy-Filter like ESPN', () => {
    const live = { schedule: [
      { matchupPeriodId: 12, home: { teamId: 1 }, away: { teamId: 2 } },
      { matchupPeriodId: 12, home: { teamId: 3 }, away: { teamId: 4 } },
      { matchupPeriodId: 11, home: { teamId: 1 }, away: { teamId: 3 } },
    ] };
    const filter = (teamIds?: number[]) => JSON.stringify({ schedule: { filterMatchupPeriodIds: { value: [12] }, ...(teamIds ? { filterTeamIds: { value: teamIds } } : {}) } });
    expect(applyFantasyFilter(live, filter()).schedule).toHaveLength(2);
    expect(applyFantasyFilter(live, filter([4])).schedule).toEqual([live.schedule[1]]);
    expect(applyFantasyFilter(live, undefined)).toBe(live);
  });

  it('presents settings as the replayed week', () => {
    expect(settingsForWeek({ scoringPeriodId: 15, status: { currentMatchupPeriod: 15 } }, 12))
      .toEqual({ scoringPeriodId: 12, status: { currentMatchupPeriod: 15, latestScoringPeriod: 12 } });
  });

  it('routes requests and rejects unknown leagues, weeks and speeds', () => {
    const state = replayState({ recording: rec, week: 12, playing: false });
    const id = rec.leagues[0].leagueId;
    const base = `http://x/espn/seasons/2026/segments/0/leagues`;
    expect(handle(state, 'GET', new URL(`${base}/${id}?view=mSettings&view=mTeam`), {}).status).toBe(200);
    expect(handle(state, 'GET', new URL(`${base}/999?view=mSettings`), {}).status).toBe(404);
    expect(handle(state, 'GET', new URL(`${base}/${id}?scoringPeriodId=3`), {}).status).toBe(404);
    expect(handle(state, 'GET', new URL('http://x/nfl/scoreboard?week=3'), {}).status).toBe(404);
    expect(handle(state, 'POST', new URL('http://x/control/speed?x=0'), {}).status).toBe(400);
    expect(handle(state, 'POST', new URL('http://x/control/seek?t=nope'), {}).status).toBe(400);
    const r = handle(state, 'POST', new URL('http://x/control/speed?x=30'), {});
    expect(r.body).toMatchObject({ speed: 30, playing: false, week: 12 });
  });
});

describe('Worker switch', () => {
  it('only honors REPLAY_URL with ENV=dev', () => {
    expect(upstreamFor({ ENV: 'prod', REPLAY_URL: 'http://127.0.0.1:8790' }).replayUrl).toBeUndefined();
    expect(upstreamFor({ REPLAY_URL: 'http://127.0.0.1:8790' }).espnBase).toMatch(/^https:\/\/lm-api-reads\.fantasy\.espn\.com/);
    expect(upstreamFor({ ENV: 'dev', REPLAY_URL: 'http://127.0.0.1:8790/' })).toEqual({
      espnBase: 'http://127.0.0.1:8790/espn', scoreboardUrl: 'http://127.0.0.1:8790/nfl/scoreboard', replayUrl: 'http://127.0.0.1:8790', maxTtlS: 3,
    });
  });

  it('keeps cached settings apart per replayed week (they decide the current week)', () => {
    expect(settingsKey(2026, upstreamFor({ ENV: 'prod', REPLAY_URL: 'http://127.0.0.1:8790', REPLAY_WEEK: '14' }))).toBe('settings:2026');
    const w14 = settingsKey(2026, upstreamFor({ ENV: 'dev', REPLAY_URL: 'http://127.0.0.1:8790', REPLAY_WEEK: '14' }));
    const w13 = settingsKey(2026, upstreamFor({ ENV: 'dev', REPLAY_URL: 'http://127.0.0.1:8790', REPLAY_WEEK: '13' }));
    expect(w14).toBe('settings:2026:replay-w14');
    expect(w13).not.toBe(w14);
    expect(w14).not.toBe('settings:2026');
    expect(currentKey(upstreamFor({ ENV: 'dev', REPLAY_URL: 'http://127.0.0.1:8790', REPLAY_WEEK: '13' }))).toBe('current-replay-w13');
    expect(currentKey(upstreamFor({ ENV: 'prod', REPLAY_URL: 'http://127.0.0.1:8790', REPLAY_WEEK: '13' }))).toBeUndefined();
  });

  it('polls faster in replay mode only', () => {
    const now = 1_000_000;
    const r = [{ freshUntil: now + 3000, nextRetryAt: null, nfl: null }];
    expect(computeNextPollAt(r, now, () => 0)).toBe(now + 15_000);
    expect(computeNextPollAt(r, now, () => 0, 2000)).toBe(now + 3250);
  });
});

describe('end to end: the real ESPN client and parser against the replay server', () => {
  const state = replayState({ recording: rec, week: 12, playing: false, from: frames[frames.length - 1] });
  const server = createReplayServer(state);
  let base = '';
  beforeAll(() => new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    resolve();
  })));
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it('every recorded league parses into a valid matchup', async () => {
    const up = upstreamFor({ ENV: 'dev', REPLAY_URL: base });
    const nfl = await fetchNflState({ url: up.scoreboardUrl });
    expect(nfl.week).toBe(12);
    expect(nfl.games.length).toBeGreaterThan(0);
    for (const l of rec.leagues) {
      const settings = JSON.parse(JSON.stringify(handle(state, 'GET', new URL(`${base}/espn/seasons/2026/segments/0/leagues/${l.leagueId}?view=mSettings`), {}).body));
      const myTeamId = String(settings.teams[0].id);
      const league = { provider: 'espn' as const, leagueId: l.leagueId, season: l.season ?? 2026, myTeamId, displayName: l.folder, sortOrder: 1 };
      const adapter = makeEspnAdapter(new EspnClient({ espnS2: 'replay', swid: '{x}' }, { base: up.espnBase }));
      const m = await adapter.getMatchup(league, undefined, { espnS2: 'replay', swid: '{x}' }, nfl);
      expect(MatchupSchema.safeParse(m).success).toBe(true);
      expect(m.scoringPeriodId).toBe(12);
      expect(m.me.teamId).toBe(myTeamId);
    }
    expect(await replayStatus(up)).toMatchObject({ week: 12, playing: false, speed: 1 });
  });
});

describe('a recording where leagues stop at different times', () => {
  const dir = mkdtempSync(join(tmpdir(), 'replay-'));
  const sun = Date.parse('2026-11-29T21:00:00Z');
  const mon = Date.parse('2026-12-01T01:00:00Z');
  const stamp = (ms: number) => new Date(ms).toISOString().replace(/[:.]/g, '-');
  const league = (id: string, times: number[]) => {
    const w = join(dir, id, 'w12');
    mkdirSync(w, { recursive: true });
    writeFileSync(join(w, 'settings.json'), JSON.stringify({ id: Number(id), seasonId: 2026, scoringPeriodId: 12, settings: {} }));
    for (const t of times) {
      writeFileSync(join(w, `${stamp(t)}.live.json`), JSON.stringify({ schedule: [] }));
      writeFileSync(join(w, `${stamp(t)}.nfl.json`), JSON.stringify({ week: { number: 12 }, events: [], takenAt: t }));
    }
  };
  league('111', [sun - 3_600_000, sun]); // recorded Sunday only
  league('222', [sun - 3_600_000, mon]); // kept going into Monday night
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('serves the newest NFL scoreboard from any league', () => {
    const state = replayState({ recording: loadRecording(dir), week: 12, playing: false, from: mon });
    const nfl = (u: string) => handle(state, 'GET', new URL(u), {}).body as { takenAt: number };
    expect(nfl('http://x/nfl/scoreboard').takenAt).toBe(mon);
    expect(nfl('http://x/nfl/scoreboard?week=12').takenAt).toBe(mon);
    state.clock.seek(sun + 60_000);
    expect(nfl('http://x/nfl/scoreboard').takenAt).toBe(sun);
  });
});

describe('startup', () => {
  it('waits for the Worker to answer before the clock runs', async () => {
    const server = createServer((_req, res) => res.end('ok'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as AddressInfo).port;
    expect(await waitUntilReady(`http://127.0.0.1:${port}/api/health`, { timeoutMs: 2000 })).toBe(true);
    await new Promise<void>((r) => server.close(() => r()));
    expect(await waitUntilReady(`http://127.0.0.1:${port}/api/health`, { timeoutMs: 300, intervalMs: 50 })).toBe(false);
  });
});

it('retains observation coverage across a broken recorded frame', async () => {
  const { indexRecording } = await import('../scripts/replay-history');
  const l = rec.leagues[0];
  const w = l.weeks.get(12)!;
  const first = w.frames[0];
  const bad = { ...first, at: first.at + 60000, live: first.live + '.missing' };
  const last = { ...first, at: first.at + 360000 };
  const recording = { ...rec, leagues: [{ ...l, weeks: new Map([[12, { ...w, frames: [first, bad, last] }]]) }] };
  const state = replayState({ recording, week: 12, playing: false });
  const league = { provider: 'espn' as const, leagueId: l.leagueId, season: 2026, myTeamId: '1', displayName: 'Test', sortOrder: 1 };
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const history = indexRecording(state, [league]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Skipped 1 '));
    expect(history.at(last.at).coverage[l.leagueId]).toMatchObject({ count: 2, first: new Date(first.at).toISOString() });
    expect(history.at(bad.at).coverage[l.leagueId].count).toBe(1);
  } finally { warn.mockRestore(); }
});
