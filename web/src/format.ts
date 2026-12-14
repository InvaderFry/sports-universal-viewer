import type { LeagueCard, Matchup, PlayerSlot } from './types';

export const pts = (n: number | undefined) => (n === undefined ? '–' : n.toFixed(2));
export const one = (n: number) => Math.abs(n).toFixed(1);

export function marginText(m: number): string {
  if (Math.abs(m) < 0.005) return 'Tied';
  return `${m > 0 ? 'Up' : 'Down'} ${one(m)}`;
}

export function projText(pm: number | undefined): string | null {
  if (pm === undefined) return null;
  if (Math.abs(pm) < 0.05) return 'Proj: toss-up';
  return `Proj: ${pm > 0 ? 'win' : 'lose'} by ${one(pm)}`;
}

export function ago(iso: string | null, now: number): string {
  if (!iso) return 'never';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s} s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return `${h} h ago`;
}

export function inSeconds(iso: string | null, now: number): string {
  if (!iso) return 'soon';
  const s = Math.max(0, Math.round((Date.parse(iso) - now) / 1000));
  return s < 90 ? `${s} s` : `${Math.round(s / 60)} min`;
}

const ERR: Record<string, string> = {
  auth: 'ESPN login expired',
  rate_limited: 'ESPN is rate-limiting',
  upstream: "Can't reach ESPN",
  timeout: 'ESPN timed out',
  parse: 'Unexpected ESPN data',
};
export const errorText = (e: LeagueCard['error']) => (e ? ERR[e] ?? 'Error' : '');

/** The time part of a game line: "Final", "Q3 4:12", "Half" or "Sun 1:00 PM". */
export function gameWhen(g: NonNullable<PlayerSlot['game']>): string {
  if (g.state === 'post') return 'Final';
  if (g.state === 'in' && g.period && g.period > 4) return `${g.period === 5 ? '' : g.period - 4}OT ${g.clock ?? ''}`.trim();
  if (g.state === 'in') return g.clock === 'Half' ? 'Half' : `Q${g.period ?? '?'} ${g.clock ?? ''}`;
  const d = new Date(g.kickoff);
  return `${d.toLocaleDateString([], { weekday: 'short' })} ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}

/** True when a starter on either side is in an NFL game being played right now. */
export const playingNow = (m: Matchup) =>
  [...m.me.starters, ...(m.opponent?.starters ?? [])].some((s) => s.player && s.game?.state === 'in');

/**
 * A `live` matchup is one that has started and isn't final. It reads "Live"
 * only while a starter's game is on, and "In progress" between games.
 */
export function statusLabel(m: Matchup): string {
  if (m.noMatchup === 'pending') return 'Not set';
  if (m.noMatchup) return 'Done';
  if (m.scoringPeriodComplete) return 'Between weeks';
  if (m.status === 'live' && !playingNow(m)) return 'In progress';
  return { final: 'Final', live: 'Live', pre: 'Upcoming', unknown: 'Status unknown' }[m.status];
}

/** CSS modifier for the status label; only a game being played gets the green dot. */
export const statusClass = (m: Matchup) =>
  m.status === 'live' && !playingNow(m) ? 'status-between' : `status-${m.status}`;

/** Explains a playoff week without a matchup for my team. */
export function noMatchupText(m: Matchup): string | undefined {
  if (m.noMatchup === 'pending') return "ESPN hasn't set this playoff round yet. It usually appears after the previous round is scored.";
  if (m.noMatchup) return 'No playoff or consolation game for your team this round.';
  return undefined;
}

const INJURY: Record<string, string> = {
  QUESTIONABLE: 'Q', DOUBTFUL: 'D', OUT: 'O', INJURY_RESERVE: 'IR', SUSPENSION: 'SUSP', DAY_TO_DAY: 'DTD', PROBABLE: 'P',
};
/** ESPN injury status → the usual short tag (Q, D, O, IR). */
export const injuryTag = (s: string) => INJURY[s] ?? s.slice(0, 4);

export function signClass(n: number | undefined): string {
  if (n === undefined || Math.abs(n) < 0.05) return '';
  return n > 0 ? 'up' : 'down';
}
