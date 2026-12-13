# Fantasy Hub

All of my fantasy football matchups (ESPN only) on one screen, with live scores.
It runs on Cloudflare Workers Free with Durable Objects, behind Cloudflare Access. The build plan is [docs/PLAN.md](docs/PLAN.md) (v3.3).

**Phases 1–3 implemented for ESPN** (personal v1, cross-league rooting view, big-play feed, historical weeks). The front Worker verifies the Access JWT. One Durable Object per league holds its snapshot, last-good result, backoff state, and weekly recap history. The React PWA includes matchup details, a To Win view, and game-day recaps. **Setting it up?** Follow the click-by-click [setup guide](docs/SETUP-GUIDE.md). The [developer guide](docs/SETUP.md) covers local tooling.

```
worker/
  src/worker.ts           main entry: API + embedded web app + DO classes
  src/index.ts            Hono API (/api/*): auth, fan-out to league DOs, nextPollAt
  src/durableObjects.ts   LeagueDO (per league), NflDO (global)
  src/snapshot.ts         freshness / last-good / backoff / coalescing (pure, tested)
  src/rooting.ts          cross-league rooting (pure; shared with the web app)
  src/feed.ts             big-play feed: snapshot diffs + cross-league grouping (pure; shared)
  src/auth.ts             Access JWT verification (jose) + getCurrentUser
  src/config.ts           LEAGUES_JSON + ctx (scope, credsFor)
  src/nflState.ts         public NFL scoreboard → game state, kickoff-capped TTL
  src/adapters/           common model (zod, tests only) + ESPN adapter
  scripts/                fixture recorder/sanitizer, gen-static (embeds web/dist)
  test/                   vitest
web/
  src/App.tsx             polling at server nextPollAt (TanStack Query), login, wake lock
  src/views/Overview.tsx  matchup cards
  src/views/Matchup.tsx   both lineups, swipe between matchups
  src/views/Plays.tsx     big-play feed
  src/views/Rooting.tsx   who to root for/against across leagues (uses worker/src/rooting.ts)
```

## Season and weekly reports

- **Season** shows combined and individual W–L–T records, close results, points for and against, highs, lows, consistency, winning streaks and starter contributions. Select a league to filter the weekly bars and player list. Choose a week to open its report. The week picker sets the end of the period.
- **Compare previous season** looks up the preceding year for the same league IDs and compares only matching completed league-weeks. ESPN must identify the owner in both years. Scoring rules and playoff schedules can differ.
- **Recap** includes a week report with actual starter highs and lows, regular bench points, the strongest single same-position bench alternative and signed starter impact across leagues. Bench comparisons cannot verify lock times. They exclude IR and do not optimize FLEX. Player totals reflect each league's scoring rules.
- **Plays** shows the last 40 saved starter changes per league after a live week rolls over. Gaps in collection and older discarded plays cannot be reconstructed. The events describe changes between observations, which can include corrections.
- **Customize dashboard** reorders summary, recommendation and matchup sections. Compact cards, close margins (default 5 points) and league weights persist on this device. The threshold applies to live counts, close alerts, Game to watch and season records. Weights affect recommendations and combined Rooting impact. Per-league probabilities and actual scores stay unchanged.

Season history requests one week at a time on demand. Changing comparison mode reuses the current request. If ESPN throttles history, completed weeks remain visible and **Retry** resumes using cached results. Summary data stays in browser memory. Stale results, byes and unfinished scoring periods are omitted. A two-week playoff contributes two weekly scores and one result. The record uses the sign of the final margin, including ties at zero, without league-specific tiebreakers. Streaks break at missing weeks. Standard deviation uses the population of included league-week scores.

## Score checks and history coverage

- **Check scores** appears when comparable ESPN values differ after rounding to cents. Open a matchup or Recap to compare the starter sum, roster total, weekly scoring period and single-week live total when available. A difference can reflect timing, rounding or a league adjustment. The scoreboard keeps the ESPN matchup score.
- **Recap** shows the number of successful current-week matchup observations, first and latest times, and the last successful fetch initiated by the schedule. Cache hits and failed attempts do not count. A live gap means more than five minutes between observations with the same starter game live at both ends. This cannot detect games missed entirely.
- **Final score changed** compares the first observed final with a later fresh final for both teams. Revisions between finals do not create plays or momentum swings. Older weeks may lack a first final or observation history.

