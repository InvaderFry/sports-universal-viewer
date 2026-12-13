import { useContext } from 'react';
import { Preferences } from '../preferences';
import { ExposurePanel } from '../components/ExposurePanel';
import { importance, type WinImpact } from '../importance';
import { useMemo, useState } from 'react';
import type { LeagueCard } from '../types';
import { buildRooting, filterRooting, gameKey, sortRooting, summarizeGame, type RootingFilter, type RootingPlayer, type RootingSort } from '../../../worker/src/rooting';
import { gameWhen, injuryTag, one } from '../format';
import { useStoredState } from '../hooks';
import { GameLine, TeamHeader, TeamTag } from '../components/Team';

const signed = (n: number) => (Math.abs(n) < 0.005 ? '0.0' : `${n > 0 ? '+' : '−'}${one(n)}`);

/** "[ATL] 17 @ [DET] 24 · Q3 7:50 ……… 3 players · +8.4 for you" */
function GameHeader({ players }: { players: RootingPlayer[] }) {
  const s = summarizeGame(players);
  const score = (n?: number) => (n === undefined ? null : <b className="game-score">{n}</b>);
  return (
    <h3 className={`team-header game-header ${s.game?.state === 'in' ? 'game-live' : ''}`}>
      {s.game && s.away && s.home ? (
        <>
          <TeamTag abbr={s.away.abbr} />
          {score(s.away.score)}
          <span className="muted">@</span>
          <TeamTag abbr={s.home.abbr} />
          {score(s.home.score)}
          <span className="game-when">{gameWhen(s.game)}</span>
        </>
      ) : (
        'Bye / no game'
      )}
      <span className="header-meta">
        {s.players} {s.players === 1 ? 'player' : 'players'} ·{' '}
        <b className={s.net > 0.005 ? 'up' : s.net < -0.005 ? 'down' : ''}>{signed(s.net)}</b> for you
      </span>
    </h3>
  );
}

/** Points he is scoring for me (all leagues where I start him) and against me (where my opponents do). */
function sides(p: RootingPlayer) {
  let yours = 0;
  let theirs = 0;
  for (const i of p.impacts) {
    if (i.side === 'me') yours += i.signed;
    else theirs += i.signed;
  }
  return { yours, theirs };
}

function Row({ p, showWeek, impact }: {
  p: RootingPlayer;
  showWeek: boolean;
  impact?: WinImpact;
}) {
  const live = p.state === 'in';
  const split = p.conflicted ? sides(p) : undefined;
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
              {live && p.game?.possession && p.game?.redZone && <span className="rz">RZ</span>}
            </span>
          </div>
        </div>
        <div className="rt-net">
          <div className={`rt-net-val ${p.net > 0.005 ? 'up' : p.net < -0.005 ? 'down' : ''}`}>{signed(p.net)}</div>
          {split && (
            <div className="rt-split" aria-label={`${signed(split.yours)} for you, ${signed(split.theirs)} against you`}>
              <span className="up">{signed(split.yours)}</span> yours · <span className="down">{signed(split.theirs)}</span> theirs
            </div>
          )}
          <div className="pl-proj">{p.state === 'unknown' ? 'net so far' : p.state === 'post' || p.state === 'bye' ? 'net, final' : `net · ${one(p.swing)} swing left`}</div>
        </div>
      </div>
      {impact && (
        <div className="rt-recommend">
          <b className={impact.total > 0.005 ? 'up' : impact.total < -0.005 ? 'down' : ''}>
            {impact.total > 0.005 ? 'Root for' : impact.total < -0.005 ? 'Root against' : 'Little net change'}
          </b> · {impact.total > 0 ? '+' : ''}{impact.total.toFixed(2)} {impact.weighted ? 'weighted expected wins' : 'expected wins'}
          {impact.effects.size < p.impacts.length && <span className="fresh-warn"> · partial estimate</span>}
        </div>
      )}
      <div className="rt-impacts">
        {p.impacts.map((i) => (
          <span key={`${i.leagueId}:${i.side}`} className={`impact ${i.side === 'me' ? 'impact-me' : 'impact-opp'}`} title={`${i.side === 'me' ? 'Starts for you' : 'Starts against you'} (${i.slot}). You're ${i.margin >= 0 ? 'up' : 'down'} ${one(i.margin)} in this matchup.`}>
            <b>{signed(i.signed)}</b> {i.side === 'me' ? 'for you' : 'against you'} in {i.leagueName}
            {i.scoringLabel && <span className="muted"> · {i.scoringLabel}</span>}
            {impact && <span> · {impact.effects.has(i) ? signed(100 * impact.effects.get(i)!) + ' pp' : 'no estimate'}</span>}
            {i.stale && <span className="fresh-warn"> · stale</span>}
          </span>
        ))}
      </div>
    </div>
  );
}

