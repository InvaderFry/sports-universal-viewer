// Forecast calibration data (plan §10, "Forecast calibration"). Each league's
// Durable Object keeps a few compact matchup snapshots per matchup period and
// the confirmed final, so the browser model can be scored on real outcomes
// without a home machine or raw recordings. Pure; shared with the web app.
import type { LeagueCard, Matchup, PlayerSlot, TeamSide } from './adapters/types';
import { fractionRemaining } from './gameClock';

/** Share of starter game time elapsed at which a sample is taken. */
export const STAGES = [
  { id: 'pre', label: 'Before kickoff', at: 0 },
  { id: 'q1', label: 'About 25% played', at: 0.25 },
  { id: 'half', label: 'About 50% played', at: 0.5 },
  { id: 'q3', label: 'About 75% played', at: 0.75 },
] as const;
export type StageId = (typeof STAGES)[number]['id'];

export interface CalibrationSample {
  stage: StageId;
  at: string;
  /** Elapsed share of starter game time when taken (0–1). */
  progress: number;
  /** Forecast inputs only: starters without names, bench or owners. */
  matchup: Matchup;
}

export interface CalibrationRecord {
  season: number;
  matchupPeriodId: number;
  me: string;
  opponent: string;
  samples: CalibrationSample[];
  /** First confirmed final; later corrections replace the margin. */
  final?: { margin: number; at: string };
}

/** Elapsed share of all starters' NFL game time (0 before any kickoff, 1 when all are done). */
export function progress(m: Matchup): number {
  let total = 0, left = 0;
  for (const side of [m.me, m.opponent]) {
    for (const s of side?.starters ?? []) {
      if (!s.player || !s.game) continue;
      total++;
      left += s.game.state === 'pre' ? 1 : s.game.state === 'post' ? 0 : fractionRemaining(s.game.period, s.game.clock);
    }
  }
  return total ? Math.round((1 - left / total) * 1000) / 1000 : 0;
}

function compactSlot(s: PlayerSlot): PlayerSlot {
  return {
    slot: s.slot,
    player: s.player ? {
      providerPlayerId: s.player.providerPlayerId, name: '', position: s.player.position, nflTeam: s.player.nflTeam,
      ...(s.player.injuryStatus ? { injuryStatus: s.player.injuryStatus } : {}),
    } : null,
    points: s.points,
    ...(s.projected !== undefined ? { projected: s.projected } : {}),
    ...(s.gameStatus ? { gameStatus: s.gameStatus } : {}),
    ...(s.game ? { game: {
      nflGameId: s.game.nflGameId, state: s.game.state, opponent: s.game.opponent, homeAway: s.game.homeAway, kickoff: s.game.kickoff,
      ...(s.game.period ? { period: s.game.period } : {}), ...(s.game.clock ? { clock: s.game.clock } : {}),
    } } : {}),
  };
}

function compactSide(t: TeamSide): TeamSide {
  return {
    teamId: t.teamId, name: '', points: t.points, pointsThisWeek: t.pointsThisWeek,
    ...(t.projected !== undefined ? { projected: t.projected } : {}),
    startersLeft: t.startersLeft, startersPlaying: t.startersPlaying, startersDone: t.startersDone,
    starters: t.starters.map(compactSlot), bench: [],
  };
}

/** The forecast's inputs, small enough to keep every sample for a season. */
export function compactMatchup(m: Matchup): Matchup {
  return {
    scoringPeriodId: m.scoringPeriodId, matchupPeriodId: m.matchupPeriodId, matchupWeeks: m.matchupWeeks,
    isPlayoff: m.isPlayoff, me: compactSide(m.me), opponent: m.opponent ? compactSide(m.opponent) : null,
    status: m.status, margin: m.margin,
    ...(m.projectedMargin !== undefined ? { projectedMargin: m.projectedMargin } : {}),
  };
}

/** Whether a snapshot could carry a forecast at all (mirrors forecast()'s own checks). */
function forecastable(m: Matchup) {
  return !!m.opponent && !m.nflStatusStale && !m.scoringPeriodComplete && !m.noMatchup &&
    (m.status === 'pre' || m.status === 'live') && !m.matchupWeeks.some(w => w > m.scoringPeriodId);
}

/**
 * Adds a sample or the final to this matchup period's record. Returns the
 * same object when nothing changed. The pregame sample keeps moving up to
 * kickoff; each later stage keeps its first observation.
 */
