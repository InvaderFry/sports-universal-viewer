// Upstream fetch with a timeout and the plan's error classification (§3.3, §6).
import { AdapterError } from './adapters/errors';

export const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

export interface FetchJsonResult {
  json: any;
  status: number;
  upstreamMs: number; // wall time waiting on the network (doesn't count toward CPU)
  bytes: number;
}

export async function fetchJson(
  url: string,
  opts: { headers?: Record<string, string>; timeoutMs?: number } = {},
): Promise<FetchJsonResult> {
  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': BROWSER_UA, ...opts.headers },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 6000),
      redirect: 'manual', // ESPN redirects to a login page instead of 401 on some auth failures
    });
  } catch (err: any) {
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      throw new AdapterError('timeout', `timeout after ${opts.timeoutMs ?? 6000} ms`);
    }
    throw new AdapterError('upstream', `network error: ${err?.message ?? err}`);
  }
  const text = await res.text();
  const upstreamMs = Date.now() - started;
  if (res.status === 401 || res.status === 403) throw new AdapterError('auth', `HTTP ${res.status}`, res.status);
  if (res.status >= 300 && res.status < 400) throw new AdapterError('auth', `HTTP ${res.status} redirect (login?)`, res.status);
  if (res.status === 429) throw new AdapterError('rate_limited', 'HTTP 429', 429);
  if (!res.ok) throw new AdapterError('upstream', `HTTP ${res.status}`, res.status);
  try {
    return { json: JSON.parse(text), status: res.status, upstreamMs, bytes: text.length };
  } catch {
    // Never log headers/cookies; a short body prefix is enough to diagnose.
    throw new AdapterError('parse', `non-JSON body: ${text.slice(0, 120).replace(/\s+/g, ' ')}`);
  }
}
