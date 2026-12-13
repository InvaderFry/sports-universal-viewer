// Cross-league rooting view (plan Phase 2). Pure and environment-agnostic:
// the web app computes it from the dashboard it already polls (no extra
// upstream calls), and /api/rooting serves the same thing.
//
// For every NFL player starting for me OR against me in any league this week:
// his impact in each league, signed from my point of view (+ helps me,
// − hurts me), using that league's own scoring (half vs. full PPR differ).
// Players are matched by provider player ID (same provider in v1; cross-
// provider IDs arrive with Sleeper/Yahoo in Phase 4).
import type { Game, LeagueCard, PlayerSlot } from './adapters/types';
import { remainingFor, remainingProjection } from './gameClock';
import { FREE_AGENTS, nflTeamName } from './nflTeams';

export type PlayerState = 'pre' | 'in' | 'post' | 'bye' | 'unknown';

export interface RootingImpact {
  provider: LeagueCard['provider'];
  leagueId: string;
  leagueName: string;
  scoringLabel?: string;
  /** 'me' = he starts for my team; 'opp' = he starts for my opponent. */
  side: 'me' | 'opp';
  slot: string;
  /** Platform-reported points in this league (always ≥ 0 unless negative scoring). */
  points: number;
  /** points × (+1 for me, −1 for opponent). */
  signed: number;
  projected?: number;
  /** Signed projected points still to come (0 once his game is final). */
  signedRemaining: number;
  /** My current margin in that matchup, for context ("this one is close"). */
  margin: number;
  stale?: boolean;
}

export interface RootingPlayer {
  key: string; // provider:playerId
  scoringPeriodId: number;
  name: string;
  position: string;
  nflTeam: string;
  injuryStatus?: string;
  game?: Game;
  /** When `game` was observed: the NFL scoreboard's fetch time (ms; 0 if unknown). */
  gameAsOf?: number;
  state: PlayerState;
  impacts: RootingImpact[];
  /** Sum of signed points across leagues, so far. */
  net: number;
  /** Sum of signed remaining projection (where he still moves my results, net). */
  netRemaining: number;
  /** Σ |signed remaining| across leagues: how much he can still move my matchups at all. */
  swing: number;
  /** Helps me in one league and hurts me in another. */
  conflicted: boolean;
}

