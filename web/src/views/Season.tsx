import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { completed, contributions, summarize, type Result } from '../analytics';
import { fetchDashboard, LoginRequired, relogin, SetupNeeded } from '../api';
import { pts } from '../format';
import type { LeagueCard } from '../types';
import { ForecastCheck } from '../components/ForecastCheck';

function Totals({ name, rows, close, combined }: { name: string; rows: Result[]; close: number; combined?: boolean }) {
  if (!rows.length) return <article className="game-day-card"><h2>{name}</h2>No completed scores</article>;
  const s = summarize(rows, close);
  return <article className="game-day-card">
    <h2>{name}</h2>
    <div className="metric">W–L–T <strong>{s.record}</strong></div>
    <div className="metric">Within {close} pts <b>{s.closeRecord}</b></div>
    <div className="metric">For / against <b>{pts(s.scored)} / {pts(s.allowed)}</b></div>
    <div className="metric">Mean / std. dev. <b>{pts(s.mean)} / {pts(s.deviation)}</b></div>
    {!combined && <div className="metric">Longest win streak <b>{s.longest}</b></div>}
    {[s.best, s.worst].map((r, i) => r && <div className="metric" key={i}>
      <span>{i ? 'Low' : 'High'} · W{r.week}{combined && ' · ' + r.league}</span><b>{pts(r.scored)}</b>
    </div>)}
  </article>;
}

