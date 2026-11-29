// Tests on a REAL ESPN response (a public 12-team league, recorded live during
// 2026 week 12 and sanitized). Private-league fixtures recorded in Phase 0 go
// next to it as league-b, league-c, ...
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MatchupSchema } from '../src/adapters/types';
import { parseEspnMatchup, summarizeLeagueSettings } from '../src/adapters/espn';
import { parseScoreboard } from '../src/nflState';
import { SANITIZED_DIR } from '../scripts/lib';

const leagues = existsSync(SANITIZED_DIR) ? readdirSync(SANITIZED_DIR) : [];
const load = (p: string) => JSON.parse(readFileSync(p, 'utf8'));

for (const alias of leagues) {
  for (const w of readdirSync(join(SANITIZED_DIR, alias)).filter((d) => /^w\d+$/.test(d))) {
    const dir = join(SANITIZED_DIR, alias, w);
    const week = Number(w.slice(1));
    const summary = summarizeLeagueSettings(load(join(dir, 'settings.json')));
    const stamps = readdirSync(dir).filter((f) => f.endsWith('.live.json')).map((f) => f.replace('.live.json', '')).sort();

    describe(`${alias} ${w} (real ESPN shape)`, () => {
      it('settings summary is sane', () => {
        expect(summary.teams.length).toBeGreaterThan(1);
        expect(summary.regularSeasonMatchupPeriods).toBeGreaterThan(0);
        expect(Object.keys(summary.matchupPeriods).length).toBeGreaterThanOrEqual(summary.regularSeasonMatchupPeriods);
      });

      for (const ts of stamps) {
        const live = load(join(dir, `${ts}.live.json`));
        const nflRaw = load(join(dir, `${ts}.nfl.json`));
        const nfl = parseScoreboard(nflRaw, new Date(ts.replace(/T(\d\d)-(\d\d)-(\d\d)-(\d+)Z/, 'T$1:$2:$3.$4Z')));
        const teamIds: string[] = live.schedule.flatMap((m: any) => [m.home?.teamId, m.away?.teamId]).filter((x: any) => x != null).map(String);

        it(`${ts}: every team's matchup parses, matches ESPN totals, passes the contract`, () => {
          for (const myTeamId of teamIds) {
            const m = parseEspnMatchup(live, summary, { myTeamId, scoringPeriodId: week, nfl });
            expect(MatchupSchema.safeParse(m).success, `team ${myTeamId}`).toBe(true);
            const rawSide = live.schedule.flatMap((x: any) => [x.home, x.away]).find((s: any) => String(s?.teamId) === myTeamId);
            expect(m.me.points).toBeCloseTo(rawSide.totalPointsLive ?? rawSide.totalPoints, 2);
            // Starter points sum to the team total (platform scoring, not recomputed).
            const sum = m.me.starters.reduce((a, s) => a + s.points, 0);
            expect(sum).toBeCloseTo(m.me.pointsThisWeek, 1);
            expect(m.me.startersLeft + m.me.startersPlaying + m.me.startersDone).toBe(m.me.starters.filter((s) => s.player).length);
            for (const s of m.me.starters) if (s.player) expect(s.player.nflTeam).toMatch(/^[A-Z]{2,3}$/);
          }
        });
      }

      it('CPU proxy: team-filtered payload parses well under budget (Node, not workerd)', () => {
        const live = load(join(dir, `${stamps[0]}.live.json`));
        const nfl = parseScoreboard(load(join(dir, `${stamps[0]}.nfl.json`)));
        const mine = live.schedule[0];
        const myTeamId = String(mine.home.teamId);
        // Simulate X-Fantasy-Filter filterTeamIds: one schedule entry.
        const text = JSON.stringify({ ...live, schedule: [mine] });
        let best = Infinity;
        for (let i = 0; i < 15; i++) {
          const t = performance.now();
          const m = parseEspnMatchup(JSON.parse(text), summary, { myTeamId, scoringPeriodId: week, nfl });
          JSON.stringify(m);
          best = Math.min(best, performance.now() - t);
        }
        console.log(`[cpu-proxy] ${alias} ${w}: ${(text.length / 1024).toFixed(0)} KB → parse+map+serialize best ${best.toFixed(2)} ms`);
        expect(best).toBeLessThan(5);
      });
    });
  }
}
