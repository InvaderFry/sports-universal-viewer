// Front Worker API (plan §7). Verifies the Access JWT, then fans out to one
// Durable Object per league. It does no ESPN parsing itself, which keeps it
// well inside the 10 ms CPU budget of Workers Free.
import { Hono } from 'hono';
import { AdapterError } from './adapters/errors';
import { EspnClient, matchupPeriodFor, resolveMyTeamId, summarizeLeagueSettings, type EspnCreds, type EspnFetchTimings } from './adapters/espn';
import type { Dashboard, LeagueConfig } from './adapters/types';
import { AuthError, getCurrentUser } from './auth';
import { buildCtx, ConfigError, type Ctx } from './config';
import type { Env } from './env';
import { computeNextPollAt, type CardRequest, type CardResult, type Simulate } from './snapshot';
import { buildRooting } from './rooting';
import type { FeedEvent } from './feed';
import type { MatchupRecap } from './recap';
import { replayStatus, upstreamFor } from './replay';
import { pushConfig } from './push/config';
import { parsePrefs, PushInputError, PUSH_EVENTS } from './push/service';

type App = { Bindings: Env; Variables: { ctx: Ctx } };
const app = new Hono<App>();

/** Per-league budget inside /api/dashboard. The DO's own upstream timeout is shorter. */
export const LEAGUE_CALL_TIMEOUT_MS = 8000;
const SIMULATE_KINDS: Simulate[] = ['error', 'never', 'auth', 'hang'];

const upstreamTimeoutMs = (env: Env) => Number(env.UPSTREAM_TIMEOUT_MS ?? 6000);
const leagueCallTimeoutMs = (env: Env) => Number(env.LEAGUE_CALL_TIMEOUT_MS ?? LEAGUE_CALL_TIMEOUT_MS);
/** Replay mode polls faster: recorded time may run at 10× or more. */
const nextPollAt = (env: Env, results: CardResult[], now: number) =>
  new Date(computeNextPollAt(results, now, Math.random, upstreamFor(env).replayUrl ? 2000 : undefined)).toISOString();
const espnClient = (env: Env, creds: EspnCreds) =>
  new EspnClient(creds, { timeoutMs: upstreamTimeoutMs(env), base: upstreamFor(env).espnBase });

app.use('/api/*', async (c, next) => {
  // Private data: never cache in browsers, the service worker, or shared proxies.
  c.header('Cache-Control', 'no-store');
  const user = await getCurrentUser(c.req.raw, c.env);
  c.set('ctx', buildCtx(user, c.env));
  await next();
});

app.onError((err, c) => {
  c.header('Cache-Control', 'no-store');
  if (err instanceof AuthError) return c.json({ error: 'unauthorized', detail: err.message }, 401);
  if (err instanceof ConfigError) return c.json({ error: 'config', detail: err.message }, 500);
  if (err instanceof AdapterError) return c.json({ error: err.kind, detail: err.message, upstreamStatus: err.status ?? null }, err.kind === 'timeout' ? 504 : 502);
  console.error('unhandled', err?.message);
  return c.json({ error: 'internal', detail: String(err?.message ?? err) }, 500);
});

function leagueStub(env: Env, ctx: Ctx, league: LeagueConfig) {
  return env.LEAGUE.get(env.LEAGUE.idFromName(`${ctx.scope}:${league.provider}:${league.leagueId}`));
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new AdapterError('timeout', `league call exceeded ${ms} ms`)), ms);
    p.then((v) => (clearTimeout(t), resolve(v)), (e) => (clearTimeout(t), reject(e)));
  });
}

function placeholderCard(league: LeagueConfig, error: 'timeout' | 'upstream'): CardResult {
  return {
    card: {
      provider: league.provider, leagueId: league.leagueId, leagueName: league.displayName || `League ${league.leagueId}`,
      ...(league.scoringLabel ? { scoringLabel: league.scoringLabel } : {}),
      matchup: null, lastSuccessAt: null, stale: true, error, failCount: 1, nextRetryAt: new Date(Date.now() + 30_000).toISOString(),
    },
    freshUntil: null, nextRetryAt: Date.now() + 30_000, nfl: null, refreshed: false, feed: [],
  };
}

/**
 * A hung or failing DO becomes a card with
 * its last-good data (via peek) or matchup: null, so every configured league
 * always gets a card (plan §3.3).
 */
