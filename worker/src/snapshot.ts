// Per-league snapshot service (plan §3.1–3.3). Runs inside the league's
// Durable Object, but is plain TS with injected storage/clock/fetchers so it
// can be unit-tested in Node.
//
//   fresh    (now < freshUntil)                 → return cached snapshot
//   backoff  (now < retry.nextRetryAt)          → return last-good + error
//   else     refresh (coalesced per key)        → success: write last-good, reset retry
//                                               → failure: bump backoff, return last-good + error
//
// Freshness and retention are separate: freshUntil is fetchedAt + the
// kickoff-capped TTL at fetch time; last-good is kept until replaced.
import { AdapterError } from './adapters/errors';
import { observe } from './coverage';
import type { Coverage, FetchError, LeagueCard, LeagueConfig, Matchup, NflState } from './adapters/types';
import { freshnessTtlSeconds } from './nflState';
import { appendFeed, diffSnapshots, type FeedEvent } from './feed';
import { updateRecap, type MatchupRecap } from './recap';
import { recordSample, type CalibrationRecord } from './calibration';

export const BACKOFF_S = [30, 60, 120, 300];
/** Finished past weeks only change with stat corrections: cache them much longer. */
export const FINAL_WEEK_TTL_S = 6 * 3600;
/** Feed events sent with each card (the DO keeps more). */
export const FEED_PER_CARD = 40;

export interface KvStore {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
}

export interface LastGood {
  matchup: Matchup;
  lastSuccessAt: string;
  fetchedAt: number;
  freshUntil: number;
  nflWeek?: number;
  coverage?: Coverage;
}

export interface RetryState {
  failCount: number;
  nextRetryAt: number | null;
  lastError: Exclude<FetchError, null> | null;
  lastErrorAt: string | null;
  detail?: string;
}

/** Test hooks for the Phase 1 isolation checks (never persisted). */
export type Simulate = 'error' | 'never' | 'auth' | 'hang';

export interface CardRequest {
  league: LeagueConfig;
  week?: number;
  simulate?: Simulate;
  scheduled?: boolean;
}

export interface NflSummary {
  week: number;
  anyLive: boolean;
  nextKickoff: string | null;
}

export interface CardResult {
  card: LeagueCard;
  /** ms epoch: when this league's snapshot goes stale (null if never loaded). */
  freshUntil: number | null;
  nextRetryAt: number | null;
  nfl: NflSummary | null;
  refreshed: boolean;
  /** Recent per-player point changes in this league (newest first). */
  feed: FeedEvent[];
  recap?: MatchupRecap;
}

export interface SnapshotDeps {
  store: KvStore;
  now: () => number;
  getNfl: (week?: number, season?: number) => Promise<NflState>;
  legacySeason?: () => Promise<number | undefined>;
  fetchMatchup: (league: LeagueConfig, week: number | undefined, nfl: NflState) => Promise<Matchup>;
  sleep?: (ms: number) => Promise<void>;
  /** Cap on every freshness TTL (s). Local replay mode only, where recorded time runs fast. */
  maxTtlS?: number;
  /**
   * Name of the live-week slot (default 'current'). Replay mode gives each
   * replayed week its own, so a --keep-state run of another week never shows
   * the last run's matchup, retry state or plays. No ':' allowed.
   */
  currentKey?: string;
}

const NO_RETRY: RetryState = { failCount: 0, nextRetryAt: null, lastError: null, lastErrorAt: null };

export function backoffSeconds(failCount: number): number {
  return BACKOFF_S[Math.min(Math.max(failCount, 1), BACKOFF_S.length) - 1];
}

export class SnapshotService {
  private last = new Map<string, LastGood | null>();
  /** Backoff per week key: a failing past week must not delay (or reset) the live week. */
  private retries = new Map<string, RetryState>();
  private inflight = new Map<string, Promise<void>>();
  private feeds = new Map<string, FeedEvent[]>();
  private recaps = new Map<string, Promise<MatchupRecap | undefined>>();

