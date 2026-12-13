import { createECDH, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { WORKER_DIR } from '../scripts/lib';
import { parseEspnMatchup, summarizeLeagueSettings } from '../src/adapters/espn';
import type { LeagueCard, Matchup, NflState } from '../src/adapters/types';
import { collectScores } from '../src/background';
import type { Env } from '../src/env';
import app from '../src/index';
import { parseScoreboard } from '../src/nflState';
import { MAX_DEVICES, notification, parsePrefs, PushService, type PushPrefs, type PushStore } from '../src/push/service';
import { b64url, generateVapidKeys, type VapidKeys } from '../src/push/webpush';
import { syntheticLive, syntheticSettings } from './synthetic';

const ece = createRequire(import.meta.url)('http_ece');
const nfl = parseScoreboard(JSON.parse(readFileSync(join(WORKER_DIR, 'test/fixtures/nfl/2026-w12-live.json'), 'utf8')), new Date('2026-11-29T20:10:00Z'));
const live = parseEspnMatchup(syntheticLive(), summarizeLeagueSettings(syntheticSettings()), { myTeamId: '1', scoringPeriodId: 12, nfl });

let at = 0;
const card = (m: Partial<Matchup>, leagueId = '1'): LeagueCard => ({
  provider: 'espn', leagueId, leagueName: 'Home League', matchup: { ...live, ...m },
  lastSuccessAt: new Date(Date.parse('2026-11-29T20:00:00Z') + 60_000 * at++).toISOString(),
  stale: false, error: null, failCount: 0, nextRetryAt: null,
});

function memoryStore(): PushStore & { data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    get: async (k) => structuredClone(data.get(k)) as any,
    put: async (k, v) => { data.set(k, structuredClone(v)); },
    delete: async (k) => data.delete(k),
    list: async (prefix) => new Map([...data].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)])) as any,
  };
}

function device(endpoint = 'https://fcm.googleapis.com/fcm/send/' + randomBytes(6).toString('hex')) {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  const subscription = { endpoint, expirationTime: null, keys: { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(auth) } };
  const read = (body: Uint8Array) => JSON.parse(ece.decrypt(Buffer.from(body), { version: 'aes128gcm', privateKey: ecdh, authSecret: auth.toString('base64url') }).toString());
  return { subscription, read };
}

let vapid: VapidKeys;
beforeAll(async () => { vapid = { ...(await generateVapidKeys()), subject: 'mailto:owner@example.com' }; });

function service(status: number | ((url: string) => number) = 201) {
  const store = memoryStore();
  const sent: { url: string; body: Uint8Array; headers: Record<string, string> }[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    sent.push({ url, body: init.body as Uint8Array, headers: init.headers as Record<string, string> });
    return new Response(null, { status: typeof status === 'function' ? status(url) : status });
  }) as unknown as typeof globalThis.fetch;
  let now = Date.parse('2026-11-29T20:10:00Z');
  const svc = new PushService({ store, now: () => now, fetch });
  return { svc, store, sent, advance: (ms: number) => { now += ms; } };
}

const prefs = (o: Partial<PushPrefs> = {}): PushPrefs => ({ leagues: ['1'], events: ['lead', 'close', 'final', 'lineup'], close: 5, detail: 'generic', ...o });

