import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { parseEspnMatchup, summarizeLeagueSettings } from '../../worker/src/adapters/espn';
import type { LeagueCard, Matchup } from '../../worker/src/adapters/types';
import type { FeedEvent } from '../../worker/src/feed';
import { parseScoreboard } from '../../worker/src/nflState';
import type { MatchupRecap } from '../../worker/src/recap';
import { syntheticLive, syntheticSettings } from '../../worker/test/synthetic';
import type { DashboardData } from '../src/api';
import { recordSample } from '../../worker/src/calibration';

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

test('keeps each league’s week visible at rollover and opens a saved historical recap', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 810 });
  const recap: MatchupRecap = {
    week: 12, myTeamId: '1', myTeamName: 'Alpha', opponentId: '2', opponentName: 'Beta Bots',
    latestMargin: 7.25, finalMargin: 7.25, lastLeader: 1, leadChangeCount: 1,
    leadChanges: [{ at: now.toISOString(), from: -2.75, to: 7.25 }],
    biggestSwings: [{ at: now.toISOString(), from: -2.75, to: 7.25 }],
    recentChanges: [{ at: now.toISOString(), from: 0, to: -2.75 },
      { at: now.toISOString(), from: -2.75, to: -1 },
      { at: now.toISOString(), from: -1, to: -2.75 },
      { at: now.toISOString(), from: -2.75, to: 7.25 }],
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
  const earlier = card({ ...live, margin: 7.25 });
  const latest = card({ ...live, scoringPeriodId: 13, margin: -2.5 }, { leagueId: '2', leagueName: 'Away League', stale: true });
  const feed = [earlier, latest].map<FeedEvent>((c) => ({
    id: c.leagueId, at: now.toISOString(), sinceMs: 30_000, provider: 'espn', leagueId: c.leagueId,
    leagueName: c.leagueName, scoringPeriodId: c.matchup!.scoringPeriodId, playerId: '1', name: 'My QB',
    position: 'QB', nflTeam: 'CIN', side: 'me', slot: 'QB', delta: 4, points: 4, marginAfter: c.matchup!.margin,
  }));
  current = { ...dashboard(13, [earlier, latest]), feed };
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await expect(page.getByText('Week 12 scores', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Rooting' }).click();
  await expect(page.getByText(/for you in Home League/).first()).toBeVisible();
  await expect(page.getByRole('main').getByText('Week 12', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Stale scores: Away League.')).toBeVisible();
  await page.getByRole('link', { name: 'Plays' }).click();
  await expect(page.locator('.play').filter({ hasText: 'My QB' })).toHaveCount(2);
  await expect(page.locator('.play').filter({ hasText: 'Home League' }).getByText('Week 12', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'To Win' }).click();
  await expect(page.getByText('2.51 net points', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Your starters left' })).toHaveCount(2);
  await expect(page.getByRole('link', { name: 'Home League', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Recap' }).click();
  await page.getByRole('combobox', { name: 'Week' }).selectOption('12');
  await expect(page.getByText('Won by 7.25', { exact: true })).toBeVisible();
  await expect(page.getByText('Last confirmed final margin', { exact: true })).toBeVisible();
  await expect(page.locator(".margin-history")).toContainText("Down 2.75 → Up 7.25");
  await page.getByRole("slider", { name: "Explore margin changes" }).press("Home");
  await expect(page.locator(".margin-history")).toContainText("Tied → Down 2.75");
  const slider = page.getByRole('slider', { name: 'Explore margin changes' });
  await slider.press('ArrowRight');
  await expect(slider).toHaveValue('1');
  await slider.press('ArrowRight');
  await expect(slider).toHaveValue('2');
  await expect(page.getByText('You took the lead', { exact: true })).toBeVisible();
  await expect(page.getByText('10.00-point swing', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole('button', { name: 'Back to this week' }).click();
  await expect(page.getByRole('link', { name: 'Away League', exact: true })).toBeVisible();
});

test('keeps fantasy scores visible when NFL status is unknown and identifies missing ESPN settings', async ({ page }) => {
  const staleMatchup = (age: number) => parseEspnMatchup(syntheticLive(), summarizeLeagueSettings(syntheticSettings()), {
    myTeamId: '1', scoringPeriodId: 12, nfl: { ...nfl, stale: true }, now: now.getTime() + age,
  });
  let matchup = staleMatchup(40_000);
  let configured = true;
  await page.route('**/api/dashboard', (route) => configured
    ? route.fulfill({ json: dashboard(12, [card(matchup)]) })
    : route.fulfill({ status: 500, json: { error: 'config', detail: 'Missing ESPN credential settings: ESPN_S2' } }));
  await page.goto('/');
  await expect(page.getByText('NFL status delayed', { exact: true })).toBeVisible();
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
  matchup = staleMatchup(121_000);
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await expect(page.getByText('Status unknown', { exact: true })).toBeVisible();
  await expect(page.getByText('51.80', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Home League matchup details' }).click();
  await expect(page.getByText('Game status unknown', { exact: true }).first()).toBeVisible();
  configured = false;
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await expect(page.getByText(/Setup isn't finished.*ESPN_S2/)).toBeVisible();
});

test('shows a completed playoff week while the matchup is still open', async ({ page }) => {
  const firstWeek = parseEspnMatchup(syntheticLive(15, 15), summarizeLeagueSettings(syntheticSettings({ twoWeekPlayoffs: true })), {
    myTeamId: '1', scoringPeriodId: 15, nfl: { ...nfl, week: 15, games: nfl.games.map((game) => ({ ...game, state: 'post' })) },
  });
  await page.route('**/api/dashboard', (route) => route.fulfill({ json: dashboard(15, [card(firstWeek)]) }));
  await page.goto('/');
  await expect(page.getByText('Between weeks', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'To Win' }).click();
  await expect(page.getByText('No unfinished head-to-head matchups to show.')).toBeVisible();
  await page.getByRole('link', { name: 'Recap' }).click();
  await expect(page.getByText('Week complete · matchup continues')).toBeVisible();
  await expect(page.getByText('Up 13.80', { exact: true })).toBeVisible();
});

test('a playoff week without my team shows the round as over or not set, below live matchups', async ({ page }) => {
  const summary = summarizeLeagueSettings(syntheticSettings());
  const raw = syntheticLive(16, 16);
  const withoutMe = { ...raw, schedule: raw.schedule.filter((e: any) => e.home?.teamId !== 1 && e.away?.teamId !== 1) };
  const week16 = { ...nfl, week: 16 };
  const out = parseEspnMatchup(withoutMe, summary, { myTeamId: '1', scoringPeriodId: 16, nfl: week16 });
  const pending = parseEspnMatchup(withoutMe, summary, { myTeamId: '1', scoringPeriodId: 16, nfl });
  const playing = parseEspnMatchup(raw, summary, { myTeamId: '1', scoringPeriodId: 16, nfl: week16 });
  await page.route('**/api/dashboard*', (route) => route.fulfill({ json: dashboard(16, [
    card(out, { leagueId: 'out', leagueName: 'Out League' }),
    card(pending, { leagueId: 'later', leagueName: 'Later League' }),
    card(playing, { leagueId: 'live', leagueName: 'Live League' }),
  ]) }));
  await page.goto('/');
  await expect(page.getByText('No game this round')).toBeVisible();
  await expect(page.getByText('Playoff matchup not set yet')).toBeVisible();
  await expect(page.getByText(/Can't reach ESPN/)).toHaveCount(0);
  await expect(page.locator('.card .league')).toHaveText(['Live League', 'Out League', 'Later League']);
  await page.getByRole('button', { name: 'Out League matchup details' }).click();
  await expect(page.getByText('Alpha: No playoff or consolation game for your team this round.')).toBeVisible();
});

test('shows team logos from the bundled copy, then ESPN, then a colour dot', async ({ page }) => {
  // 1×1 PNG stands in for a logo so the test never depends on ESPN.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
  let local = true;
  let espn = true;
  await page.route('**/api/dashboard', (route) => route.fulfill({ json: dashboard(12, [card(live)]) }));
  await page.route('**/logos/*.png', (route) => (local ? route.fulfill({ contentType: 'image/png', body: png }) : route.fulfill({ status: 404 })));
  await page.route('https://a.espncdn.com/**', (route) => (espn ? route.fulfill({ contentType: 'image/png', body: png }) : route.abort()));
  const open = async () => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Home League matchup details' }).click();
  };
  const logos = page.locator('.team-logo');

  // A logo counts only once its image actually decoded (naturalWidth > 0).
  const rendered = (img: ReturnType<typeof page.locator>) => expect.poll(() => img.evaluate((e) => (e as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const starters = page.locator('.rows').first();
  const playerLogo = starters.locator('.pl-sub > span:first-child .team-logo').first();
  const opponentLogo = starters.locator('.pl-game .team-logo').first();

  await open();
  expect(await logos.evaluateAll((els) => els.every((e) => (e as HTMLImageElement).src.includes('/logos/')))).toBe(true);
  await rendered(playerLogo);
  // The "vs" opponent gets a logo too.
  await rendered(opponentLogo);

  local = false;
  await open();
  // Logos load lazily, so check the visible starters (the bench is collapsed).
  await expect(playerLogo).toHaveAttribute('src', /a\.espncdn\.com/);
  await rendered(playerLogo);
  await rendered(opponentLogo);

  espn = false;
  await open();
  await expect(starters.locator('.team-dot').first()).toBeVisible();
  await expect(starters.locator('.team-logo')).toHaveCount(0);
});

test('rooting sorts by NFL team full name with a header per team, or by player name', async ({ page }) => {
  await page.route('**/api/dashboard', (route) => route.fulfill({ json: dashboard(12, [card(live)]) }));
  await page.goto('/');
  await page.getByRole('link', { name: 'Rooting' }).click();
  await page.getByRole('tab', { name: /^All/ }).click();
  await expect(page.locator('.team-header')).toHaveCount(0);

  await page.getByLabel('Sort players').selectOption('team');
  const headers = page.locator('.team-header');
  await expect(headers.first()).toBeVisible();
  const titles = await headers.evaluateAll((els) => els.map((e) => e.firstChild?.nextSibling?.textContent ?? ''));
  expect(titles.length).toBeGreaterThan(1);
  expect(titles).toEqual([...titles].sort((a, b) => a.localeCompare(b)));
  await expect(headers.first()).toContainText(/\d+ players?/);

  await page.getByLabel('Sort players').selectOption('name');
  await expect(headers).toHaveCount(0);
  const names = await page.locator('.rt-name').evaluateAll((els) => els.map((e) => e.firstChild?.textContent ?? ''));
  expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true })));
});

test('rooting groups players by NFL game with a live score header', async ({ page }) => {
  await page.route('**/api/dashboard', (route) => route.fulfill({ json: dashboard(12, [card(live)]) }));
  await page.goto('/');
  await page.getByRole('link', { name: 'Rooting' }).click();
  await page.getByRole('tab', { name: /^All/ }).click();
  await page.getByLabel('Sort players').selectOption('game');
  const headers = page.locator('.game-header');
  await expect(headers.first()).toBeVisible();
  // The fixture has live games: the first group is live, shows "away @ home" and both scores.
  await expect(headers.first()).toHaveClass(/game-live/);
  await expect(headers.first()).toContainText('@');
  await expect(headers.first().locator('.game-score')).toHaveCount(2);
  await expect(headers.first()).toContainText(/\d+ players? · [+−]?\d+\.\d for you/);
  // Finished games come after live and upcoming ones.
  const states = await headers.evaluateAll((els) => els.map((e) => (e.classList.contains('game-live') ? 'in' : /Final/.test(e.textContent ?? '') ? 'post' : 'pre')));
  const rank = { in: 0, pre: 1, post: 2 } as const;
  expect(states.map((x) => rank[x])).toEqual(states.map((x) => rank[x]).sort((a, b) => a - b));
});

test('rooting splits a both-sides player into your points and theirs, summed across leagues', async ({ page }) => {
  // The same matchup seen from the other team puts every starter on both sides;
  // a third league starts him for me again with a different score, so "yours"
  // must add up two leagues.
  const flipped: Matchup = { ...live, me: live.opponent!, opponent: live.me, margin: -live.margin };
  const extra: Matchup = { ...live, me: { ...live.me, starters: live.me.starters.map((s) => ({ ...s, points: s.points + 2.5 })) } };
  const qb = live.me.starters.find((s) => s.player?.name === 'Me QB')!;
  const fmt = (n: number) => `${n > 0 ? '+' : '−'}${Math.abs(n).toFixed(1)}`;
  await page.route('**/api/dashboard', (route) => route.fulfill({
    json: dashboard(12, [card(live), card(flipped, { leagueId: '2', leagueName: 'Away League' }), card(extra, { leagueId: '3', leagueName: 'Third League' })]),
  }));
  await page.goto('/');
  await page.getByRole('link', { name: 'Rooting' }).click();
  await page.getByRole('tab', { name: /^Both sides/ }).click();
  const row = page.locator('.rt-row').filter({ has: page.locator('.rt-name', { hasText: /^Me QB/ }) });
  await expect(row.locator('.chip-warn')).toHaveText('both sides');
  await expect(row.locator('.impact-me')).toHaveCount(2);
  await expect(row.locator('.rt-split')).toHaveText(`${fmt(2 * qb.points + 2.5)} yours · ${fmt(-qb.points)} theirs`);
  // A player on one side only has no split.
  await page.route('**/api/dashboard', (route) => route.fulfill({ json: dashboard(12, [card(live)]) }));
  await page.reload();
  await page.getByRole('tab', { name: /^All/ }).click();
  await expect(page.locator('.rt-row').first()).toBeVisible();
  await expect(page.locator('.rt-split')).toHaveCount(0);
});

test('weekly summary separates live, final and projected records on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  const cards = [
    card({ ...live, status: 'live', margin: 5, projectedMargin: -2 }),
    card({ ...live, status: 'final', margin: 1, projectedMargin: -3 }, { leagueId: '2' }),
    card(live, { leagueId: '3', stale: true }),
    card({ ...live, scoringPeriodId: 11 }, { leagueId: '4' }),
    card({ ...live, opponent: null }, { leagueId: '5' }),
  ];
  await page.route('**/api/dashboard', route => route.fulfill({ json: dashboard(12, cards) }));
  await page.goto('/');
  const summary = page.getByRole('region', { name: 'Weekly summary' });
  await expect(summary).toContainText('Final record1–0');
  await expect(summary).toContainText('Projected record1–1');
  await expect(summary).toContainText('Leading live1 of 1');
  await expect(summary).toContainText('Within 5 live1');
  await expect(summary).toContainText('Excluded 2');
  expect(await summary.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('game to watch groups shared starters and ignores delayed NFL data', async ({ page }) => {
  const games = [
    card({ ...live, margin: -1 }),
    card({ ...live, margin: 18 }, { leagueId: '2', leagueName: 'Office' }),
    card({ ...live, nflStatusStale: true }, { leagueId: '3', leagueName: 'Delayed' }),
  ];
  await page.route('**/api/dashboard', route => route.fulfill({ json: dashboard(12, games) }));
  await page.goto('/');
  const pick = page.locator('details.watch');
  await expect(pick).toContainText('2 leagues · 1 within 5 points');
  await pick.locator('summary').click();
  await expect(pick.locator('li').first()).toContainText('Office');
  await expect(pick).not.toContainText('Delayed');
});

test('what-if edits use only remaining points, handle ties and reset', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  const slot = live.me.starters.find(s => s.game?.state === 'in')!;
  const starter = { ...slot, projected: 10, game: { ...slot.game!, state: 'pre' as const } };
  const m = { ...live, margin: -3.25, me: { ...live.me, starters: [starter] },
    opponent: { ...live.opponent!, starters: [{ ...starter, projected: 5 }] } };
  await page.route('**/api/dashboard', route => route.fulfill({ json: dashboard(12, [card(m)]) }));
  await page.goto('/');
  await page.getByRole('link', { name: 'To Win' }).click();
  await expect(page.getByText('8.26 more points')).toBeVisible();
  await page.getByText('What if?').click();
  const result = page.locator('.scenario output');
  const inputs = page.getByRole('spinbutton');
  await expect(result).toHaveText('Ahead by 1.75');
  await inputs.first().fill('8.25');
  await expect(result).toHaveText('Tied');
  await inputs.last().fill('5.01');
  await expect(result).toHaveText('Behind by 0.01');
  await inputs.first().fill('');
  await expect(result).toHaveText('Enter all remaining points');
  await page.getByRole('button', { name: 'Reset estimates' }).click();
  await expect(result).toHaveText('Ahead by 1.75');
});

test('most important favors a close matchup over a blowout and supports search', async ({ page }) => {
  const slot = live.me.starters.find(s => s.game?.state === 'in')!;
  const starter = { ...slot, projected: 12, game: { ...slot.game!, state: 'pre' as const } };
  const m = { ...live, margin: -10, me: { ...live.me, starters: [starter] },
    opponent: { ...live.opponent!, starters: [] } };
  const other = { ...m, me: m.opponent, opponent: m.me, margin: 90 };
  await page.route('**/api/dashboard', route => route.fulfill({ json: dashboard(12, [
    card(m), card(other, { leagueId: '2', leagueName: 'Office' }),
  ]) }));
  await page.goto('/');
  await expect(page.locator('.win-chance')).toHaveCount(2);
  await page.getByRole('link', { name: 'Rooting' }).click();
  await page.getByLabel('Sort players').selectOption('importance');
  await expect(page.locator('.rt-recommend')).toContainText('Root for');
  await expect(page.locator('.impact-me')).toContainText(/\+\d+\.\d pp/);
  const search = page.getByRole('searchbox');
  await search.fill('nobody here');
  await expect(page.getByText('No matches in this filter.')).toBeVisible();
  await search.fill('OFFICE');
  await expect(page.locator('.rt-row')).toHaveCount(1);
});

test('lineup checks identify pregame issues only in fresh current lineups', async ({ page }) => {
  const slot = live.me.starters.find(s => s.game?.state === 'in')!;
  const out = { ...slot, player: { ...slot.player!, name: 'Injured starter', injuryStatus: 'OUT' },
    game: { ...slot.game!, state: 'pre' as const } };
  const playing = { ...slot, player: { ...slot.player!, name: 'Playing starter', injuryStatus: 'QUESTIONABLE' } };
  const m = { ...live, me: { ...live.me, starters: [out, playing, { slot: 'WR', player: null, points: 0 }] } };
  await page.route('**/api/dashboard', route => route.fulfill({ json: dashboard(12, [
    card(m), card(m, { stale: true, leagueId: '2' }),
  ]) }));
  await page.goto('/');
  const check = page.locator('.lineup-check');
  await expect(check).toHaveCount(1);
  await expect(check).toContainText('Injured starter · out');
  await expect(check).toContainText('WR is empty');
  await expect(check).not.toContainText('Playing starter');
  await check.getByRole('link').click();
  await expect(page).toHaveURL(/#\/m\/1$/);
});

test('league pins survive reload and determine matchup navigation order', async ({ page }) => {
  await page.route('**/api/dashboard', route => route.fulfill({ json: dashboard(12, [
    card({ ...live, margin: 1 }), card({ ...live, margin: -25 }, { leagueId: '2', leagueName: 'Office' }),
  ]) }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Office matchup details' }).click();
  await page.getByRole('button', { name: 'Pin league' }).click();
  await page.getByRole('button', { name: 'All matchups' }).click();
  await page.reload();
  await expect(page.locator('.card').first()).toContainText('Office');
  await page.locator('.card').first().click();
  await expect(page.getByRole('button', { name: 'Previous matchup' })).toBeDisabled();
  await page.getByRole('button', { name: 'Unpin league' }).click();
  await page.getByRole('button', { name: 'Previous matchup' }).click();
  await expect(page.locator('.detail-head')).toContainText('Home League');
});

test('alerts compare fresh snapshots once, respect muted leagues and persist settings', async ({ page }) => {
  let margin = -8;
  await page.route('**/api/dashboard', route => {
    const m = { ...live, margin, status: 'live' as const };
    return route.fulfill({ json: dashboard(12, [card(m), card(m, { leagueId: '2', leagueName: 'Office' })]) });
  });
  await page.goto('/');
  await page.getByText('Game-day alerts · Off').click();
  await page.getByLabel('Enable alerts').check();
  await page.getByRole('checkbox', { name: 'Office' }).uncheck();
  await page.reload();
  await expect(page.getByText('Game-day alerts · In app')).toBeVisible();
  await expect(page.locator('.alert-list')).toHaveCount(0);
  margin = 2;
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await expect(page.locator('.alert-list a')).toHaveText(['Home League · You took the lead by 2.00']);
  await page.getByRole('button', { name: 'Dismiss alerts' }).click();
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await expect(page.locator('.alert-list')).toHaveCount(0);
});

test('closed-app notifications subscribe this device with the alert choices, sync changes and turn off', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as any;
    w.__push = { subscribed: false, unsubscribed: 0 };
    const sub = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/test-device',
      toJSON: () => ({ endpoint: sub.endpoint, expirationTime: null, keys: { p256dh: 'p', auth: 'a' } }),
      unsubscribe: async () => { w.__push.subscribed = false; w.__push.unsubscribed++; return true; },
    };
    w.PushManager = function PushManager() {};
    w.Notification = { permission: 'default', requestPermission: async () => 'granted' };
    const pushManager = {
      getSubscription: async () => (w.__push.subscribed ? sub : null),
      subscribe: async (opts: any) => { w.__push.subscribed = true; w.__push.key = opts.applicationServerKey.length; return sub; },
    };
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistration: async () => ({ pushManager }) } });
  });
  const posts: { path: string; body: any }[] = [];
  const key = 'B' + 'A'.repeat(86);
  await page.route('**/api/push', route => route.fulfill({ json: { enabled: true, publicKey: key, events: ['lead', 'close', 'lineup', 'final'] } }));
  await page.route('**/api/push/*', route => {
    const path = new URL(route.request().url()).pathname.split('/').pop()!;
    posts.push({ path, body: route.request().postDataJSON() });
    return route.fulfill({ json: path === 'status' ? { subscribed: false } : path === 'test' ? { outcome: 'sent' } : { id: 'x' } });
  });
  await page.route('**/api/dashboard', route => route.fulfill({ json: dashboard(12, [card(live), card(live, { leagueId: '2', leagueName: 'Office' })]) }));
  await page.goto('/');
  await page.getByText('Game-day alerts · Off').click();
  await expect(page.getByText('When the app is closed')).toBeVisible();
  await page.getByRole('button', { name: 'Turn on for this device' }).click();
  await expect(page.getByText('Notifications are on for this device.')).toBeVisible();
  await expect(page.getByText('Game-day alerts · Closed app')).toBeVisible();
  expect(await page.evaluate(() => (window as any).__push.key)).toBe(65);
  expect(posts.at(-1)).toEqual({ path: 'subscribe', body: {
    subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/test-device', expirationTime: null, keys: { p256dh: 'p', auth: 'a' } },
    prefs: { leagues: ['1', '2'], events: ['lead', 'lineup', 'final'], close: 5, detail: 'generic' },
  } });
  await page.getByRole('checkbox', { name: 'Office' }).uncheck();
  await page.getByLabel('Show league names and scores on the lock screen').check();
  await expect.poll(() => posts.at(-1)?.body.prefs).toEqual({ leagues: ['1'], events: ['lead', 'lineup', 'final'], close: 5, detail: 'full' });
  await page.getByRole('button', { name: 'Send test' }).click();
  await expect(page.getByText('Test sent. It can take a few seconds to arrive.')).toBeVisible();
  await page.getByRole('button', { name: 'Turn off for this device' }).click();
  await expect(page.getByText('Notifications are off for this device.')).toBeVisible();
  expect(posts.at(-1)).toEqual({ path: 'unsubscribe', body: { endpoint: 'https://fcm.googleapis.com/fcm/send/test-device' } });
  expect(await page.evaluate(() => (window as any).__push.unsubscribed)).toBe(1);
});

test('closed-app notifications stay hidden when the server has them off', async ({ page }) => {
  await page.route('**/api/push', route => route.fulfill({ json: { enabled: false } }));
  await page.route('**/api/dashboard', route => route.fulfill({ json: dashboard(12, [card(live)]) }));
  await page.goto('/');
  await page.getByText('Game-day alerts · Off').click();
  await expect(page.getByLabel('Enable alerts')).toBeVisible();
  await expect(page.getByText('When the app is closed')).toHaveCount(0);
});

test('TV mode enlarges scores with a fallback when fullscreen is unavailable', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(document, 'fullscreenEnabled', { value: false }));
  await page.route('**/api/dashboard', route => route.fulfill({ json: dashboard(12, [card(live)]) }));
  await page.goto('/');
  const score = page.locator('.card .score').first();
  const size = () => score.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  const normal = await size();
  const button = page.getByRole('button', { name: 'TV mode' });
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  expect(await size()).toBeGreaterThan(normal);
  await page.keyboard.press('Escape');
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  expect(await size()).toBe(normal);
});

test('exposure separates bench and starting shares, conflicts and stale leagues', async ({ page }) => {
  const qb = live.me.starters.find(s => s.player?.name === 'Me QB')!;
  const bench = { ...live, me: { ...live.me, starters: [], bench: [qb] }, opponent: { ...live.opponent!, starters: [qb] } };
  await page.route('**/api/dashboard', route => route.fulfill({ json: dashboard(12, [
    card(live), card(bench, { leagueId: '2', leagueName: 'Office' }), card(live, { leagueId: '3', stale: true }),
  ]) }));
  await page.goto('/');
  await page.getByRole('link', { name: 'Rooting' }).click();
  await page.getByText('Player exposure · week 12').click();
  await page.getByLabel('Rank exposure').selectOption('conflict');
  const row = page.locator('.exposure details');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('100% rostered · 1 starting · 1 against');
  await row.locator('summary').click();
  await expect(row.getByText('On your bench · Office')).toBeVisible();
  await expect(row.getByText('Starting for you · Home League')).toBeVisible();
});

test('alerts retain the last fresh baseline and history through errors and stale data', async ({ page }) => {
  let m = { ...live, margin: -5 };
  let failure = false, stale = false;
  await page.route('**/api/dashboard', route => failure
    ? route.fulfill({ status: 500, json: { error: 'config', detail: 'test outage' } })
    : route.fulfill({ json: dashboard(12, [card(m, { stale })]) }));
  await page.goto('/');
  await page.getByText('Game-day alerts · Off').click();
  await page.getByLabel('Enable alerts').check();
  const refresh = page.getByRole('button', { name: 'Refresh now' });
  const alerts = page.locator('.alert-list a');
  m = { ...m, margin: 1 };
  await refresh.click();
  await expect(alerts).toHaveCount(1);
  failure = true;
  await refresh.click();
  await expect(page.getByText(/test outage/)).toBeVisible();
  await expect(alerts).toHaveCount(1);
  failure = false;
  stale = true;
  m = { ...m, margin: -2 };
  await refresh.click();
  await expect(page.getByText(/test outage/)).toHaveCount(0);
  await expect(alerts).toHaveCount(1);
  stale = false;
  await refresh.click();
  await expect(alerts).toHaveCount(2);
  await expect(alerts.first()).toContainText('Opponent took the lead by 2.00');
});

test('a shared starter cancels out within one matchup without hiding other league effects', async ({ page }) => {
  const slot = live.me.starters.find(s => s.game?.state === 'in')!;
  const starter = { ...slot, projected: 12, game: { ...slot.game!, state: 'pre' as const } };
  const m = { ...live, margin: -10, me: { ...live.me, starters: [starter] },
    opponent: { ...live.opponent!, starters: [starter] } };
  await page.route('**/api/dashboard', route => route.fulfill({ json: dashboard(12, [
    card(m), card({ ...m, opponent: { ...m.opponent, starters: [] } }, { leagueId: '2', leagueName: 'Office' }),
  ]) }));
  await page.goto('/');
  await page.getByRole('link', { name: 'Rooting' }).click();
  await page.getByLabel('Sort players').selectOption('importance');
  await expect(page.locator('.rt-recommend')).toContainText('Root for');
  await expect(page.locator('.rt-recommend')).not.toContainText('partial');
  await expect(page.locator('.impact').filter({ hasText: 'Home League' })).toContainText(['0.0 pp', '0.0 pp']);
  await expect(page.locator('.impact').filter({ hasText: 'Office' })).toContainText(/\+\d+\.\d pp/);
});

test('TV mode tracks external fullscreen changes on the app document', async ({ page }) => {
  await page.route('**/api/dashboard', route => route.fulfill({ json: dashboard(12, [card(live)]) }));
  await page.goto('/');
  const button = page.getByRole('button', { name: 'TV mode' });
  const fullscreen = (selector: string) => page.evaluate(s => {
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, value: document.querySelector(s) });
    document.dispatchEvent(new Event('fullscreenchange'));
  }, selector);
  await expect(button).toBeVisible();
  await fullscreen('html');
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await fullscreen('main');
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await fullscreen('html');
  await fullscreen('#missing');
  await expect(button).toHaveAttribute('aria-pressed', 'false');
});

test('blocked simulation workers leave live scores available', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'Worker', { value: undefined }));
  await page.route('**/api/dashboard', route => route.fulfill({ json: dashboard(12, [card(live)]) }));
  await page.goto('/');
  await expect(page.getByText('51.80', { exact: true })).toBeVisible();
  await expect(page.locator('.win-chance')).toHaveCount(0);
});

test('season loads weeks on demand, counts a playoff once and links to reports and saved plays', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 820 });
  const weeks: number[] = [];
  await page.route('**/api/dashboard*', route => {
    const week = Number(new URL(route.request().url()).searchParams.get('week')) || 3;
    weeks.push(week);
    const m: Matchup = { ...live, scoringPeriodId: week, matchupWeeks: week === 1 ? [1] : [2, 3],
      status: week === 2 ? 'live' : 'final', scoringPeriodComplete: week === 2 ? true : undefined,
      margin: week === 1 ? -6 : 4, me: { ...live.me, pointsThisWeek: week * 10 } };
    const event: FeedEvent = { id: 'a', at: now.toISOString(), sinceMs: 30000, provider: 'espn', leagueId: '1',
      leagueName: 'Home League', scoringPeriodId: week, playerId: '2', name: 'Archived player', position: 'QB',
      nflTeam: 'CIN', side: 'me', slot: 'QB', delta: 7, points: 7, marginAfter: 3 };
    return route.fulfill({ json: { ...dashboard(week, [card(m)]), feed: [event] } });
  });
  await page.goto('/');
  await page.getByRole('link', { name: 'Season' }).click();
  await expect(page.locator('.insights article').first()).toContainText('60.00 /');
  expect(weeks).toEqual([3, 2, 1]);
  await expect(page.locator('.insights article').first()).toContainText('1–1–0');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole('button', { name: 'W2', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Week 2 report card' })).toBeVisible();
  await page.getByRole('link', { name: 'Plays' }).click();
  await expect(page.getByText('Archived player')).toBeVisible();
});

test('forecast check scores saved snapshots of finished matchups only when asked', async ({ page }) => {
  const pregame = (m: Matchup): Matchup => {
    const side = (t: Matchup['me']) => ({ ...t, starters: t.starters.map(s => s.game ? { ...s, points: 0, game: { ...s.game, state: 'pre' as const } } : s) });
    return { ...m, status: 'pre', margin: 0, projectedMargin: 8, me: side(m.me), opponent: side(m.opponent!) };
  };
  const won = recordSample(recordSample(undefined, pregame(live), 'a', 2026), { ...live, status: 'final', margin: 12 }, 'b', 2026)!;
  const lost = { ...won, matchupPeriodId: 11, final: { margin: -5, at: 'b' },
    samples: [{ ...won.samples[0], stage: 'half', progress: 0.5, matchup: live }] };
  const open = recordSample(undefined, { ...pregame(live), matchupPeriodId: 13, scoringPeriodId: 13, matchupWeeks: [13] }, 'c', 2026)!;
  let requests = 0;
  await page.route('**/api/calibration', route => {
    requests++;
    return route.fulfill({ json: { generatedAt: now.toISOString(), leagues: [
      { leagueId: '1', leagueName: 'Home League', season: 2026, records: [won, lost, open] },
      { leagueId: '2', leagueName: 'Office', season: 2026, records: [], error: 'offline' },
    ] } });
  });
  await page.route('**/api/dashboard*', route => route.fulfill({ json: dashboard(12, [card({ ...live, status: 'final' })]) }));
  await page.goto('/#/season');
  await expect(page.getByRole('heading', { name: 'Forecast check' })).toBeVisible();
  expect(requests).toBe(0);
  await page.getByRole('button', { name: 'Check forecasts' }).click();
  const check = page.locator('.forecast-check');
  await expect(check.getByText('Forecasts scored')).toBeVisible();
  await expect(check.locator('.metric').first()).toContainText('2');
  await expect(check.getByText(/^Before kickoff · 1$/)).toBeVisible();
  await expect(check.getByRole('status')).toContainText('Office');
  await expect(check.locator(':scope > .metric', { hasText: 'Before kickoff' })).toContainText(/0\.\d{3} \/ 0\.0\d{2}/);
  const stage = check.getByLabel('Forecast stage');
  await stage.selectOption('pre');
  await expect(check.getByText('won 100%')).toBeVisible();
  await expect(check.getByText(/Predicted [0-9]+%/)).toBeVisible();
  await stage.selectOption('half');
  await expect(check.getByText('won 0%')).toBeVisible();
  await expect(check.getByText('won 100%')).toHaveCount(0);
  await check.getByText('Saved matchups · 3').click();
  const games = check.locator('.forecast-history section');
  await expect(games).toHaveCount(3);
  await expect(games.first()).toContainText('Awaiting final');
  await expect(games.first()).toContainText('Saved');
  await expect(games.nth(1)).toContainText('Won by 12.00');
  await expect(games.nth(1)).toContainText(/Before kickoff\d+%/);
  await expect(games.last()).toContainText('Lost by 5.00');
  await expect(games.last()).toContainText(/About 50% played\d+%/);
  await page.getByLabel('Explore').selectOption('1');
  await expect(check.getByText('Forecasts scored')).toHaveCount(0);
  expect(requests).toBe(1);
  await check.getByRole('button', { name: 'Check forecasts' }).click();
  await expect(check.getByText('Forecasts scored')).toBeVisible();
  await expect(check.getByRole('status')).toHaveCount(0);
});

test('forecast history explains pending snapshots and finals without samples', async ({ page }) => {
  const pending = { season: 2026, matchupPeriodId: 12, me: '1', opponent: '2',
    samples: [{ stage: 'half', progress: 0.5, at: 'a', matchup: live }] };
  const tied = { ...pending, matchupPeriodId: 11, samples: [], final: { margin: 0, at: 'b' } };
  await page.route('**/api/calibration', route => route.fulfill({ json: { generatedAt: now.toISOString(), leagues: [
    { leagueId: '1', leagueName: 'Home League', season: 2026, records: [tied, pending] },
  ] } }));
  await page.route('**/api/dashboard*', route => route.fulfill({ json: dashboard(12, [card(live)]) }));
  await page.goto('/#/season');
  const check = page.locator('.forecast-check');
  await check.getByRole('button', { name: 'Check forecasts' }).click();
  await check.getByText('Saved matchups · 2').click();
  await expect(check).not.toContainText('Snapshots start with the next live week');
  await expect(check).toContainText('1 awaiting final · 1 final without snapshots');
  await expect(check.locator('section').last()).toContainText('Tied');
  await expect(check.getByText('No snapshots saved')).toBeVisible();
  await expect(check.getByText('Forecasts scored')).toHaveCount(0);
});

test('forecast check distinguishes unavailable leagues from empty history', async ({ page }) => {
  await page.route('**/api/calibration', route => route.fulfill({ json: { generatedAt: now.toISOString(), leagues: [
    { leagueId: '1', leagueName: 'Home League', season: 2026, records: [], error: 'offline' },
  ] } }));
  await page.route('**/api/dashboard*', route => route.fulfill({ json: dashboard(12, [card(live)]) }));
  await page.goto('/#/season');
  const check = page.locator('.forecast-check');
  await check.getByRole('button', { name: 'Check forecasts' }).click();
  await expect(check.getByRole('alert')).toContainText('Could not load forecasts for Home League');
  await expect(check.getByText(/No finished matchups/)).toHaveCount(0);
});

test('forecast check explains when no matchup has finished yet', async ({ page }) => {
  await page.route('**/api/calibration', route => route.fulfill({ json: { generatedAt: now.toISOString(), leagues: [] } }));
  await page.route('**/api/dashboard*', route => route.fulfill({ json: dashboard(12, [card(live)]) }));
  await page.goto('/#/season');
  await page.getByRole('button', { name: 'Check forecasts' }).click();
  await expect(page.getByText('No finished matchups with saved snapshots yet. Snapshots start with the next live week.')).toBeVisible();
});

test('persists section order, importance, density and the shared close threshold', async ({ page }) => {
  await page.route('**/api/dashboard', route => route.fulfill({ json: dashboard(12, [card({ ...live, margin: 7 })]) }));
  await page.goto('/');
  await page.getByText('Customize dashboard').click();
  await page.getByLabel('Close game').selectOption('10');
  await page.getByLabel('Compact cards').check();
  await page.locator('.customize').getByLabel('Home League').selectOption('2');
  for (let i = 0; i < 2; i++) await page.getByRole('button', { name: 'Move Matchups up' }).click();
  await page.reload();
  await expect(page.locator('.dashboard > :first-child')).toHaveClass(/compact/);
  await expect(page.locator('.week-summary')).toContainText('Within 10 live1');
  await page.getByText('Customize dashboard').click();
  await expect(page.locator('.customize').getByLabel('Home League')).toHaveValue('2');
  await page.getByText('Restore dashboard defaults').click();
  await expect(page.locator('.week-summary')).toContainText('Within 5 live0');
});

test('compares matching league-weeks only and flags a partial prior season', async ({ page }) => {
  await page.route('**/api/dashboard*', route => {
    const params = new URL(route.request().url()).searchParams;
    const week = Number(params.get('week')) || 2;
    const prior = params.get('season') === 'previous';
    const m: Matchup = { ...live, scoringPeriodId: week, matchupWeeks: [week], status: 'final',
      me: { ...live.me, pointsThisWeek: prior ? 70 : 90 } };
    return route.fulfill({ json: dashboard(week, [card(m, { stale: prior && week === 1 })]) });
  });
  await page.goto('/#/season');
  await page.getByLabel('Compare previous season').check();
  await expect(page.getByRole('alert')).toContainText('prior W1');
  await expect(page.getByText(/1 matching league-weeks/)).toBeVisible();
  await expect(page.locator('article').filter({ hasText: 'This season' })).toContainText('90.00 /');
  await expect(page.locator('article').filter({ hasText: 'Previous season' })).toContainText('70.00 /');
});

test('shows weekly score differences without changing the matchup score', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 810 });
  const m = { ...live, me: { ...live.me, scoreDifference: { starters: 45, roster: 48, live: 49 } } };
  await page.route('**/api/dashboard', route => route.fulfill({ json: dashboard(12, [card(m)]) }));
  await page.goto('/');
  await page.getByText('Check scores').click();
  await page.getByText('Week 12 · ESPN totals differ').click();
  await expect(page.locator('.score-check')).toContainText('Starters45.00');
  await expect(page.locator('.score-check')).toContainText('Live total49.00');
  await expect(page.locator('.scoreboard')).toContainText(live.me.points.toFixed(2));
});

