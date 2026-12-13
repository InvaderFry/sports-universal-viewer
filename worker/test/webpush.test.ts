import { createECDH, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { importJWK, jwtVerify } from 'jose';
import { describe, expect, it } from 'vitest';
import {
  allowedEndpoint, b64url, encryptPayload, fromB64url, generateVapidKeys, sendPush, validSubscription, validVapid, vapidJwt,
} from '../src/push/webpush';

const ece = createRequire(import.meta.url)('http_ece');

function receiver() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = randomBytes(16);
  return {
    ecdh, auth,
    sub: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys: { p256dh: b64url(ecdh.getPublicKey()), auth: b64url(auth) } },
  };
}

describe('aes128gcm payload encryption', () => {
  it('decrypts with an independent implementation (http_ece)', async () => {
    const r = receiver();
    const body = await encryptPayload(r.sub, new TextEncoder().encode('{"title":"hi"}'));
    const plain = ece.decrypt(Buffer.from(body), { version: 'aes128gcm', privateKey: r.ecdh, authSecret: r.auth.toString('base64url') });
    expect(plain.toString()).toBe('{"title":"hi"}');
  });

  it('matches the RFC 8291 appendix A example', async () => {
    const asPublic = fromB64url('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
    const jwk = { kty: 'EC', crv: 'P-256', d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw', x: b64url(asPublic.slice(1, 33)), y: b64url(asPublic.slice(33)) };
    const privateKey = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const publicKey = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, true, []);
    const body = await encryptPayload(
      { endpoint: 'https://fcm.googleapis.com/x', keys: { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' } },
      new TextEncoder().encode('When I grow up, I want to be a watermelon'),
      { salt: fromB64url('DGv6ra1nlYgDCS1FRnbzlw'), senderKeys: { privateKey, publicKey } },
    );
    expect(b64url(body)).toBe('DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
  });
});

describe('VAPID', () => {
  it('signs an ES256 token for the push service origin', async () => {
    const keys = { ...(await generateVapidKeys()), subject: 'mailto:owner@example.com' };
    expect(validVapid(keys)).toBe(true);
    const now = Date.parse('2026-12-13T18:00:00Z');
    const token = await vapidJwt(keys, 'https://fcm.googleapis.com/fcm/send/abc', now);
    const pub = fromB64url(keys.publicKey);
    const key = await importJWK({ kty: 'EC', crv: 'P-256', x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33)) }, 'ES256');
    const { payload } = await jwtVerify(token, key, { audience: 'https://fcm.googleapis.com', currentDate: new Date(now) });
    expect(payload).toMatchObject({ sub: 'mailto:owner@example.com', exp: now / 1000 + 12 * 3600 });
  });
  it('rejects malformed keys and subjects', () => {
    expect(validVapid({ publicKey: 'abc', privateKey: 'def', subject: 'mailto:x@y' })).toBe(false);
    expect(validVapid({ publicKey: b64url(new Uint8Array(65)), privateKey: b64url(new Uint8Array(32)), subject: 'x@y' })).toBe(false);
  });
});

describe('push destinations', () => {
  it('allows only HTTPS endpoints of known push services', () => {
    for (const ok of ['https://fcm.googleapis.com/fcm/send/a', 'https://updates.push.services.mozilla.com/wpush/v2/a',
      'https://web.push.apple.com/QAB', 'https://wns2-by3p.notify.windows.com/w/?token=a']) expect(allowedEndpoint(ok)).toBe(true);
    for (const bad of ['http://fcm.googleapis.com/a', 'https://fcm.googleapis.com:8443/a', 'https://evil.com/fcm.googleapis.com',
      'https://fcm.googleapis.com.evil.com/a', 'https://user@fcm.googleapis.com/a', 'https://localhost/a', 'not a url']) expect(allowedEndpoint(bad)).toBe(false);
  });
  it('validates subscription keys', () => {
    const r = receiver();
    expect(validSubscription(r.sub)).toBe(true);
    expect(validSubscription({ ...r.sub, keys: { ...r.sub.keys, auth: 'AAAA' } })).toBe(false);
    expect(validSubscription({ ...r.sub, endpoint: 'https://example.com/push' })).toBe(false);
  });
});

describe('sendPush', () => {
  const keys = generateVapidKeys().then(k => ({ ...k, subject: 'mailto:owner@example.com' }));
  const send = async (status: number) => {
    const calls: RequestInit[] = [];
    const fetch = (async (_url: string, init: RequestInit) => { calls.push(init); return new Response(null, { status }); }) as unknown as typeof globalThis.fetch;
    const res = await sendPush(await keys, receiver().sub, { title: 't' }, { now: Date.now(), topic: 'league-1', fetch });
    return { res, init: calls[0]! };
  };
  it('posts an encrypted body without following redirects', async () => {
    const { res, init } = await send(201);
    expect(res.outcome).toBe('sent');
    expect(init.redirect).toBe('manual');
    expect(init.headers).toMatchObject({ 'Content-Encoding': 'aes128gcm', TTL: '3600', Topic: 'league-1' });
    expect((init.headers as Record<string, string>).Authorization).toMatch(/^vapid t=.+\..+\..+, k=/);
  });
  it.each([[410, 'gone'], [404, 'gone'], [301, 'rejected'], [400, 'rejected'], [429, 'retry'], [503, 'retry']])('maps HTTP %i to %s', async (status, outcome) => {
    expect((await send(status)).res.outcome).toBe(outcome);
  });
});
