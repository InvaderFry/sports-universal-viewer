import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { completed, contributions, summarize, type Result } from '../analytics';
import { fetchDashboard, LoginRequired, relogin, SetupNeeded } from '../api';
import { pts } from '../format';
import type { LeagueCard } from '../types';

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

export function Season({ cards, week, open, close, simulate }: {
  cards: LeagueCard[]; week: number; open: (w: number) => void; close: number; simulate?: string;
}) {
  const client = useQueryClient();
  const [league, select] = useState('');
  const [progress, setProgress] = useState(0);
  const ids = cards.map(c => c.leagueId);
  const history = useQuery({
    queryKey: ['season', simulate, ids, week],
    staleTime: 300_000, retry: false, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const results: Result[] = [];
      const failed: number[] = [];
      setProgress(0);
      // One dashboard request at a time, only while this view is open.
      for (let w = week - 1; w >= 1; w--) {
        signal.throwIfAborted();
        try {
          const rows = await client.fetchQuery({
            queryKey: ['completed', simulate, ids, w], staleTime: 300_000, retry: false,
            queryFn: async () => {
              const d = await fetchDashboard({ week: w, scoresOnly: true, simulate, signal });
              if (d.globalError === 'auth' || d.leagues.some(c => c.error === 'auth')) throw new Error('ESPN login expired');
              if (d.leagues.some(c => c.error === 'rate_limited')) throw new Error('ESPN request limit reached');
              return completed(d.leagues, w);
            },
          });
          results.push(...rows);
        } catch (err) {
          if (signal.aborted || err instanceof LoginRequired || err instanceof SetupNeeded ||
              (err instanceof Error && err.message.startsWith('ESPN'))) throw err;
          failed.push(w);
        }
        setProgress(week - w);
      }
      return { results, failed };
    },
  });
  const rows = [...(history.data?.results ?? []), ...completed(cards, week)];
  const selected = rows.filter(r => !league || r.id === league);
  const weeks = Array.from({ length: week }, (_, i) => week - i);
  const maximum = Math.max(1, ...selected.flatMap(r => [r.scored, r.allowed]));
  return <section className="insights">
    <h1 className="view-title">Season through week {week}</h1>
    <p className="muted">Fresh, completed scoring weeks only. Playoff rounds count once in the record. Byes and incomplete data are omitted. Gaps break streaks.</p>
    {history.isFetching && <p role="status">Loading earlier weeks · {progress} / {week - 1}</p>}
    {history.error instanceof LoginRequired ? <button className="btn" onClick={relogin}>Log in again</button>
      : history.error ? <p role="alert">Incomplete history · {history.error.message} <button className="btn" onClick={() => history.refetch()}>Retry</button></p>
      : !!history.data?.failed.length && <p role="alert">Unavailable weeks · {history.data.failed.join(', ')} <button className="btn" onClick={() => history.refetch()}>Retry</button></p>}
    <div className="grid">
      <Totals rows={rows} name="All leagues" close={close} combined />
      {cards.map(c => <Totals key={c.leagueId} name={c.leagueName} rows={rows.filter(r => r.id === c.leagueId)} close={close} />)}
    </div>
    <p className="muted">Each league-week counts once in the mean and standard deviation. Lower deviation means more consistent scoring. Leagues may use different scoring rules.</p>
    <label>Explore <select className="week-select" value={league} onChange={e => select(e.target.value)}>
      <option value="">All leagues</option>
      {cards.map(c => <option key={c.leagueId} value={c.leagueId}>{c.leagueName}</option>)}
    </select></label>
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
    </div>
  </section>;
}