export interface Rooting {
  players: RootingPlayer[];
  counts: { forMe: number; against: number; conflicted: number; stillToPlay: number; playing: number };
  /** Leagues left out because they have no matchup data (or a bye). */
  missingLeagues: string[];
  staleLeagues: string[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function buildRooting(cards: LeagueCard[], week?: number): Rooting {
  const byKey = new Map<string, RootingPlayer>();
  /** When each player's game info was observed: leagues refresh independently, so the freshest wins. */
  const gameAsOf = new Map<string, number>();
  const missing: string[] = [];
  const stale: string[] = [];

  for (const card of cards) {
    const m = card.matchup;
    if (!m || (week && m.scoringPeriodId !== week)) {
      missing.push(card.leagueName);
      continue;
    }
    if (card.stale) stale.push(card.leagueName);
    const asOf = card.lastSuccessAt ? Date.parse(card.lastSuccessAt) : 0;
    // Game freshness: when the NFL scoreboard was fetched (it is fetched before
    // the fantasy request, which can be slow), else the league's refresh time.
    const nflAsOf = m.nflFetchedAt ? Date.parse(m.nflFetchedAt) : asOf;
    const sides: [PlayerSlot[], 'me' | 'opp'][] = [[m.me.starters, 'me']];
    if (m.opponent) sides.push([m.opponent.starters, 'opp']);
    for (const [starters, side] of sides) {
      for (const s of starters) {
        if (!s.player) continue;
        const key = `${card.provider}:${s.player.providerPlayerId}`;
        const periodKey = `${m.scoringPeriodId}:${key}`;
        const sign = side === 'me' ? 1 : -1;
        const state = s.game?.state ?? s.gameStatus ?? 'bye';
        let p = byKey.get(periodKey);
        if (!p) {
          p = {
            key,
            scoringPeriodId: m.scoringPeriodId,
            name: s.player.name,
            position: s.player.position,
            nflTeam: s.player.nflTeam,
            ...(s.player.injuryStatus ? { injuryStatus: s.player.injuryStatus } : {}),
            ...(s.game ? { game: s.game } : {}),
            gameAsOf: nflAsOf,
            state,
            impacts: [],
            net: 0,
            netRemaining: 0,
            swing: 0,
            conflicted: false,
          };
          byKey.set(periodKey, p);
          gameAsOf.set(periodKey, asOf);
        } else {
          // Same player in another league. Injury news follows the freshest
          // refresh; the game follows the most advanced snapshot (a league can
          // refresh later yet still carry an older NFL scoreboard).
          const prevAsOf = gameAsOf.get(periodKey) ?? 0;
          if (asOf > prevAsOf) {
            if (s.player.injuryStatus) p.injuryStatus = s.player.injuryStatus;
            else delete p.injuryStatus;
            gameAsOf.set(periodKey, asOf);
          }
          const takeGame = s.game
            ? !p.game || newer({ game: s.game, asOf: nflAsOf }, { game: p.game, asOf: p.gameAsOf ?? 0 })
            : !p.game && nflAsOf > (p.gameAsOf ?? 0); // never trade a known game for "unknown"
          if (takeGame) {
            if (s.game) p.game = s.game;
            p.state = state;
            p.gameAsOf = nflAsOf;
          }
        }
        const rem = remainingProjection(s);
        p.impacts.push({
          provider: card.provider,
          leagueId: card.leagueId,
          leagueName: card.leagueName,
          ...(card.scoringLabel ? { scoringLabel: card.scoringLabel } : {}),
          side,
          slot: s.slot,
          points: s.points,
          signed: r2(sign * s.points),
          ...(s.projected !== undefined ? { projected: s.projected } : {}),
          signedRemaining: r2(sign * rem),
          margin: m.margin,
          ...(card.stale ? { stale: true } : {}),
        });
      }
    }
  }

  resolveGames([...byKey.values()]);

  const players = [...byKey.values()].map((p) => {
    p.impacts.sort((a, b) => (a.side === b.side ? a.leagueName.localeCompare(b.leagueName) : a.side === 'me' ? -1 : 1));
    p.net = r2(p.impacts.reduce((a, i) => a + i.signed, 0));
    p.netRemaining = r2(p.impacts.reduce((a, i) => a + i.signedRemaining, 0));
    p.swing = r2(p.impacts.reduce((a, i) => a + Math.abs(i.signedRemaining), 0));
    p.conflicted = p.impacts.some((i) => i.side === 'me') && p.impacts.some((i) => i.side === 'opp');
    return p;
  });

  return {
    players: sortRooting(players, 'swing'),
    counts: {
      forMe: players.filter((p) => p.impacts.some((i) => i.side === 'me')).length,
      against: players.filter((p) => p.impacts.some((i) => i.side === 'opp')).length,
      conflicted: players.filter((p) => p.conflicted).length,
      stillToPlay: players.filter((p) => p.state === 'pre').length,
      playing: players.filter((p) => p.state === 'in').length,
    },
    missingLeagues: missing,
    staleLeagues: stale,
  };
}

export type RootingSort = 'swing' | 'net' | 'kickoff' | 'team' | 'name' | 'game';

const STATE_ORDER: Record<PlayerState, number> = { in: 0, pre: 1, unknown: 2, post: 3, bye: 4 };

/**
 * swing   — most-swingy players still playing first (plan): live, then upcoming,
 *           each by how much they can still move my matchups; finished last.
 * net     — biggest net effect so far (|net|).
 * kickoff — by game time, live first.
 * team    — by NFL team full name A–Z (free agents last), most swing first within a team.
 * name    — by player name A–Z (so by first name).
 * game    — grouped by NFL game (see gameOrder).
 */
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
/** Team order: A–Z by full name ("Las Vegas Raiders" before "Los Angeles Chargers"), free agents last. */
const byTeam = (a: RootingPlayer, b: RootingPlayer) => {
  const [ta, tb] = [nflTeamName(a.nflTeam), nflTeamName(b.nflTeam)];
  return Number(ta === FREE_AGENTS) - Number(tb === FREE_AGENTS) || byName(ta, tb);
};

/** Group key for the game sort: the NFL game id, or 'none' for byes / unknown status. */
export const gameKey = (p: RootingPlayer) => p.game?.nflGameId ?? 'none';

const GAME_STATE_RANK = { in: 0, pre: 1, post: 2 } as const;
const NO_GAME_RANK = 3;
const GAME_PROGRESS = { pre: 1, in: 2, post: 3 } as const;
const gameProgress = (g: Game) => GAME_PROGRESS[g.state];

/**
 * Is snapshot a of a game newer than snapshot b? Games only move forward:
 * final > live > upcoming, then a later quarter; within the same state and
 * quarter (or when neither says more) the snapshot observed later wins.
 */
function newer(a: { game: Game; asOf: number }, b: { game: Game; asOf: number }): boolean {
  return (
    gameProgress(a.game) - gameProgress(b.game) ||
    (a.game.period ?? 0) - (b.game.period ?? 0) ||
    a.asOf - b.asOf
  ) > 0;
}

/** The most up-to-date snapshot of the game these players share. */
function latestGame(players: RootingPlayer[]): RootingPlayer | undefined {
  let best: RootingPlayer | undefined;
  for (const p of players) {
    if (!p.game) continue;
    if (!best || newer({ game: p.game, asOf: p.gameAsOf ?? 0 }, { game: best.game!, asOf: best.gameAsOf ?? 0 })) best = p;
  }
  return best;
}

/**
 * Leagues refresh independently, so two players in one NFL game can carry
 * different snapshots of it (one league says Q3, another already says Final).
 * Give every player in a game the newest snapshot, seen from their own side,
 * so the filters, labels, counts and game headers all agree. Done before
 * filtering, so a hidden player's newer snapshot still counts.
 */
function resolveGames(players: RootingPlayer[]): void {
  const byGame = new Map<string, RootingPlayer[]>();
  for (const p of players) if (p.game) byGame.set(`${p.scoringPeriodId}:${p.game.nflGameId}`, [...(byGame.get(`${p.scoringPeriodId}:${p.game.nflGameId}`) ?? []), p]);
  for (const group of byGame.values()) {
    const src = latestGame(group)!;
    const g = src.game!;
    for (const p of group) {
      // Every league's remaining impact follows the one resolved clock: each
      // keeps its own projection, scaled by how much of the game is left
      // (0 once final). Includes the source player's other leagues.
      for (const i of p.impacts) i.signedRemaining = r2((i.side === 'me' ? 1 : -1) * remainingFor(i.projected, g, p.position, i.points));
      if (p === src || !p.game) continue;
      const own = p.game;
      if (own.homeAway === g.homeAway) {
        p.game = { ...g };
      } else {
        // Same game from the other side: swap the scores and flip possession
        // (false always means the opponent has the ball: it is only set when
        // ESPN names a team). redZone is game-level, so it carries over as is.
        const { possession, teamScore, opponentScore, ...shared } = g;
        p.game = {
          ...shared,
          homeAway: own.homeAway,
          opponent: own.opponent,
          ...(opponentScore !== undefined ? { teamScore: opponentScore } : {}),
          ...(teamScore !== undefined ? { opponentScore: teamScore } : {}),
          ...(possession !== undefined ? { possession: !possession } : {}),
        };
      }
      p.gameAsOf = src.gameAsOf;
      p.state = g.state;
    }
  }
}

/**
 * Game sort: live games first, then upcoming by kickoff, then finished games,
 * then players with no game (bye / unknown). Games kicking off together are
 * ordered by how many points you still have riding on them. Inside a game the
 * away team's players come first (as in "ATL @ DET"), each by swing left.
 */
function gameOrder(players: RootingPlayer[]): RootingPlayer[] {
  const groups = new Map<string, RootingPlayer[]>();
  for (const p of players) groups.set(gameKey(p), [...(groups.get(gameKey(p)) ?? []), p]);
  const meta = new Map(
    [...groups].map(([k, ps]) => {
      const g = latestGame(ps)?.game;
      return [k, { rank: g ? GAME_STATE_RANK[g.state] : NO_GAME_RANK, kickoff: g?.kickoff ?? '', swing: ps.reduce((s, p) => s + p.swing, 0) }];
    }),
  );
  const side = (p: RootingPlayer) => (p.game?.homeAway === 'home' ? 1 : 0);
  return [...players].sort((a, b) => {
    const [ka, kb] = [gameKey(a), gameKey(b)];
    if (ka !== kb) {
      const [ma, mb] = [meta.get(ka)!, meta.get(kb)!];
      return ma.rank - mb.rank || ma.kickoff.localeCompare(mb.kickoff) || mb.swing - ma.swing || ka.localeCompare(kb);
    }
    return side(a) - side(b) || b.swing - a.swing || byName(a.name, b.name);
  });
}

export interface GameSummary {
  /** Absent for the bye / unknown group. */
  game?: Game;
  away?: { abbr: string; score?: number };
  home?: { abbr: string; score?: number };
  players: number;
  /** Signed points so far for you, summed over the players in this game. */
  net: number;
  /** Projected points still riding on this game. */
  swing: number;
}

/** Header data for one game group (players sharing gameKey). */
export function summarizeGame(players: RootingPlayer[]): GameSummary {
  const net = r2(players.reduce((s, p) => s + p.net, 0));
  const swing = r2(players.reduce((s, p) => s + p.swing, 0));
  const p = latestGame(players);
  const g = p?.game;
  if (!g || !p) return { players: players.length, net, swing };
  const mine = { abbr: p.nflTeam, ...(g.teamScore !== undefined ? { score: g.teamScore } : {}) };
  const theirs = { abbr: g.opponent, ...(g.opponentScore !== undefined ? { score: g.opponentScore } : {}) };
  const [away, home] = g.homeAway === 'home' ? [theirs, mine] : [mine, theirs];
  return { game: g, away, home, players: players.length, net, swing };
}

export function sortRooting(players: RootingPlayer[], by: RootingSort): RootingPlayer[] {
  if (by === 'game') return gameOrder(players);
  const cmp: Record<Exclude<RootingSort, 'game'>, (a: RootingPlayer, b: RootingPlayer) => number> = {
    swing: (a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state] || b.swing - a.swing || Math.abs(b.net) - Math.abs(a.net) || a.name.localeCompare(b.name),
    net: (a, b) => Math.abs(b.net) - Math.abs(a.net) || b.swing - a.swing || a.name.localeCompare(b.name),
    kickoff: (a, b) =>
      STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
      (a.game?.kickoff ?? '9').localeCompare(b.game?.kickoff ?? '9') ||
      b.swing - a.swing ||
      a.name.localeCompare(b.name),
    team: (a, b) => byTeam(a, b) || b.swing - a.swing || byName(a.name, b.name),
    name: (a, b) => byName(a.name, b.name) || b.swing - a.swing,
  };
  return [...players].sort(cmp[by]);
}

export type RootingFilter = 'all' | 'live' | 'remaining' | 'conflicts';

export function filterRooting(players: RootingPlayer[], f: RootingFilter): RootingPlayer[] {
  if (f === 'live') return players.filter((p) => p.state === 'in');
  if (f === 'remaining') return players.filter((p) => p.state === 'in' || p.state === 'pre' || p.state === 'unknown');
  if (f === 'conflicts') return players.filter((p) => p.conflicted);
  return players;
}
