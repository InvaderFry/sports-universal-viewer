// Replay server for `pnpm dev:replay`: a stand-in for ESPN's fantasy API and
// NFL scoreboard that serves a game day recorded with `pnpm record:espn`. A
// virtual clock walks through the recording at any speed. Each request gets
// the newest snapshot at or before the virtual time. Only the data source is
// fake, so the Worker, Durable Objects, feed, rooting and polling all run as
// they would live.
//
//   GET  /espn/seasons/:season/segments/0/leagues/:leagueId?view=mSettings…   settings.json
//   GET  /espn/seasons/:season/segments/0/leagues/:leagueId?scoringPeriodId=…  <stamp>.live.json
//   GET  /nfl/scoreboard[?week=]                                              <stamp>.nfl.json (kickoffs re-timed)
//   GET  /                                                                    control panel (HTML)
//   GET  /control/status                                                      clock as JSON
//   POST /control/play | /control/pause | /control/seek?t= | /control/speed?x=
//
// Pure helpers are exported for worker/test/replay.test.ts.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join } from 'node:path';

// ---------- recording on disk ----------

export interface Frame {
  /** ms epoch the snapshot was taken. */
  at: number;
  stamp: string;
  live: string;
  nfl: string;
}

export interface WeekRec {
  week: number;
  settings: string | null;
  frames: Frame[];
}

export interface LeagueRec {
  /** Folder name: the real league ID (raw) or league-a… (sanitized). */
  folder: string;
  /** The ID requests use: settings.json `id`, else the folder name. */
  leagueId: string;
  season: number | null;
  weeks: Map<number, WeekRec>;
}

export interface Recording {
  dir: string;
  leagues: LeagueRec[];
}

/** `2026-11-29T21-57-47-318Z` (recorder file name) → ms epoch. */
export function stampToMs(stamp: string): number {
  const iso = stamp.replace(/T(\d\d)-(\d\d)-(\d\d)-(\d+)Z$/, 'T$1:$2:$3.$4Z');
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new Error(`bad snapshot stamp: ${stamp}`);
  return ms;
}

export function loadRecording(dir: string): Recording {
  if (!existsSync(dir)) throw new Error(`No recording at ${dir}`);
  const leagues: LeagueRec[] = [];
  for (const folder of readdirSync(dir).sort()) {
    const ldir = join(dir, folder);
    if (!statSync(ldir).isDirectory()) continue;
    const weeks = new Map<number, WeekRec>();
    let leagueId = folder;
    let season: number | null = null;
    for (const w of readdirSync(ldir).filter((d) => /^w\d+$/.test(d))) {
      const wdir = join(ldir, w);
      const files = readdirSync(wdir);
      const settings = files.includes('settings.json') ? join(wdir, 'settings.json') : null;
      if (settings) {
        const s = JSON.parse(readFileSync(settings, 'utf8'));
        if (s.id != null) leagueId = String(s.id);
        if (s.seasonId != null) season = Number(s.seasonId);
      }
      const frames = files
        .filter((f) => f.endsWith('.live.json'))
        .map((f) => f.slice(0, -'.live.json'.length))
        .filter((stamp) => files.includes(`${stamp}.nfl.json`))
        .map((stamp) => ({ at: stampToMs(stamp), stamp, live: join(wdir, `${stamp}.live.json`), nfl: join(wdir, `${stamp}.nfl.json`) }))
        .sort((a, b) => a.at - b.at);
      if (frames.length) weeks.set(Number(w.slice(1)), { week: Number(w.slice(1)), settings, frames });
    }
    // Leagues sanitized in separate runs can share a fake ID: key the later ones by folder.
    if (leagues.some((l) => l.leagueId === leagueId)) leagueId = folder;
    if (weeks.size) leagues.push({ folder, leagueId, season, weeks });
  }
  if (!leagues.length) throw new Error(`No recorded snapshots under ${dir}. Record some with: pnpm record:espn all --every 60 --count 660`);
  return { dir, leagues };
}

