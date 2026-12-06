// NFL team colours (from ESPN's public teams API) and logo locations.
// The logo images themselves are NOT committed: `scripts/fetch-logos.mjs`
// downloads them into web/public/logos/ at build time. The app serves those
// copies and falls back to ESPN's image server if one is missing.

/** abbreviation → [primary, alternate] hex colours. */
const COLORS: Record<string, [string, string]> = {
  ARI: ['#a40227', '#ffffff'], ATL: ['#a71930', '#000000'], BAL: ['#29126f', '#000000'], BUF: ['#00338d', '#d50a0a'],
  CAR: ['#0085ca', '#000000'], CHI: ['#0b1c3a', '#e64100'], CIN: ['#fb4f14', '#000000'], CLE: ['#472a08', '#ff3c00'],
  DAL: ['#002a5c', '#b0b7bc'], DEN: ['#0a2343', '#fc4c02'], DET: ['#0076b6', '#bbbbbb'], GB: ['#204e32', '#ffb612'],
  HOU: ['#021018', '#eb0028'], IND: ['#003b75', '#ffffff'], JAX: ['#007487', '#d7a22a'], KC: ['#e31837', '#ffb612'],
  LV: ['#000000', '#a5acaf'], LAC: ['#0080c6', '#ffc20e'], LAR: ['#003594', '#ffd100'], MIA: ['#008e97', '#fc4c02'],
  MIN: ['#4f2683', '#ffc62f'], NE: ['#002a5c', '#c60c30'], NO: ['#d3bc8d', '#000000'], NYG: ['#003c7f', '#c9243f'],
  NYJ: ['#115740', '#ffffff'], PHI: ['#06424d', '#000000'], PIT: ['#000000', '#ffb612'], SF: ['#aa0000', '#b3995d'],
  SEA: ['#002a5c', '#69be28'], TB: ['#bd1c36', '#3e3a35'], TEN: ['#4495d2', '#001532'], WSH: ['#5a1414', '#ffb612'],
};

/**
 * Logos that nearly vanish on the dark theme at 16px (navy, dark green or
 * purple with no bright element), picked by eye from a contact sheet of all 32.
 * They get a light backing in dark mode.
 */
const DARK_LOGOS = new Set(['BAL', 'DAL', 'HOU', 'IND', 'LAR', 'NE', 'NYG', 'NYJ', 'PHI', 'SEA']);

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

export interface NflTeam {
  abbr: string;
  primary: string;
  alternate: string;
  /** The colour to tint with: primary, unless it is near-black (then alternate). */
  accent: string;
  /** Needs a light backing on the dark theme. */
  darkLogo: boolean;
}

export function nflTeam(abbr: string | undefined): NflTeam | undefined {
  const key = abbr?.toUpperCase();
  const c = key ? COLORS[key] : undefined;
  if (!key || !c) return undefined;
  return { abbr: key, primary: c[0], alternate: c[1], accent: luminance(c[0]) < 0.03 ? c[1] : c[0], darkLogo: DARK_LOGOS.has(key) };
}

/** The copy bundled with the app (downloaded at build time). */
export const localLogo = (abbr: string) => `/logos/${abbr.toLowerCase()}.png`;
/** ESPN's image server, resized to 64px — used when the bundled copy is missing. */
export const espnLogo = (abbr: string) =>
  `https://a.espncdn.com/combiner/i?img=/i/teamlogos/nfl/500/${abbr.toLowerCase()}.png&h=64&w=64`;
