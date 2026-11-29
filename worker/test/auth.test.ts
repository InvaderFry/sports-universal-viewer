import { describe, expect, it } from 'vitest';
import { exportJWK, generateKeyPair, SignJWT, createLocalJWKSet } from 'jose';
import { getCurrentUser, verifyAccessJwt } from '../src/auth';
import app from '../src/index';
import type { Env } from '../src/env';

const TEAM = 'myteam';
const AUD = 'aud-tag-123';
const ISS = `https://${TEAM}.cloudflareaccess.com`;
const { publicKey, privateKey } = await generateKeyPair('RS256');
const other = await generateKeyPair('RS256');
const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }] });

const sign = (claims: Record<string, unknown>, opts: { key?: CryptoKey; exp?: string; aud?: string; iss?: string } = {}) =>
  new SignJWT({ email: 'me@example.com', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(opts.iss ?? ISS)
    .setAudience(opts.aud ?? AUD)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? '5m')
    .sign(opts.key ?? privateKey);

const env: Env = { LEAGUE: undefined as any, NFL: undefined as any, ENV: 'prod', ACCESS_TEAM: TEAM, ACCESS_AUD: AUD, ALLOWED_EMAIL: 'Me@Example.com', LEAGUES_JSON: '[]' };
const req = (token?: string, url = 'https://fantasy-hub.example.workers.dev/api/health') =>
  new Request(url, { headers: token ? { 'Cf-Access-Jwt-Assertion': token } : {} });

describe('verifyAccessJwt', () => {
  it('accepts a valid token', async () => {
    await expect(verifyAccessJwt(await sign({}), { team: TEAM, aud: AUD, keys: jwks })).resolves.toMatchObject({ email: 'me@example.com' });
  });
  it.each([
    ['wrong signature', () => sign({}, { key: other.privateKey })],
    ['wrong audience', () => sign({}, { aud: 'other-app' })],
    ['wrong issuer', () => sign({}, { iss: 'https://evil.cloudflareaccess.com' })],
    ['expired', () => sign({}, { exp: '-1m' })],
  ])('rejects %s', async (_name, make) => {
    await expect(verifyAccessJwt(await make(), { team: TEAM, aud: AUD, keys: jwks })).rejects.toThrow(/invalid Access JWT/);
  });
});

describe('getCurrentUser', () => {
  it('allows only ALLOWED_EMAIL (case-insensitive)', async () => {
    await expect(getCurrentUser(req(await sign({})), env, jwks)).resolves.toMatchObject({ userId: 'owner' });
    await expect(getCurrentUser(req(await sign({ email: 'someone@else.com' })), env, jwks)).rejects.toThrow(/not allowed/);
  });
  it('requires the header', async () => {
    await expect(getCurrentUser(req(), env, jwks)).rejects.toThrow(/missing/);
  });
  it('dev bypass needs BOTH ENV=dev and a localhost URL', async () => {
    await expect(getCurrentUser(req(undefined, 'http://localhost:8787/api/health'), { ...env, ENV: 'dev' })).resolves.toMatchObject({ userId: 'dev' });
    await expect(getCurrentUser(req(undefined, 'https://x.workers.dev/api/health'), { ...env, ENV: 'dev' })).rejects.toThrow();
    await expect(getCurrentUser(req(undefined, 'http://localhost:8787/api/health'), env)).rejects.toThrow();
  });
  it('fails closed when Access is not configured', async () => {
    await expect(getCurrentUser(req(await sign({})), { ...env, ACCESS_AUD: 'REPLACE_ME' }, jwks)).rejects.toThrow(/not configured/);
  });
});

describe('routes', () => {
  it('every /api route returns 401 without a valid JWT, with no-store', async () => {
    for (const path of ['/api/health', '/api/leagues', '/api/matchup/espn/1', '/api/dashboard', '/api/rooting', '/api/phase0/settings', '/api/raw/espn/1', '/api/login', '/api/nope']) {
      const res = await app.request(`https://x.workers.dev${path}`, {}, env);
      expect(res.status, path).toBe(401);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
  });
});
