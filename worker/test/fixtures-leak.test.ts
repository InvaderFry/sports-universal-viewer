// Fails if anything committed under test/fixtures contains a real identifier
// (plan §9). Real values come from .dev.vars and fixtures-raw/ when present
// (locally); the generic checks run everywhere, including CI.
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { RAW_DIR, WORKER_DIR, readDevVars } from '../scripts/lib';

const FIXTURES = join(WORKER_DIR, 'test', 'fixtures');
const walk = (dir: string): string[] =>
  existsSync(dir) ? readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)])) : [];

/**
 * Identifying values: exact secrets plus league/team names and owner
 * usernames. Owners' first/last names are NOT checked as free text: common
 * names ("Williams") legitimately appear in public NFL player names.
 */
function sensitiveStrings(): { secrets: string[]; names: string[]; ids: string[] } {
  const secrets = new Set<string>();
  const names = new Set<string>();
  const ids = new Set<string>();
  const vars = readDevVars();
  for (const k of ['ESPN_S2', 'ESPN_SWID', 'ALLOWED_EMAIL']) if (vars[k] && !vars[k].includes('XXXX') && !vars[k].startsWith('paste')) secrets.add(vars[k]);
  if (vars.ESPN_SWID && !vars.ESPN_SWID.includes('XXXX')) secrets.add(vars.ESPN_SWID.replace(/[{}]/g, ''));
  try {
    for (const l of JSON.parse(vars.LEAGUES_JSON ?? '[]')) {
      ids.add(String(l.leagueId));
      if (l.displayName) names.add(l.displayName);
    }
  } catch {}
  for (const id of (vars.LEAGUE_IDS ?? '').split(/[\s,;]+/).filter(Boolean)) ids.add(id);
  for (const f of walk(RAW_DIR).filter((f) => f.endsWith('settings.json'))) {
    const s = JSON.parse(readFileSync(f, 'utf8'));
    ids.add(String(s.id));
    if (s.settings?.name) names.add(s.settings.name);
    for (const t of s.teams ?? []) {
      if (t.name) names.add(String(t.name));
      if (t.location && t.nickname) names.add(`${t.location} ${t.nickname}`);
    }
    for (const m of s.members ?? []) if (m.displayName) names.add(String(m.displayName));
  }
  const long = (x: string) => x.length >= 4;
  return { secrets: [...secrets].filter(long), names: [...names].filter(long), ids: [...ids].filter(long) };
}

describe('committed fixtures contain no private identifiers', () => {
  const files = walk(FIXTURES);

  it('has no real league IDs, SWID, cookies, league/team names or owner usernames', () => {
    const { secrets, names, ids } = sensitiveStrings();
    const hits: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      const rel = f.slice(FIXTURES.length + 1);
      for (const s of secrets) if (text.includes(s)) hits.push(`${rel}: secret ${s.slice(0, 3)}…`);
      // Names as whole JSON string values (fragments of player names are fine).
      for (const n of names) if (text.includes(JSON.stringify(n))) hits.push(`${rel}: name ${n.slice(0, 3)}…`);
      for (const id of ids) if (new RegExp(`(?<![\\d.])${id}(?![\\d.])`).test(text)) hits.push(`${rel}: id ${id.slice(0, 3)}…`);
    }
    expect(hits).toEqual([]);
  });

  it('did not mangle public NFL player names (sanitizer regression)', () => {
    const bad: string[] = [];
    for (const f of files.filter((f) => f.endsWith('.live.json'))) {
      const d = JSON.parse(readFileSync(f, 'utf8'));
      for (const m of d.schedule ?? [])
        for (const side of [m.home, m.away])
          for (const e of side?.rosterForCurrentScoringPeriod?.entries ?? []) {
            const name = String(e.playerPoolEntry?.player?.fullName ?? '');
            if (/Owner \d|Team \d|League [A-Z]\b/.test(name)) bad.push(`${f.slice(FIXTURES.length + 1)}: ${name}`);
          }
    }
    expect(bad).toEqual([]);
  });

  it('has no GUID-shaped values except sanitized placeholders', () => {
    const GUID = /\{?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}?/gi;
    const hits: string[] = [];
    for (const f of files) {
      for (const g of readFileSync(f, 'utf8').match(GUID) ?? []) if (!/^\{?00000000-0000-4000-8000-/i.test(g)) hits.push(`${f}: ${g.slice(0, 6)}…`);
    }
    expect(hits).toEqual([]);
  });
});