export function recordedWeeks(rec: Recording): number[] {
  return [...new Set(rec.leagues.flatMap((l) => [...l.weeks.keys()]))].sort((a, b) => a - b);
}

/** Every snapshot time in a week, across leagues. */
export function timeline(rec: Recording, week: number): number[] {
  return [...new Set(rec.leagues.flatMap((l) => l.weeks.get(week)?.frames.map((f) => f.at) ?? []))].sort((a, b) => a - b);
}

/** Every league's snapshots for a week, oldest first: any of them carries the NFL scoreboard. */
export function scoreboardFrames(rec: Recording, week: number): Frame[] {
  return rec.leagues.flatMap((l) => l.weeks.get(week)?.frames ?? []).sort((a, b) => a.at - b.at);
}

/** Newest frame at or before t (the first frame before the recording starts). */
export function pickFrame(frames: Frame[], t: number): Frame {
  let lo = 0;
  let hi = frames.length - 1;
  if (t < frames[0].at) return frames[0];
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (frames[mid].at <= t) lo = mid;
    else hi = mid - 1;
  }
  return frames[lo];
}

// ---------- virtual clock ----------

export class ReplayClock {
  private anchorReal: number;
  private anchorVirtual: number;
  private now: () => number;
  playing: boolean;
  speed: number;

  constructor(
    readonly start: number,
    readonly end: number,
    opts: { from?: number; speed?: number; playing?: boolean; now?: () => number } = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.speed = opts.speed ?? 1;
    this.playing = opts.playing ?? true;
    this.anchorReal = this.now();
    this.anchorVirtual = this.clamp(opts.from ?? start);
  }

  realNow(): number {
    return this.now();
  }

  private clamp(t: number) {
    return Math.min(this.end, Math.max(this.start, t));
  }

  virtual(): number {
    const v = this.playing ? this.anchorVirtual + (this.now() - this.anchorReal) * this.speed : this.anchorVirtual;
    if (v >= this.end && this.playing) {
      // Reached the end of the recording: hold the last snapshot.
      this.reanchor(this.end);
      this.playing = false;
    }
    return this.clamp(v);
  }

  private reanchor(v: number) {
    this.anchorReal = this.now();
    this.anchorVirtual = this.clamp(v);
  }

  /** At the end, the Play button restarts; startup passes restartAtEnd: false to stay put (`--from end`). */
  play({ restartAtEnd = true }: { restartAtEnd?: boolean } = {}) {
    const v = this.virtual();
    this.reanchor(v >= this.end && restartAtEnd ? this.start : v);
    this.playing = true;
  }

  pause() {
    this.reanchor(this.virtual());
    this.playing = false;
  }

  seek(t: number) {
    this.reanchor(t);
  }

  setSpeed(x: number) {
    this.reanchor(this.virtual());
    this.speed = x;
  }

  /**
   * Real time at which a recorded instant happens on this replay: used to
   * re-time kickoffs so "next kickoff" (and the Worker's TTL and the app's
   * poll timing) line up with the replay instead of the recording date.
   */
  realTimeOf(recorded: number, realNow = this.now(), virtualNow = this.virtual()): number {
    return realNow + (recorded - virtualNow) / this.speed;
  }
}

// ---------- time parsing (US Eastern, the NFL's clock) ----------

const ET = 'America/New_York';

function etOffsetMs(utcMs: number): number {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: ET, timeZoneName: 'shortOffset' })
    .formatToParts(new Date(utcMs))
    .find((p) => p.type === 'timeZoneName')?.value ?? 'GMT-5';
  const m = name.match(/GMT([+-])(\d+)(?::(\d+))?/);
  if (!m) return -5 * 3600_000;
  return (m[1] === '-' ? -1 : 1) * (Number(m[2]) * 3600_000 + Number(m[3] ?? 0) * 60_000);
}

