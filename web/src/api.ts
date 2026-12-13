import type { Dashboard, Estimate } from './types';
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
export async function fetchDashboard(opts: { simulate?: string; week?: number; signal?: AbortSignal; scoresOnly?: boolean; previous?: boolean } = {}): Promise<DashboardData> {
  const q = new URLSearchParams();
  if (opts.scoresOnly) q.set('scoresOnly', '1');
  if (opts.previous) q.set('season', 'previous');
  if (opts.simulate) q.set('simulate', opts.simulate);
  if (opts.week) q.set('week', String(opts.week));
  const qs = q.toString();
  const res = await fetch(`/api/dashboard${qs ? `?${qs}` : ''}`, { signal: opts.signal, credentials: 'same-origin', cache: 'no-store', redirect: 'manual' });
  if (res.type === 'opaqueredirect' || res.status === 0) throw new LoginRequired();
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; detail?: string };
    const detail = String(body.detail ?? '');
    // Missing secrets/config: say exactly what's missing instead of "log in again".
    if (body.error === 'config' || /not configured|not set/i.test(detail)) throw new SetupNeeded(detail);
    if (res.status === 401) throw new LoginRequired();
    throw new Error(`Server error ${res.status}`);
  }
  const data: DashboardData = await res.json();
  return opts.scoresOnly ? data : withEstimates(data);
}

/** Goes to the network (the service worker ignores /api/*), so Access can log in again. */
export function relogin() {
  window.location.href = '/api/login';
}

// One short-lived worker per snapshot. Bind results to this response before
// React Query shares its objects across renders and alert comparisons.
async function withEstimates(data: DashboardData): Promise<DashboardData> {
  if (!data.leagues.some(c => !c.stale && c.matchup && ['pre', 'live'].includes(c.matchup.status))) return data;
  let worker: Worker | undefined;
  let timer: number | undefined;
  try {
    const runner = new Worker(new URL('./forecast.worker.ts', import.meta.url), { type: 'module' });
    worker = runner;
    const results = await new Promise<(Estimate | undefined)[]>((resolve, reject) => {
      timer = window.setTimeout(reject, 1000);
      runner.onerror = reject;
      runner.onmessageerror = reject;
      runner.onmessage = event => resolve(event.data);
      runner.postMessage(data.leagues);
    });
    return { ...data, leagues: data.leagues.map((card, i) => ({ ...card, estimate: results[i] })) };
  } catch {
    // Show scores even when the browser blocks workers or simulation times out.
    return data;
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
}
