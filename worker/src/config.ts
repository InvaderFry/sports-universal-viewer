// League config + request context (plan §2.5). v1 builds ctx from secrets for
// the single allowed user; Phase 5 replaces this with D1 lookups.
import { z } from 'zod';
import { LeagueConfigSchema, type LeagueConfig, type Provider } from './adapters/types';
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
  const res = z.array(LeagueConfigSchema).safeParse(data);
  if (!res.success) throw new ConfigError(`LEAGUES_JSON invalid: ${res.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return [...res.data].sort((a, b) => a.sortOrder - b.sortOrder);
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
  const leagues = parseLeagues(env.LEAGUES_JSON);
  return {
    userId: user.userId,
    scope: `user:${user.userId}`,
    leagues,
    credsFor(provider: Provider): any {
      if (provider === 'espn') {
        if (!env.ESPN_S2 || !env.ESPN_SWID) throw new ConfigError('ESPN_S2 / ESPN_SWID secrets not set');
        return { espnS2: env.ESPN_S2, swid: env.ESPN_SWID } satisfies EspnCreds;
      }
      throw new ConfigError(`provider ${provider} not supported yet`);
    },
  };
}