export async function leagueCard(env: Env, ctx: Ctx, league: LeagueConfig, options: Omit<CardRequest, 'league'>): Promise<CardResult> {
  const creds = ctx.credsFor('espn');
  const stub = leagueStub(env, ctx, league);
  const req = { league, ...options };
  try {
    const r = await withTimeout(stub.getCard({ ...req, creds, timeoutMs: upstreamTimeoutMs(env) }), leagueCallTimeoutMs(env));
    return r as unknown as CardResult;
  } catch (err) {
    const kind = err instanceof AdapterError && err.kind === 'timeout' ? 'timeout' : 'upstream';
    try {
      const r = (await withTimeout(stub.peek(req), 1500)) as unknown as CardResult;
      r.card.error = kind;
      return r;
    } catch {
      return placeholderCard(league, kind);
    }
  }
}

function parseSimulate(q: string | undefined): Map<string, Simulate> {
  const m = new Map<string, Simulate>();
  for (const part of (q ?? '').split(',').filter(Boolean)) {
    const [id, kind] = part.split(':');
    if (id && SIMULATE_KINDS.includes(kind as Simulate)) m.set(id, kind as Simulate);
  }
  return m;
}

function weekParam(q: string | undefined): number | undefined {
  const n = Number(q);
  return Number.isInteger(n) && n >= 1 && n <= 25 ? n : undefined;
}

function dashboardWeek(results: CardResult[], week?: number): number {
  if (week) return week;
  const liveWeek = Math.max(0, ...results.map(({ card }) => card.stale ? 0 : card.matchup?.scoringPeriodId ?? 0));
  return liveWeek || results.find((r) => r.nfl)?.nfl?.week || results.find((r) => r.card.matchup)?.card.matchup?.scoringPeriodId || 0;
}

/**
 * Everything the overview + detail views need, one card per configured league.
 * `?simulate=<leagueId>:<error|never|auth|hang>,...` forces failure states for
 * the Phase 1 isolation tests (nothing is persisted).
 */
app.get('/api/dashboard', async (c) => {
  const ctx = c.get('ctx');
  const week = weekParam(c.req.query('week'));
  const previous = c.req.query('season') === 'previous';
  const upstream = upstreamFor(c.env);
  const scoresOnly = week && c.req.query('scoresOnly') === '1';
  if (previous && (!week || week > 18 || upstream.replayUrl)) {
    return c.json({ error: 'Previous season requires an explicit regular-season week outside replay' }, 400);
  }
  // Limit history to configured leagues. ESPN team IDs can change owners,
  // so resolve membership from the previous season's owner data.
  const leagues = previous ? ctx.leagues.map(l => ({ ...l, season: l.season - 1, myTeamId: '' })) : ctx.leagues;
  const sim = parseSimulate(c.req.query('simulate'));
  const [results, playback] = await Promise.all([
    Promise.all(leagues.map((l) => leagueCard(c.env, ctx, l, { week, simulate: sim.get(l.leagueId) }))),
    scoresOnly ? undefined : replayStatus(upstream, !week),
  ]);
  const now = Date.now();
  // Never substitute poll-derived events after a rewind if the index is unavailable.
  const useRecording = upstream.replayUrl && !week;
  const history = playback?.history;
  if (playback) delete playback.history;
  const nflWeek = dashboardWeek(results, week);
  const body: Dashboard & { feed: FeedEvent[]; recaps: Record<string, MatchupRecap>; timings: Record<string, unknown> } = {
    nflWeek,
    generatedAt: new Date(now).toISOString(),
    nextPollAt: nextPollAt(c.env, results, now),
    globalError: results.some((r) => r.card.error === 'auth') ? 'auth' : null,
    leagues: results.map(({ card }) => useRecording
      ? { ...card, coverage: history?.coverage?.[card.leagueId] } : card),
    // Per-player point changes from every league, newest first (grouped into plays client-side).
    feed: results.flatMap((r) => week ? r.feed.filter((event) => event.scoringPeriodId === week) : r.feed)
      .sort((a, b) => b.at.localeCompare(a.at)),
    recaps: Object.fromEntries(results.flatMap((r) => r.recap && (!week || r.recap.week === week) ? [[r.card.leagueId, r.recap]] : [])),
    timings: Object.fromEntries(results.map((r) => [r.card.leagueId, { refreshed: r.refreshed, ...((r as any).timings ?? {}) }])),
    ...(useRecording ? { feed: history?.feed ?? [], recaps: history?.recaps ?? {} } : {}),
    ...(upstream.replayUrl ? { replayMode: true as const } : {}),
    ...(playback ? { replay: playback } : {}),
  };
  if (scoresOnly) {
    return c.json({ ...body, feed: [], recaps: {} });
  }
  return c.json(body);
});

