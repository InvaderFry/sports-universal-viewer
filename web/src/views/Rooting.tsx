import { useMemo } from 'react';
import type { LeagueCard } from '../types';
import { buildRooting, filterRooting, sortRooting, type RootingFilter, type RootingPlayer, type RootingSort } from '../../../worker/src/rooting';
import { injuryTag, one } from '../format';
import { useStoredState } from '../hooks';
import { GameLine, TeamHeader, TeamTag } from '../components/Team';

const signed = (n: number) => (Math.abs(n) < 0.005 ? '0.0' : `${n > 0 ? '+' : '−'}${one(n)}`);

function Row({ p, showWeek }: { p: RootingPlayer; showWeek: boolean }) {
  const live = p.state === 'in';
  return (
    <div className={`rt-row ${live ? 'rt-live' : ''} ${p.state === 'post' ? 'rt-done' : ''}`}>
      <div className="rt-top">
        <div className="rt-who">
          <div className="rt-name">
            {p.name}
            {showWeek && <span className="chip">Week {p.scoringPeriodId}</span>}
            {p.injuryStatus && <span className="inj" title={p.injuryStatus}>{injuryTag(p.injuryStatus)}</span>}
            {p.conflicted && <span className="chip chip-warn" title="Helps you in one league, hurts you in another">both sides</span>}
          </div>
          <div className="pl-sub">
            <span>{p.position} <TeamTag abbr={p.nflTeam} /></span>
            <span className="pl-game">
              <GameLine game={p.game} unknown={p.state === 'unknown'} />
              {live && p.game?.possession && <span className="dot" aria-label="has the ball" />}
              {live && p.game?.redZone && <span className="rz">RZ</span>}
            </span>
          </div>
        </div>
        <div className="rt-net">
          <div className={`rt-net-val ${p.net > 0.005 ? 'up' : p.net < -0.005 ? 'down' : ''}`}>{signed(p.net)}</div>
          <div className="pl-proj">{p.state === 'unknown' ? 'net so far' : p.state === 'post' || p.state === 'bye' ? 'net, final' : `net · ${one(p.swing)} swing left`}</div>
        </div>
      </div>
      <div className="rt-impacts">
        {p.impacts.map((i) => (
          <span key={`${i.leagueId}:${i.side}`} className={`impact ${i.side === 'me' ? 'impact-me' : 'impact-opp'}`} title={`${i.side === 'me' ? 'Starts for you' : 'Starts against you'} (${i.slot}). You're ${i.margin >= 0 ? 'up' : 'down'} ${one(i.margin)} in this matchup.`}>
            <b>{signed(i.signed)}</b> {i.side === 'me' ? 'for you' : 'against you'} in {i.leagueName}
            {i.scoringLabel && <span className="muted"> · {i.scoringLabel}</span>}
            {i.stale && <span className="fresh-warn"> · stale</span>}
          </span>
        ))}
      </div>
    </div>
  );
}

export function RootingView({ cards, week, currentWeek }: { cards: LeagueCard[]; week?: number; currentWeek?: number }) {
  const [filter, setFilter] = useStoredState<RootingFilter>('rooting-filter', 'remaining');
  const [sort, setSort] = useStoredState<RootingSort>('rooting-sort', 'swing');
  const rooting = useMemo(() => buildRooting(cards, week), [cards, week]);
  const shown = useMemo(() => sortRooting(filterRooting(rooting.players, filter), sort), [rooting, filter, sort]);
  const delayed = cards.filter(({ matchup }) => matchup?.nflStatusStale && (!week || matchup.scoringPeriodId === week));
  const c = rooting.counts;
  const filters: [RootingFilter, string][] = [
    ['remaining', `To play ${rooting.players.filter((p) => p.state === 'pre' || p.state === 'in' || p.state === 'unknown').length}`],
    ['live', `Live ${c.playing}`],
    ['conflicts', `Both sides ${c.conflicted}`],
    ['all', `All ${rooting.players.length}`],
  ];

  return (
    <div className="rooting">
      <div className="rt-summary muted">
        Rooting <b className="up">for {c.forMe}</b> and <b className="down">against {c.against}</b> players across {cards.length - rooting.missingLeagues.length} leagues.
        {rooting.missingLeagues.length > 0 && <span className="fresh-warn"> Missing: {rooting.missingLeagues.join(', ')}.</span>}
        {rooting.staleLeagues.length > 0 && <span className="fresh-warn"> Stale scores: {rooting.staleLeagues.join(', ')}.</span>}
        {delayed.length > 0 && <span className="fresh-warn"> NFL game status delayed: {delayed.map((c) => c.leagueName).join(', ')}.</span>}
      </div>
      <div className="rt-controls">
        <div className="seg" role="tablist" aria-label="Filter players">
          {filters.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={filter === k} className={`seg-btn ${filter === k ? 'seg-on' : ''}`} onClick={() => setFilter(k)}>
              {label}
            </button>
          ))}
        </div>
        <select value={sort} onChange={(e) => setSort(e.target.value as RootingSort)} aria-label="Sort players">
          <option value="swing">Most swing left</option>
          <option value="net">Biggest net so far</option>
          <option value="kickoff">Kickoff time</option>
          <option value="team">NFL team (A–Z)</option>
          <option value="name">Player name (A–Z)</option>
        </select>
      </div>
      {shown.length === 0 ? (
        <p className="muted">{filter === 'live' ? 'No one you care about is playing right now.' : filter === 'conflicts' ? 'No player is on both sides this week.' : 'Nothing to show.'}</p>
      ) : (
        <div className="rt-list">
          {shown.map((p, i) => {
            const row = <Row key={`${p.scoringPeriodId}:${p.key}`} p={p} showWeek={Boolean(currentWeek && p.scoringPeriodId !== currentWeek)} />;
            // Sorted by team, the list is already grouped: head each group.
            if (sort !== 'team' || (i > 0 && shown[i - 1].nflTeam === p.nflTeam)) return row;
            let count = 1;
            while (shown[i + count]?.nflTeam === p.nflTeam) count++;
            return [<TeamHeader key={`team:${p.nflTeam}`} abbr={p.nflTeam} count={count} />, row];
          })}
        </div>
      )}
    </div>
  );
}
