// Downloads the 32 NFL team logos (64px) from ESPN into web/public/logos/ so
// the app can serve its own copies. Runs before every `vite build`, so each
// deploy picks up any rebrand. The images are trademarks and are gitignored:
// they are bundled into the deployed app but never committed to the repo.
//
// Never fails the build: if ESPN is unreachable the app falls back to loading
// logos straight from ESPN, then to a team-colour dot.
import { mkdir, writeFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'logos');
const TEAMS_URL = 'https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams';
const FRESH_MS = 7 * 24 * 3600_000; // local rebuilds within a week reuse the copies
const logoUrl = (abbr) => `https://a.espncdn.com/combiner/i?img=/i/teamlogos/nfl/500/${abbr}.png&h=64&w=64`;

async function fresh(file) {
  try {
    return Date.now() - (await stat(file)).mtimeMs < FRESH_MS;
  } catch {
    return false;
  }
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const res = await fetch(TEAMS_URL, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`teams list: HTTP ${res.status}`);
  const data = await res.json();
  const abbrs = (data?.sports?.[0]?.leagues?.[0]?.teams ?? []).map((t) => String(t.team.abbreviation).toLowerCase());
  if (abbrs.length < 32) throw new Error(`teams list: only ${abbrs.length} teams`);

  let fetched = 0, kept = 0, failed = [];
  await Promise.all(
    abbrs.map(async (abbr) => {
      const file = join(OUT, `${abbr}.png`);
      if (!process.env.LOGOS_FORCE && (await fresh(file))) return void kept++;
      try {
        const r = await fetch(logoUrl(abbr), { signal: AbortSignal.timeout(15_000) });
        const type = r.headers.get('content-type') ?? '';
        if (!r.ok || !type.startsWith('image/')) throw new Error(`HTTP ${r.status} ${type}`);
        await writeFile(file, Buffer.from(await r.arrayBuffer()));
        fetched++;
      } catch (e) {
        failed.push(`${abbr} (${e.message})`);
      }
    }),
  );
  console.log(`logos: ${fetched} downloaded, ${kept} already fresh${failed.length ? `, failed: ${failed.join(', ')}` : ''}`);
}

main().catch((e) => console.warn(`logos: skipped (${e.message}); the app will load logos from ESPN instead`));
