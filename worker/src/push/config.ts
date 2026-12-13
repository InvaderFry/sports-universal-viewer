import type { Env } from '../env';
import { validVapid, type VapidKeys } from './webpush';

/** VAPID keys when closed-app notifications are switched on and configured, else null. */
export function pushConfig(env: Env): VapidKeys | null {
  if (env.WEB_PUSH !== 'true' || !env.PUSH) return null;
  const keys = { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT };
  return validVapid(keys) ? keys : null;
}
