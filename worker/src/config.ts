// League config + request context (plan §2.5). v1 builds ctx from secrets for
// the single allowed user; Phase 5 replaces this with D1 lookups.
import type { LeagueConfig, Provider } from './adapters/types';
import type { EspnCreds } from './adapters/espn';
import type { CurrentUser } from './auth';
import type { Env } from './env';

export class ConfigError extends Error {}

export function parseLeagues(json: string | undefined): LeagueConfig[] {
  if (!json) throw new ConfigError('LEAGUES_JSON secret not set');
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    throw new ConfigError('LEAGUES_JSON is not valid JSON');
  }
  // Hand-rolled check (zod stays out of the runtime bundle; tests use the zod schema).
  if (!Array.isArray(data)) throw new ConfigError('LEAGUES_JSON must be an array');
  const providers = ['espn', 'sleeper', 'yahoo'];
  const out = data.map((l: any, i: number): LeagueConfig => {
    const bad = (f: string) => new ConfigError(`LEAGUES_JSON[${i}].${f} invalid`);
    if (!providers.includes(l?.provider)) throw bad('provider');
    if (typeof l.leagueId !== 'string' || !l.leagueId) throw bad('leagueId');
    if (!Number.isInteger(l.season)) throw bad('season');
    if (typeof l.myTeamId !== 'string') throw bad('myTeamId');
    if (typeof l.displayName !== 'string') throw bad('displayName');
    if (l.scoringLabel !== undefined && typeof l.scoringLabel !== 'string') throw bad('scoringLabel');
    if (typeof l.sortOrder !== 'number') throw bad('sortOrder');
    return { provider: l.provider, leagueId: l.leagueId, season: l.season, myTeamId: l.myTeamId, displayName: l.displayName, sortOrder: l.sortOrder, ...(l.scoringLabel !== undefined ? { scoringLabel: l.scoringLabel } : {}) };
  });
  return out.sort((a, b) => a.sortOrder - b.sortOrder);
}

/** ESPN's fantasy season is named after the year it starts (Sept); Jan–Jul belong to last year's. */
export function defaultSeason(now = new Date()): number {
  return now.getUTCMonth() < 7 ? now.getUTCFullYear() - 1 : now.getUTCFullYear();
}

/**
 * The simple setup: LEAGUE_IDS = "467688, 1432513303". Team, league name and
 * scoring are detected from ESPN (team via the SWID login cookie).
 */
export function parseLeagueIds(ids: string, season = defaultSeason()): LeagueConfig[] {
  const list = ids.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
  if (list.length === 0) throw new ConfigError('LEAGUE_IDS is empty');
  const bad = list.find((x) => !/^\d{1,12}$/.test(x));
  if (bad) throw new ConfigError(`LEAGUE_IDS: "${bad.slice(0, 20)}" is not a league ID (numbers only, e.g. 467688)`);
  return [...new Set(list)].map((leagueId, i) => ({ provider: 'espn', leagueId, season, myTeamId: '', displayName: '', sortOrder: i + 1 }));
}

/** LEAGUES_JSON (full control) wins; otherwise LEAGUE_IDS (simple). */
export function leaguesFromEnv(env: { LEAGUES_JSON?: string; LEAGUE_IDS?: string; SEASON?: string }): LeagueConfig[] {
  if (env.LEAGUES_JSON) return parseLeagues(env.LEAGUES_JSON);
  if (env.LEAGUE_IDS) return parseLeagueIds(env.LEAGUE_IDS, env.SEASON ? Number(env.SEASON) : undefined);
  throw new ConfigError('No leagues configured: add a LEAGUE_IDS secret, e.g. "467688, 1432513303"');
}

export interface Ctx {
  userId: string;
  /** Cache-key scope (plan §2.5): `user:<id>` in v1. */
  scope: string;
  leagues: LeagueConfig[];
  credsFor(provider: 'espn'): EspnCreds;
  credsFor(provider: Provider): unknown;
}

export function buildCtx(user: CurrentUser, env: Env): Ctx {
  const leagues = leaguesFromEnv(env);
  return {
    userId: user.userId,
    scope: `user:${user.userId}`,
    leagues,
    credsFor(provider: Provider): any {
      if (provider === 'espn') {
        if (!env.ESPN_S2 || !env.ESPN_SWID) {
          const missing = [!env.ESPN_S2 && 'ESPN_S2', !env.ESPN_SWID && 'ESPN_SWID'].filter(Boolean);
          throw new ConfigError(`Missing ESPN credential settings: ${missing.join(', ')}`);
        }
        return { espnS2: env.ESPN_S2, swid: env.ESPN_SWID } satisfies EspnCreds;
      }
      throw new ConfigError(`provider ${provider} not supported yet`);
    },
  };
}
