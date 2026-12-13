// Keep browser-only estimates out of the Worker API and stored snapshots.
import type { LeagueCard as ApiCard, Dashboard as ApiDashboard } from '../../worker/src/adapters/types';
export type { Matchup, TeamSide, PlayerSlot, FetchError } from '../../worker/src/adapters/types';

export type Estimate = { win: number; gain: number; loss: number };
export type LeagueCard = ApiCard & { estimate?: Estimate };
export type Dashboard = Omit<ApiDashboard, 'leagues'> & { leagues: LeagueCard[] };
