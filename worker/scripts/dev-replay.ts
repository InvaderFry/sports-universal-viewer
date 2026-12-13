// `pnpm dev:replay`: run the app locally against a recorded game day.
//
// Starts the replay server (scripts/replay-server.ts) and `wrangler dev`
// pointed at it, with its own Durable Object storage so the replay starts
// clean and never mixes with your normal `pnpm dev` data.
//
// Usage:
//   pnpm dev:replay [--week 14] [--speed 10] [--from 13:00] [--paused]
//                   [--fixtures raw|sanitized] [--team <id>] [--keep-state]
//
//   --fixtures raw        fixtures-raw/espn (your real leagues; the default when it exists)
//   --fixtures sanitized  worker/test/fixtures/espn (anonymized, safe to show anyone)
//   --week                recorded week to replay (default: the latest)
//   --speed               1 = real time, 10 = a Sunday in about an hour (default 1)
//   --from                where to start: 13:00, 4:25pm, +30m, an ISO time (default: first snapshot)
//   --team                sanitized only: which team is "you" in every league (default: team 1)
//   --keep-state          keep the last run's Durable Object storage (feed, recaps)
//
// Controls: http://localhost:8790 (or POST /control/play|pause|seek?t=|speed?x=).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseLeagues, parseLeagueIds } from '../src/config';
import { indexRecording } from './replay-history';
import { createReplayServer, loadRecording, waitUntilReady, parseSeek, recordedWeeks, replayState, statusOf, timeline } from './replay-server';
import { RAW_DIR, SANITIZED_DIR, WORKER_DIR, readDevVars } from './lib';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(`--${name}`);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const has = (name: string) => {
  const i = args.indexOf(`--${name}`);
  if (i >= 0) args.splice(i, 1);
  return i >= 0;
};

const paused = has('paused');
const keepState = has('keep-state');
const fixtures = flag('fixtures') ?? (existsSync(RAW_DIR) ? 'raw' : 'sanitized');
const speed = Number(flag('speed') ?? 1);
const from = flag('from');
const weekArg = flag('week');
const team = flag('team') ?? '1';
const port = Number(flag('port') ?? 8790);
const appPort = Number(flag('app-port') ?? 8787);
if (args.length) {
  console.error(`Unknown argument(s): ${args.join(' ')}\nSee the usage notes at the top of worker/scripts/dev-replay.ts`);
  process.exit(1);
}
if (fixtures !== 'raw' && fixtures !== 'sanitized') {
  console.error('--fixtures must be raw or sanitized');
  process.exit(1);
}
if (!(speed > 0)) {
  console.error('--speed must be a positive number');
  process.exit(1);
}

const dir = fixtures === 'raw' ? RAW_DIR : SANITIZED_DIR;
const recording = loadRecording(dir);
const weeks = recordedWeeks(recording);
const week = Number(weekArg ?? weeks[weeks.length - 1]);
const frames = timeline(recording, week);
if (!frames.length) {
  console.error(`Week ${week} isn't recorded. Recorded weeks: ${weeks.join(', ')}`);
  process.exit(1);
}
const start = frames[0];
const end = frames[frames.length - 1];
const fromMs = from ? parseSeek(from, { start, end, current: start }) : undefined;
// Held until the Worker answers (below): at 60×, a few seconds of startup would skip minutes.
const state = replayState({ recording, week, speed, ...(fromMs !== undefined ? { from: fromMs } : {}), playing: false });

