// Closed-app notifications: browser subscription plus the owner-only
// /api/push routes. Every write is a same-origin JSON POST.
export type PushDetail = 'generic' | 'full';
export interface PushPrefs { leagues: string[]; events: string[]; close: number; detail: PushDetail }
export type PushInfo = { enabled: false } | { enabled: true; publicKey: string; events: string[] };

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch('/api/push/' + path, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'manual',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(String((data as { detail?: string }).detail ?? `Server error ${res.status}`));
  return data as T;
}

export async function pushInfo(): Promise<PushInfo> {
  const res = await fetch('/api/push', { credentials: 'same-origin', cache: 'no-store', redirect: 'manual' });
  return res.ok ? res.json() : { enabled: false };
}

/** The installed app's service worker registration, if the browser supports push. */
export async function pushRegistration(): Promise<ServiceWorkerRegistration | undefined> {
  if (!('serviceWorker' in navigator) || typeof PushManager === 'undefined') return undefined;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg?.pushManager ? reg : undefined;
}

export const pushStatus = (endpoint: string) =>
  post<{ subscribed: false } | ({ subscribed: true } & PushPrefs)>('status', { endpoint });

/** Must run from a click: browsers only show the permission prompt for a user gesture. */
export async function enablePush(reg: ServiceWorkerRegistration, publicKey: string, prefs: PushPrefs) {
  if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications are blocked for this site.');
  const sub = await reg.pushManager.getSubscription() ?? await reg.pushManager.subscribe({
    userVisibleOnly: true, applicationServerKey: decodeKey(publicKey),
  });
  await savePush(sub, prefs);
  return sub;
}

export const savePush = (sub: PushSubscription, prefs: PushPrefs) => post('subscribe', { subscription: sub.toJSON(), prefs });
export const testPush = (endpoint: string) => post<{ outcome: string }>('test', { endpoint });

export async function disablePush(sub: PushSubscription) {
  await post('unsubscribe', { endpoint: sub.endpoint });
  await sub.unsubscribe().catch(() => false);
}

function decodeKey(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
}
