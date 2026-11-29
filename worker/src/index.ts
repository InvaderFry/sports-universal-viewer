// Fantasy Hub Worker. Phase 0: one-league proof (plan §10).
// Routes under /api/* always run here, behind JWT verification; static files in
// /public are served by the assets binding.
import { Hono } from 'hono';
import { AdapterError, MatchupSchema, type NflState } from './adapters/types';
import { EspnClient, makeEspnAdapter, matchupPeriodFor, resolveMyTeamId, type EspnFetchTimings } from './adapters/espn';
import { AuthError, getCurrentUser } from './auth';
import { buildCtx, ConfigError, type Ctx } from './config';
import type { Env } from './env';
import { freshnessTtlSeconds, getNflState } from './nflState';
import PAGE_HTML from '../public/index.html';

type App = { Bindings: Env; Variables: { ctx: Ctx } };
const app = new Hono<App>();

const timeoutMs = (env: Env) => Number(env.UPSTREAM_TIMEOUT_MS ?? 6000);
const cache = (): Cache | undefined => (globalThis as any).caches?.default;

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
  if (err instanceof AdapterError) {
    const status = err.kind === 'auth' ? 502 : err.kind === 'timeout' ? 504 : 502;
    return c.json({ error: err.kind, detail: err.message, upstreamStatus: err.status ?? null }, status);
  }
  console.error('unhandled', err?.message);
  return c.json({ error: 'internal', detail: String(err?.message ?? err) }, 500);
});

function leagueOr404(ctx: Ctx, provider: string, leagueId: string) {
  return ctx.leagues.find((l) => l.provider === provider && l.leagueId === leagueId);
}

/** NFL state for the week being shown (the default scoreboard may be a different week). */
async function nflFor(week: number | undefined): Promise<NflState> {
  const current = await getNflState({ cache: cache() });
  if (!week || week === current.week) return current;
  return getNflState({ week, seasonType: week > 18 ? 3 : 2, cache: cache() });
}

app.get('/api/leagues', (c) => {
  const ctx = c.get('ctx');
  return c.json({ leagues: ctx.leagues.map(({ provider, leagueId, displayName, scoringLabel, sortOrder, myTeamId }) => ({ provider, leagueId, displayName, scoringLabel, sortOrder, myTeamIdSet: Boolean(myTeamId) })) });
});

/**
 * One matchup. Phase 0: always fetched fresh (no snapshot cache yet) so the
 * latency check measures ESPN, not us. `?raw=1` returns ESPN's JSON verbatim
 * (owner-only, for checking the field mapping); add `&all=1` for every matchup
 * in the period instead of only mine.
 */
app.get('/api/matchup/:provider/:leagueId', async (c) => {
  const ctx = c.get('ctx');
  const { provider, leagueId } = c.req.param();
  const league = leagueOr404(ctx, provider, leagueId);
  if (!league) return c.json({ error: 'not_found', detail: 'league not in LEAGUES_JSON' }, 404);
  if (provider !== 'espn') return c.json({ error: 'unsupported_provider' }, 400);
  const weekParam = c.req.query('week');
  const week = weekParam ? Number(weekParam) : undefined;
  const creds = ctx.credsFor('espn');
  const client = new EspnClient(creds, { cache: cache(), scope: ctx.scope, timeoutMs: timeoutMs(c.env) });
  const timings: EspnFetchTimings = {};

  if (c.req.query('raw') === '1') {
    const { summary } = await client.getSettings(league, timings);
    const w = week ?? summary.currentScoringPeriod;
    const teamId = c.req.query('all') === '1' ? undefined : resolveMyTeamId(summary, league.myTeamId, creds.swid);
    const live = await client.getLive(league, w, matchupPeriodFor(summary, w), teamId, timings);
    return c.json({ timings, scoringPeriodId: w, live: live.json });
  }

  const nfl = await nflFor(week);
  const matchup = await makeEspnAdapter(client, creds.swid, timings).getMatchup(league, week, creds, nfl);
  const check = MatchupSchema.safeParse(matchup);
  const ttl = freshnessTtlSeconds(nfl);
  c.header('Server-Timing', [
    timings.settings ? `espn-settings;dur=${timings.settings.upstreamMs};desc="${timings.settings.cached ? 'cached' : 'fetched'}"` : '',
    timings.live ? `espn-live;dur=${timings.live.upstreamMs}` : '',
  ].filter(Boolean).join(', '));
  return c.json({
    provider, leagueId, leagueName: league.displayName, scoringLabel: league.scoringLabel,
    fetchedAt: new Date().toISOString(),
    nextPollAt: new Date(Date.now() + (ttl + 1) * 1000).toISOString(),
    timings,
    schemaOk: check.success,
    ...(check.success ? {} : { schemaIssues: check.error.issues.slice(0, 5) }),
    matchup,
  });
});

