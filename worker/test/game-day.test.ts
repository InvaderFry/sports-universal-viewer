import { changes } from '../../web/src/alerts';
import { forecast } from '../../web/src/forecast';
import { describe, expect, it, vi } from 'vitest';
import type { LeagueCard, LeagueConfig, Matchup, NflState, PlayerSlot } from '../src/adapters/types';
import type { Env } from '../src/env';
import app from '../src/index';
import type { FeedEvent } from '../src/feed';
import { updateRecap } from '../src/recap';
import { buildRooting } from '../src/rooting';
import { SnapshotService, type KvStore } from '../src/snapshot';
import { winScenarios } from '../../web/src/win';

const AT = Date.parse('2026-11-29T21:00:00Z');
const league: LeagueConfig = { provider: 'espn', leagueId: '1', season: 2026, myTeamId: '1', displayName: 'Game Day', sortOrder: 1 };
const player: PlayerSlot = {
  slot: 'QB', points: 5, projected: 15,
  player: { providerPlayerId: '1', name: 'My QB', position: 'QB', nflTeam: 'CIN' },
  game: { nflGameId: '1', state: 'in', period: 3, clock: '15:00', opponent: 'BUF', homeAway: 'home', kickoff: new Date(AT).toISOString() },
};

function matchup(margin: number, week = 12, status: Matchup['status'] = 'live'): Matchup {
  const side = { pointsThisWeek: 50, startersLeft: 0, startersPlaying: 1, startersDone: 0, starters: [player], bench: [] };
  return {
    scoringPeriodId: week, matchupPeriodId: week, matchupWeeks: [week], isPlayoff: false, status, margin,
    me: { ...side, teamId: '1', name: 'My team', points: 50 + margin },
    opponent: { ...side, teamId: '2', name: 'Opponent', points: 50, starters: [] },
  };
}

const nfl: NflState = { season: 2026, seasonType: 2, week: 12, fetchedAt: new Date(AT).toISOString(), games: [], anyLive: true, nextKickoff: null };
function card(m: Matchup, extra: Partial<LeagueCard> = {}): LeagueCard {
  return {
    provider: 'espn', leagueId: league.leagueId, leagueName: league.displayName, matchup: m,
    lastSuccessAt: nfl.fetchedAt, stale: false, error: null, failCount: 0, nextRetryAt: null, ...extra,
  };
}

