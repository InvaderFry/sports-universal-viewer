import { readFileSync } from 'node:fs';
import { observe as observeCoverage } from '../src/coverage';
import type { Coverage, LeagueConfig, Matchup } from '../src/adapters/types';
import { parseEspnMatchup, resolveMyTeamId, summarizeLeagueSettings } from '../src/adapters/espn';
import { appendFeed, BIG_PLAY_PTS, diffSnapshots, type FeedEvent } from '../src/feed';
import { parseScoreboard } from '../src/nflState';
import { updateRecap, type MatchupRecap } from '../src/recap';
import { FEED_PER_CARD } from '../src/snapshot';
import type { ReplayState } from './replay-server';

type Observation = { coverage: Coverage; at: number; feed: FeedEvent[]; recap?: MatchupRecap };

// Retain bounded feed/recap snapshots with shared event references. Never
// keep an entire day's raw ESPN responses or full lineups in memory.
export class ReplayHistory {
  private series = new Map<string, Observation[]>();
  readonly jumps = new Set<number>();

  record(league: LeagueConfig, at: number, matchup: Matchup, previous?: Matchup, afterSkip = false) {
    const series = this.series.get(league.leagueId) ?? [];
    const last = series.at(-1);
    // A missing frame breaks play attribution, not the observation timeline.
    const events = afterSkip ? [] : diffSnapshots(previous, matchup, { league, at, sinceMs: last ? at - last.at : 0 });
    if (events.some(e => Math.abs(e.delta) >= BIG_PLAY_PTS)) this.jumps.add(at);
    const feed = appendFeed(last?.feed ?? [], events, FEED_PER_CARD);
    const recap = updateRecap(previous, matchup, last?.recap, new Date(at).toISOString());
    const coverage = observeCoverage(previous, last?.coverage, matchup, new Date(at).toISOString());
    series.push({ at, feed, recap, coverage });
    this.series.set(league.leagueId, series);
  }

  at(time: number) {
    const feed: FeedEvent[] = [];
    const coverage: Record<string, Coverage> = {};
    const recaps: Record<string, MatchupRecap> = {};
    for (const [id, series] of this.series) {
      const frame = series.findLast(f => f.at <= time);
      if (!frame) continue;
      coverage[id] = frame.coverage;
      feed.push(...frame.feed);
      if (frame.recap) recaps[id] = frame.recap;
    }
    return { coverage, feed: feed.sort((a, b) => b.at.localeCompare(a.at)), recaps };
  }
}

const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));

export function indexRecording(state: ReplayState, leagues: LeagueConfig[], swid?: string, observe?: (league: LeagueConfig, m: Matchup) => void) {
  const history = new ReplayHistory();
  for (const league of leagues) {
    const recording = state.rec.leagues.find(l => l.leagueId === league.leagueId);
    const week = recording?.weeks.get(state.week);
    const settings = week?.settings ?? (recording && [...recording.weeks.values()].find(w => w.settings)?.settings);
    if (!week || !settings) continue;
    let previous: Matchup | undefined;
    let skipped = 0;
    let afterSkip = false;
    try {
      const summary = summarizeLeagueSettings(json(settings));
      const myTeamId = resolveMyTeamId(summary, league.myTeamId, swid);
      for (const f of week.frames) {
        try {
          const nfl = parseScoreboard(json(f.nfl), new Date(f.at));
          const m = parseEspnMatchup(json(f.live), summary, { myTeamId, scoringPeriodId: state.week, nfl, now: f.at });
          history.record({ ...league, displayName: league.displayName || m.leagueName || league.leagueId,
            scoringLabel: league.scoringLabel ?? m.scoringLabel }, f.at, m, previous, afterSkip);
          afterSkip = false;
          observe?.(league, m);
          previous = m;
        } catch {
          skipped++;
          afterSkip = true;
        }
      }
    } catch { skipped = week.frames.length; }
    if (skipped) console.warn('Skipped ' + skipped + ' unreadable replay observations for ' + league.leagueId);
  }
  return history;
}
