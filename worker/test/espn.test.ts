import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WORKER_DIR } from '../scripts/lib';
import { MatchupSchema } from '../src/adapters/types';
import { matchupPeriodFor, parseEspnMatchup, resolveMyTeamId, summarizeLeagueSettings } from '../src/adapters/espn';
import { parseScoreboard } from '../src/nflState';
import { SWID, syntheticLive, syntheticSettings } from './synthetic';
import { sortCards } from '../../web/src/sort';

const nfl = parseScoreboard(
  JSON.parse(readFileSync(join(WORKER_DIR, 'test/fixtures/nfl/2026-w12-live.json'), 'utf8')),
  new Date('2026-11-29T20:10:00Z'),
);

describe('summarizeLeagueSettings', () => {
  it('reads teams, owners, scoring and playoff format', () => {
    const s = summarizeLeagueSettings(syntheticSettings({ twoWeekPlayoffs: true }));
    expect(s.leagueName).toBe('Synthetic League');
    expect(s.scoringLabel).toBe('Half PPR');
    expect(s.teams.find((t) => t.teamId === '2')?.name).toBe('Beta Bots'); // location + nickname fallback
    expect(s.teams.find((t) => t.teamId === '1')?.owner).toBe('me_owner');
    expect(s.playoff).toMatchObject({ teamCount: 4, matchupPeriodLength: 2, firstMatchupPeriod: 15, firstScoringPeriod: 15 });
    expect(s.playoff.rounds).toEqual([
      { matchupPeriodId: 15, scoringPeriods: [15, 16] },
      { matchupPeriodId: 16, scoringPeriods: [17] },
    ]);
  });
  it('maps NFL weeks to matchup periods without assuming they are equal', () => {
    const s = summarizeLeagueSettings(syntheticSettings({ twoWeekPlayoffs: true }));
    expect(matchupPeriodFor(s, 12)).toBe(12);
    expect(matchupPeriodFor(s, 16)).toBe(15);
    expect(matchupPeriodFor(s, 17)).toBe(16);
  });
  it('falls back to SWID ↔ owner to find my team', () => {
    const s = summarizeLeagueSettings(syntheticSettings());
    expect(resolveMyTeamId(s, '', SWID.toLowerCase().replace(/[{}]/g, ''))).toBe('1');
    expect(resolveMyTeamId(s, '3', SWID)).toBe('3');
    expect(() => resolveMyTeamId(s, '', '{nope}')).toThrow();
  });
});

describe('parseEspnMatchup — regular season, live', () => {
  const summary = summarizeLeagueSettings(syntheticSettings());
  const m = parseEspnMatchup(syntheticLive(12, 12), summary, { myTeamId: '1', scoringPeriodId: 12, nfl });

  it('satisfies the common-model contract', () => {
    expect(MatchupSchema.safeParse(m).success).toBe(true);
  });
  it('picks my matchup by matchupPeriodId and side', () => {
    expect(m.matchupPeriodId).toBe(12);
    expect(m.me.teamId).toBe('1');
    expect(m.opponent?.teamId).toBe('2');
    expect(m.isPlayoff).toBe(false);
  });
  it('uses ESPN-reported totals and margin', () => {
    expect(m.me.points).toBe(51.8);
    expect(m.opponent?.points).toBe(38);
    expect(m.margin).toBe(13.8);
    expect(m.me.projected).toBe(101.5); // ESPN's totalProjectedPointsLive in single-week matchups
    expect(m.projectedMargin).toBe(0);
  });
  it('splits starters/bench and orders starters by lineup', () => {
    expect(m.me.starters.map((s) => s.slot)).toEqual(['QB', 'RB', 'WR', 'TE', 'FLEX', 'DST', 'K']);
    expect(m.me.bench.map((s) => s.slot)).toEqual(['BE', 'IR']);
  });
  it('counts starters left / playing / done from NFL game state', () => {
    expect([m.me.startersLeft, m.me.startersPlaying, m.me.startersDone]).toEqual([2, 3, 2]);
    expect([m.opponent!.startersLeft, m.opponent!.startersPlaying, m.opponent!.startersDone]).toEqual([2, 3, 2]);
    expect(m.status).toBe('live');
  });
  it('attaches game info with possession and red zone', () => {
    const qb = m.me.starters[0];
    expect(qb.player).toMatchObject({ name: 'Me QB', position: 'QB', nflTeam: 'CIN' });
    expect(qb.player?.injuryStatus).toBeUndefined(); // ACTIVE is dropped
    expect(qb.game).toMatchObject({ state: 'in', opponent: 'NO', homeAway: 'home', period: 4, clock: '12:49', possession: true });
    const flex = m.me.starters.find((s) => s.slot === 'FLEX')!;
    expect(flex.game).toMatchObject({ opponent: 'NYJ', possession: true, redZone: true });
    // The other side of the CIN–NO game sees the same game-level red-zone flag, without the ball.
    const no = m.me.starters.find((s) => s.player?.nflTeam === 'NO')!;
    expect(no.game).toMatchObject({ opponent: 'CIN', possession: false });
    expect(no.game!.redZone).toBe(qb.game!.redZone);
    expect(no.game!.redZone).toBeDefined();
    // The matchup records which scoreboard its game info came from.
    expect(m.nflFetchedAt).toBe(nfl.fetchedAt);
    expect(flex.projected).toBe(10); // week projection, not the season one
  });
});

