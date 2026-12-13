import type { LeagueCard } from './types';
import { forecast } from './forecast';
import { lineupWarnings } from './lineup';
import { pts } from './format';

export const alertLabels = {
  lead: 'Lead changes',
  close: 'Within 5 points',
  odds: 'Win chance moves by 10 percentage points',
  lineup: 'New lineup warnings',
  final: 'Final scores',
};

export function reliable(card: LeagueCard, week: number) {
  const m = card.matchup;
  return !card.stale && !card.error && m?.scoringPeriodId === week && !m.nflStatusStale && m.status !== 'unknown';
}

export function changes(before: LeagueCard, after: LeagueCard, week: number, enabled: Set<string>) {
  const a = before.matchup;
  const b = after.matchup;
  if (!a?.opponent || !b?.opponent || a.me.teamId !== b.me.teamId || a.opponent.teamId !== b.opponent.teamId ||
      after.leagueId !== before.leagueId || !reliable(before, week) || !reliable(after, week)) return [];
  if (a.status === 'final') return [];
  if (b.status === 'final') {
    const result = b.margin === 0 ? 'Tie' : b.margin > 0 ? 'Win' : 'Loss';
    return enabled.has('final') ? [result + ' · ' + pts(b.me.points) + ' – ' + pts(b.opponent.points)] : [];
  }
  if (b.scoringPeriodComplete) return [];
  const messages: string[] = [];
  if (enabled.has('lineup')) {
    // Consume one old warning per occurrence, including repeated empty slots.
    const known = lineupWarnings(before, week);
    for (const warning of lineupWarnings(after, week)) {
      const index = known.indexOf(warning);
      if (index === -1) messages.push(warning);
      else known.splice(index, 1);
    }
  }
  if (b.status !== 'live') return messages;
  if (enabled.has('lead') && a.status === 'live' && b.margin !== 0 && Math.sign(a.margin) !== Math.sign(b.margin)) {
    messages.push((b.margin > 0 ? 'You took the lead by ' : 'Opponent took the lead by ') + pts(Math.abs(b.margin)));
  }
  if (enabled.has('close') && Math.abs(a.margin) > 5 && Math.abs(b.margin) <= 5) messages.push('Within 5 points');
  if (enabled.has('odds')) {
    const prior = forecast(before)?.win;
    const current = forecast(after)?.win;
    if (prior !== undefined && current !== undefined && Math.abs(current - prior) >= 0.1) {
      messages.push('Est. win chance ' + Math.round(prior * 100) + '% → ' + Math.round(current * 100) + '%');
    }
  }
  return messages;
}
