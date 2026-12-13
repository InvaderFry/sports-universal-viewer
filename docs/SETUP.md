# Developer setup

> Not a developer? Use the click-by-click [SETUP-GUIDE.md](SETUP-GUIDE.md) instead. It needs no command line.

## Phase 0 (one-time, on your own machine)

All of this is free (Workers Free + Zero Trust Free). Do the steps in order.
**Step 4 (Access) must be done before step 5 puts real secrets in place.** The
Worker fails closed (401) without it anyway, but don't rely on that alone.

## 1. Install and log in

```bash
pnpm install
```

```bash
pnpm --filter worker exec wrangler login
```

## 2. First deploy (no secrets yet, so every /api route returns 401)

```bash
pnpm deploy
```

Note the URL it prints: `https://fantasy-hub.<your-subdomain>.workers.dev`.
`preview_urls = false` in `wrangler.toml` means no second, unprotected preview hostname exists.

Note: the Phase 0 page is bundled into the Worker (a wrangler Text rule) rather than served via `[assets]`,
because asset uploads can't pass through a Claude Code cloud session's auth proxy. Phase 1 returns to `[assets]` deployed from CI.

## 3. Get your ESPN cookies

On a desktop browser, logged in at espn.com: DevTools → Application → Cookies →
`https://www.espn.com`. Copy `espn_s2` (long) and `SWID` (`{…}`, keep the braces).

## 4. Put Cloudflare Access in front of the workers.dev hostname

1. Cloudflare dashboard → **Zero Trust** (pick the Free plan if asked; choose a team name, e.g. `myteam`).
2. **Access → Applications → Add an application → Self-hosted.**
   - Application domain: `fantasy-hub.<your-subdomain>.workers.dev` (path empty = whole host).
   - Session duration: e.g. 1 month (fewer logins on the iPad).
3. Policy: **Allow**, Include → **Emails** → your email only.
4. Login method: One-time PIN is fine.
5. Save, then open the app's **Overview** tab and copy the **Application Audience (AUD) Tag**.
6. Alternatively, Workers & Pages → fantasy-hub → Settings → Domains & Routes → workers.dev → **Enable Cloudflare Access**
   does steps 2–3 for you. Still copy the AUD tag from the Access application it creates.

If you add a custom domain later, put it behind **the same** Access application.

## 5. Secrets

Run each one and paste the value when prompted (nothing is written to disk or git):

```bash
cd worker
```

```bash
pnpm exec wrangler secret put ACCESS_TEAM
```

```bash
pnpm exec wrangler secret put ACCESS_AUD
```

```bash
pnpm exec wrangler secret put ALLOWED_EMAIL
```

```bash
pnpm exec wrangler secret put ESPN_S2
```

```bash
pnpm exec wrangler secret put ESPN_SWID
```

```bash
pnpm exec wrangler secret put LEAGUES_JSON
```

Simplest: set `LEAGUE_IDS` to your league numbers (`467688, 1432513303`). Team, names and scoring are detected. For full control, use `LEAGUES_JSON` instead (it wins if both are set). It's one line, e.g.

```json
[{"provider":"espn","leagueId":"123456","season":2026,"myTeamId":"","displayName":"Work league","sortOrder":1}]
```

`myTeamId` can stay `""`: the Worker then finds your team by matching your SWID to team owners.
`/api/phase0/settings` lists every team, and `isMineBySwid` shows which one it matched. Set the ID explicitly once confirmed.

### Background score collection

Review `worker/wrangler.toml` before deploying. The default production configuration enables `BACKGROUND_SCORES` and a two-minute cron trigger from September through January UTC. The schedule uses the existing owner secrets and league settings. No extra service is required.

