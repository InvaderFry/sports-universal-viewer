// SYNTHETIC ESPN-shaped responses for unit tests, written from the known API
// shape (cwendt94/espn-api). Not a recording. Replace/augment with sanitized
// real fixtures from `pnpm record:espn` + `pnpm sanitize:fixtures` in Phase 0.

export const SWID = '{AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE}';

export function syntheticSettings(opts: { twoWeekPlayoffs?: boolean } = {}) {
  const matchupPeriods: Record<string, number[]> = {};
  for (let i = 1; i <= 14; i++) matchupPeriods[String(i)] = [i];
  if (opts.twoWeekPlayoffs) {
    matchupPeriods['15'] = [15, 16];
    matchupPeriods['16'] = [17];
  } else {
    matchupPeriods['15'] = [15];
    matchupPeriods['16'] = [16];
    matchupPeriods['17'] = [17];
  }
  return {
    id: 100001,
    seasonId: 2026,
    scoringPeriodId: 12,
    status: { currentMatchupPeriod: 12, latestScoringPeriod: 12 },
    settings: {
      name: 'Synthetic League',
      scheduleSettings: {
        matchupPeriodCount: 14,
        matchupPeriodLength: 1,
        playoffMatchupPeriodLength: opts.twoWeekPlayoffs ? 2 : 1,
        playoffTeamCount: 4,
        matchupPeriods,
      },
      scoringSettings: { scoringItems: [{ statId: 53, points: 0.5 }] },
    },
    teams: [
      { id: 1, name: 'Alpha', abbrev: 'ALP', owners: [SWID], primaryOwner: SWID },
      { id: 2, location: 'Beta', nickname: 'Bots', abbrev: 'BET', owners: ['{11111111-2222-4333-8444-555555555555}'] },
      { id: 3, name: 'Gamma', owners: [] },
      { id: 4, name: 'Delta', owners: [] },
    ],
    members: [{ id: SWID, displayName: 'me_owner' }, { id: '{11111111-2222-4333-8444-555555555555}', displayName: 'rival' }],
  };
}

let pid = 1000;
function entry(slotId: number, posId: number, proTeamId: number, week: number, actual: number, proj: number, name?: string) {
  const id = pid++;
  return {
    playerId: id,
    lineupSlotId: slotId,
    playerPoolEntry: {
      id,
      appliedStatTotal: actual,
      player: {
        id,
        fullName: name ?? `Player ${id}`,
        defaultPositionId: posId,
        proTeamId,
        injuryStatus: 'ACTIVE',
        stats: [
          { seasonId: 2026, scoringPeriodId: week, statSourceId: 0, statSplitTypeId: 1, appliedTotal: actual },
          { seasonId: 2026, scoringPeriodId: week, statSourceId: 1, statSplitTypeId: 1, appliedTotal: proj },
          { seasonId: 2026, scoringPeriodId: 0, statSourceId: 1, statSplitTypeId: 0, appliedTotal: 999 }, // season projection: must be ignored
        ],
      },
    },
  };
}

/**
 * Week-12 NFL fixture states by proTeamId: 4 CIN in (Q4, poss), 18 NO in,
 * 15 MIA in (RZ, poss), 24 LAC pre, 25 SF pre, 2 BUF post, 12 KC post.
 */
export function syntheticLive(week = 12, mp = 12, opts: { prior?: { me: number; opp: number }; bye?: boolean } = {}) {
  pid = 1000;
  const meEntries = [
    entry(0, 1, 4, week, 18.5, 20, 'Me QB'), // QB CIN in
    entry(2, 2, 18, week, 7.1, 12), // RB NO in
    entry(4, 3, 24, week, 0, 14), // WR LAC pre
    entry(6, 4, 2, week, 9.2, 8), // TE BUF post
    entry(23, 3, 15, week, 11, 10), // FLEX MIA in
    entry(17, 5, 25, week, 0, 8), // K SF pre
    entry(16, 16, 12, week, 6, 7), // DST KC post
    entry(20, 2, 24, week, 0, 9), // BE
    entry(21, 3, 0, week, 0, 0), // IR
  ];
  const oppEntries = [
    entry(0, 1, 2, week, 22, 19), // post
    entry(2, 2, 15, week, 4, 11), // in
    entry(4, 3, 25, week, 0, 13), // pre
    entry(6, 4, 24, week, 0, 7), // pre
    entry(23, 2, 4, week, 3, 9), // in
    entry(17, 5, 12, week, 8, 8), // post
    entry(16, 16, 18, week, 1, 6), // in
  ];
  const sum = (es: any[]) => Math.round(es.filter((e) => e.lineupSlotId !== 20 && e.lineupSlotId !== 21).reduce((a, e) => a + e.playerPoolEntry.appliedStatTotal, 0) * 100) / 100;
  const side = (teamId: number, es: any[], prior?: number) => ({
    teamId,
    totalPoints: sum(es) + (prior ?? 0),
    totalPointsLive: sum(es) + (prior ?? 0),
    totalProjectedPointsLive: 101.5,
    ...(prior !== undefined ? { pointsByScoringPeriod: { [String(week - 1)]: prior, [String(week)]: sum(es) } } : {}),
    rosterForCurrentScoringPeriod: { appliedStatTotal: sum(es), entries: es },
  });
  return {
    id: 100001,
    scoringPeriodId: week,
    schedule: [
      { id: 50, matchupPeriodId: mp, playoffTierType: mp > 14 ? 'WINNERS_BRACKET' : 'NONE', home: side(3, []), away: side(4, []) },
      {
        id: 51,
        matchupPeriodId: mp,
        playoffTierType: mp > 14 ? 'WINNERS_BRACKET' : 'NONE',
        home: side(2, oppEntries, opts.prior?.opp),
        ...(opts.bye ? {} : { away: side(1, meEntries, opts.prior?.me) }),
      },
      // a different matchup period that the filter would normally exclude
      { id: 1, matchupPeriodId: 1, home: side(1, []), away: side(2, []) },
    ].map((m) => (opts.bye && m.id === 51 ? { ...m, home: side(1, meEntries) } : m)),
  };
}
