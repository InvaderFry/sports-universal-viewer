import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LeagueCard, Matchup } from '../src/adapters/types';
import { parseEspnMatchup, summarizeLeagueSettings } from '../src/adapters/espn';
import { parseScoreboard } from '../src/nflState';
import { buildRooting, filterRooting, gameKey, sortRooting, summarizeGame, type RootingPlayer } from '../src/rooting';
import type { Game } from '../src/adapters/types';
import { fractionRemaining, remainingProjection } from '../src/gameClock';
import { SANITIZED_DIR } from '../scripts/lib';

// The three real (sanitized) private leagues, recorded 2026 week 12 at 21:57 UTC,
// with "my" team in each (the IDs from LEAGUES_JSON).
const MINE: Record<string, { team: string; scoring: string }> = {
  'league-a': { team: '8', scoring: 'Half PPR' },
  'league-b': { team: '1', scoring: 'Half PPR' },
  'league-c': { team: '13', scoring: 'PPR' },
};

function realCard(alias: string): LeagueCard {
  const dir = join(SANITIZED_DIR, alias, 'w12');
  const files = readdirSync(dir);
  const live = files.find((f) => f.endsWith('.live.json'))!;
  const summary = summarizeLeagueSettings(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')));
  const nfl = parseScoreboard(JSON.parse(readFileSync(join(dir, live.replace('.live', '.nfl')), 'utf8')), new Date('2026-11-29T21:57:47Z'));
  const matchup = parseEspnMatchup(JSON.parse(readFileSync(join(dir, live), 'utf8')), summary, { myTeamId: MINE[alias].team, scoringPeriodId: 12, nfl });
  return { provider: 'espn', leagueId: alias, leagueName: alias, scoringLabel: MINE[alias].scoring, matchup, lastSuccessAt: null, stale: false, error: null, failCount: 0, nextRetryAt: null };
}

const cards = Object.keys(MINE).map(realCard);
const rooting = buildRooting(cards);
const byName = (n: string) => rooting.players.find((p) => p.name === n)!;

describe('buildRooting on the real leagues', () => {
  it('covers every starter on both sides of every matchup, once per player', () => {
    const starters = cards.flatMap((c) => [...c.matchup!.me.starters, ...(c.matchup!.opponent?.starters ?? [])]).filter((s) => s.player);
    const impacts = rooting.players.reduce((a, p) => a + p.impacts.length, 0);
    expect(impacts).toBe(starters.length);
    expect(new Set(rooting.players.map((p) => p.key)).size).toBe(rooting.players.length);
  });

  it('combines a player I start in two leagues, using each league’s own scoring', () => {
    const swift = byName("D'Andre Swift");
    expect(swift.impacts.map((i) => [i.leagueId, i.side, i.points])).toEqual([
      ['league-a', 'me', 25.7], // half PPR
      ['league-c', 'me', 29.2], // full PPR: same game, more points
    ]);
    expect(swift.net).toBe(54.9);
    expect(swift.conflicted).toBe(false);
    expect(byName('Jonah Coleman').impacts.map((i) => i.leagueId)).toEqual(['league-a', 'league-b']);
    expect(byName('Caleb Williams').impacts.map((i) => i.leagueId)).toEqual(['league-b', 'league-c']);
  });

  it('signs opponents’ players as negative and nets each player across leagues', () => {
    for (const p of rooting.players) {
      for (const i of p.impacts) expect(Math.sign(i.signed) || 0).toBe(i.points === 0 ? 0 : i.side === 'me' ? 1 : -1);
      expect(p.net).toBeCloseTo(p.impacts.reduce((a, i) => a + i.signed, 0), 2);
    }
    expect(rooting.counts.forMe).toBeGreaterThan(20);
    expect(rooting.counts.against).toBeGreaterThan(20);
  });

  it('finished players have no swing left; live/upcoming ones sort first', () => {
    for (const p of rooting.players.filter((p) => p.state === 'post')) expect(p.swing).toBe(0);
    const states = rooting.players.map((p) => p.state);
    const firstPost = states.indexOf('post');
    expect(states.slice(firstPost).every((s) => s === 'post' || s === 'bye')).toBe(true);
    // Mike Evans (league C FLEX) was in progress at recording time.
    expect(byName('Mike Evans').state).toBe('in');
    expect(byName('Mike Evans').swing).toBeGreaterThan(0);
  });

  it('filters', () => {
    expect(filterRooting(rooting.players, 'live').every((p) => p.state === 'in')).toBe(true);
    expect(filterRooting(rooting.players, 'remaining').every((p) => p.state === 'in' || p.state === 'pre')).toBe(true);
    expect(filterRooting(rooting.players, 'conflicts').every((p) => p.conflicted)).toBe(true);
    const net = sortRooting(rooting.players, 'net');
    expect(Math.abs(net[0].net)).toBeGreaterThanOrEqual(Math.abs(net[net.length - 1].net));
  });

  it('sorts by NFL team full name A–Z, free agents last, most swing first within a team', () => {
    const p = (name: string, nflTeam: string, swing: number) => ({ ...rooting.players[0], name, nflTeam, swing });
    const sorted = sortRooting([p('a', 'FA', 9), p('b', 'NYJ', 1), p('c', 'BUF', 1), p('d', 'NYJ', 5), p('e', 'ARI', 0), p('f', '', 2)], 'team');
    expect(sorted.map((x) => x.name)).toEqual(['e', 'c', 'd', 'b', 'a', 'f']);
    // By full name, not abbreviation: Las Vegas (LV) < Los Angeles (LAC, LAR); Washington (WSH) after Tennessee (TEN).
    const names = sortRooting([p('1', 'LAR', 0), p('2', 'LAC', 0), p('3', 'LV', 0), p('4', 'WSH', 0), p('5', 'TEN', 0)], 'team');
    expect(names.map((x) => x.nflTeam)).toEqual(['LV', 'LAC', 'LAR', 'TEN', 'WSH']);
  });

  it('sorts by player name A–Z (first name), ignoring case', () => {
    const p = (name: string) => ({ ...rooting.players[0], name });
    const sorted = sortRooting([p('Zay Flowers'), p('amon-Ra St. Brown'), p('Josh Allen'), p('Bills D/ST'), p('Ja\'Marr Chase')], 'name');
    expect(sorted.map((x) => x.name)).toEqual(['amon-Ra St. Brown', 'Bills D/ST', "Ja'Marr Chase", 'Josh Allen', 'Zay Flowers']);
  });
});

describe('buildRooting edge cases', () => {
  const base = cards[0];
  const m = base.matchup!;
  it('flags a player who helps me in one league and hurts me in another, and nets per-league impact', () => {
    // Put my league-a QB into an opponent's lineup in a second league (different scoring).
    const qb = m.me.starters[0];
    const other: Matchup = { ...m, opponent: { ...m.opponent!, starters: [{ ...qb, points: qb.points + 2 }] }, me: { ...m.me, starters: [] } };
    const r = buildRooting([base, { ...base, leagueId: 'x', leagueName: 'Other', scoringLabel: 'PPR', matchup: other }]);
    const p = r.players.find((x) => x.key === `espn:${qb.player!.providerPlayerId}`)!;
    expect(p.conflicted).toBe(true);
    expect(p.impacts.map((i) => i.side)).toEqual(['me', 'opp']);
    expect(p.net).toBe(-2);
    expect(r.counts.conflicted).toBe(1);
  });

  it('skips leagues without data and reports them', () => {
    const r = buildRooting([{ ...base, matchup: null, leagueName: 'Down' }, cards[1]]);
    expect(r.missingLeagues).toEqual(['Down']);
    expect(r.players.length).toBeGreaterThan(0);
  });

  it('remaining projection follows the game clock', () => {
    expect(fractionRemaining(1, '15:00')).toBe(1);
    expect(fractionRemaining(2, 'Half')).toBe(0.5);
    expect(fractionRemaining(4, '0:00')).toBe(0);
    expect(fractionRemaining(5, '6:00')).toBeCloseTo(0.1);
    expect(fractionRemaining(5)).toBeCloseTo(1 / 6);
    expect(fractionRemaining(6, '15:00')).toBe(0.25);
    expect(fractionRemaining(5, '0:00')).toBe(0);
    const s = { player: m.me.starters[0].player, projected: 20, points: 0 };
    expect(remainingProjection({ ...s, game: { ...m.me.starters[0].game!, state: 'pre' } })).toBe(20);
    expect(remainingProjection({ ...s, game: { ...m.me.starters[0].game!, state: 'in', period: 3, clock: '15:00' } })).toBe(10);
    expect(remainingProjection({ ...s, game: { ...m.me.starters[0].game!, state: 'post' } })).toBe(0);
  });
});

describe('game sort', () => {
  const g = (id: string, state: Game['state'], kickoff: string, extra: Partial<Game> = {}): Game =>
    ({ nflGameId: id, state, kickoff, opponent: 'X', homeAway: 'home', ...extra });
  const p = (name: string, nflTeam: string, swing: number, net: number, game?: Game): RootingPlayer =>
    ({ ...rooting.players[0], key: name, name, nflTeam, swing, net, state: game?.state ?? 'bye', game });
  const players = [
    p('bye', 'TEN', 9, 0),
    p('final-early', 'KC', 0, 5, g('f1', 'post', '2026-11-29T18:00:00Z')),
    p('late', 'SF', 4, 0, g('u2', 'pre', '2026-11-29T21:25:00Z')),
    p('slot1-small', 'BUF', 1, 0, g('u1a', 'pre', '2026-11-29T18:00:00Z')),
    p('slot1-big', 'DAL', 9, 0, g('u1b', 'pre', '2026-11-29T18:00:00Z')),
    p('live-home', 'DET', 3, 2, g('L', 'in', '2026-11-29T18:00:00Z', { homeAway: 'home', opponent: 'ATL', teamScore: 24, opponentScore: 17, period: 3 })),
    p('live-away', 'ATL', 8, -4, g('L', 'in', '2026-11-29T18:00:00Z', { homeAway: 'away', opponent: 'DET', teamScore: 17, opponentScore: 24, period: 3 })),
  ];

  it('orders live, then upcoming by kickoff (bigger stake first on ties), then finished, then no game', () => {
    expect(sortRooting(players, 'game').map((x) => x.name)).toEqual(
      ['live-away', 'live-home', 'slot1-big', 'slot1-small', 'late', 'final-early', 'bye'],
    );
  });

  it('keeps a game together under its most advanced state when leagues disagree', () => {
    // One league still thinks the game is upcoming; the other has it live: the group sorts as live.
    const lagging = p('lagging', 'DET', 1, 0, g('L', 'pre', '2026-11-29T18:00:00Z'));
    const sorted = sortRooting([...players, lagging], 'game').map(gameKey);
    expect(sorted.slice(0, 3)).toEqual(['L', 'L', 'L']);
  });

  it('summarizes a game as away @ home with scores, players and net for you', () => {
    const s = summarizeGame(players.filter((x) => gameKey(x) === 'L'));
    expect(s).toMatchObject({ away: { abbr: 'ATL', score: 17 }, home: { abbr: 'DET', score: 24 }, players: 2, net: -2, swing: 11 });
    expect(summarizeGame([players[0]])).toEqual({ players: 1, net: 0, swing: 9 });
  });
});

describe('NFL scores', () => {
  it('reads scores once a game has started, not before kickoff', () => {
    const ev = (state: string, home: string, away: string) => ({
      id: state, date: '2026-11-29T18:00Z',
      competitions: [{ status: { type: { state } }, competitors: [
        { homeAway: 'home', score: home, team: { id: '8', abbreviation: 'DET' } },
        { homeAway: 'away', score: away, team: { id: '1', abbreviation: 'ATL' } },
      ] }],
    });
    const nfl = parseScoreboard({ season: { year: 2026 }, week: { number: 12 }, events: [ev('in', '24', '17'), ev('pre', '0', '0')] });
    expect(nfl.games[0].home).toMatchObject({ abbr: 'DET', score: 24 });
    expect(nfl.games[0].away).toMatchObject({ abbr: 'ATL', score: 17 });
    expect(nfl.games[1].home.score).toBeUndefined();
  });

  it('puts the score on each player from their own side', () => {
    const live = rooting.players.filter((x) => x.game?.state === 'in');
    expect(live.length).toBeGreaterThan(0);
    for (const x of live) expect(typeof x.game!.teamScore).toBe('number');
  });
});

describe('one view of each NFL game across leagues (review fixes)', () => {
  const base = cards[0];
  const tmpl = base.matchup!.me.starters[0];
  const T1 = '2026-11-29T20:00:00Z';
  const T2 = '2026-11-29T20:05:00Z';
  const slot = (id: string, nflTeam: string, game: Game) =>
    ({ ...tmpl, projected: 20, player: { ...tmpl.player!, providerPlayerId: id, name: `${nflTeam} guy`, nflTeam }, game });
  /** A league refreshed at `at`, whose NFL scoreboard was fetched at `nflAt` (defaults to `at`). */
  const league = (leagueId: string, at: string, starters: ReturnType<typeof slot>[], nflAt: string | null = at): LeagueCard => ({
    ...base, leagueId, leagueName: leagueId, lastSuccessAt: at,
    matchup: {
      ...base.matchup!, me: { ...base.matchup!.me, starters }, opponent: { ...base.matchup!.opponent!, starters: [] },
      ...(nflAt ? { nflFetchedAt: nflAt } : { nflFetchedAt: undefined }),
    },
  });
  const game = (extra: Partial<Game>): Game => ({ nflGameId: 'G', state: 'in', kickoff: '2026-11-29T18:00:00Z', opponent: '', homeAway: 'home', ...extra });
  // ATL @ DET. League A (older) has the ATL player; league B (newer) has the DET player.
  const atl = (extra: Partial<Game>) => slot('1', 'ATL', game({ homeAway: 'away', opponent: 'DET', ...extra }));
  const det = (extra: Partial<Game>) => slot('2', 'DET', game({ homeAway: 'home', opponent: 'ATL', ...extra }));

  it('breaks a same-quarter tie with the newer snapshot, even when the older one sorts first', () => {
    const r = buildRooting([
      league('A', T1, [atl({ period: 3, clock: '9:00', teamScore: 10, opponentScore: 14, possession: true })]),
      league('B', T2, [det({ period: 3, clock: '4:00', teamScore: 21, opponentScore: 10, possession: true, redZone: true })]),
    ]);
    const s = summarizeGame(sortRooting(r.players, 'game'));
    expect(s.game).toMatchObject({ period: 3, clock: '4:00' });
    expect(s.away).toEqual({ abbr: 'ATL', score: 10 });
    expect(s.home).toEqual({ abbr: 'DET', score: 21 });
    // The ATL player now sees the same game from his side: scores swapped, DET has the ball.
    const a = r.players.find((x) => x.nflTeam === 'ATL')!;
    // redZone is game-level: DET is in the red zone, so ATL's row says so too, without the ball.
    expect(a.game).toMatchObject({ homeAway: 'away', opponent: 'DET', clock: '4:00', teamScore: 10, opponentScore: 21, possession: false, redZone: true });
  });

  it('keeps possession and red zone when the chosen snapshot is from the other sideline', () => {
    // Same moment from both sides: ATL has the ball in the red zone. DET's snapshot gets picked (tie).
    const moment = { period: 2, clock: '1:10', redZone: true };
    const r = buildRooting([
      league('A', T1, [det({ ...moment, possession: false, teamScore: 7, opponentScore: 3 })]),
      league('B', T1, [atl({ ...moment, possession: true, teamScore: 3, opponentScore: 7 })]),
    ]);
    const a = r.players.find((x) => x.nflTeam === 'ATL')!;
    const d = r.players.find((x) => x.nflTeam === 'DET')!;
    expect(a.game).toMatchObject({ possession: true, redZone: true });
    expect(d.game).toMatchObject({ possession: false, redZone: true });
  });

  it('keeps the most advanced snapshot when the same player is in two leagues', () => {
    // The league that refreshed later still carries an older NFL scoreboard (live); the earlier one has Final.
    const r = buildRooting([
      league('A', T1, [atl({ state: 'post', teamScore: 17, opponentScore: 27 })]),
      league('B', T2, [atl({ period: 4, clock: '2:00', teamScore: 17, opponentScore: 24 })]),
    ]);
    expect(r.players).toHaveLength(1);
    expect(r.players[0].state).toBe('post');
    expect(r.players[0].game).toMatchObject({ state: 'post', opponentScore: 27 });
    expect(filterRooting(r.players, 'remaining')).toEqual([]);
  });

  it('clears swing for the player whose snapshot says final, across all his leagues', () => {
    // DET guy: Final in league A, still live in league B (older). He is the source of the Final snapshot.
    const r = buildRooting([
      league('A', T2, [det({ state: 'post', teamScore: 27, opponentScore: 17 })]),
      league('B', T1, [det({ period: 4, clock: '5:00', teamScore: 24, opponentScore: 17 })]),
    ]);
    const d = r.players.find((x) => x.nflTeam === 'DET')!;
    expect(d.state).toBe('post');
    expect(d.impacts).toHaveLength(2);
    expect(d.impacts.every((i) => i.signedRemaining === 0)).toBe(true);
    expect(d.swing).toBe(0);
  });

  it('resolves a game as final before filtering, so a live-looking teammate is not left showing "live"', () => {
    const r = buildRooting([
      league('A', T1, [atl({ period: 4, clock: '0:40', teamScore: 17, opponentScore: 24 })]),
      league('B', T2, [det({ state: 'post', teamScore: 27, opponentScore: 17 })]),
    ]);
    const a = r.players.find((x) => x.nflTeam === 'ATL')!;
    expect(a.state).toBe('post');
    expect(a.game).toMatchObject({ state: 'post', teamScore: 17, opponentScore: 27 });
    expect(a.swing).toBe(0); // a finished game can't move anything any more
    expect(filterRooting(r.players, 'remaining')).toEqual([]);
    expect(r.counts.playing).toBe(0);
    expect(summarizeGame(r.players).game!.state).toBe('post');
  });

  it('prefers the more advanced state even if its league refreshed earlier', () => {
    const r = buildRooting([
      league('A', T2, [atl({ state: 'pre' })]),
      league('B', T1, [det({ period: 1, clock: '12:00', teamScore: 0, opponentScore: 3 })]),
    ]);
    expect(r.players.every((x) => x.state === 'in')).toBe(true);
  });

  it('breaks ties by when the NFL scoreboard was fetched, not when the league refresh finished', () => {
    // League B finished later (slow fantasy request) but its scoreboard is older: Q3 9:00 must not win.
    const T0 = '2026-11-29T19:58:00Z';
    const r = buildRooting([
      league('A', T1, [det({ period: 3, clock: '4:00', teamScore: 21, opponentScore: 10 })], T1),
      league('B', T2, [atl({ period: 3, clock: '9:00', teamScore: 10, opponentScore: 14 })], T0),
    ]);
    expect(summarizeGame(r.players)).toMatchObject({ game: { clock: '4:00' }, home: { abbr: 'DET', score: 21 } });
    expect(r.players.find((x) => x.nflTeam === 'ATL')!.game).toMatchObject({ clock: '4:00', opponentScore: 21 });
  });

  it('recomputes every league\'s swing from the one resolved game clock', () => {
    // Same 20-point projection, different leagues: B saw the game at kickoff, A saw Q4 0:30.
    const r = buildRooting([
      league('A', T2, [det({ period: 4, clock: '0:30', teamScore: 21, opponentScore: 10 })]),
      league('B', T1, [atl({ state: 'pre' }), det({ state: 'pre' })]),
    ]);
    const a = r.players.find((x) => x.nflTeam === 'ATL')!;
    const d = r.players.find((x) => x.nflTeam === 'DET')!;
    expect(a.game).toMatchObject({ period: 4, clock: '0:30' });
    // 20 × (0.5 min / 60 min) ≈ 0.17 left, for both players and both of DET's leagues.
    expect(a.swing).toBe(0.17);
    expect(d.impacts.map((i) => i.signedRemaining)).toEqual([0.17, 0.17]);
    expect(d.swing).toBe(0.34);
  });
});
