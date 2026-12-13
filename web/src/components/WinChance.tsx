import { forecast } from '../forecast';
import type { LeagueCard } from '../types';

export function WinChance({ card }: { card: LeagueCard }) {
  const estimate = forecast(card);
  if (!estimate) return null;
  const percent = Math.round(estimate.win * 100);
  return (
    <div className="win-chance">
      <span>Est. win chance <b>{percent === 0 ? '<1' : percent === 100 ? '>99' : percent}%</b></span>
      <span className="chance-track" aria-hidden="true"><span style={{ width: percent + '%' }} /></span>
    </div>
  );
}
