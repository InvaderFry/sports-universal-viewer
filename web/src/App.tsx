import { useQuery } from '@tanstack/react-query';
import { fetchDashboard, LoginRequired, relogin } from './api';
import { useHashRoute, useNow, useStoredState, useWakeLock } from './hooks';
import { Overview, sortCards, type SortKey } from './views/Overview';
import { MatchupView } from './views/Matchup';
import { RootingView } from './views/Rooting';

// `?simulate=<leagueId>:<error|never|auth|hang>` forces failure states (Phase 1 exit test 4).
const SIMULATE = new URLSearchParams(window.location.search).get('simulate') ?? undefined;

export function App() {
  const now = useNow();
  const hash = useHashRoute();
  const [sort, setSort] = useStoredState<SortKey>('sort', 'margin');
  const wake = useWakeLock();

  const q = useQuery({
    queryKey: ['dashboard', SIMULATE],
    queryFn: () => fetchDashboard(SIMULATE),
    // Poll when the server says to (plan §3.4); pauses while hidden, refetches on return.
    refetchInterval: (query) => {
      const d = query.state.data;
      if (query.state.error instanceof LoginRequired) return false;
      if (!d) return 30_000;
      return Math.max(15_000, Date.parse(d.nextPollAt) - Date.now());
    },
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    staleTime: 10_000,
    retry: (n, err) => !(err instanceof LoginRequired) && n < 1,
  });

  const cards = q.data?.leagues ?? [];
  const ordered = sortCards(cards, sort);
  const detailId = hash.startsWith('#/m/') ? decodeURIComponent(hash.slice(4)) : null;
  const detailIdx = detailId ? ordered.findIndex((c) => c.leagueId === detailId) : -1;
  const open = (id: string) => (window.location.hash = `#/m/${encodeURIComponent(id)}`);
  const back = () => (window.location.hash = '');
  const view: 'overview' | 'detail' | 'rooting' = hash === '#/rooting' ? 'rooting' : detailIdx >= 0 ? 'detail' : 'overview';

  return (
    <div className="app">
      <header className="top">
        <div className="brand">
          <span className="hide-sm">Fantasy Hub <span className="week">· </span></span>
          {q.data?.nflWeek ? <span className="week">Week {q.data.nflWeek}</span> : null}
        </div>
        <div className="controls">
          {view === 'overview' && (
            <label className="sort">
              <span className="muted hide-sm">Sort</span>
              <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)}>
                <option value="margin">Closest now</option>
                <option value="projected">Closest projected</option>
                <option value="league">League order</option>
              </select>
            </label>
          )}
          {wake.supported && (
            <button className={`btn ${wake.on ? 'btn-on' : ''}`} onClick={wake.toggle} aria-pressed={wake.on} title="Keep the screen on" aria-label="Keep the screen on">
              <span aria-hidden="true">☀︎</span>
              <span className="hide-sm"> {wake.on ? 'Screen stays on' : 'Keep screen on'}</span>
            </button>
          )}
          <button className="btn" onClick={() => q.refetch()} disabled={q.isFetching} aria-label="Refresh now">
            {q.isFetching ? '…' : '↻'}
          </button>
        </div>
      </header>

      {view !== 'detail' && (
        <nav className="tabs" aria-label="Views">
          <a href="#" className={`tab ${view === 'overview' ? 'tab-on' : ''}`} aria-current={view === 'overview' ? 'page' : undefined}>Matchups</a>
          <a href="#/rooting" className={`tab ${view === 'rooting' ? 'tab-on' : ''}`} aria-current={view === 'rooting' ? 'page' : undefined}>Rooting</a>
        </nav>
      )}

      {SIMULATE && <div className="banner banner-warn">Test mode: simulating {SIMULATE}</div>}
      {q.data?.globalError === 'auth' && (
        <div className="banner banner-bad">ESPN login expired. Update the ESPN_S2 / ESPN_SWID secrets in Cloudflare.</div>
      )}
      {q.error instanceof LoginRequired && (
        <div className="banner banner-bad">
          Your session ended. <button className="btn" onClick={relogin}>Log in again</button>
        </div>
      )}
      {q.error && !(q.error instanceof LoginRequired) && (
        <div className="banner banner-warn">Can't reach the server ({String((q.error as Error).message)}). Showing the last data, retrying.</div>
      )}

      <main>
        {q.isPending ? (
          <div className="grid">
            {[0, 1, 2].map((i) => (
              <div key={i} className="card skeleton" />
            ))}
          </div>
        ) : view === 'rooting' ? (
          <RootingView cards={cards} />
        ) : view === 'detail' ? (
          <MatchupView
            card={ordered[detailIdx]}
            now={now}
            onBack={back}
            onPrev={detailIdx > 0 ? () => open(ordered[detailIdx - 1].leagueId) : undefined}
            onNext={detailIdx < ordered.length - 1 ? () => open(ordered[detailIdx + 1].leagueId) : undefined}
          />
        ) : (
          <Overview cards={cards} now={now} sort={sort} onOpen={open} />
        )}
      </main>
    </div>
  );
}
