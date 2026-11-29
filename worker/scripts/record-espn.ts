// Fixture recorder (plan §9). ALWAYS writes raw JSON to <repo>/fixtures-raw/
// (git-ignored as a whole directory). Run `pnpm sanitize:fixtures` afterwards
// to produce committable copies.
//
// Usage:
//   pnpm record:espn <leagueId|all> [scoringPeriodId] [--every <sec>] [--count <n>]
// Examples:
//   pnpm record:espn all                       # every league, current week, once
//   pnpm record:espn 123456 13 --every 180 --count 6   # 6 snapshots, 3 min apart
//
// Reads ESPN_S2, ESPN_SWID and LEAGUE_IDS (or LEAGUES_JSON) from worker/.dev.vars.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { espnHeaders, liveFilter, liveUrl, matchupPeriodFor, settingsUrl, summarizeLeagueSettings } from '../src/adapters/espn';
import { leaguesFromEnv } from '../src/config';
import { fetchJson } from '../src/http';
import { SCOREBOARD_URL } from '../src/nflState';
import { RAW_DIR, readDevVars } from './lib';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const every = Number(flag('every') ?? 0);
const count = Number(flag('count') ?? 1);
const [target, weekArg] = args;
if (!target) {
  console.error('usage: pnpm record:espn <leagueId|all> [scoringPeriodId] [--every <sec>] [--count <n>]');
  process.exit(1);
}

const vars = { ...readDevVars(), ...process.env } as Record<string, string>;
if (!vars.ESPN_S2 || !vars.ESPN_SWID) {
  console.error('ESPN_S2 / ESPN_SWID missing from worker/.dev.vars');
  process.exit(1);
}
const creds = { espnS2: vars.ESPN_S2, swid: vars.ESPN_SWID };
const configured = vars.LEAGUES_JSON || vars.LEAGUE_IDS ? leaguesFromEnv(vars) : [];
const season = Number(vars.SEASON ?? configured[0]?.season ?? new Date().getFullYear());
const leagues =
  target === 'all'
    ? configured
    : [configured.find((l) => l.leagueId === target) ?? { provider: 'espn' as const, leagueId: target, season, myTeamId: '', displayName: target, sortOrder: 0 }];
if (leagues.length === 0) {
  console.error('No leagues: set LEAGUE_IDS in .dev.vars or pass a league ID');
  process.exit(1);
}

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const write = (path: string, data: unknown) => {
  writeFileSync(path, JSON.stringify(data, null, 1));
  return path;
};

async function snapshot(i: number) {
  const ts = stamp();
  for (const league of leagues) {
    const dir = join(RAW_DIR, league.leagueId);
    mkdirSync(dir, { recursive: true });
    const settings = await fetchJson(settingsUrl(league), { headers: espnHeaders(creds), timeoutMs: 15000 });
    const summary = summarizeLeagueSettings(settings.json);
    const week = Number(weekArg ?? summary.currentScoringPeriod);
    const mp = matchupPeriodFor(summary, week);
    // Record the whole matchup period (not just mine) so fixtures cover every team.
    const live = await fetchJson(liveUrl(league, week), {
      headers: { ...espnHeaders(creds), 'X-Fantasy-Filter': liveFilter(mp) },
      timeoutMs: 15000,
    });
    const wdir = join(dir, `w${week}`);
    mkdirSync(wdir, { recursive: true });
    if (i === 0) write(join(wdir, 'settings.json'), settings.json);
    const nflUrl = new URL(SCOREBOARD_URL);
    nflUrl.searchParams.set('week', String(week));
    nflUrl.searchParams.set('seasontype', week > 18 ? '3' : '2');
    const nfl = await fetchJson(nflUrl.toString(), { timeoutMs: 15000 });
    write(join(wdir, `${ts}.live.json`), live.json);
    write(join(wdir, `${ts}.nfl.json`), nfl.json);
    console.log(
      `[${i + 1}/${count}] ${league.leagueId} week ${week} (matchup period ${mp}): live ${live.bytes} B in ${live.upstreamMs} ms, settings ${settings.bytes} B in ${settings.upstreamMs} ms → ${wdir}`,
    );
    if (i === 0) {
      console.log(`    "${summary.leagueName}" · ${summary.scoringLabel} · ${summary.teams.length} teams · regular season ${summary.regularSeasonMatchupPeriods} matchup periods`);
      console.log(`    playoffs: ${summary.playoff.teamCount ?? '?'} teams, ${summary.playoff.rounds.map((r) => `MP${r.matchupPeriodId}=[${r.scoringPeriods.join(',')}]`).join(' ') || 'n/a'}`);
    }
  }
}

for (let i = 0; i < count; i++) {
  try {
    await snapshot(i);
  } catch (err: any) {
    console.error(`snapshot ${i + 1} failed: ${err?.kind ?? ''} ${err?.message ?? err}`);
  }
  if (i < count - 1 && every > 0) await new Promise((r) => setTimeout(r, every * 1000));
}
console.log('\nRaw fixtures are in fixtures-raw/ (git-ignored). Next: pnpm sanitize:fixtures');
