import { useContext } from 'react';
import { Preferences } from '../preferences';
import { GameToWatch } from './GameToWatch';
import { WinChance } from '../components/WinChance';
import { WeekSummary } from './WeekSummary';
import type { LeagueCard } from '../types';
import { ago, errorText, inSeconds, marginText, projText, pts, signClass, statusLabel } from '../format';
import { useScoreFlash } from '../hooks';
import { Delta } from '../components/Delta';
import { lastPlayFor, type FeedPlay } from '../../../worker/src/feed';

export type SortKey = 'margin' | 'projected' | 'league';

export function sortCards(cards: LeagueCard[], key: SortKey, pinned: ReadonlySet<string> = new Set()): LeagueCard[] {
  const score = (c: LeagueCard) => {
    const m = c.matchup;
    if (!m) return Infinity;
    const v = key === 'projected' ? m.projectedMargin ?? m.margin : m.margin;
    return Math.abs(v) + (m.status === 'final' ? 10_000 : 0); // finished games sink
  };
  return [...cards].sort((a, b) => Number(pinned.has(b.leagueId)) - Number(pinned.has(a.leagueId)) ||
    (key === 'league' ? 0 : score(a) - score(b)));
}

function Freshness({ card, now }: { card: LeagueCard; now: number }) {
  const level = card.error ? 'bad' : card.stale ? 'warn' : 'ok';
  const text = card.error
    ? `${errorText(card.error)} · ${card.lastSuccessAt ? `data from ${ago(card.lastSuccessAt, now)}` : 'no data yet'}${card.nextRetryAt ? ` · retry in ${inSeconds(card.nextRetryAt, now)}` : ''}`
    : `updated ${ago(card.lastSuccessAt, now)}`;
  return <span className={`fresh fresh-${level}`}>{text}</span>;
}

export function MatchupCard({ card, pinned, now, playTime = now, onOpen, week, plays = [] }: { card: LeagueCard; pinned: boolean; now: number; playTime?: number; onOpen: () => void; week?: number; plays?: FeedPlay[] }) {
  const m = card.matchup;
  const flash = useScoreFlash(m?.me.points, m?.opponent?.points);
  const proj = m ? projText(m.projectedMargin) : null;
  const last = m ? lastPlayFor(plays, card.leagueId) : null;
  return (
    <button className={`card ${flash ? `flash-${flash}` : ''}`} onClick={onOpen} disabled={!m} aria-label={`${card.leagueName} matchup details`}>
      <div className="card-head">
        <span className="league">{card.leagueName}</span>
        {pinned && <span className="chip chip-accent">Pinned</span>}
        {card.scoringLabel && <span className="chip">{card.scoringLabel}</span>}
        {(m?.me.scoreDifference || m?.opponent?.scoreDifference) && <span className="chip fresh-warn">Check scores</span>}
        {m?.roundLabel && <span className="chip chip-accent">{m.roundLabel}</span>}
        {m && week && m.scoringPeriodId !== week ? <span className="chip fresh-warn">Week {m.scoringPeriodId} scores</span> : null}
        {m?.nflStatusStale && <span className="chip fresh-warn">NFL status delayed</span>}
        {m && <span className={`status status-${m.status}`}>{statusLabel(m)}</span>}
      </div>

      {m ? (
        <>
          <div className={`margin ${m.margin > 0.005 ? 'up' : m.margin < -0.005 ? 'down' : ''}`}>{m.opponent ? marginText(m.margin) : 'Bye week'}</div>
          {proj && <div className={`proj ${signClass(m.projectedMargin)}`}>{proj}</div>}
          <WinChance card={card} />
          <div className="teams">
            <div className="side">
              <div className="tname">{m.me.name}</div>
              <div className="score">
                {pts(m.me.points)} <Delta value={m.me.points} />
              </div>
              {m.status !== 'unknown' && <div className="left">
                <b>{m.me.startersLeft}</b> left{m.me.startersPlaying ? ` · ${m.me.startersPlaying} playing` : ''}
              </div>}
            </div>
            <div className="vs">vs</div>
            <div className="side right">
              <div className="tname">{m.opponent?.name ?? '—'}</div>
              <div className="score">
                {m.opponent && <Delta value={m.opponent.points} invert />} {m.opponent ? pts(m.opponent.points) : '–'}
              </div>
              {m.opponent && m.status !== 'unknown' && (
                <div className="left">
                  <b>{m.opponent.startersLeft}</b> left{m.opponent.startersPlaying ? ` · ${m.opponent.startersPlaying} playing` : ''}
                </div>
              )}
            </div>
          </div>
          {m.matchupWeeks.length > 1 && (
            <div className="carry muted">
              This week {pts(m.me.pointsThisWeek)} – {pts(m.opponent?.pointsThisWeek)} · total includes earlier week{m.matchupWeeks.length > 2 ? 's' : ''}
            </div>
          )}
        </>
      ) : (
        <div className="unavailable">
          <div className="unavailable-title">{card.error === 'auth' ? 'ESPN login expired' : "Can't reach ESPN yet"}</div>
          <div className="muted">Retrying in {inSeconds(card.nextRetryAt, now)}</div>
        </div>
      )}

      {last && (
        <div className={`lastplay ${last.effect.signed >= 0 ? 'up' : 'down'}`}>
          <span className="muted">Last big play:</span> {last.play.name}{' '}
          <b>
            {last.effect.signed >= 0 ? '+' : '−'}
            {Math.abs(last.effect.signed).toFixed(1)}
          </b>{' '}
          <span className="muted">· {ago(last.play.at, playTime)}</span>
        </div>
      )}

      <div className="card-foot">
        <Freshness card={card} now={now} />
      </div>
    </button>
  );
}

export function Overview({ cards, now, playTime, pinned, onOpen, plays, week }: { cards: LeagueCard[]; now: number; playTime?: number; pinned: ReadonlySet<string>; onOpen: (leagueId: string) => void; plays: FeedPlay[]; week?: number }) {
  const { order, compact } = useContext(Preferences);
  const sections = {
    summary: week && <WeekSummary key="summary" cards={cards} week={week} />,
    games: week && <GameToWatch key="games" cards={cards} week={week} />,
    cards: <div key="cards" className={compact ? 'grid compact' : 'grid'}>
        {cards.map((c) => (
          <MatchupCard key={`${c.leagueId}:${c.matchup?.scoringPeriodId ?? ''}`} card={c} pinned={pinned.has(c.leagueId)} now={now} playTime={playTime} plays={plays} week={week} onOpen={() => onOpen(c.leagueId)} />
        ))}
      </div>,
  };
  return <div className="dashboard">{order.map(key => sections[key])}</div>;
}
