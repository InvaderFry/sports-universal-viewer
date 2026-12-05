import type { Dashboard } from './types';
import type { FeedEvent } from '../../worker/src/feed';
import type { MatchupRecap } from '../../worker/src/recap';

export type DashboardData = Dashboard & { feed?: FeedEvent[]; recaps?: Record<string, MatchupRecap> };

/** The server is reachable but not fully configured yet (shown with the guide's fix). */
export class SetupNeeded extends Error {
  constructor(public detail: string) {
    super(detail);
  }
}

export class LoginRequired extends Error {
  constructor() {
    super('Login required');
  }
}

/**
 * GET /api/dashboard. `redirect: 'manual'` turns an expired Cloudflare Access
 * session (a 302 to the login page) into an opaque redirect we can detect,
 * instead of a CORS error.
 */
export async function fetchDashboard(opts: { simulate?: string; week?: number } = {}): Promise<DashboardData> {
  const q = new URLSearchParams();
  if (opts.simulate) q.set('simulate', opts.simulate);
  if (opts.week) q.set('week', String(opts.week));
  const qs = q.toString();
  const res = await fetch(`/api/dashboard${qs ? `?${qs}` : ''}`, { credentials: 'same-origin', cache: 'no-store', redirect: 'manual' });
  if (res.type === 'opaqueredirect' || res.status === 0) throw new LoginRequired();
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; detail?: string };
    const detail = String(body.detail ?? '');
    // Missing secrets/config: say exactly what's missing instead of "log in again".
    if (body.error === 'config' || /not configured|not set/i.test(detail)) throw new SetupNeeded(detail);
    if (res.status === 401) throw new LoginRequired();
    throw new Error(`Server error ${res.status}`);
  }
  return res.json();
}

/** Goes to the network (the service worker ignores /api/*), so Access can log in again. */
export function relogin() {
  window.location.href = '/api/login';
}