describe('PushService', () => {
  it('notifies once per lead change with a generic lock-screen message', async () => {
    const { svc, sent } = service();
    const d = device();
    await svc.subscribe(d.subscription, prefs());
    const behind = card({ margin: -3, status: 'live' });
    const ahead = card({ margin: 4, status: 'live' });
    expect(await svc.deliver([behind], 12, vapid)).toMatchObject({ sent: 0 }); // first sighting is the baseline
    expect(await svc.deliver([ahead], 12, vapid)).toMatchObject({ sent: 1 });
    expect(d.read(sent[0]!.body)).toEqual({ title: 'Fantasy Hub', body: 'A lead changed in one of your matchups.', tag: 'hub-1', url: '/#/m/1' });
    expect(sent[0]!.headers.Topic).toBe('league-1');
    expect(await svc.deliver([ahead], 12, vapid)).toMatchObject({ sent: 0 }); // same snapshot again
    expect(await svc.deliver([{ ...ahead, lastSuccessAt: new Date().toISOString() }], 12, vapid)).toMatchObject({ sent: 0 });
  });

  it('shows league names and scores only when the device opted in', async () => {
    const { svc, sent } = service();
    const d = device();
    await svc.subscribe(d.subscription, prefs({ detail: 'full', events: ['final'] }));
    await svc.deliver([card({ margin: 2, status: 'live' })], 12, vapid);
    await svc.deliver([card({ margin: 2, status: 'final' })], 12, vapid);
    expect(d.read(sent[0]!.body)).toMatchObject({ title: 'Home League', body: expect.stringMatching(/^Win · /) });
  });

  it('respects league and event choices and ignores stale or other-week cards', async () => {
    const { svc, sent } = service();
    await svc.subscribe(device().subscription, prefs({ leagues: ['2'] }));
    await svc.subscribe(device().subscription, prefs({ events: ['final'] }));
    await svc.deliver([card({ margin: -3, status: 'live' })], 12, vapid);
    await svc.deliver([{ ...card({ margin: 4, status: 'live' }), stale: true }], 12, vapid);
    await svc.deliver([card({ margin: 4, status: 'live' })], 13, vapid);
    await svc.deliver([card({ margin: 5, status: 'live' })], 12, vapid);
    expect(sent).toHaveLength(0);
  });

  it('removes gone devices, keeps retrying others and drops repeated failures after a day', async () => {
    const goneDevice = device('https://updates.push.services.mozilla.com/wpush/v2/gone');
    const flaky = device('https://web.push.apple.com/flaky');
    const { svc, store, advance } = service((url) => url.endsWith('gone') ? 410 : 503);
    await svc.subscribe(goneDevice.subscription, prefs());
    await svc.subscribe(flaky.subscription, prefs());
    let margin = -1;
    const flip = async () => { margin = -margin; return svc.deliver([card({ margin: margin * 3, status: 'live' })], 12, vapid); };
    await flip();
    expect(await flip()).toMatchObject({ removed: 1, sent: 0 });
    expect(await svc.status(goneDevice.subscription.endpoint)).toEqual({ subscribed: false });
    for (let i = 0; i < 4; i++) await flip();
    expect((await svc.status(flaky.subscription.endpoint)).subscribed).toBe(true); // 5 failures, but within a day
    advance(25 * 3600_000);
    await flip();
    expect((await svc.status(flaky.subscription.endpoint)).subscribed).toBe(false);
    expect([...store.data.keys()].filter(k => k.startsWith('sub:') || k.startsWith('sent:'))).toEqual([]);
  });

  it('drops expired subscriptions and limits the number of devices', async () => {
    const { svc } = service();
    const expired = device();
    await svc.subscribe({ ...expired.subscription, expirationTime: Date.parse('2026-11-29T20:00:00Z') }, prefs());
    expect(await svc.deliver([], 12, vapid)).toMatchObject({ removed: 1 });
    for (let i = 0; i < MAX_DEVICES; i++) await svc.subscribe(device().subscription, prefs());
    await expect(svc.subscribe(device().subscription, prefs())).rejects.toThrow(/at most/);
  });

  it('refuses subscriptions to unknown push services', async () => {
    const { svc } = service();
    await expect(svc.subscribe(device('https://attacker.example/push').subscription, prefs())).rejects.toThrow(/unsupported/);
  });

  it('sends a test message to a subscribed device', async () => {
    const { svc, sent } = service();
    const d = device();
    await svc.subscribe(d.subscription, prefs());
    expect(await svc.test(d.subscription.endpoint, vapid)).toEqual({ outcome: 'sent' });
    expect(d.read(sent[0]!.body).body).toBe('Notifications work on this device.');
  });
});

describe('push prefs and messages', () => {
  it('validates leagues, events and threshold', () => {
    expect(parsePrefs({ leagues: ['1', '1'], events: ['lead'], close: 3, detail: 'full' }, ['1'])).toEqual({ leagues: ['1'], events: ['lead'], close: 3, detail: 'full' });
    expect(parsePrefs({ leagues: ['1'], events: ['final'] }, ['1']).detail).toBe('generic');
    expect(() => parsePrefs({ leagues: ['9'], events: ['lead'] }, ['1'])).toThrow();
    expect(() => parsePrefs({ leagues: ['1'], events: ['odds'] }, ['1'])).toThrow();
    expect(() => parsePrefs({ leagues: ['1'], events: ['lead'], close: 0 }, ['1'])).toThrow();
  });
  it('summarizes several generic events without details', () => {
    const msg = notification(prefs(), card({}), [{ kind: 'lead', key: 'a', text: 'x' }, { kind: 'close', key: 'b', text: 'y' }]);
    expect(msg).toMatchObject({ title: 'Fantasy Hub', body: 'New game-day updates.' });
  });
});