export function recordSample(record: CalibrationRecord | undefined, m: Matchup, at: string, season: number): CalibrationRecord | undefined {
  if (!m.opponent) return record;
  const same = record && record.season === season && record.matchupPeriodId === m.matchupPeriodId &&
    record.me === m.me.teamId && record.opponent === m.opponent.teamId;
  const base: CalibrationRecord = same ? record : { season, matchupPeriodId: m.matchupPeriodId, me: m.me.teamId, opponent: m.opponent.teamId, samples: [] };
  const lastWeek = m.scoringPeriodId === m.matchupWeeks[m.matchupWeeks.length - 1];
  if (m.status === 'final' && lastWeek && !m.nflStatusStale) {
    if (base.final?.margin === m.margin) return same ? record : base;
    return { ...base, final: { margin: m.margin, at: base.final?.at ?? at } };
  }
  if (base.final || !forecastable(m)) return same ? record : undefined;
  const p = progress(m);
  const stage = p === 0 ? 'pre' : [...STAGES].reverse().find(s => s.at > 0 && p >= s.at)?.id;
  if (!stage) return same ? record : undefined;
  const existing = base.samples.find(s => s.stage === stage);
  if (existing && stage !== 'pre') return same ? record : base;
  // Skip a stage that was passed between observations by more than 15 points of progress.
  const target = STAGES.find(s => s.id === stage)!.at;
  if (stage !== 'pre' && p - target > 0.15) return same ? record : undefined;
  const sample: CalibrationSample = { stage, at, progress: p, matchup: compactMatchup(m) };
  return { ...base, samples: [...base.samples.filter(s => s.stage !== stage), sample] };
}

// ---------- scoring ----------

/** `GET /api/calibration` response. */
export interface CalibrationExport {
  generatedAt: string;
  leagues: { leagueId: string; leagueName: string; season: number; records: CalibrationRecord[]; error?: string }[];
}

export interface ResolvedSample { leagueId: string; stage: StageId; card: LeagueCard; projectedMargin?: number; outcome: 0 | 1 }

/** Samples whose matchup has a confirmed final, as cards the browser forecast accepts. Ties are losses. */
export function resolvedSamples(data: CalibrationExport, leagueId?: string): ResolvedSample[] {
  return data.leagues.filter(l => !leagueId || l.leagueId === leagueId).flatMap(l => l.records.flatMap(r => {
    if (!r.final) return [];
    const outcome = Math.round(r.final.margin * 100) > 0 ? 1 : 0;
    return r.samples.map(s => ({
      leagueId: l.leagueId, stage: s.stage, outcome, projectedMargin: s.matchup.projectedMargin,
      card: { provider: 'espn', leagueId: l.leagueId, leagueName: l.leagueName, matchup: s.matchup,
        lastSuccessAt: s.at, stale: false, error: null, failCount: 0, nextRetryAt: null } satisfies LeagueCard,
    } as ResolvedSample));
  }));
}

/** Pairs each resolved sample with its forecast; samples without an estimate are dropped. */
export function scoredForecasts(samples: ResolvedSample[], wins: (number | undefined)[]): ScoredForecast[] {
  return samples.flatMap((s, i) => wins[i] === undefined ? [] :
    [{ stage: s.stage, win: wins[i]!, projectedMargin: s.projectedMargin, outcome: s.outcome }]);
}

export interface ScoredForecast { stage: StageId; win: number; projectedMargin?: number; outcome: 0 | 1 }

/** Simple baseline: the ESPN projected margin through a logistic curve (10-point scale). */
export const baselineWin = (projectedMargin: number | undefined) =>
  projectedMargin === undefined ? 0.5 : 1 / (1 + Math.exp(-projectedMargin / 10));

const brier = (rows: { p: number; y: number }[]) => rows.length ? rows.reduce((a, r) => a + (r.p - r.y) ** 2, 0) / rows.length : null;

export interface CalibrationReport {
  count: number;
  /** Mean squared error of the win chance (lower is better; 0.25 = always 50%). */
  brier: number | null;
  baselineBrier: number | null;
  stages: { stage: StageId; label: string; count: number; brier: number | null; baselineBrier: number | null }[];
  /** Ten probability bands: predicted vs. observed win rate. */
  bands: { from: number; to: number; count: number; predicted: number | null; observed: number | null }[];
}

/** Ties count as losses, as in the forecast. */
export function calibrationReport(rows: ScoredForecast[]): CalibrationReport {
  const model = (r: ScoredForecast[]) => brier(r.map(x => ({ p: x.win, y: x.outcome })));
  const base = (r: ScoredForecast[]) => brier(r.map(x => ({ p: baselineWin(x.projectedMargin), y: x.outcome })));
  const bands = Array.from({ length: 10 }, (_, i) => {
    const inBand = rows.filter(r => Math.min(9, Math.floor(r.win * 10)) === i);
    return {
      from: i / 10, to: (i + 1) / 10, count: inBand.length,
      predicted: inBand.length ? inBand.reduce((a, r) => a + r.win, 0) / inBand.length : null,
      observed: inBand.length ? inBand.reduce((a, r) => a + r.outcome, 0) / inBand.length : null,
    };
  });
  return {
    count: rows.length, brier: model(rows), baselineBrier: base(rows),
    stages: STAGES.map(s => {
      const r = rows.filter(x => x.stage === s.id);
      return { stage: s.id, label: s.label, count: r.length, brier: model(r), baselineBrier: base(r) };
    }),
    bands,
  };
}
