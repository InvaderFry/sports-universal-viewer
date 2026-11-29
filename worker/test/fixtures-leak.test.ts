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

function sensitiveStrings(): string[] {
  const out = new Set<string>();
  const vars = readDevVars();
  for (const k of ['ESPN_S2', 'ESPN_SWID', 'ALLOWED_EMAIL']) if (vars[k] && !vars[k].includes('XXXX') && !vars[k].startsWith('paste')) out.add(vars[k]);
  if (vars.ESPN_SWID) out.add(vars.ESPN_SWID.replace(/[{}]/g, ''));
  try {
    for (const l of JSON.parse(vars.LEAGUES_JSON ?? '[]')) {
      out.add(String(l.leagueId));
      if (l.displayName && l.displayName.length >= 4) out.add(l.displayName);
    }
  } catch {}
  for (const f of walk(RAW_DIR).filter((f) => f.endsWith('settings.json'))) {
    const s = JSON.parse(readFileSync(f, 'utf8'));
    out.add(String(s.id));
    if (s.settings?.name) out.add(s.settings.name);
    for (const t of s.teams ?? []) for (const k of ['name', 'location', 'nickname']) if (t[k] && String(t[k]).length >= 4) out.add(String(t[k]));
    for (const m of s.members ?? []) for (const k of ['displayName', 'firstName', 'lastName']) if (m[k] && String(m[k]).length >= 4) out.add(String(m[k]));
  }
  return [...out].filter((s) => s.length >= 4);
}

describe('committed fixtures contain no private identifiers', () => {
  const files = walk(FIXTURES);
  const secrets = sensitiveStrings();

  it('has no real league IDs, SWID, cookies, team or owner names', () => {
    const hits: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      for (const s of secrets) {
        const re = /^\d+$/.test(s) ? new RegExp(`(?<![\\d.])${s}(?![\\d.])`) : null;
        if (re ? re.test(text) : text.includes(s)) hits.push(`${f.slice(FIXTURES.length + 1)}: ${s.slice(0, 3)}…`);
      }
    }
    expect(hits).toEqual([]);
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
