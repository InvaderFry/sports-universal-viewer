// Offline only. Keep a single forecast per matchup so longer recordings
// don't get more weight. Never use an unfinished last frame as the label.
import { forecast } from '../../web/src/forecast';
import { loadRecording, recordedWeeks, replayState } from './replay-server';
import { indexRecording } from './replay-history';
import { RAW_DIR, SANITIZED_DIR, readDevVars } from './lib';
import { parseLeagues, parseLeagueIds } from '../src/config';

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
