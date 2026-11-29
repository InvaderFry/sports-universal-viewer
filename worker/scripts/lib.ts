// Shared helpers for local scripts (Node, not the Worker).
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const WORKER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_DIR = resolve(WORKER_DIR, '..');
export const RAW_DIR = join(REPO_DIR, 'fixtures-raw', 'espn');
export const SANITIZED_DIR = join(WORKER_DIR, 'test', 'fixtures', 'espn');

/** Keep only the scoreboard fields parseScoreboard() reads (public data, but ~200 KB raw). */
export function trimScoreboard(raw: any): any {
  return {
    season: raw.season,
    week: raw.week,
    events: (raw.events ?? []).map((e: any) => {
      const c = e.competitions?.[0] ?? {};
      return {
        id: e.id,
        date: e.date,
        competitions: [
          {
            date: c.date,
            status: c.status,
            competitors: (c.competitors ?? []).map((t: any) => ({ homeAway: t.homeAway, score: t.score, team: { id: t.team?.id, abbreviation: t.team?.abbreviation } })),
            ...(c.situation ? { situation: { possession: c.situation.possession, isRedZone: c.situation.isRedZone } } : {}),
          },
        ],
      };
    }),
  };
}

/** Minimal .dev.vars reader (KEY=VALUE, # comments, optional quotes). */
export function readDevVars(path = join(WORKER_DIR, '.dev.vars')): Record<string, string> {
  if (!existsSync(path)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (!m) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}
