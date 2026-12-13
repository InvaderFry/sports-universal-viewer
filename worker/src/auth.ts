// Cloudflare Access JWT verification (plan §2.6). The Worker verifies the JWT
// itself even though Access sits in front, so a misconfigured route or an
// unprotected hostname can't expose data.
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { Env } from './env';

export const OWNER_ID = 'owner';

export interface CurrentUser {
  userId: string;
  email: string;
}

export class AuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthError';
  }
}

// Cached per isolate (plan §3.5 mitigation 3): jose also caches fetched keys.
const jwksByTeam = new Map<string, JWTVerifyGetKey>();
function jwksFor(team: string): JWTVerifyGetKey {
  let j = jwksByTeam.get(team);
  if (!j) {
    j = createRemoteJWKSet(new URL(`https://${team}.cloudflareaccess.com/cdn-cgi/access/certs`), {
      cooldownDuration: 30_000,
      cacheMaxAge: 10 * 60_000,
    });
    jwksByTeam.set(team, j);
  }
  return j;
}

export async function verifyAccessJwt(
  token: string,
  opts: { team: string; aud: string; keys?: JWTVerifyGetKey | CryptoKey },
): Promise<{ email: string; sub: string }> {
  const issuer = `https://${opts.team}.cloudflareaccess.com`;
  try {
    const { payload } = await jwtVerify(token, (opts.keys ?? jwksFor(opts.team)) as JWTVerifyGetKey, {
      issuer,
      audience: opts.aud,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'email'],
    });
    return { email: String(payload.email), sub: String(payload.sub ?? '') };
  } catch (err: any) {
    throw new AuthError(`invalid Access JWT: ${err?.code ?? err?.message ?? 'unknown'}`);
  }
}

function isLocalhost(req: Request): boolean {
  const host = new URL(req.url).hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

/**
 * The one place that decides who the caller is. v1: a verified Access email
 * that equals ALLOWED_EMAIL. Phase 5 swaps this for a users-table lookup.
 */
export async function getCurrentUser(req: Request, env: Env, keys?: JWTVerifyGetKey | CryptoKey): Promise<CurrentUser> {
  // Dev bypass: only with ENV=dev (from .dev.vars, never in wrangler.toml) AND a localhost request.
  if (env.ENV === 'dev' && isLocalhost(req)) {
    return { userId: 'dev', email: env.ALLOWED_EMAIL ?? 'dev@localhost' };
  }
  if (!env.ACCESS_TEAM || env.ACCESS_TEAM === 'REPLACE_ME' || !env.ACCESS_AUD || env.ACCESS_AUD === 'REPLACE_ME') {
    throw new AuthError('Access not configured (ACCESS_TEAM / ACCESS_AUD)');
  }
  if (!env.ALLOWED_EMAIL) throw new AuthError('ALLOWED_EMAIL secret not set');
  const token = req.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) throw new AuthError('missing Cf-Access-Jwt-Assertion');
  const { email } = await verifyAccessJwt(token, { team: env.ACCESS_TEAM, aud: env.ACCESS_AUD, keys });
  if (email.toLowerCase() !== env.ALLOWED_EMAIL.toLowerCase()) throw new AuthError('email not allowed');
  return { userId: OWNER_ID, email };
}
