import { createContext, useContext, useMemo } from 'react';
import { useStoredState } from './hooks';
import type { LeagueCard } from './types';

const sections = { summary: 'Weekly summary', games: 'Game to watch', cards: 'Matchups' };
type Section = keyof typeof sections;
type Settings = { order: Section[]; compact: boolean; close: number; weights: Record<string, number> };
const defaults: Settings = { order: ['summary', 'games', 'cards'], compact: false, close: 5, weights: {} };
const choices = [1, 2, 3, 5, 7, 10, 15, 20];
const weights = [0.5, 1, 2, 3];

function parse(raw: string): Settings {
  try {
    const saved = JSON.parse(raw);
    const order = saved.order;
    return {
      order: Array.isArray(order) && order.length === defaults.order.length && defaults.order.every(k => order.includes(k))
        ? order : defaults.order,
      compact: saved.compact === true,
      close: choices.includes(saved.close) ? saved.close : defaults.close,
      weights: Object.fromEntries(Object.entries(saved.weights ?? {}).filter((entry): entry is [string, number] => typeof entry[1] === "number" && weights.includes(entry[1]))),
    };
  } catch { return defaults; }
}

export const Preferences = createContext(defaults);
export function usePreferences() {
  const [raw, save] = useStoredState<string>('dashboard-settings', '');
  const value = useMemo(() => parse(raw), [raw]);
  return { value, save: (changes: Partial<Settings>) => save(JSON.stringify({ ...value, ...changes })) };
}

export function Customize({ cards, save }: { cards: LeagueCard[]; save: (s: Partial<Settings>) => void }) {
  const prefs = useContext(Preferences);
  const move = (index: number, delta: number) => {
    const order = [...prefs.order];
    const target = index + delta;
    [order[index], order[target]] = [order[target], order[index]];
    save({ order });
  };
  return <details className="alerts customize">
    <summary>Customize dashboard</summary>
    <div className="grid">
      <div className="game-day-card">
        <b>Section order</b>
        {prefs.order.map((key, i) => <div key={key} className="metric">{sections[key]}
          <span>{[-1, 1].map(d => <button key={d} className="btn" onClick={() => move(i, d)}
            disabled={!prefs.order[i + d]} aria-label={`Move ${sections[key]} ${d < 0 ? 'up' : 'down'}`}>{d < 0 ? '↑' : '↓'}</button>)}</span>
        </div>)}
        <label><input type="checkbox" checked={prefs.compact} onChange={e => save({ compact: e.target.checked })} /> Compact cards</label>
        <label>Close game <select className="week-select" value={prefs.close} onChange={e => save({ close: Number(e.target.value) })}>
          {choices.map(n => <option key={n} value={n}>{n} pts</option>)}
        </select></label>
      </div>
      <div className="game-day-card">
        <b>League importance</b>
        <p className="muted">Applies to Game to watch and Most important in Rooting.</p>
        {cards.map(c => <label key={c.leagueId}>{c.leagueName} <select className="week-select" value={prefs.weights[c.leagueId] ?? 1}
          onChange={e => save({ weights: { ...prefs.weights, [c.leagueId]: Number(e.target.value) } })}>
          {weights.map(n => <option key={n} value={n}>{n}×</option>)}
        </select></label>)}
        <button className="btn" onClick={() => save(defaults)}>Restore dashboard defaults</button>
      </div>
    </div>
  </details>;
}
