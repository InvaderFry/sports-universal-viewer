# Fantasy Hub — Build Plan (v3.1)

A free web app / PWA that shows all of my fantasy football matchups (ESPN first, then Sleeper and Yahoo) on one screen, with live scores refreshed every 30–60 seconds, usable on iPad, phone and desktop.

This plan is written to be handed to a Claude Code session. Claude Code: read the whole plan first, then start at **Phase 0**. Ask me for league IDs and credentials when you need them. Never commit them.

**Current situation:** all 3 private ESPN leagues are under **one ESPN login**. A single `espn_s2` + `SWID` pair, stored as Worker secrets, covers everything for v1.

**Changes in v3 (second review):** every configured league always returns a card, even if it has never loaded, and each upstream request has a timeout. The server tells the client when to poll next (`nextPollAt`). The NFL week and ESPN matchup period are tracked separately, so two-week playoff rounds work. The Phase 1 exit criteria include a cold-cache CPU check across all three leagues. Raw fixtures are git-ignored by default, and only sanitized copies are committed.

**Changes in v3.1 (Phase 0 results, 2026-11-29). Durable Objects become the snapshot service:**
- **The Cache API cannot be used.** Cloudflare's docs say: "For Workers fronted by Cloudflare Access, the Cache API is not currently available." Every request was re-fetching and re-parsing ESPN data.
- **CPU measured on the deployed Worker:** p50 was 1.5–6 ms, with spikes to 10–25 ms, so the 10 ms budget was borderline. Even 401 responses used 3–8 ms because of a 909 KB bundle. Taking zod out of the runtime cut the bundle to 136 KB and Worker startup from 13 ms to 1 ms. Zod now runs in tests only.
- **Decision:** what §3.5 called the last mitigation becomes the Phase 1 design. There is **one `LeagueDO` per (user scope, provider, league)** and **one global `NflDO`**. Both are SQLite-backed, which Workers Free requires.
  - The objects hold freshness, last-good and retry state in memory plus storage.
  - They coalesce fetches across all devices globally, not per data center, so the §3.2 caveat no longer applies.
  - They do all ESPN parsing, under the DO CPU limit (30 s by default).
  - The front Worker only verifies the JWT, fans out over RPC with an 8 s timeout per league (falling back to the object's last-good data via `peek()`), and computes `nextPollAt`.
  - The objects use no timers or alarms. They become eligible for hibernation 10 s after a request, so duration is billed only while a refresh is running. The estimate is about 200 of the 13,000 free GB-s per day. Free tier: 100k DO requests/day; our usage is a few thousand. 100k rows written/day; we write only on a successful refresh or a change in error state.
- **ESPN request findings:** `mMatchupScore` + `mScoreboard` with `X-Fantasy-Filter` `{schedule: {filterMatchupPeriodIds, filterTeamIds:[myTeamId]}}` returns only my matchup. That's 476 KB → 90 KB on a 12-team league, and about 0.7 ms to parse. `mMatchupScore` alone leaves out `playerPoolEntry`. During games `totalPoints` stays at 0 and the live value is `totalPointsLive`. `mRoster` isn't needed.
- **Playoff formats (all 3 leagues read):** two leagues have 6-team brackets with one-week rounds (weeks 15/16/17). One has a 4-team bracket with a one-week semifinal (week 15) and a **two-week final (weeks 16–17)**. ESPN reports that as `playoffMatchupPeriodLengthByRound {1:1, 2:2}` with `playoffMatchupPeriodLength: 0`. Still to confirm in week 17: whether `totalPointsLive` is already cumulative for the two-week final. Until then the adapter adds the prior week's `pointsByScoringPeriod` to the live week.
- **Config and deploy:** league config is a `LEAGUES_JSON` secret, and `ACCESS_TEAM`/`ACCESS_AUD` are secrets too, so CI deploys can't overwrite them. The web app is embedded into the Worker (`scripts/gen-static.ts`) instead of using `[assets]`, because asset uploads can't pass through the Claude Code cloud session's auth proxy. `keep_vars = true` stops a deploy from deleting variables added in the dashboard.
- **Phase 1 test hook:** `/api/dashboard?simulate=<leagueId>:<error|never|auth|hang>` (also usable from the app URL) forces each failure state without persisting anything. It replaces the mock-mode requirement for exit test 4.

**Changes from v1 of this plan:** the work now starts with a one-league proof (Phase 0). The first release is personal, with config and secrets instead of account linking and a credentials database. Refresh timing is now separate from how long the last good result is kept, and each league fails on its own. Cards show margin, projected margin and starters left instead of a win-probability bar. The cross-league rooting view is the first upgrade. JWT verification and preview-URL protection are explicit, private data is kept out of the offline cache, and the app no longer misses kickoff after an idle stretch.

---

## 1. Requirements and constraints

| # | Requirement |
|---|---|
| R1 | Show every one of my matchups across platforms in one view: current margin, projected margin, starters left on each side. |
| R2 | Detail view per matchup: both starting lineups side by side with live per-player points and NFL game status. |
| R3 | Scores update every ≤ 60 s during live NFL games (target 30 s), including right after kickoff following an idle stretch. |
| R4 | Works on any device; installable as a PWA on iPad. |
| R5 | **$0/month.** No always-on home computer. |
| R6 | v1: my 3 private ESPN leagues (one ESPN login). Later: Sleeper, Yahoo, through the same adapter interface. |
| R7 | **v1 is personal**, but the code keeps the seams that make multi-user easy later (see §2.5). |
| R8 | Be polite to the platforms: no polling when no games are live; shared server-side caching where possible. |
| R9 | One league failing never blocks the others. Each card shows its own "last updated" time. |

## 2. Key decisions (and why)

1. **Use each platform's own scoring; don't recompute fantasy points.** Leagues use custom scoring, and my leagues differ from each other (e.g., half vs. full PPR).
2. **Cloudflare Workers Free as the only backend.** Serverless, free, and on one origin: the Worker serves the PWA's static files and the API. A backend is required because private-league cookies can't be sent from the browser and must not be in client code.
3. **On-demand refresh, not cron.** Data is fetched only when a client asks and the cached copy is older than the freshness TTL. When the app is closed, nothing is sent to ESPN.
4. **Storage for v1: secrets + config + Cache API. No D1 yet.**
   - Worker secrets: `ESPN_S2`, `ESPN_SWID`.
   - Config (in `wrangler.toml` `[vars]` or a JSON file in the repo): the 3 league IDs, my team ID in each, display names, sort order, scoring label (e.g., "Half PPR").
   - Live snapshots: Workers Cache API (see §3). KV is not used for live data, because its free tier allows only 1,000 writes per day.
5. **Personal now, multi-user later, without a rewrite.** v1 keeps these seams but none of the multi-user features:
   - All service functions take a `ctx: { userId, leagues, credsFor(provider) }`. In v1 it's built from config and secrets for the single allowed user.
   - Cache keys include a scope (`user:<id>` in v1).
   - The adapter interface is provider-agnostic.
   - D1, encrypted credential storage, account linking and the settings UI all wait for **Phase 5**, when another user actually needs them.
6. **Auth: Cloudflare Access with only my email allowed** (Zero Trust free tier).
   - The Worker **verifies the `Cf-Access-Jwt-Assertion` JWT itself**: signature against the team's JWKS at `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`, plus `aud` (the application AUD tag), `iss` and `exp`. Use `jose`. Reject anything that fails, even though Access sits in front, so a misconfigured route can't expose data.
   - The verified `email` must equal `ALLOWED_EMAIL` in v1. Put it behind `getCurrentUser(req)` so it can be swapped later.
   - **Lock down every hostname:** protect `*.workers.dev` with Access too, **disable Preview URLs** (`preview_urls = false` in `wrangler.toml`) or protect them with Access as well, and add a custom domain only if it's behind the same Access app.

## 3. Architecture and refresh behavior

```
 iPad / phone / laptop (PWA, React)
        │  GET /api/dashboard   (at server-provided nextPollAt, while visible)
        ▼
 Cloudflare Worker  (Hono router, same origin, serves static assets)
   ├─ Auth: verify Access JWT → ctx (single allowed user in v1)
   ├─ NFL game-state service (public ESPN NFL scoreboard, global cache)
   ├─ Snapshot service, per league, independently:
   │     fresh key  (TTL = freshness)     → return
   │     stale      → fetch adapter → on success write fresh + last-good
   │                                 → on failure return last-good + error
   └─ Adapters: espn.ts | (sleeper.ts) | (yahoo.ts)  → common model
```

### 3.1 Freshness vs. retention (two separate things)
- **Freshness TTL** (how soon we re-fetch): `LIVE_TTL = 30s` while any NFL game is in progress.
- **Idle TTL, capped by the next kickoff:** when nothing is live, `ttl = min(15 min, secondsUntilNextKickoff)`, with a floor of 30 s. This avoids sitting on a 15-minute idle cache while a game starts. The same rule applies to the NFL game-state cache itself. Use kickoff times from the NFL scoreboard.
- **Last-good retention** (how long we keep the last successful result to show during errors): a separate cache entry per league with a long TTL (e.g., 24 h), written on every successful fetch.
- **Error backoff per league:** 30 s → 60 s → 2 min → 5 min, tracked in that league's own retry-state entry (`failCount`, `nextRetryAt`; see §3.3). One league backing off doesn't affect the others.

### 3.2 Caching is best effort in v1 (and that's OK)
> **v3.1:** superseded. The Cache API isn't available behind Access, and per-league Durable Objects give global deduplication (see the v3.1 changes at the top).

- The Workers Cache API is **local to each Cloudflare data center**. My iPad and phone may hit different data centers and each trigger their own upstream fetch.
- The in-memory "share one in-flight fetch" map only works **within one Worker isolate**.
- With 1 user, 3 leagues and a couple of devices, the worst case is still only a few ESPN calls per minute, so this is acceptable. If it's ever needed, move to a single Durable Object per league for global deduplication (free tier).

### 3.3 Per-league isolation
- **Every configured league always returns a `LeagueCard`**, even if it has never loaded successfully. The card's `matchup` is nullable, and the card carries its own `lastSuccessAt` (nullable), `stale`, `error`, and retry state. The UI renders a "Can't reach ESPN yet — retrying in 40 s" card for a league with no data, instead of dropping it.
- Retry/backoff state is stored **separately from the last-good snapshot** (its own small cache entry per league), so it exists even before the first success.
- **Every upstream request has a timeout** (`AbortSignal.timeout(6000)` to start; tune it in Phase 0). `/api/dashboard` uses `Promise.allSettled`, which waits for the slowest league. The timeout keeps one slow ESPN response from holding up the two healthy cards. A timed-out league returns its last-good data (or `matchup: null`) with `error: 'timeout'`.
- An auth failure (401/403) is reported once at the top ("ESPN login expired — update the `ESPN_S2`/`ESPN_SWID` secrets"), because all leagues share the same credentials in v1.

### 3.4 Client behavior
- **The server tells the client when to poll next.** Every `/api/dashboard` response includes `nextPollAt` = the earliest of: when any league's fresh cache entry expires (+1–2 s so the refetch lands after the expiry, + a small random offset), any league's `nextRetryAt`, and the next kickoff. Clamp it to 15 s minimum and 15 min maximum. The client schedules its next request for `nextPollAt` instead of using a fixed 30 s timer. This stops a client timer and a server cache from drifting apart and adding up to a full extra cycle of delay. It also means the client barely polls the Worker when no games are live.
- Pause when the tab is hidden; refetch right away on focus or when the app comes back to the foreground.
- **The service worker caches the app shell only, never `/api/*`** (`NetworkOnly` for API routes). Private league data is kept in memory only. If a "last snapshot while offline" feature is wanted later, it becomes an opt-in setting.

### 3.5 Free-tier budget
> **v3.1:** mitigations 1–3 are done, and 5 (parsing in a Durable Object) is now the base design. Mitigation 4 (per-league client requests) is unnecessary because the front Worker no longer parses.
 (1 user, 3 leagues, 2 devices, 12-hour Sunday)
- Worker requests: about 2 devices × 2/min × 720 min ≈ 2,900/day (limit: 100,000/day).
- ESPN calls: at most about 3 × 2/min × number of data centers involved. That's a few thousand per day; they count as subrequests, not Worker requests.
- ⚠️ **CPU: 10 ms per invocation on Workers Free, covering the whole invocation:** JWT verification, parsing all three ESPN responses, and serializing the reply. Time spent waiting on network fetches doesn't count, but parsing three responses in one request does. Measured for one league in **Phase 0** and for all three, cold cache, in **Phase 1**. Mitigations, in order:
  1. Lean ESPN views + `scoringPeriodId` + the `X-Fantasy-Filter` header.
  2. Trim the JSON in the adapter.
  3. Cache the JWKS (verification keys) across requests within an isolate.
  4. **Per-league requests:** the client calls `/api/matchup/:provider/:leagueId` for each league in parallel instead of one `/api/dashboard`. Each invocation then gets its own 10 ms budget, and leagues are isolated automatically.
  5. Move parsing to a Durable Object.

## 4. Tech stack

- TypeScript throughout. Cloudflare Worker + **Hono**; **`jose`** for JWT verification; Wrangler.
- Frontend: **Vite + React** (or Preact) + **vite-plugin-pwa** + TanStack Query.
- Tests: **Vitest** + **zod** schemas for the common model.
- CI: GitHub Actions → `wrangler deploy` on push to `main`.

```
/worker
  src/index.ts            # Hono app, routes, static assets
  src/auth.ts             # verifyAccessJwt + getCurrentUser
  src/config.ts           # leagues config + ctx builder (v1: from vars/secrets)
  src/snapshot.ts         # freshness/last-good/backoff, per league
  src/nflState.ts         # live games + next kickoff
  src/adapters/types.ts   # common model + Adapter interface (+ zod)
  src/adapters/espn.ts
  scripts/record-espn.ts  # fixture recorder
  test/fixtures/espn/*.json
/web
  src/views/Overview.tsx
  src/views/Matchup.tsx
  src/views/Rooting.tsx   # Phase 2
```

## 5. Common data model

```ts
type Provider = 'espn' | 'sleeper' | 'yahoo';
type FetchError = 'auth' | 'rate_limited' | 'upstream' | 'timeout' | 'parse' | null;

interface LeagueConfig {
  provider: Provider; leagueId: string; season: number; myTeamId: string;
  displayName: string; scoringLabel?: string; sortOrder: number;
}

interface Dashboard {
  nflWeek: number;                      // NFL scoring week (ESPN scoringPeriodId)
  generatedAt: string;
  nextPollAt: string;                   // server-directed poll time (§3.4)
  globalError?: 'auth' | null;          // e.g. shared ESPN login expired
  leagues: LeagueCard[];                // exactly one per configured league, always
}

interface LeagueCard {
  provider: Provider; leagueId: string; leagueName: string; scoringLabel?: string;
  matchup: Matchup | null;              // null = never loaded successfully yet
  lastSuccessAt: string | null;
  stale: boolean; error: FetchError;
  failCount: number; nextRetryAt: string | null;
}

interface Matchup {
  scoringPeriodId: number;              // NFL week being played now
  matchupPeriodId: number;              // ESPN matchup period (differs from the week in playoffs)
  matchupWeeks: number[];               // scoring periods in this matchup, e.g. [15] or [15, 16]
  isPlayoff: boolean; roundLabel?: string;   // e.g. "Semifinal, week 2 of 2"
  me: TeamSide; opponent: TeamSide | null;
  status: 'pre' | 'live' | 'final';
  margin: number;                // cumulative across matchupWeeks: me.points - opponent.points
  projectedMargin?: number;
}

interface TeamSide {
  teamId: string; name: string; owner?: string; logoUrl?: string;
  points: number;                // cumulative matchup total (all matchupWeeks so far)
  pointsThisWeek: number;        // current scoring period only
  projected?: number;            // projected cumulative final
  startersLeft: number;          // current week's starters whose NFL game hasn't started
  startersPlaying: number;       // starters whose NFL game is in progress
  startersDone: number;
  starters: PlayerSlot[]; bench: PlayerSlot[];
}

interface PlayerSlot {
  slot: string;                  // 'QB','RB','WR','TE','FLEX','SFLEX','K','DST','BE','IR'
  player: {
    providerPlayerId: string; name: string; position: string; nflTeam: string;
    injuryStatus?: string;
    crossIds?: { espn?: string; sleeper?: string; yahoo?: string };
  } | null;
  points: number; projected?: number;
  game?: { nflGameId: string; state: 'pre' | 'in' | 'post'; clock?: string; period?: number;
           opponent: string; homeAway: 'home' | 'away'; kickoff: string;
           possession?: boolean; redZone?: boolean };
}

interface Adapter {
  provider: Provider;
  getMatchup(league: LeagueConfig, week: number, creds: unknown, nfl: NflState): Promise<Matchup>;
  listLeagues?(creds: unknown, season: number): Promise<LeagueConfig[]>;  // used later for onboarding
}
```

## 6. ESPN adapter

> ESPN's fantasy API is **unofficial and undocumented**. Treat everything below as a starting point. **Record a real response first, save it as a fixture, and write the parser against it.**

- **Base URL:** `https://lm-api-reads.fantasy.espn.com/apis/v3/games/ffl` (it moved from `fantasy.espn.com` around April 2024).
- **Live request:** `GET {base}/seasons/{season}/segments/0/leagues/{leagueId}?scoringPeriodId={week}&view=mMatchupScore&view=mScoreboard&view=mRoster` (adjust to the leanest set that still gives live per-player points, as measured in Phase 0).
- **Settings request** (once a day, separate cache entry): `view=mSettings&view=mTeam`. Gives lineup slot definitions, team names and owners.
- **Auth:** header `Cookie: espn_s2=<ESPN_S2>; SWID=<ESPN_SWID>` (SWID includes the curly braces). Browser-like `User-Agent`, `Accept: application/json`.
- **Mapping (verify against the fixture):**
  - `schedule[]` filtered by the current `matchupPeriodId`. `home` / `away` → `teamId`, `totalPoints` / `totalPointsLive`, `totalProjectedPointsLive`, `rosterForCurrentScoringPeriod.entries[]`.
  - `lineupSlotId` → slot, using a map built from `mSettings.rosterSettings`. Common IDs: 0 QB, 2 RB, 4 WR, 6 TE, 16 D/ST, 17 K, 20 BE, 21 IR, 23 FLEX.
  - `playerPoolEntry.player.fullName`, `proTeamId` (→ NFL abbreviation map), `playerPoolEntry.appliedStatTotal` for points; projection from `player.stats[]` where `statSourceId = 1` for the current period.
  - `myTeamId` comes from config in v1. A fallback that matches SWID to `teams[].owners[]` can be added later for onboarding.
- **Weeks vs. matchup periods (critical in the playoffs):** never assume the NFL week = the matchup number.
  - Read `status.currentMatchupPeriod` and the scoring period from the league.
  - Read `mSettings.scheduleSettings.matchupPeriods` (map of matchupPeriodId → [scoringPeriodIds]) and the playoff settings (`playoffMatchupPeriodLength` and similar; confirm the field names in the fixture).
  - Select the matchup from `schedule[]` by **`matchupPeriodId`**.
  - For a **two-week playoff round**, `points` = the cumulative matchup score ESPN reports (verify that `totalPoints` / `totalPointsLive` are cumulative, or sum `pointsByScoringPeriod`). Starters and starters-left come from the **current** scoring period's roster only. The card shows "Week 2 of 2" and the margin carried over from week 1.
  - Playoffs are only a few weeks away, so check each league's playoff format from `mSettings` in Phase 0 and record playoff fixtures the first live weekend they apply.
- **NFL game state:** public `https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard`. It provides live/pre/post per team, clock, period, possession, red zone, and kickoff times (which feed the idle-TTL cap).
- **Errors:** 401/403 → `auth`; 429 → `rate_limited`; 5xx/network → `upstream`; no response within the timeout → `timeout`; schema mismatch → `parse` (log a trimmed sample with **no cookies or headers**).

## 7. Backend API (v1)

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/dashboard?week=` | One `LeagueCard` per configured league (lineups included, so the detail view needs no extra round trip), plus `nextPollAt`. Defaults to the current NFL week. |
| GET | `/api/matchup/:provider/:leagueId?week=` | One matchup (used for deep links and detail refresh). |
| GET | `/api/health` | Per league: last success, last error, fail count, next retry, cache age; NFL state; CPU timing notes. Same auth as everything else. |
| GET | `/api/rooting?week=` | Phase 2. |

## 8. Frontend views

1. **Overview (home screen)**
   - Grid of matchup cards: 2–3 columns on iPad landscape, 1 on phone.
   - **Each card shows three things clearly:**
     - **Current margin:** "Up 8.4" / "Down 3.2", plus both scores.
     - **Projected margin, styled distinctly** (smaller, muted, labeled "proj"): "Proj: lose by 3.1".
     - **Starters left:** "2 left vs. 1 left" (and how many are playing now).
   - League name, scoring label (e.g., "Half PPR"), and "updated 12 s ago". If the card is stale or erroring, the label turns amber or red and the last good data stays visible.
   - **No win-probability bar** (the available data can't support that precision).
   - Sort by: closest current margin (default), closest projected margin, or league order.
   - A score that changes flashes green (me) or red (opponent) for a moment.
2. **Matchup detail:** tap a card to see both starting lineups slot by slot (bench collapsed). Each player row: points, projection, NFL opponent, game clock / final, and possession and red-zone dots. Swipe between matchups.
3. **PWA polish:** manifest, icons, full-screen on iPad, Screen Wake Lock toggle, dark mode. The offline cache holds the app shell only.

No settings UI in v1. Configuration lives in the repo and in secrets.

## 9. Testing and dev workflow

- `wrangler dev` with `.dev.vars` (git-ignored) holding `ESPN_S2`, `ESPN_SWID`, `ALLOWED_EMAIL`; Access checks can be bypassed **only** when `ENV=dev` and the request comes from localhost.
- `.gitignore` from the first commit: `.dev.vars`, `.wrangler/`, and the whole **`fixtures-raw/`** directory.
- **Fixture recorder:** `pnpm record:espn <leagueId> <scoringPeriodId>` **always** writes raw JSON to `fixtures-raw/` (git-ignored as a directory, not by filename pattern). A separate `pnpm sanitize:fixtures` step anonymizes team names, owner names and IDs, league names, and SWID-like values, and writes to `test/fixtures/espn/`. Only that folder is committed. A test (or pre-commit check) fails if anything in `test/fixtures/` contains my real league ID, SWID, or team names.
- Record **several snapshots a few minutes apart during a live game** so replays show real score movement, plus **playoff snapshots** (including week 2 of a two-week round, if any league uses them).
- **Mock mode** (built as `pnpm dev:replay`, see docs/SETUP.md §6): replays the recorded snapshots on a timer, for UI work midweek or in the offseason. It uses a fake ESPN server, and `?simulate=` still forces each error state to test isolation.
- Adapter unit tests on fixtures; zod contract test on every adapter's output.

## 10. Phases and acceptance criteria

### Phase 0 — Prove it with one league (do this first; small)
- [x] Minimal Worker deployed (not just `wrangler dev`) with secrets set, behind Access (my email only, JWT verified, Preview URLs off).
- [x] Fetch **one** of my private leagues from the deployed Worker and return a bare matchup: both team totals plus starters with points. A plain HTML page is fine.
- [ ] Record fixtures during a live game. (A public league was recorded and sanitized; private leagues still to do, since the recorder needs the cookies locally.)
- [ ] *(open)* **During a live game, compare against ESPN FantasyCast:** team totals and player points match, and record how many seconds it takes a change on ESPN to show up here.
- [x] Check CPU time per request with `wrangler tail` and the dashboard metrics. If it's near or over 10 ms, apply the §3.5 mitigations before moving on.
- [x] Read all 3 leagues' `mSettings` once and report each league's playoff format (start week, round length, number of teams), so the playoff logic is designed against real settings.
- [x] Measure the upstream response time to set the request timeout. (58–300 ms observed; 6 s timeout kept.)
- **Exit:** private access works from Cloudflare, the field mapping is confirmed, latency ≤ 60 s, CPU is within budget, playoff formats are known. If any of these fail, stop and report back before building further.

### Phase 1 — Personal v1 (the finish line)
- [ ] All 3 leagues from config; per-league snapshot service with freshness, last-good, backoff and a kickoff-capped idle TTL.
- [ ] Overview cards (margin / projected margin / starters left / last updated) + matchup detail.
- [ ] Installed as a PWA on iPad; the service worker never caches `/api/*`.
- **Exit test:**
  1. Open on the iPad: all 3 current-week matchups at a glance; tap any card to see both starting lineups.
  2. During live games, totals and player points match ESPN, and changes show up within 60 s, **with the iPad and phone open at the same time**.
  3. Leave the app idle before a game window, then confirm updates start within about 60 s of kickoff.
  4. Force one league to fail (mock mode, or a bad league ID in a test config): that card shows its last successful update with a warning, and the other two keep refreshing. **Also test a league failing on its very first load** (it shows the "unavailable, retrying" card), and a league that **hangs** (the other two cards still arrive on time).
  5. **Latency:** measure from a visible score change on ESPN to the update showing on **both** the iPad and the phone. Target ≤ 60 s worst case, ~30–45 s typical.
  6. **CPU, cold cache, deployed:** a `/api/dashboard` request that refreshes all 3 leagues at once (JWT verify + 3 parses + serialization) stays under 10 ms CPU. If it doesn't, switch to per-league requests (§3.5 step 4).
  7. **Playoffs:** a replayed playoff fixture shows the correct matchup and margin. If any league uses two-week rounds, week 2 shows the cumulative score and the current week's starters.

### Phase 2 — Cross-league rooting view (first upgrade)
- [x] For every NFL player starting for me **or against me** in any league this week: the leagues where they help me and the leagues where they hurt me.
- [x] Show **per-league impact, not just counts**, because scoring differs by league (half vs. full PPR): e.g., "Gibbs: +14.2 for you in League A, −15.7 against you in League C, net −1.5 so far."
- [x] Sort by the most-swingy players still playing; filter to games in progress. *(v3.1: "swing" = Σ |signed projected points still to come| across leagues; filters: to play / live / both sides / all; a player who helps in one league and hurts in another is flagged "both sides". Computed client-side from the dashboard via the shared pure `buildRooting()`, so there are no extra upstream calls; `/api/rooting` serves the same thing.)*
- [x] Player matching is easy for v1 (same provider, so ESPN player IDs line up). Cross-provider IDs come in Phase 3.

### Phase 3 — More polish
- Big-play feed (point deltas between snapshots, grouped by player, with per-league effect); historical weeks; score-change animations; sort options.
- *v3.1 status: done.*
  - **Big-play feed:** each `LeagueDO` diffs every new snapshot against the previous one (`diffSnapshots`, starters only, so lineup swaps aren't plays) and keeps the last 80 per-player changes for the current scoring period in its storage. That works across devices and keeps building while the app is closed, with no extra upstream calls. `/api/dashboard` returns the leagues' events merged. The app's `groupFeed` joins the same player's change across leagues within 2 min into one play with per-league effect and net. Changes seen after a gap of more than 5 min are labeled "catch-up". The Plays tab has filters (big plays of 3+ points, all, my players, against me), and each overview card shows its league's last big play.
  - **Historical weeks:** a week picker in the header. Past weeks go through the same per-week Durable Object snapshots; a finished past week is cached for 6 h.
  - **Score-change animations:** "+6.1"-style badges on team scores and player rows, plus the existing card flash (both respect reduced-motion).
  - **Sort options:** overview (closest now, closest projected, league order) and rooting (swing, net, kickoff).

### Phase 4 — Sleeper, then Yahoo
- **Sleeper:** official read-only API, no auth, stay under 1,000 calls per minute. Endpoints: `/v1/state/nfl`, `/v1/user/{username}`, `/v1/user/{id}/leagues/nfl/{season}`, `/v1/league/{id}/rosters|users|matchups/{week}`. Player DB (`/v1/players/nfl`, about 5 MB, fetch at most once a day; keep only needed fields). It includes cross-platform IDs (e.g., `espn_id`, `yahoo_id`) for cross-provider rooting.
- **Yahoo:** register a developer app; OAuth2 in the Worker; refresh tokens stored as secrets (single user) or encrypted in D1 (multi-user).

### Phase 5 — Other users (when someone actually needs it)
- [ ] D1: `users`, `provider_accounts` (AES-GCM-encrypted credentials, key in the `CRED_ENC_KEY` secret), `leagues`, `prefs`.
- [ ] Settings / onboarding UI: paste ESPN cookies → `listLeagues` → pick leagues and my team; unlink-and-delete.
- [ ] Add users to the Access policy; `getCurrentUser` maps the verified email to `users`.
- [ ] League-scoped shared cache for users in the same league (after checking membership); consider Durable Objects for global deduplication.
- [ ] Optional web push for close games, via a cron trigger for users who opted in.

## 11. Risks

| Risk | Mitigation |
|---|---|
| ESPN changes the unofficial API or its URL | Fixture-based tests, typed `parse` error, per-league isolation; watch `cwendt94/espn-api` on GitHub. |
| ESPN session values expire or change on logout | `auth` error → one global banner → update the two secrets (`wrangler secret put`). |
| ESPN throttles or blocks requests | 30 s minimum freshness, idle TTL, per-league backoff, no polling when the app is closed. |
| 10 ms CPU limit | Measured in Phase 0; lean views and filtering; Durable Object fallback. |
| Data exposed through an unprotected hostname | JWT verified in the Worker, Access on workers.dev, Preview URLs disabled, `/api/*` never cached offline. |
| Duplicate upstream fetches (cache per data center, coalescing per isolate) | Accepted as best effort for v1; Durable Object per league if it becomes a problem. |
| Score mismatch vs. the official app | Always show platform-reported points. |

## 12. Notes for the Claude Code session

- Ask me for: one league ID to start (Phase 0), then all 3 league IDs and my team ID in each (or derive the team ID once from the fixture and confirm with me); my Cloudflare account / Zero Trust team name; my email for Access. **I'll set `ESPN_S2` and `ESPN_SWID` myself** with `wrangler secret put` and in `.dev.vars`.
- **Phase 0 is a gate:** report the results (field mapping, latency, CPU) before building Phase 1.
- Keep adapters pure (raw JSON + context → common model).
- No paid services, nothing that needs an always-on machine, no D1 or settings UI before Phase 5.
