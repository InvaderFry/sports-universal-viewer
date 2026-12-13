// Web Push sending with WebCrypto only: VAPID (RFC 8292) and aes128gcm
// message encryption (RFC 8291 over RFC 8188). No runtime dependencies.

const enc = new TextEncoder();

export function b64url(bytes: Uint8Array | ArrayBuffer): string {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(s: string): Uint8Array {
  const pad = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  return Uint8Array.from(atob(pad), (c) => c.charCodeAt(0));
}

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

/** Browser PushSubscription.toJSON() shape. */
export interface PushSubscriptionJson {
  endpoint: string;
  expirationTime?: number | null;
  keys: { p256dh: string; auth: string };
}

/** Push services the major browsers use. Anything else is refused. */
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^(?:[a-z0-9-]+\.)*push\.apple\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/];

export function allowedEndpoint(endpoint: string): boolean {
  let url: URL;
  try { url = new URL(endpoint); } catch { return false; }
  return url.protocol === 'https:' && !url.port && !url.username && !url.password && endpoint.length <= 1024 &&
    PUSH_HOSTS.some((re) => re.test(url.hostname));
}

/** Validates a subscription from the browser: allowed host and well-formed keys. */
export function validSubscription(s: any): s is PushSubscriptionJson {
  if (!s || typeof s.endpoint !== 'string' || !allowedEndpoint(s.endpoint)) return false;
  if (typeof s.keys?.p256dh !== 'string' || typeof s.keys?.auth !== 'string') return false;
  try {
    const pub = fromB64url(s.keys.p256dh);
    const auth = fromB64url(s.keys.auth);
    return pub.length === 65 && pub[0] === 4 && auth.length === 16;
  } catch {
    return false;
  }
}

/**
 * RFC 8291 aes128gcm body: one record, salt and sender key in the header.
 * `test` lets unit tests pin the salt and sender key pair.
 */
export async function encryptPayload(
  sub: PushSubscriptionJson,
  plaintext: Uint8Array,
  test?: { salt: Uint8Array; senderKeys: CryptoKeyPair },
): Promise<Uint8Array> {
  const uaPublic = fromB64url(sub.keys.p256dh);
  const authSecret = fromB64url(sub.keys.auth);
  const sender = test?.senderKeys ?? (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', sender.publicKey) as ArrayBuffer);
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey } as any, sender.privateKey, 256));
  const ikm = await hkdf(authSecret, ecdhSecret, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = test?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  // 0x02 marks the last (only) record; no extra padding.
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(plaintext, new Uint8Array([2]))));
  const rs = 4096;
  if (plaintext.length + 1 + 16 > rs) throw new Error('push payload too large');
  const header = new Uint8Array(21);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, rs);
  header[20] = asPublic.length;
  return concat(header, asPublic, sealed);
}

export interface VapidKeys {
  /** Uncompressed P-256 public key, base64url (65 bytes). */
  publicKey: string;
  /** P-256 private scalar d, base64url (32 bytes). */
  privateKey: string;
  /** mailto: or https: contact for push services. */
  subject: string;
}

export function validVapid(v: Partial<VapidKeys>): v is VapidKeys {
  try {
    return !!v.subject && /^(mailto:|https:\/\/)/.test(v.subject) &&
      fromB64url(v.publicKey ?? '').length === 65 && fromB64url(v.privateKey ?? '').length === 32;
  } catch {
    return false;
  }
}

const signingKeys = new Map<string, Promise<CryptoKey>>();
function signingKey(v: VapidKeys): Promise<CryptoKey> {
  let k = signingKeys.get(v.privateKey);
  if (!k) {
    const pub = fromB64url(v.publicKey);
    k = crypto.subtle.importKey('jwk', {
      kty: 'EC', crv: 'P-256', d: v.privateKey, x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33, 65)), ext: false,
    }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    signingKeys.set(v.privateKey, k);
  }
  return k;
}

/** VAPID JWT (ES256) for the push service origin, valid for 12 hours. */
export async function vapidJwt(v: VapidKeys, endpoint: string, now: number): Promise<string> {
  const header = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64url(enc.encode(JSON.stringify({
    aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: v.subject,
  })));
  const input = `${header}.${claims}`;
  // WebCrypto returns r||s (P1363), which is the JWS ES256 format.
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, await signingKey(v), enc.encode(input));
  return `${input}.${b64url(sig)}`;
}

export type SendOutcome = 'sent' | 'gone' | 'retry' | 'rejected';

/**
 * Sends one encrypted message. 404/410 means the subscription is dead.
 * Redirects are never followed. `topic` lets the service replace an
 * undelivered message with a newer one.
 */
export async function sendPush(
  v: VapidKeys,
  sub: PushSubscriptionJson,
  payload: unknown,
  opts: { now: number; topic?: string; ttlS?: number; fetch?: typeof fetch },
): Promise<{ outcome: SendOutcome; status: number }> {
  if (!allowedEndpoint(sub.endpoint)) return { outcome: 'rejected', status: 0 };
  const body = await encryptPayload(sub, enc.encode(JSON.stringify(payload)));
  const res = await (opts.fetch ?? fetch)(sub.endpoint, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      Authorization: `vapid t=${await vapidJwt(v, sub.endpoint, opts.now)}, k=${v.publicKey}`,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: String(opts.ttlS ?? 3600),
      Urgency: 'high',
      ...(opts.topic ? { Topic: opts.topic } : {}),
    },
    body,
  });
  await res.body?.cancel();
  const status = res.status;
  if (status === 404 || status === 410) return { outcome: 'gone', status };
  if (status >= 200 && status < 300) return { outcome: 'sent', status };
  if (status === 429 || status >= 500) return { outcome: 'retry', status };
  return { outcome: 'rejected', status };
}

/** Generates a VAPID key pair in the format the secrets expect. */
export async function generateVapidKeys(): Promise<{ publicKey: string; privateKey: string }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey) as JsonWebKey;
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey) as ArrayBuffer);
  return { publicKey: b64url(pub), privateKey: jwk.d! };
}