- To skip collection, set `BACKGROUND_SCORES = "false"`. To stop scheduled invocations as well, set `crons = []` under `[triggers]`. Redeploy and verify the trigger list in Cloudflare.
- To verify collection, check scheduled events and Worker logs during a regular-season game. Close the dashboard for several minutes, then check the league update times and recorded score changes on return. Monitor request, CPU, duration and write usage. See [the plan](PLAN.md#32-background-score-collection) for game windows.
- Scheduled refreshes collect scores independently of browser permissions. In-app alerts compare live updates while the page is open. Replay and local development skip scheduled collection.

### Closed-app notifications (off by default)

Closed-app notifications use Web Push from scheduled collection, so they need `BACKGROUND_SCORES = "true"` and the cron trigger. They add no paid service. Each device's subscription is stored in an owner-only `PushDO` Durable Object. The deploy adds a `v2` migration for it.

1. Generate keys once: `pnpm vapid:keys`. It prints the values without saving them.
2. Store them as secrets: `pnpm --filter worker exec wrangler secret put VAPID_PUBLIC_KEY`, then `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT` (for example `mailto:you@example.com`). Push services may use the subject to contact you.
3. Set `WEB_PUSH = "true"` in `worker/wrangler.toml` and deploy. `GET /api/push` should now return `"enabled": true`.
4. On each device, open **Game-day alerts → When the app is closed** and choose **Turn on for this device**. On iPhone and iPad this works only in the app added to the Home Screen (iOS/iPadOS 16.4 or later). Use **Send test** to confirm delivery.

Notes for the pilot:

- The lock screen shows generic text such as "A lead changed in one of your matchups." unless the device checks **Show league names and scores on the lock screen**. Payloads are encrypted for the device either way.
- Supported events are lead changes, close games, new lineup warnings and finals. Win-chance alerts need the open app. Each device uses its own league, event and close-margin choices.
- Notifications follow the two-minute schedule and the regular-season game windows, so they can arrive a few minutes after a change. Each transition is sent at most once per device. Changes between two scheduled checks can be combined or missed.
- Only Google, Mozilla, Apple and Windows push services are accepted. Redirects are not followed. A device is removed when its push service reports it gone (404/410), when its subscription expires, or after five failed sends spread over at least a day. At most 10 devices are kept.
- Writes require a same-origin JSON request behind Access. Unsubscribing from the app deletes the device record and its sent history.
- To turn it off, set `WEB_PUSH = "false"` and deploy. Subscriptions stay stored but receive nothing. Replacing the VAPID keys invalidates every device, so turn notifications on again afterwards.
- Watch Worker CPU, Durable Object requests and subrequests during the first live window. Each run makes at most 30 sends.

## 6. Local dev and fixtures

### Tools (WSL / Linux / macOS)
You need Node 22 and pnpm. Ubuntu's `apt` Node is too old (Vite 8 needs Node 20.19 or newer), so use nvm:

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
```

Close and reopen the terminal, then:

```bash
nvm install 22
```

```bash
corepack enable
```

`corepack` provides the exact pnpm version pinned in `package.json`; answer `Y` if it asks to download it. Then, in the repo:

```bash
pnpm install
```

### Local secrets

```bash
cp worker/.dev.vars.example worker/.dev.vars
```

Fill it in. It's git-ignored. Then:

```bash
pnpm dev
```

`http://localhost:8787` skips Access **only** because `ENV=dev` and the host is localhost.

### Season and history

No extra secrets, storage bindings or migrations are required. Season requests up to 17 earlier dashboards on opening week 18. The optional previous-year comparison adds at most 18. Each dashboard fans out to configured leagues. Completed weeks use the existing six-hour cache when the NFL scoreboard is final. Check Worker CPU and Durable Object reads after the first cold load. Confirm ESPN returns historical rosters and the correct owner before relying on year-over-year figures. A previous-season request always uses SWID ownership lookup even with a configured team number.

### Verify collection and scores

Open Recap and expand the observation count. Compare its latest scheduled fetch with Worker logs during a game. A scheduled check can reuse an existing fresh cache entry, so the timestamp only advances when the scheduler starts a successful upstream refresh. It can remain empty during active foreground polling. No new bindings or migrations are needed. The summary shares the existing snapshot write and is archived at rollover even if the feed is empty.

Compare **Check scores** values to the corresponding ESPN scoring week. A delayed source or manual adjustment can produce a difference. The first observed final is saved only for fresh NFL status. Historical reads do not create a baseline. In replay, move backward across a recorded score change and check that the observation count follows the recording.

### Replay a recorded game day

Replay mode runs the app against a recorded Sunday instead of live ESPN. Use it for live testing midweek, in the offseason, or for demos.

**1. Record the day.** Start the recorder on your machine before the 1 p.m. ET kickoffs. It needs the cookies in `.dev.vars`.

```bash
pnpm record:espn all --every 60 --count 660
```

This takes one snapshot a minute for about 11 hours, through the end of the night game. A full day of three leagues is roughly 850 MB in `fixtures-raw/`, which is git-ignored. To halve that, use `--every 120 --count 330`. Keep the machine awake for the whole run: on a Mac, put `caffeinate -i` in front of the command; on Windows, turn off sleep. For Monday night, run it again on Monday with a smaller `--count`: the snapshots go into the same week's folder.

**2. Replay it.** Build the app first if you haven't:

```bash
pnpm build
```

```bash
pnpm dev:replay --speed 10 --from 13:00
```

- **App:** `http://localhost:8787`. A **Replay** banner shows the recording's clock.
- **Controls:** `http://localhost:8790` has play, pause, speed, a timeline, and buttons to jump to the 1:00, 4:05, 4:25 and 8:20 kickoffs.

At 10×, a full Sunday replays in about an hour. The app refreshes every few seconds.

| Option | Meaning |
|---|---|
| `--week 14` | Which recorded week to replay (default: the latest). Other recorded weeks still show their final scores in the week picker. |
| `--speed 10` | 1 = real time. Can be changed in the controls. |
| `--from 4:25pm` | Where to start: an Eastern time on the recording's day (`13:00`, `4:25pm`, `mon 20:15`), `+30m` from the start, or an ISO time. |
| `--paused` | Start paused. |
| `--fixtures sanitized` | Replay the anonymized copies in `worker/test/fixtures/espn/` (League A, Team 1…), which are safe to show anyone. The default is `raw`, your real leagues from `fixtures-raw/`, whenever that folder exists. |
| `--team 3` | Sanitized only: which team is "you" in every league (default 1). |
| `--keep-state` | Keep the last run's stored data. By default each run starts clean. |

**How it works:**

- **Local data source.** `worker/scripts/replay-server.ts` stands in for ESPN's fantasy API and NFL scoreboard. `wrangler dev` runs with `REPLAY_URL` pointing at it, so the live score path still exercises the Durable Objects, caching, rooting and polling. Replay feeds and recaps come from a local index of the recorded frames. The `?simulate=` failure states still work on top.
- **Each request gets the newest snapshot at or before the replay clock.** Kickoff times are shifted so "next kickoff" lines up with the replay.
- **Replay mode only affects local dev.** The Worker uses `REPLAY_URL` only when `ENV=dev`, and `wrangler.toml` sets `ENV=prod` for deploys. The run never receives your `ESPN_S2` cookie. Its settings and storage live in `worker/.wrangler/replay/`, apart from normal `pnpm dev`.
- **Seeking** restores the recorded feed and margin history through the selected instant. Previous and Next big play pause at a starter change of at least three points in either direction. Wait for the next score refresh after seeking. Startup scans the recording once and warns about unreadable observations. Skipped frames preserve the observation count and break play attribution. If the replay clock times out, available matchup scores remain visible with a replay warning. Alerts stay disabled and the live-week replay feed and recap history wait for the next successful clock response. One frame alone cannot show movement. Prior-season comparisons are disabled in replay.

#### Offline forecast check

Run `pnpm --filter worker exec tsx scripts/backtest.ts` for sanitized recordings with team 1, or append `--raw` for local recordings and your configured teams. This prints aggregate counts and mean squared probability error (Brier score, lower is better). The first eligible estimate per matchup and week is compared to its recorded final result. Ties count as no outright win. A null score means no paired results. Include Monday night finals and keep recordings private. Do not treat a handful of outcomes as validation.

#### Saved forecast snapshots (no recording needed)

During each live week, every league object saves up to four compact snapshots of the matchup: the last one before kickoff, then the first ones at about 25%, 50% and 75% of starter game time. It also saves the first confirmed final, and a later correction replaces the margin. Snapshots keep only forecast inputs: starter positions, player IDs, points, projections, injury status and game clocks. Names and benches are left out. Each matchup costs at most one storage write per stage plus one per final, never one per poll. Both scheduled and open-app refreshes contribute, so coverage depends on refreshes reaching each stage. A stage passed by more than 15 percentage points between observations is skipped. Two-week rounds are sampled in their final week only.

- **In the app:** **Season → Forecast check** loads `GET /api/calibration`, runs the same forecast model in the browser and compares it with a baseline from ESPN's projected margin (a logistic curve with a 10-point scale). It shows Brier scores by stage and win rates by 10-point probability band. The league selector filters it.
- **Offline:** save the `/api/calibration` response (open it in a logged-in browser), then run `pnpm --filter worker exec tsx scripts/backtest.ts --from calibration.json`. `?season=2025` reads an earlier season when one was collected.
- Collection starts with the first live week after deploying. Weeks before that have no snapshots.

## 7. Phase 0 checks (during a live game)

| Check | How |
|---|---|
| Private access works from Cloudflare | Open the workers.dev URL → log in via Access → the page shows your matchup. |
| Field mapping | Compare totals + every starter's points against ESPN FantasyCast. `/api/matchup/espn/<id>?raw=1` shows ESPN's JSON. |
| Latency | Set poll to 10 s. When a score changes on FantasyCast, note the time; the page's change log shows when it arrived here. |
| CPU | `pnpm --filter worker tail` while the page polls → read `cpuTime` (ms) per event. Also Dashboard → Workers → fantasy-hub → Metrics → CPU time. |
| Upstream time (sets the timeout) | `timings.live.upstreamMs` in each response (also the `Server-Timing` header). |
| Playoff formats | `/api/phase0/settings` → `playoff.rounds` per league. |
| Fixtures | `pnpm record:espn all --every 180 --count 6`, then `pnpm sanitize:fixtures`, then `pnpm test` (the leak check must pass before committing). |
