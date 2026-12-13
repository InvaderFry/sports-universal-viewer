import { WinChance } from '../components/WinChance';
import { WhatIf } from './WhatIf';
import { useMemo } from 'react';
import type { LeagueCard, PlayerSlot } from '../types';
import { marginText, one, pts } from '../format';
import { GameLine } from '../components/Team';
import { winScenarios } from '../win';

function Starters({ heading, slots, estimate }: { heading: string; slots: PlayerSlot[]; estimate?: number }) {
  return (
    <section>
      <h3>{heading}</h3>
      <p className="muted">{estimate === undefined ? 'Estimate unavailable' : pts(estimate) + ' pts projected left'}</p>
      {slots.length ? (
        <ul className="game-day-list">
          {slots.map((slot) => (
            <li key={slot.player?.providerPlayerId}>
              <b>{slot.player?.name}</b> <span className="muted">{slot.player && <GameLine game={slot.game} unknown={slot.gameStatus === 'unknown'} />}</span>
            </li>
          ))}
        </ul>
      ) : <p className="muted">None remaining</p>}
    </section>
  );
}

export function ToWin({ cards, week, currentWeek }: { cards: LeagueCard[]; week?: number; currentWeek?: number }) {
  const scenarios = useMemo(() => winScenarios(cards, week), [cards, week]);
  const missing = cards.filter((c) => !c.matchup || (week && c.matchup.scoringPeriodId !== week));
  return (
    <>
      <h1 className="view-title">What do I need to win?</h1>
      <details className="muted"><summary>How win chances are estimated</summary>4,096 simulations use current scores, player projections, position and time left. They assume independent scoring and count ties separately from wins. These experimental estimates have not been validated against historical results. Missing or delayed data and future playoff weeks can prevent an estimate.</details>
      {scenarios.length > 0 && <p className="muted">Unfinished matchups ranked by known projected points remaining on both sides.</p>}
      {missing.length > 0 && <p className="fresh-warn">Scores unavailable in {missing.map((c) => c.leagueName).join(', ')}.</p>}
      {scenarios.length === 0 && <p className="muted">No unfinished head-to-head matchups to show.</p>}
      <div className="grid">
        {scenarios.map(({ card, matchup, mine, theirs, swing, pointsToLead, incompleteProjection, myEstimate, theirEstimate, target }) => (
          <article className="game-day-card" key={card.leagueId}>
            <header className="card-head">
              <h2><a href={`#/m/${encodeURIComponent(card.leagueId)}`}>{card.leagueName}</a></h2>
              {card.stale && <span className="chip fresh-warn">Stale scores</span>}
              {currentWeek && matchup.scoringPeriodId !== currentWeek ? <span className="chip">Week {matchup.scoringPeriodId}</span> : null}
              {matchup.nflStatusStale && <span className="chip fresh-warn">NFL status delayed</span>}
              {matchup.roundLabel && <span className="chip chip-accent">{matchup.roundLabel}</span>}
            </header>
            <div className={`margin ${matchup.margin > 0 ? 'up' : matchup.margin < 0 ? 'down' : ''}`}>{marginText(matchup.margin)}</div>
            <WinChance card={card} />
            <p className="game-day-target">
              {matchup.margin > 0 ? 'Your opponent needs' : matchup.margin < 0 ? 'You need' : 'Either side needs'} <b>{pts(pointsToLead)} net points</b> to take the lead.
            </p>
            <p className="muted">{incompleteProjection ? 'Remaining projection incomplete' : `${one(swing)} projected points remaining across both sides`}</p>
            {target !== undefined && target > 0 && mine.length > 0 && theirs.length > 0 && (
              <p>If your opponent scores another {pts(theirEstimate)}, you need <b>{pts(target)} more points</b> to lead.</p>
            )}
            <div className="game-day-columns">
              <Starters heading={matchup.status === 'unknown' ? 'Your starters' : 'Your starters left'} estimate={myEstimate} slots={mine} />
              <Starters heading={matchup.status === 'unknown' ? 'Opponent starters' : 'Opponent starters left'} estimate={theirEstimate} slots={theirs} />
            </div>
            {matchup.matchupWeeks.some((week) => week > matchup.scoringPeriodId) && <p className="muted">Another week remains in this matchup.</p>}
            <WhatIf key={matchup.scoringPeriodId} mine={mine} theirs={theirs} margin={matchup.margin} />
          </article>
        ))}
      </div>
    </>
  );
}
