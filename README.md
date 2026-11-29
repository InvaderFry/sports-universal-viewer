# Fantasy Hub

All of my fantasy football matchups (ESPN first, then Sleeper and Yahoo) on one screen, with live scores.
It runs on Cloudflare Workers Free, behind Cloudflare Access. The build plan is [docs/PLAN.md](docs/PLAN.md) (v3).

**Status: Phase 0 (one-league proof).** The Worker, the ESPN adapter, the Access JWT check and a plain HTML page are built.
Setup and the Phase 0 checklist are in [docs/SETUP.md](docs/SETUP.md).

```
worker/
  src/index.ts            Hono routes (/api/*), static page fallthrough
  src/auth.ts             Access JWT verification (jose) + getCurrentUser
  src/config.ts           LEAGUES_JSON + ctx (scope, credsFor)
  src/nflState.ts         public NFL scoreboard → game state, kickoff-capped TTL
  src/http.ts             fetch with timeout + error classification
  src/adapters/types.ts   common model (zod)
  src/adapters/espn.ts    ESPN adapter (pure parsers + client)
  public/index.html       Phase 0 page
  scripts/record-espn.ts  fixture recorder → fixtures-raw/ (git-ignored)
  scripts/sanitize-fixtures.ts  → worker/test/fixtures/ (committed)
  test/                   vitest: adapter, NFL state, auth, fixture-leak check
```

## Commands

| Command | What it does |
|---|---|
| `pnpm dev` | Runs the Worker locally (`wrangler dev`) on `http://localhost:8787`. |
| `pnpm test` | Runs the unit tests and the fixture leak check. |
| `pnpm typecheck` | Type-checks the Worker, tests and scripts. |
| `pnpm deploy` | Deploys the Worker. |
| `pnpm record:espn <leagueId\|all> [week] [--every s --count n]` | Records ESPN responses to `fixtures-raw/` (git-ignored). |
| `pnpm sanitize:fixtures` | Anonymizes `fixtures-raw/` into `worker/test/fixtures/espn/`. |

## API (all behind Access + JWT verification)

| Route | Purpose |
|---|---|
| `GET /api/leagues` | Configured leagues. |
| `GET /api/matchup/espn/:leagueId?week=` | One matchup in the common model, plus upstream timings and `nextPollAt`. Add `&raw=1` for ESPN's JSON. |
| `GET /api/phase0/settings` | Every league's playoff format, teams (with SWID match) and detected scoring. |
| `GET /api/health` | Config presence, NFL state, freshness TTL. |
