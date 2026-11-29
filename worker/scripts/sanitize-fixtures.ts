// Anonymize raw recordings (fixtures-raw/espn) into committable fixtures
// (worker/test/fixtures/espn). Replaces league IDs and names, team names and
// abbreviations, owner names and IDs, and anything SWID/GUID-shaped. Player
// and NFL data are public and kept.
//
// Usage: pnpm sanitize:fixtures
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { leaguesFromEnv } from '../src/config';
import { RAW_DIR, SANITIZED_DIR, readDevVars, trimScoreboard } from './lib';

const GUID = /\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?/gi;
const DROP_KEYS = new Set(['logo', 'logoType', 'customLogo', 'notificationSettings', 'inviteId', 'email']);

if (!existsSync(RAW_DIR)) {
  console.error(`Nothing to sanitize: ${RAW_DIR} does not exist. Run pnpm record:espn first.`);
  process.exit(1);
}

const vars = readDevVars();
const order = vars.LEAGUES_JSON || vars.LEAGUE_IDS ? leaguesFromEnv(vars).map((l) => l.leagueId) : [];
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

  // Identifying strings, from any settings.json for this league. Only
  // distinctive values (league name, team names, owner usernames) are matched
  // outside their own records, and only as WHOLE values. Owners' first/last
  // names are replaced inside members[] only: common names like "Williams"
  // also appear in NFL player names, which are public and must stay intact.
  const distinctive = new Map<string, string>();
  const teamNo = new Map<number, number>();
  for (const w of weeks) {
    const p = join(leagueDir, w, 'settings.json');
    if (!existsSync(p)) continue;
    const s = JSON.parse(readFileSync(p, 'utf8'));
    if (s.settings?.name) distinctive.set(String(s.settings.name), `League ${letter}`);
    for (const t of s.teams ?? []) {
      teamNo.set(t.id, t.id);
      if (t.name) distinctive.set(String(t.name), `Team ${t.id}`);
      if (t.location && t.nickname) distinctive.set(`${t.location} ${t.nickname}`, `Team ${t.id}`);
    }
    for (const [i, m] of (s.members ?? []).entries()) if (m.displayName) distinctive.set(String(m.displayName), `Owner ${i + 1}`);
  }

  const memberIndex = new Map<string, number>();
  const cleanTeam = (t: any) => ({
    ...t,
    ...(t.name !== undefined ? { name: `Team ${t.id}` } : {}),
    ...(t.location !== undefined ? { location: 'Team' } : {}),
    ...(t.nickname !== undefined ? { nickname: String(t.id) } : {}),
    ...(t.abbrev !== undefined ? { abbrev: `T${t.id}` } : {}),
  });
  const cleanMember = (m: any, i: number) => {
    const key = String(m.id ?? i);
    if (!memberIndex.has(key)) memberIndex.set(key, memberIndex.size + 1);
    const n = memberIndex.get(key)!;
    return {
      ...m,
      ...(m.displayName !== undefined ? { displayName: `Owner ${n}` } : {}),
      ...(m.firstName !== undefined ? { firstName: 'Owner' } : {}),
      ...(m.lastName !== undefined ? { lastName: String(n) } : {}),
    };
  };

  const clean = (v: any, key?: string): any => {
    if (Array.isArray(v)) {
      if (key === 'teams') v = v.map((t) => (t && typeof t === 'object' ? cleanTeam(t) : t));
      if (key === 'members') v = v.map((m: any, i: number) => (m && typeof m === 'object' ? cleanMember(m, i) : m));
      return v.map((x: any) => clean(x));
    }
    if (v && typeof v === 'object') {
      const out: any = {};
      for (const [k, x] of Object.entries(v)) if (!DROP_KEYS.has(k)) out[k] = clean(x, k);
      return out;
    }
    if (typeof v === 'number' && String(v) === leagueId) return fakeLeagueId;
    if (typeof v === 'string') {
      if (distinctive.has(v)) return distinctive.get(v);
      return v.replace(GUID, (g) => fakeGuid(g)).split(leagueId).join(String(fakeLeagueId));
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
