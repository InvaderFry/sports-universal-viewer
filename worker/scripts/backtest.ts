// Offline only. Keep a single forecast per matchup so longer recordings
// don't get more weight. Never use an unfinished last frame as the label.
//
// `--from <file>` scores a saved `GET /api/calibration` response instead of a
// recording: one forecast per saved stage, reported by stage and band.
import { readFileSync } from 'node:fs';
import { forecast } from '../../web/src/forecast';
import { calibrationReport, resolvedSamples, scoredForecasts, type CalibrationExport } from '../src/calibration';
import { loadRecording, recordedWeeks, replayState } from './replay-server';
import { indexRecording } from './replay-history';
import { RAW_DIR, SANITIZED_DIR, readDevVars } from './lib';
import { parseLeagues, parseLeagueIds } from '../src/config';

const fromIndex = process.argv.indexOf('--from');
if (fromIndex !== -1) {
  const file = process.argv[fromIndex + 1];
  if (!file) throw new Error('Usage: backtest.ts --from calibration.json');
  const data = JSON.parse(readFileSync(file, 'utf8')) as CalibrationExport;
  const samples = resolvedSamples(data);
  const report = calibrationReport(scoredForecasts(samples, samples.map(s => forecast(s.card)?.win)));
  console.log(JSON.stringify({ resolvedSamples: samples.length, ...report }, null, 2));
  process.exit(0);
}

const raw = process.argv.includes('--raw');
const recording = loadRecording(raw ? RAW_DIR : SANITIZED_DIR);
const vars = raw ? readDevVars() : {};
const leagues = vars.LEAGUES_JSON ? parseLeagues(vars.LEAGUES_JSON)
  : raw ? parseLeagueIds(vars.LEAGUE_IDS ?? '')
  : recording.leagues.map((l, i) => ({ provider: 'espn' as const, leagueId: l.leagueId,
      season: l.season ?? 0, myTeamId: '1', displayName: l.folder, sortOrder: i }));
const errors: number[] = [];
let frames = 0, forecasts = 0;
for (const week of recordedWeeks(recording)) {
  const predictions = new Map<string, number>();
  const outcomes = new Map<string, number>();
  indexRecording(replayState({ recording, week }), leagues, vars.ESPN_SWID, (league, m) => {
    frames++;
    if (!m.opponent) return;
    const id = JSON.stringify([league.leagueId, m.matchupPeriodId, m.me.teamId, m.opponent.teamId]);
    if (m.status === 'final' && !m.nflStatusStale) {
      outcomes.set(id, Number(m.margin > 0));
      return;
    }
    outcomes.delete(id);
    if (predictions.has(id)) return;
    const estimate = forecast({ ...league, leagueName: league.displayName, matchup: m, stale: false,
      lastSuccessAt: null, error: null, failCount: 0, nextRetryAt: null });
    if (estimate) predictions.set(id, estimate.win);
  });
  forecasts += predictions.size;
  for (const [id, p] of predictions) {
    const actual = outcomes.get(id);
    if (actual !== undefined) errors.push((p - actual) ** 2);
  }
}
console.log({ frames, forecasts, resolved: errors.length,
  brier: errors.length ? errors.reduce((s, e) => s + e, 0) / errors.length : null });
