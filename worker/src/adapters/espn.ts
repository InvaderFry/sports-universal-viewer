// ESPN fantasy football adapter (plan §6). ESPN's API is unofficial; every
// mapping below is marked VERIFY until confirmed against a recorded fixture.
//
// Structure:
//   - pure functions (parse*/summarize*) : raw JSON + context → common model
//   - EspnClient                          : HTTP + caching, no parsing logic
import { AdapterError } from './errors';
import type { Adapter, LeagueConfig, Matchup, NflState, PlayerSlot, TeamSide } from './types';
import { gamesByTeamId } from '../nflState';
import { remainingProjection } from '../gameClock';
import { fetchJson, type FetchJsonResult } from '../http';

export const ESPN_BASE = 'https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl';

export interface EspnCreds {
  espnS2: string;
  swid: string;
}

// ---------- static maps ----------

/** lineupSlotId → our slot label. VERIFY against mSettings.rosterSettings.lineupSlotCounts. */
export const LINEUP_SLOTS: Record<number, string> = {
  0: 'QB', 1: 'TQB', 2: 'RB', 3: 'FLEX', 4: 'WR', 5: 'FLEX', 6: 'TE', 7: 'SFLEX',
  8: 'DT', 9: 'DE', 10: 'LB', 11: 'DL', 12: 'CB', 13: 'S', 14: 'DB', 15: 'DP',
  16: 'DST', 17: 'K', 18: 'P', 19: 'HC', 20: 'BE', 21: 'IR', 23: 'FLEX', 24: 'ER', 25: 'RK',
};
const BENCH_SLOTS = new Set([20, 21]);
/** Display order for starters (ESPN's lineup order). */
const SLOT_ORDER = [0, 1, 2, 4, 6, 3, 5, 23, 7, 16, 17, 8, 9, 10, 11, 12, 13, 14, 15, 18, 19, 24, 25];

/** defaultPositionId → position. */
export const POSITIONS: Record<number, string> = { 1: 'QB', 2: 'RB', 3: 'WR', 4: 'TE', 5: 'K', 7: 'P', 9: 'DT', 10: 'DE', 11: 'LB', 12: 'CB', 13: 'S', 14: 'HC', 16: 'DST' };

/** proTeamId → NFL abbreviation. proTeamId equals the NFL team id on ESPN's site API. */
export const PRO_TEAMS: Record<number, string> = {
  0: 'FA', 1: 'ATL', 2: 'BUF', 3: 'CHI', 4: 'CIN', 5: 'CLE', 6: 'DAL', 7: 'DEN', 8: 'DET', 9: 'GB',
  10: 'TEN', 11: 'IND', 12: 'KC', 13: 'LV', 14: 'LAR', 15: 'MIA', 16: 'MIN', 17: 'NE', 18: 'NO',
  19: 'NYG', 20: 'NYJ', 21: 'PHI', 22: 'ARI', 23: 'PIT', 24: 'LAC', 25: 'SF', 26: 'SEA', 27: 'TB',
  28: 'WSH', 29: 'CAR', 30: 'JAX', 33: 'BAL', 34: 'HOU',
};

// ---------- settings ----------

export interface EspnLeagueSummary {
  leagueId: string;
  season: number;
  leagueName: string;
  currentScoringPeriod: number;
  currentMatchupPeriod: number;
  scoringLabel: string;
  teams: { teamId: string; name: string; abbrev?: string; owner?: string; ownerIds: string[] }[];
  /** matchupPeriodId → scoringPeriodIds */
  matchupPeriods: Record<string, number[]>;
  regularSeasonMatchupPeriods: number;
  playoff: {
    teamCount?: number;
    /** Weeks per round when uniform; undefined when rounds differ (see lengthByRound). */
    matchupPeriodLength?: number;
    /** ESPN's playoffMatchupPeriodLengthByRound, e.g. {"1":1,"2":2} (two-week final). */
    lengthByRound?: Record<string, number>;
    firstMatchupPeriod: number;
    firstScoringPeriod?: number;
    rounds: { matchupPeriodId: number; scoringPeriods: number[] }[];
    /** Any other playoff-ish fields ESPN returned, verbatim, for the Phase 0 report. */
    rawFields: Record<string, unknown>;
  };
}

