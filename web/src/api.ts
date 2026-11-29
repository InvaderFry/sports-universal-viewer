import type { Dashboard } from './types';
import type { FeedEvent } from '../../worker/src/feed';

export type DashboardData = Dashboard & { feed?: FeedEvent[] };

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
  if (res.type === 'opaqueredirect' || res.status === 401 || res.status === 0) throw new LoginRequired();
  if (!res.ok) throw new Error(`Server error ${res.status}`);
  return res.json();
}

/** Goes to the network (the service worker ignores /api/*), so Access can log in again. */
export function relogin() {
  window.location.href = '/api/login';
}
