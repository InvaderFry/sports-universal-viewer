import type { LeagueCard } from './types';
import { gameWhen } from './format';
import { lineupIssues } from '../../worker/src/alertEvents';

export { unavailable } from '../../worker/src/alertEvents';

export function lineupWarnings(card: LeagueCard, week: number) {
  return lineupIssues(card, week, gameWhen).map(issue => issue.text);
}
