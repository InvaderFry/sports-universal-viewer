import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LeagueConfig, Matchup } from '../src/adapters/types';
import { parseEspnMatchup, summarizeLeagueSettings } from '../src/adapters/espn';
import { parseScoreboard } from '../src/nflState';
import { appendFeed, diffSnapshots, groupFeed, lastPlayFor, type FeedEvent } from '../src/feed';
import { SnapshotService, FINAL_WEEK_TTL_S, type KvStore } from '../src/snapshot';
import { SANITIZED_DIR } from '../scripts/lib';

// Two REAL snapshots of the public league, 45 s apart during live games.
const DIR = join(SANITIZED_DIR, 'public-a', 'w12');
const summary = summarizeLeagueSettings(JSON.parse(readFileSync(join(DIR, 'settings.json'), 'utf8')));
const snap = (ts: string, team: string): Matchup =>
  parseEspnMatchup(JSON.parse(readFileSync(join(DIR, `${ts}.live.json`), 'utf8')), summary, {
    myTeamId: team,
    scoringPeriodId: 12,
    nfl: parseScoreboard(JSON.parse(readFileSync(join(DIR, `${ts}.nfl.json`), 'utf8'))),
  });
const T1 = '2026-11-29T20-25-09-104Z';
const T2 = '2026-11-29T20-25-54-717Z';
const league: LeagueConfig = { provider: 'espn', leagueId: 'pub', season: 2026, myTeamId: '11', displayName: 'Public', scoringLabel: 'Half PPR', sortOrder: 1 };
const AT = Date.parse('2026-11-29T20:25:54.717Z');

describe('diffSnapshots (real score movement)', () => {
  const a = snap(T1, '11');
  const b = snap(T2, '11');
  const events = diffSnapshots(a, b, { league, at: AT, sinceMs: 45_000 });

  it('finds the players whose points changed, with this league’s delta', () => {
    expect(events.length).toBeGreaterThan(0);
    for (const e of events) {
      const side = e.side === 'me' ? b.me : b.opponent!;
      const before = (e.side === 'me' ? a.me : a.opponent!).starters.find((s) => s.player?.providerPlayerId === e.playerId)!;
      const after = side.starters.find((s) => s.player?.providerPlayerId === e.playerId)!;
      expect(e.delta).toBeCloseTo(after.points - before.points, 2);
      expect(e.points).toBe(after.points);
      expect(e.marginAfter).toBe(b.margin);
    }
    // Team totals moved by exactly the sum of player deltas.
    const sum = (side: 'me' | 'opp') => events.filter((e) => e.side === side).reduce((x, e) => x + e.delta, 0);
    expect(sum('me')).toBeCloseTo(b.me.pointsThisWeek - a.me.pointsThisWeek, 2);
    expect(sum('opp')).toBeCloseTo(b.opponent!.pointsThisWeek - a.opponent!.pointsThisWeek, 2);
  });

  it('ignores unchanged snapshots, different weeks and lineup swaps', () => {
    expect(diffSnapshots(b, b, { league, at: AT, sinceMs: 1 })).toEqual([]);
    expect(diffSnapshots({ ...a, scoringPeriodId: 11 }, b, { league, at: AT, sinceMs: 1 })).toEqual([]);
    expect(diffSnapshots(null, b, { league, at: AT, sinceMs: 1 })).toEqual([]);
    const swapped: Matchup = { ...a, me: { ...a.me, starters: a.me.starters.slice(1) } };
    const first = b.me.starters[0].player!.providerPlayerId;
    expect(diffSnapshots(swapped, b, { league, at: AT, sinceMs: 1 }).some((e) => e.playerId === first && e.side === 'me')).toBe(false);
  });
});

function ev(o: Partial<FeedEvent> & Pick<FeedEvent, 'leagueId' | 'playerId' | 'side' | 'delta' | 'at'>): FeedEvent {
  return {
    id: `${o.leagueId}:${o.playerId}:${o.at}`, sinceMs: 30_000, provider: 'espn', leagueName: o.leagueId.toUpperCase(), scoringPeriodId: 12,
    name: `P${o.playerId}`, position: 'RB', nflTeam: 'DET', slot: 'RB', points: 10, marginAfter: 0, ...o,
  };
}

