import { ObservationHistory } from '../components/ObservationHistory';
import { ScoreCheck } from '../components/ScoreCheck';
import { Report } from './Report';
import { MarginHistory } from '../components/MarginHistory';
import { swingSize, type MarginChange, type MatchupRecap } from '../../../worker/src/recap';
import type { LeagueCard } from '../types';
import { pts } from '../format';

function resultText(margin: number, final: boolean): string {
  if (margin === 0) return 'Tied';
  return `${final ? (margin > 0 ? 'Won by' : 'Lost by') : (margin > 0 ? 'Up' : 'Down')} ${pts(Math.abs(margin))}`;
}

function ChangeList({ heading, changes, lead }: { heading: string; changes: MarginChange[]; lead?: boolean }) {
  return (
    <section>
      <h3>{heading}</h3>
      {changes.length === 0 ? <p className="muted">None recorded</p> : (
        <ul className="game-day-list">
          {changes.map((change) => (
            <li key={change.at}>
              <b>{lead ? (change.to > 0 ? 'You took the lead' : 'Opponent took the lead') : `${pts(swingSize(change))}-point swing`}</b>
              <span className="muted"> · {resultText(change.to, false)} · <time dateTime={change.at}>
                {new Date(change.at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}
              </time></span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function Recap({ cards, recaps, week, currentWeek }: {
  cards: LeagueCard[];
  recaps?: Record<string, MatchupRecap>;
  week?: number;
  currentWeek?: number;
}) {
  const matchups = cards.flatMap((card) => {
    const matchup = card.matchup && (!week || card.matchup.scoringPeriodId === week) ? card.matchup : null;
    const recap = recaps?.[card.leagueId];
    return matchup?.opponent || recap ? [{ card, matchup, recap }] : [];
  });
  return (
    <>
      <h1 className="view-title">Game-day recap</h1>
      {currentWeek && <Report cards={cards} recaps={recaps} week={currentWeek} />}
      <p className="muted">Lead changes and swings reflect observed scores. Changes between refreshes may be missed.</p>
      {matchups.length === 0 && <p className="muted">No matchup recaps available for this week.</p>}
      <div className="grid">
        {matchups.map(({ card, matchup, recap }) => {
          const finalMargin = matchup?.status === 'final' ? matchup.margin
            : !matchup || matchup.status === 'unknown' ? recap?.finalMargin : undefined;
          const weekFinalMargin = matchup?.scoringPeriodComplete ? matchup.margin
            : !matchup || matchup.status === 'unknown' ? recap?.weekFinalMargin : undefined;
          const margin = finalMargin ?? weekFinalMargin ?? matchup?.margin ?? recap?.latestMargin;
          if (margin === undefined) return null;
          const scoringPeriod = matchup?.scoringPeriodId ?? recap?.week;
          const marginLabel = matchup?.status === 'final' ? 'Final margin'
            : finalMargin !== undefined ? 'Last confirmed final margin'
            : weekFinalMargin !== undefined ? 'Week complete · matchup continues'
            : !matchup ? 'Last recorded margin'
            : matchup.status === 'unknown' ? 'Current margin · NFL status unknown' : 'Current margin';
          return (
            <article className="game-day-card" key={card.leagueId}>
              <header className="card-head">
                <h2>{matchup ? <a href={`#/m/${encodeURIComponent(card.leagueId)}`}>{card.leagueName}</a> : card.leagueName}</h2>
                {card.stale && <span className="chip fresh-warn">Stale scores</span>}
                {scoringPeriod && currentWeek && scoringPeriod !== currentWeek ? <span className="chip">Week {scoringPeriod}</span> : null}
                {matchup?.roundLabel && <span className="chip chip-accent">{matchup.roundLabel}</span>}
              </header>
              <p className="muted game-day-teams">{matchup?.me.name ?? recap?.myTeamName} vs {matchup?.opponent?.name ?? recap?.opponentName}</p>
              <div className={`margin ${margin > 0 ? 'up' : margin < 0 ? 'down' : ''}`}>{resultText(margin, finalMargin !== undefined)}</div>
              <p className="muted">{marginLabel}</p>
              {matchup && <ScoreCheck matchup={matchup} />}
              <ObservationHistory card={card} />
              {recap?.recentChanges && <MarginHistory key={recap.week} changes={recap.recentChanges} />}
              <div className="game-day-columns">
                <ChangeList heading={`Lead changes (${recap?.leadChangeCount ?? 0})`} changes={recap?.leadChanges ?? []} lead />
                <ChangeList heading="Biggest swings" changes={recap?.biggestSwings ?? []} />
              </div>
            </article>
          );
        })}
      </div>
    </>
  );
}
