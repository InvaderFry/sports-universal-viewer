// NFL game state from ESPN's public scoreboard (no auth). Feeds per-player
// game status and the kickoff-capped idle TTL (plan §3.1).
import { AdapterError } from './adapters/errors';
import type { NflGame, NflState } from './adapters/types';
import { fetchJson } from './http';

export const SCOREBOARD_URL = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard';
export const LIVE_TTL_S = 30;
export const IDLE_MAX_TTL_S = 15 * 60;

/** Pure: raw scoreboard JSON → NflState. */
export function parseScoreboard(raw: any, now = new Date()): NflState {
  if (!raw || !Array.isArray(raw.events)) throw new AdapterError('parse', 'scoreboard: missing events[]');
  const games: NflGame[] = raw.events.map((e: any) => {
    const c = e.competitions?.[0] ?? {};
    const status = c.status ?? e.status ?? {};
    const comp = (side: 'home' | 'away') => {
      const t = (c.competitors ?? []).find((x: any) => x.homeAway === side);
      return { teamId: String(t?.team?.id ?? ''), abbr: String(t?.team?.abbreviation ?? '') };
    };
    const state = status.type?.state;
    const g: NflGame = {
      id: String(e.id),
      state: state === 'in' || state === 'post' ? state : 'pre',
      kickoff: new Date(c.date ?? e.date).toISOString(),
      home: comp('home'),
      away: comp('away'),
    };
    if (g.state === 'in') {
      if (status.displayClock) g.clock = String(status.displayClock);
      if (typeof status.period === 'number') g.period = status.period;
      // Halftime/end of quarter come through as state 'in' with a detail string.
      if (status.type?.shortDetail && /half/i.test(status.type.shortDetail)) g.clock = 'Half';
      if (c.situation?.possession) g.possessionTeamId = String(c.situation.possession);
      if (typeof c.situation?.isRedZone === 'boolean') g.redZone = c.situation.isRedZone;
    }
    return g;
  });
  const nowMs = now.getTime();
  const upcoming = games
    .filter((g) => g.state === 'pre' && Date.parse(g.kickoff) > nowMs - 5 * 60_000)
    .map((g) => g.kickoff)
    .sort();
  return {
    season: Number(raw.season?.year ?? now.getUTCFullYear()),
    seasonType: Number(raw.season?.type ?? 2),
    week: Number(raw.week?.number ?? 0),
    fetchedAt: now.toISOString(),
    games,
    anyLive: games.some((g) => g.state === 'in'),
    nextKickoff: upcoming[0] ?? null,
  };
}

/**
 * Freshness TTL in seconds (plan §3.1): 30 s while anything is live, otherwise
 * min(15 min, time until next kickoff), floored at 30 s.
 */
export function freshnessTtlSeconds(nfl: Pick<NflState, 'anyLive' | 'nextKickoff'>, now = new Date()): number {
  if (nfl.anyLive) return LIVE_TTL_S;
  if (!nfl.nextKickoff) return IDLE_MAX_TTL_S;
  const untilKick = Math.ceil((Date.parse(nfl.nextKickoff) - now.getTime()) / 1000);
  return Math.max(LIVE_TTL_S, Math.min(IDLE_MAX_TTL_S, untilKick));
}

/** Map of NFL team id (== ESPN fantasy proTeamId) → that team's game this week. */
export function gamesByTeamId(nfl: NflState): Map<string, { game: NflGame; side: 'home' | 'away' }> {
  const m = new Map<string, { game: NflGame; side: 'home' | 'away' }>();
  for (const g of nfl.games) {
    m.set(g.home.teamId, { game: g, side: 'home' });
    m.set(g.away.teamId, { game: g, side: 'away' });
  }
  return m;
}

/**
 * Fetch NFL state, cached globally (not per user: it's public data) in the
 * Cache API with the kickoff-capped TTL. `week` selects a specific week.
 */
export async function getNflState(opts: { week?: number; seasonType?: number; cache?: Cache } = {}): Promise<NflState> {
  const url = new URL(SCOREBOARD_URL);
  if (opts.week) {
    url.searchParams.set('week', String(opts.week));
    url.searchParams.set('seasontype', String(opts.seasonType ?? 2));
  }
  const cacheKey = new Request(`https://cache.internal/nfl/scoreboard?${url.searchParams}`);
  const cache = opts.cache;
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return (await hit.json()) as NflState;
  }
  const { json } = await fetchJson(url.toString(), { timeoutMs: 6000 });
  const state = parseScoreboard(json);
  if (cache) {
    const ttl = freshnessTtlSeconds(state);
    await cache.put(
      cacheKey,
      new Response(JSON.stringify(state), {
        headers: { 'content-type': 'application/json', 'cache-control': `max-age=${ttl}` },
      }),
    );
  }
  return state;
}
