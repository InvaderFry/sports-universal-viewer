import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { parseEspnMatchup, summarizeLeagueSettings } from '../../worker/src/adapters/espn';
import type { LeagueCard, Matchup } from '../../worker/src/adapters/types';
import { parseScoreboard } from '../../worker/src/nflState';
import type { MatchupRecap } from '../../worker/src/recap';
import { syntheticLive, syntheticSettings } from '../../worker/test/synthetic';
import type { DashboardData } from '../src/api';

const now = new Date('2026-11-29T20:10:00Z');
const nfl = parseScoreboard(JSON.parse(readFileSync(new URL('../../worker/test/fixtures/nfl/2026-w12-live.json', import.meta.url), 'utf8')), now);
const live = parseEspnMatchup(syntheticLive(), summarizeLeagueSettings(syntheticSettings()), { myTeamId: '1', scoringPeriodId: 12, nfl });
const card = (matchup: Matchup, rest: Partial<LeagueCard> = {}): LeagueCard => ({
  provider: 'espn', leagueId: '1', leagueName: 'Home League', matchup, lastSuccessAt: now.toISOString(), stale: false,
  error: null, failCount: 0, nextRetryAt: null, ...rest,
});
const dashboard = (nflWeek: number, leagues: LeagueCard[], nextPollMs = 30_000): DashboardData => ({
  nflWeek, leagues, generatedAt: now.toISOString(), nextPollAt: new Date(now.getTime() + nextPollMs).toISOString(),
});

test('polls at kickoff, pauses in the background, and refreshes on return', async ({ page }) => {
  await page.clock.install({ time: now });
  await page.addInitScript(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  });
  let requests = 0;
  await page.route('**/api/dashboard', (route) => {
    requests++;
    const status = requests === 1 ? 'pre' : 'live';
    return route.fulfill({ json: dashboard(12, [card({ ...live, status })], requests === 1 ? 15_000 : 90_000) });
  });
  await page.goto('/');
  await expect(page.getByText('Upcoming', { exact: true })).toBeVisible();
  await page.clock.runFor(14_000);
  expect(requests).toBe(1);
  await page.clock.runFor(2_000);
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  expect(requests).toBe(2);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  });
  await page.clock.fastForward(90_000);
  expect(requests).toBe(2);
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
  });
  await expect.poll(() => requests).toBe(3);
});

test('keeps a prior week out of Rooting and To Win, and opens its saved recap', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 810 });
  const recap: MatchupRecap = {
    week: 12, myTeamId: '1', myTeamName: 'Alpha', opponentId: '2', opponentName: 'Beta Bots',
    latestMargin: 7.25, finalMargin: 7.25, lastLeader: 1, leadChangeCount: 1,
    leadChanges: [{ at: now.toISOString(), from: -2.75, to: 7.25 }],
    biggestSwings: [{ at: now.toISOString(), from: -2.75, to: 7.25 }],
  };
  const prior = card({ ...live, margin: 7.25, status: 'final' });
  let current = dashboard(12, [prior]);
  await page.route('**/api/dashboard*', (route) => {
    const history = new URL(route.request().url()).searchParams.get('week') === '12';
    const saved = dashboard(12, [{ ...prior, matchup: null, stale: true, error: 'upstream' }]);
    return route.fulfill({ json: history ? { ...saved, recaps: { '1': recap } } : current });
  });
  await page.goto('/');
  await expect(page.getByRole('combobox', { name: 'Week' })).toHaveValue('');
  current = dashboard(13, [
    { ...prior, stale: true },
    card({ ...live, scoringPeriodId: 13, margin: -2.5 }, { leagueId: '2', leagueName: 'Away League', stale: true }),
  ]);
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await expect(page.getByText('Week 12 scores', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Rooting' }).click();
  await expect(page.getByText('Missing: Home League.')).toBeVisible();
  await expect(page.getByText('Stale scores: Away League.')).toBeVisible();
  await page.getByRole('link', { name: 'To Win' }).click();
  await expect(page.getByText('2.51 net points', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your starters left' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Home League', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Recap' }).click();
  await page.getByRole('combobox', { name: 'Week' }).selectOption('12');
  await expect(page.getByText('Won by 7.25', { exact: true })).toBeVisible();
  await expect(page.getByText('Last confirmed final margin', { exact: true })).toBeVisible();
  await expect(page.getByText('You took the lead', { exact: true })).toBeVisible();
  await expect(page.getByText('10.00-point swing', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole('button', { name: 'Back to this week' }).click();
  await expect(page.getByRole('link', { name: 'Away League', exact: true })).toBeVisible();
});

test('keeps fantasy scores visible when NFL status is unknown and identifies missing ESPN settings', async ({ page }) => {
  const unknown = parseEspnMatchup(syntheticLive(), summarizeLeagueSettings(syntheticSettings()), {
    myTeamId: '1', scoringPeriodId: 12, nfl: { ...nfl, stale: true },
  });
  let configured = true;
  await page.route('**/api/dashboard', (route) => configured
    ? route.fulfill({ json: dashboard(12, [card(unknown)]) })
    : route.fulfill({ status: 500, json: { error: 'config', detail: 'Missing ESPN credential settings: ESPN_S2' } }));
  await page.goto('/');
  await expect(page.getByText('Status unknown', { exact: true })).toBeVisible();
  await expect(page.getByText('51.80', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Home League matchup details' }).click();
  await expect(page.getByText('Game status unknown', { exact: true }).first()).toBeVisible();
  configured = false;
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await expect(page.getByText(/Setup isn't finished.*ESPN_S2/)).toBeVisible();
});
