// Local replay mode (`pnpm dev:replay`, docs/SETUP.md §6): a recorded game day
// is served by worker/scripts/replay-server.ts in place of ESPN. Only honored
// with ENV=dev, which only .dev.vars sets (wrangler.toml pins ENV=prod), so a
// deployed Worker always talks to the real ESPN.
import { ESPN_BASE } from './adapters/espn';
import type { Dashboard } from './adapters/types';
import type { Env } from './env';
import { SCOREBOARD_URL } from './nflState';

export interface Upstream {
  espnBase: string;
  scoreboardUrl: string;
  /** Set only in replay mode. */
  replayUrl?: string;
  /** Freshness cap (s) in replay mode. */
  maxTtlS?: number;
  /** The replayed week: keeps cached settings (which decide the current week) apart per week. */
  replayWeek?: number;
}

export function upstreamFor(env: Pick<Env, 'ENV' | 'REPLAY_URL' | 'REPLAY_TTL_S' | 'REPLAY_WEEK'>): Upstream {
  const replay = env.ENV === 'dev' && env.REPLAY_URL ? env.REPLAY_URL.replace(/\/+$/, '') : undefined;
  if (!replay) return { espnBase: ESPN_BASE, scoreboardUrl: SCOREBOARD_URL };
  const ttl = Number(env.REPLAY_TTL_S ?? 3);
  const week = Number(env.REPLAY_WEEK);
  return {
    espnBase: `${replay}/espn`,
    scoreboardUrl: `${replay}/nfl/scoreboard`,
    replayUrl: replay,
    maxTtlS: Number.isFinite(ttl) && ttl > 0 ? ttl : 3,
    ...(Number.isInteger(week) && week > 0 ? { replayWeek: week } : {}),
  };
}

/**
 * Durable Object key for a league's cached ESPN settings. The settings say
 * which week is current, so a replay of another week (with --keep-state) must
 * not reuse them; saved plays and recaps are keyed by week and carry over.
 */
/** SnapshotService's live-week slot in replay mode (see SnapshotDeps.currentKey). */
export function currentKey(up: Pick<Upstream, 'replayUrl' | 'replayWeek'>): string | undefined {
  return up.replayUrl ? `current-replay-w${up.replayWeek ?? 0}` : undefined;
}

export function settingsKey(season: number, up: Pick<Upstream, 'replayUrl' | 'replayWeek'>): string {
  return up.replayUrl ? `settings:${season}:replay-w${up.replayWeek ?? 0}` : `settings:${season}`;
}

/** The replay clock for the app's banner; undefined if the replay server doesn't answer. */
type ReplayData = NonNullable<Dashboard['replay']> & {
  history?: { coverage?: Record<string, import('./adapters/types').Coverage>; feed: import('./feed').FeedEvent[]; recaps: Record<string, import('./recap').MatchupRecap> };
};
export async function replayStatus(up: Upstream, includeHistory = true): Promise<ReplayData | undefined> {
  if (!up.replayUrl) return undefined;
  try {
    const endpoint = includeHistory ? 'dashboard' : 'status';
    const res = await fetch(`${up.replayUrl}/control/${endpoint}`, { signal: AbortSignal.timeout(includeHistory ? 2000 : 500) });
    if (!res.ok) return undefined;
    const s = (await res.json()) as ReplayData;
    return { history: s.history, virtualTime: s.virtualTime, speed: s.speed, playing: s.playing, week: s.week, start: s.start, end: s.end };
  } catch {
    return undefined;
  }
}