/** ET calendar date (y, m, d) of an instant. */
function etDate(utcMs: number): [number, number, number] {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: ET, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(utcMs));
  const [y, m, d] = parts.split('-').map(Number);
  return [y, m, d];
}

export function formatEt(utcMs: number): string {
  return new Intl.DateTimeFormat('en-US', { timeZone: ET, weekday: 'short', hour: 'numeric', minute: '2-digit', second: '2-digit' }).format(new Date(utcMs)) + ' ET';
}

/**
 * Seek targets: `start`, `end`, an ISO time, `+15m` / `-90s` / `+1h` (relative
 * to `current`), or a US Eastern wall time `13:00` / `4:25pm` / `sun 20:20` on
 * the recording's days (the first match at or after the recording start).
 */
export function parseSeek(input: string, ctx: { start: number; end: number; current: number }): number {
  const s = input.trim().toLowerCase();
  if (s === 'start') return ctx.start;
  if (s === 'end') return ctx.end;
  const rel = s.match(/^([+-])(\d+(?:\.\d+)?)\s*(s|m|h)?$/);
  if (rel) {
    const unit = { s: 1000, m: 60_000, h: 3600_000 }[(rel[3] ?? 'm') as 's' | 'm' | 'h'];
    return ctx.current + (rel[1] === '-' ? -1 : 1) * Number(rel[2]) * unit;
  }
  const wall = s.match(/^(?:(sun|mon|tue|wed|thu|fri|sat)[a-z]*\s+)?(\d{1,2})(?::(\d\d))?\s*(am|pm)?$/);
  if (wall) {
    let h = Number(wall[2]);
    const min = Number(wall[3] ?? 0);
    if (wall[4] === 'pm' && h < 12) h += 12;
    if (wall[4] === 'am' && h === 12) h = 0;
    const days = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
    // Walk ET days from the recording's first day; take the first match that
    // isn't long before the recording (13:00 still works if it began at 13:02).
    for (let i = 0; i < 8; i++) {
      const [y, m, d] = etDate(ctx.start + i * 86_400_000);
      const guess = Date.UTC(y, m - 1, d, h, min);
      const t = guess - etOffsetMs(guess);
      const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      if (wall[1] && days[dow] !== wall[1]) continue;
      if (t >= ctx.start - 6 * 3600_000) return t;
    }
    throw new Error(`no ${input} in the recording`);
  }
  const iso = Date.parse(input);
  if (Number.isFinite(iso)) return iso;
  throw new Error(`can't read time "${input}" (try 13:00, 4:25pm, +30m, start, or an ISO time)`);
}

/** Polls a URL until it answers with any HTTP status (true) or the time runs out (false). */
export async function waitUntilReady(url: string, opts: { timeoutMs?: number; intervalMs?: number } = {}): Promise<boolean> {
  const deadline = Date.now() + (opts.timeoutMs ?? 120_000);
  while (Date.now() < deadline) {
    try {
      await fetch(url, { signal: AbortSignal.timeout(2000) });
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, opts.intervalMs ?? 500));
    }
  }
  return false;
}

// ---------- response shaping ----------

/** Re-time kickoffs (the fields parseScoreboard reads) onto the replay's real-time axis. */
export function retimeScoreboard(raw: any, toReal: (recorded: number) => number): any {
  const shift = (d: unknown) => {
    const ms = typeof d === 'string' ? Date.parse(d) : NaN;
    return Number.isFinite(ms) ? new Date(toReal(ms)).toISOString() : d;
  };
  return {
    ...raw,
    events: (raw.events ?? []).map((e: any) => ({
      ...e,
      ...(e.date ? { date: shift(e.date) } : {}),
      competitions: (e.competitions ?? []).map((c: any) => ({ ...c, ...(c.date ? { date: shift(c.date) } : {}) })),
    })),
  };
}

