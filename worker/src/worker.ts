import { collectScores } from './background';
import type { Env } from './env';
// Main entry: API (index.ts) + embedded web app + Durable Object classes.
import app from './index';
import { STATIC, BUILT } from './static.gen';

export { LeagueDO, NflDO, PushDO } from './durableObjects';

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
};

function serveStatic(path: string): Response | null {
  const key = path === '/' ? '/index.html' : path;
  let entry = STATIC[key];
  // Hash routing means every app URL is "/", but tolerate deep links.
  if (!entry && !/\.[a-z0-9]+$/i.test(key)) entry = STATIC['/index.html'];
  if (!entry) return null;
  const body = entry.base64 ? Uint8Array.from(atob(entry.body), (c) => c.charCodeAt(0)) : entry.body;
  return new Response(body, {
    headers: {
      'Content-Type': entry.type,
      // Hashed build assets never change; the shell, SW and manifest must revalidate.
      'Cache-Control': key.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
      ...SECURITY_HEADERS,
    },
  });
}

app.get('*', (c) => {
  const res = serveStatic(new URL(c.req.url).pathname);
  if (res) return res;
  if (!BUILT) return c.text('Web app not built. Run `pnpm build` before deploying.', 503);
  return c.text('Not found', 404);
});

export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledController, env: Env) {
    await collectScores(env, event.scheduledTime);
  },
};
