import { forecast } from './forecast';
import type { LeagueCard } from './types';

self.onmessage = (event: MessageEvent<LeagueCard[]>) => {
  self.postMessage(event.data.map(forecast));
};