/** Apply ESPN's X-Fantasy-Filter (schedule by matchup period and team), as the real API does. */
export function applyFantasyFilter(live: any, header: string | undefined): any {
  if (!header || !Array.isArray(live?.schedule)) return live;
  let f: any;
  try {
    f = JSON.parse(header);
  } catch {
    return live;
  }
  const periods: number[] | undefined = f?.schedule?.filterMatchupPeriodIds?.value;
  const teams: number[] | undefined = f?.schedule?.filterTeamIds?.value;
  const schedule = live.schedule.filter((m: any) =>
    (!periods || periods.includes(m.matchupPeriodId))
    && (!teams || teams.includes(m.home?.teamId) || teams.includes(m.away?.teamId)));
  return { ...live, schedule };
}

/** Settings as of the replayed week, so the Worker treats it as the current week. */
export function settingsForWeek(raw: any, week: number): any {
  return { ...raw, scoringPeriodId: week, status: { ...raw.status, latestScoringPeriod: week } };
}

// ---------- server ----------

export interface ReplayOptions {
  recording: Recording;
  week: number;
  speed?: number;
  from?: number;
  playing?: boolean;
  now?: () => number;
}

export interface ReplayState {
  history?: import('./replay-history').ReplayHistory;
  clock: ReplayClock;
  week: number;
  frames: number[];
  rec: Recording;
}

export function replayState(opts: ReplayOptions): ReplayState {
  const frames = timeline(opts.recording, opts.week);
  if (!frames.length) throw new Error(`No snapshots for week ${opts.week}. Recorded weeks: ${recordedWeeks(opts.recording).join(', ')}`);
  const clock = new ReplayClock(frames[0], frames[frames.length - 1], { from: opts.from, speed: opts.speed, playing: opts.playing, now: opts.now });
  return { clock, week: opts.week, frames, rec: opts.recording };
}

export function statusOf(state: ReplayState) {
  const v = state.clock.virtual();
  const idx = state.frames.findLastIndex((t) => t <= v);
  return {
    virtualTime: new Date(v).toISOString(),
    virtualTimeEt: formatEt(v),
    speed: state.clock.speed,
    playing: state.clock.playing,
    week: state.week,
    start: new Date(state.clock.start).toISOString(),
    end: new Date(state.clock.end).toISOString(),
    snapshot: Math.max(0, idx) + 1,
    snapshots: state.frames.length,
    leagues: state.rec.leagues.map((l) => ({ leagueId: l.leagueId, folder: l.folder, weeks: [...l.weeks.keys()] })),
  };
}

// Parsed JSON for the last few files (a snapshot is ~0.5 MB; a game day is hundreds).
const cache = new Map<string, any>();
function readJson(path: string): any {
  let v = cache.get(path);
  if (v === undefined) {
    v = JSON.parse(readFileSync(path, 'utf8'));
    cache.set(path, v);
    if (cache.size > 24) cache.delete(cache.keys().next().value!);
  }
  return v;
}

type Handled = { status: number; body: unknown; type?: string };

