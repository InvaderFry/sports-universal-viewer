import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LeagueCard, Matchup } from '../src/adapters/types';
import { parseEspnMatchup, summarizeLeagueSettings } from '../src/adapters/espn';
import { parseScoreboard } from '../src/nflState';
import { buildRooting, filterRooting, sortRooting } from '../src/rooting';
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
    const s = { player: m.me.starters[0].player, projected: 20 };
    expect(remainingProjection({ ...s, game: { ...m.me.starters[0].game!, state: 'pre' } })).toBe(20);
    expect(remainingProjection({ ...s, game: { ...m.me.starters[0].game!, state: 'in', period: 3, clock: '15:00' } })).toBe(10);
    expect(remainingProjection({ ...s, game: { ...m.me.starters[0].game!, state: 'post' } })).toBe(0);
  });
});