/** Phase 0: every league's settings → playoff format, teams (to pick myTeamId), scoring. */
app.get('/api/phase0/settings', async (c) => {
  const ctx = c.get('ctx');
  const creds = ctx.credsFor('espn');
  // Bypass the settings cache so this is a real measurement.
  const client = new EspnClient(creds, { scope: ctx.scope, timeoutMs: timeoutMs(c.env) });
  const results = await Promise.allSettled(
    ctx.leagues.filter((l) => l.provider === 'espn').map(async (league) => {
      const timings: EspnFetchTimings = {};
      const { summary } = await client.getSettings(league, timings);
      const swidNorm = creds.swid.replace(/[{}]/g, '').toLowerCase();
      return {
        configured: { leagueId: league.leagueId, displayName: league.displayName, myTeamId: league.myTeamId, scoringLabel: league.scoringLabel },
        leagueName: summary.leagueName,
        detectedScoring: summary.scoringLabel,
        currentScoringPeriod: summary.currentScoringPeriod,
        currentMatchupPeriod: summary.currentMatchupPeriod,
        teamCount: summary.teams.length,
        teams: summary.teams.map((t) => ({ teamId: t.teamId, name: t.name, owner: t.owner, isMineBySwid: t.ownerIds.some((o) => o.replace(/[{}]/g, '').toLowerCase() === swidNorm) })),
        regularSeasonMatchupPeriods: summary.regularSeasonMatchupPeriods,
        playoff: summary.playoff,
        timings,
      };
    }),
  );
  return c.json({
    leagues: results.map((r, i) => (r.status === 'fulfilled' ? r.value : { leagueId: ctx.leagues[i]?.leagueId, error: r.reason instanceof AdapterError ? r.reason.kind : 'internal', detail: String(r.reason?.message ?? r.reason) })),
  });
});

app.get('/api/health', async (c) => {
  const ctx = c.get('ctx');
  let nfl: Partial<NflState> & { error?: string } = {};
  try {
    const s = await getNflState({ cache: cache() });
    nfl = { season: s.season, seasonType: s.seasonType, week: s.week, anyLive: s.anyLive, nextKickoff: s.nextKickoff, fetchedAt: s.fetchedAt };
  } catch (err: any) {
    nfl = { error: err?.message };
  }
  return c.json({
    ok: true,
    phase: 0,
    user: ctx.userId,
    leagues: ctx.leagues.length,
    secrets: { ESPN_S2: Boolean(c.env.ESPN_S2), ESPN_SWID: Boolean(c.env.ESPN_SWID), ALLOWED_EMAIL: Boolean(c.env.ALLOWED_EMAIL) },
    upstreamTimeoutMs: timeoutMs(c.env),
    nfl,
    freshnessTtlS: nfl.error ? null : freshnessTtlSeconds(nfl as NflState),
    cpuNote: 'CPU time is not observable in-Worker; use `pnpm --filter worker tail` (cpuTime field) or the dashboard metrics.',
  });
});

app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

// The Phase 0 page (no private data; still behind Access at the edge).
app.get('/', (c) => c.html(PAGE_HTML));
app.all('*', (c) => c.text('Not found', 404));

export default app;
