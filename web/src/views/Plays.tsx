import { useMemo } from 'react';
import { BIG_PLAY_PTS, groupFeed, type FeedEvent, type FeedPlay } from '../../../worker/src/feed';
import { ago, one } from '../format';
import { TeamTag } from '../components/Team';
import { useStoredState } from '../hooks';

type PlayFilter = 'big' | 'all' | 'mine' | 'against';

const signed = (n: number) => (Math.abs(n) < 0.05 ? '±0.0' : `${n > 0 ? '+' : '−'}${one(n)}`);

function marginWords(m: number): string {
  if (Math.abs(m) < 0.005) return 'now tied';
  return `now ${m > 0 ? 'up' : 'down'} ${one(m)}`;
}

function PlayRow({ p, now, showWeek, pastWeek }: { pastWeek: boolean; p: FeedPlay; now: number; showWeek: boolean }) {
  return (
    <div className={`play ${p.net > 0.05 ? 'play-good' : p.net < -0.05 ? 'play-bad' : ''}`}>
      <div className="play-top">
        <div className="play-who">
          <div className="rt-name">
            {p.name}
            {showWeek && <span className="chip">Week {p.scoringPeriodId}</span>}
            {p.catchUp && (
              <span className="chip" title="Seen after a gap (app or games idle), so this may combine several plays">
                catch-up · {Math.round(p.sinceMs / 60_000)} min
              </span>
            )}
          </div>
          <div className="pl-sub">
            <span>{p.position} <TeamTag abbr={p.nflTeam} /></span>
            <span>{pastWeek ? new Date(p.at).toLocaleString() : ago(p.at, now)}</span>
          </div>
        </div>
        <div className="rt-net">
          <div className={`rt-net-val ${p.net > 0.05 ? 'up' : p.net < -0.05 ? 'down' : ''}`}>{signed(p.net)}</div>
          <div className="pl-proj">{p.effects.length > 1 ? 'net for you' : p.net >= 0 ? 'for you' : 'against you'}</div>
        </div>
      </div>
      <div className="rt-impacts">
        {p.effects.map((e) => (
          <span key={e.leagueId} className={`impact ${e.signed >= 0 ? 'impact-me' : 'impact-opp'}`}>
            <b>{signed(e.signed)}</b> in {e.leagueName}
            {e.scoringLabel && <span className="muted"> · {e.scoringLabel}</span>}
            <span className="muted"> · {marginWords(e.marginAfter)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

export function PlaysView({ feed, now, pastWeek, currentWeek }: { feed: FeedEvent[]; now: number; pastWeek: boolean; currentWeek?: number }) {
  const [filter, setFilter] = useStoredState<PlayFilter>('plays-filter', 'big');
  const plays = useMemo(() => groupFeed(feed), [feed]);
  const shown = plays.filter((p) =>
    filter === 'big' ? p.biggest >= BIG_PLAY_PTS : filter === 'mine' ? p.effects.some((e) => e.side === 'me') : filter === 'against' ? p.effects.some((e) => e.side === 'opp') : true,
  );
  const tabs: [PlayFilter, string][] = [
    ['big', `Big plays (${BIG_PLAY_PTS}+ pts)`],
    ['all', 'All changes'],
    ['mine', 'My players'],
    ['against', 'Against me'],
  ];

  if (pastWeek && !plays.length) return <p className="muted">No saved scoring changes for this week.</p>;

  return (
    <div className="plays">
      {pastWeek && <p className="muted">Saved scoring changes · Times reflect when scores were observed. Some plays may be combined or missing.</p>}
      <div className="rt-controls">
        <div className="seg" role="tablist" aria-label="Filter plays">
          {tabs.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={filter === k} className={`seg-btn ${filter === k ? 'seg-on' : ''}`} onClick={() => setFilter(k)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {shown.length === 0 ? (
        <p className="muted">
          {plays.length === 0
            ? 'No scoring changes yet. Plays appear here as your players score (or lose) points, grouped across leagues.'
            : `No ${filter === 'big' ? `plays of ${BIG_PLAY_PTS}+ points` : 'plays'} yet this week. Try "All changes".`}
        </p>
      ) : (
        <div className="play-list">
          {shown.map((p) => (
            <PlayRow pastWeek={pastWeek} key={p.id} p={p} now={now} showWeek={Boolean(currentWeek && p.scoringPeriodId !== currentWeek)} />
          ))}
        </div>
      )}
    </div>
  );
}