  constructor(private deps: SnapshotDeps) {}

  private async read<T>(prefix: string, key: string): Promise<T | undefined> {
    const saved = await this.deps.store.get<T>(`${prefix}:${key}`);
    if (saved !== undefined || !this.deps.legacySeason) return saved;
    const [season, period] = key.split(':');
    if (Number(season) === await this.deps.legacySeason()) return this.deps.store.get<T>(`${prefix}:${period}`);
  }

  private async loadFeed(key: string): Promise<FeedEvent[]> {
    if (!this.feeds.has(key)) this.feeds.set(key, (await this.read<FeedEvent[]>('feed', key)) ?? []);
    return this.feeds.get(key)!;
  }

  private loadRecap(key: string): Promise<MatchupRecap | undefined> {
    let recap = this.recaps.get(key);
    if (!recap) {
      recap = this.deps.store.get<MatchupRecap>(key).catch((err) => {
        this.recaps.delete(key);
        throw err;
      });
      this.recaps.set(key, recap);
    }
    return recap;
  }

  private key(season: number, week?: number) {
    return `${season}:${week ? `w${week}` : this.deps.currentKey ?? 'current'}`;
  }

  private async loadLast(key: string): Promise<LastGood | null> {
    if (!this.last.has(key)) this.last.set(key, (await this.read<LastGood>('last', key)) ?? null);
    return this.last.get(key) ?? null;
  }

  private async loadRetry(key: string): Promise<RetryState> {
    if (!this.retries.has(key)) this.retries.set(key, (await this.read<RetryState>('retry', key)) ?? { ...NO_RETRY });
    return this.retries.get(key)!;
  }

  private async saveRetry(key: string, r: RetryState): Promise<void> {
    this.retries.set(key, r);
    await this.deps.store.put(`retry:${key}`, r);
  }

  /** Last-good snapshot without fetching (used after a front-end timeout). */
  async peek(req: CardRequest): Promise<CardResult> {
    const key = this.key(req.league.season, req.week);
    const last = await this.loadLast(key);
    const retry = await this.loadRetry(key);
    const feed = await this.loadFeed(key);
    return this.result(req, last, retry, null, false, feed, { stale: true, error: 'timeout' });
  }

