import { useEffect, useRef, useState } from 'react';

/** Re-render every `ms` (for "updated 12 s ago"). */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

/** Minimal hash router: "#/m/<leagueId>" → detail, anything else → overview. */
export function useHashRoute(): string {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return hash;
}

/** Values that may be missing (private mode, blocked storage): always fall back. */
export function useStoredState<T extends string>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(() => {
    try {
      return (localStorage.getItem(key) as T) ?? initial;
    } catch {
      return initial;
    }
  });
  const set = (nv: T) => {
    setV(nv);
    try {
      localStorage.setItem(key, nv);
    } catch {}
  };
  return [v, set];
}

/** Screen Wake Lock toggle; re-acquired when the app returns to the foreground. */
export function useWakeLock(): { supported: boolean; on: boolean; toggle: () => void } {
  const supported = typeof navigator !== 'undefined' && 'wakeLock' in navigator;
  const [on, setOn] = useState(false);
  const lock = useRef<WakeLockSentinel | null>(null);
  useEffect(() => {
    if (!on || !supported) return;
    let cancelled = false;
    const acquire = async () => {
      try {
        lock.current = await navigator.wakeLock.request('screen');
      } catch {
        if (!cancelled) setOn(false);
      }
    };
    acquire();
    const onVis = () => document.visibilityState === 'visible' && acquire();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      lock.current?.release().catch(() => {});
      lock.current = null;
    };
  }, [on, supported]);
  return { supported, on, toggle: () => setOn((x) => !x) };
}

/**
 * Returns 'me' | 'opp' | null for ~1.5 s after a score changes, so the card
 * can flash green (my points went up) or red (opponent's did).
 */
export function useScoreFlash(me: number | undefined, opp: number | undefined): 'me' | 'opp' | null {
  const prev = useRef<{ me?: number; opp?: number } | null>(null);
  const [flash, setFlash] = useState<'me' | 'opp' | null>(null);
  useEffect(() => {
    const p = prev.current;
    prev.current = { me, opp };
    if (!p) return;
    let f: 'me' | 'opp' | null = null;
    if (me !== undefined && p.me !== undefined && me > p.me) f = 'me';
    else if (opp !== undefined && p.opp !== undefined && opp > p.opp) f = 'opp';
    if (!f) return;
    setFlash(f);
    const t = setTimeout(() => setFlash(null), 1600);
    return () => clearTimeout(t);
  }, [me, opp]);
  return flash;
}

/**
 * The last change of a number, shown for `ms` (e.g. a "+6.1" badge that pops
 * when a score moves). `n` changes on every update so the animation restarts.
 */
export function useDelta(value: number | undefined, ms = 4000): { delta: number; n: number } | null {
  const prev = useRef<number | undefined>(undefined);
  const [d, setD] = useState<{ delta: number; n: number } | null>(null);
  useEffect(() => {
    const p = prev.current;
    prev.current = value;
    if (p === undefined || value === undefined) return;
    const delta = Math.round((value - p) * 100) / 100;
    if (Math.abs(delta) < 0.05) return;
    setD((x) => ({ delta, n: (x?.n ?? 0) + 1 }));
    const t = setTimeout(() => setD(null), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return d;
}

export type ThemeChoice = 'auto' | 'light' | 'dark';

/**
 * Light / dark / auto (follow the OS). Stored per device; index.html applies
 * it before first paint. Also keeps the browser/status-bar color in sync.
 */
export function useTheme(): [ThemeChoice, () => void] {
  const [theme, setTheme] = useStoredState<ThemeChoice>('theme', 'auto');
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'auto') delete root.dataset.theme;
    else root.dataset.theme = theme;
    const sync = () => {
      const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg || '#0e1116');
    };
    sync();
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    mq?.addEventListener?.('change', sync);
    return () => mq?.removeEventListener?.('change', sync);
  }, [theme]);
  const next: Record<ThemeChoice, ThemeChoice> = { auto: 'light', light: 'dark', dark: 'auto' };
  return [theme, () => setTheme(next[theme])];
}

/** Keep the large score layout usable when embedded browsers deny fullscreen. */
export function useTvMode() {
  const [active, setActive] = useState(() => document.fullscreenElement === document.documentElement);
  useEffect(() => {
    const sync = () => setActive(document.fullscreenElement === document.documentElement);
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !document.fullscreenElement) setActive(false);
    };
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('keydown', escape);
    };
  }, []);
  async function toggle() {
    if (document.fullscreenElement === document.documentElement) {
      try { await document.exitFullscreen(); }
      catch { /* The browser may decline to exit. */ }
      setActive(document.fullscreenElement === document.documentElement);
      return;
    }
    if (!active && document.fullscreenEnabled) {
      try {
        await document.documentElement.requestFullscreen();
        setActive(document.fullscreenElement === document.documentElement);
        return;
      } catch { /* Fall back to the windowed layout. */ }
    }
    setActive(!active);
  }
  return { active, toggle };
}