export function RootingView({ cards, week, currentWeek }: { cards: LeagueCard[]; week?: number; currentWeek?: number }) {
  const [filter, setFilter] = useStoredState<RootingFilter>('rooting-filter', 'remaining');
  const [sort, setSort] = useStoredState<RootingSort | 'importance'>('rooting-sort', 'swing');
  const rooting = useMemo(() => buildRooting(cards, week), [cards, week]);
  const [query, setQuery] = useState('');
  const { weights } = useContext(Preferences);
  const impacts = useMemo(() => sort === 'importance' ? importance(cards, rooting.players, weights) : undefined, [cards, rooting, sort, weights]);
  const shown = useMemo(() => {
    const term = query.trim().toLowerCase();
    const players = filterRooting(rooting.players, filter).filter(p =>
      !term || [p.name, p.nflTeam, p.position, ...p.impacts.map(i => i.leagueName)].some(v => v.toLowerCase().includes(term)));
    if (sort !== 'importance') return sortRooting(players, sort);
    const rank = (p: RootingPlayer) => Math.abs(impacts?.get(p)?.total ?? 0);
    return sortRooting(players, 'swing').sort((a, b) =>
      Number(impacts?.has(b)) - Number(impacts?.has(a)) || rank(b) - rank(a));
  }, [rooting, filter, sort, impacts, query]);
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
      {currentWeek ? <ExposurePanel cards={cards} week={currentWeek} /> : null}
      <div className="rt-controls">
        <div className="seg" role="tablist" aria-label="Filter players">
          {filters.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={filter === k} className={`seg-btn ${filter === k ? 'seg-on' : ''}`} onClick={() => setFilter(k)}>
              {label}
            </button>
          ))}
        </div>
        <input className="rt-search" type="search" aria-label="Search players" placeholder="Player, team, position or league"
          value={query} onChange={e => setQuery(e.target.value)} />
        <select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} aria-label="Sort players">
          <option value="swing">Most swing left</option>
          <option value="importance">Most important</option>
          <option value="net">Biggest net so far</option>
          <option value="kickoff">Kickoff time</option>
          <option value="game">NFL game</option>
          <option value="team">NFL team (A–Z)</option>
          <option value="name">Player name (A–Z)</option>
        </select>
      </div>
      {impacts && <p className="muted rt-summary">
        If a player scores 6 extra fantasy points in each league, how much do your win chances change?
        Each league shows percentage points (pp). A player starting on both sides of the same matchup cancels out. Players are ranked by the size of the combined change in expected wins using your league importance settings.
        These estimates are experimental. Players without estimates appear last.
      </p>}
      {shown.length === 0 ? (
        <p className="muted">{query.trim() ? 'No matches in this filter.' : filter === 'live' ? 'No one you care about is playing right now.' : filter === 'conflicts' ? 'No player is on both sides this week.' : 'Nothing to show.'}</p>
      ) : (
        <div className="rt-list">
          {shown.map((p, i) => {
            const row = <Row key={`${p.scoringPeriodId}:${p.key}`} p={p} impact={impacts?.get(p)} showWeek={Boolean(currentWeek && p.scoringPeriodId !== currentWeek)} />;
            // Sorted by team or game, the list is already grouped: head each group.
            const groupOf = sort === 'team' ? (x: RootingPlayer) => x.nflTeam : sort === 'game' ? gameKey : undefined;
            if (!groupOf || (i > 0 && groupOf(shown[i - 1]) === groupOf(p))) return row;
            let end = i + 1;
            while (end < shown.length && groupOf(shown[end]) === groupOf(p)) end++;
            const header = sort === 'team'
              ? <TeamHeader key={`team:${p.nflTeam}`} abbr={p.nflTeam} count={end - i} />
              : <GameHeader key={`game:${gameKey(p)}`} players={shown.slice(i, end)} />;
            return [header, row];
          })}
        </div>
      )}
    </div>
  );
}