## Game-day features

- **TV** requests fullscreen and enlarges scores on wide displays. Use **Exit TV** or Escape to return. If the browser blocks fullscreen, the larger layout still works in the current window.
- **Player exposure** in Rooting shows which players you roster, start and face across leagues. Expand a player to see the league names. The rostered percentage includes bench players and uses only fresh leagues for the selected week.

- **Matchups** shows weekly records, live matchups within your close margin, and a game to watch. Expand the pick to see who plays for each side. Open a matchup and choose **Pin league** to move it ahead of other leagues on this device. The selected sort applies within each group.
- **Playoff weeks without a game** show **No game this round** instead of an error when ESPN has no playoff or consolation matchup for your team. A round that starts after the current NFL week shows **Playoff matchup not set yet** until ESPN creates it after the previous round is scored. These cards sort below finished matchups and are left out of records, estimates, alerts and Season. A missing team in a regular-season week is still reported as a data error.
- **Check lineup** flags empty starter entries supplied by ESPN, missing scheduled games and pregame injury concerns. These warnings appear on refresh and link to the affected matchup. ESPN may omit empty slots entirely.
- **To Win** separates remaining production by side. Open **What if?** to edit the remaining points per player for that matchup. Edits reset when you leave the view. Unedited estimates and scores continue updating.
- **Rooting** supports search by name, position, team abbreviation or league. Choose **Most important** to rank players by how much six additional fantasy points in each affected league would change your combined expected wins. A gain of 12 percentage points in one league and a loss of 4 in another sum to +0.08 expected wins. If a player starts on both sides of one matchup, adding six points to each side leaves that margin unchanged. A partial estimate excludes leagues without usable estimates.
- **Recap** charts the last 120 observed margin changes in order. Drag the slider or use arrow keys for scores and timestamps. The chart starts collecting on live refreshes and cannot reconstruct events between them.

### Experimental win estimates

A browser Web Worker simulates 4,096 outcomes per fresh matchup and counts outright wins. Each remaining player's projection is scaled by the game clock. The model draws an independent Poisson number of scoring events with exponentially distributed sizes. Position sets the typical size, and the event rate preserves the remaining mean. A live defense uses the difference between its projection and points so far. Stable player seeds keep repeated calculations consistent.

If the browser blocks the Web Worker or it takes over one second, the dashboard still displays scores without estimates for that refresh. These estimates have not been calibrated on historical results. They omit correlations between teammates, game scripts and most negative scoring events. Results can differ from ESPN team projections. Stale or incomplete inputs, future playoff weeks and completed games suppress estimates. See [forecast.ts](web/src/forecast.ts) for the assumptions.

**Season → Forecast check** scores these estimates on finished matchups, using compact snapshots each league object saves before kickoff and at about 25%, 50% and 75% of starter game time. It compares them with a baseline from ESPN's projected margin, by stage and by probability band. Filter the bands by forecast stage without another request. Each band shows the mean predicted chance and actual win rate. The report flags unavailable leagues and clears when you change the Explore filter. Expand **Saved matchups** to review each final margin and the current model’s win chances at saved stages, including which matchups still await a final or lack snapshots. See [saved forecast snapshots](docs/SETUP.md#saved-forecast-snapshots-no-recording-needed).

