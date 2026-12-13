// Common data model (plan §5). Every adapter returns these shapes; the zod
// schemas are the contract tests run against. Runtime code must import only
// TYPES from here (`import type`) so zod stays out of the Worker bundle.
import { z } from 'zod';

export const ProviderSchema = z.enum(['espn', 'sleeper', 'yahoo']);
export type Provider = z.infer<typeof ProviderSchema>;

export const FetchErrorSchema = z.enum(['auth', 'rate_limited', 'upstream', 'timeout', 'parse']).nullable();
export type FetchError = z.infer<typeof FetchErrorSchema>;

export const LeagueConfigSchema = z.object({
  provider: ProviderSchema,
  leagueId: z.string().min(1),
  season: z.number().int(),
  myTeamId: z.string(),
  displayName: z.string(),
  scoringLabel: z.string().optional(),
  sortOrder: z.number(),
});
export type LeagueConfig = z.infer<typeof LeagueConfigSchema>;

export const GameSchema = z.object({
  nflGameId: z.string(),
  state: z.enum(['pre', 'in', 'post']),
  clock: z.string().optional(),
  period: z.number().optional(),
  opponent: z.string(),
  homeAway: z.enum(['home', 'away']),
  /** Live / final NFL score, from this player's team's side (absent before kickoff). */
  teamScore: z.number().optional(),
  opponentScore: z.number().optional(),
  kickoff: z.string(),
  /** Live only, when ESPN names who has the ball: true = this player's team, false = the opponent. */
  possession: z.boolean().optional(),
  /** Live only: the team with the ball is in the red zone (same for both teams; show it with possession). */
  redZone: z.boolean().optional(),
});
export type Game = z.infer<typeof GameSchema>;

export const PlayerSlotSchema = z.object({
  slot: z.string(),
  player: z
    .object({
      providerPlayerId: z.string(),
      name: z.string(),
      position: z.string(),
      nflTeam: z.string(),
      injuryStatus: z.string().optional(),
      crossIds: z.object({ espn: z.string().optional(), sleeper: z.string().optional(), yahoo: z.string().optional() }).optional(),
    })
    .nullable(),
  points: z.number(),
  projected: z.number().optional(),
  game: GameSchema.optional(),
  gameStatus: z.literal('unknown').optional(),
});
export type PlayerSlot = z.infer<typeof PlayerSlotSchema>;

export const TeamSideSchema = z.object({
  teamId: z.string(),
  name: z.string(),
  owner: z.string().optional(),
  logoUrl: z.string().optional(),
  points: z.number(),
  pointsThisWeek: z.number(),
  /** Comparable weekly values, only when ESPN sources disagree. */
  scoreDifference: z.object({
    starters: z.number().optional(),
    roster: z.number().optional(),
    period: z.number().optional(),
    live: z.number().optional(),
  }).optional(),
  projected: z.number().optional(),
  startersLeft: z.number().int(),
  startersPlaying: z.number().int(),
  startersDone: z.number().int(),
  starters: z.array(PlayerSlotSchema),
  bench: z.array(PlayerSlotSchema),
});
export type TeamSide = z.infer<typeof TeamSideSchema>;

export const MatchupSchema = z.object({
  scoringPeriodId: z.number().int(),
  matchupPeriodId: z.number().int(),
  matchupWeeks: z.array(z.number().int()).min(1),
  isPlayoff: z.boolean(),
  roundLabel: z.string().optional(),
  /**
   * Playoff period without a schedule entry for my team: 'pending' when the
   * round starts after the current NFL week (ESPN may not have set it yet),
   * otherwise 'none' (eliminated with no consolation game). Opponent is null.
   */
  noMatchup: z.enum(['pending', 'none']).optional(),
  me: TeamSideSchema,
  opponent: TeamSideSchema.nullable(),
  status: z.enum(['pre', 'live', 'final', 'unknown']),
  scoringPeriodComplete: z.literal(true).optional(),
  nflStatusStale: z.literal(true).optional(),
  /** When the NFL scoreboard behind this matchup's game info was fetched (ISO). */
  nflFetchedAt: z.string().optional(),
  margin: z.number(),
  projectedMargin: z.number().optional(),
  /** As named on the platform (used when the config gives no display name). */
  leagueName: z.string().optional(),
  /** Detected from the league's scoring settings, e.g. "Half PPR". */
  scoringLabel: z.string().optional(),
});
export type Matchup = z.infer<typeof MatchupSchema>;

const CoverageSchema = z.object({
  first: z.string(), last: z.string(), count: z.number().int(), scheduled: z.string().optional(),
  gaps: z.number().int(),
  latestGap: z.object({ from: z.string(), to: z.string() }).optional(),
  firstFinal: z.object({ me: z.number(), opponent: z.number(), at: z.string() }).optional(),
});
export type Coverage = z.infer<typeof CoverageSchema>;

export const LeagueCardSchema = z.object({
  provider: ProviderSchema,
  leagueId: z.string(),
  leagueName: z.string(),
  scoringLabel: z.string().optional(),
  matchup: MatchupSchema.nullable(),
  coverage: CoverageSchema.optional(),
  lastSuccessAt: z.string().nullable(),
  stale: z.boolean(),
  error: FetchErrorSchema,
  failCount: z.number().int(),
  nextRetryAt: z.string().nullable(),
});
export type LeagueCard = z.infer<typeof LeagueCardSchema>;

export const DashboardSchema = z.object({
  nflWeek: z.number().int(),
  generatedAt: z.string(),
  nextPollAt: z.string(),
  globalError: z.literal('auth').nullable().optional(),
  leagues: z.array(LeagueCardSchema),
  /** Remains true if the local replay clock is temporarily unavailable. */
  replayMode: z.literal(true).optional(),
  /** Present only in local replay mode (`pnpm dev:replay`): the recording's clock. */
  replay: z.object({
    virtualTime: z.string(),
    speed: z.number(),
    playing: z.boolean(),
    week: z.number().int(),
    start: z.string(),
    end: z.string(),
  }).optional(),
});
export type Dashboard = z.infer<typeof DashboardSchema>;

// ---- NFL game state (from the public ESPN NFL scoreboard) ----

export interface NflGame {
  id: string;
  state: 'pre' | 'in' | 'post';
  kickoff: string; // ISO
  clock?: string;
  period?: number;
  home: { teamId: string; abbr: string; score?: number };
  away: { teamId: string; abbr: string; score?: number };
  possessionTeamId?: string;
  redZone?: boolean;
}

export interface NflState {
  season: number;
  seasonType: number; // 1 pre, 2 regular, 3 post
  week: number;
  fetchedAt: string;
  games: NflGame[];
  anyLive: boolean;
  nextKickoff: string | null; // earliest 'pre' kickoff in the future
  stale?: boolean; // last-good scoreboard returned after a failed refresh
}

// ---- Adapter interface ----

export { AdapterError } from './errors';

export interface Adapter {
  provider: Provider;
  getMatchup(league: LeagueConfig, week: number | undefined, creds: unknown, nfl: NflState): Promise<Matchup>;
  listLeagues?(creds: unknown, season: number): Promise<LeagueConfig[]>;
}
