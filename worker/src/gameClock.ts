// Pure, environment-agnostic helpers (used by the Worker and the web app).
import type { PlayerSlot } from './adapters/types';

/** Fraction of an NFL game left, from period + clock ("7:50", "Half"). */
export function fractionRemaining(period?: number, clock?: string): number {
  if (!period) return 1;
  // In overtime only the current period is known. Scale its clock against
  // a full regulation game, with a ten-minute estimate if the clock is absent.
  if (period > 4) {
    const match = /^(\d{1,2}):([0-5]\d)$/.exec(clock ?? '');
    const seconds = match ? Number(match[1]) * 60 + Number(match[2]) : 600;
    return Math.min(seconds, 900) / 3600;
  }
  if (clock === 'Half') return 0.5;
  const [m, s] = (clock ?? '15:00').split(':').map(Number);
  const clockMin = Number.isFinite(m) ? m + (s || 0) / 60 : 15;
  return Math.max(0, Math.min(1, ((4 - period) * 15 + clockMin) / 60));
}

/** Projected points still to come for one player slot (0 once his game is over). */
export function remainingProjection(s: Pick<PlayerSlot, 'projected' | 'game' | 'player' | 'points'>): number {
  if (!s.player || !s.game) return 0;
  return remainingFor(s.projected, s.game, s.player.position, s.points);
}

/** A projection scaled by how much of the game is left. */
export function remainingFor(projected: number | undefined, game: NonNullable<PlayerSlot['game']>, position: string, points: number): number {
  if (projected === undefined) return 0;
  if (game.state === 'post') return 0;
  if (game.state === 'pre') return projected;
  // A live defense already has provisional points for points allowed.
  const proj = position === 'DST' ? projected - points : projected;
  return proj * fractionRemaining(game.period, game.clock);
}
