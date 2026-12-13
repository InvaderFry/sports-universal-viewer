// Game-day alert rules, shared by the web app (open-page alerts) and the
// Worker (closed-app Web Push). Pure: no clock, locale or storage.
import type { LeagueCard, PlayerSlot } from './adapters/types';

export type AlertKind = 'lead' | 'close' | 'odds' | 'lineup' | 'final';

export interface AlertEvent {
  kind: AlertKind;
  text: string;
  /** Identifies this transition within a league-week, for deduplication. */
  key: string;
}

/** The browser adds a simulated win chance; the Worker never has one. */
type Card = LeagueCard & { estimate?: { win: number } };
type Game = NonNullable<PlayerSlot['game']>;

const pts = (n: number) => n.toFixed(2);

export const unavailable = (status?: string) =>
  !!status && ['OUT', 'INACTIVE', 'INJURY_RESERVE', 'IR', 'SUSPENDED', 'SUSPENSION', 'PUP'].includes(status);

export function reliable(card: LeagueCard, week: number) {
  const m = card.matchup;
  return !card.stale && !card.error && m?.scoringPeriodId === week && !m.nflStatusStale && m.status !== 'unknown';
}

/** Pregame lineup problems. `when` formats a kickoff (local time in the browser). */
export function lineupIssues(card: LeagueCard, week: number, when?: (game: Game) => string): { id: string; text: string }[] {
  const m = card.matchup;
  if (card.stale || !m?.opponent || m.scoringPeriodId !== week || m.nflStatusStale ||
      m.scoringPeriodComplete || !['live', 'pre'].includes(m.status)) return [];
  return m.me.starters.flatMap(({ slot, player, game, gameStatus }) => {
    if (!player) return [{ id: `empty:${slot}`, text: slot + ' is empty' }];
    if (gameStatus === 'unknown') return [];
    if (!game) return [{ id: `nogame:${player.providerPlayerId}`, text: player.name + ' · no game scheduled' }];
    if (game.state !== 'pre') return [];
    const status = player.injuryStatus;
    if (!status || (!unavailable(status) && !['QUESTIONABLE', 'DOUBTFUL', 'DAY_TO_DAY'].includes(status))) return [];
    return [{
      id: `injury:${player.providerPlayerId}:${status}`,
      text: player.name + ' · ' + status.replaceAll('_', ' ').toLowerCase() + (when ? ' · ' + when(game) : ''),
    }];
  });
}

/** Events between two snapshots of the same league-week, in display order. */
export function alertEvents(
  before: Card, after: Card, week: number, enabled: ReadonlySet<string>, close = 5, when?: (game: Game) => string,
): AlertEvent[] {
  const a = before.matchup;
  const b = after.matchup;
  if (!a?.opponent || !b?.opponent || a.me.teamId !== b.me.teamId || a.opponent.teamId !== b.opponent.teamId ||
      after.leagueId !== before.leagueId || !reliable(before, week) || !reliable(after, week)) return [];
  if (a.status === 'final') return [];
  if (b.status === 'final') {
    const result = b.margin === 0 ? 'Tie' : b.margin > 0 ? 'Win' : 'Loss';
    return enabled.has('final') ? [{ kind: 'final', key: 'final', text: result + ' · ' + pts(b.me.points) + ' – ' + pts(b.opponent.points) }] : [];
  }
  if (b.scoringPeriodComplete) return [];
  const at = after.lastSuccessAt ?? '';
  const events: AlertEvent[] = [];
  if (enabled.has('lineup')) {
    // Consume one old warning per occurrence, including repeated empty slots.
    const known = lineupIssues(before, week).map(issue => issue.id);
    const seen = new Map<string, number>();
    for (const issue of lineupIssues(after, week, when)) {
      const index = known.indexOf(issue.id);
      if (index !== -1) { known.splice(index, 1); continue; }
      const n = (seen.get(issue.id) ?? 0) + 1;
      seen.set(issue.id, n);
      events.push({ kind: 'lineup', key: `lineup:${issue.id}:${n}`, text: issue.text });
    }
  }
  if (b.status !== 'live') return events;
  if (enabled.has('lead') && a.status === 'live' && b.margin !== 0 && Math.sign(a.margin) !== Math.sign(b.margin)) {
    events.push({
      kind: 'lead', key: `lead:${Math.sign(b.margin)}:${at}`,
      text: (b.margin > 0 ? 'You took the lead by ' : 'Opponent took the lead by ') + pts(Math.abs(b.margin)),
    });
  }
  if (enabled.has('close') && Math.abs(a.margin) > close && Math.abs(b.margin) <= close) {
    events.push({ kind: 'close', key: `close:${at}`, text: `Within ${close} points` });
  }
  if (enabled.has('odds')) {
    const prior = before.estimate?.win;
    const current = after.estimate?.win;
    if (prior !== undefined && current !== undefined && Math.abs(current - prior) >= 0.1) {
      events.push({ kind: 'odds', key: `odds:${at}`, text: 'Est. win chance ' + Math.round(prior * 100) + '% → ' + Math.round(current * 100) + '%' });
    }
  }
  return events;
}