function teamName(t: any): string {
  // Newer responses have `name`; older ones split location + nickname.
  return String(t?.name ?? `${t?.location ?? ''} ${t?.nickname ?? ''}`).trim() || `Team ${t?.id}`;
}

/** Points per reception (statId 53) → a label like "Half PPR". */
export function scoringLabelFrom(settings: any): string {
  const items: any[] = settings?.scoringSettings?.scoringItems ?? [];
  const rec = items.find((i) => i.statId === 53);
  const ppr = rec ? Number(rec.points ?? 0) : 0;
  if (ppr === 1) return 'PPR';
  if (ppr === 0.5) return 'Half PPR';
  if (ppr === 0) return 'Standard';
  return `${ppr} PPR`;
}

/** Pure: mSettings + mTeam response → summary. */
export function summarizeLeagueSettings(raw: any): EspnLeagueSummary {
  const s = raw?.settings;
  if (!s?.scheduleSettings) throw new AdapterError('parse', 'settings: missing settings.scheduleSettings');
  const sched = s.scheduleSettings;
  const matchupPeriods: Record<string, number[]> = sched.matchupPeriods ?? {};
  const regular = Number(sched.matchupPeriodCount ?? 0);
  const members: any[] = raw.members ?? [];
  const memberName = (id: string) => {
    const m = members.find((x) => x.id === id);
    return m ? String(m.displayName ?? `${m.firstName ?? ''} ${m.lastName ?? ''}`).trim() : undefined;
  };
  const rounds = Object.entries(matchupPeriods)
    .map(([k, v]) => ({ matchupPeriodId: Number(k), scoringPeriods: v as number[] }))
    .filter((r) => r.matchupPeriodId > regular)
    .sort((a, b) => a.matchupPeriodId - b.matchupPeriodId);
  const rawFields: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(sched)) if (k !== 'matchupPeriods' && /playoff|matchupPeriod/i.test(k)) rawFields[k] = v;
  return {
    leagueId: String(raw.id),
    season: Number(raw.seasonId),
    leagueName: String(s.name ?? `League ${raw.id}`),
    currentScoringPeriod: Number(raw.scoringPeriodId ?? raw.status?.latestScoringPeriod ?? 0),
    currentMatchupPeriod: Number(raw.status?.currentMatchupPeriod ?? 0),
    scoringLabel: scoringLabelFrom(s),
    teams: (raw.teams ?? []).map((t: any) => {
      const ownerIds: string[] = (t.owners ?? []).map(String);
      return {
        teamId: String(t.id),
        name: teamName(t),
        abbrev: t.abbrev,
        owner: memberName(t.primaryOwner ?? ownerIds[0]),
        ownerIds,
      };
    }),
    matchupPeriods,
    regularSeasonMatchupPeriods: regular,
    playoff: {
      teamCount: sched.playoffTeamCount,
      matchupPeriodLength: sched.variablePlayoffMatchupPeriodLength ? undefined : sched.playoffMatchupPeriodLength,
      ...(sched.playoffMatchupPeriodLengthByRound && Object.keys(sched.playoffMatchupPeriodLengthByRound).length
        ? { lengthByRound: sched.playoffMatchupPeriodLengthByRound }
        : {}),
      firstMatchupPeriod: regular + 1,
      firstScoringPeriod: rounds[0]?.scoringPeriods[0],
      rounds,
      rawFields,
    },
  };
}

/** matchupPeriodId containing a scoring period (never assume week == matchup number). */
export function matchupPeriodFor(summary: Pick<EspnLeagueSummary, 'matchupPeriods'>, scoringPeriodId: number): number {
  for (const [mp, weeks] of Object.entries(summary.matchupPeriods)) if (weeks.includes(scoringPeriodId)) return Number(mp);
  return scoringPeriodId; // regular season fallback when the map is missing
}

