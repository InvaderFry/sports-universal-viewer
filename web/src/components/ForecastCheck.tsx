import { useState } from 'react';
import { STAGES, calibrationReport, resolvedSamples, scoredForecasts, type CalibrationExport, type ScoredForecast } from '../../../worker/src/calibration';
import { forecast } from '../forecast';
import type { Estimate, LeagueCard } from '../types';

async function fetchCalibration(): Promise<CalibrationExport> {
  const res = await fetch('/api/calibration', { credentials: 'same-origin', cache: 'no-store', redirect: 'manual' });
  if (!res.ok) throw new Error(res.type === 'opaqueredirect' ? 'Log in again to load saved forecasts.' : `Server error ${res.status}`);
  return res.json();
}

/** The same Web Worker the dashboard uses; falls back to this thread if workers are blocked. */
async function estimates(cards: LeagueCard[]): Promise<(Estimate | undefined)[]> {
  try {
    const worker = new Worker(new URL('../forecast.worker.ts', import.meta.url), { type: 'module' });
    try {
      return await new Promise((resolve, reject) => {
        worker.onerror = reject;
        worker.onmessageerror = reject;
        worker.onmessage = e => resolve(e.data);
        worker.postMessage(cards);
      });
    } finally { worker.terminate(); }
  } catch {
    return cards.map(forecast);
  }
}

const brier = (n: number | null) => n === null ? '–' : n.toFixed(3);
const pct = (n: number | null) => n === null ? '–' : Math.round(n * 100) + '%';

function matchupHistory(leagues: CalibrationExport['leagues'], chances: Map<LeagueCard['matchup'], number | undefined>) {
  return leagues.flatMap(l => l.records.map(record => {
    const margin = record.final && Math.round(record.final.margin * 100);
    const result = margin === undefined ? 'Awaiting final' : margin === 0 ? 'Tied'
      : (margin > 0 ? 'Won by ' : 'Lost by ') + (Math.abs(margin) / 100).toFixed(2);
    const stages = STAGES.flatMap(stage => {
      const sample = record.samples.find(s => s.stage === stage.id);
      if (!sample) return [];
      const win = chances.get(sample.matchup);
      return [{ label: stage.label, value: !record.final ? 'Saved' : win === undefined ? 'No estimate' : pct(win) }];
    });
    return {
      id: l.leagueId + '-' + record.season + '-' + record.matchupPeriodId,
      league: l.leagueName, season: record.season, period: record.matchupPeriodId,
      pending: !record.final, result, stages,
    };
  })).sort((a, b) => b.season - a.season || b.period - a.period);
}

function MatchupHistory({ games }: { games: ReturnType<typeof matchupHistory> }) {
  const pending = games.filter(g => g.pending).length;
  const finished = games.filter(g => !g.pending && g.stages.length).length;
  const missing = games.length - pending - finished;
  return <details className="forecast-history">
    <summary>Saved matchups · {games.length}</summary>
    <p className="muted">{finished} final{finished === 1 ? '' : 's'} with snapshots · {pending} awaiting final · {missing} final{missing === 1 ? '' : 's'} without snapshots</p>
    <p className="muted">Win chances use the current model on saved snapshots. Ties count as losses for scoring.</p>
    {games.map(g => <section key={g.id}>
      <strong>{g.league} · {g.season} · Matchup {g.period}</strong>
      <div>{g.result}</div>
      {g.stages.length ? g.stages.map(s => <div className="metric" key={s.label}>
        <span>{s.label}</span><b>{s.value}</b>
      </div>) : <span className="muted">No snapshots saved</span>}
    </section>)}
  </details>;
}

/**
 * Scores the experimental win chances on finished matchups, using snapshots the
 * league objects saved during live weeks. Runs only when asked.
 */