describe('/api/push routes', () => {
  const stub = { subscribe: vi.fn(async () => ({ id: 'abc' })), status: vi.fn(async () => ({ subscribed: false })), unsubscribe: vi.fn(), test: vi.fn(async () => ({ inputError: 'this device is not subscribed' })) };
  const env = (o: Partial<Env> = {}): Env => ({
    ENV: 'dev', ESPN_S2: 's2', ESPN_SWID: '{x}', ALLOWED_EMAIL: 'me@example.com', LEAGUE_IDS: '1,2', SEASON: '2026',
    WEB_PUSH: 'true', VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: vapid.subject,
    PUSH: { idFromName: (n: string) => n, get: () => stub } as any, LEAGUE: {} as any, NFL: {} as any, ...o,
  });
  const post = (path: string, body: unknown, e = env(), headers: Record<string, string> = { Origin: 'http://localhost:8787', 'Content-Type': 'application/json' }) =>
    app.request(`http://localhost:8787/api/push/${path}`, { method: 'POST', headers, body: JSON.stringify(body) }, e);

  it('reports whether push is enabled', async () => {
    expect(await (await app.request('http://localhost:8787/api/push', {}, env())).json()).toEqual({ enabled: true, publicKey: vapid.publicKey, events: ['lead', 'close', 'lineup', 'final'] });
    for (const off of [{ WEB_PUSH: 'false' }, { VAPID_PRIVATE_KEY: undefined }, { PUSH: undefined }]) {
      expect(await (await app.request('http://localhost:8787/api/push', {}, env(off))).json()).toEqual({ enabled: false });
      expect((await post('status', { endpoint: 'x' }, env(off))).status).toBe(404);
    }
  });

  it('requires a same-origin JSON request', async () => {
    expect((await post('status', { endpoint: 'x' }, env(), { Origin: 'https://evil.example', 'Content-Type': 'application/json' })).status).toBe(403);
    expect((await post('status', { endpoint: 'x' }, env(), { 'Content-Type': 'application/json' })).status).toBe(403);
    expect((await post('status', { endpoint: 'x' }, env(), { Origin: 'http://localhost:8787', 'Content-Type': 'text/plain' })).status).toBe(403);
  });

  it('validates prefs against configured leagues and passes input errors through', async () => {
    const res = await post('subscribe', { subscription: {}, prefs: { leagues: ['3'], events: ['lead'] } });
    expect(res.status).toBe(400);
    expect(stub.subscribe).not.toHaveBeenCalled();
    expect(await (await post('subscribe', { subscription: { endpoint: 'e' }, prefs: { leagues: ['2'], events: ['lead'] } })).json()).toEqual({ id: 'abc' });
    expect(stub.subscribe).toHaveBeenCalledWith({ endpoint: 'e' }, { leagues: ['2'], events: ['lead'], close: 5, detail: 'generic' });
    const test = await post('test', { endpoint: 'e' });
    expect(test.status).toBe(400);
    expect((await post('status', {})).status).toBe(400);
  });
});

describe('scheduled delivery', () => {
  const state: NflState = { ...nfl, seasonType: 2, anyLive: true };
  const base = {
    ENV: 'prod', BACKGROUND_SCORES: 'true', LEAGUE_IDS: '1', SEASON: '2026',
    ALLOWED_EMAIL: 'test@example.org', ACCESS_TEAM: 'team', ACCESS_AUD: 'aud', ESPN_S2: 's', ESPN_SWID: 'w',
    NFL: { idFromName: () => 'global', get: () => ({ state: async () => state }) },
    LEAGUE: { idFromName: (n: string) => n, get: () => ({ getCard: async () => ({ card: card({}) }) }) },
  };
  it('hands fresh cards to the owner push object only when enabled', async () => {
    const deliver = vi.fn(async () => ({ sent: 1, removed: 0, skipped: 0 }));
    const idFromName = vi.fn((n: string) => n);
    const PUSH = { idFromName, get: () => ({ deliver }) };
    await collectScores({ ...base, PUSH, WEB_PUSH: 'false' } as unknown as Env, Date.now());
    expect(deliver).not.toHaveBeenCalled();
    await collectScores({ ...base, PUSH, WEB_PUSH: 'true', VAPID_PUBLIC_KEY: vapid.publicKey, VAPID_PRIVATE_KEY: vapid.privateKey, VAPID_SUBJECT: vapid.subject } as unknown as Env, Date.now());
    expect(idFromName).toHaveBeenCalledWith('user:owner');
    expect(deliver).toHaveBeenCalledWith([expect.objectContaining({ leagueId: '1' })], 12);
  });
});
