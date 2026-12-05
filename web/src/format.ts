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

export function gameText(s: PlayerSlot): string {
  const g = s.game;
  if (!s.player) return '';
  if (!g) return s.gameStatus === 'unknown' ? 'Game status unknown' : 'Bye';
  const vs = `${g.homeAway === 'home' ? 'vs' : '@'} ${g.opponent}`;
  if (g.state === 'post') return `${vs} · Final`;
  if (g.state === 'in') return `${vs} · ${g.clock === 'Half' ? 'Half' : `Q${g.period ?? '?'} ${g.clock ?? ''}`}`;
  const d = new Date(g.kickoff);
  return `${vs} · ${d.toLocaleDateString([], { weekday: 'short' })} ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
}

export function statusLabel(m: Matchup): string {
  if (m.scoringPeriodComplete) return 'Between weeks';
  return { final: 'Final', live: 'Live', pre: 'Upcoming', unknown: 'Status unknown' }[m.status];
}

const INJURY: Record<string, string> = {
  QUESTIONABLE: 'Q', DOUBTFUL: 'D', OUT: 'O', INJURY_RESERVE: 'IR', SUSPENSION: 'SUSP', DAY_TO_DAY: 'DTD', PROBABLE: 'P',
};
/** ESPN injury status → the usual short tag (Q, D, O, IR). */
export const injuryTag = (s: string) => INJURY[s] ?? s.slice(0, 4);