/** Routes one request (no I/O beyond reading the recording): easy to test. */
export function handle(state: ReplayState, method: string, url: URL, headers: Record<string, string | undefined>): Handled {
  const { clock, rec } = state;
  const path = url.pathname.replace(/\/+$/, '') || '/';

  const league = path.match(/^\/espn\/seasons\/(\d+)\/segments\/0\/leagues\/([^/]+)$/);
  if (league) {
    const l = rec.leagues.find((x) => x.leagueId === league[2] || x.folder === league[2]);
    if (!l) return { status: 404, body: { messages: [`league ${league[2]} is not in the recording`] } };
    const views = url.searchParams.getAll('view');
    if (views.includes('mSettings')) {
      const settingsPath = l.weeks.get(state.week)?.settings ?? [...l.weeks.values()].find((w) => w.settings)?.settings;
      if (!settingsPath) return { status: 404, body: { messages: ['no settings.json recorded'] } };
      return { status: 200, body: settingsForWeek(readJson(settingsPath), state.week) };
    }
    const week = Number(url.searchParams.get('scoringPeriodId') ?? state.week);
    const wk = l.weeks.get(week);
    if (!wk) return { status: 404, body: { messages: [`week ${week} is not in the recording`] } };
    // The replayed week follows the clock; other recorded weeks show their final snapshot.
    const frame = week === state.week ? pickFrame(wk.frames, clock.virtual()) : wk.frames[wk.frames.length - 1];
    return { status: 200, body: applyFantasyFilter(readJson(frame.live), headers['x-fantasy-filter']) };
  }

  if (path === '/nfl/scoreboard') {
    const week = Number(url.searchParams.get('week') ?? state.week);
    // Across leagues: one league may have been recorded longer (e.g. into Monday night).
    const frames = scoreboardFrames(rec, week);
    if (!frames.length) return { status: 404, body: { error: `week ${week} is not in the recording` } };
    if (week !== state.week) return { status: 200, body: readJson(frames[frames.length - 1].nfl) };
    const realNow = clock.realNow();
    const v = clock.virtual();
    const raw = readJson(pickFrame(frames, v).nfl);
    return { status: 200, body: retimeScoreboard(raw, (t) => clock.realTimeOf(t, realNow, v)) };
  }

  if (path === '/control/dashboard') {
    const status = statusOf(state);
    return { status: 200, body: { ...status, history: state.history?.at(Date.parse(status.virtualTime)) } };
  }
  if (path === '/control/status') return { status: 200, body: statusOf(state) };
  const control = path.match(/^\/control\/(play|pause|seek|speed)$/);
  if (control) {
    if (method !== 'POST' && method !== 'GET') return { status: 405, body: { error: 'use POST' } };
    try {
      if (control[1] === 'play') clock.play();
      if (control[1] === 'pause') clock.pause();
      if (control[1] === 'seek') {
        const t = url.searchParams.get('t') ?? '';
        const current = clock.virtual();
        if (t === 'next' || t === 'previous') {
          const jumps = [...(state.history?.jumps ?? [])].sort((a, b) => a - b);
          const at = t === 'next' ? jumps.find(v => v > current) : jumps.findLast(v => v < current);
          if (at === undefined) throw new Error('No more recorded big plays in that direction');
          clock.pause();
          clock.seek(at);
        } else clock.seek(parseSeek(t, { start: clock.start, end: clock.end, current }));
      }
      if (control[1] === 'speed') {
        const x = Number(url.searchParams.get('x'));
        if (!(x > 0 && x <= 600)) throw new Error('speed must be between 0 and 600');
        clock.setSpeed(x);
      }
    } catch (err: any) {
      return { status: 400, body: { error: String(err?.message ?? err) } };
    }
    return { status: 200, body: statusOf(state) };
  }

  if (path === '/') return { status: 200, body: CONTROL_PAGE, type: 'text/html; charset=utf-8' };
  return { status: 404, body: { error: 'not found' } };
}

export function createReplayServer(state: ReplayState): Server {
  return createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    let out: Handled;
    try {
      out = handle(state, req.method ?? 'GET', url, req.headers as Record<string, string | undefined>);
    } catch (err: any) {
      out = { status: 500, body: { error: String(err?.message ?? err) } };
    }
    const body = typeof out.body === 'string' ? out.body : JSON.stringify(out.body);
    res.writeHead(out.status, { 'Content-Type': out.type ?? 'application/json', 'Cache-Control': 'no-store' });
    res.end(body);
  });
}