describe('parseEspnMatchup — two-week playoff round', () => {
  const summary = summarizeLeagueSettings(syntheticSettings({ twoWeekPlayoffs: true }));
  const live = syntheticLive(16, 15, { prior: { me: 100, opp: 120 } });
  const m = parseEspnMatchup(live, summary, { myTeamId: '1', scoringPeriodId: 16, nfl: { ...nfl, week: 16 } });

  it('labels the round and selects by matchup period, not week', () => {
    expect(MatchupSchema.safeParse(m).success).toBe(true);
    expect(m).toMatchObject({ scoringPeriodId: 16, matchupPeriodId: 15, matchupWeeks: [15, 16], isPlayoff: true });
    expect(m.roundLabel).toBe('Semifinal, week 2 of 2');
  });
  it('carries week-1 points into a cumulative margin; starters are this week only', () => {
    expect(m.me.pointsThisWeek).toBe(51.8);
    expect(m.me.points).toBe(151.8);
    expect(m.opponent?.points).toBe(158);
    expect(m.margin).toBe(-6.2);
    expect(m.me.starters).toHaveLength(7);
    // Projection = prior weeks + this week's remaining projection (computed, not ESPN's single-week number).
    expect(m.me.projected).toBeGreaterThan(151.8);
  });

  it('marks the first scoring week complete while the playoff matchup continues', () => {
    const games = nfl.games.map((game) => ({ ...game, state: 'post' as const }));
    const parsed = parseEspnMatchup(syntheticLive(15, 15), summary, {
      myTeamId: '1', scoringPeriodId: 15, nfl: { ...nfl, week: 15, games, anyLive: false, nextKickoff: null },
    });
    expect(parsed).toMatchObject({ status: 'live', scoringPeriodComplete: true, margin: 13.8 });
  });
});

it('keeps a recent matching scoreboard through a missed refresh and expires old clocks', () => {
  const at = Date.parse(nfl.fetchedAt);
  const summary = summarizeLeagueSettings(syntheticSettings());
  const options = { myTeamId: '1', scoringPeriodId: 12, nfl: { ...nfl, stale: true } };
  const recent = parseEspnMatchup(syntheticLive(), summary, { ...options, now: at + 40_000 });
  expect(recent).toMatchObject({ status: 'live', nflStatusStale: true, me: { startersPlaying: 3, startersLeft: 2 } });
  const expired = parseEspnMatchup(syntheticLive(), summary, { ...options, now: at + 121_000 });
  expect(expired).toMatchObject({ status: 'unknown', me: { points: 51.8, startersPlaying: 0 } });
  const wrongWeek = parseEspnMatchup(syntheticLive(), summary, { ...options, nfl: { ...options.nfl, week: 11 }, now: at + 40_000 });
  expect(wrongWeek.status).toBe('unknown');
});