export function ForecastCheck({ league }: { league: string }) {
  const [state, setState] = useState<{ loading?: boolean; error?: string; rows?: ScoredForecast[]; games?: ReturnType<typeof matchupHistory>; skipped?: number; unavailable?: string[] }>({});
  const [stage, setStage] = useState('');
  async function run() {
    setStage('');
    setState({ loading: true });
    try {
      const data = await fetchCalibration();
      const selected = data.leagues.filter(l => !league || l.leagueId === league);
      const unavailable = selected.filter(l => l.error !== undefined).map(l => l.leagueName);
      if (unavailable.length && unavailable.length === selected.length) {
        setState({ error: 'Could not load forecasts for ' + unavailable.join(', ') + '. Try again.' });
        return;
      }
      const leagues = selected.filter(l => l.error === undefined);
      const samples = resolvedSamples({ ...data, leagues });
      const wins = samples.length ? (await estimates(samples.map(s => s.card))).map(e => e?.win) : [];
      // resolvedSamples reuses each snapshot's matchup object, including across leagues with matching period IDs.
      const games = matchupHistory(leagues, new Map(samples.map((s, i) => [s.card.matchup, wins[i]])));
      const rows = scoredForecasts(samples, wins);
      setState({ unavailable, rows, games, skipped: samples.length - rows.length });
    } catch (e) {
      setState({ error: e instanceof Error ? e.message : 'Could not load saved forecasts.' });
    }
  }
  const r = state.rows && calibrationReport(state.rows);
  const stages = r?.stages.filter(s => s.count) ?? [];
  const bands = stage && state.rows
    ? calibrationReport(state.rows.filter(row => row.stage === stage)).bands
    : r?.bands ?? [];
  return <article className="game-day-card forecast-check">
    <h2>Forecast check</h2>
    <p className="muted">Scores the experimental win chances on finished matchups. Snapshots are saved before kickoff and at about 25%, 50% and 75% of starter game time during live weeks. Lower Brier scores are better; always guessing 50% scores 0.250. The baseline turns ESPN's projected margin into a chance.</p>
    <button className="btn" disabled={state.loading} onClick={run}>{state.loading ? 'Checking…' : r ? 'Check again' : 'Check forecasts'}</button>
    {state.error && <p role="alert">{state.error}</p>}
    {!!state.unavailable?.length && <p role="status">Partial results. Forecasts unavailable for {state.unavailable.join(', ')}.</p>}
    {!!state.skipped && <p className="muted">{state.skipped} snapshot{state.skipped === 1 ? '' : 's'} had no usable estimate.</p>}
    {r && !r.count && !state.skipped && <p className="muted">{state.games?.length ? 'No forecasts to score yet. See saved matchups for details.' : 'No finished matchups with saved snapshots yet. Snapshots start with the next live week.'}</p>}
    {r && r.count > 0 && <>
      <div className="metric"><span>Forecasts scored</span><b>{r.count}</b></div>
      <div className="metric"><span>Brier · model / baseline</span><b>{brier(r.brier)} / {brier(r.baselineBrier)}</b></div>
      <h3>By stage</h3>
      {stages.map(s => <div key={s.stage} className="metric">
        <span>{s.label} · {s.count}</span><b>{brier(s.brier)} / {brier(s.baselineBrier)}</b>
      </div>)}
      <h3>Predicted vs. actual</h3>
      {stages.length > 1 && <label>Forecast stage <select className="week-select" value={stage} onChange={e => setStage(e.target.value)}>
        <option value="">All stages</option>
        {stages.map(s => <option key={s.stage} value={s.stage}>{s.label}</option>)}
      </select></label>}
      {bands.filter(b => b.count).map(b => <div key={b.from} className="metric">
        <span>{Math.round(b.from * 100)}–{Math.round(b.to * 100)}% · {b.count}<br />Predicted {pct(b.predicted)}</span><b>won {pct(b.observed)}</b>
      </div>)}
      <p className="muted">Compare the average prediction with the win rate in each band. Each matchup can contribute one forecast per stage. Small samples vary a lot.</p>
    </>}
    {!!state.games?.length && <MatchupHistory games={state.games} />}
  </article>;
}
