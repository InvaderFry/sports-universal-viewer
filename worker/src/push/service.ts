// Closed-app Web Push for the owner's devices (plan §10, "Closed-app Web
// Push"). Pure apart from the injected store, clock and fetch, so it runs the
// same in the PushDO and in tests. Delivery runs from scheduled collection.
import type { LeagueCard } from '../adapters/types';
import { alertEvents, reliable, type AlertEvent, type AlertKind } from '../alertEvents';
import { b64url, sendPush, validSubscription, type PushSubscriptionJson, type VapidKeys } from './webpush';

export const PUSH_EVENTS = ['lead', 'close', 'lineup', 'final'] as const satisfies readonly AlertKind[];
export type PushEvent = (typeof PUSH_EVENTS)[number];

export interface PushPrefs {
  /** League IDs to notify about. */
  leagues: string[];
  events: PushEvent[];
  /** Close-margin threshold in points (1–50). */
  close: number;
  /** 'generic' hides league names and scores on the lock screen. */
  detail: 'generic' | 'full';
}

export interface StoredSubscription extends PushPrefs {
  id: string;
  subscription: PushSubscriptionJson;
  createdAt: string;
  updatedAt: string;
  lastSentAt?: string;
  failures: number;
  firstFailureAt?: string;
}

export interface PushStore {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<unknown>;
  list<T>(prefix: string): Promise<Map<string, T>>;
}

interface Baseline { week: number; card: LeagueCard }
interface Sent { week: number; keys: string[] }

export const MAX_DEVICES = 10;
const MAX_SENDS_PER_RUN = 30;
/** Drop a device after this many failed sends spread over at least a day. */
const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 24 * 3600_000;

export class PushInputError extends Error {}

async function subscriptionId(endpoint: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint));
  return b64url(hash).slice(0, 22);
}

/** Validates prefs from the browser against the configured leagues. */
export function parsePrefs(raw: any, leagueIds: readonly string[]): PushPrefs {
  const leagues = Array.isArray(raw?.leagues) ? [...new Set(raw.leagues.map(String))] as string[] : [];
  const events = Array.isArray(raw?.events) ? [...new Set(raw.events.map(String))] as string[] : [];
  const close = Number(raw?.close ?? 5);
  if (!leagues.length || leagues.some(id => !leagueIds.includes(id))) throw new PushInputError('choose configured leagues');
  if (!events.length || events.some(e => !(PUSH_EVENTS as readonly string[]).includes(e))) throw new PushInputError('choose supported events');
  if (!Number.isFinite(close) || close < 1 || close > 50) throw new PushInputError('close threshold must be 1–50');
  const detail = raw?.detail === 'full' ? 'full' : 'generic';
  return { leagues, events: events as PushEvent[], close, detail };
}

const GENERIC: Record<PushEvent, string> = {
  lead: 'A lead changed in one of your matchups.',
  close: 'One of your matchups is close.',
  lineup: 'A lineup needs attention.',
  final: 'A final score is in.',
};

/** Lock-screen text. Generic by default: no league names or scores. */
export function notification(sub: PushPrefs, card: LeagueCard, events: AlertEvent[]) {
  const url = '/#/m/' + encodeURIComponent(card.leagueId);
  if (sub.detail === 'full') {
    return { title: card.leagueName, body: events.map(e => e.text).join(' · '), tag: 'hub-' + card.leagueId, url };
  }
  const kinds = [...new Set(events.map(e => e.kind as PushEvent))];
  return { title: 'Fantasy Hub', body: kinds.length === 1 ? GENERIC[kinds[0]!] : 'New game-day updates.', tag: 'hub-' + card.leagueId, url };
}

export class PushService {
  constructor(private deps: { store: PushStore; now: () => number; fetch?: typeof fetch }) {}

  async subscribe(subscription: unknown, prefs: PushPrefs): Promise<{ id: string }> {
    if (!validSubscription(subscription)) throw new PushInputError('unsupported push subscription');
    const s = subscription as PushSubscriptionJson;
    const id = await subscriptionId(s.endpoint);
    const key = 'sub:' + id;
    const existing = await this.deps.store.get<StoredSubscription>(key);
    if (!existing && (await this.deps.store.list('sub:')).size >= MAX_DEVICES) {
      throw new PushInputError(`at most ${MAX_DEVICES} devices`);
    }
    const at = new Date(this.deps.now()).toISOString();
    const stored: StoredSubscription = {
      id, ...prefs,
      subscription: { endpoint: s.endpoint, expirationTime: s.expirationTime ?? null, keys: { p256dh: s.keys.p256dh, auth: s.keys.auth } },
      createdAt: existing?.createdAt ?? at, updatedAt: at, failures: 0,
      ...(existing?.lastSentAt ? { lastSentAt: existing.lastSentAt } : {}),
    };
    await this.deps.store.put(key, stored);
    return { id };
  }

