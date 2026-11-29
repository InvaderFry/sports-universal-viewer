export interface Env {
  ASSETS?: Fetcher;
  ENV?: string; // 'dev' only via .dev.vars
  ACCESS_TEAM?: string;
  ACCESS_AUD?: string;
  // secrets
  ESPN_S2?: string;
  ESPN_SWID?: string;
  ALLOWED_EMAIL?: string;
  LEAGUES_JSON?: string;
  /** Optional override of the upstream timeout (ms), for Phase 0 tuning. */
  UPSTREAM_TIMEOUT_MS?: string;
}
