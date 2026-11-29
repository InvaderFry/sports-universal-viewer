import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WORKER_DIR } from '../scripts/lib';
import { freshnessTtlSeconds, gamesByTeamId, parseScoreboard } from '../src/nflState';

// Real (public) ESPN NFL scoreboard recorded during the 2026 week-12 1 PM ET games, trimmed.
const raw = JSON.parse(readFileSync(join(WORKER_DIR, 'test/fixtures/nfl/2026-w12-live.json'), 'utf8'));
const NOW = new Date('2026-11-29T20:10:00Z');

describe('parseScoreboard', () => {
  const s = parseScoreboard(raw, NOW);
  it('reads season/week and all games', () => {
    expect(s).toMatchObject({ season: 2026, seasonType: 2, week: 12, anyLive: true });
    expect(s.games).toHaveLength(16);
  });
  it('captures live clock, possession and red zone', () => {
    const mia = s.games.find((g) => g.home.abbr === 'MIA')!;
    expect(mia).toMatchObject({ state: 'in', period: 3, clock: '7:50', possessionTeamId: '15', redZone: true });
  });
  it('finds the next kickoff (4:05 PM ET slate)', () => {
    expect(s.nextKickoff).toBe('2026-11-29T21:05:00.000Z');
  });
  it('indexes games by NFL team id (== ESPN proTeamId)', () => {
    const m = gamesByTeamId(s);
    expect(m.get('4')?.side).toBe('home');
    expect(m.get('18')?.game.home.abbr).toBe('CIN');
  });
  it('rejects garbage as a parse error', () => {
    expect(() => parseScoreboard({})).toThrowError(/events/);
  });
});

describe('freshnessTtlSeconds (plan §3.1)', () => {
  it('is 30 s while anything is live', () => {
    expect(freshnessTtlSeconds({ anyLive: true, nextKickoff: null })).toBe(30);
  });
  it('is capped by the next kickoff when idle', () => {
    const now = new Date('2026-11-29T21:00:00Z');
    expect(freshnessTtlSeconds({ anyLive: false, nextKickoff: '2026-11-29T21:05:00Z' }, now)).toBe(300);
  });
  it('is at most 15 min and at least 30 s', () => {
    const now = new Date('2026-11-29T12:00:00Z');
    expect(freshnessTtlSeconds({ anyLive: false, nextKickoff: '2026-11-29T18:00:00Z' }, now)).toBe(900);
    expect(freshnessTtlSeconds({ anyLive: false, nextKickoff: '2026-11-29T12:00:05Z' }, now)).toBe(30);
    expect(freshnessTtlSeconds({ anyLive: false, nextKickoff: null }, now)).toBe(900);
  });
});
