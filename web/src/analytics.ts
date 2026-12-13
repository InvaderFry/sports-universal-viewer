import type { LeagueCard, PlayerSlot } from './types';

export function completed(cards: LeagueCard[], week: number) {
  return cards.flatMap(card => {
    const m = card.matchup;
    if (card.stale || card.error || !m?.opponent || m.nflStatusStale || m.scoringPeriodId !== week ||
        !(m.status === 'final' || m.scoringPeriodComplete)) return [];
    return [{
      week, id: card.leagueId, league: card.leagueName,
      scored: m.me.pointsThisWeek, allowed: m.opponent.pointsThisWeek,
      margin: m.status === 'final' && !m.matchupWeeks.some(w => w > week) ? m.margin : undefined,
      starters: m.me.starters, faced: m.opponent.starters, bench: m.me.bench.filter(s => s.slot === 'BE' && s.player),
    }];
  });
}

export type Result = ReturnType<typeof completed>[number];

export function contributions(rows: Result[], net = false) {
  const players = new Map<string, { name: string; points: number; appearances: number }>();
  for (const row of rows) {
    for (const slots of net ? [row.starters, row.faced] : [row.starters]) {
      for (const { player, points } of slots) {
        if (!player) continue;
        const id = player.providerPlayerId;
        const entry = players.get(id) ?? { name: player.name, points: 0, appearances: 0 };
        entry.points += slots === row.faced ? -points : points;
        entry.appearances++;
        players.set(id, entry);
      }
    }
  }
  const rank = (p: number) => net ? Math.abs(p) : p;
  return [...players.values()].sort((a, b) => rank(b.points) - rank(a.points));
}

function record(margins: number[]) {
  if (!margins.length) return '—';
  const wins = margins.filter(m => m > 0).length;
  const losses = margins.filter(m => m < 0).length;
  return [wins, losses, margins.length - wins - losses].join('–');
}

export function summarize(rows: Result[], close: number) {
  const scores = rows.slice().sort((a, b) => b.scored - a.scored);
  const margins = rows.flatMap(r => r.margin === undefined ? [] : [r.margin]);
  const scored = rows.reduce((n, r) => n + r.scored, 0);
  const allowed = rows.reduce((n, r) => n + r.allowed, 0);
  const mean = scored / rows.length;
  const deviation = Math.sqrt(rows.reduce((n, r) => n + (r.scored - mean) ** 2, 0) / rows.length);
  let streak = 0, longest = 0, previous = 0;
  for (const r of rows.slice().sort((a, b) => a.week - b.week)) {
    if (previous !== r.week - 1) streak = 0;
    previous = r.week;
    if (r.margin !== undefined) streak = r.margin > 0 ? streak + 1 : 0;
    longest = Math.max(longest, streak);
  }
  return { scored, allowed, mean, deviation, best: scores[0], worst: scores.at(-1),
    record: record(margins), closeRecord: record(margins.filter(m => Math.abs(m) <= close)), longest };
}

// Hindsight only. Restrict to one same-position swap, without guessing
// individual ESPN FLEX eligibility, lock times or alternate lineups.
export function report(row: Result) {
  const starters = row.starters.filter(s => s.player).sort((a, b) => b.points - a.points);
  const bench = row.bench.reduce((n, s) => n + s.points, 0);
  let swap: { out: PlayerSlot; incoming: PlayerSlot; gain: number } | undefined;
  for (const incoming of row.bench) {
    for (const out of starters) {
      const gain = incoming.points - out.points;
      if (incoming.player?.position === out.player?.position && gain > (swap?.gain ?? 0)) swap = { out, incoming, gain };
    }
  }
  return { high: starters[0], low: starters.at(-1), bench, swap };
}