describe('Game-day views', () => {
  it('ranks unfinished matchups by remaining points and calculates the smallest lead', () => {
    const down = matchup(-3.25);
    const tied = matchup(0);
    tied.me.starters = [{ ...player, projected: 5 }, { ...player, player: { ...player.player!, providerPlayerId: '2' }, game: undefined, gameStatus: 'unknown' }];
    const scenarios = winScenarios([
      card(tied, { leagueId: '2' }), card(down), card(matchup(10, 12, 'final')), card(matchup(10, 11)),
    ], 12);
    expect(scenarios.map((s) => s.card.leagueId)).toEqual(['1', '2']);
    expect(scenarios[0]).toMatchObject({ swing: 7.5, pointsToLead: 3.26, myEstimate: 7.5, theirEstimate: 0, target: 3.26 });
    expect(scenarios[1]).toMatchObject({ pointsToLead: 0.01, incompleteProjection: true, myEstimate: undefined, theirEstimate: 0 });
  });

  it('accounts for opponent production when calculating a lead target', () => {
    const game = matchup(-3.25);
    game.opponent!.starters = [player];
    expect(winScenarios([card(game)])[0]).toMatchObject({ theirEstimate: 7.5, target: 10.76 });
  });

  it('marks same-week stale impacts and excludes a previous week from Rooting', () => {
    const r = buildRooting([card(matchup(5), { stale: true }), card(matchup(9, 11), { leagueId: '2', leagueName: 'Old Week' })], 12);
    expect(r.staleLeagues).toEqual(['Game Day']);
    expect(r.missingLeagues).toEqual(['Old Week']);
    expect(r.players[0]).toMatchObject({ net: 5, impacts: [{ stale: true }] });
  });

  it('keeps the same player in different weeks without netting those weeks together', () => {
    const latest = card(matchup(5), { stale: true });
    const earlier = card(matchup(9, 11), { leagueId: '2', leagueName: 'Old Week' });
    const r = buildRooting([latest, earlier]);
    expect(r.missingLeagues).toEqual([]);
    expect(r.players).toHaveLength(2);
    expect(r.players).toEqual(expect.arrayContaining([
      expect.objectContaining({ scoringPeriodId: 11, net: 5, impacts: [expect.objectContaining({ leagueId: '2' })] }),
      expect.objectContaining({ scoringPeriodId: 12, net: 5, impacts: [expect.objectContaining({ leagueId: '1' })] }),
    ]));
    expect(winScenarios([latest, earlier]).map((scenario) => scenario.card.leagueId)).toEqual(['1', '2']);
  });

  it('leaves a completed playoff week out of To Win and records its margin without declaring a winner', () => {
    const firstWeek: Matchup = { ...matchup(7), matchupWeeks: [12, 13], scoringPeriodComplete: true };
    const result = updateRecap(matchup(7), firstWeek, undefined, nfl.fetchedAt);
    expect(result).toMatchObject({ weekFinalMargin: 7 });
    expect(result?.finalMargin).toBeUndefined();
    expect(winScenarios([card(firstWeek)])).toEqual([]);
  });

  it('returns each league’s current plays through the dashboard and filters explicit week requests', async () => {
    const entries = [card(matchup(5)), card(matchup(9, 11), { leagueId: '2', leagueName: 'Old Week' })];
    const namespace = {
      idFromName: (name: string) => name.split(':').pop(),
      get: (id: string) => ({
        getCard: async () => {
          const entry = entries.find((c) => c.leagueId === id)!;
          const event: FeedEvent = {
            id, provider: 'espn', leagueId: id, leagueName: entry.leagueName, playerId: '1', name: 'My QB', position: 'QB',
            at: nfl.fetchedAt, sinceMs: 30_000, scoringPeriodId: entry.matchup!.scoringPeriodId, nflTeam: 'CIN',
            side: 'me', slot: 'QB', delta: 5, points: 5, marginAfter: entry.matchup!.margin,
          };
          return { card: entry, feed: [event] };
        },
      }),
    } as unknown as Env['LEAGUE'];
    const env = {
      ENV: 'dev', LEAGUES_JSON: JSON.stringify([league, { ...league, leagueId: '2' }]),
      ESPN_S2: 'fixture', ESPN_SWID: '{fixture}', LEAGUE: namespace,
    };
    const get = async (query: string) => (await app.request(`http://localhost/api/dashboard${query}`, {}, env)).json();
    expect(await get('')).toMatchObject({ nflWeek: 12, feed: [{ scoringPeriodId: 12 }, { scoringPeriodId: 11 }] });
    expect(await get('?week=12&scoresOnly=1')).toMatchObject({ feed: [], recaps: {} });
    expect(await get('?week=12')).toMatchObject({ nflWeek: 12, feed: [{ scoringPeriodId: 12 }] });
  });
});

