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
    fs.writeFileSync(path.join(dir, 'props.json'), JSON.stringify({
      generatedAt: new Date().toISOString(),
      source: 'kalshi',
      league,
      stats,
      markets: markets.sort((a, b) => a.player.localeCompare(b.player)),
    }));
    console.log(`  ${league}: ${markets.length} markets · ${stats.length} stat${stats.length === 1 ? '' : 's'} (${stats.slice(0, 5).join(', ')})`);
  }
  console.log(`${priced} of the markets carry a live price.`);
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