export function Season({ cards, week, open, close, simulate, replay }: {
  replay: boolean;
  cards: LeagueCard[]; week: number; open: (w: number) => void; close: number; simulate?: string;
}) {
  const client = useQueryClient();
  const [league, select] = useState('');
  const [compare, setCompare] = useState(false);
  const [progress, setProgress] = useState(0);
  const ids = cards.map(c => c.leagueId);
  const history = useQuery({
    queryKey: ['season', simulate, ids, week, compare],
    staleTime: 300_000, retry: false, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const results: Result[] = [];
      const prior: Result[] = [];
      const failed: string[] = [];
      let stopped: string | undefined;
      setProgress(0);
      // The outer signal stops the sequence. A week already in flight
      // belongs to its own cache entry and may be shared by another view.
      async function load(w: number, previous: boolean) {
        signal.throwIfAborted();
        try {
          const batch = await client.fetchQuery({
            queryKey: ['completed', simulate, ids, w, previous], staleTime: 300_000, retry: false,
            queryFn: async ({ signal: weekSignal }) => {
              const d = await fetchDashboard({ week: w, scoresOnly: true, simulate, signal: weekSignal, previous });
              const stop = d.globalError === 'auth' || d.leagues.some(c => c.error === 'auth') ? 'ESPN login expired'
                : d.leagues.some(c => c.error === 'rate_limited') ? 'ESPN request limit reached' : undefined;
              const rows = completed(d.leagues, w);
              const partial = ids.some(id => {
                const card = d.leagues.find(c => c.leagueId === id);
                return !card?.matchup || card.stale || !!card.error || (!!card.matchup.opponent && !rows.some(r => r.id === id));
              });
              return { rows, partial, stop };
            },
          });
          signal.throwIfAborted();
          stopped = batch.stop;
          (previous ? prior : results).push(...batch.rows);
          if (batch.partial || stopped) {
            client.removeQueries({ queryKey: ['completed', simulate, ids, w, previous], exact: true });
            failed.push(previous ? 'prior W' + w : 'W' + w);
          }
        } catch (err) {
          if (signal.aborted || err instanceof LoginRequired || err instanceof SetupNeeded) throw err;
          failed.push(previous ? 'prior W' + w : 'W' + w);
        }
        setProgress(n => n + 1);
      }
      for (let w = week - 1; w >= 1 && !stopped; w--) await load(w, false);
      if (compare && !replay) {
        for (let w = Math.min(week, 18); w >= 1 && !stopped; w--) await load(w, true);
      }
      return { results, failed, prior, stopped };
    },
  });
  const warning = history.error?.message ?? history.data?.stopped;
  const rows = [...(history.data?.results ?? []), ...completed(cards, week)];
  const selected = rows.filter(r => !league || r.id === league);
  const weeks = Array.from({ length: week }, (_, i) => week - i);
  const matched = (history.data?.prior ?? []).filter(p => selected.some(r => r.week === p.week && r.id === p.id));
  const peers = selected.filter(r => matched.some(p => p.week === r.week && p.id === r.id));
  const maximum = Math.max(1, ...selected.flatMap(r => [r.scored, r.allowed]));
  return <section className="insights">
    <h1 className="view-title">Season through week {week}</h1>
    <p className="muted">Fresh, completed scoring weeks only. Playoff rounds count once in the record. Byes and incomplete data are omitted. Gaps break streaks.</p>
    {history.isFetching && <p role="status">Loading history · {progress} / {week - 1 + (compare ? Math.min(week, 18) : 0)}</p>}
    {history.error instanceof LoginRequired ? <button className="btn" onClick={relogin}>Log in again</button>
      : warning ? <p role="alert">Incomplete history · {warning} <button className="btn" disabled={history.isFetching} onClick={() => history.refetch()}>Retry</button></p>
      : !!history.data?.failed.length && <p role="alert">Missing or partial scores · {history.data.failed.join(', ')} <button className="btn" disabled={history.isFetching} onClick={() => history.refetch()}>Retry</button></p>}
    <div className="grid">
      <Totals rows={rows} name="All leagues" close={close} combined />
      {cards.map(c => <Totals key={c.leagueId} name={c.leagueName} rows={rows.filter(r => r.id === c.leagueId)} close={close} />)}
    </div>
    <p className="muted">Each league-week counts once in the mean and standard deviation. Lower deviation means more consistent scoring. Leagues may use different scoring rules.</p>
    <label>Explore <select className="week-select" value={league} onChange={e => select(e.target.value)}>
      <option value="">All leagues</option>
      {cards.map(c => <option key={c.leagueId} value={c.leagueId}>{c.leagueName}</option>)}
    </select></label>
    {!replay && <p><label><input type="checkbox" checked={compare} onChange={e => setCompare(e.target.checked)} /> Compare previous season</label></p>}
    {compare && !replay && history.data && <section>
      <p className="muted">{matched.length} matching league-weeks · Only weeks with scores in both seasons count. League rules and opponents may differ.</p>
      <div className="grid">
        <Totals rows={peers} name="This season" close={close} combined />
        <Totals rows={matched} name="Previous season" close={close} combined />
      </div>
    </section>}
    <div className="history-grid">
      <article className="game-day-card">
        <h2>Weekly scores</h2>
        <p className="muted">For / against · Choose a week for its report</p>
        {weeks.map(w => {
          const games = selected.filter(r => r.week === w);
          return <div key={w} className="week-result">
            <button className="btn" onClick={() => open(w)}>W{w}</button>
            <div>{!games.length && <small className="muted">—</small>}
              {games.map(r => <div key={r.id}>
                <div className="metric"><span>{r.league}</span><b>{pts(r.scored)} / {pts(r.allowed)}</b></div>
                <div className="trend" style={{ width: Math.max(0, r.scored) / maximum * 100 + '%' }} />
                <div className="trend against" style={{ width: Math.max(0, r.allowed) / maximum * 100 + '%' }} />
              </div>)}
            </div>
          </div>;
        })}
      </article>
      <article className="game-day-card">
        <h2>Starter contributions</h2>
        <p className="muted">Starts across selected leagues · total points</p>
        {contributions(selected).map((p, i) => <div key={i} className="metric"><span>{p.name} · {p.appearances}</span><b>{pts(p.points)}</b></div>)}
      </article>
      {!replay && <ForecastCheck key={league} league={league} />}
    </div>
  </section>;
}