describe('Stored recap history', () => {
  it('records lead changes through ties, persists final margins, and survives week rollover', async () => {
    const map = new Map<string, unknown>();
    let recapReads = 0;
    const store: KvStore = {
      get: async <T>(key: string) => {
        if (key.startsWith('recap:')) recapReads++;
        return structuredClone(map.get(key)) as T | undefined;
      },
      put: async (key, value) => { map.set(key, structuredClone(value)); },
    };
    let now = AT;
    let week = 12;
    let next = matchup(5);
    const setup = () => new SnapshotService({
      now: () => now, store, getNfl: async (requestedWeek) => ({ ...nfl, week: requestedWeek ?? week }),
      fetchMatchup: async () => next,
    });
    const svc = setup();
    const initial = await Promise.all([svc.getCard({ league }), svc.getCard({ league })]);
    expect(initial.every(({ recap }) => recap === undefined)).toBe(true);
    next = matchup(0);
    now += 31_000;
    expect((await svc.getCard({ league })).recap?.leadChangeCount).toBe(0);
    next = matchup(-7, 12, 'final');
    now += 31_000;
    expect((await svc.getCard({ league })).recap).toMatchObject({
      leadChangeCount: 1, finalMargin: -7, leadChanges: [{ from: 0, to: -7 }], biggestSwings: [{ from: 0, to: -7 }, { from: 5, to: 0 }],
    });
    expect(recapReads).toBe(1);
    week = 13;
    next = matchup(4, 13);
    expect((await svc.getCard({ league })).recap).toBeUndefined();
    const offline = new SnapshotService({
      store, now: () => now, getNfl: async () => nfl,
      fetchMatchup: async () => { throw new Error('ESPN down'); },
    });
    expect(await offline.getCard({ league, week: 12 })).toMatchObject({ card: { matchup: null }, recap: { finalMargin: -7 } });
    now += 31_000;
    next = matchup(-7, 12, 'final');
    const historical = await setup().getCard({ league, week: 12 });
    expect(historical.recap).toMatchObject({ week: 12, finalMargin: -7, leadChangeCount: 1 });
    expect((await setup().getCard({ league: { ...league, season: 2027 }, week: 12 })).recap).toBeUndefined();

    const restarted = setup();
    const namespace = {
      idFromName: (name: string) => name,
      get: () => ({ getCard: restarted.getCard.bind(restarted) }),
    } as unknown as Env['LEAGUE'];
    const response = await app.request('http://localhost/api/dashboard?week=12', {}, {
      ENV: 'dev', LEAGUES_JSON: JSON.stringify([league]), ESPN_S2: 'fixture', ESPN_SWID: '{fixture}',
      LEAGUE: namespace,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ nflWeek: 12, recaps: { '1': { finalMargin: -7, leadChangeCount: 1 } } });
  });
});

describe('win estimates', () => {
  it('uses stable draws and responds monotonically to score changes', () => {
    const base = forecast(card(matchup(-6)))!;
    expect(base.win).toBeGreaterThan(0.2);
    expect(base.win).toBeLessThan(0.8);
    expect(forecast(card(matchup(-6)))).toEqual(base);
    expect(base.win + base.gain).toEqual(forecast(card(matchup(0)))!.win);
    expect(base.win + base.loss).toEqual(forecast(card(matchup(-12)))!.win);
    expect(base.gain).toBeGreaterThan(0);
    expect(base.loss).toBeLessThan(0);
  });

  it('withholds unreliable or resolved forecasts', () => {
    const m = matchup(1);
    const missing = { ...m.me, starters: [{ ...player, projected: undefined }] };
    for (const c of [card(m, { stale: true }), card({ ...m, opponent: null }), card({ ...m, me: missing }),
      card({ ...m, nflStatusStale: true }), card({ ...m, matchupWeeks: [12, 13] }), card(matchup(1, 12, 'final'))]) {
      expect(forecast(c)).toBeUndefined();
    }
  });
});

it('retains the last 120 margin changes and starts fresh for a new week', () => {
  let history: ReturnType<typeof updateRecap>;
  for (let i = 1; i <= 125; i++) {
    history = updateRecap(matchup(i - 1), matchup(i), history, new Date(AT + i * 1000).toISOString());
  }
  expect(history!.recentChanges).toHaveLength(120);
  expect(history!.recentChanges![0]).toMatchObject({ from: 5, to: 6 });
  expect(history!.recentChanges!.at(-1)?.to).toBe(125);
  expect(updateRecap(matchup(125), matchup(125), history, nfl.fetchedAt)).toBe(history);
  expect(updateRecap(matchup(125), matchup(1, 13), history, nfl.fetchedAt)).toBeUndefined();
});