  async getCard(req: CardRequest): Promise<CardResult> {
    const key = this.key(req.league.season, req.week);
    const now = this.deps.now();
    let nfl: NflState | null = null;
    try {
      nfl = await this.deps.getNfl(req.week, req.week ? req.league.season : undefined);
    } catch {
      // NFL scoreboard down with no last-good: still try ESPN, just without game state.
    }
    const last = await this.loadLast(key);
    const retry = await this.loadRetry(key);
    const feed = await this.loadFeed(key);

    if (req.simulate) return this.simulated(req, last, nfl, feed);

    const nflRolledOver = !req.week && last && nfl && !nfl.stale && nfl.season === req.league.season
      && nfl.week > (last.nflWeek ?? last.matchup.scoringPeriodId);
    if (last && now < last.freshUntil && !nflRolledOver) return this.result(req, last, retry.failCount ? { ...NO_RETRY } : retry, nfl, false, feed);
    if (retry.nextRetryAt && now < retry.nextRetryAt) return this.result(req, last, retry, nfl, false, feed);

    let p = this.inflight.get(key);
    if (!p) {
      p = this.refresh(req, key, nfl).finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    await p;
    return this.result(req, this.last.get(key) ?? null, this.retries.get(key)!, nfl, true, this.feeds.get(key) ?? []);
  }

  private async refresh(req: CardRequest, key: string, nfl: NflState | null): Promise<void> {
    const now = this.deps.now();
    const nflForParse: NflState = nfl ?? { season: req.league.season, seasonType: 2, week: req.week ?? 0, fetchedAt: new Date(now).toISOString(), games: [], anyLive: false, nextKickoff: null, stale: true };
    try {
      const matchup = await this.deps.fetchMatchup(req.league, req.week, nflForParse);
      const finishedPastWeek = Boolean(req.week) && (matchup.status === 'final' || matchup.scoringPeriodComplete)
        && nfl !== null && !nfl.stale && !nfl.anyLive && nfl.nextKickoff === null;
      const ttlS = Math.min(this.deps.maxTtlS ?? Infinity, finishedPastWeek ? FINAL_WEEK_TTL_S
        : matchup.status === 'unknown' || matchup.nflStatusStale || !nfl || nfl.stale ? 60 : freshnessTtlSeconds(nfl, new Date(now)));
      const done = this.deps.now();
      const prev = await this.loadLast(key);
      const last: LastGood = {
        matchup, lastSuccessAt: new Date(done).toISOString(), fetchedAt: done, freshUntil: done + ttlS * 1000,
        ...(nfl && !nfl.stale && nfl.season === req.league.season ? { nflWeek: nfl.week } : {}),
      };
      if (!req.week && matchup.opponent) {
        last.coverage = observe(prev?.matchup, prev?.coverage, matchup, last.lastSuccessAt, req.scheduled);
        const recapKey = `recap:${this.key(req.league.season, matchup.scoringPeriodId)}`;
        const stored = await this.loadRecap(recapKey);
        const recap = updateRecap(prev?.matchup, matchup, stored, last.lastSuccessAt);
        if (recap && recap !== stored) {
          await this.deps.store.put(recapKey, recap);
          this.recaps.set(recapKey, Promise.resolve(recap));
        }
        await this.recordCalibration(req.league.season, matchup, last.lastSuccessAt);
      }
      // Archive once at rollover, before replacing the live snapshot. Past
      // week refreshes can include corrections, never new live observations.
      const oldFeed = await this.loadFeed(key);
      const prior = prev?.matchup;
      if (!req.week && prior?.opponent && prior.scoringPeriodId !== matchup.scoringPeriodId && (oldFeed.length || prev?.coverage)) {
        const archiveKey = this.key(req.league.season, prior.scoringPeriodId);
        const archive = { me: prior.me.teamId, opponent: prior.opponent.teamId, feed: oldFeed, coverage: prev?.coverage };
        await this.deps.store.put(`archive:${archiveKey}`, archive);
      }
      await this.deps.store.put(`last:${key}`, last);
      this.last.set(key, last);
      const events = req.week ? [] : diffSnapshots(prev?.matchup, matchup, { league: req.league, at: done, sinceMs: prev ? done - prev.fetchedAt : 0 });
      // The 'current' key spans weeks: at rollover, drop last week's plays even though no new events exist yet.
      const periodChanged = oldFeed.length > 0 && (prior?.me.teamId !== matchup.me.teamId ||
        prior?.opponent?.teamId !== matchup.opponent?.teamId ||
        oldFeed.some(e => e.scoringPeriodId !== matchup.scoringPeriodId));
      if (events.length || periodChanged) {
        const feed = appendFeed(periodChanged ? [] : oldFeed, events);
        this.feeds.set(key, feed);
        await this.deps.store.put(`feed:${key}`, feed);
      }
      if ((await this.loadRetry(key)).failCount) await this.saveRetry(key, { ...NO_RETRY });
    } catch (err: any) {
      const kind: Exclude<FetchError, null> = err instanceof AdapterError ? err.kind : 'upstream';
      const failCount = (await this.loadRetry(key)).failCount + 1;
      const done = this.deps.now();
      await this.saveRetry(key, {
        failCount,
        nextRetryAt: done + backoffSeconds(failCount) * 1000,
        lastError: kind,
        lastErrorAt: new Date(done).toISOString(),
        detail: String(err?.message ?? err).slice(0, 200),
      });
    }
  }

  private async simulated(req: CardRequest, last: LastGood | null, nfl: NflState | null, feed: FeedEvent[]): Promise<CardResult> {
    const now = this.deps.now();
    if (req.simulate === 'hang') await (this.deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(20_000);
    const retry: RetryState = {
      failCount: 1,
      nextRetryAt: now + BACKOFF_S[0] * 1000,
      lastError: req.simulate === 'auth' ? 'auth' : req.simulate === 'hang' ? 'timeout' : 'upstream',
      lastErrorAt: new Date(now).toISOString(),
      detail: `simulated ${req.simulate}`,
    };
    return this.result(req, req.simulate === 'never' ? null : last, retry, nfl, false, feed);
  }

  private async result(
    req: CardRequest,
    last: LastGood | null,
    retry: RetryState,
    nfl: NflState | null,
    refreshed: boolean,
    feed: FeedEvent[],
    override?: { stale: boolean; error: Exclude<FetchError, null> },
  ): Promise<CardResult> {
    const now = this.deps.now();
    const failing = retry.failCount > 0 && retry.lastError !== null;
    const card: LeagueCard = {
      provider: req.league.provider,
      leagueId: req.league.leagueId,
      leagueName: req.league.displayName || last?.matchup.leagueName || `League ${req.league.leagueId}`,
      ...((req.league.scoringLabel ?? last?.matchup.scoringLabel) ? { scoringLabel: req.league.scoringLabel ?? last?.matchup.scoringLabel } : {}),
      matchup: last?.matchup ?? null,
      lastSuccessAt: last?.lastSuccessAt ?? null,
      stale: override?.stale ?? (!last || now >= last.freshUntil || failing),
      error: override?.error ?? (failing ? retry.lastError : null),
      failCount: retry.failCount,
      nextRetryAt: retry.nextRetryAt && failing ? new Date(retry.nextRetryAt).toISOString() : null,
    };
    const matchup = card.matchup;
    if (req.week) {
      const saved = await this.deps.store.get<{ me: string; opponent: string; feed: FeedEvent[]; coverage?: Coverage }>(
        `archive:${this.key(req.league.season, req.week)}`,
      );
      if (saved && matchup?.opponent && saved.me === matchup.me.teamId && saved.opponent === matchup.opponent.teamId) {
        feed = saved.feed;
        card.coverage = saved.coverage;
      } else feed = [];
    } else if (last?.coverage) {
      card.coverage = last.coverage;
    }
    const recapWeek = req.week ?? matchup?.scoringPeriodId;
    const recap = recapWeek && (!matchup || matchup.opponent)
      ? await this.loadRecap(`recap:${this.key(req.league.season, recapWeek)}`)
      : undefined;
    const myTeamId = matchup?.me.teamId || req.league.myTeamId;
    const ownsRecap = recap && (!myTeamId || recap.myTeamId === myTeamId)
      && (!matchup || recap.opponentId === matchup.opponent?.teamId);
    return {
      card,
      freshUntil: last && !failing ? last.freshUntil : null,
      nextRetryAt: failing ? retry.nextRetryAt : null,
      nfl: nfl ? { week: nfl.week, anyLive: nfl.anyLive, nextKickoff: nfl.nextKickoff } : null,
      refreshed,
      feed: (last ? feed.filter((e) => e.scoringPeriodId === last.matchup.scoringPeriodId) : feed).slice(0, FEED_PER_CARD)
        .map((event) => ({ ...event, leagueName: card.leagueName, scoringLabel: card.scoringLabel })),
      ...(ownsRecap ? { recap } : {}),
    };
  }

  private calibrationRecords = new Map<string, CalibrationRecord | undefined>();

  /**
   * Forecast samples and finals for the live week (see calibration.ts). At
   * most one write per stage and one per final or correction, never per poll.
   */
  private async recordCalibration(season: number, matchup: Matchup, at: string) {
    const key = `calib:${season}:mp${matchup.matchupPeriodId}`;
    const stored = this.calibrationRecords.has(key) ? this.calibrationRecords.get(key) : await this.deps.store.get<CalibrationRecord>(key);
    this.calibrationRecords.set(key, stored);
    const next = recordSample(stored, matchup, at, season);
    if (!next || next === stored) return;
    await this.deps.store.put(key, next);
    this.calibrationRecords.set(key, next);
  }

  /** Every saved calibration record for a season, by matchup period. Reads only. */
  async calibration(season: number): Promise<CalibrationRecord[]> {
    const records = await Promise.all(Array.from({ length: 25 }, (_, i) =>
      this.deps.store.get<CalibrationRecord>(`calib:${season}:mp${i + 1}`)));
    return records.filter((r): r is CalibrationRecord => !!r);
  }

  async health(season: number) {
    const key = this.key(season);
    const retry = await this.loadRetry(key);
    const last = await this.loadLast(key);
    return {
      lastSuccessAt: last?.lastSuccessAt ?? null,
      freshUntil: last ? new Date(last.freshUntil).toISOString() : null,
      cacheAgeS: last ? Math.round((this.deps.now() - last.fetchedAt) / 1000) : null,
      ...retry,
      nextRetryAt: retry.nextRetryAt ? new Date(retry.nextRetryAt).toISOString() : null,
    };
  }
}

/** Cache of NFL state per week inside the NFL Durable Object (same freshness rule). */
export class NflCache {
  private mem = new Map<string, { state: NflState; freshUntil: number }>();
  private inflight = new Map<string, Promise<NflState>>();

  constructor(
    private deps: { store: KvStore; now: () => number; fetch: (week?: number, season?: number) => Promise<NflState>; maxTtlS?: number },
  ) {}

  async get(week?: number, season?: number): Promise<NflState> {
    const key = week ? `${season ? `${season}:` : ''}w${week}` : 'current';
    const now = this.deps.now();
    let hit = this.mem.get(key);
    if (!hit) {
      const stored = await this.deps.store.get<{ state: NflState; freshUntil: number }>(`nfl:${key}`);
      if (stored) this.mem.set(key, (hit = stored));
    }
    if (hit && now < hit.freshUntil) return hit.state;
    let p = this.inflight.get(key);
    if (!p) {
      p = (async () => {
        try {
          const state = await this.deps.fetch(week, season);
          const t = this.deps.now();
          const entry = { state, freshUntil: t + Math.min(this.deps.maxTtlS ?? Infinity, freshnessTtlSeconds(state, new Date(t))) * 1000 };
          this.mem.set(key, entry);
          await this.deps.store.put(`nfl:${key}`, entry);
          return state;
        } catch (err) {
          if (hit) return { ...hit.state, stale: true };
          throw err;
        }
      })().finally(() => this.inflight.delete(key));
      this.inflight.set(key, p);
    }
    return p;
  }

  health() {
    return [...this.mem.entries()].map(([k, v]) => ({ key: k, week: v.state.week, anyLive: v.state.anyLive, nextKickoff: v.state.nextKickoff, freshUntil: new Date(v.freshUntil).toISOString() }));
  }
}

/** Server-directed poll time (plan §3.4). */
export function computeNextPollAt(results: Pick<CardResult, 'freshUntil' | 'nextRetryAt' | 'nfl'>[], now: number, rand = Math.random, minMs = 15_000): number {
  const candidates: number[] = [];
  for (const r of results) {
    if (r.freshUntil && r.freshUntil > now) candidates.push(r.freshUntil + (minMs < 15_000 ? 250 : 1500 + Math.floor(rand() * 1500)));
    if (r.nextRetryAt && r.nextRetryAt > now) candidates.push(r.nextRetryAt + 500);
    if (r.nfl?.nextKickoff) {
      const k = Date.parse(r.nfl.nextKickoff);
      if (k > now) candidates.push(k + 2000);
    }
  }
  const next = candidates.length ? Math.min(...candidates) : now + 60_000;
  return Math.min(now + 15 * 60_000, Math.max(now + minMs, next));
}
