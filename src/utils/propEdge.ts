/**
 * Our number next to the market's.
 *
 * A Kalshi price is already a probability. What it is missing is anything to
 * compare it with, and a prop screen that only repeats the market is a worse
 * version of Kalshi. So each market is given the chance the same player's own
 * season says, and the gap between the two is the only interesting column.
 *
 * Be straight about the basis. This is a season average and a spread, not a
 * simulation: it knows nothing about the opponent, the minutes he is likely to
 * play, who else is out, or whether he is on a back-to-back. A market knows all
 * of that. So a disagreement is a question worth asking rather than an edge
 * worth taking, and the screen says as much.
 */

/**
 * Game-to-game spread as a share of the average, for the stats the exchange
 * prices. Counting stats that live in single figures are not described well by
 * a share of the mean at all, which is what `COUNTING` is for.
 */
const SPREAD: Record<string, number> = {
  points: 0.35,
  rebounds: 0.45,
  assists: 0.45,
  threes: 0.60,
  saves: 0.30,
  'passing yards': 0.28,
  'passing touchdowns': 0.55,
  'rushing yards': 0.42,
  'receiving yards': 0.48,
  receptions: 0.35,
  touchdowns: 0.80,
  goals: 1.00,
  strikeouts: 0.40,
  hits: 0.70,
  'home runs': 1.20,
  'runs batted in': 0.90,
};

/**
 * Stats that are counts of rare events. A normal curve around a mean of 0.4
 * goals puts real probability below zero and badly misprices the common case —
 * "will he score at all" — so these are summed as Poisson instead, the same
 * split the live win probability makes between sports.
 */
const COUNTING = new Set(['goals', 'touchdowns', 'home runs', 'passing touchdowns', 'threes', 'assists', 'rebounds', 'receptions', 'runs batted in']);

/** Φ, via Abramowitz & Stegun 7.1.26. */
function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z >= 0 ? 1 - p : p;
}

/** P(X >= k) for a Poisson mean, summed rather than approximated. */
function poissonAtLeast(mean: number, k: number): number {
  if (k <= 0) return 1;
  let term = Math.exp(-mean);
  let below = term;
  for (let i = 1; i < k; i += 1) {
    term = (term * mean) / i;
    below += term;
  }
  return Math.max(0, Math.min(1, 1 - below));
}

/**
 * The chance this player goes over this line, from his season average.
 *
 * Returns null rather than a number when there is nothing to go on: no average,
 * no line, or a stat whose spread nobody has written down. A made-up number
 * here would sit on screen next to a real market price looking equally solid.
 */
export function overProbability(average: number | null | undefined, line: number | null | undefined, stat: string): number | null {
  if (average == null || !Number.isFinite(average) || average < 0) return null;
  if (line == null || !Number.isFinite(line)) return null;
  const spread = SPREAD[stat];
  if (spread == null) return null;

  if (COUNTING.has(stat) && average < 6) {
    // A line of 19.5 means 20 or more; the exchange's floor_strike is always
    // the half-point below the whole number it is asking about.
    return Math.round(poissonAtLeast(average, Math.ceil(line)) * 1000) / 1000;
  }
  const sd = Math.max(0.5, average * spread);
  return Math.round(normalCdf((average - line) / sd) * 1000) / 1000;
}

/**
 * Match a market's player to a roster's.
 *
 * The exchange writes "Brayden Burries"; a roster may write "Brayden Burries
 * Jr." or use an accent. Punctuation, accents, suffixes and case all go, which
 * is enough to join the two without pretending to resolve genuinely different
 * people with the same name — those stay unmatched rather than guessed at.
 */
export function nameKey(name: string): string {
  return String(name ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv|v)\b\.?/g, '')
    .replace(/[^a-z ]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The per-game average for a stat, read off a roster's own labels. */
const LABELS: Record<string, string[]> = {
  points: ['PPG', 'PTS'],
  rebounds: ['RPG', 'REB'],
  assists: ['APG', 'AST', 'A'],
  threes: ['3PM', '3PG'],
  goals: ['G', 'GPG'],
  saves: ['SV', 'SVPG'],
  'passing yards': ['PYDS', 'PASS YDS', 'YDS'],
  'receiving yards': ['RECYDS', 'REC YDS'],
  receptions: ['REC'],
  strikeouts: ['K', 'SO'],
};

export interface StatEntry { label: string; value: string }

/**
 * Per-game average for a stat from a roster's stat line, or null.
 *
 * A roster prints totals for some sports and per-game for others, and this only
 * reads the per-game ones. Dividing a total by a games count that is not there
 * would invent an average, and an invented average is exactly what the null
 * above exists to avoid.
 */
export function averageFor(stats: StatEntry[] | null | undefined, stat: string): number | null {
  const want = LABELS[stat];
  if (!want || !stats?.length) return null;
  for (const label of want) {
    const hit = stats.find((s) => String(s.label ?? '').toUpperCase() === label);
    if (!hit) continue;
    const n = Number(String(hit.value ?? '').replace(/[^0-9.]/g, ''));
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/* -------------------------------------------------------------------------- */

/** The per-game stat keys a football game log uses, by the stat's name here. */
const GAME_KEYS: Record<string, string[]> = {
  'passing yards': ['passYds'],
  'passing touchdowns': ['passTd'],
  'rushing yards': ['rushYds'],
  'receiving yards': ['recYds'],
  receptions: ['rec'],
  // Any touchdown he scores himself. Passing ones are somebody else's.
  touchdowns: ['rushTd', 'recTd'],
};

export interface GameLogEntry { stats?: Record<string, number> | null }

export interface Observed { mean: number; sd: number; games: number }

/**
 * A player's own average and spread, from his own games.
 *
 * Better than the table above wherever a game log exists, because the table is
 * one number for every player at a position and a game log is this player. A
 * back who carries twenty times a game and one who spells him have wildly
 * different spreads and the table cannot tell them apart.
 *
 * A game he did not record the stat in still counts as a zero: dropping those
 * would average only his good days and turn every line into a lock.
 */
export function fromGameLog(games: GameLogEntry[] | null | undefined, stat: string): Observed | null {
  const keys = GAME_KEYS[stat];
  if (!keys || !games?.length) return null;
  const values = games.map((g) => keys.reduce((a, k) => a + (Number(g?.stats?.[k]) || 0), 0));
  if (!values.length) return null;
  const mean = values.reduce((a, v) => a + v, 0) / values.length;
  const variance = values.reduce((a, v) => a + (v - mean) ** 2, 0) / values.length;
  return { mean, sd: Math.sqrt(variance), games: values.length };
}

/** Below this many games his own spread is noise and the table is steadier. */
const ENOUGH_GAMES = 4;

/**
 * The chance he goes over, preferring his own spread to the table when he has
 * played enough for it to mean anything.
 */
export function overProbabilityObserved(o: Observed | null, line: number | null | undefined, stat: string): number | null {
  if (!o || line == null || !Number.isFinite(line)) return null;
  if (o.games < ENOUGH_GAMES) return overProbability(o.mean, line, stat);
  // A spread of zero is a player who has done exactly the same thing every
  // week, which is a small sample talking rather than a certainty.
  const sd = Math.max(o.sd, Math.max(0.5, o.mean * 0.15));
  return Math.round(normalCdf((o.mean - line) / sd) * 1000) / 1000;
}
