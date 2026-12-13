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

export type AlertKind = keyof typeof alertLabels;

export function changes(before: LeagueCard, after: LeagueCard, week: number, enabled: Set<string>) {
  const a = before.matchup;
  const b = after.matchup;
  if (!a?.opponent || !b?.opponent || a.me.teamId !== b.me.teamId || a.opponent.teamId !== b.opponent.teamId ||
      a.scoringPeriodId !== week || b.scoringPeriodId !== week || after.leagueId !== before.leagueId ||
      [before, after].some(c => c.stale || c.error || c.matchup?.nflStatusStale || c.matchup?.status === 'unknown')) return [];
  if (a.status === 'final') return [];
  if (b.status === 'final') {
    const result = b.margin === 0 ? 'Tie' : b.margin > 0 ? 'Win' : 'Loss';
    return enabled.has('final') ? [result + ' · ' + pts(b.me.points) + ' – ' + pts(b.opponent.points)] : [];
  }
  if (b.scoringPeriodComplete) return [];
  const messages: string[] = [];
  if (enabled.has('lineup')) {
    const known = new Set(lineupWarnings(before, week));
    messages.push(...lineupWarnings(after, week).filter(w => !known.has(w)));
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
