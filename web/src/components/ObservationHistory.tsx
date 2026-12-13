import type { LeagueCard } from '../types';
import { pts } from '../format';

function stamp(iso: string) {
  return <time dateTime={iso}>{new Date(iso).toLocaleString([], {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  })}</time>;
}

export function ObservationHistory({ card }: { card: LeagueCard }) {
  const { coverage, matchup: m } = card;
  if (!coverage) return <p className="muted">No observation history available.</p>;
  const { first, last, count, gaps, latestGap, scheduled, firstFinal } = coverage;
  const revised = firstFinal && !card.stale && !card.error && !m?.nflStatusStale &&
    m?.status === 'final' && m.opponent &&
    (firstFinal.me !== m.me.points || firstFinal.opponent !== m.opponent.points);
  return <>
    {revised && <div className="banner banner-warn">
      <b>Final score changed</b>
      <div>First seen · {pts(firstFinal.me)} – {pts(firstFinal.opponent)} · {stamp(firstFinal.at)}</div>
      <div>Latest · {pts(m.me.points)} – {pts(m.opponent!.points)}</div>
    </div>}
    <details className="score-check">
      <summary>{count} {count === 1 ? 'observation' : 'observations'}
        {gaps > 0 && <span className="fresh-warn"> · {gaps} live {gaps === 1 ? 'gap' : 'gaps'}</span>}
      </summary>
      <div>
        <div className="metric">First {stamp(first)}</div>
        <div className="metric">Latest {stamp(last)}</div>
        <div className="metric">Scheduled fetch {scheduled ? stamp(scheduled) : <span>None recorded</span>}</div>
        {latestGap && <div>Latest gap · {stamp(latestGap.from)} – {stamp(latestGap.to)}</div>}
      </div>
      <p>A gap means over five minutes between observations with the same NFL game live at both ends. Only games involving starters count.</p>
    </details>
  </>;
}