// ---- the Worker's settings for this run ----
const replayUrl = `http://127.0.0.1:${port}`;
const vars: Record<string, string> = {};
if (fixtures === 'raw') {
  const dev = readDevVars();
  if (!dev.LEAGUES_JSON && !dev.LEAGUE_IDS) {
    console.error('worker/.dev.vars has no LEAGUE_IDS or LEAGUES_JSON. Use --fixtures sanitized, or set up .dev.vars (docs/SETUP.md §5).');
    process.exit(1);
  }
  for (const k of ['LEAGUES_JSON', 'LEAGUE_IDS', 'SEASON', 'ESPN_SWID', 'ALLOWED_EMAIL'] as const) if (dev[k]) vars[k] = dev[k];
  if (!dev.LEAGUES_JSON && !dev.SEASON) {
    // LEAGUE_IDS takes today's season; replay the recording's instead.
    const season = recording.leagues.find((l) => l.season)?.season;
    if (season) vars.SEASON = String(season);
  }
  const configured = (dev.LEAGUES_JSON ? JSON.parse(dev.LEAGUES_JSON).map((l: any) => String(l.leagueId)) : dev.LEAGUE_IDS.split(/[\s,;]+/).filter(Boolean)) as string[];
  const missing = configured.filter((id) => !recording.leagues.some((l) => l.leagueId === id));
  if (missing.length) console.warn(`⚠ Not in the recording (these cards will show an error): ${missing.join(', ')}`);
} else {
  vars.LEAGUES_JSON = JSON.stringify(recording.leagues.map((l, i) => ({
    provider: 'espn', leagueId: l.leagueId, season: l.season ?? Number(new Date(start).getUTCFullYear()),
    myTeamId: team, displayName: `League ${String.fromCharCode(65 + i)}`, sortOrder: i + 1,
  })));
  vars.ESPN_SWID = '{00000000-0000-4000-8000-000000000000}';
}
// The replay server ignores cookies: never hand real ones to this run.
vars.ESPN_S2 = 'replay';
vars.ESPN_SWID ??= '{00000000-0000-4000-8000-000000000000}';
vars.ENV = 'dev';
vars.REPLAY_URL = replayUrl;
vars.REPLAY_TTL_S = '3';
vars.REPLAY_WEEK = String(week);

const runDir = join(WORKER_DIR, '.wrangler', 'replay'); // .wrangler/ is git-ignored
const stateDir = join(runDir, 'state');
if (!keepState) rmSync(stateDir, { recursive: true, force: true });
mkdirSync(runDir, { recursive: true });
const envFile = join(runDir, 'replay.env');
const quote = (v: string) => (v.includes("'") ? JSON.stringify(v) : `'${v}'`);
writeFileSync(envFile, Object.entries(vars).map(([k, v]) => `${k}=${quote(v)}`).join('\n') + '\n', { mode: 0o600 });

// ---- go ----
state.history = indexRecording(state, vars.LEAGUES_JSON ? parseLeagues(vars.LEAGUES_JSON)
  : parseLeagueIds(vars.LEAGUE_IDS, Number(vars.SEASON)), vars.ESPN_SWID);
const server = createReplayServer(state);
server.listen(port, '127.0.0.1', () => {
  const s = statusOf(state);
  console.log(`\nReplaying week ${week} from ${fixtures === 'raw' ? 'fixtures-raw (your real leagues)' : 'sanitized fixtures'}: ${frames.length} snapshots, ${s.leagues.length} league(s)`);
  console.log(`  ${new Date(start).toISOString()} → ${new Date(end).toISOString()}, starting at ${s.virtualTimeEt}, ${speed}×${paused ? ', paused' : ' once the Worker is ready'}`);
  console.log(`  Controls: http://localhost:${port}`);
  console.log(`  App:      http://localhost:${appPort}  (after wrangler says Ready)\n`);
});

const gen = spawnSync('pnpm', ['exec', 'tsx', 'scripts/gen-static.ts'], { cwd: WORKER_DIR, stdio: 'inherit' });
if (gen.status !== 0) process.exit(gen.status ?? 1);
if (!readFileSync(join(WORKER_DIR, 'src', 'static.gen.ts'), 'utf8').includes('BUILT = true')) {
  console.warn('⚠ The web app isn\'t built, so only /api works. Run `pnpm build` first (or use `pnpm dev:web` on :5173).');
}

const wrangler = spawn('pnpm', ['exec', 'wrangler', 'dev', '--port', String(appPort), '--env-file', envFile, '--persist-to', stateDir], {
  cwd: WORKER_DIR,
  stdio: 'inherit',
});
if (!paused) {
  waitUntilReady(`http://127.0.0.1:${appPort}/api/health`).then((ready) => {
    if (!ready) console.warn('⚠ The Worker didn\'t answer within 2 minutes; starting the replay clock anyway.');
    state.clock.play({ restartAtEnd: false });
    const s = statusOf(state);
    console.log(s.playing
      ? `\n▶ Replay clock running from ${s.virtualTimeEt} at ${speed}×\n`
      : `\n■ Holding at the last snapshot (${s.virtualTimeEt}). Play in the controls starts over.\n`);
  });
}
const stop = () => {
  wrangler.kill('SIGINT');
  server.close();
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
wrangler.on('exit', (code) => {
  server.close();
  process.exit(code ?? 0);
});
