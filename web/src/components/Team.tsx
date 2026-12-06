import { useState, type CSSProperties } from 'react';
import type { PlayerSlot } from '../types';
import { espnLogo, localLogo, nflTeam } from '../teams';
import { gameWhen } from '../format';
import { nflTeamName } from '../../../worker/src/nflTeams';

const teamStyle = (abbr: string) => {
  const team = nflTeam(abbr);
  return team ? ({ '--team': team.accent, '--team-alt': team.alternate } as CSSProperties) : undefined;
};

/**
 * A 16px team logo. Source: the bundled copy, then ESPN's server, then a
 * plain team-colour dot. Needs --team / --team-alt from a parent for the dot.
 */
function TeamLogo({ abbr }: { abbr: string }) {
  const [src, setSrc] = useState<'local' | 'espn' | 'none'>('local');
  if (src === 'none') return <span className="team-dot" aria-hidden="true" />;
  return (
    <img
      className={`team-logo${nflTeam(abbr)?.darkLogo ? ' team-logo-dark' : ''}`}
      src={src === 'local' ? localLogo(abbr) : espnLogo(abbr)}
      // ESPN sends Access-Control-Allow-Origin: *, so the fallback is a CORS
      // request: the service worker sees its real status and caches only 200s.
      crossOrigin={src === 'espn' ? 'anonymous' : undefined}
      alt=""
      width={16}
      height={16}
      loading="lazy"
      decoding="async"
      onError={() => setSrc(src === 'local' ? 'espn' : 'none')}
    />
  );
}

/** A team abbreviation with its logo in front, on a faint team-colour tint. */
export function TeamTag({ abbr }: { abbr: string }) {
  const team = nflTeam(abbr);
  if (!team) return <span>{abbr}</span>;
  return (
    <span className="team" style={teamStyle(team.abbr)} title={nflTeamName(team.abbr)}>
      <TeamLogo key={team.abbr} abbr={team.abbr} />
      <span className="team-abbr">{team.abbr}</span>
    </span>
  );
}

/** Group header for a list sorted by team: logo, full name, player count. */
export function TeamHeader({ abbr, count }: { abbr: string; count: number }) {
  const team = nflTeam(abbr);
  return (
    <h3 className="team-header" style={team ? teamStyle(team.abbr) : undefined}>
      {team && <TeamLogo key={team.abbr} abbr={team.abbr} />}
      {nflTeamName(abbr)}
      <span className="header-meta">{count} {count === 1 ? 'player' : 'players'}</span>
    </h3>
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