describe('playoff formats seen in the real leagues', () => {
  // TGTechLeague: 4 teams, semifinal week 15, final over weeks 16+17 (variable length by round).
  const settings = syntheticSettings();
  settings.settings.scheduleSettings = {
    ...settings.settings.scheduleSettings,
    playoffMatchupPeriodLength: 0,
    variablePlayoffMatchupPeriodLength: true,
    playoffMatchupPeriodLengthByRound: { '1': 1, '2': 2 },
    matchupPeriods: { ...Object.fromEntries(Array.from({ length: 14 }, (_, i) => [String(i + 1), [i + 1]])), '15': [15], '16': [16, 17] },
  } as any;
  const summary = summarizeLeagueSettings(settings);
  it('reports per-round lengths instead of a misleading 0', () => {
    expect(summary.playoff.matchupPeriodLength).toBeUndefined();
    expect(summary.playoff.lengthByRound).toEqual({ '1': 1, '2': 2 });
  });
  it('labels semifinal and both weeks of a two-week final', () => {
    const semi = parseEspnMatchup(syntheticLive(15, 15), summary, { myTeamId: '1', scoringPeriodId: 15, nfl: { ...nfl, week: 15 } });
    expect(semi.roundLabel).toBe('Semifinal');
    const f1 = parseEspnMatchup(syntheticLive(16, 16), summary, { myTeamId: '1', scoringPeriodId: 16, nfl: { ...nfl, week: 16 } });
    expect(f1).toMatchObject({ matchupPeriodId: 16, matchupWeeks: [16, 17], roundLabel: 'Final, week 1 of 2', status: 'live' });
    const f2 = parseEspnMatchup(syntheticLive(17, 16, { prior: { me: 90, opp: 80 } }), summary, { myTeamId: '1', scoringPeriodId: 17, nfl: { ...nfl, week: 17 } });
    expect(f2.roundLabel).toBe('Final, week 2 of 2');
    expect(f2.me.points).toBe(141.8);
    expect(f2.margin).toBe(23.8);
  });
});

describe('parseEspnMatchup — bye / errors', () => {
  const summary = summarizeLeagueSettings(syntheticSettings());
  it('handles a bye (no opponent)', () => {
    const m = parseEspnMatchup(syntheticLive(12, 12, { bye: true }), summary, { myTeamId: '1', scoringPeriodId: 12, nfl });
    expect(m.opponent).toBeNull();
    expect(m.margin).toBe(m.me.points);
    expect(m.projectedMargin).toBeUndefined();
  });
  it('throws a parse error when my team is missing', () => {
    expect(() => parseEspnMatchup(syntheticLive(), summary, { myTeamId: '9', scoringPeriodId: 12, nfl })).toThrowError(/no schedule entry/);
    expect(() => parseEspnMatchup({}, summary, { myTeamId: '1', scoringPeriodId: 12, nfl })).toThrowError(/schedule/);
  });
});

describe('parseEspnMatchup — playoff week without my team', () => {
  const summary = summarizeLeagueSettings(syntheticSettings());
  const withoutMe = (week: number) => {
    const raw = syntheticLive(week, week);
    return { ...raw, schedule: raw.schedule.filter((e: any) => e.home?.teamId !== 1 && e.away?.teamId !== 1) };
  };
  it('reports a future round ESPN has not set as pending, not an error', () => {
    const m = parseEspnMatchup(withoutMe(16), summary, { myTeamId: '1', scoringPeriodId: 16, nfl });
    expect(MatchupSchema.parse(m)).toEqual(m);
    expect(m).toMatchObject({ noMatchup: 'pending', status: 'pre', opponent: null, margin: 0, isPlayoff: true, roundLabel: 'Bracket not set' });
    expect(m.me).toMatchObject({ teamId: '1', name: 'Alpha', points: 0, starters: [], bench: [] });
  });
  it('reports the current round with no game as none (final)', () => {
    const m = parseEspnMatchup(withoutMe(16), summary, { myTeamId: '1', scoringPeriodId: 16, nfl: { ...nfl, week: 16 } });
    expect(m).toMatchObject({ noMatchup: 'none', status: 'final', opponent: null, roundLabel: 'No playoff game' });
    expect(m.projectedMargin).toBeUndefined();
  });
  it('treats a previous season as none', () => {
    const m = parseEspnMatchup(withoutMe(16), summary, { myTeamId: '1', scoringPeriodId: 16, nfl: { ...nfl, season: 2027, week: 2 } });
    expect(m.noMatchup).toBe('none');
  });
  it('sorts no-matchup cards below finished games', () => {
    const m = parseEspnMatchup(withoutMe(16), summary, { myTeamId: '1', scoringPeriodId: 16, nfl: { ...nfl, week: 16 } });
    const live = parseEspnMatchup(syntheticLive(16, 16), summary, { myTeamId: '1', scoringPeriodId: 16, nfl: { ...nfl, week: 16 } });
    const card = (leagueId: string, matchup: typeof m) => ({ provider: 'espn' as const, leagueId, leagueName: leagueId, matchup, lastSuccessAt: null, stale: false, error: null, failCount: 0, nextRetryAt: null });
    const finished = { ...live, status: 'final' as const, margin: 40 };
    expect(sortCards([card('out', m), card('done', finished), card('live', live)], 'margin').map(c => c.leagueId)).toEqual(['live', 'done', 'out']);
  });
});

