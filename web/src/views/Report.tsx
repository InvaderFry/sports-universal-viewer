import { completed, contributions, report } from '../analytics';
import type { LeagueCard } from '../types';
import { pts } from '../format';
import { swingSize, type MatchupRecap } from '../../../worker/src/recap';

export function Report({ cards, week, recaps }: {
  cards: LeagueCard[]; week: number; recaps?: Record<string, MatchupRecap>;
}) {
  const rows = completed(cards, week);
  if (!rows.length) return null;
  const impact = contributions(rows, true).slice(0, 5);
  const swings = rows.flatMap(r => {
    const recap = recaps?.[r.id];
    return recap?.week === week ? recap.biggestSwings.map(s => ({ league: r.league, size: swingSize(s) })) : [];
  }).sort((a, b) => b.size - a.size);
  return <section className="insights">
    <h2>Week {week} report card</h2>
    <p className="muted">Completed scoring weeks · {rows.length} of {cards.length} leagues. Bench comparisons use one same-position swap in hindsight and exclude IR.</p>
    <div className="grid">
      {rows.map(row => {
        const { high, low, bench, swap } = report(row);
        return <article className="game-day-card" key={row.id}>
          <h3>{row.league} · {pts(row.scored)} – {pts(row.allowed)}</h3>
          {high && <div>Top starter · {high.player?.name} <b>{pts(high.points)}</b></div>}
          {low && <div>Lowest starter · {low.player?.name} <b>{pts(low.points)}</b></div>}
          <div>Bench · {pts(bench)}</div>
          {swap && <div>{swap.incoming.player?.name} over {swap.out.player?.name} <b className="up">+{pts(swap.gain)}</b></div>}
        </article>;
      })}
      <article className="game-day-card">
        <h3>Largest net impacts</h3>
        <small>Starter points for you minus points against you</small>
        {impact.map((p, i) => <div className="metric" key={i}>{p.name}<b className={p.points < 0 ? 'down' : 'up'}>{pts(p.points)}</b></div>)}
        {swings.length > 0 && <p>Biggest recorded swing · {swings[0].league} · {pts(swings[0].size)} pts</p>}
      </article>
    </div>
  </section>;
}
