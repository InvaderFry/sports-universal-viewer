import type { LeagueDO, NflDO, PushDO } from './durableObjects';

export interface Env {
  ENV?: string; // 'dev' only via .dev.vars
  BACKGROUND_SCORES?: string;
  LEAGUE: DurableObjectNamespace<LeagueDO>;
  NFL: DurableObjectNamespace<NflDO>;
  /** Owner-scoped Web Push subscriptions (only used when WEB_PUSH is "true"). */
  PUSH?: DurableObjectNamespace<PushDO>;
  /** "true" enables closed-app notifications. Off by default. */
  WEB_PUSH?: string;
  /** VAPID key pair (base64url) and contact, from `pnpm --filter worker vapid:keys`. Secrets. */
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  /** mailto: or https: contact sent to push services. */
  VAPID_SUBJECT?: string;
  // secrets
  ACCESS_TEAM?: string;
  ACCESS_AUD?: string;
  ESPN_S2?: string;
  ESPN_SWID?: string;
  ALLOWED_EMAIL?: string;
  LEAGUES_JSON?: string;
  /** Simple setup: comma-separated ESPN league IDs (used when LEAGUES_JSON is absent). */
  LEAGUE_IDS?: string;
  /** Optional season override for LEAGUE_IDS (defaults to the current fantasy season). */
  SEASON?: string;
  /** Optional override of the upstream timeout (ms). */
  UPSTREAM_TIMEOUT_MS?: string;
  /** Optional override of the per-league budget in /api/dashboard (ms). */
  LEAGUE_CALL_TIMEOUT_MS?: string;
  /** Local replay mode only (ENV=dev): base URL of `pnpm dev:replay`'s fake ESPN server. */
  REPLAY_URL?: string;
  /** Replay mode: cap on cache freshness (s), so fast-forwarded recordings refresh often. Default 3. */
  REPLAY_TTL_S?: string;
  /** Replay mode: the replayed week (set by `pnpm dev:replay`). */
  REPLAY_WEEK?: string;
}
