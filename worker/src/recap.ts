import type { Matchup } from './adapters/types';

export interface MarginChange {
  at: string;
  from: number;
  to: number;
}

export interface MatchupRecap {
  week: number;
  myTeamId: string;
  myTeamName: string;
  opponentId: string;
  opponentName: string;
  latestMargin: number;
  lastLeader: number;
  leadChangeCount: number;
  leadChanges: MarginChange[];
  biggestSwings: MarginChange[];
  /** Oldest first. Older saved recaps may have no series. */
  recentChanges?: MarginChange[];
  finalMargin?: number;
  weekFinalMargin?: number;
}

export const swingSize = (change: MarginChange): number => Math.abs(Math.round((change.to - change.from) * 100) / 100);

/** Record observed changes in this scoring week, using week-to-date matchup totals. */
export function updateRecap(previous: Matchup | undefined, matchup: Matchup, stored: MatchupRecap | undefined, at: string): MatchupRecap | undefined {
  const opponent = matchup.opponent;
  if (!opponent) return undefined;
  const sameMatchup = (week: number, myTeamId: string, opponentId: string | undefined) =>
    week === matchup.scoringPeriodId && myTeamId === matchup.me.teamId && opponentId === opponent.teamId;
  const history = stored && sameMatchup(stored.week, stored.myTeamId, stored.opponentId) ? stored : undefined;
  const before = previous && sameMatchup(previous.scoringPeriodId, previous.me.teamId, previous.opponent?.teamId) ? previous : undefined;
  const from = history?.latestMargin ?? before?.margin ?? matchup.margin;
  const to = matchup.margin;
  const finalMargin = matchup.status === 'final' ? to : matchup.status === 'unknown' ? history?.finalMargin : undefined;
  const weekFinalMargin = matchup.scoringPeriodComplete ? to : matchup.status === 'unknown' ? history?.weekFinalMargin : undefined;
  if (from === to && finalMargin === history?.finalMargin && weekFinalMargin === history?.weekFinalMargin) return history;

  // Preserve what happened during play if a completed score is revised.
  if (history && ((history.finalMargin !== undefined && matchup.status === 'final') ||
      (history.weekFinalMargin !== undefined && matchup.scoringPeriodComplete))) {
    return { ...history, latestMargin: to, finalMargin, weekFinalMargin };
  }

  const lastLeader = history?.lastLeader ?? Math.sign(from);
  const leader = Math.sign(to);
  const leadChanged = lastLeader !== 0 && leader !== 0 && leader !== lastLeader;
  const change = { at, from, to };
  const leadChanges = history?.leadChanges ?? [];
  const biggestSwings = history?.biggestSwings ?? [];
  return {
    week: matchup.scoringPeriodId,
    myTeamId: matchup.me.teamId,
    myTeamName: matchup.me.name,
    opponentId: opponent.teamId,
    opponentName: opponent.name,
    latestMargin: to,
    recentChanges: from === to ? history?.recentChanges ?? [] : [...(history?.recentChanges ?? []), change].slice(-120),
    lastLeader: leader || lastLeader,
    leadChangeCount: (history?.leadChangeCount ?? 0) + Number(leadChanged),
    leadChanges: leadChanged ? [change, ...leadChanges].slice(0, 8) : leadChanges,
    biggestSwings: from !== to ? [change, ...biggestSwings].sort((a, b) => swingSize(b) - swingSize(a)).slice(0, 5) : biggestSwings,
    ...(finalMargin !== undefined ? { finalMargin } : {}),
    ...(weekFinalMargin !== undefined ? { weekFinalMargin } : {}),
  };
}