describe('groupFeed', () => {
  it('merges the same play seen in several leagues and nets it', () => {
    const plays = groupFeed([
      ev({ leagueId: 'a', playerId: '1', side: 'me', delta: 7.1, at: '2026-11-29T20:00:05Z' }),
      ev({ leagueId: 'c', playerId: '1', side: 'opp', delta: 8.1, at: '2026-11-29T20:00:31Z' }), // PPR league: more points
      ev({ leagueId: 'b', playerId: '2', side: 'me', delta: 0.5, at: '2026-11-29T20:00:40Z' }),
    ]);
    expect(plays).toHaveLength(2);
    const gibbs = plays.find((p) => p.playerId === 'espn:1')!;
    expect(gibbs.effects.map((e) => [e.leagueId, e.signed])).toEqual([['a', 7.1], ['c', -8.1]]);
    expect(gibbs.net).toBe(-1);
    expect(gibbs.biggest).toBe(8.1);
    expect(plays[0].playerId).toBe('espn:2'); // newest first
  });

  it('keeps separate plays apart in time, and flags catch-up after a long gap', () => {
    const plays = groupFeed([
      ev({ leagueId: 'a', playerId: '1', side: 'me', delta: 6, at: '2026-11-29T20:00:00Z' }),
      ev({ leagueId: 'a', playerId: '1', side: 'me', delta: 6, at: '2026-11-29T20:10:00Z', sinceMs: 40 * 60_000 }),
    ]);
    expect(plays).toHaveLength(2);
    expect(plays[0].catchUp).toBe(true);
    expect(plays[1].catchUp).toBe(false);
  });

  it('lastPlayFor picks the newest big play for a league', () => {
    const plays = groupFeed([
      ev({ leagueId: 'a', playerId: '1', side: 'me', delta: 1, at: '2026-11-29T20:05:00Z' }),
      ev({ leagueId: 'a', playerId: '2', side: 'opp', delta: 6, at: '2026-11-29T20:04:00Z' }),
    ]);
    expect(lastPlayFor(plays, 'a')?.play.playerId).toBe('espn:2');
    expect(lastPlayFor(plays, 'zzz')).toBeNull();
  });

  it('appendFeed keeps the newest, current period only', () => {
    const old = [ev({ leagueId: 'a', playerId: '9', side: 'me', delta: 1, at: '2026-11-22T20:00:00Z', scoringPeriodId: 11 })];
    const add = Array.from({ length: 90 }, (_, i) => ev({ leagueId: 'a', playerId: String(i), side: 'me', delta: 1, at: '2026-11-29T20:00:00Z' }));
    const out = appendFeed(old, add);
    expect(out).toHaveLength(80);
    expect(out.every((e) => e.scoringPeriodId === 12)).toBe(true);
  });
});

describe('SnapshotService builds the feed on refresh', () => {
  const mem = (): KvStore => {
    const d = new Map<string, unknown>();
    return { get: async (k) => structuredClone(d.get(k)) as any, put: async (k, v) => void d.set(k, structuredClone(v)) };
  };
  const liveNfl = parseScoreboard(JSON.parse(readFileSync(join(DIR, `${T1}.nfl.json`), 'utf8')));

  it('records per-player changes between consecutive refreshes and returns them with the card', async () => {
    let now = AT;
    const seq = [snap(T1, '11'), snap(T2, '11')];
    const svc = new SnapshotService({ store: mem(), now: () => now, getNfl: async () => liveNfl, fetchMatchup: async () => seq.shift()! });
    const r1 = await svc.getCard({ league });
    expect(r1.feed).toEqual([]);
    now += 31_000;
    const r2 = await svc.getCard({ league });
    expect(r2.feed.length).toBeGreaterThan(0);
    expect(r2.feed[0].sinceMs).toBe(31_000);
    expect(r2.feed.every((e) => e.leagueId === 'pub')).toBe(true);
  });

  it('caches a finished past week for hours, not minutes', async () => {
    const final = { ...snap(T2, '11'), status: 'final' as const };
    const idle = { ...liveNfl, anyLive: false, nextKickoff: null, games: liveNfl.games.map((g) => ({ ...g, state: 'post' as const })) };
    const svc = new SnapshotService({ store: mem(), now: () => AT, getNfl: async () => idle, fetchMatchup: async () => final });
    const r = await svc.getCard({ league, week: 11 });
    expect(r.freshUntil).toBe(AT + FINAL_WEEK_TTL_S * 1000);
    const cur = new SnapshotService({ store: mem(), now: () => AT, getNfl: async () => idle, fetchMatchup: async () => final });
    expect((await cur.getCard({ league })).freshUntil).toBe(AT + 15 * 60_000);
  });
});
