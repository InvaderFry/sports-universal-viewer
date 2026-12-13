import type { NflState } from './adapters/types';
import { OWNER_ID } from './auth';
import { buildCtx } from './config';
import type { Env } from './env';
import { leagueCard } from './index';
import { pushConfig } from './push/config';

export function inGameWindow(nfl: NflState, now: number) {
  if (nfl.stale || nfl.seasonType !== 2) return false;
  if (nfl.anyLive) return true;
  // Capture a baseline before kickoff and final updates after the last whistle.
  return nfl.games.some(game => {
    const minutes = (now - Date.parse(game.kickoff)) / 60000;
    return game.state === 'pre' ? minutes >= -15 && minutes <= 15 : minutes >= 0 && minutes <= 360;
  });
}

// Cron is internal to the single-owner deployment. No HTTP route or Access bypass.
export async function collectScores(env: Env, now: number) {
  if (env.ENV !== 'prod' || env.BACKGROUND_SCORES !== 'true' || !env.ALLOWED_EMAIL ||
      !env.ACCESS_TEAM || !env.ACCESS_AUD || !env.ESPN_S2 || !env.ESPN_SWID ||
      !(env.LEAGUE_IDS || env.LEAGUES_JSON)) return;
  const nfl = await env.NFL.get(env.NFL.idFromName('global')).state();
  if (!inGameWindow(nfl, now)) return;
  const ctx = buildCtx({ userId: OWNER_ID, email: env.ALLOWED_EMAIL }, env);
  const leagues = ctx.leagues.filter(l => l.provider === 'espn' && l.season === nfl.season);
  const results = await Promise.allSettled(leagues.map(l => leagueCard(env, ctx, l, { scheduled: true })));
  const failures = results.filter(r => r.status === 'rejected' || r.value.card.error);
  if (failures.length) console.warn('Background refresh failures', failures.length, 'of', leagues.length);
  if (!pushConfig(env)) return;
  const cards = results.flatMap(r => r.status === 'fulfilled' ? [r.value.card] : []);
  try {
    const stats = await env.PUSH!.get(env.PUSH!.idFromName(ctx.scope)).deliver(cards, nfl.week);
    if (stats.removed || stats.skipped) console.warn('Push delivery', stats);
  } catch (err: any) {
    console.warn('Push delivery failed', String(err?.message ?? err));
  }
}
