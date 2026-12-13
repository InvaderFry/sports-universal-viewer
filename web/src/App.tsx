import { Customize, Preferences, usePreferences } from './preferences';
import { Season } from './views/Season';
import { Alerts } from './components/Alerts';
import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { fetchDashboard, LoginRequired, relogin, SetupNeeded } from './api';
import { useTvMode, useHashRoute, useNow, useStoredState, useTheme, useWakeLock, type ThemeChoice } from './hooks';
import { groupFeed } from '../../worker/src/feed';
import { Overview } from './views/Overview';
import { sortCards, type SortKey } from './sort';
import { MatchupView } from './views/Matchup';
import { RootingView } from './views/Rooting';
import { PlaysView } from './views/Plays';
import { ToWin } from './views/ToWin';
import { Recap } from './views/Recap';

// `?simulate=<leagueId>:<error|never|auth|hang>` forces failure states (Phase 1 exit test 4).
const SIMULATE = new URLSearchParams(window.location.search).get('simulate') ?? undefined;

type View = 'season' | 'overview' | 'detail' | 'rooting' | 'plays' | 'to-win' | 'recap';

const THEME_UI: Record<ThemeChoice, { icon: string; label: string }> = {
  auto: { icon: '◐', label: 'Auto' },
  light: { icon: '☼', label: 'Light' },
  dark: { icon: '☾', label: 'Dark' },
};

const replayClock = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' }) + ' ET';