/** Cross-league rooting view (plan Phase 2), from the same per-league snapshots. */
app.get('/api/rooting', async (c) => {
  const ctx = c.get('ctx');
  const week = weekParam(c.req.query('week'));
  const results = await Promise.all(ctx.leagues.map((l) => leagueCard(c.env, ctx, l, { week })));
  const now = Date.now();
  return c.json({
    generatedAt: new Date(now).toISOString(),
    nextPollAt: nextPollAt(c.env, results, now),
    ...buildRooting(results.map((r) => r.card), week),
  });
});

app.get('/api/matchup/:provider/:leagueId', async (c) => {
  const ctx = c.get('ctx');
  const { provider, leagueId } = c.req.param();
  const league = ctx.leagues.find((l) => l.provider === provider && l.leagueId === leagueId);
  if (!league) return c.json({ error: 'not_found', detail: 'league not configured' }, 404);
  const r = await leagueCard(c.env, ctx, league, { week: weekParam(c.req.query('week')) });
  const now = Date.now();
  return c.json({ card: r.card, nextPollAt: nextPollAt(c.env, [r], now), generatedAt: new Date(now).toISOString() });
});

app.get('/api/leagues', (c) => {
  const ctx = c.get('ctx');
  return c.json({ leagues: ctx.leagues.map(({ provider, leagueId, displayName, scoringLabel, sortOrder, myTeamId }) => ({ provider, leagueId, displayName, scoringLabel, sortOrder, myTeamIdSet: Boolean(myTeamId) })) });
});

app.get('/api/health', async (c) => {
  const ctx = c.get('ctx');
  const leagues = await Promise.all(
    ctx.leagues.map(async (l) => {
      try {
        return { leagueId: l.leagueId, displayName: l.displayName, ...((await withTimeout(leagueStub(c.env, ctx, l).health(l.season), 3000)) as object) };
      } catch (err: any) {
        return { leagueId: l.leagueId, displayName: l.displayName, healthError: String(err?.message ?? err) };
      }
    }),
  );
  let nfl: unknown;
  try {
    nfl = await withTimeout(c.env.NFL.get(c.env.NFL.idFromName('global')).health(), 3000);
  } catch (err: any) {
    nfl = { error: String(err?.message ?? err) };
  }
  return c.json({
    ok: true,
    phase: 1,
    user: ctx.userId,
    secrets: { ESPN_S2: Boolean(c.env.ESPN_S2), ESPN_SWID: Boolean(c.env.ESPN_SWID), ALLOWED_EMAIL: Boolean(c.env.ALLOWED_EMAIL) },
    upstreamTimeoutMs: upstreamTimeoutMs(c.env),
    leagueCallTimeoutMs: leagueCallTimeoutMs(c.env),
    leagues,
    nfl,
    cpuNote: 'CPU per invocation: Cloudflare dashboard → Workers → fantasy-hub → Metrics, or `wrangler tail` (cpuTime).',
  });
});

/**
 * Forecast calibration records for every configured league: compact matchup
 * snapshots at fixed stages plus confirmed finals (see calibration.ts).
 * `?season=` defaults to each league's configured season.
 */
app.get('/api/calibration', async (c) => {
  const ctx = c.get('ctx');
  const season = Number(c.req.query('season'));
  const leagues = await Promise.all(ctx.leagues.map(async (l) => {
    const s = Number.isInteger(season) && season > 2000 ? season : l.season;
    try {
      return { leagueId: l.leagueId, leagueName: l.displayName || `League ${l.leagueId}`, season: s,
        records: await withTimeout(leagueStub(c.env, ctx, l).calibration(s), 3000) };
    } catch (err: any) {
      return { leagueId: l.leagueId, leagueName: l.displayName || `League ${l.leagueId}`, season: s, records: [], error: String(err?.message ?? err) };
    }
  }));
  return c.json({ generatedAt: new Date().toISOString(), leagues });
});