  async unsubscribe(endpoint: string): Promise<void> {
    const id = await subscriptionId(String(endpoint));
    await this.remove(id);
  }

  async status(endpoint: string): Promise<{ subscribed: false } | ({ subscribed: true } & PushPrefs)> {
    const s = await this.deps.store.get<StoredSubscription>('sub:' + await subscriptionId(String(endpoint)));
    return s ? { subscribed: true, leagues: s.leagues, events: s.events, close: s.close, detail: s.detail } : { subscribed: false };
  }

  /** Sends a generic test message to one device. */
  async test(endpoint: string, vapid: VapidKeys): Promise<{ outcome: string }> {
    const s = await this.deps.store.get<StoredSubscription>('sub:' + await subscriptionId(String(endpoint)));
    if (!s) throw new PushInputError('this device is not subscribed');
    const { outcome } = await this.send(s, vapid, { title: 'Fantasy Hub', body: 'Notifications work on this device.', tag: 'hub-test', url: '/' });
    return { outcome };
  }

  /**
   * Compares each fresh card with the last fresh card for that league and
   * notifies subscribed devices once per transition.
   */
  async deliver(cards: LeagueCard[], week: number, vapid: VapidKeys): Promise<{ sent: number; removed: number; skipped: number }> {
    const store = this.deps.store;
    const subs = [...(await store.list<StoredSubscription>('sub:')).values()];
    const stats = { sent: 0, removed: 0, skipped: 0 };
    const now = this.deps.now();
    const live: StoredSubscription[] = [];
    for (const s of subs) {
      if (s.subscription.expirationTime && s.subscription.expirationTime <= now) {
        await this.remove(s.id);
        stats.removed++;
      } else live.push(s);
    }
    for (const card of cards) {
      if (!reliable(card, week)) continue;
      const baseKey = 'base:' + card.leagueId;
      const base = await store.get<Baseline>(baseKey);
      await store.put(baseKey, { week, card } satisfies Baseline);
      if (!base || base.week !== week || base.card.lastSuccessAt === card.lastSuccessAt) continue;
      for (const s of live) {
        if (!s.leagues.includes(card.leagueId)) continue;
        const events = alertEvents(base.card, card, week, new Set(s.events), s.close);
        if (!events.length) continue;
        const sentKey = `sent:${s.id}:${card.leagueId}`;
        const prior = await store.get<Sent>(sentKey);
        const already = new Set(prior?.week === week ? prior.keys : []);
        const fresh = events.filter(e => !already.has(e.key));
        if (!fresh.length) continue;
        if (stats.sent >= MAX_SENDS_PER_RUN) { stats.skipped++; continue; }
        const { outcome } = await this.send(s, vapid, notification(s, card, fresh), 'league-' + card.leagueId);
        if (outcome === 'gone') { stats.removed++; live.splice(live.indexOf(s), 1); continue; }
        if (outcome !== 'sent') continue;
        stats.sent++;
        // Keep the transition record bounded per device and league-week.
        await store.put(sentKey, { week, keys: [...already, ...fresh.map(e => e.key)].slice(-200) } satisfies Sent);
      }
    }
    return stats;
  }

  private async send(s: StoredSubscription, vapid: VapidKeys, payload: object, topic?: string) {
    const now = this.deps.now();
    let result: Awaited<ReturnType<typeof sendPush>>;
    try {
      result = await sendPush(vapid, s.subscription, payload, { now, topic, ...(this.deps.fetch ? { fetch: this.deps.fetch } : {}) });
    } catch {
      result = { outcome: 'retry', status: 0 };
    }
    const at = new Date(now).toISOString();
    if (result.outcome === 'gone') {
      await this.remove(s.id);
    } else if (result.outcome === 'sent') {
      Object.assign(s, { lastSentAt: at, failures: 0 });
      delete s.firstFailureAt;
      await this.deps.store.put('sub:' + s.id, s);
    } else {
      s.failures++;
      s.firstFailureAt ??= at;
      if (s.failures >= MAX_FAILURES && now - Date.parse(s.firstFailureAt) >= FAILURE_WINDOW_MS) {
        await this.remove(s.id);
        return { outcome: 'gone' as const };
      }
      await this.deps.store.put('sub:' + s.id, s);
    }
    return result;
  }

  private async remove(id: string) {
    await this.deps.store.delete('sub:' + id);
    for (const key of (await this.deps.store.list(`sent:${id}:`)).keys()) await this.deps.store.delete(key);
  }
}