export function App() {
  const prefs = usePreferences();
  const now = useNow();
  const hash = useHashRoute();
  const [sort, setSort] = useStoredState<SortKey>('sort', 'margin');
  const wake = useWakeLock();
  const tv = useTvMode();
  const [theme, cycleTheme] = useTheme();
  /** undefined = the current week (live); a number = a past week. */
  const [week, setWeek] = useState<number | undefined>(undefined);
  const [currentWeek, setCurrentWeek] = useState<number | null>(null);

  const q = useQuery({
    queryKey: ['dashboard', SIMULATE, week],
    queryFn: () => fetchDashboard({ simulate: SIMULATE, week }),
    // Poll when the server says to (plan §3.4); pauses while hidden, refetches on return.
    refetchInterval: (query) => {
      const d = query.state.data;
      if (query.state.error instanceof LoginRequired || query.state.error instanceof SetupNeeded) return false;
      if (!d) return 30_000;
      // Replay mode (`pnpm dev:replay`) may run recorded time at 10× or more.
      return Math.max(d.replayMode || d.replay ? 2_000 : 15_000, Date.parse(d.nextPollAt) - Date.now());
    },
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    staleTime: 10_000,
    placeholderData: keepPreviousData,
    retry: (n, err) => !(err instanceof LoginRequired) && !(err instanceof SetupNeeded) && n < 1,
  });

  useEffect(() => {
    if (week === undefined && !q.isPlaceholderData && q.data?.nflWeek) setCurrentWeek(q.data.nflWeek);
  }, [week, q.isPlaceholderData, q.data?.nflWeek]);

  const cards = useMemo(() => q.data?.leagues.map((card) => q.isError ? { ...card, stale: true } : card) ?? [], [q.data?.leagues, q.isError]);
  const isReplay = Boolean(q.data?.replayMode || q.data?.replay);
  const playTime = q.data?.replay ? Date.parse(q.data.replay.virtualTime) : now;
  const feed = q.data?.feed ?? [];
  const plays = useMemo(() => groupFeed(feed), [feed]);
  const [pinList, setPinList] = useStoredState<string>('pinned-leagues', '');
  const pinned = new Set(pinList.split(',').filter(Boolean));
  const togglePin = (id: string) => {
    const next = new Set(pinned);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPinList([...next].join(','));
  };
  const ordered = sortCards(cards, sort, pinned);
  const detailId = hash.startsWith('#/m/') ? decodeURIComponent(hash.slice(4)) : null;
  const detailIdx = detailId ? ordered.findIndex((c) => c.leagueId === detailId) : -1;
  const open = (id: string) => (window.location.hash = `#/m/${encodeURIComponent(id)}`);
  const back = () => (window.location.hash = '');
  const view: View = hash === '#/season' ? 'season' : hash === '#/rooting' ? 'rooting' : hash === '#/plays' ? 'plays'
    : hash === '#/to-win' ? 'to-win' : hash === '#/recap' ? 'recap' : detailIdx >= 0 ? 'detail' : 'overview';
  const pastWeek = week !== undefined;
  const alertWeek = q.data?.nflWeek || currentWeek;
  const shownWeek = week ?? (q.isPlaceholderData ? currentWeek : q.data?.nflWeek) ?? currentWeek;
  const weeks = currentWeek ? Array.from({ length: currentWeek }, (_, i) => currentWeek - i) : [];

  const sortControl = (
    <label className="sort">
      <span className="muted">Sort</span>
      <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="Sort matchups">
        <option value="margin">Closest now</option>
        <option value="projected">Closest projected</option>
        <option value="league">League order</option>
      </select>
    </label>
  );

  const tab = (v: View, href: string, label: string) => (
    <a href={href} className={`tab ${view === v ? 'tab-on' : ''}`} aria-current={view === v ? 'page' : undefined}>
      {label}
    </a>
  );

  return (
    <Preferences.Provider value={prefs.value}>
    <div className={tv.active ? "app tv" : "app"}>
      <header className="top">
        <div className="brand">
          <span className="hide-sm">Fantasy Hub </span>
          {weeks.length > 0 ? (
            <select
              className="week-select"
              value={week ?? ''}
              onChange={(e) => setWeek(e.target.value === '' || Number(e.target.value) === currentWeek ? undefined : Number(e.target.value))}
              aria-label="Week"
            >
              {weeks.map((w) => (
                <option key={w} value={w === currentWeek ? '' : w}>
                  Week {w}
                </option>
              ))}
            </select>
          ) : shownWeek ? (
            <span className="week">Week {shownWeek}</span>
          ) : null}
        </div>
        <div className="controls">
          <button className="btn tv-toggle" aria-label="TV mode" aria-pressed={tv.active} onClick={tv.toggle}>
            {tv.active ? "Exit TV" : "TV"}
          </button>
          {wake.supported && (
            <button className={`btn ${wake.on ? 'btn-on' : ''}`} onClick={wake.toggle} aria-pressed={wake.on} title="Keep the screen on" aria-label="Keep the screen on">
              <span aria-hidden="true">☕︎</span>
              <span className="hide-sm"> {wake.on ? 'Screen stays on' : 'Keep screen on'}</span>
            </button>
          )}
          <button
            className="btn"
            onClick={cycleTheme}
            title={`Theme: ${THEME_UI[theme].label}${theme === 'auto' ? ' (follows your device)' : ''}. Tap to change.`}
            aria-label={`Theme: ${THEME_UI[theme].label}. Tap to change.`}
          >
            <span aria-hidden="true">{THEME_UI[theme].icon}</span>
            <span className="hide-sm"> {THEME_UI[theme].label}</span>
          </button>
          <button className="btn" onClick={() => q.refetch()} disabled={q.isFetching} aria-label="Refresh now">
            {q.isFetching ? '…' : '↻'}
          </button>
        </div>
      </header>

      {view !== 'detail' && (
        <nav className="tabs" aria-label="Views">
          {tab('overview', '#', 'Matchups')}
          {tab('plays', '#/plays', 'Plays')}
          {tab('rooting', '#/rooting', 'Rooting')}
          {tab('to-win', '#/to-win', 'To Win')}
          {tab('recap', '#/recap', 'Recap')}
          {tab('season', '#/season', 'Season')}
          {view === 'overview' && <div className="tabs-end hide-sm">{sortControl}</div>}
        </nav>
      )}

      {view === 'overview' && <div className="sort-row show-sm">{sortControl}</div>}

      {pastWeek && (
        <div className="banner banner-info">
          Viewing week {week}.{' '}
          <button className="btn" onClick={() => setWeek(undefined)}>
            Back to this week
          </button>
        </div>
      )}
      {SIMULATE && <div className="banner banner-warn">Test mode: simulating {SIMULATE}</div>}
      {isReplay && !q.data?.replay && (
        <div className="banner banner-warn" role="status">Replay · Clock unavailable. Retrying on the next refresh.</div>
      )}
      {q.data?.replay && (
        <div className="banner banner-warn" role="status">
          Replay: week {q.data.replay.week} at {replayClock(q.data.replay.virtualTime)}
          {q.data.replay.playing ? ` · ${q.data.replay.speed}×` : ' · paused'}
        </div>
      )}
      {q.data?.globalError === 'auth' && (
        <div className="banner banner-bad">ESPN login expired. Update the ESPN_S2 / ESPN_SWID secrets in Cloudflare.</div>
      )}
      {q.error instanceof LoginRequired && (
        <div className="banner banner-bad">
          Your session ended. <button className="btn" onClick={relogin}>Log in again</button>
        </div>
      )}
      {q.error instanceof SetupNeeded && (
        <div className="banner banner-warn">
          Setup isn't finished: {q.error.detail || 'a setting is missing'}. See "Part 7" of the setup guide (docs/SETUP-GUIDE.md), then reopen the app.
        </div>
      )}
      {q.error && !(q.error instanceof LoginRequired) && !(q.error instanceof SetupNeeded) && (
        <div className="banner banner-warn">Can't reach the server ({String((q.error as Error).message)}). Showing the last data, retrying.</div>
      )}

      {!pastWeek && !SIMULATE && !q.isPlaceholderData && !isReplay && alertWeek ? (
        <Alerts key={alertWeek} cards={cards} week={alertWeek} />
      ) : null}

      {view === 'overview' && <Customize cards={cards} save={prefs.save} />}
      <main aria-busy={q.isPending || q.isPlaceholderData}>
        {q.isPending || q.isPlaceholderData ? (
          <div className="grid" role="status" aria-label="Loading matchups">
            {[0, 1, 2].map((i) => (
              <div key={i} className="card skeleton" />
            ))}
          </div>
        ) : view === 'season' && (!shownWeek || !cards.length) ? (
          <section className="insights">
            <h1 className="view-title">Season</h1>
            <p className="muted">Season history needs a scoring week and at least one league.</p>
          </section>
        ) : view === 'season' && shownWeek ? (
          <Season replay={isReplay} cards={cards} week={shownWeek} simulate={SIMULATE} close={prefs.value.close} open={w => {
            setWeek(w === currentWeek ? undefined : w);
            window.location.hash = '#/recap';
          }} />
        ) : view === 'rooting' ? (
          <RootingView cards={cards} week={week} currentWeek={shownWeek ?? undefined} />
        ) : view === 'plays' ? (
          <PlaysView feed={feed} now={playTime} pastWeek={pastWeek} currentWeek={shownWeek ?? undefined} />
        ) : view === 'to-win' ? (
          <ToWin cards={cards} week={week} currentWeek={shownWeek ?? undefined} />
        ) : view === 'recap' ? (
          <Recap cards={cards} recaps={q.data?.recaps} week={week} currentWeek={shownWeek ?? undefined} />
        ) : view === 'detail' ? (
          <MatchupView
            key={`${ordered[detailIdx].leagueId}:${ordered[detailIdx].matchup?.scoringPeriodId ?? ''}`}
            card={ordered[detailIdx]}
            pinned={pinned.has(ordered[detailIdx].leagueId)}
            onPin={() => togglePin(ordered[detailIdx].leagueId)}
            now={now}
            week={shownWeek ?? undefined}
            onBack={back}
            onPrev={detailIdx > 0 ? () => open(ordered[detailIdx - 1].leagueId) : undefined}
            onNext={detailIdx < ordered.length - 1 ? () => open(ordered[detailIdx + 1].leagueId) : undefined}
          />
        ) : (
          <Overview cards={ordered} playTime={playTime} now={now} pinned={pinned} onOpen={open} plays={pastWeek ? [] : plays} week={shownWeek ?? undefined} />
        )}
      </main>
    </div>
    </Preferences.Provider>
  );
}
