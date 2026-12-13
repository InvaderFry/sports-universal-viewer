// Durable Objects (plan v3.1): one LeagueDO per (user scope, provider, league)
// and one global NflDO. They hold the snapshot/last-good/backoff state, share
// one upstream fetch across all devices, and do the parsing outside the front
// Worker's 10 ms CPU budget. No timers or alarms, so an idle object can
// hibernate and stops accruing duration.
import { DurableObject } from 'cloudflare:workers';
import { EspnClient, makeEspnAdapter, type EspnCreds, type EspnFetchTimings } from './adapters/espn';
import type { LeagueConfig, NflState } from './adapters/types';
import type { Env } from './env';
import { fetchNflState } from './nflState';
import { currentKey, settingsKey, upstreamFor } from './replay';
import { NflCache, SnapshotService, type CardRequest, type CardResult, type KvStore } from './snapshot';
import type { LeagueCard } from './adapters/types';
import { pushConfig } from './push/config';
import { PushInputError, PushService, type PushPrefs } from './push/service';

function kv(storage: DurableObjectStorage): KvStore {
  return {
    get: (k) => storage.get(k),
    put: (k, v) => storage.put(k, v),
  };
}

export interface LeagueCardRequest extends CardRequest {
  creds: EspnCreds;
  timeoutMs: number;
}

export class LeagueDO extends DurableObject<Env> {
  private svc: SnapshotService;
  private lastTimings: EspnFetchTimings = {};
  private req: LeagueCardRequest | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const store = kv(ctx.storage);
    const nfl = () => this.env.NFL.get(this.env.NFL.idFromName('global'));
    let legacySeason: Promise<number | undefined> | undefined;
    const upstream = upstreamFor(env);
    this.svc = new SnapshotService({
      store,
      now: Date.now,
      ...(upstream.maxTtlS ? { maxTtlS: upstream.maxTtlS } : {}),
      ...(upstream.replayUrl ? { currentKey: currentKey(upstream) } : {}),
      getNfl: (week, season) => nfl().state(week, season) as Promise<NflState>,
      // Pre-season-key storage only exists on deployed objects, never in a replay.
      ...(upstream.replayUrl ? {} : { legacySeason: () => legacySeason ??= store.get<{ raw?: { seasonId?: number } }>('settings').then((settings) => settings?.raw?.seasonId) }),
      fetchMatchup: async (league: LeagueConfig, week, nflState) => {
        const r = this.req!;
        const timings: EspnFetchTimings = {};
        this.lastTimings = timings;
        const adapter = makeEspnAdapter(new EspnClient(r.creds, { timeoutMs: r.timeoutMs, base: upstream.espnBase }), {
          swid: r.creds.swid,
          timings,
          settingsStore: {
            get: async () => (await store.get(settingsKey(league.season, upstream)))
              ?? (upstream.replayUrl ? undefined : await store.get('settings')),
            put: (v) => store.put(settingsKey(league.season, upstream), v),
          },
          nflForWeek: (w, season) => nfl().state(w, season) as Promise<NflState>,
        });
        return adapter.getMatchup(league, week, r.creds, nflState);
      },
    });
  }

  async getCard(req: LeagueCardRequest): Promise<CardResult & { timings: EspnFetchTimings }> {
    if (req.league.provider !== 'espn') throw new Error(`provider ${req.league.provider} not supported yet`);
    this.req = req;
    const res = await this.svc.getCard(req);
    return { ...res, timings: res.refreshed ? this.lastTimings : {} };
  }

  async peek(req: CardRequest): Promise<CardResult> {
    return this.svc.peek(req);
  }

  async health(season: number) {
    return this.svc.health(season);
  }

  async calibration(season: number) {
    return this.svc.calibration(season);
  }
}

export class NflDO extends DurableObject<Env> {
  private cache: NflCache;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const upstream = upstreamFor(env);
    this.cache = new NflCache({
      store: kv(ctx.storage),
      now: Date.now,
      fetch: (week, season) => fetchNflState({ week, season, timeoutMs: 2500, url: upstream.scoreboardUrl }),
      ...(upstream.maxTtlS ? { maxTtlS: upstream.maxTtlS } : {}),
    });
  }

  async state(week?: number, season?: number): Promise<NflState> {
    return this.cache.get(week, season);
  }

  async health() {
    return this.cache.health();
  }
}

/**
 * One per owner scope: the owner's push subscriptions, the last fresh card
 * per league and sent transitions. VAPID keys stay in this object's env.
 */
export class PushDO extends DurableObject<Env> {
  private svc: PushService;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const storage = ctx.storage;
    this.svc = new PushService({
      now: Date.now,
      store: {
        get: (k) => storage.get(k),
        put: (k, v) => storage.put(k, v),
        delete: (k) => storage.delete(k),
        list: (prefix) => storage.list({ prefix }),
      },
    });
  }

  private vapid() {
    const v = pushConfig(this.env);
    if (!v) throw new PushInputError('push is disabled');
    return v;
  }

  // RPC loses Error subclasses, so input errors come back as values.
  private async guard<T>(fn: () => Promise<T>): Promise<T | { inputError: string }> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof PushInputError) return { inputError: err.message };
      throw err;
    }
  }

  async subscribe(subscription: unknown, prefs: PushPrefs) {
    return this.guard(() => (this.vapid(), this.svc.subscribe(subscription, prefs)));
  }

  async unsubscribe(endpoint: string) {
    return this.guard(async () => (await this.svc.unsubscribe(endpoint), { ok: true }));
  }

  async status(endpoint: string) {
    return this.guard(() => this.svc.status(endpoint));
  }

  async test(endpoint: string) {
    return this.guard(() => this.svc.test(endpoint, this.vapid()));
  }

  async deliver(cards: LeagueCard[], week: number) {
    const v = pushConfig(this.env);
    return v ? this.svc.deliver(cards, week, v) : { sent: 0, removed: 0, skipped: 0 };
  }
}
