import { useMemo } from 'react';
import { buildRooting, gameKey, summarizeGame, type RootingPlayer } from '../../../worker/src/rooting';
import { gameWhen } from '../format';
import type { LeagueCard } from '../types';

function pickGame(cards: LeagueCard[], week: number) {
  const active = cards.filter(({ matchup: m, stale }) => !stale && m?.opponent &&
    !m.nflStatusStale && !m.scoringPeriodComplete && (m.status === 'live' || m.status === 'pre'));
  const groups = new Map<string, RootingPlayer[]>();
  for (const p of buildRooting(active, week).players) {
    if (!p.game || p.game.state === 'post') continue;
    const key = gameKey(p);
    const group = groups.get(key) ?? [];
    group.push(p);
    groups.set(key, group);
  }
  const games = [...groups.values()].map(players => {
    const impacts = players.flatMap(p => p.impacts);
    const leagues = new Set(impacts.map(i => i.leagueId)).size;
    const close = new Set(impacts.filter(i => Math.abs(i.margin) <= 5).map(i => i.leagueId)).size;
    return { players, leagues, close, summary: summarizeGame(players) };
  });
  return games.sort((a, b) =>
    Number(b.summary.game?.state === 'in') - Number(a.summary.game?.state === 'in') ||
    b.close - a.close || b.summary.swing - a.summary.swing || b.players.length - a.players.length
  )[0];
}

export function GameToWatch({ cards, week }: { cards: LeagueCard[]; week: number }) {
  const pick = useMemo(() => pickGame(cards, week), [cards, week]);
  if (!pick) return null;
  const { players, leagues, close, summary: { game, away, home } } = pick;
  if (!game || !away || !home) return null;
  return (
    <details className="watch" key={game.nflGameId}>
      <summary>
        <strong>Game to watch · {away.abbr} {away.score} @ {home.abbr} {home.score}</strong> · {gameWhen(game)}
        <span>{players.length} {players.length === 1 ? 'player' : 'players'} · {leagues} {leagues === 1 ? 'league' : 'leagues'} · {close} within 5 points</span>
      </summary>
      <p>Live games come first, then matchups within five points, then projected points remaining across both sides.</p>
      <ul className="game-day-list">
        {players.map(p => (
          <li key={p.key}>
            <b>{p.name}</b>
            {p.impacts.map(i => (
              <span key={i.leagueId} className={i.side === 'me' ? 'up' : 'down'}>
                {i.side === 'me' ? 'For you' : 'Against you'} · {i.leagueName}
              </span>
            ))}
          </li>
        ))}
      </ul>
    </details>
  );
}