test('shows recorded coverage and revised finals without mislabeling stale results', async ({ page }) => {
  const first = '2026-11-29T19:00:00Z';
  const last = now.toISOString();
  const coverage = { first, last, count: 6, scheduled: last, gaps: 1, latestGap: { from: first, to: last },
    firstFinal: { me: 111, opponent: 109, at: first } };
  const m = { ...live, status: 'final' as const };
  await page.route('**/api/dashboard', route => route.fulfill({ json: dashboard(12, [
    card(m, { coverage }), card(m, { coverage, stale: true, leagueId: '2', leagueName: 'Other' }),
  ]) }));
  await page.goto('/#/recap');
  await expect(page.getByText('Final score changed')).toHaveCount(1);
  await expect(page.getByText(/First seen · 111.00/)).toBeVisible();
  await page.getByText('6 observations · 1 live gap').first().click();
  await expect(page.getByText(/Latest gap/).first()).toBeVisible();
  await expect(page.getByText(/Scheduled fetch/).first().locator('time')).toHaveAttribute('datetime', last);
});

test('a replay clock outage keeps scores visible without enabling live alerts', async ({ page }) => {
  await page.route('**/api/dashboard', route => route.fulfill({ json: { ...dashboard(12, [card(live)]), replayMode: true } }));
  await page.goto('/');
  await expect(page.getByText(/Replay · Clock unavailable/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Home League matchup details' })).toBeVisible();
  await expect(page.getByText(/Game-day alerts/)).toHaveCount(0);
});

test('season comparison reuses an in-flight week when switching modes', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let requests = 0;
  await page.route('**/api/dashboard*', async route => {
    const params = new URL(route.request().url()).searchParams;
    const week = Number(params.get('week')) || 2;
    if (week === 1 && !params.has('season')) {
      requests++;
      await gate;
    }
    const m: Matchup = { ...live, scoringPeriodId: week, matchupWeeks: [week], status: 'final' };
    await route.fulfill({ json: dashboard(week, [card(m)]) });
  });
  await page.goto('/#/season');
  await expect.poll(() => requests).toBe(1);
  await page.getByLabel('Compare previous season').check();
  await expect(page.getByText(/Loading history .*\/ 3/)).toBeVisible();
  release();
  await expect(page.getByText(/2 matching league-weeks/)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(requests).toBe(1);
});

test('season keeps completed weeks on rate limits and retries only missing history', async ({ page }) => {
  const requests: number[] = [];
  let limited = true;
  await page.route('**/api/dashboard*', route => {
    const week = Number(new URL(route.request().url()).searchParams.get('week')) || 4;
    requests.push(week);
    const m: Matchup = { ...live, scoringPeriodId: week, matchupWeeks: [week], status: 'final',
      me: { ...live.me, pointsThisWeek: 25 } };
    const c = limited && week === 2 ? card(m, { error: 'rate_limited', stale: true }) : card(m);
    return route.fulfill({ json: dashboard(week, [c]) });
  });
  await page.goto('/#/season');
  await expect(page.getByRole('alert')).toContainText('ESPN request limit reached');
  const summary = page.locator('.insights article').first();
  await expect(summary).toContainText('50.00 /');
  expect(requests).toEqual([4, 3, 2]);
  limited = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(summary).toContainText('100.00 /');
  expect(requests).toEqual([4, 3, 2, 2, 1]);
});

test('season shows its own empty state after an initial dashboard failure', async ({ page }) => {
  await page.route('**/api/dashboard', route => route.fulfill({ status: 401, json: { error: 'unauthorized' } }));
  await page.goto('/#/season');
  await expect(page.getByText(/Your session ended/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Season', exact: true })).toBeVisible();
  await expect(page.locator('.dashboard')).toHaveCount(0);
});

test('labels a started matchup Live only while a starter is playing', async ({ page }) => {
  const between = (t: Matchup['me']) => ({
    ...t,
    starters: t.starters.map((s) => s.game?.state === 'in' ? { ...s, game: { ...s.game, state: 'pre' as const } } : s),
  });
  const waiting: Matchup = { ...live, status: 'live', me: between(live.me), opponent: live.opponent && between(live.opponent) };
  let matchup = waiting;
  await page.route('**/api/dashboard', (route) => route.fulfill({ json: dashboard(12, [card(matchup)]) }));
  await page.goto('/');
  const status = page.locator('.status');
  await expect(status).toHaveText('In progress');
  await expect(status).not.toHaveClass(/status-live/);
  matchup = live;
  await page.getByRole('button', { name: 'Refresh now' }).click();
  await expect(status).toHaveText('Live');
  await expect(status).toHaveClass(/status-live/);
});