Run `pnpm --filter worker exec tsx scripts/backtest.ts` for a local forecast check. The bundled fixtures have no resolved forecast pairs. See [replay setup](docs/SETUP.md#replay-a-recorded-game-day) for the scoring method.

## Commands

| Command | What it does |
|---|---|
| `pnpm build` | Builds the web app and embeds it into the Worker. |
| `pnpm deploy` | Runs `pnpm build`, then `wrangler deploy`. |
| `pnpm dev` | Runs the Worker locally (`wrangler dev`) on `http://localhost:8787`. Run `pnpm build` first. |
| `pnpm dev:web` | Vite dev server with hot reload; `/api` is proxied to `pnpm dev`. |
| `pnpm test` | Runs the unit and route tests and the fixture leak check. |
| `pnpm test:e2e` | Runs the fixture-backed Chromium tests after `pnpm build`. Install Chromium first with `pnpm --filter web exec playwright install chromium`. |
| `pnpm typecheck` | Type-checks the Worker, tests and scripts. |
| `pnpm record:espn <leagueId\|all> [week] [--every s --count n]` | Records ESPN responses to `fixtures-raw/` (git-ignored). |
| `pnpm sanitize:fixtures` | Anonymizes them into `worker/test/fixtures/espn/`. |
| `pnpm dev:replay [--week n] [--speed x] [--from 13:00] [--fixtures raw\|sanitized]` | Runs the app on `localhost:8787` against a recorded game day instead of ESPN, with controls on `localhost:8790`. See [docs/SETUP.md §6](docs/SETUP.md#replay-a-recorded-game-day). |

## API (all behind Access + JWT verification)

| Route | Purpose |
|---|---|
| `GET /api/dashboard?week=` | Add `&season=previous` with week 1–18 outside replay to request the preceding season. Add `&scoresOnly=1` with a week to omit event history. One card per league (lineups included), the merged play-by-play `feed`, weekly `recaps` by league ID, and `nextPollAt`. `&simulate=<leagueId>:<error\|never\|auth\|hang>` forces failure states for testing. |
| `GET /api/matchup/:provider/:leagueId?week=` | One card. |
| `GET /api/rooting?week=` | Every player starting for or against me: per-league signed impact, net, swing left, conflicts. |
| `GET /api/health` | Each league DO's state (last success, failCount, next retry, cache age) and NFL state. |
| `GET /api/phase0/settings` | Every league's playoff format, teams and scoring. |
| `GET /api/raw/espn/:leagueId` | ESPN's raw JSON (for checking the field mapping). |
| `GET /api/calibration?season=` | Saved forecast snapshots and confirmed finals for every league (for **Forecast check** and `backtest.ts --from`). |
| `GET /api/push` | Whether closed-app notifications are on, with the public VAPID key. `POST /api/push/subscribe`, `status`, `unsubscribe` and `test` manage this device (same-origin JSON only, 404 while off). |
| `GET /api/login` | Re-runs the Access login (used when the session expires inside the PWA). |

## Background score collection

Deploying the included Wrangler configuration schedules a check every two minutes from September through January (UTC). The production Worker checks the cached NFL scoreboard even when the dashboard is closed. It refreshes configured current-season ESPN leagues during regular-season games, starting up to 15 minutes before kickoff and including final checks through six hours after kickoff. Live games always qualify. The existing league cache, upstream backoff and owner storage are shared with dashboard requests.

This adds scheduled Worker and Durable Object usage and can increase ESPN requests. Set `BACKGROUND_SCORES = "false"` in `worker/wrangler.toml` before deploying to skip collection. Remove the cron entry as well to stop scheduled invocations. Local replay and incomplete production configurations skip collection. Changes between snapshots may still be combined or missed.

## Game-day alerts

Open **Game-day alerts** and check **Enable alerts**. Choose leagues and events on each device. Alerts appear inside the app by default. The separate device notification button requests browser permission and can show scores on the lock screen. Preferences stay in local storage. Alert history lasts only for the current session and is cleared when leaving the live week.

**When the app is closed** appears only after the owner turns on Web Push. It is off by default. See [closed-app notifications](docs/SETUP.md#closed-app-notifications-off-by-default). Scheduled score checks send lead changes, close games, new lineup warnings and finals to each subscribed device, using that device's league and event choices. The lock screen shows generic text unless the device opts in to league names and scores. On iPhone and iPad, it works only in the app added to the Home Screen.

Alerts compare each league’s latest reliable snapshot with its previous reliable snapshot while the page is open. After an outage, the app can report a change still visible on recovery. It cannot reconstruct temporary leads that reversed between updates. The initial snapshot, historical weeks, simulation, replay and stale results do not generate alerts. Background collection records scores while the app is closed, but it does not send web push notifications. Browser polling pauses while hidden.
