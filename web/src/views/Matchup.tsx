import { ScoreCheck } from '../components/ScoreCheck';
import { useEffect, useRef } from 'react';
import type { LeagueCard, PlayerSlot } from '../types';
import { ago, errorText, injuryTag, marginText, noMatchupText, projText, pts, signClass } from '../format';
import { Delta } from '../components/Delta';
import { GameLine, TeamTag } from '../components/Team';

function Player({ s, align, mine }: { s: PlayerSlot | undefined; align: 'left' | 'right'; mine: boolean }) {
  if (!s) return <div className={`pl pl-${align}`} />;
  const g = s.game;
  const live = g?.state === 'in';
  return (
    <div className={`pl pl-${align} ${live ? 'pl-live' : ''} ${g?.state === 'post' ? 'pl-done' : ''}`}>
      <div className="pl-main">
        <div className="pl-name">
          {s.player ? s.player.name : <span className="muted">Empty</span>}
          {s.player?.injuryStatus && <span className="inj" title={s.player.injuryStatus}>{injuryTag(s.player.injuryStatus)}</span>}
        </div>
        <div className="pl-sub">
          {s.player && <span>{s.player.position} <TeamTag abbr={s.player.nflTeam} /></span>}
          <span className="pl-game">
            {s.player && <GameLine game={g} unknown={s.gameStatus === 'unknown'} />}
            {live && g?.possession && <span className="dot" title="Has the ball" aria-label="has the ball" />}
            {live && g?.possession && g?.redZone && <span className="rz" title="Red zone">RZ</span>}
          </span>
        </div>
      </div>
      <div className="pl-pts">
        <div className="pl-score">
          {align === 'right' && <Delta value={s.points} invert={!mine} />} {pts(s.points)} {align === 'left' && <Delta value={s.points} invert={!mine} />}
        </div>
        {s.projected !== undefined && <div className={`pl-proj ${s.projected <= -0.05 ? 'down' : ''}`}>{s.projected > -0.05 && s.projected < 0.05 ? '0.0' : s.projected.toFixed(1)}</div>}
      </div>
    </div>
  );
}

function Rows({ mine, theirs }: { mine: PlayerSlot[]; theirs: PlayerSlot[] }) {
  const n = Math.max(mine.length, theirs.length);
  return (
    <div className="rows">
      {Array.from({ length: n }, (_, i) => (
        <div className="row" key={i}>
          <Player key={`m${mine[i]?.player?.providerPlayerId ?? i}`} s={mine[i]} align="left" mine />
          <div className="slot">{mine[i]?.slot ?? theirs[i]?.slot}</div>
          <Player key={`o${theirs[i]?.player?.providerPlayerId ?? i}`} s={theirs[i]} align="right" mine={false} />
        </div>
      ))}
    </div>
  );
}

export function MatchupView({ card, pinned, onPin, now, onBack, onPrev, onNext, week }: { card: LeagueCard; pinned: boolean; onPin: () => void; now: number; onBack: () => void; onPrev?: () => void; onNext?: () => void; week?: number }) {
  const m = card.matchup;
  const touch = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onBack();
      if (e.key === 'ArrowLeft') onPrev?.();
      if (e.key === 'ArrowRight') onNext?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onBack, onPrev, onNext]);

  return (
    <div
      className="detail"
      onTouchStart={(e) => (touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY })}
      onTouchEnd={(e) => {
        const t = touch.current;
        touch.current = null;
        if (!t) return;
        const dx = e.changedTouches[0].clientX - t.x;
        const dy = e.changedTouches[0].clientY - t.y;
        if (Math.abs(dx) > 70 && Math.abs(dx) > 2 * Math.abs(dy)) (dx < 0 ? onNext : onPrev)?.();
      }}
    >
      <div className="detail-nav">
        <button className="btn" onClick={onBack}>‹ All matchups</button>
        <div className="detail-arrows">
          <button className="btn" onClick={onPrev} disabled={!onPrev} aria-label="Previous matchup">‹</button>
          <button className="btn" onClick={onNext} disabled={!onNext} aria-label="Next matchup">›</button>
        </div>
      </div>

      <div className="detail-head">
        <div className="league">
          {card.leagueName} {card.scoringLabel && <span className="chip">{card.scoringLabel}</span>} {m?.roundLabel && <span className="chip chip-accent">{m.roundLabel}</span>}
        </div>
        <button className="btn" aria-pressed={pinned} onClick={onPin}>{pinned ? 'Unpin league' : 'Pin league'}</button>
        <div className={`fresh fresh-${card.error ? 'bad' : card.stale ? 'warn' : 'ok'}`}>
          {card.error ? `${errorText(card.error)} · ` : ''}updated {ago(card.lastSuccessAt, now)}
        </div>
      </div>

      {!m ? (
        <p className="muted">No data for this league yet.</p>
      ) : m.noMatchup ? (
        <p className="muted">{m.me.name}: {noMatchupText(m)}</p>
      ) : (
        <>
          {week && m.scoringPeriodId !== week ? <p className="fresh-warn">Showing week {m.scoringPeriodId} scores for this league.</p> : null}
          {m.status === 'unknown' && <p className="muted">NFL game status is unknown. Fantasy points are still available.</p>}
          {m.nflStatusStale && <p className="fresh-warn">NFL game status is delayed. Showing the last available clocks.</p>}
          {m.scoringPeriodComplete && <p className="muted">This week is complete. The matchup continues next week.</p>}
          <div className="scoreboard">
            <div className="sb-side">
              <div className="tname">{m.me.name}</div>
              <div className="score big">
                {pts(m.me.points)} <Delta value={m.me.points} />
              </div>
              <div className="muted">proj <span className={`pv ${signClass(m.projectedMargin)}`}>{m.me.projected?.toFixed(1) ?? '–'}</span>{m.status !== 'unknown' && ` · ${m.me.startersLeft} left · ${m.me.startersPlaying} playing`}</div>
            </div>
            <div className="sb-mid">
              <div className={`margin ${m.margin > 0.005 ? 'up' : m.margin < -0.005 ? 'down' : ''}`}>{m.opponent ? marginText(m.margin) : 'Bye'}</div>
              <div className={`proj ${signClass(m.projectedMargin)}`}>{projText(m.projectedMargin)}</div>
            </div>
            <div className="sb-side right">
              <div className="tname">{m.opponent?.name ?? '—'}</div>
              <div className="score big">
                {m.opponent && <Delta value={m.opponent.points} invert />} {m.opponent ? pts(m.opponent.points) : '–'}
              </div>
              {m.opponent && <div className="muted">proj <span className={`pv ${signClass(m.projectedMargin === undefined ? undefined : -m.projectedMargin)}`}>{m.opponent.projected?.toFixed(1) ?? '–'}</span>{m.status !== 'unknown' && ` · ${m.opponent.startersLeft} left · ${m.opponent.startersPlaying} playing`}</div>}
            </div>
          </div>
          {m.matchupWeeks.length > 1 && (
            <p className="muted carry">
              Week {m.matchupWeeks.indexOf(m.scoringPeriodId) + 1} of {m.matchupWeeks.length}: this week {pts(m.me.pointsThisWeek)} – {pts(m.opponent?.pointsThisWeek)}. Lineups below are this week's.
            </p>
          )}

          <ScoreCheck matchup={m} />
          <h2 className="section">Starters</h2>
          <Rows mine={m.me.starters} theirs={m.opponent?.starters ?? []} />

          <details className="bench">
            <summary>Bench</summary>
            <Rows mine={m.me.bench} theirs={m.opponent?.bench ?? []} />
          </details>
        </>
      )}
    </div>
  );
}