describe('weekly score reconciliation', () => {
  const summary = summarizeLeagueSettings(syntheticSettings({ twoWeekPlayoffs: true }));
  const parse = (raw: ReturnType<typeof syntheticLive>) => parseEspnMatchup(raw, summary,
    { myTeamId: '1', scoringPeriodId: raw.scoringPeriodId, nfl }).me;

  it('compares to the cent without replacing the live total or counting bench players', () => {
    const raw = syntheticLive();
    const team = raw.schedule[1].away!;
    team.totalPoints = 0;
    team.totalPointsLive += 0.00001;
    expect(parse(raw).scoreDifference).toBeUndefined();
    team.totalPointsLive += 0.01;
    const side = parse(raw);
    expect(side.scoreDifference).toMatchObject({ live: side.points, starters: side.pointsThisWeek, roster: side.pointsThisWeek });
    expect(side.points - side.pointsThisWeek).toBeCloseTo(0.01);
  });

  it('excludes cumulative playoff points and compares the correct scoring period', () => {
    const raw = syntheticLive(16, 15, { prior: { me: 100, opp: 90 } });
    const team = raw.schedule[1].away!;
    expect(parse(raw).scoreDifference).toBeUndefined();
    team.pointsByScoringPeriod!['16'] = 0;
    expect(parse(raw).scoreDifference).toMatchObject({ period: 0, live: undefined });
  });

  it('uses a supplied weekly total when the roster is absent', () => {
    const raw = syntheticLive();
    const team = raw.schedule[1].away!;
    Reflect.deleteProperty(team, 'rosterForCurrentScoringPeriod');
    expect(parse(raw)).toMatchObject({ pointsThisWeek: team.totalPointsLive });
    expect(parse(raw).scoreDifference).toBeUndefined();
  });
});

it.each([0, 12.5])('uses starters when a live playoff period total lags at %s and the roster total is absent', period => {
  const raw = syntheticLive(16, 15, { prior: { me: 100, opp: 120 } });
  const team = raw.schedule[1].away!;
  Reflect.deleteProperty(team.rosterForCurrentScoringPeriod, 'appliedStatTotal');
  team.pointsByScoringPeriod!['16'] = period;
  const m = parseEspnMatchup(raw, summarizeLeagueSettings(syntheticSettings({ twoWeekPlayoffs: true })),
    { myTeamId: '1', scoringPeriodId: 16, nfl: { ...nfl, week: 16 } });
  expect(m.me).toMatchObject({ pointsThisWeek: 51.8, points: 151.8, scoreDifference: { period } });
  expect(m.margin).toBe(-6.2);
});

it('compares the starter-only fallback at cent precision', () => {
  const raw = syntheticLive();
  const team = raw.schedule[1].away!;
  Reflect.deleteProperty(team.rosterForCurrentScoringPeriod, 'appliedStatTotal');
  Reflect.deleteProperty(team, 'totalPointsLive');
  team.rosterForCurrentScoringPeriod.entries.forEach((s, i) => {
    s.playerPoolEntry.appliedStatTotal = [0.1, 0.2][i] ?? 0;
  });
  const m = parseEspnMatchup(raw, summarizeLeagueSettings(syntheticSettings()),
    { myTeamId: '1', scoringPeriodId: 12, nfl });
  expect(m.me.pointsThisWeek).toBe(0.3);
  expect(m.me.scoreDifference).toBeUndefined();
});
