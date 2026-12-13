import type { LeagueCard } from './types';
import { gameWhen } from './format';
import { alertEvents } from '../../worker/src/alertEvents';

export { reliable } from '../../worker/src/alertEvents';

export const alertLabels = {
  lead: 'Lead changes',
  close: 'Within 5 points',
  odds: 'Win chance moves by 10 percentage points',
  lineup: 'New lineup warnings',
  final: 'Final scores',
};

export function changes(before: LeagueCard, after: LeagueCard, week: number, enabled: Set<string>, close = 5) {
  return alertEvents(before, after, week, enabled, close, gameWhen).map(event => event.text);
}
