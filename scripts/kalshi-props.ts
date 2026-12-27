/**
 * Pull the open player-prop markets and write one file per league.
 *
 *   npm run data:props
 *
 * Run from the refresh workflow, where the network is open. It reports what it
 * found per league and what it could not place, because a series Kalshi renames
 * would otherwise drop out in silence — which is how this codebase has lost
 * data twice.
 */
import fs from 'node:fs';
import path from 'node:path';
import { marketsFor, propSeries, type PropMarket } from '../pipeline/sources/kalshi';
import { averageFor, fromGameLog, nameKey, overProbability, overProbabilityObserved, type GameLogEntry } from '../src/utils/propEdge';

const SPORTS = path.resolve(__dirname, '../data/live/sports');
const ROOT = path.resolve(__dirname, '../data/live');

/**
 * Where a league's feed lives. The generic leagues sit under sports/; the NFL
 * predates them and sits at the root, which is why its 872 markets were being
 * dropped on the floor the first time this ran.
 */
const dirFor = (league: string): string | null => {
  if (league === 'nfl') return ROOT;
  const d = path.join(SPORTS, league);
  return fs.existsSync(d) ? d : null;
};

/**
 * Every player this league has a stat line for, by a normalised name.
 *
 * Done here rather than in the app on purpose: the rosters are already on disk,
 * and a screen that had to fetch thirty team files to show one column would be
 * a screen nobody waits for.
 */
interface PlayerRecord {
  /** Season averages a roster prints as labels, where it prints them. */
  stats?: { label: string; value: string }[] | null;
  /** A football roster's per-game log, which is better than any average. */
  games?: GameLogEntry[] | null;
}

function rosterPlayers(dir: string): Map<string, PlayerRecord> {
  const out = new Map<string, PlayerRecord>();
  const rosters = path.join(dir, 'rosters');
  if (!fs.existsSync(rosters)) return out;
  for (const file of fs.readdirSync(rosters)) {
    if (!file.endsWith('.json')) continue;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(rosters, file), 'utf8'));
      // The generic leagues call it `players`; the NFL predates them and calls
      // it `roster`. Reading only the first is why the NFL matched nothing.
      for (const p of [...(j.players ?? []), ...(j.roster ?? [])]) {
        if (!p?.name) continue;
        out.set(nameKey(p.name), { stats: Array.isArray(p.stats) ? p.stats : null, games: Array.isArray(p.games) ? p.games : null });
      }
    } catch { /* a roster that will not parse is one roster, not a reason to stop */ }
  }
  return out;
}

async function main() {
  const series = await propSeries();
  console.log(`Kalshi: ${series.length} player-prop series for leagues this feed carries`);
  if (!series.length) {
    console.error('No prop series matched. Kalshi may have renamed them — check readSeries().');
    process.exitCode = 1;
    return;
  }

  const byLeague = new Map<string, PropMarket[]>();
  let priced = 0;
  for (const s of series) {
    let markets: PropMarket[] = [];
    try { markets = await marketsFor(s); }
    catch (e) { console.warn(`  ${s}: ${(e as Error).message}`); continue; }
    for (const m of markets) {
      if (m.prob != null) priced += 1;
      byLeague.set(m.league, [...(byLeague.get(m.league) ?? []), m]);
    }
  }

  for (const [league, markets] of byLeague) {
    const dir = dirFor(league);
    if (!dir) { console.warn(`  ${league}: no feed on file, so ${markets.length} markets have nowhere to go`); continue; }
    const stats = [...new Set(markets.map((m) => m.stat))].sort();

    /*
     * Our number beside the market's. A market price with nothing to compare it
     * against is a worse version of Kalshi; the gap is the only interesting
     * column, and it only exists where we actually have the player's season.
     */
    const players = rosterPlayers(dir);
    let matched = 0;
    let fromLog = 0;
    const priced = markets.map((m) => {
      const rec = players.get(nameKey(m.player));
      // His own games first, a printed season average second. The log carries
      // his own spread, which the table cannot know.
      const observed = fromGameLog(rec?.games, m.stat);
      const avg = observed ? observed.mean : averageFor(rec?.stats, m.stat);
      const model = observed
        ? overProbabilityObserved(observed, m.line, m.stat)
        : overProbability(avg, m.line, m.stat);
      if (model != null) matched += 1;
      if (observed && model != null) fromLog += 1;
      return {
        ...m,
        average: avg == null ? null : Math.round(avg * 100) / 100,
        /*
         * How many of his games the average rests on. Shown on screen because
         * the widest gaps are almost always ours being naive rather than the
         * market being wrong — a quarterback who has just taken over the job
         * averages the weeks he barely played, and the market knows he is
         * starting. Without this the screen would lead with its worst rows.
         */
        games: observed?.games ?? null,
        model,
        // Positive means our number is higher than the market's.
        edge: model != null && m.prob != null ? Math.round((model - m.prob) * 1000) / 1000 : null,
      };
    });

    fs.writeFileSync(path.join(dir, 'props.json'), JSON.stringify({
      generatedAt: new Date().toISOString(),
      source: 'kalshi',
      league,
      stats,
      markets: priced.sort((a, b) => a.player.localeCompare(b.player)),
    }));
    console.log(`  ${league}: ${markets.length} markets · ${stats.length} stat${stats.length === 1 ? '' : 's'} (${stats.slice(0, 5).join(', ')})`
      + ` · ${matched} with our own number${fromLog ? `, ${fromLog} from his own game log` : ''}`);
  }
  console.log(`${priced} of the markets carry a live price.`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
