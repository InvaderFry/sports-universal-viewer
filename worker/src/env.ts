import type { LeagueDO, NflDO } from './durableObjects';

export interface Env {
  ENV?: string; // 'dev' only via .dev.vars
  LEAGUE: DurableObjectNamespace<LeagueDO>;
  NFL: DurableObjectNamespace<NflDO>;
  // secrets
  ACCESS_TEAM?: string;
  ACCESS_AUD?: string;
  ESPN_S2?: string;
  ESPN_SWID?: string;
  ALLOWED_EMAIL?: string;
  LEAGUES_JSON?: string;
  /** Optional override of the upstream timeout (ms). */
  UPSTREAM_TIMEOUT_MS?: string;
  /** Optional override of the per-league budget in /api/dashboard (ms). */
  LEAGUE_CALL_TIMEOUT_MS?: string;
}
