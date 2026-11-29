// Anonymize raw recordings (fixtures-raw/espn) into committable fixtures
// (worker/test/fixtures/espn). Replaces league IDs and names, team names and
// abbreviations, owner names and IDs, and anything SWID/GUID-shaped. Player
// and NFL data are public and kept.
//
// Usage: pnpm sanitize:fixtures
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseLeagues } from '../src/config';
import { RAW_DIR, SANITIZED_DIR, readDevVars, trimScoreboard } from './lib';

const GUID = /\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?/gi;
const DROP_KEYS = new Set(['logo', 'logoType', 'customLogo', 'notificationSettings', 'inviteId', 'email']);

if (!existsSync(RAW_DIR)) {
  console.error(`Nothing to sanitize: ${RAW_DIR} does not exist. Run pnpm record:espn first.`);
  process.exit(1);
}

const vars = readDevVars();
const order = vars.LEAGUES_JSON ? parseLeagues(vars.LEAGUES_JSON).map((l) => l.leagueId) : [];
const leagueIds = readdirSync(RAW_DIR).filter((d) => statSync(join(RAW_DIR, d)).isDirectory());
leagueIds.sort((a, b) => (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) || a.localeCompare(b));

const guidMap = new Map<string, string>();
const fakeGuid = (real: string) => {
  const key = real.replace(/[{}]/g, '').toLowerCase();
  if (!guidMap.has(key)) {
    const n = (guidMap.size + 1).toString(16).padStart(12, '0');
    guidMap.set(key, `00000000-0000-4000-8000-${n}`);
  }
  const fake = guidMap.get(key)!;
  return real.startsWith('{') ? `{${fake.toUpperCase()}}` : fake;
};

for (const [idx, leagueId] of leagueIds.entries()) {
  const letter = String.fromCharCode(65 + idx);
  const alias = `league-${letter.toLowerCase()}`;
  const fakeLeagueId = 100001 + idx;
  const leagueDir = join(RAW_DIR, leagueId);
  const weeks = readdirSync(leagueDir).filter((d) => /^w\d+$/.test(d));

  // Build the string replacement table from any settings.json for this league.
  const strings = new Map<string, string>();
  for (const w of weeks) {
    const p = join(leagueDir, w, 'settings.json');
    if (!existsSync(p)) continue;
    const s = JSON.parse(readFileSync(p, 'utf8'));
    if (s.settings?.name) strings.set(String(s.settings.name), `League ${letter}`);
    for (const t of s.teams ?? []) {
      const n = t.id;
      if (t.name) strings.set(String(t.name), `Team ${n}`);
      if (t.location) strings.set(String(t.location), `Team`);
      if (t.nickname) strings.set(String(t.nickname), `${n}`);
      if (t.abbrev) strings.set(String(t.abbrev), `T${n}`);
    }
    for (const [i, m] of (s.members ?? []).entries()) {
      for (const k of ['displayName', 'firstName', 'lastName']) if (m[k] && !strings.has(String(m[k]))) strings.set(String(m[k]), k === 'lastName' ? `${i + 1}` : `Owner ${i + 1}`);
    }
  }
  // Longest first so "Big Team Name" is replaced before "Big".
  const ordered = [...strings.entries()].filter(([k]) => k.length >= 2).sort((a, b) => b[0].length - a[0].length);

  const clean = (v: any, key?: string): any => {
    if (Array.isArray(v)) return v.map((x) => clean(x));
    if (v && typeof v === 'object') {
      const out: any = {};
      for (const [k, x] of Object.entries(v)) if (!DROP_KEYS.has(k)) out[k] = clean(x, k);
      return out;
    }
    if (typeof v === 'number' && String(v) === leagueId) return fakeLeagueId;
    if (typeof v === 'string') {
      if (strings.has(v)) return strings.get(v);
      let s = v.replace(GUID, (g) => fakeGuid(g)).split(leagueId).join(String(fakeLeagueId));
      for (const [real, fake] of ordered) if (real.length >= 4 && s.includes(real)) s = s.split(real).join(fake);
      return s;
    }
    return v;
  };

  const outLeague = join(SANITIZED_DIR, alias);
  rmSync(outLeague, { recursive: true, force: true });
  let files = 0;
  for (const w of weeks) {
    const inDir = join(leagueDir, w);
    const outDir = join(outLeague, w);
    mkdirSync(outDir, { recursive: true });
    for (const f of readdirSync(inDir).filter((f) => f.endsWith('.json'))) {
      const raw = JSON.parse(readFileSync(join(inDir, f), 'utf8'));
      const out = f.endsWith('.nfl.json') ? trimScoreboard(raw) : clean(raw);
      writeFileSync(join(outDir, f), JSON.stringify(out));
      files++;
    }
  }
  console.log(`${alias}: ${files} files from ${weeks.length} week(s) → ${outLeague}`);
}
console.log('\nNow run `pnpm test` — the leak check fails if any real identifier survived.');
