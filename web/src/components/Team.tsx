import { useState, type CSSProperties } from 'react';
import type { PlayerSlot } from '../types';
import { espnLogo, localLogo, nflTeam } from '../teams';
import { gameWhen } from '../format';

/**
 * A team abbreviation with its 16px logo in front, on a faint team-colour tint.
 * Logo source: the bundled copy, then ESPN's server, then a plain colour dot.
 */
export function TeamTag({ abbr }: { abbr: string }) {
  const team = nflTeam(abbr);
  const [src, setSrc] = useState<'local' | 'espn' | 'none'>('local');
  if (!team) return <span>{abbr}</span>;
  const style = { '--team': team.accent, '--team-alt': team.alternate } as CSSProperties;
  return (
    <span className="team" style={style} title={team.abbr}>
      {src === 'none' ? (
        <span className="team-dot" aria-hidden="true" />
      ) : (
        <img
          className="team-logo"
          src={src === 'local' ? localLogo(team.abbr) : espnLogo(team.abbr)}
          alt=""
          width={16}
          height={16}
          loading="lazy"
          decoding="async"
          onError={() => setSrc(src === 'local' ? 'espn' : 'none')}
        />
      )}
      <span className="team-abbr">{team.abbr}</span>
    </span>
  );
}

/** "vs [logo] NYJ · Sun 1:00 PM", or "Bye" / "Game status unknown". */
export function GameLine({ game, unknown }: { game: PlayerSlot['game']; unknown?: boolean }) {
  if (!game) return <>{unknown ? 'Game status unknown' : 'Bye'}</>;
  return (
    <>
      {game.homeAway === 'home' ? 'vs' : '@'} <TeamTag abbr={game.opponent} /> · {gameWhen(game)}
    </>
  );
}
