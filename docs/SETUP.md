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