/** Find my team: config first, then SWID ↔ teams[].owners (onboarding fallback). */
export function resolveMyTeamId(summary: EspnLeagueSummary, configured: string, swid?: string): string {
  if (configured) return configured;
  const norm = (x: string) => x.replace(/[{}]/g, '').toLowerCase();
  const t = swid ? summary.teams.find((t) => t.ownerIds.some((o) => norm(o) === norm(swid))) : undefined;
  if (!t) throw new AdapterError('parse', 'myTeamId not configured and SWID matches no team owner');
  return t.teamId;
}

// ---------- live matchup ----------

function playerStat(player: any, week: number, source: 0 | 1): number | undefined {
  const st = (player?.stats ?? []).find(
    (s: any) => s.scoringPeriodId === week && s.statSourceId === source && (s.statSplitTypeId ?? 1) === 1,
  );
  return typeof st?.appliedTotal === 'number' ? st.appliedTotal : undefined;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function parseEntry(entry: any, week: number, games: ReturnType<typeof gamesByTeamId> | null): PlayerSlot & { _slotId: number } {
  const slotId = Number(entry.lineupSlotId);
  const pool = entry.playerPoolEntry;
  const p = pool?.player;
  const proTeamId = Number(p?.proTeamId ?? 0);
  const nflTeam = PRO_TEAMS[proTeamId] ?? String(proTeamId);
  const points = Number(pool?.appliedStatTotal ?? playerStat(p, week, 0) ?? 0);
  const projected = playerStat(p, week, 1);
  const slot: PlayerSlot & { _slotId: number } = {
    _slotId: slotId,
    slot: LINEUP_SLOTS[slotId] ?? `S${slotId}`,
    player: p
      ? {
          providerPlayerId: String(p.id ?? entry.playerId),
          name: String(p.fullName ?? 'Unknown'),
          position: POSITIONS[Number(p.defaultPositionId)] ?? String(p.defaultPositionId),
          nflTeam,
          ...(p.injuryStatus && p.injuryStatus !== 'ACTIVE' ? { injuryStatus: String(p.injuryStatus) } : {}),
          crossIds: { espn: String(p.id ?? entry.playerId) },
        }
      : null,
    points: round2(points),
    ...(projected !== undefined ? { projected: round2(projected) } : {}),
  };
  if (!games && p && proTeamId) slot.gameStatus = 'unknown';
  const g = games?.get(String(proTeamId));
  if (g) {
    const opp = g.side === 'home' ? g.game.away : g.game.home;
    const own = g.side === 'home' ? g.game.home : g.game.away;
    slot.game = {
      nflGameId: g.game.id,
      state: g.game.state,
      opponent: opp.abbr,
      homeAway: g.side,
      kickoff: g.game.kickoff,
      ...(own.score !== undefined ? { teamScore: own.score } : {}),
      ...(opp.score !== undefined ? { opponentScore: opp.score } : {}),
      ...(g.game.clock ? { clock: g.game.clock } : {}),
      ...(g.game.period ? { period: g.game.period } : {}),
      ...(g.game.state === 'in' && g.game.possessionTeamId ? { possession: g.game.possessionTeamId === String(proTeamId) } : {}),
      // Game-level, the same for both teams: "the team with the ball is in the red zone".
      ...(g.game.state === 'in' && g.game.redZone !== undefined && g.game.possessionTeamId ? { redZone: g.game.redZone } : {}),
    };
  }
  return slot;
}

function parseSide(side: any, ctx: { week: number; matchupWeeks: number[]; summary: EspnLeagueSummary; games: ReturnType<typeof gamesByTeamId> | null }): TeamSide {
  const teamId = String(side.teamId);
  const info = ctx.summary.teams.find((t) => t.teamId === teamId);
  const entries: any[] = side.rosterForCurrentScoringPeriod?.entries ?? [];
  const slots = entries.map((e) => parseEntry(e, ctx.week, ctx.games));
  const starters = slots
    .filter((s) => !BENCH_SLOTS.has(s._slotId))
    .sort((a, b) => SLOT_ORDER.indexOf(a._slotId) - SLOT_ORDER.indexOf(b._slotId));
  const bench = slots.filter((s) => BENCH_SLOTS.has(s._slotId));
  const strip = ({ _slotId, ...rest }: PlayerSlot & { _slotId: number }): PlayerSlot => rest;

  // Starter game states. A starter whose team has no game (bye) counts as done.
  let left = 0, playing = 0, done = 0;
  let projThisWeek = 0;
  for (const s of starters) {
    if (!s.player || s.gameStatus === 'unknown') continue;
    const st = s.game?.state ?? 'post';
    if (st === 'pre') left++;
    else if (st === 'in') playing++;
    else done++;
    const proj = s.projected ?? 0;
    projThisWeek += st === 'post' ? s.points : st === 'pre' ? proj : s.points + remainingProjection(s);
  }

  const starterSum = starters.reduce((a, s) => a + s.points, 0);
  const score = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? round2(value) : undefined;
  // A playoff total can include another week. Compare only values with
  // the same scope, and ignore totalPoints (often zero during a live game).
  const weekly = {
    starters: starters.some(s => s.player) ? round2(starterSum) : undefined,
    roster: score(side.rosterForCurrentScoringPeriod?.appliedStatTotal),
    period: score(side.pointsByScoringPeriod?.[String(ctx.week)]),
    live: ctx.matchupWeeks.length === 1 ? score(side.totalPointsLive) : undefined,
  };
  // During play the period map can lag the lineup. In multi-week
  // rounds the live total is cumulative, so use this week's starters.
  const inProgress = !ctx.games || playing > 0 || left > 0;
  const pointsThisWeek = weekly.roster ?? (inProgress ? weekly.live ?? weekly.starters : undefined)
    ?? weekly.period ?? weekly.live ?? weekly.starters ?? 0;
  const differs = Object.values(weekly).some(value => value !== undefined && value !== pointsThisWeek);

  // Cumulative across a multi-week matchup. VERIFY whether totalPointsLive is
  // already cumulative in two-week playoff rounds; until then, sum prior weeks
  // from pointsByScoringPeriod and add the live current week.
  const priorWeeks = ctx.matchupWeeks.filter((w) => w < ctx.week);
  let points: number;
  let priorPoints = 0;
  if (priorWeeks.length > 0 && side.pointsByScoringPeriod) {
    priorPoints = priorWeeks.reduce((a, w) => a + Number(side.pointsByScoringPeriod[String(w)] ?? 0), 0);
    points = priorPoints + pointsThisWeek;
  } else {
    points = Number(side.totalPointsLive ?? side.totalPoints ?? pointsThisWeek);
  }

  const espnProj = typeof side.totalProjectedPointsLive === 'number' ? side.totalProjectedPointsLive : undefined;
  const projected = priorWeeks.length === 0 && espnProj !== undefined ? espnProj : ctx.games ? priorPoints + projThisWeek : undefined;

  return {
    teamId,
    name: info?.name ?? `Team ${teamId}`,
    ...(info?.owner ? { owner: info.owner } : {}),
    points: round2(points),
    pointsThisWeek: round2(pointsThisWeek),
    ...(differs ? { scoreDifference: weekly } : {}),
    ...(projected !== undefined ? { projected: round2(projected) } : {}),
    startersLeft: left,
    startersPlaying: playing,
    startersDone: done,
    starters: starters.map(strip),
    bench: bench.map(strip),
  };
}

/** Pure: live response (mMatchupScore+mScoreboard) + settings summary → Matchup. */
export function parseEspnMatchup(
  live: any,
  summary: EspnLeagueSummary,
  opts: { myTeamId: string; scoringPeriodId: number; nfl: NflState; now?: number },
): Matchup {
  if (!Array.isArray(live?.schedule)) throw new AdapterError('parse', 'live: missing schedule[]');
  const week = opts.scoringPeriodId;
  const mp = matchupPeriodFor(summary, week);
  const matchupWeeks = summary.matchupPeriods[String(mp)] ?? [week];
  const entry = live.schedule.find(
    (m: any) => m.matchupPeriodId === mp && (String(m.home?.teamId) === opts.myTeamId || String(m.away?.teamId) === opts.myTeamId),
  );
  const games = scoreboardAvailable(opts.nfl, summary.season, week, opts.now ?? Date.now()) ? gamesByTeamId(opts.nfl) : null;
  const ctx = { week, matchupWeeks, summary, games };
  if (!entry) {
    // Missing in the regular season means the data is wrong. In the playoffs it
    // means my team has no game this round (eliminated without a consolation
    // game), or ESPN has not created the next round's matchups yet.
    if (mp <= summary.regularSeasonMatchupPeriods) {
      throw new AdapterError('parse', `no schedule entry for team ${opts.myTeamId} in matchup period ${mp}`);
    }
    return noMatchup(summary, opts, { week, mp, matchupWeeks, ctx });
  }
  const iAmHome = String(entry.home?.teamId) === opts.myTeamId;
  const meRaw = iAmHome ? entry.home : entry.away;
  const oppRaw = iAmHome ? entry.away : entry.home;
  const me = parseSide(meRaw, ctx);
  const opponent = oppRaw ? parseSide(oppRaw, ctx) : null;

  const isPlayoff = (entry.playoffTierType && entry.playoffTierType !== 'NONE') || mp > summary.regularSeasonMatchupPeriods;
  const weekIdx = matchupWeeks.indexOf(week) + 1;
  let roundLabel: string | undefined;
  if (isPlayoff) {
    const round = mp - summary.regularSeasonMatchupPeriods;
    const totalRounds = summary.playoff.rounds.length || round;
    const fromEnd = totalRounds - round; // 0 = final
    const consolation = entry.playoffTierType && entry.playoffTierType !== 'WINNERS_BRACKET' && entry.playoffTierType !== 'NONE';
    const name = consolation
      ? `Consolation round ${round}`
      : (['Final', 'Semifinal', 'Quarterfinal'][fromEnd] ?? `Playoffs round ${round}`);
    roundLabel = name + (matchupWeeks.length > 1 ? `, week ${weekIdx} of ${matchupWeeks.length}` : '');
  }

  const all = [...me.starters, ...(opponent?.starters ?? [])].filter((s) => s.player);
  const anyIn = all.some((s) => s.game?.state === 'in');
  const allPost = all.length
    ? all.every((s) => (s.game?.state ?? 'post') === 'post')
    : opts.nfl.games.every((g) => g.state === 'post');
  const nonePlayed = all.every((s) => s.game?.state === 'pre');
  const lastWeek = weekIdx === matchupWeeks.length;
  const status: Matchup['status'] = games === null ? 'unknown' : anyIn ? 'live' : allPost && lastWeek ? 'final' : nonePlayed && weekIdx <= 1 ? 'pre' : 'live';

  return {
    scoringPeriodId: week,
    matchupPeriodId: mp,
    matchupWeeks,
    isPlayoff: Boolean(isPlayoff),
    ...(roundLabel ? { roundLabel } : {}),
    me,
    opponent,
    status,
    ...(games && allPost && !lastWeek ? { scoringPeriodComplete: true as const } : {}),
    ...(games && opts.nfl.stale ? { nflStatusStale: true as const } : {}),
    ...(games ? { nflFetchedAt: opts.nfl.fetchedAt } : {}),
    margin: round2(me.points - (opponent?.points ?? 0)),
    leagueName: summary.leagueName,
    scoringLabel: summary.scoringLabel,
    ...(opponent && me.projected !== undefined && opponent.projected !== undefined
      ? { projectedMargin: round2(me.projected - opponent.projected) }
      : {}),
  };
}

/** A playoff period with no schedule entry for my team: an empty card, never an error. */
function noMatchup(
  summary: EspnLeagueSummary,
  opts: { myTeamId: string; nfl: NflState },
  p: { week: number; mp: number; matchupWeeks: number[]; ctx: Parameters<typeof parseSide>[1] },
): Matchup {
  // ESPN fills in a round once the previous one is scored, so a round that
  // starts after the current NFL week may simply not exist yet.
  const pending = opts.nfl.season === summary.season && Math.min(...p.matchupWeeks) > opts.nfl.week;
  const me = parseSide({ teamId: opts.myTeamId }, p.ctx);
  return {
    scoringPeriodId: p.week,
    matchupPeriodId: p.mp,
    matchupWeeks: p.matchupWeeks,
    isPlayoff: true,
    roundLabel: pending ? 'Bracket not set' : 'No playoff game',
    noMatchup: pending ? 'pending' : 'none',
    me: { ...me, points: 0, pointsThisWeek: 0 },
    opponent: null,
    status: pending ? 'pre' : 'final',
    margin: 0,
    leagueName: summary.leagueName,
    scoringLabel: summary.scoringLabel,
  };
}

const SCOREBOARD_FALLBACK_MAX_AGE_MS = 2 * 60_000;

function scoreboardAvailable(nfl: NflState, season: number, week: number, now: number): boolean {
  return nfl.season === season && nfl.week === week && nfl.games.length > 0 &&
    (!nfl.stale || now - Date.parse(nfl.fetchedAt) <= SCOREBOARD_FALLBACK_MAX_AGE_MS);
}

// ---------- HTTP client ----------

export function espnHeaders(creds: EspnCreds): Record<string, string> {
  return { Cookie: `espn_s2=${creds.espnS2}; SWID=${creds.swid}` };
}

export function settingsUrl(league: Pick<LeagueConfig, 'leagueId' | 'season'>, base = ESPN_BASE): string {
  return `${base}/seasons/${league.season}/segments/0/leagues/${league.leagueId}?view=mSettings&view=mTeam`;
}

export function liveUrl(league: Pick<LeagueConfig, 'leagueId' | 'season'>, scoringPeriodId: number, base = ESPN_BASE): string {
  return `${base}/seasons/${league.season}/segments/0/leagues/${league.leagueId}?scoringPeriodId=${scoringPeriodId}&view=mMatchupScore&view=mScoreboard`;
}

/**
 * X-Fantasy-Filter limiting schedule[] to one matchup period and, when known,
 * to my team's matchup. Measured on a real 12-team league (2026 wk 12):
 * period-only 476 KB → period+team 90 KB. Both views are needed: mMatchupScore
 * alone omits playerPoolEntry (names, per-player points).
 */
export function liveFilter(matchupPeriodId: number, teamId?: string): string {
  return JSON.stringify({
    schedule: {
      filterMatchupPeriodIds: { value: [matchupPeriodId] },
      ...(teamId ? { filterTeamIds: { value: [Number(teamId)] } } : {}),
    },
  });
}

export interface EspnFetchTimings {
  settings?: { upstreamMs: number; bytes: number; cached: boolean };
  live?: { upstreamMs: number; bytes: number };
}

/** Only the settings fields the parser reads (a few KB; stored in the league's Durable Object). */
export function slimSettings(raw: any): any {
  return {
    id: raw.id,
    seasonId: raw.seasonId,
    scoringPeriodId: raw.scoringPeriodId,
    status: { currentMatchupPeriod: raw.status?.currentMatchupPeriod, latestScoringPeriod: raw.status?.latestScoringPeriod },
    settings: {
      name: raw.settings?.name,
      scheduleSettings: raw.settings?.scheduleSettings,
      scoringSettings: { scoringItems: (raw.settings?.scoringSettings?.scoringItems ?? []).filter((i: any) => i.statId === 53) },
    },
    teams: (raw.teams ?? []).map((t: any) => ({ id: t.id, name: t.name, location: t.location, nickname: t.nickname, abbrev: t.abbrev, owners: t.owners, primaryOwner: t.primaryOwner })),
    members: (raw.members ?? []).map((m: any) => ({ id: m.id, displayName: m.displayName, firstName: m.firstName, lastName: m.lastName })),
  };
}

/** HTTP only; no caching (the Cache API is unavailable behind Cloudflare Access). */
export class EspnClient {
  constructor(
    private creds: EspnCreds,
    /** `base` replaces ESPN_BASE (local replay mode only). */
    private opts: { timeoutMs?: number; base?: string } = {},
  ) {}

  private get timeoutMs() {
    return this.opts.timeoutMs ?? 6000;
  }

  async fetchSettings(league: Pick<LeagueConfig, 'leagueId' | 'season'>, timings?: EspnFetchTimings): Promise<any> {
    const res = await fetchJson(settingsUrl(league, this.opts.base), { headers: espnHeaders(this.creds), timeoutMs: this.timeoutMs });
    if (timings) timings.settings = { upstreamMs: res.upstreamMs, bytes: res.bytes, cached: false };
    return res.json;
  }

  async getLive(league: LeagueConfig, scoringPeriodId: number, matchupPeriodId: number, teamId?: string, timings?: EspnFetchTimings): Promise<FetchJsonResult> {
    const res = await fetchJson(liveUrl(league, scoringPeriodId, this.opts.base), {
      headers: { ...espnHeaders(this.creds), 'X-Fantasy-Filter': liveFilter(matchupPeriodId, teamId) },
      timeoutMs: this.timeoutMs,
    });
    if (timings) timings.live = { upstreamMs: res.upstreamMs, bytes: res.bytes };
    return res;
  }
}

export interface SettingsStore {
  get(): Promise<{ raw: any; fetchedAt: number } | undefined>;
  put(v: { raw: any; fetchedAt: number }): Promise<void>;
}

export const SETTINGS_TTL_MS = 60 * 60_000;

/**
 * Adapter facade (plan §5 interface). Settings (lineup slots, teams, matchup
 * periods) are cached in `settingsStore` for an hour, refreshed sooner once the
 * NFL week has moved past ESPN's current scoring period (weekly rollover).
 */
export function makeEspnAdapter(
  client: EspnClient,
  opts: {
    swid?: string;
    timings?: EspnFetchTimings;
    settingsStore?: SettingsStore;
    now?: () => number;
    /** NFL state for a specific week, when ESPN's week differs from the default scoreboard's. */
    nflForWeek?: (week: number, season: number) => Promise<NflState>;
  } = {},
): Adapter {
  const now = opts.now ?? Date.now;
  return {
    provider: 'espn',
    async getMatchup(league, week, _creds, nfl) {
      const t = now();
      const cached = await opts.settingsStore?.get();
      let raw = cached?.raw;
      const age = cached ? t - cached.fetchedAt : Infinity;
      const rolledOver = cached && !nfl.stale && nfl.season === league.season
        && nfl.week > Number(cached.raw?.scoringPeriodId ?? 0) && age > 5 * 60_000;
      if (!cached || Number(raw?.seasonId) !== league.season || age > SETTINGS_TTL_MS || rolledOver) {
        raw = slimSettings(await client.fetchSettings(league, opts.timings));
        await opts.settingsStore?.put({ raw, fetchedAt: t });
      } else if (opts.timings) {
        opts.timings.settings = { upstreamMs: 0, bytes: 0, cached: true };
      }
      const summary = summarizeLeagueSettings(raw);
      if (summary.season !== league.season) throw new AdapterError('parse', 'ESPN returned another season');
      const scoringPeriodId = week ?? summary.currentScoringPeriod;
      const mp = matchupPeriodFor(summary, scoringPeriodId);
      const myTeamId = resolveMyTeamId(summary, league.myTeamId, opts.swid);
      const weekScoreboard = (!nfl.stale || nfl.games.length > 0) && (nfl.week !== scoringPeriodId || nfl.season !== league.season)
        ? opts.nflForWeek?.(scoringPeriodId, league.season).catch(() => nfl)
        : undefined;
      const [live, scoreboard] = await Promise.all([client.getLive(league, scoringPeriodId, mp, myTeamId, opts.timings), weekScoreboard]);
      return parseEspnMatchup(live.json, summary, { myTeamId, scoringPeriodId, nfl: scoreboard ?? nfl, now: now() });
    },
  };
}