describe('game-day alerts', () => {
  const enabled = new Set(['lead', 'close', 'odds', 'final', 'lineup']);
  it('combines enabled events and sends just the result at full time', () => {
    const a = card(matchup(-25)), b = card(matchup(2));
    const before = { ...a, estimate: forecast(a) };
    const after = { ...b, estimate: forecast(b) };
    expect(changes(before, after, 12, enabled)).toEqual([
      'You took the lead by 2.00', 'Within 5 points', expect.stringContaining('Est. win chance'),
    ]);
    expect(changes(before, after, 12, new Set(['close']))).toEqual(['Within 5 points']);
    expect(changes(before, card(matchup(2, 12, 'final')), 12, enabled)).toEqual(['Win · 52.00 – 50.00']);
  });

  it('suppresses stale scores, rollover, changed opponents and repeated warnings', () => {
    const before = card(matchup(-6));
    const m = matchup(3);
    m.me.starters = [{ ...player, game: { ...player.game!, state: 'pre' }, player: { ...player.player!, injuryStatus: 'OUT' } }];
    expect(changes(before, card(m), 12, enabled).join()).toContain('My QB · out');
    expect(changes(card(m), card(m), 12, enabled)).toEqual([]);
    expect(changes(before, card(m, { stale: true }), 12, enabled)).toEqual([]);
    expect(changes(before, card(m), 13, enabled)).toEqual([]);
    m.opponent!.teamId = '3';
    expect(changes(before, card(m), 12, enabled)).toEqual([]);
  });
});

it('alerts once when a second identical starter slot becomes empty', () => {
  const empty = { slot: 'WR', points: 0, player: null };
  const a = matchup(0), b = matchup(0);
  a.me.starters = [empty];
  b.me.starters = [empty, empty];
  expect(changes(card(a), card(b), 12, new Set(['lineup']))).toEqual(['WR is empty']);
});

it('uses the same live defense adjustment for lead targets, rooting and forecasts', () => {
  const m = matchup(-4);
  const defense = { ...player, player: { ...player.player!, position: 'DST' }, projected: 6, points: 10 };
  m.opponent!.starters = [defense];
  m.me.starters = [];
  const c = card(m);
  expect(winScenarios([c])[0]).toMatchObject({ theirEstimate: -2, target: 2.01 });
  expect(buildRooting([c]).players[0].netRemaining).toBe(2);
  expect(forecast(c)!.win).toBeGreaterThan(0);
});

it('reconstructs bounded replay feeds and recaps identically on rewind and big-play seek', async () => {
  const { ReplayHistory } = await import('../scripts/replay-history');
  const { handle, ReplayClock } = await import('../scripts/replay-server');
  const history = new ReplayHistory();
  const a = matchup(-2);
  const b = structuredClone(matchup(4));
  b.me.starters[0].points += 6;
  history.record(league, AT, a);
  history.record(league, AT + 1000, b, a);
  const state = { history, week: 12, clock: new ReplayClock(AT, AT + 2000, { playing: false }),
    frames: [AT, AT + 1000, AT + 2000], rec: { dir: '', leagues: [] } };
  const seek = (t: string) => handle(state, 'POST', new URL('http://localhost/control/seek?t=' + t), {});
  const view = () => history.at(state.clock.virtual());
  const before = view();
  expect(seek('next').status).toBe(200);
  const after = view();
  expect(after.coverage[league.leagueId].count).toBe(2);
  expect(before.coverage[league.leagueId].count).toBe(1);
  expect(after.feed[0].delta).toBe(6);
  expect(after.recaps['1'].leadChangeCount).toBe(1);
  seek('start');
  expect(view()).toEqual(before);
  seek('end');
  expect(seek('previous').status).toBe(200);
  expect(view()).toEqual(after);
});

