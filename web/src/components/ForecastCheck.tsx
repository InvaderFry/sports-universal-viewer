import { useState } from 'react';
import { calibrationReport, resolvedSamples, scoredForecasts, type CalibrationExport, type CalibrationReport } from '../../../worker/src/calibration';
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

/**
 * Scores the experimental win chances on finished matchups, using snapshots the
 * league objects saved during live weeks. Runs only when asked.
 */
export function ForecastCheck({ league }: { league: string }) {
  const [state, setState] = useState<{ loading?: boolean; error?: string; report?: CalibrationReport; skipped?: number }>({});
  async function run() {
    setState({ loading: true });
    try {
      const samples = resolvedSamples(await fetchCalibration(), league || undefined);
      const wins = (await estimates(samples.map(s => s.card))).map(e => e?.win);
      const rows = scoredForecasts(samples, wins);
      setState({ report: calibrationReport(rows), skipped: samples.length - rows.length });
    } catch (e) {
      setState({ error: e instanceof Error ? e.message : 'Could not load saved forecasts.' });
    }
  }
  const r = state.report;
  return <article className="game-day-card forecast-check">
    <h2>Forecast check</h2>
    <p className="muted">Scores the experimental win chances on finished matchups. Snapshots are saved before kickoff and at about 25%, 50% and 75% of starter game time during live weeks. Lower Brier scores are better; always guessing 50% scores 0.250. The baseline turns ESPN's projected margin into a chance.</p>
    <button className="btn" disabled={state.loading} onClick={run}>{state.loading ? 'Checking…' : r ? 'Check again' : 'Check forecasts'}</button>
    {state.error && <p role="alert">{state.error}</p>}
    {r && (r.count === 0 ? <p className="muted">No finished matchups with saved snapshots yet. Snapshots start with the next live week.</p> : <>
      <div className="metric"><span>Forecasts scored</span><b>{r.count}</b></div>
      <div className="metric"><span>Brier · model / baseline</span><b>{brier(r.brier)} / {brier(r.baselineBrier)}</b></div>
      {!!state.skipped && <p className="muted">{state.skipped} snapshot{state.skipped === 1 ? '' : 's'} had no usable estimate.</p>}
      <h3>By stage</h3>
      {r.stages.filter(s => s.count).map(s => <div key={s.stage} className="metric">
        <span>{s.label} · {s.count}</span><b>{brier(s.brier)} / {brier(s.baselineBrier)}</b>
      </div>)}
      <h3>Predicted vs. actual</h3>
      {r.bands.filter(b => b.count).map(b => <div key={b.from} className="metric">
        <span>{Math.round(b.from * 100)}–{Math.round(b.to * 100)}% · {b.count}</span><b>won {pct(b.observed)}</b>
      </div>)}
      <p className="muted">A well-calibrated band wins about as often as its range says. Small samples vary a lot; treat a season as a first look.</p>
    </>)}
  </article>;
}
