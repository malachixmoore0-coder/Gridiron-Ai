/**
 * Player props, from an exchange rather than a sportsbook.
 *
 * DraftKings and Underdog do not publish their odds for anyone to read. Their
 * prices are licensed commercially and scraping them breaks their terms and
 * breaks constantly, so neither is here and no amount of wanting them changes
 * that. Kalshi is a regulated exchange with a public, documented read API that
 * needs no key, and it lists genuine player markets — points, rebounds,
 * assists, passing yards, strikeouts, saves — priced by people with money on
 * them.
 *
 * What that buys is the thing this product is actually for. The app already
 * projects a player's line from what he has done; a Kalshi market is a second
 * opinion with a price attached, which turns a projection into a comparison.
 *
 * A market's yes price is a probability already: a contract paying a dollar
 * trading at sixteen cents is the market saying sixteen per cent. The mid of
 * bid and ask is used rather than the last trade, because a thin market's last
 * trade can be hours old while its quotes are current.
 */
import { fetchJson } from '../lib/fetch';

const API = 'https://api.elections.kalshi.com/trade-api/v2';

/** Kalshi ticker prefix to the league slug this feed already uses. */
const LEAGUES: Record<string, string> = {
  NBA: 'nba', WNBA: 'wnba', NHL: 'nhl', MLB: 'mlb',
  NCAAMB: 'mbb', NCAAWB: 'wbb', NFL: 'nfl', NCAAF: 'cfb',
};

/**
 * Ticker suffix to the stat in words. Longest first, because PASSYDS and
 * PASSTDS both start with PASS and REC is a prefix of RECYDS — matching the
 * short one first would file receiving yards as receptions.
 */
const STATS: [string, string][] = [
  ['PASSYDS', 'passing yards'], ['PASSTDS', 'passing touchdowns'],
  ['RUSHYDS', 'rushing yards'], ['RUSHTDS', 'rushing touchdowns'],
  ['RECYDS', 'receiving yards'], ['SAVES', 'saves'], ['SAVE', 'saves'],
  ['STEAL', 'steals'], ['BLOCK', 'blocks'], ['THREE', 'threes'], ['3PT', 'threes'],
  ['GOAL', 'goals'], ['ASSIST', 'assists'], ['REBOUND', 'rebounds'],
  ['STRIKEOUT', 'strikeouts'], ['HR', 'home runs'], ['RBI', 'runs batted in'],
  ['HITS', 'hits'], ['REC', 'receptions'], ['PTS', 'points'], ['REB', 'rebounds'],
  ['AST', 'assists'], ['TD', 'touchdowns'], ['SO', 'strikeouts'],
];

export interface PropMarket {
  ticker: string;
  eventTicker: string;
  league: string;
  stat: string;
  /** The player, as the market names him. */
  player: string;
  /** The number the market is over, when it carries one. */
  line: number | null;
  /** The market's probability that it goes over, 0 to 1. */
  prob: number | null;
  closeTime: string | null;
  title: string;
}

/** A price as Kalshi sends it: a decimal string of dollars, or nothing. */
const money = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && n > 0 && n < 1 ? n : null;
};

/**
 * The mid of the quotes. One side alone is still information — a market with
 * only a bid says at least that much — but a market with neither is unpriced
 * and gets no number rather than a made-up one.
 */
export function midProb(bid: unknown, ask: unknown): number | null {
  const b = money(bid), a = money(ask);
  if (b != null && a != null) return Math.round(((b + a) / 2) * 1000) / 1000;
  return b ?? a;
}

/** Split a series ticker such as KXNBAPTS into its league and its stat. */
export function readSeries(seriesTicker: string): { league: string; stat: string } | null {
  const body = String(seriesTicker || '').toUpperCase().replace(/^KX/, '');
  // Longest league prefix first, so NCAAMB is not read as NCAA.
  const league = Object.keys(LEAGUES).sort((a, b) => b.length - a.length).find((k) => body.startsWith(k));
  if (!league) return null;
  const rest = body.slice(league.length);
  const stat = STATS.find(([k]) => rest.startsWith(k));
  if (!stat) return null;
  // Anything after the stat is a variant — H2H, PRECISE, PROT, RECORD — and is
  // a different question from "will he go over this number". Left out on
  // purpose rather than filed as the plain prop and quietly mixed in with it.
  if (rest.slice(stat[0].length).length > 0) return null;
  return { league: LEAGUES[league], stat: stat[1] };
}

/** The player's name, taken from the market's own words. */
export function readPlayer(m: { yes_sub_title?: unknown; title?: unknown }): string {
  const sub = String(m.yes_sub_title ?? '').trim();
  const t = String(m.title ?? '').trim();
  const source = sub || t;
  const cut = source.indexOf(':');
  return (cut > 0 ? source.slice(0, cut) : source).trim();
}

export function parseMarket(m: Record<string, unknown>, seriesTicker: string): PropMarket | null {
  const series = readSeries(seriesTicker);
  if (!series) return null;
  // Only markets still open to trade: a settled one's price is its result.
  if (String(m.status ?? '') !== 'active') return null;
  // "greater" is the over. Kalshi prints other strike types and reading them as
  // an over would invert the side on every one of them.
  if (String(m.strike_type ?? '') !== 'greater') return null;
  const player = readPlayer(m as never);
  if (!player) return null;
  const floor = typeof m.floor_strike === 'number' ? m.floor_strike : null;
  return {
    ticker: String(m.ticker ?? ''),
    eventTicker: String(m.event_ticker ?? ''),
    league: series.league,
    stat: series.stat,
    player,
    line: floor,
    prob: midProb(m.yes_bid_dollars, m.yes_ask_dollars),
    closeTime: m.close_time ? String(m.close_time) : null,
    title: String(m.title ?? ''),
  };
}

/** Every open player-prop series Kalshi lists for the leagues this feed carries. */
export async function propSeries(): Promise<string[]> {
  const json = await fetchJson<any>(`${API}/series?category=Sports`, 'Kalshi sports series', 30_000);
  const all = json?.series ?? [];
  return all
    .map((s: any) => String(s?.ticker ?? ''))
    .filter((t: string) => readSeries(t) != null);
}

export async function marketsFor(seriesTicker: string, limit = 200): Promise<PropMarket[]> {
  const json = await fetchJson<any>(
    `${API}/markets?series_ticker=${encodeURIComponent(seriesTicker)}&status=open&limit=${limit}`,
    `Kalshi markets ${seriesTicker}`,
    30_000,
  );
  const out: PropMarket[] = [];
  for (const m of json?.markets ?? []) {
    const parsed = parseMarket(m as Record<string, unknown>, seriesTicker);
    if (parsed) out.push(parsed);
  }
  return out;
}