it('applies league weights only to combined importance and uses the selected close threshold', async () => {
  const { importance } = await import('../../web/src/importance');
  const a = { ...card(matchup(12)), estimate: { gain: 0.1, loss: -0.1, win: 0.5 } };
  const players = buildRooting([a]).players;
  const impact = importance([a], players, { '1': 3 }).get(players[0])!;
  expect(impact.total).toBeCloseTo(0.3);
  expect([...impact.effects.values()]).toEqual([0.1]);
  expect(changes(a, card(matchup(8)), 12, new Set(['close']), 10)).toEqual(['Within 10 points']);
});

it('tracks the analytic one-event probability for a tied matchup with a single active starter', () => {
  // At halftime a 3.6 point QB projection leaves mean 1.8, or one
  // expected burst. The small rounding threshold costs <0.2 percentage points.
  const m = structuredClone(matchup(0));
  m.me.starters[0].projected = 3.6;
  expect(Math.abs(forecast(card(m))!.win - (1 - Math.exp(-1)))).toBeLessThan(0.03);
});

it('limits previous-season history to regular weeks and resolves ownership afresh', async () => {
  const requests: LeagueConfig[] = [];
  const namespace = {
    idFromName: (name: string) => name,
    get: () => ({ getCard: async (req: { league: LeagueConfig }) => {
      requests.push(req.league);
      return { card: card(matchup(0)), feed: [] };
    } }),
  } as unknown as Env['LEAGUE'];
  const env = { ENV: 'dev', LEAGUES_JSON: JSON.stringify([league]), ESPN_S2: 'fixture', ESPN_SWID: '{fixture}', LEAGUE: namespace };
  const query = (suffix: string) => app.request('http://localhost/api/dashboard?season=previous' + suffix, {}, env);
  expect((await query('')).status).toBe(400);
  expect((await query('&week=19')).status).toBe(400);
  expect((await query('&week=12')).status).toBe(200);
  expect(requests).toEqual([{ ...league, season: 2025, myTeamId: '' }]);
});

it.each([true, false])('revises a completed score once and preserves the original swings (round over = %s)', roundOver => {
  const end = (margin: number): Matchup => roundOver ? matchup(margin, 12, 'final')
    : { ...matchup(margin), matchupWeeks: [12, 13], scoringPeriodComplete: true };
  const first = updateRecap(matchup(3), end(2), undefined, nfl.fetchedAt)!;
  const revised = updateRecap(end(2), end(-1), first, nfl.fetchedAt)!;
  expect(revised.latestMargin).toBe(-1);
  expect(revised.finalMargin).toBe(roundOver ? -1 : undefined);
  expect(revised.weekFinalMargin).toBe(roundOver ? undefined : -1);
  expect(revised.recentChanges).toEqual(first.recentChanges);
  expect(revised.leadChangeCount).toBe(0);
  expect(updateRecap(end(-1), end(-1), revised, nfl.fetchedAt)).toBe(revised);
});

it('keeps replay scores on a clock failure, suppresses stale history and skips season metadata calls', async () => {
  const fetchReplay = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new DOMException('timeout', 'TimeoutError'));
  const data = card(matchup(5));
  const namespace = {
    idFromName: (name: string) => name,
    get: () => ({ getCard: async () => ({ card: data, feed: [{ at: nfl.fetchedAt }], recap: { week: 12 } }) }),
  } as unknown as Env['LEAGUE'];
  const env = { ENV: 'dev', LEAGUES_JSON: JSON.stringify([league]), ESPN_S2: 'fixture', ESPN_SWID: '{fixture}',
    LEAGUE: namespace, REPLAY_URL: 'http://localhost:8790' };
  const query = (suffix: string) => app.request('http://localhost/api/dashboard' + suffix, {}, env);
  try {
    const response = await query('');
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ replayMode: true, leagues: [data], feed: [], recaps: {} });
    expect(fetchReplay).toHaveBeenCalledTimes(1);
    expect((await query('?week=11&scoresOnly=1')).status).toBe(200);
    expect(fetchReplay).toHaveBeenCalledTimes(1);
    await query('?week=10');
    expect(fetchReplay.mock.calls[1][0]).toBe('http://localhost:8790/control/status');
  } finally { fetchReplay.mockRestore(); }
});