const CONTROL_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Replay controls</title>
<style>
  body { font: 15px/1.4 system-ui, sans-serif; margin: 0; padding: 16px; background: #111; color: #eee; }
  h1 { font-size: 16px; margin: 0 0 12px; } .muted { color: #999; }
  .time { font-size: 28px; font-variant-numeric: tabular-nums; margin: 4px 0 12px; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; margin: 10px 0; align-items: center; }
  button, input { font: inherit; padding: 6px 12px; border-radius: 8px; border: 1px solid #444; background: #222; color: #eee; }
  button.on { background: #2b5fd9; border-color: #2b5fd9; }
  input[type=range] { width: 100%; padding: 0; }
  a { color: #8ab4ff; }
</style></head>
<body>
<h1>Replay · week <span id="week"></span> <span class="muted" id="snap"></span></h1>
<div class="time" id="time">…</div>
<input type="range" id="slider" min="0" max="1000" value="0" aria-label="Recording position">
<div class="row muted"><span id="start"></span><span style="flex:1"></span><span id="end"></span></div>
<div class="row"><button id="play">▶ Play</button><button id="pause">❚❚ Pause</button>
  <button data-seek="-10m">−10m</button><button data-seek="-1m">−1m</button><button data-seek="+1m">+1m</button><button data-seek="+10m">+10m</button></div>
<div class="row"><span class="muted">Speed</span>${[1, 2, 5, 10, 30, 60].map((x) => `<button data-speed="${x}">${x}×</button>`).join('')}</div>
<div class="row"><span class="muted">Jump to</span><button data-seek="start">Start</button><button data-seek="13:00">1:00 pm</button><button data-seek="16:05">4:05 pm</button><button data-seek="16:25">4:25 pm</button><button data-seek="20:20">8:20 pm</button><button data-seek="end">End</button>
  <button data-seek="previous">Previous big play</button><button data-seek="next">Next big play</button>
  <form id="f"><input id="t" placeholder="e.g. 2:30pm, +45m" size="14"> <button>Go</button></form></div>
<p class="muted">The app (<a href="http://localhost:8787" target="_blank">localhost:8787</a>) picks up a change within a few seconds. Seeking rebuilds Plays and Recap. Big play jumps pause at a recorded starter change of at least 3 points.</p>
<script>
let s, dragging = false;
const $ = (id) => document.getElementById(id);
const fmt = (iso) => new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' }) + ' ET';
async function call(path) { const r = await fetch(path, { method: 'POST' }); const j = await r.json(); if (!r.ok) alert(j.error); else show(j); }
function show(j) {
  s = j; $('week').textContent = j.week; $('time').textContent = j.virtualTimeEt; $('snap').textContent = '(snapshot ' + j.snapshot + ' of ' + j.snapshots + ')';
  $('start').textContent = fmt(j.start); $('end').textContent = fmt(j.end);
  const a = Date.parse(j.start), b = Date.parse(j.end), v = Date.parse(j.virtualTime);
  if (!dragging) $('slider').value = b > a ? Math.round((v - a) / (b - a) * 1000) : 0;
  $('play').classList.toggle('on', j.playing); $('pause').classList.toggle('on', !j.playing);
  document.querySelectorAll('[data-speed]').forEach((el) => el.classList.toggle('on', Number(el.dataset.speed) === j.speed));
}
async function poll() { try { show(await (await fetch('/control/status')).json()); } catch {} }
$('play').onclick = () => call('/control/play'); $('pause').onclick = () => call('/control/pause');
document.querySelectorAll('[data-seek]').forEach((el) => el.onclick = () => call('/control/seek?t=' + encodeURIComponent(el.dataset.seek)));
document.querySelectorAll('[data-speed]').forEach((el) => el.onclick = () => call('/control/speed?x=' + el.dataset.speed));
$('f').onsubmit = (e) => { e.preventDefault(); call('/control/seek?t=' + encodeURIComponent($('t').value)); };
$('slider').oninput = () => { dragging = true; };
$('slider').onchange = () => { dragging = false; const a = Date.parse(s.start), b = Date.parse(s.end); call('/control/seek?t=' + new Date(a + (b - a) * $('slider').value / 1000).toISOString()); };
poll(); setInterval(poll, 1000);
</script></body></html>`;