/** Phase 0 diagnostics: every league's settings → playoff format, teams, scoring. */
app.get('/api/phase0/settings', async (c) => {
  const ctx = c.get('ctx');
  const creds = ctx.credsFor('espn');
  const client = espnClient(c.env, creds);
  const swidNorm = creds.swid.replace(/[{}]/g, '').toLowerCase();
  const results = await Promise.allSettled(
    ctx.leagues.filter((l) => l.provider === 'espn').map(async (league) => {
      const timings: EspnFetchTimings = {};
      const summary = summarizeLeagueSettings(await client.fetchSettings(league, timings));
      return {
        configured: { leagueId: league.leagueId, displayName: league.displayName, myTeamId: league.myTeamId },
        leagueName: summary.leagueName, detectedScoring: summary.scoringLabel,
        currentScoringPeriod: summary.currentScoringPeriod, currentMatchupPeriod: summary.currentMatchupPeriod,
        teamCount: summary.teams.length,
        teams: summary.teams.map((t) => ({ teamId: t.teamId, name: t.name, owner: t.owner, isMineBySwid: t.ownerIds.some((o) => o.replace(/[{}]/g, '').toLowerCase() === swidNorm) })),
        regularSeasonMatchupPeriods: summary.regularSeasonMatchupPeriods, playoff: summary.playoff, timings,
      };
    }),
  );
  return c.json({ leagues: results.map((r, i) => (r.status === 'fulfilled' ? r.value : { leagueId: ctx.leagues[i]?.leagueId, error: r.reason instanceof AdapterError ? r.reason.kind : 'internal', detail: String(r.reason?.message ?? r.reason) })) });
});

/** ESPN's raw JSON for one league (owner-only; for checking the field mapping). `&all=1` = whole matchup period. */
app.get('/api/raw/espn/:leagueId', async (c) => {
  const ctx = c.get('ctx');
  const league = ctx.leagues.find((l) => l.provider === 'espn' && l.leagueId === c.req.param('leagueId'));
  if (!league) return c.json({ error: 'not_found' }, 404);
  const creds = ctx.credsFor('espn');
  const client = espnClient(c.env, creds);
  const timings: EspnFetchTimings = {};
  const summary = summarizeLeagueSettings(await client.fetchSettings(league, timings));
  const w = weekParam(c.req.query('week')) ?? summary.currentScoringPeriod;
  const teamId = c.req.query('all') === '1' ? undefined : resolveMyTeamId(summary, league.myTeamId, creds.swid);
  const live = await client.getLive(league, w, matchupPeriodFor(summary, w), teamId, timings);
  return c.json({ timings, scoringPeriodId: w, live: live.json });
});

/**
 * Goes through the network (the service worker never handles /api/*), so when
 * the Access session has expired, navigating here triggers the Access login
 * and then lands back on the app.
 */
app.get('/api/login', (c) => c.redirect('/', 302));

// ---------- closed-app notifications (off unless WEB_PUSH=true + VAPID secrets) ----------

app.get('/api/push', (c) => {
  const v = pushConfig(c.env);
  return c.json(v ? { enabled: true, publicKey: v.publicKey, events: PUSH_EVENTS } : { enabled: false });
});

// Writes must come from this app's own pages (the Access cookie alone is not enough).
app.use('/api/push/*', async (c, next) => {
  if (c.req.method !== 'POST') return c.json({ error: 'not_found' }, 404);
  if (c.req.header('Origin') !== new URL(c.req.url).origin || !c.req.header('Content-Type')?.startsWith('application/json')) {
    return c.json({ error: 'forbidden', detail: 'same-origin JSON required' }, 403);
  }
  if (!pushConfig(c.env)) return c.json({ error: 'push_disabled' }, 404);
  await next();
});

const pushStub = (env: Env, ctx: Ctx) => env.PUSH!.get(env.PUSH!.idFromName(ctx.scope));
const pushBody = async (req: { json(): Promise<any> }) => {
  try {
    const body = await req.json();
    if (body && typeof body === 'object') return body;
  } catch { /* fall through */ }
  throw new PushInputError('invalid JSON');
};
const pushReply = (c: any, r: any) => (r && typeof r === 'object' && 'inputError' in r ? c.json({ error: 'invalid', detail: r.inputError }, 400) : c.json(r));

app.post('/api/push/subscribe', async (c) => {
  const ctx = c.get('ctx');
  try {
    const body = await pushBody(c.req);
    const prefs = parsePrefs(body.prefs, ctx.leagues.map((l) => l.leagueId));
    return pushReply(c, await pushStub(c.env, ctx).subscribe(body.subscription, prefs));
  } catch (err) {
    if (err instanceof PushInputError) return c.json({ error: 'invalid', detail: err.message }, 400);
    throw err;
  }
});

for (const action of ['status', 'unsubscribe', 'test'] as const) {
  app.post(`/api/push/${action}`, async (c) => {
    let endpoint: string;
    try {
      endpoint = (await pushBody(c.req)).endpoint;
    } catch {
      return c.json({ error: 'invalid', detail: 'invalid JSON' }, 400);
    }
    if (typeof endpoint !== 'string' || !endpoint || endpoint.length > 1024) return c.json({ error: 'invalid', detail: 'endpoint required' }, 400);
    const stub = pushStub(c.env, c.get('ctx'));
    return pushReply(c, await stub[action](endpoint));
  });
}

app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

export default app;
