// Big-play feed (plan Phase 3). Pure and environment-agnostic.
//
// Each league's Durable Object diffs every new snapshot against the previous
// one (diffSnapshots) and keeps a short rolling list of per-player point
// changes. That works across devices and keeps building while the app is
// closed, at no extra upstream cost. The app merges the leagues' lists and
// groups the same player's change across leagues into one "play" with its
// per-league effect (groupFeed), since one NFL play shows up in each league a
// few seconds apart (each league refreshes on its own schedule).
import type { LeagueConfig, Matchup, PlayerSlot } from './adapters/types';

export interface FeedEvent {
  id: string;
  /** ISO time the change was seen (the new snapshot's fetch time). */
  at: string;
  /** Gap since the previous snapshot: long gaps mean "while you were away" (several plays merged). */
  sinceMs: number;
  provider: LeagueConfig['provider'];
  leagueId: string;
  leagueName: string;
  scoringLabel?: string;
  scoringPeriodId: number;
  playerId: string;
  name: string;
  position: string;
  nflTeam: string;
  side: 'me' | 'opp';
  slot: string;
  /** Change in this league's points (platform scoring). */
  delta: number;
  /** Player's new total this week. */
  points: number;
  /** My matchup margin after the change. */
  marginAfter: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

function starters(m: Matchup, side: 'me' | 'opp'): Map<string, PlayerSlot> {
  const team = side === 'me' ? m.me : m.opponent;
  const out = new Map<string, PlayerSlot>();
  for (const s of team?.starters ?? []) if (s.player) out.set(s.player.providerPlayerId, s);
  return out;
}

/**
 * Per-player point changes between two snapshots of the same matchup. Only
 * players who were starters in both count (a lineup swap is not a play).
 */
export function diffSnapshots(prev: Matchup | null | undefined, next: Matchup, ctx: { league: LeagueConfig; at: number; sinceMs: number }): FeedEvent[] {
  if (!prev || prev.scoringPeriodId !== next.scoringPeriodId || prev.matchupPeriodId !== next.matchupPeriodId) return [];
  if (prev.me.teamId !== next.me.teamId || prev.opponent?.teamId !== next.opponent?.teamId) return [];
  // A change between confirmed finals is a score revision, not a new play.
  if ((prev.status === 'final' && next.status === 'final') ||
      (prev.scoringPeriodComplete && next.scoringPeriodComplete)) return [];
  const events: FeedEvent[] = [];
  for (const side of ['me', 'opp'] as const) {
    const before = starters(prev, side);
    for (const [id, s] of starters(next, side)) {
      const old = before.get(id);
      if (!old) continue;
      const delta = r2(s.points - old.points);
      if (Math.abs(delta) < 0.05) continue;
      events.push({
        id: `${ctx.league.leagueId}:${id}:${ctx.at}`,
        at: new Date(ctx.at).toISOString(),
        sinceMs: ctx.sinceMs,
        provider: ctx.league.provider,
        leagueId: ctx.league.leagueId,
        leagueName: ctx.league.displayName,
        ...(ctx.league.scoringLabel ? { scoringLabel: ctx.league.scoringLabel } : {}),
        scoringPeriodId: next.scoringPeriodId,
        playerId: id,
        name: s.player!.name,
        position: s.player!.position,
        nflTeam: s.player!.nflTeam,
        side,
        slot: s.slot,
        delta,
        points: s.points,
        marginAfter: next.margin,
      });
    }
  }
  return events;
}

/** Keep the newest events, for this scoring period only. */
export function appendFeed(feed: FeedEvent[], add: FeedEvent[], max = 80): FeedEvent[] {
  if (add.length === 0) return feed;
  const period = add[0].scoringPeriodId;
  return [...add, ...feed.filter((e) => e.scoringPeriodId === period)].slice(0, max);
}

export interface FeedEffect {
  leagueId: string;
  leagueName: string;
  scoringLabel?: string;
  side: 'me' | 'opp';
  delta: number;
  /** delta × (+1 me, −1 opponent). */
  signed: number;
  marginAfter: number;
}

export interface FeedPlay {
  id: string;
  at: string;
  scoringPeriodId: number;
  playerId: string;
  name: string;
  position: string;
  nflTeam: string;
  effects: FeedEffect[];
  net: number;
  /** Largest single-league change (what "big play" is judged on). */
  biggest: number;
  /** Seen after a long gap: may combine several plays. */
  catchUp: boolean;
  sinceMs: number;
}

export const BIG_PLAY_PTS = 3;
const CATCH_UP_MS = 5 * 60_000;

/**
 * Group the merged events of all leagues into plays: the same player's
 * changes in different leagues within `windowMs` of each other are one play.
 * Newest first.
 */
export function groupFeed(events: FeedEvent[], windowMs = 120_000): FeedPlay[] {
  const sorted = [...events].sort((a, b) => b.at.localeCompare(a.at));
  const plays: (FeedPlay & { _t: number })[] = [];
  for (const e of sorted) {
    const t = Date.parse(e.at);
    const signed = r2(e.side === 'me' ? e.delta : -e.delta);
    const g = plays.find((p) => p.scoringPeriodId === e.scoringPeriodId && p.playerId === `${e.provider}:${e.playerId}` &&
      Math.abs(p._t - t) <= windowMs && !p.effects.some((x) => x.leagueId === e.leagueId));
    const effect: FeedEffect = {
      leagueId: e.leagueId,
      leagueName: e.leagueName,
      ...(e.scoringLabel ? { scoringLabel: e.scoringLabel } : {}),
      side: e.side,
      delta: e.delta,
      signed,
      marginAfter: e.marginAfter,
    };
    if (g) {
      g.effects.push(effect);
      g.net = r2(g.net + signed);
      g.biggest = Math.max(g.biggest, Math.abs(e.delta));
      g.catchUp = g.catchUp || e.sinceMs > CATCH_UP_MS;
      g.sinceMs = Math.max(g.sinceMs, e.sinceMs);
    } else {
      plays.push({
        _t: t,
        scoringPeriodId: e.scoringPeriodId,
        id: e.id,
        at: e.at,
        playerId: `${e.provider}:${e.playerId}`,
        name: e.name,
        position: e.position,
        nflTeam: e.nflTeam,
        effects: [effect],
        net: signed,
        biggest: Math.abs(e.delta),
        catchUp: e.sinceMs > CATCH_UP_MS,
        sinceMs: e.sinceMs,
      });
    }
  }
  return plays.map(({ _t, ...p }) => {
    p.effects.sort((a, b) => (a.side === b.side ? a.leagueName.localeCompare(b.leagueName) : a.side === 'me' ? -1 : 1));
    return p;
  });
}

/** The newest play that touched one league (for the overview card's "last play" line). */
export function lastPlayFor(plays: FeedPlay[], leagueId: string, minPts = BIG_PLAY_PTS): { play: FeedPlay; effect: FeedEffect } | null {
  for (const play of plays) {
    const effect = play.effects.find((e) => e.leagueId === leagueId && Math.abs(e.delta) >= minPts);
    if (effect) return { play, effect };
  }
  return null;
}
