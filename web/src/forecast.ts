import { unavailable } from './lineup';
import { remainingProjection } from '../../worker/src/gameClock';
import type { LeagueCard } from './types';

// Uncalibrated model. Independent scoring opportunities arrive at a Poisson
// rate. Larger average bursts imply more variance at the same projection.
const burst: Record<string, number> = { QB: 1.8, RB: 2.2, WR: 2.8, TE: 2.6, K: 1.4, DST: 3 };
const trials = 4096;

function simulate(card: LeagueCard) {
  const m = card.matchup;
  if (card.stale || !m?.opponent || m.nflStatusStale || m.scoringPeriodComplete ||
      (m.status !== 'pre' && m.status !== 'live') || m.matchupWeeks.some(w => w > m.scoringPeriodId)) return;
  const margins = new Float64Array(trials).fill(m.margin);
  let active = false;
  for (const side of [m.me, m.opponent]) {
    for (const slot of side.starters) {
      if (!slot.player) continue;
      if (slot.gameStatus === 'unknown') return;
      if (!slot.game || slot.game.state === 'post') continue;
      if (slot.game.state === "pre" && unavailable(slot.player.injuryStatus)) continue;
      if (slot.projected === undefined) return;
      // Live defenses already receive provisional points for points allowed.
      const mean = slot.player.position === 'DST' && slot.game.state === 'in'
        ? remainingProjection({ ...slot, projected: slot.projected - slot.points })
        : remainingProjection(slot);
      if (!mean) continue;
      active = true;
      const size = Math.max(burst[slot.player.position] ?? 2.5, Math.abs(mean) / 30);
      const rate = Math.abs(mean) / size;
      const scale = Math.sign(mean) * (side === m.me ? 1 : -1) * size;
      // Stable per-player draws keep unchanged snapshots and lineup reorders identical.
      let seed = 17;
      for (const c of slot.player.providerPlayerId) seed = Math.imul(seed, 31) + c.charCodeAt(0);
      const exponential = () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return -Math.log((seed + 0.5) / 4294967296);
      };
      for (let i = 0; i < trials; i++) {
        for (let t = exponential(); t < rate; t += exponential()) margins[i] += scale * exponential();
      }
    }
  }
  if (!active) return;
  // A tie does not count as a win. Reuse the draws for point changes.
  function chance(extra = 0) {
    let wins = 0;
    for (const margin of margins) if (Math.round((margin + extra) * 100) > 0) wins++;
    return wins / trials;
  }
  const win = chance();
  return { win, gain: chance(6) - win, loss: chance(-6) - win };
}

const cache = new WeakMap<LeagueCard, ReturnType<typeof simulate>>();
export function forecast(card: LeagueCard) {
  if (!cache.has(card)) cache.set(card, simulate(card));
  return cache.get(card);
}
