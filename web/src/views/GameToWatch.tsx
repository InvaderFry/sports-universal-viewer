import { useContext } from 'react';
import { Preferences } from '../preferences';
import { useMemo } from 'react';
import { buildRooting, gameKey, summarizeGame, type RootingPlayer } from '../../../worker/src/rooting';
import { gameWhen } from '../format';
import type { LeagueCard } from '../types';

function pickGame(cards: LeagueCard[], week: number, threshold: number, weights: Record<string, number>) {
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
    const tight = new Set(impacts.filter(i => Math.abs(i.margin) <= threshold).map(i => i.leagueId));
    const close = tight.size;
    const priority = [...tight].reduce((sum, id) => sum + (weights[id] ?? 1), 0);
    const swing = impacts.reduce((sum, i) => sum + Math.abs(i.signedRemaining) * (weights[i.leagueId] ?? 1), 0);
    return { players, leagues, close, priority, swing, summary: summarizeGame(players) };
  });
  return games.sort((a, b) =>
    Number(b.summary.game?.state === 'in') - Number(a.summary.game?.state === 'in') ||
    b.priority - a.priority || b.swing - a.swing || b.players.length - a.players.length
  )[0];
}

export function GameToWatch({ cards, week }: { cards: LeagueCard[]; week: number }) {
  const { close: threshold, weights } = useContext(Preferences);
  const pick = useMemo(() => pickGame(cards, week, threshold, weights), [cards, week, threshold, weights]);
  if (!pick) return null;
  const { players, leagues, close, summary: { game, away, home } } = pick;
  if (!game || !away || !home) return null;
  return (
    <details className="watch" key={game.nflGameId}>
      <summary>
        <strong>Game to watch · {away.abbr} {away.score} @ {home.abbr} {home.score}</strong> · {gameWhen(game)}
        <span>{players.length} {players.length === 1 ? 'player' : 'players'} · {leagues} {leagues === 1 ? 'league' : 'leagues'} · {close} within {threshold} points</span>
      </summary>
      <p>Live games come first, then close matchups, then projected points remaining. League importance weights both tiebreakers.</p>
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
