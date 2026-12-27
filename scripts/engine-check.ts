/**
 * Runtime sanity checks for the GRIDIRON-AI engine. Run with `npm run test:engine`.
 * Exits non-zero on any failed assertion.
 */
import { analyzeMatchup, DEFAULT_WEIGHTS, normalizeWeights } from '../src/engine';
import fs from 'node:fs';
import path from 'node:path';
import { TEAMS, getTeam } from '../src/data/teams';
import type { Team } from '../src/engine/types';
import { coverProbability, project, seedFor, simulate } from '../src/sports/engine';
import { FIELD_LEAGUES, GENERIC_LEAGUES, LEAGUES, profileFor } from '../src/sports/types';
import { probableOf } from '../pipeline/multi/espn';
import { pitcherFactor } from '../pipeline/multi/pitchers';
import { impliedProb, marketHomeProb } from './ledger';
import { computeParkFactors, type ParkGame } from '../pipeline/multi/parks';
import { classify, type Observation } from '../pipeline/sources/weather';
import { applyArchive, emptyWeather, hasObservation, hourKey, noteForecast, noteObservation } from '../pipeline/multi/weatherLog';
import { computeWeatherSplits, type ObservedGame } from '../pipeline/multi/weatherSplits';
import { reconcileMembers } from '../pipeline/multi/members';
import { anatomy, anatomyLabels, ladderLabel, parlay, type ParlayLeg } from '../src/utils/edge';
import { OWNER_ENTITLEMENTS, digest, isOwner } from '../src/monetize/owner';
import { MAX_LEGS, buildTicket, calibrationOf, gradeTicket, performanceOf, type Candidate, type Ticket, type TicketLeg } from '../src/utils/tickets';
import { midProb, parseMarket, readPlayer, readSeries } from '../pipeline/sources/kalshi';
import { averageFor, nameKey, overProbability } from '../src/utils/propEdge';
import { TIER_BY_ID } from '../src/monetize/tiers';
import { gameProbability, isPostseason, seriesFromGames, simulateBracket, type BracketTeam, type PlayoffGame, type SeriesState } from '../pipeline/multi/bracket';
import type { EspnEvent, EspnSide, EspnTeamRow } from '../pipeline/multi/espn';
import { fractionRemaining, liveWinProbability, type LiveState } from '../src/sports/live';
import { bestAvailable, chooseThreshold, computeConviction, gradedOnly, picksToCertify, wilsonFloor } from '../pipeline/multi/conviction';
import { fieldSeed, simulateField } from '../src/sports/golf';
import { withForecast } from '@/utils/forecast';
import type { LeagueView } from '@/league/types';
import type { Weather } from '../src/engine/types';

let failures = 0;
const check = (cond: boolean, msg: string) => {
  if (!cond) { failures++; console.error('  ✗', msg); } else { console.log('  ✓', msg); }
};

console.log('\n— Weights');
const w = normalizeWeights({ scheme: 30, personnel: 30, environment: 20, xfactor: 20 });
check(Math.abs(w.scheme + w.personnel + w.environment + w.xfactor - 100) < 1e-9, 'normalised weights sum to 100');
check(Math.abs(normalizeWeights({ scheme: 50 }).scheme - 50 / 125 * 100) < 1e-9, 'partial weights renormalise proportionally');
check(DEFAULT_WEIGHTS.scheme === 25 && DEFAULT_WEIGHTS.personnel === 35, 'defaults are 25/35/15/25');

console.log('\n— Baseline matchup: DAL @ PHI');
const phi = getTeam('phi');
const dal = getTeam('dal');
const a = analyzeMatchup({ home: phi, away: dal });
const s = a.simulation;
console.log(`    ${dal.abbr} ${s.awayWinPct}%  @  ${phi.abbr} ${s.homeWinPct}%  | proj ${s.projectedAway}-${s.projectedHome} | total ${s.projectedTotal} | spread ${s.spread}`);
check(Math.abs(s.homeWinPct + s.awayWinPct + s.tiePct - 100) < 0.2, 'win/tie probabilities sum to ~100');
check(s.runs === 10_000, 'defaults to 10,000 runs');
check(s.tiePct < 1.5, 'ties are rare');
check(s.projectedTotal > 30 && s.projectedTotal < 62, 'projected total is a football number');
check(a.nodes.length === 4 && a.nodes.every((n) => Number.isFinite(n.points)), 'four finite nodes');
check(a.sleepers.length >= 2 && a.sleepers.length <= 3, `sleeper report has 2-3 players (${a.sleepers.length})`);
check(a.script.early.length > 40 && a.script.halftime.length > 40 && a.script.late.length > 40, 'three-act game script populated');
check(Object.values(a.matrix).every((r) => r.home >= 1 && r.home <= 10 && r.away >= 1 && r.away <= 10), 'advantage matrix within 1-10');
check(s.marginBins.reduce((t, b) => t + b.pct, 0) > 99, 'margin histogram covers the distribution');

console.log('\n— Determinism');
const b = analyzeMatchup({ home: phi, away: dal });
check(JSON.stringify(a.simulation) === JSON.stringify(b.simulation), 'same input ⇒ identical simulation');
const c = analyzeMatchup({ home: phi, away: dal }, { seed: 12345 });
check(c.simulation.homeWinPct !== a.simulation.homeWinPct || c.seed !== a.seed, 'different seed ⇒ different draw');
check(Math.abs(c.simulation.homeWinPct - a.simulation.homeWinPct) < 3, 'different seeds agree within Monte-Carlo noise');

console.log('\n— Home field');
const neutral = analyzeMatchup({ home: phi, away: dal, neutralSite: true });
check(neutral.simulation.homeWinPct < a.simulation.homeWinPct, 'neutral site lowers the home win probability');
const flipped = analyzeMatchup({ home: dal, away: phi });
check(flipped.simulation.homeWinPct < a.simulation.homeWinPct, 'venue swap moves the number toward the new host');

console.log('\n— Injury degradation');
const kc = getTeam('kc');
const buf = getTeam('buf');
const healthy = analyzeMatchup({ home: buf, away: kc });
const mahomesOut = analyzeMatchup({ home: buf, away: kc, injuredOut: ['kc-patrick-mahomes'] });
console.log(`    KC @ BUF healthy: KC ${healthy.simulation.awayWinPct}% → Mahomes out: KC ${mahomesOut.simulation.awayWinPct}%`);
check(mahomesOut.simulation.awayWinPct < healthy.simulation.awayWinPct - 8, 'backup QB costs a big chunk of win probability');
check(mahomesOut.injuries.length === 1 && mahomesOut.injuries[0].metric.includes('-18%'), 'QB metric reports -18% win efficiency');
const ltOut = analyzeMatchup({ home: buf, away: kc, injuredOut: ['buf-dion-dawkins'] });
check(ltOut.simulation.homeWinPct < healthy.simulation.homeWinPct, 'LT absence lowers the home side');
check(ltOut.injuries[0].metric.includes('-12%'), 'LT metric reports -12% pass protection');
const q = analyzeMatchup({ home: buf, away: kc, questionable: ['kc-patrick-mahomes'] });
check(q.simulation.awayWinPct < healthy.simulation.awayWinPct && q.simulation.awayWinPct > mahomesOut.simulation.awayWinPct, 'questionable = half the degradation');

console.log('\n— Weather & division variance');
const snow = analyzeMatchup({ home: buf, away: kc, weather: 'snow' });
check(snow.simulation.projectedTotal < healthy.simulation.projectedTotal, 'snow lowers the total');
const div = analyzeMatchup({ home: getTeam('gb'), away: getTeam('det') });
const nonDiv = analyzeMatchup({ home: getTeam('gb'), away: getTeam('hou') });
check(div.nodes[2].factors.some((f) => f.label === 'Division game'), 'division game flagged');
check(nonDiv.nodes[2].factors.some((f) => f.label === 'Non-division matchup'), 'non-division game flagged');

console.log('\n— Every team vs a league-average opponent (no NaNs, sane ranges)');
let allOk = true;
const worst: string[] = [];
for (const t of TEAMS) {
  const opp = t.id === 'ind' ? getTeam('atl') : getTeam('ind');
  const r = analyzeMatchup({ home: t, away: opp }, { simulations: 2000 });
  const sim = r.simulation;
  const ok = Number.isFinite(sim.homeWinPct) && sim.homeWinPct > 3 && sim.homeWinPct < 97 && sim.projectedTotal > 28 && sim.projectedTotal < 65;
  if (!ok) { allOk = false; worst.push(`${t.abbr}: ${sim.homeWinPct}% / ${sim.projectedTotal}`); }
}
check(allOk, `all 32 teams simulate within bounds${worst.length ? ' — ' + worst.join(', ') : ''}`);
check(TEAMS.length === 32, '32 teams in the dataset');
const ids = new Set(TEAMS.flatMap((t) => t.players.map((p) => p.id)));
check(ids.size === TEAMS.reduce((n, t) => n + t.players.length, 0), 'player ids are unique');
check(TEAMS.every((t) => t.players.some((p) => p.pos === 'QB')), 'every team has a QB on the depth chart');

console.log('\n— Spread sanity across the sample slate');
const pairs: [string, string][] = [['kc', 'buf'], ['gb', 'det'], ['sf', 'sea'], ['bal', 'cin'], ['cle', 'nyj'], ['lv', 'ten'], ['bal', 'ten'], ['cin', 'hou'], ['nyj', 'det']];
for (const [away, home] of pairs) {
  const r = analyzeMatchup({ home: getTeam(home), away: getTeam(away) }, { simulations: 4000 });
  console.log(`    ${away.toUpperCase()} @ ${home.toUpperCase()}: home ${r.simulation.homeWinPct}% · spread ${r.simulation.spread} · total ${r.simulation.projectedTotal} · margin model ${r.modelMargin}`);
}

console.log('\n— Live dataset (data/live/teams.json)');
const livePath = path.resolve(__dirname, '../data/live/teams.json');
if (fs.existsSync(livePath)) {
  const live = JSON.parse(fs.readFileSync(livePath, 'utf8')) as { generatedAt: string; season: number; teams: Team[] };
  check(live.teams.length === 32, `live dataset has 32 teams (generated ${live.generatedAt})`);
  check(live.teams.every((t) => t.players.some((p) => p.pos === 'QB' && p.role === 'starter')), 'every live team has a starting QB');
  const liveIds = new Set(live.teams.flatMap((t) => t.players.map((p) => p.id)));
  check(liveIds.size === live.teams.reduce((n, t) => n + t.players.length, 0), 'live player ids are unique');
  let bad: string[] = [];
  for (const t of live.teams) {
    const opp = live.teams.find((o) => o.id !== t.id)!;
    const r = analyzeMatchup({ home: t, away: opp }, { simulations: 1000 });
    if (!Number.isFinite(r.simulation.homeWinPct) || r.simulation.projectedTotal < 28 || r.simulation.projectedTotal > 65) bad.push(t.abbr);
  }
  check(bad.length === 0, `all live teams simulate within bounds${bad.length ? ' — ' + bad.join(', ') : ''}`);
  const sample = live.teams.find((t) => t.id === 'kc')!;
  const vs = live.teams.find((t) => t.id === 'buf')!;
  const r = analyzeMatchup({ home: vs, away: sample }, { simulations: 4000 });
  console.log(`    live KC @ BUF: BUF ${r.simulation.homeWinPct}% · spread ${r.simulation.spread} · total ${r.simulation.projectedTotal}`);
} else {
  console.log('  (no live dataset built yet — run npm run data:build)');
}

console.log('\n— Track record (predictions lock at kickoff, grade on the final)');
{
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { grade, updatePredictions } = require('../pipeline/compute/predictions') as typeof import('../pipeline/compute/predictions');
  const pool: Team[] = fs.existsSync(livePath) ? (JSON.parse(fs.readFileSync(livePath, 'utf8')) as { teams: Team[] }).teams : TEAMS;
  const home = pool.find((t) => t.id === 'buf')!;
  const away = pool.find((t) => t.id === 'kc')!;
  const kickoff = '2026-11-29T21:25:00.000Z';
  const game = {
    id: 'test-1', season: 2026, week: 13, gameType: 'REG', kickoff, weekday: 'Sunday', awayId: away.id, homeId: home.id, neutralSite: false, divisionGame: false,
    stadium: home.stadium.name, roof: 'outdoors', homeSpread: -2.5, totalLine: 47.5, awayMoneyline: null, homeMoneyline: null, primetime: true,
    weather: null, weatherHint: null as null, awayScore: null, homeScore: null, status: 'scheduled' as const, statusDetail: null,
  };
  const before = updatePredictions({ existing: null, season: 2026, now: new Date('2026-11-28T12:00:00Z'), schedule: [game], teams: pool, resolve: () => null });
  const open = before.records[0];
  check(!!open && open.status === 'open' && open.updates === 1, `prediction recorded before kickoff (BUF ${open?.homeWinPct}% · ${open?.spread})`);
  const again = updatePredictions({ existing: before, season: 2026, now: new Date('2026-11-29T12:00:00Z'), schedule: [{ ...game, homeSpread: -3 }], teams: pool, resolve: () => null });
  check(again.records[0].updates === 2 && again.records[0].marketHomeSpread === -3, 'open prediction is re-run and picks up the newer market line');
  const locked = updatePredictions({ existing: again, season: 2026, now: new Date('2026-11-29T21:30:00Z'), schedule: [{ ...game, homeSpread: -4 }], teams: pool, resolve: () => null });
  check(locked.records[0].status === 'locked' && locked.records[0].marketHomeSpread === -3 && locked.records[0].updates === 2, 'prediction freezes at kickoff and ignores later lines');
  const final = updatePredictions({ existing: locked, season: 2026, now: new Date('2026-11-30T02:00:00Z'), schedule: [], teams: pool, resolve: (id) => (id === 'test-1' ? { homeScore: 27, awayScore: 20 } : null) });
  const res = final.records[0].result!;
  check(final.records[0].status === 'final' && res.winner === 'home', 'final score grades the frozen prediction');
  const unseen = updatePredictions({ existing: null, season: 2026, now: new Date('2026-11-29T21:30:00Z'), schedule: [game], teams: pool, resolve: () => ({ homeScore: 27, awayScore: 20 }) });
  check(unseen.records.length === 0, 'a game first seen after kickoff is never back-filled');
  const g = grade({ ...open, homeWinPct: 70, awayWinPct: 30, spread: -7, total: 50, marketHomeSpread: -3, marketTotal: 45 }, 20, 24);
  check(!g.suCorrect && g.atsPick === 'home' && g.ats === 'loss' && g.ouPick === 'over' && g.ou === 'loss' && Math.abs(g.brier - 0.49) < 1e-9, 'grading arithmetic: upset ⇒ SU ✗, ATS ✗, O/U ✗, Brier 0.49');
  const push = grade({ ...open, homeWinPct: 60, awayWinPct: 40, spread: -7, total: 50, marketHomeSpread: -3, marketTotal: 44 }, 24, 21);
  check(push.ats === 'push' && push.ou === 'win', 'push on the number is a push, not a loss');
}

/* ---------------------------------------------------------------------------
   The generic multi-sport engine. Football keeps its own checks above; this
   block is about the properties that have to hold for basketball, baseball and
   soccer, which the football tests cannot speak to at all.
--------------------------------------------------------------------------- */
console.log('\n— Multi-sport engine');
{
  const strong = { id: 'strong', rating: 1650, attack: 1.1, defence: 0.92 };
  const weak = { id: 'weak', rating: 1430, attack: 0.94, defence: 1.08 };
  const even = { id: 'even', rating: 1500 };

  for (const key of GENERIC_LEAGUES.map((l) => l.key)) {
    const prof = profileFor(key);
    const r = simulate({ home: strong, away: weak }, prof, 4000, seedFor('strong', 'weak'));
    const total = r.homeWinPct + r.awayWinPct + r.drawPct;
    check(Math.abs(total - 100) < 0.001, `${key}: outcome probabilities sum to 100 (${total.toFixed(3)})`);
    check(r.homeWinPct > r.awayWinPct, `${key}: the stronger home side is favoured (${r.homeWinPct.toFixed(1)}%)`);
    check(r.drawPct === 0 || prof.draws, `${key}: draws only where the sport has them`);
    if (prof.draws) check(r.drawPct > 1, `${key}: draws happen often enough to price (${r.drawPct.toFixed(1)}%)`);
    check(r.total > prof.baseTotal * 0.4 && r.total < prof.baseTotal * 2, `${key}: total is a plausible ${prof.unit} count (${r.total.toFixed(1)} vs a ${prof.baseTotal} league average)`);
    check(r.p10 <= r.p50 && r.p50 <= r.p90, `${key}: margin percentiles are ordered`);
    check(Math.abs(r.bins.reduce((t, b) => t + b.pct, 0) - 100) < 0.001, `${key}: histogram covers the distribution`);
    check(r.projectedHome >= 0 && r.projectedAway >= 0, `${key}: nobody scores a negative ${prof.unit}`);
  }

  const nba = profileFor('nba');
  const seed = seedFor('strong', 'weak');
  const one = simulate({ home: strong, away: weak }, nba, 4000, seed);
  const two = simulate({ home: strong, away: weak }, nba, 4000, seed);
  check(JSON.stringify(one) === JSON.stringify(two), 'same seed ⇒ identical result');
  const other = simulate({ home: strong, away: weak }, nba, 4000, seed + 1);
  check(other.homeWinPct !== one.homeWinPct, 'different seed ⇒ different draw');
  check(Math.abs(other.homeWinPct - one.homeWinPct) < 4, 'different seeds agree within Monte-Carlo noise');

  const neutral = simulate({ home: strong, away: weak, neutral: true }, nba, 4000, seed);
  check(neutral.homeWinPct < one.homeWinPct, 'a neutral court costs the home side');
  const flat = simulate({ home: even, away: even }, nba, 4000, seed);
  check(Math.abs(flat.homeWinPct - flat.awayWinPct) > 1, 'two equal sides still split by the home edge');

  // The market blend has to actually move the number, and toward the market.
  const pure = project({ home: strong, away: weak }, nba);
  const blended = project({ home: strong, away: weak, marketHomeSpread: -1, marketTotal: 200, marketWeight: 0.8 }, nba);
  check(blended.margin < pure.margin && blended.total < pure.total, 'a market weight pulls the projection toward the market');
  check(project({ home: strong, away: weak, marketHomeSpread: -1, marketWeight: 0 }, nba).margin === pure.margin, 'zero weight ignores the market entirely');

  // A cover probability has to agree with the win probability at a pick-em line.
  const cov = coverProbability(one, 0, nba) * 100;
  check(Math.abs(cov - one.homeWinPct) < 6, `cover at pick-em ≈ win probability (${cov.toFixed(1)}% vs ${one.homeWinPct.toFixed(1)}%)`);
  check(coverProbability(one, -20, nba) < coverProbability(one, 20, nba), 'laying more points lowers the cover probability');

  // Baseball must never publish a tie: it goes to extras.
  const mlb = simulate({ home: even, away: even }, profileFor('mlb'), 4000, seed);
  check(mlb.drawPct === 0, 'baseball settles every game');

  // Every league in the registry has to be internally consistent.
  for (const l of LEAGUES) {
    check(!!l.slug && !!l.short && !!l.accent, `${l.key}: registry row is complete`);
    check(l.bespoke ? !l.espn : !!l.espn, `${l.key}: generic leagues carry an ESPN path, bespoke ones do not`);
  }
  check(new Set(LEAGUES.map((l) => l.slug)).size === LEAGUES.length, 'league slugs are unique');

  // A field league has no opponent, so it must never reach the head-to-head
  // engine — the whole point of the kind flag.
  for (const l of FIELD_LEAGUES) {
    check(!GENERIC_LEAGUES.some((g) => g.key === l.key), `${l.key}: field leagues stay out of the head-to-head build`);
  }
  check(FIELD_LEAGUES.length > 0, 'at least one field league is registered');

  // Golf's own model: a field, and a projection that has to sum to 100.
  const field = Array.from({ length: 24 }, (_, i) => ({ id: `p${i}`, scoringAverage: 69 + i * 0.08 }));
  const odds = simulateField(field, 4, 1500, fieldSeed('t1', 4));
  const totalWin = odds.reduce((t, o) => t + o.winPct, 0);
  check(Math.abs(totalWin - 100) < 0.001, `golf: win probabilities sum to 100 (${totalWin.toFixed(3)})`);
  check(odds.every((o) => o.top10Pct >= o.top5Pct - 1e-9 && o.top5Pct >= o.winPct - 1e-9), 'golf: win ≤ top 5 ≤ top 10 for everyone');
  check(odds[0].winPct > odds[odds.length - 1].winPct, 'golf: the lower scoring average wins more often');
  const repeat = simulateField(field, 4, 1500, fieldSeed('t1', 4));
  check(JSON.stringify(odds) === JSON.stringify(repeat), 'golf: same seed ⇒ identical field');
  const noRounds = simulateField(field, 0, 500, 1);
  check(noRounds.every((o) => o.winPct === 0), 'golf: a finished tournament is not re-simulated');
}

/**
 * Weather reaches the simulation.
 *
 * It is a real term — the Environment node cuts the projected total by up to
 * four points — and it used to be dropped on every launch point except the
 * Slate, because `weather: 'auto'` means "no answer" to the engine and it falls
 * back to clear skies. `withForecast` resolves it at the funnel; these are the
 * assertions that stop it being quietly bypassed again.
 */
{
  console.log('\nForecast');
  const view = { games: [
    { awayId: 'gb', homeId: 'chi', weatherHint: 'snow' },
    { awayId: 'mia', homeId: 'lv', weatherHint: 'dome' },
    { awayId: 'sf', homeId: 'lar', weatherHint: null },
  ] } as unknown as LeagueView;
  const req = (a: string, h: string, weather: unknown = 'auto') =>
    ({ awayId: a, homeId: h, ctx: { neutralSite: false, primetime: false, weather } });
  const wx = (r: ReturnType<typeof req>) => (withForecast(r, view).ctx as { weather: unknown }).weather;

  check(wx(req('gb', 'chi')) === 'snow', "forecast: 'auto' picks up the game's weather");
  check(wx(req('mia', 'lv')) === 'auto', 'forecast: a dome is left to the engine');
  check(wx(req('sf', 'lar')) === 'auto', 'forecast: no forecast on file stays auto');
  check(wx(req('nyj', 'buf')) === 'auto', 'forecast: an unknown game stays auto');
  check(wx(req('gb', 'chi', 'wind')) === 'wind', 'forecast: an explicit choice is never overridden');

  // And it has to actually move the number, or none of the above matters.
  const home = TEAMS.find((t) => t.id === 'chi')!;
  const away = TEAMS.find((t) => t.id === 'gb')!;
  const weights = { scheme: 25, personnel: 35, environment: 15, xfactor: 25 };
  const total = (weather: 'snow' | undefined) => analyzeMatchup(
    { home, away, neutralSite: false, primetime: false, weather, injuredOut: [], questionable: [] },
    { weights, simulations: 8000, homeFieldBase: 3 },
  ).simulation.projectedTotal;
  const clear = total(undefined);
  const snow = total('snow');
  check(clear - snow > 2, `forecast: snow cuts the projected total (${clear.toFixed(1)} → ${snow.toFixed(1)})`);
}

/**
 * The generic engine's own weather term, which the eighteen other leagues use.
 *
 * The two claims worth defending are the ones it refuses to make: no margin
 * shift, because nothing in the feed says which side a wet ball hurts; and no
 * total shift for wind, because whether it blows out or in depends on a
 * stadium orientation the feed does not carry.
 */
{
  console.log('\nGeneric weather');
  const team = (rating: number) => ({ id: `t${rating}`, rating, attack: 1, defence: 1 });
  const runFor = (sport: 'baseball' | 'soccer' | 'basketball', weather: Weather | null) => {
    const p = profileFor(sport === 'baseball' ? 'mlb' : sport === 'soccer' ? 'epl' : 'nba');
    return simulate(
      { home: team(1550), away: team(1500), weather, marketWeight: 0 },
      p, 30000, seedFor('h', 'a'),
    );
  };

  const mlbClear = runFor('baseball', null);
  const mlbCold = runFor('baseball', 'cold');
  const mlbWind = runFor('baseball', 'wind');
  check(mlbClear.total - mlbCold.total > 0.2, `generic: cold cuts a baseball total (${mlbClear.total.toFixed(2)} → ${mlbCold.total.toFixed(2)})`);
  check(Math.abs(mlbWind.total - mlbClear.total) < 0.25, 'generic: wind does not shift the total, only widens it');
  check(Math.abs(mlbCold.spread - mlbClear.spread) < 0.15, 'generic: weather leaves the margin to the ratings');
  check(Math.abs(mlbWind.spread - mlbClear.spread) < 0.15, 'generic: wind leaves the margin alone too');

  /*
   * Where the widening actually lands depends on the model. In a low-count
   * sport both sides' scoring rates move together — wind out is a big day for
   * everyone — so the extra spread goes into the *total* and the margin barely
   * notices, which is why there is no margin-range assertion above. On the
   * normal model it is the margin sigma that is scaled, and that is directly
   * visible, so the mechanism is checked there.
   */
  const normalRun = (weather: Weather | null) => simulate(
    { home: team(1550), away: team(1500), weather, marketWeight: 0 },
    profileFor('nfl'), 30000, seedFor('h', 'a'),
  );
  const nClear = normalRun(null);
  const nWind = normalRun('wind');
  check(nWind.p90 - nWind.p10 > (nClear.p90 - nClear.p10) * 1.05, 'generic: wind widens the range on a continuous sport');

  const eplClear = runFor('soccer', null);
  const eplSnow = runFor('soccer', 'snow');
  check(eplClear.total - eplSnow.total > 0.15, `generic: snow cuts a soccer total (${eplClear.total.toFixed(2)} → ${eplSnow.total.toFixed(2)})`);

  // Indoors is indoors. A cold snap must not reach a basketball court.
  const nbaClear = runFor('basketball', null);
  const nbaCold = runFor('basketball', 'cold');
  check(nbaClear.total === nbaCold.total, 'generic: weather never reaches an indoor sport');
}

/* ---- starting pitchers ------------------------------------------------- */
{
  const mlb = profileFor('mlb');
  const side = (rating: number) => ({ id: `t${rating}`, rating, attack: 1, defence: 1 });
  const evenly = { home: side(1500), away: side(1500), marketWeight: 0 };
  const run = (homePitcher: number, awayPitcher: number) =>
    simulate({ ...evenly, homePitcher, awayPitcher }, mlb, 30000, seedFor('h', 'a'));

  const none = run(1, 1);

  // An ace at home has to do two things at once: cut the total, because the
  // visitors score less, and move the margin, because his own side is now more
  // likely to win. A version that only lowered the total would be describing a
  // pitchers' duel rather than an advantage.
  const homeAce = run(0.85, 1);
  check(homeAce.total < none.total - 0.05,
    `pitchers: a home ace lowers the total (${none.total.toFixed(2)} → ${homeAce.total.toFixed(2)})`);
  check(homeAce.homeWinPct > none.homeWinPct + 0.5,
    `pitchers: a home ace lifts the home side (${none.homeWinPct.toFixed(1)}% → ${homeAce.homeWinPct.toFixed(1)}%)`);

  // Two aces cancel on the margin and compound on the total.
  const bothAces = run(0.85, 0.85);
  check(Math.abs(bothAces.homeWinPct - none.homeWinPct) < 1.5,
    'pitchers: matched aces leave the margin where it was');
  check(bothAces.total < homeAce.total,
    `pitchers: matched aces cut the total further (${homeAce.total.toFixed(2)} → ${bothAces.total.toFixed(2)})`);

  // Symmetry: the same arm on the other side must be the mirror image, or the
  // adjustment is smuggling in a home-field effect of its own.
  const awayAce = run(1, 0.85);
  check(Math.abs((homeAce.homeWinPct - none.homeWinPct) + (awayAce.homeWinPct - none.homeWinPct)) < 1.5,
    'pitchers: an away ace is the mirror of a home ace');

  // And the term must stay out of every sport that has no starting pitcher.
  const nba = profileFor('nba');
  const nbaPlain = simulate(evenly, nba, 20000, seedFor('h', 'a'));
  const nbaWith = simulate({ ...evenly, homePitcher: 0.85, awayPitcher: 1.1 }, nba, 20000, seedFor('h', 'a'));
  check(nbaPlain.total === nbaWith.total && nbaPlain.homeWinPct === nbaWith.homeWinPct,
    'pitchers: never reach a sport without one');
}

/* ---- reading the probables off ESPN ------------------------------------ */
{
  // ESPN has never documented this and has moved it more than once, so the
  // parser is checked against every shape it is expected to survive rather than
  // against one captured response.
  const arm = (id: string, name: string, era?: string) => ({
    name: 'probableStartingPitcher',
    playerId: id,
    athlete: { id, displayName: name },
    statistics: era ? [{ abbreviation: 'ERA', displayValue: era }] : [],
  });

  const onCompetitor = probableOf({ probables: [arm('1', 'Tarik Skubal', '2.14')] }, {}, 'home');
  check(onCompetitor?.name === 'Tarik Skubal' && onCompetitor?.era === 2.14, 'probables: read off the competitor');

  const onCompetition = probableOf({}, { probables: [{ ...arm('2', 'Logan Gilbert', '3.60'), homeAway: 'away' }] }, 'away');
  check(onCompetition?.era === 3.60, 'probables: read off the competition, filtered by side');

  // The athlete flattened onto the entry, with no nested `athlete` object.
  const flat = probableOf({ probables: [{ name: 'probableStartingPitcher', id: '3', displayName: 'Flat Arm' }] }, {}, 'home');
  check(flat?.id === '3' && flat?.era === null, 'probables: a flattened athlete still resolves, with no ERA');

  // Anything that is not a starting pitcher must be ignored.
  const other = probableOf({ probables: [{ name: 'probableGoalie', athlete: { id: '9', displayName: 'Not A Pitcher' } }] }, {}, 'home');
  check(other === null, 'probables: a non-pitcher entry is ignored');

  // And absence is absence, not a guess.
  check(probableOf({}, {}, 'home') === null, 'probables: nothing listed yields nothing');
  check(probableOf({ probables: [] }, {}, 'home') === null, 'probables: an empty list yields nothing');

  // A nonsense ERA must not reach the model.
  const silly = probableOf({ probables: [arm('4', 'Blowup', '99.00')] }, {}, 'home');
  check(silly?.era === null, 'probables: an implausible ERA is dropped rather than used');

  // The factor itself: unknown arms are a no-op, and the cap holds.
  check(pitcherFactor(null, 4.1) === 1, 'probables: an unknown arm changes nothing');
  check(pitcherFactor({ id: 'x', name: 'x', era: 4.1 }, 4.1) === 1, 'probables: a league-average arm changes nothing');
  check(pitcherFactor({ id: 'x', name: 'x', era: 0.5 }, 4.1) > 0.8, 'probables: even an unhittable ERA stays inside the cap');
  check(pitcherFactor({ id: 'x', name: 'x', era: 11.9 }, 4.1) < 1.2, 'probables: even a disastrous ERA stays inside the cap');
}

// ---- reading a price -------------------------------------------------------
// The ledger scores the market against the model, so a sign error here would
// not crash anything: it would quietly hand back a confident wrong answer
// about whether the model beats the price.
console.log('\n— Moneylines');
check(Math.abs(impliedProb(-150) - 0.6) < 1e-9, 'odds: -150 implies 60%');
check(Math.abs(impliedProb(150) - 0.4) < 1e-9, 'odds: +150 implies 40%');
check(Math.abs(impliedProb(100) - 0.5) < 1e-9, 'odds: even money implies 50%');
check(impliedProb(-110) > 0.5, 'odds: the favourite side of a -110/-110 pair holds vig');
check(Math.abs((marketHomeProb(-110, -110) ?? 0) - 0.5) < 1e-9, 'odds: de-vigging a -110/-110 pair gives 50/50');
check((marketHomeProb(-200, 170) ?? 0) > 0.6 && (marketHomeProb(-200, 170) ?? 1) < 0.68, 'odds: a -200 home favourite de-vigs into the low sixties');
check(marketHomeProb(-200, null) === null, 'odds: one price alone is refused, not guessed at');
check(marketHomeProb(null, null) === null, 'odds: no prices yields nothing');
{
  // Soccer: the draw is a third outcome and has to be in the denominator.
  const twoWay = marketHomeProb(150, 180) ?? 0;
  const threeWay = marketHomeProb(150, 180, 220) ?? 0;
  check(threeWay < twoWay, 'odds: a draw price lowers the home probability');
  const h = marketHomeProb(150, 180, 220) ?? 0, a = marketHomeProb(180, 150, 220) ?? 0;
  const d = 1 - h - a;
  check(Math.abs(h + a + d - 1) < 1e-9 && d > 0.2 && d < 0.32, 'odds: a three-way market sums to one with a plausible draw');
}

// ---- park factors ----------------------------------------------------------
console.log('\n— Park factors');
{
  const NOW = '2026-09-24T00:00:00.000Z';
  const ids = Array.from({ length: 12 }, (_, i) => `t${i}`);
  /**
   * A season where one park is genuinely worth +15% and the rest are level.
   * Scores are fixed rather than random so the check cannot flake, which also
   * means the noise estimate sees no noise and should keep nearly all of it.
   */
  const season: ParkGame[] = [];
  for (const h of ids) for (const a of ids) {
    if (h === a) continue;
    for (let k = 0; k < 4; k++) {
      const runs = h === 't0' ? 11.5 : 10;
      season.push({ homeId: h, awayId: a, homeScore: runs / 2, awayScore: runs / 2 });
    }
  }
  const pf = computeParkFactors(season, NOW);
  check(pf.reliability > 0.9, `parks: a clean signal is mostly kept (reliability ${pf.reliability.toFixed(2)})`);
  check(pf.factors.t0 > 1.1 && pf.factors.t0 < 1.2, `parks: the loud park is found at about its real size (${pf.factors.t0})`);
  const avg = Object.values(pf.factors).reduce((s, x) => s + x, 0) / Object.keys(pf.factors).length;
  check(Math.abs(avg - 1) < 0.002, `parks: the league averages 1.00 (${avg.toFixed(4)})`);
  check(Object.values(pf.factors).every((f) => f >= 0.65 && f <= 1.35), 'parks: nothing escapes the cap');

  // A park "worth" triple is bad data, not a discovery: the guard has to hold
  // even though the centring step runs before it.
  const absurd: ParkGame[] = [];
  for (const h of ids) for (const a of ids) {
    if (h === a) continue;
    for (let k = 0; k < 4; k++) {
      const runs = h === 't0' ? 30 : 10;
      absurd.push({ homeId: h, awayId: a, homeScore: runs / 2, awayScore: runs / 2 });
    }
  }
  const cap = computeParkFactors(absurd, NOW);
  check(Object.values(cap.factors).every((f) => f >= 0.65 && f <= 1.35), `parks: the cap holds after centring (max ${Math.max(...Object.values(cap.factors))})`);

  // Coin-flip scoring: every park identical, so any spread found is noise and
  // the shrink has to take essentially all of it away.
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const noisy: ParkGame[] = [];
  for (const h of ids) for (const a of ids) {
    if (h === a) continue;
    for (let k = 0; k < 4; k++) noisy.push({ homeId: h, awayId: a, homeScore: Math.round(rnd() * 9), awayScore: Math.round(rnd() * 9) });
  }
  const np = computeParkFactors(noisy, NOW);
  check(np.spread < np.rawSpread, `parks: pure noise is narrowed (${np.rawSpread.toFixed(2)} -> ${np.spread.toFixed(2)})`);
  check(np.spread < 0.12, `parks: pure noise ends up near neutral (spread ${np.spread.toFixed(3)})`);

  // Too little to measure, and an unplayed season.
  check(computeParkFactors(season.slice(0, 40), NOW).reliability === 0, 'parks: a short sample measures nothing rather than guessing');
  check(computeParkFactors(season.map((g) => ({ ...g, homeScore: null, awayScore: null })), NOW).reliability === 0, 'parks: no results yields no factors');
  // A neutral-site game is in neither club's building.
  const neutral = computeParkFactors(season.map((g) => ({ ...g, neutralSite: true })), NOW);
  check(Object.keys(neutral.factors).length === 0, 'parks: neutral-site games are not credited to a park');
}

console.log('\n— The engine applying one');
{
  const p = profileFor('mlb');
  const base = {
    home: { id: 'h', rating: 1500, attack: 1, defence: 1 },
    away: { id: 'a', rating: 1500, attack: 1, defence: 1 },
    neutral: false, weather: null, marketWeight: 0,
  };
  const flat = project(base, p).total;
  const hot = project({ ...base, parkFactor: 1.1 }, p).total;
  const cold = project({ ...base, parkFactor: 0.9 }, p).total;
  check(hot > flat && flat > cold, `parks: the engine moves the total with the venue (${cold.toFixed(2)} / ${flat.toFixed(2)} / ${hot.toFixed(2)})`);
  check(Math.abs(hot / flat - 1.1) < 0.01, 'parks: the multiplier lands at its stated size');
  check(project({ ...base, parkFactor: 1 }, p).total === flat, 'parks: a neutral park changes nothing');
  check(project({ ...base, parkFactor: null }, p).total === flat, 'parks: an unmeasured park changes nothing');
  check(project({ ...base, neutral: true, parkFactor: 1.3 }, p).total === project({ ...base, neutral: true }, p).total, 'parks: a neutral site ignores the home park');
  // The guard: a run total mistakenly filed as a factor must not multiply.
  check(project({ ...base, parkFactor: 8.6 }, p).total === flat, 'parks: a nonsense factor is refused, not applied');
  check(project({ ...base, parkFactor: 0 }, p).total === flat, 'parks: a zero factor is refused');
}

// ---- weather, classified the same way from either source --------------------
console.log('\n— Weather');
{
  const base = { tempF: 62, windMph: 4, snowIn: 0 };
  check(classify({ ...base, precipIn: 0 }) === 'clear', 'weather: a calm dry evening is clear');
  check(classify({ ...base, snowIn: 0.4, precipIn: 0.5 }) === 'snow', 'weather: snow outranks rain');
  check(classify({ ...base, windMph: 22, precipIn: 0.5 }) === 'wind', 'weather: wind outranks rain');
  check(classify({ ...base, precipIn: 0.2 }) === 'rain', 'weather: rain that fell is rain');
  check(classify({ ...base, tempF: 20, precipIn: 0 }) === 'cold', 'weather: cold is cold');
  check(classify({ ...base, tempF: 95, precipIn: 0 }) === 'heat', 'weather: heat is heat');
  /*
   * The one that matters for the splits. A forecast knows a chance and an
   * archive knows an amount; if they disagreed on where "rain" begins then a
   * study of teams in the rain would partly be measuring which source it drew
   * from. Real precipitation decides whenever it is known.
   */
  check(classify({ ...base, precipIn: 0, precipPct: 90 }) === 'clear', 'weather: an amount that fell overrules a chance it might');
  check(classify({ ...base, precipPct: 80 }) === 'rain', 'weather: a chance is used when no amount is known');
  check(classify({ ...base, precipPct: 20 }) === 'clear', 'weather: a low chance is not rain');
}

console.log('\n— The weather log');
{
  const g = { id: 'g1', kickoff: '2026-07-04T23:10:00.000Z', homeId: 'h', awayId: 'a' };
  const fc = { tempF: 70, windMph: 5, precipPct: 60, snowIn: 0, summary: classify({ tempF: 70, windMph: 5, snowIn: 0, precipPct: 60 }) };
  const obs: Observation = { tempF: 68, windMph: 6, precipIn: 0, snowIn: 0, summary: 'clear' };

  const f = emptyWeather('mlb');
  check(noteForecast(f, g, fc) && f.games.g1.source === 'forecast', 'log: a forecast is written down');
  check(f.games.g1.summary === 'rain' && f.games.g1.precipIn === null, 'log: a forecast keeps its chance and claims no amount');
  check(noteObservation(f, g, obs) && f.games.g1.source === 'observed', 'log: an observation replaces the forecast');
  check(f.games.g1.summary === 'clear' && f.games.g1.precipPct === null, 'log: the observation is what is kept');
  // The rule the whole file rests on.
  check(noteForecast(f, g, fc) === false && f.games.g1.source === 'observed', 'log: a forecast never overwrites what happened');
  check(noteObservation(f, g, { ...obs, tempF: 1 }) === false && f.games.g1.tempF === 68, 'log: an observation is written once and left alone');
  check(hasObservation(f, 'g1') && !hasObservation(f, 'nope'), 'log: settled games are distinguishable from unsettled');

  // Matching games to a venue's archived hours, on the kickoff hour in UTC.
  check(hourKey('2026-07-04T23:10:00.000Z') === '2026-07-04T23', 'log: a kickoff resolves to its UTC hour');
  const hours = new Map<string, Observation>([['2026-07-04T23', obs]]);
  const g2 = { id: 'g2', kickoff: '2026-07-04T23:40:00.000Z', homeId: 'h', awayId: 'b' };
  const g3 = { id: 'g3', kickoff: '2026-09-24T18:05:00.000Z', homeId: 'h', awayId: 'c' };
  const f2 = emptyWeather('mlb');
  const settled = applyArchive(f2, [g2, g3], hours);
  check(settled === 1, `log: only the games the archive covers are settled (${settled})`);
  check(hasObservation(f2, 'g2'), 'log: a covered game is settled');
  // The archive trails real time by a few days. A recent game must stay open for
  // a later run, not be recorded as calm and dry because the row was missing.
  check(!hasObservation(f2, 'g3') && !f2.games.g3, 'log: a game past the end of the archive is left unsettled, not invented');
  check(applyArchive(f2, [g2], hours) === 0, 'log: re-running the archive settles nothing twice');
}

console.log('\n— Weather splits');
{
  const NOW = '2026-09-25T00:00:00.000Z';
  const parks = ['p0', 'p1', 'p2', 'p3', 'p4', 'p5'];
  const opp = (i: number) => parks[i % parks.length];

  /*
   * A real effect: within every park, cold games run two runs lighter. The
   * measurement has to find roughly that and not much else.
   */
  // Scored with scatter, not with a constant: a bucket where every game finished
  // identically exercises none of the arithmetic that matters.
  let sd = 12345;
  const jitter = () => { sd = (sd * 1103515245 + 12345) % 2147483648; return (sd / 2147483648 - 0.5) * 6; };
  const real: ObservedGame[] = [];
  parks.forEach((h, pi) => {
    const norm = 8 + pi; // parks differ a lot, which must not matter
    for (let k = 0; k < 60; k++) {
      const cold = k % 4 === 0;
      const runs = norm - (cold ? 2 : 0) + jitter();
      real.push({ homeId: h, awayId: opp(pi + 1 + k), homeScore: runs / 2, awayScore: runs / 2, summary: cold ? 'cold' : 'clear' });
    }
  });
  const rs = computeWeatherSplits(real, NOW);
  const coldRow = rs.league.find((e) => e.bucket === 'cold');
  check(!!coldRow && Math.abs(coldRow.delta + 2) < 0.6, `splits: a real two-run cold effect is measured (${coldRow?.delta})`);
  check(!!coldRow && coldRow.t > 2, `splits: and it is significant (|t| ${coldRow?.t})`);

  /*
   * The trap. Cold happens in the parks that suppress scoring anyway -- April in
   * the north -- so every one of the low-scoring park's games is cold here and
   * the weather itself does nothing. Measured against the league mean this reads
   * as a huge cold effect; measured against each park's own norm it reads as
   * zero, which is the answer.
   */
  const confounded: ObservedGame[] = [];
  parks.forEach((h, pi) => {
    const norm = pi < 2 ? 6 : 12;          // two cold, low-scoring grounds
    const alwaysCold = pi < 2;
    for (let k = 0; k < 40; k++) {
      confounded.push({ homeId: h, awayId: opp(pi + 1 + k), homeScore: norm / 2, awayScore: norm / 2, summary: alwaysCold ? 'cold' : 'clear' });
    }
  });
  const cs = computeWeatherSplits(confounded, NOW);
  const fake = cs.league.find((e) => e.bucket === 'cold');
  const naive = 6 - 12; // what comparing to the league mean would have said
  check(!!fake && Math.abs(fake.delta) < 0.5, `splits: a cold effect that is really the ballpark is not credited to the cold (${fake?.delta}, naive would say ${naive})`);

  // Per-side effects on samples this small must shrink to nothing.
  check(rs.sideReliability < 0.35, `splits: per-side weather edges are mostly noise and are shrunk (reliability ${rs.sideReliability})`);
  check(rs.sides.every((r) => Math.abs(r.edge) <= Math.abs(r.raw) + 1e-9), 'splits: every side edge is shrunk toward zero, never away');
  check(computeWeatherSplits(real.slice(0, 20), NOW).league.length === 0, 'splits: too few games measures nothing');
  check(computeWeatherSplits([], NOW).games === 0, 'splits: no games yields nothing');
}

// ---- watching a game -------------------------------------------------------
console.log('\n— How much game is left');
{
  const nba = profileFor('nba'), mlbP = profileFor('mlb'), soccer = profileFor('epl'), mbbP = profileFor('mbb');
  const at = (period: number, clockSeconds: number | null, bottomHalf?: boolean): LiveState =>
    ({ period, clockSeconds, bottomHalf, homeScore: 0, awayScore: 0 });

  check(Math.abs(fractionRemaining(at(1, 720), nba) - 1) < 1e-9, 'clock: tip-off is a whole game');
  check(Math.abs(fractionRemaining(at(3, 360), nba) - 0.375) < 1e-9, 'clock: halfway through the 3rd leaves 37.5%');
  check(Math.abs(fractionRemaining(at(4, 0), nba)) < 1e-9, 'clock: no time on the 4th-quarter clock leaves nothing');
  // College basketball is two twenty-minute halves, not four quarters. Reading it
  // off the NBA's shape would report the wrong half of the game.
  check(Math.abs(fractionRemaining(at(2, 600), mbbP) - 0.25) < 1e-9, 'clock: college basketball is halves, not quarters');
  check(fractionRemaining(at(5, 120), nba) > 0 && fractionRemaining(at(5, 120), nba) < 0.1, 'clock: overtime is a sliver, not nothing');
  // Baseball has no clock, so progress is innings and halves.
  check(Math.abs(fractionRemaining(at(1, null, false), mlbP) - 1) < 1e-9, 'innings: the top of the 1st is a whole game');
  check(Math.abs(fractionRemaining(at(7, null, false), mlbP) - 3 / 9) < 1e-9, 'innings: the top of the 7th leaves three');
  check(Math.abs(fractionRemaining(at(7, null, true), mlbP) - 2.5 / 9) < 1e-9, 'innings: the bottom of the 7th leaves two and a half');
  check(Math.abs(fractionRemaining(at(1, 2700), soccer) - 1) < 1e-9, 'clock: kick-off is a whole match');
  // A clock sport whose clock did not arrive must degrade, not freeze.
  const noClock = fractionRemaining(at(3, null), nba);
  check(noClock > 0.2 && noClock < 0.4, `clock: a missing clock falls back to mid-period (${noClock.toFixed(3)})`);
}

console.log('\n— Live win probability');
{
  const nba = profileFor('nba'), mlbP = profileFor('mlb'), soccer = profileFor('epl');
  const evenNba = { projectedHome: 112, projectedAway: 110 };
  const evenMlb = { projectedHome: 4.4, projectedAway: 4.2 };
  const evenSoc = { projectedHome: 1.5, projectedAway: 1.3 };

  // Tip-off should land near the pre-game number, not somewhere new.
  const tip = liveWinProbability({ period: 1, clockSeconds: 720, homeScore: 0, awayScore: 0 }, evenNba, nba);
  check(tip.homeWinPct > 50 && tip.homeWinPct < 62, `live: tip-off sits near the pre-game number (${tip.homeWinPct}%)`);
  check(Math.abs(tip.homeWinPct + tip.awayWinPct - 100) < 0.2, 'live: the two sides sum to 100');

  // The same lead is worth more the later it is. This is the whole point.
  const early = liveWinProbability({ period: 1, clockSeconds: 600, homeScore: 6, awayScore: 0 }, evenNba, nba).homeWinPct;
  const late = liveWinProbability({ period: 4, clockSeconds: 60, homeScore: 6, awayScore: 0 }, evenNba, nba).homeWinPct;
  check(late > early, `live: six up is worth more late than early (${early}% -> ${late}%)`);
  // Confident, but not certain: the endgame floor is what keeps this off 100.
  check(late > 92 && late < 99, `live: six up with a minute left is likely, not certain (${late}%)`);
  const twoUp = liveWinProbability({ period: 4, clockSeconds: 60, homeScore: 2, awayScore: 0 }, evenNba, nba).homeWinPct;
  check(twoUp > 60 && twoUp < 82, `live: two up with a minute left is far from safe (${twoUp}%)`);
  const twentyUp = liveWinProbability({ period: 4, clockSeconds: 60, homeScore: 20, awayScore: 0 }, evenNba, nba).homeWinPct;
  check(twentyUp > 99, `live: twenty up with a minute left is over (${twentyUp}%)`);
  check(early < 80, `live: six up in the 1st is not (${early}%)`);

  // Monotonic in the lead.
  const ladder = [-10, -4, 0, 4, 10].map((l) =>
    liveWinProbability({ period: 3, clockSeconds: 300, homeScore: 50 + l, awayScore: 50 }, evenNba, nba).homeWinPct);
  check(ladder.every((v, i) => i === 0 || v >= ladder[i - 1]), `live: a bigger lead never lowers the chance (${ladder.join(' ')})`);

  // Settled games.
  const won = liveWinProbability({ period: 4, clockSeconds: 0, homeScore: 101, awayScore: 99 }, evenNba, nba);
  check(won.homeWinPct === 100 && !won.live, 'live: a finished win reads as won and not live');
  const lost = liveWinProbability({ period: 4, clockSeconds: 0, homeScore: 99, awayScore: 101 }, evenNba, nba);
  check(lost.homeWinPct === 0 && !lost.live, 'live: a finished loss reads as lost');
  // Level at the end is a draw in soccer and extra time everywhere else.
  const drawn = liveWinProbability({ period: 2, clockSeconds: 0, homeScore: 1, awayScore: 1 }, evenSoc, soccer);
  check(drawn.drawPct === 100 && !drawn.live, 'live: level at full time in soccer is a draw, not a coin flip');
  const extras = liveWinProbability({ period: 9, clockSeconds: null, bottomHalf: true, homeScore: 3, awayScore: 3 }, evenMlb, mlbP);
  check(extras.live && Math.abs(extras.homeWinPct - 50) < 8, `live: level after nine is extra innings, near even (${extras.homeWinPct}%)`);

  // Soccer: a draw is a real outcome mid-match and the three sum to 100.
  const mid = liveWinProbability({ period: 2, clockSeconds: 900, homeScore: 1, awayScore: 1 }, evenSoc, soccer);
  check(mid.drawPct != null && mid.drawPct > 25, `live: a tied match late still has a big draw chance (${mid.drawPct}%)`);
  check(Math.abs(mid.homeWinPct + mid.awayWinPct + (mid.drawPct ?? 0) - 100) < 0.3, 'live: three soccer outcomes sum to 100');
  // Baseball has no draw, so the tie mass has to go somewhere rather than vanish.
  const tiedMlb = liveWinProbability({ period: 8, clockSeconds: null, homeScore: 2, awayScore: 2 }, evenMlb, mlbP);
  check(tiedMlb.drawPct === undefined, 'live: baseball reports no draw');
  check(Math.abs(tiedMlb.homeWinPct + tiedMlb.awayWinPct - 100) < 0.3, 'live: and its two sides still sum to 100');

  // A big late baseball lead must be near-certain; the Poisson sum has to hold up.
  const bigLate = liveWinProbability({ period: 9, clockSeconds: null, bottomHalf: false, homeScore: 9, awayScore: 2 }, evenMlb, mlbP);
  check(bigLate.homeWinPct > 98, `live: seven up in the 9th is all but over (${bigLate.homeWinPct}%)`);
  // And a one-run 9th should not be, which is where a normal curve would have lied.
  const oneRun = liveWinProbability({ period: 9, clockSeconds: null, bottomHalf: false, homeScore: 3, awayScore: 2 }, evenMlb, mlbP);
  check(oneRun.homeWinPct > 60 && oneRun.homeWinPct < 92, `live: one up in the 9th is likely, not certain (${oneRun.homeWinPct}%)`);

  // Nothing anywhere should produce a NaN or escape the range.
  let bad = 0;
  for (const key of ['nba', 'mlb', 'epl', 'nhl', 'wnba', 'mbb'] as const) {
    const pr = profileFor(key);
    for (let period = 1; period <= pr.regulationPeriods + 1; period++) {
      for (const clock of [pr.periodSeconds, pr.periodSeconds != null ? 0 : null, null]) {
        for (const lead of [-20, -1, 0, 1, 20]) {
          const r = liveWinProbability({ period, clockSeconds: clock, bottomHalf: period % 2 === 0, homeScore: 50 + lead, awayScore: 50 }, { projectedHome: pr.baseTotal / 2, projectedAway: pr.baseTotal / 2 }, pr);
          const parts = [r.homeWinPct, r.awayWinPct, ...(r.drawPct != null ? [r.drawPct] : [])];
          if (parts.some((v) => !Number.isFinite(v) || v < 0 || v > 100)) bad++;
          if (Math.abs(parts.reduce((a, b) => a + b, 0) - 100) > 0.5) bad++;
        }
      }
    }
  }
  check(bad === 0, `live: every state across six leagues is finite, in range and sums to 100 (${bad} bad)`);
}

// ---- temperature, continuously ---------------------------------------------
console.log('\n— Temperature');
{
  const mlbP = profileFor('mlb'), nbaP = profileFor('nba');
  const base = {
    home: { id: 'h', rating: 1500, attack: 1, defence: 1 },
    away: { id: 'a', rating: 1500, attack: 1, defence: 1 },
    neutral: false, weather: null as any, marketWeight: 0,
  };
  const at = (tempF: number | null, weather: any = null) => project({ ...base, weather, tempF }, mlbP).total;
  const flat = at(null);

  check(Math.abs(at(72) - flat) < 0.01, `temp: the reference temperature is a no-op (${at(72).toFixed(2)} vs ${flat.toFixed(2)})`);
  check(at(90) > at(72) && at(72) > at(55), `temp: hotter scores more, monotonically (${at(55).toFixed(2)} / ${at(72).toFixed(2)} / ${at(90).toFixed(2)})`);
  /*
   * The defect this replaces: the bucket table gave every temperature from 33F to
   * 87F the same number, so these two games were identical.
   */
  check(at(85) - at(60) > 0.3, `temp: 60F and 85F are no longer the same game (${(at(85) - at(60)).toFixed(2)} runs apart)`);
  // Sized to close the measured gap without reaching past it.
  const perDegree = (at(90) - at(60)) / 30;
  check(perDegree > 0.015 && perDegree < 0.029, `temp: the slope sits under what the model still gets wrong (${perDegree.toFixed(4)} runs/F)`);

  // Bounded, and no double counting with the buckets it supersedes.
  check(at(130) < flat * 1.13 && at(-40) > flat * 0.85, 'temp: absurd readings are clamped');
  check(Math.abs(at(200) - flat) < 0.01 && Math.abs(at(-100) - flat) < 0.01, 'temp: an impossible reading is ignored, not clamped into a big effect');
  const hotBucketOnly = project({ ...base, weather: 'heat' }, mlbP).total;
  const hotWithTemp = project({ ...base, weather: 'heat', tempF: 92 }, mlbP).total;
  check(Math.abs(hotWithTemp - at(92)) < 0.01, 'temp: with a reading in hand the heat bucket stands down, so no degree counts twice');
  check(hotBucketOnly > flat, 'temp: without a reading the old bucket still does its job');
  // Rain and wind are separate effects and must survive alongside it.
  const rainy = project({ ...base, weather: 'rain', tempF: 72 }, mlbP).total;
  check(rainy < at(72), 'temp: rain still suppresses scoring when a temperature is known');

  // Unmeasured sports get nothing, which is the point.
  const nbaBase = { ...base, home: { id: 'h', rating: 1500, attack: 1, defence: 1 } };
  check(project({ ...nbaBase, tempF: 95 }, nbaP).total === project({ ...nbaBase, tempF: 40 }, nbaP).total, 'temp: a sport nobody measured gets no temperature effect');
}

// ---- the conviction tier ----------------------------------------------------
console.log('\n— Conviction');
{
  // n graded games at a given confidence, a given number of them won.
  const make = (specs: { conf: number; n: number; won: number }[]) =>
    specs.flatMap((sp, si) => Array.from({ length: sp.n }, (_, i) => ({
      id: `g${si}-${i}`, season: 2026, week: 1, gameType: 'regular',
      kickoff: `2026-0${1 + (i % 9)}-01T00:00:00.000Z`,
      awayId: 'a', homeId: 'h', neutralSite: false,
      homeWinPct: sp.conf, awayWinPct: 100 - sp.conf,
      projectedHome: 5, projectedAway: 4, spread: -1, total: 9,
      marketHomeSpread: null, marketTotal: null,
      predictedAt: '2026-01-01T00:00:00.000Z', updates: 1,
      status: 'final' as const, lockedAt: null,
      result: {
        homeScore: 1, awayScore: 0, suCorrect: i < sp.won,
        ats: null, ou: null, brier: 0.2, spreadError: 0, totalError: 0,
      },
    })));

  // Wilson's 95% interval for 9/10 is [0.596, 0.982]; the lower end is the bar.
  check(Math.abs(wilsonFloor(9, 10) - 0.596) < 0.005, `conviction: nine from ten has a floor near 60% (${wilsonFloor(9, 10).toFixed(3)})`);
  check(Math.abs(wilsonFloor(1, 1) - 0.2065) < 0.01, `conviction: a single win proves almost nothing (${wilsonFloor(1, 1).toFixed(3)})`);
  check(wilsonFloor(70, 100) > wilsonFloor(7, 10), 'conviction: the same rate on more games has a higher floor');
  check(wilsonFloor(0, 0) === 0, 'conviction: no games has no floor');

  // A threshold is only certified once the sample can support it.
  const thin = gradedOnly(make([{ conf: 80, n: 10, won: 10 }]));
  check(chooseThreshold(thin, 0.7) === null, 'conviction: ten from ten certifies nothing');
  const plenty = gradedOnly(make([{ conf: 80, n: 200, won: 170 }]));
  check(chooseThreshold(plenty, 0.7) !== null, 'conviction: 170 from 200 does');

  /*
   * The lowest qualifying threshold wins, not the prettiest. A tier chosen for
   * the best-looking rate ends up tiny and overstated at once.
   */
  const mixed = gradedOnly(make([
    { conf: 62, n: 200, won: 160 },  // 80% -- qualifies, and covers far more
    { conf: 90, n: 40, won: 40 },    // 100% -- prettier, on a tenth of the games
  ]));
  const t = chooseThreshold(mixed, 0.7);
  check(t != null && t <= 62, `conviction: the widest qualifying tier is taken, not the flashiest (${t})`);

  /*
   * Regression: bestAvailable compared a fraction against a percentage, so the
   * first qualifying threshold silently won every time and a real 74% tier was
   * reported as the 59% one underneath it.
   */
  const layered = gradedOnly(make([
    { conf: 55, n: 120, won: 60 },   // 50% at the bottom, and the first to qualify
    { conf: 75, n: 60, won: 48 },    // 80% higher up -- this is the answer
  ]));
  const best = bestAvailable(layered, 30);
  check(best != null && best.rate > 70, `conviction: the best tier is found, not merely the first (${best?.rate}% at ${best?.threshold}%+)`);
  check(best != null && best.threshold >= 56, 'conviction: and it is the higher threshold that carries it');

  // What it would take to prove a rate.
  check(picksToCertify(0.7, 0.7) === null && picksToCertify(0.6, 0.7) === null, 'conviction: nothing at or below target needs proving');
  const near = picksToCertify(0.72, 0.7)!, far = picksToCertify(0.9, 0.7)!;
  check(near > far, `conviction: a rate close to the target takes far more games to prove (${near} vs ${far})`);
  check(far > 0 && far < 100, `conviction: a rate well clear of it takes few (${far})`);

  // The honest report on a league that cannot support a tier.
  const c = computeConviction(make([{ conf: 55, n: 40, won: 20 }]), 0.7, '2026-09-25T00:00:00.000Z');
  check(c.threshold === null && c.graded === 40, 'conviction: a league with no qualifying tier says so');
  check(/clears/.test(c.note), `conviction: and explains why (${c.note})`);
}

// ---- who is actually in the league -----------------------------------------
console.log('\n— League membership');
{
  const side = (id: string, name: string, placeholder = false): EspnSide => ({
    id, name, short: name, abbr: name.slice(0, 3).toUpperCase(), logoUrl: null,
    colors: { primary: '#000000', secondary: '#ffffff' }, placeholder,
  });
  const row = (id: string, abbr: string): EspnTeamRow => ({
    id, abbr, name: abbr, short: abbr, group: '', divisionId: null, colors: { primary: '#000000', secondary: '#ffffff' },
    logoUrl: null, record: null, rank: null,
  });
  const ev = (home: EspnSide, away: EspnSide, date = '2026-03-01T00:00:00Z') =>
    ({ date, home, away, homeId: home.id, awayId: away.id } as unknown as EspnEvent);

  // The real shape of the fault: a listed club that never plays, and a playing
  // club that was never listed.
  const listed = [row('1', 'ARS'), row('2', 'CHE'), row('99', 'IPS')];
  const fixtures = [
    ...Array.from({ length: 30 }, (_, i) => ev(side('1', 'Arsenal'), side('2', 'Chelsea'), `2026-03-${String((i % 28) + 1).padStart(2, '0')}T00:00:00Z`)),
    ...Array.from({ length: 17 }, () => ev(side('3', 'Burnley'), side('1', 'Arsenal'))),
  ];
  const r = reconcileMembers(listed, fixtures);
  check(r.adopted.length === 1 && r.adopted[0].name === 'Burnley', `members: a club the fixtures know is adopted (${r.adopted.map((t) => t.name).join(',')})`);
  check(r.ghosts.length === 1 && r.ghosts[0].abbr === 'IPS', `members: a club that plays nobody is named (${r.ghosts.map((t) => t.abbr).join(',')})`);
  check(r.adopted[0].record === null && r.adopted[0].rank === null, 'members: an adopted club starts with no record to its name');

  /*
   * The one that must not be adopted. A playoff fixture with an unfilled slot is
   * a real game with nobody in it yet; a club called TBD in the ratings and the
   * standings would be worse than the missing fixture.
   */
  const bracket = [
    ...Array.from({ length: 50 }, () => ev(side('1', 'Arsenal'), side('2', 'Chelsea'))),
    ev(side('', 'TBD', true), side('', 'TBD', true), '2026-09-29T00:00:00Z'),
    ev(side('1', 'Arsenal'), side('', 'TBD', true), '2026-09-30T00:00:00Z'),
  ];
  const b = reconcileMembers([row('1', 'ARS'), row('2', 'CHE')], bracket);
  check(b.adopted.length === 0, `members: an unfilled bracket slot is never adopted as a club (${b.adopted.length})`);
  check(b.pending.length === 2, `members: but the fixture waiting on it is reported (${b.pending.length})`);
  check(b.pending[0].date === '2026-09-29', `members: with its date (${b.pending[0].date})`);

  /*
   * The fixture that started all this. The WNBA's first round is scheduled for
   * the 27th and MLB's for the 29th, and both arrive named "TBD @ TBD" until
   * seeding is final. They must reach the board as real fixtures -- a league
   * whose playoff schedule is published everywhere else should not read as
   * having nothing coming up -- while never becoming clubs.
   */
  const pendingOnly = reconcileMembers([row('1', 'ARS'), row('2', 'CHE')], [
    ...Array.from({ length: 50 }, () => ev(side('1', 'Arsenal'), side('2', 'Chelsea'))),
    ev(side('', 'TBD', true), side('', 'TBD', true), '2026-09-27T00:00:00Z'),
  ]);
  check(pendingOnly.pending.length === 1 && pendingOnly.adopted.length === 0,
    'members: a fixture awaiting a draw is reported, and creates no club');
  check(pendingOnly.ghosts.length === 0, 'members: and does not make anyone else a phantom');

  // A season that has not begun has no fixtures to judge anyone by.
  const preseason = reconcileMembers([row('1', 'ARS'), row('2', 'CHE')], []);
  check(preseason.ghosts.length === 0, 'members: before a ball is kicked nobody is a phantom');
  check(reconcileMembers([row('1', 'ARS')], fixtures).ghosts.length === 0, 'members: a club that does play is not a phantom');
  // Idempotent: adopting twice must not duplicate.
  const twice = reconcileMembers(listed, [...fixtures, ...fixtures]);
  check(twice.adopted.length === 1, `members: a club is adopted once however many games it plays (${twice.adopted.length})`);
}

// ---- the playoff bracket ----------------------------------------------------
console.log('\n— Playoff series');
{
  const mlbP = profileFor('mlb');
  const g = (id: string, kickoff: string, homeId: string, awayId: string, hs: number | null = null, as: number | null = null): PlayoffGame =>
    ({ id, kickoff, gameType: 'postseason', homeId, awayId, homeScore: hs, awayScore: as });

  // A best-of-five at 2-0, with the rest still to play.
  const games: PlayoffGame[] = [
    g('1', '2026-10-01T00:00Z', 'A', 'B', 5, 3),
    g('2', '2026-10-02T00:00Z', 'A', 'B', 4, 1),
    g('3', '2026-10-04T00:00Z', 'B', 'A'),
    g('4', '2026-10-05T00:00Z', 'B', 'A'),
    // A regular-season meeting between the same two must not join the series.
    { id: 'r', kickoff: '2026-06-01T00:00Z', gameType: 'regular', homeId: 'A', awayId: 'B', homeScore: 2, awayScore: 1 },
  ];
  const { series } = seriesFromGames(games, 'mlb');
  check(series.length === 1, `bracket: repeated postseason meetings are one series (${series.length})`);
  check(series[0].homeWins === 2 && series[0].awayWins === 0, `bracket: the series score is read from the games (${series[0].homeWins}-${series[0].awayWins})`);
  check(series[0].remaining.length === 2, `bracket: only unplayed games are left to predict (${series[0].remaining.length})`);
  // MLB opens with the Wild Card best-of-three; the five comes a round later.
  check(series[0].bestOf === 3, `bracket: baseball opens with a best-of-three (${series[0].bestOf})`);
  // The one that matters for correctness: a win by the road side in a game held
  // at the other ground still counts for the right team.
  // B wins twice: once away at A's ground, once at home. The series is keyed on
  // A hosting game one, so both have to land on B regardless of which ground.
  const flipped = seriesFromGames([
    g('1', '2026-10-01T00:00Z', 'A', 'B', 1, 9),
    g('2', '2026-10-04T00:00Z', 'B', 'A', 9, 1),
  ], 'mlb');
  check(flipped.series[0].awayWins === 2 && flipped.series[0].homeWins === 0,
    `bracket: wins follow the team, not the ground (${flipped.series[0].homeWins}-${flipped.series[0].awayWins})`);
  // And the mirror: A wins one at home and one away.
  const split = seriesFromGames([
    g('1', '2026-10-01T00:00Z', 'A', 'B', 9, 1),
    g('2', '2026-10-04T00:00Z', 'B', 'A', 1, 9),
  ], 'mlb');
  check(split.series[0].homeWins === 2 && split.series[0].awayWins === 0,
    `bracket: and the same in reverse (${split.series[0].homeWins}-${split.series[0].awayWins})`);
  // A genuine split reads as a split.
  const even2 = seriesFromGames([
    g('1', '2026-10-01T00:00Z', 'A', 'B', 9, 1),
    g('2', '2026-10-04T00:00Z', 'B', 'A', 9, 1),
  ], 'mlb');
  check(even2.series[0].homeWins === 1 && even2.series[0].awayWins === 1,
    `bracket: two home wins by different sides is one apiece (${even2.series[0].homeWins}-${even2.series[0].awayWins})`);
  check(seriesFromGames([], 'mlb').series.length === 0, 'bracket: no postseason yields no series');

  /*
   * Series length belongs to the league, not the sport. Reading the NBA off a
   * shared "basketball" entry reported a series that finished 4-3 as a
   * best-of-three, which cannot happen, and turned a single-elimination college
   * tournament into seventy-seven best-of-three ties all somehow still alive.
   */
  const nbaSeven = seriesFromGames([
    g('1', '2026-04-20T00:00Z', 'A', 'B', 110, 100),
    g('2', '2026-04-22T00:00Z', 'A', 'B', 99, 101),
  ], 'nba');
  check(nbaSeven.series[0].bestOf === 7, `bracket: the NBA plays best-of-seven from the first round (${nbaSeven.series[0].bestOf})`);
  const wnbaThree = seriesFromGames([g('1', '2026-09-14T00:00Z', 'A', 'B', 80, 70)], 'wnba');
  check(wnbaThree.series[0].bestOf === 3, `bracket: the WNBA opens with a best-of-three (${wnbaThree.series[0].bestOf})`);
  // Single elimination: one game settles it outright.
  const college = seriesFromGames([g('1', '2026-03-19T00:00Z', 'A', 'B', 70, 60)], 'mbb');
  check(college.series[0].bestOf === 1, `bracket: a college tournament tie is one game (${college.series[0].bestOf})`);
  const collegeOdds = simulateBracket({
    league: 'mbb', profile: profileFor('mbb'),
    teams: new Map([['A', { id: 'A', seed: 1, rating: 1600 }], ['B', { id: 'B', seed: 16, rating: 1400 }]]),
    series: college.series,
  }, 'now');
  check(collegeOdds.series[0].settled, 'bracket: and winning it once wins it');
  // Rounds separate properly when a tournament plays them two days apart.
  const twoRounds = seriesFromGames([
    g('1', '2026-03-19T00:00Z', 'A', 'B', 70, 60),
    g('2', '2026-03-19T00:00Z', 'C', 'D', 70, 60),
    g('3', '2026-03-26T00:00Z', 'A', 'C', 70, 60),
  ], 'mbb');
  check(new Set(twoRounds.series.map((x) => x.round)).size === 2,
    `bracket: a week later is the next round, not the same one (${[...new Set(twoRounds.series.map((x) => x.round))].join('/')})`);

  /*
   * Spotting a playoff at all. ESPN's numeric type is the intended signal and it
   * is simply missing on some leagues -- the WNBA played an entire postseason
   * and every game of it came back untyped, which is why one signal is not
   * enough.
   */
  const ev = (seasonType: number | null, seasonSlug: string | null, title: string | null) => ({ seasonType, seasonSlug, title });
  check(isPostseason(ev(3, null, null)), 'postseason: the numeric type is believed');
  check(isPostseason(ev(null, 'post-season', null)), 'postseason: the slug is believed when the number is missing');
  check(isPostseason(ev(null, null, 'WNBA Finals - Game 3')), 'postseason: and the fixture name when both are');
  check(isPostseason(ev(null, null, 'NLDS Game 1')), 'postseason: a division series is one');
  check(isPostseason(ev(null, null, 'Western Conference Finals')), 'postseason: a conference final is one');
  check(isPostseason(ev(null, null, 'Wild Card Round')), 'postseason: a wild card game is one');
  check(!isPostseason(ev(2, null, 'Boston Red Sox at New York Yankees')), 'postseason: an ordinary fixture is not');
  check(!isPostseason(ev(2, 'regular-season', null)), 'postseason: nor is a regular-season slug');
  check(!isPostseason(ev(1, null, null)), 'postseason: nor is preseason');
  check(!isPostseason(ev(null, null, null)), 'postseason: nothing known means no claim');
  // Word boundaries, so "Finalissima" and "Semifinalist" are not playoffs.
  check(!isPostseason(ev(2, null, 'Copa Finalissima')), 'postseason: a word merely containing "final" is not a final');

  console.log('\n— Bracket odds');
  const teams = new Map<string, BracketTeam>([
    ['A', { id: 'A', seed: 1, rating: 1600 }],
    ['B', { id: 'B', seed: 4, rating: 1500 }],
  ]);
  const one = (st: Partial<SeriesState> = {}): SeriesState =>
    ({ id: 'A|B', round: 'First round', bestOf: 5, homeId: 'A', awayId: 'B', homeWins: 0, awayWins: 0, remaining: [], ...st });

  const even = simulateBracket({ league: 'mlb', profile: mlbP, teams, series: [one()] }, 'now');
  check(even.series[0].homePct > 50, `bracket: the stronger, home side is favoured (${even.series[0].homePct}%)`);
  check(Math.abs(even.series[0].homePct + even.series[0].awayPct - 100) < 0.2, 'bracket: the two sides sum to 100');

  // Standing at 2-0 in a best-of-five is nearly over, and must be reflected.
  const ahead = simulateBracket({ league: 'mlb', profile: mlbP, teams, series: [one({ homeWins: 2 })] }, 'now');
  check(ahead.series[0].homePct > even.series[0].homePct + 20, `bracket: two up in a five is worth a lot (${even.series[0].homePct}% -> ${ahead.series[0].homePct}%)`);
  check(ahead.series[0].gamesLeft === 3, `bracket: and three games could still be needed (${ahead.series[0].gamesLeft})`);

  /*
   * Nothing already decided is re-predicted. A finished series is 100/0, not a
   * model opinion about games everybody has already watched.
   */
  const done = simulateBracket({ league: 'mlb', profile: mlbP, teams, series: [one({ homeWins: 3 })] }, 'now');
  check(done.series[0].settled && done.series[0].homePct === 100 && done.series[0].gamesLeft === 0,
    'bracket: a series already won is reported won, not re-rolled');
  const lost = simulateBracket({ league: 'mlb', profile: mlbP, teams, series: [one({ awayWins: 3 })] }, 'now');
  check(lost.series[0].settled && lost.series[0].homePct === 0, 'bracket: and one already lost is lost');

  // A trailing side is not written off while it can still win.
  const behind = simulateBracket({ league: 'mlb', profile: mlbP, teams, series: [one({ awayWins: 2 })] }, 'now');
  check(behind.series[0].homePct > 0 && behind.series[0].homePct < 30, `bracket: two down is bad, not over (${behind.series[0].homePct}%)`);

  // An undrawn round means no title odds rather than invented ones.
  const partial = simulateBracket({ league: 'mlb', profile: mlbP, teams, series: [one()], undrawn: ['Finals'] }, 'now');
  check(partial.title.length === 0, 'bracket: an undrawn round yields no title odds rather than a guess');
  check(even.title.length > 0 && Math.abs(even.title.reduce((a, b) => a + b.pct, 0) - 100) < 1,
    `bracket: a fully drawn bracket crowns somebody, and the odds sum to 100 (${even.title.reduce((a, b) => a + b.pct, 0)})`);

  // Determinism: the same bracket twice must not wobble.
  const again = simulateBracket({ league: 'mlb', profile: mlbP, teams, series: [one()] }, 'now');
  check(again.series[0].homePct === even.series[0].homePct, 'bracket: the same state gives the same number twice');

  check(gameProbability({ id: 'A', seed: 1, rating: 1600 }, { id: 'B', seed: 8, rating: 1400 }, mlbP) > 0.5, 'bracket: a big rating gap favours the better side');
  check(Math.abs(gameProbability({ id: 'A', seed: 1, rating: 1500 }, { id: 'B', seed: 2, rating: 1500 }, mlbP, true) - 0.5) < 0.01, 'bracket: two equals at a neutral ground are even');
}

// ---- what a parlay is made of ----------------------------------------------
console.log('\n— Parlay anatomy');
{
  const leg = (label: string, pct: number, american: number | null = null, gameId = label): ParlayLeg =>
    ({ key: label, gameId, label, prob: pct / 100, american });

  /*
   * The slip that prompted this: thirty legs offered at 901.6x. Multiplied out
   * the true odds are 1 in 1,546, so the fair price is 1,546x and the book is
   * keeping 42% of the stake — a gap nothing on the screen was showing.
   */
  const real = [92, 82, 82, 82, 97, 84, 99, 58, 92, 48, 78, 96, 56, 84, 76, 62, 89, 70, 67, 78,
    93, 92, 97, 53, 82, 78, 64, 98, 83, 78].map((pct, i) => leg(`L${i}`, pct));
  const a = anatomy(real)!;
  check(Math.round(a.oneIn) === 1546, `parlay: thirty legs is 1 in ${Math.round(a.oneIn)}`);
  check(Math.abs(a.fairMultiple - 1545.7) < 1, `parlay: the fair payout is ${a.fairMultiple.toFixed(1)}x, not 901.6x`);
  check(a.ladder.length === 30 && a.ladder[29].prob < a.ladder[0].prob, 'parlay: the ladder runs the whole slip');
  // The cliff: ten legs is still a coin flip, thirty is a lottery.
  check(a.ladder[9].prob > 0.5 && a.ladder[29].prob < 0.001,
    `parlay: ten legs ${(a.ladder[9].prob * 100).toFixed(0)}% -> thirty legs ${(a.ladder[29].prob * 100).toFixed(3)}%`);
  check(a.ladder.every((r, i) => i === 0 || r.prob <= a.ladder[i - 1].prob), 'parlay: the ladder only ever falls');
  check(a.drags[0].prob === 0.48 && Math.abs(a.drags[0].divisor - 2.083) < 0.01,
    `parlay: the 48% leg is named as the biggest drag, halving the ticket (${a.drags[0].divisor.toFixed(2)}x)`);
  check(a.deadWeight.some((d) => d.prob === 0.99) && a.deadWeight.every((d) => d.addsPct < 0.05),
    `parlay: legs too short to buy payout are named (${a.deadWeight.length} of them)`);

  /*
   * The hold, which is the number the whole thing exists for.
   *
   * Each leg is priced at its fair odds less a per-leg cut, because that is how
   * a book actually prices one. Pricing every leg at a flat -110 instead — my
   * first attempt — pairs a 92% favourite with a line implying 52%, which is not
   * a hold at all but enormous value, and it duly reported a hold of minus
   * seventeen million per cent.
   *
   * The point of the fixture is that a small cut compounds exactly as the
   * probabilities do: 1.8% a leg over thirty legs is 42% of the stake, which is
   * what the ticket that prompted all this was really charging.
   */
  const shaded = (pct: number, cutPerLeg: number): number => {
    // Clamped, because a flat cut is bigger than the whole margin on a very
    // short price: 1.8% off a 99% leg leaves a return below the stake, which no
    // book offers and which sends the conversion below to a positive price on a
    // near-certainty. Real books floor these around -10000 and take their cut on
    // the longer legs instead.
    const totalReturn = Math.max(1.01, (100 / pct) * (1 - cutPerLeg));
    const profit = totalReturn - 1;
    return profit >= 1 ? Math.round(profit * 100) : -Math.round(100 / profit);
  };

  // Twenty even legs, so the compounding is visible without the clamp muddying
  // it: a 3% cut a leg is 46% of the stake over twenty, and 11% over four.
  const even = (n: number) => Array.from({ length: n }, (_, i) => leg(`E${i}`, 70, shaded(70, 0.03)));
  const twenty = anatomy(even(20))!;
  const four = anatomy(even(4))!;
  check(twenty.hold != null && Math.abs((twenty.hold ?? 0) - (1 - 0.97 ** 20)) < 0.02,
    `parlay: a 3% cut a leg compounds to ${((twenty.hold ?? 0) * 100).toFixed(0)}% over twenty legs`);
  check(four.hold != null && Math.abs((four.hold ?? 0) - (1 - 0.97 ** 4)) < 0.02,
    `parlay: and only ${((four.hold ?? 0) * 100).toFixed(0)}% over four`);
  check((twenty.hold ?? 0) > (four.hold ?? 0) * 3,
    'parlay: the hold grows with the legs, which is the thing worth showing');
  check(twenty.bookMultiple != null && twenty.bookMultiple! < twenty.fairMultiple,
    `parlay: the book pays under fair (${twenty.bookMultiple?.toFixed(0)}x vs ${twenty.fairMultiple.toFixed(0)}x)`);

  // And the mixed real-world slip, where the clamp does bite on the short legs.
  const PCTS = [92, 82, 82, 82, 97, 84, 99, 58, 92, 48, 78, 96, 56, 84, 76, 62, 89, 70, 67, 78,
    93, 92, 97, 53, 82, 78, 64, 98, 83, 78];
  const h = anatomy(PCTS.map((pct, i) => leg(`P${i}`, pct, shaded(pct, 0.018))))!;
  check(h.hold != null && h.hold! > 0.2, `parlay: the real slip's shape still shows a real hold (${((h.hold ?? 0) * 100).toFixed(0)}%)`);
  check(h.bookMultiple != null && h.bookMultiple! < h.fairMultiple, 'parlay: and still pays under fair');

  // A book actually paying over the odds must read as negative hold, not hidden.
  const generous = [leg('A', 50, 150), leg('B', 50, 150)];
  const gh = anatomy(generous)!;
  check(gh.hold != null && gh.hold < 0, `parlay: a book paying over the odds shows a negative hold (${((gh.hold ?? 0) * 100).toFixed(0)}%)`);

  // Fair coin legs: two 50s are 1 in 4, and the fair payout is 4x.
  const coins = [leg('A', 50), leg('B', 50)];
  const c = anatomy(coins)!;
  check(Math.abs(c.oneIn - 4) < 1e-9 && Math.abs(c.fairMultiple - 4) < 1e-9,
    `parlay: two coin flips are 1 in ${c.oneIn} at ${c.fairMultiple}x`);
  check(c.drags.length === 2, 'parlay: both coin flips count as drags');
  check(c.deadWeight.length === 0, 'parlay: and neither is dead weight');

  /*
   * What the slip actually puts on screen. A number that is right and rendered
   * as "1 in 0.0" is still wrong to the reader, and that is the half that never
   * gets checked.
   */
  const L = anatomyLabels(a);
  check(L.oneIn === '1 in 1,546', `labels: the odds read "${L.oneIn}"`);
  check(L.fair === '1,546x', `labels: the fair payout reads "${L.fair}"`);
  check(L.book === '\u2014' && L.hold === '\u2014', 'labels: with no book price, a dash rather than a zero');
  const priced = anatomyLabels(anatomy(PCTS.map((pct, i) => leg(`Q${i}`, pct, shaded(pct, 0.018))))!);
  check(/^\d/.test(priced.book) && priced.book.endsWith('x'), `labels: a priced slip shows what the book pays ("${priced.book}")`);
  check(priced.hold.endsWith('%'), `labels: and what they keep ("${priced.hold}")`);
  // A short slip must not be dressed up with thousands separators it has not earned.
  const small = anatomyLabels(anatomy([leg('A', 60), leg('B', 60)])!);
  check(small.oneIn === '1 in 2.8' && small.fair === '2.8x', `labels: a two-leg slip reads "${small.oneIn}" at ${small.fair}`);
  // The ladder switches units exactly where a percentage stops being readable.
  check(ladderLabel(0.5) === '50.0%' && ladderLabel(0.0123) === '1.2%', 'labels: the ladder shows percentages while they mean something');
  check(ladderLabel(0.00064696) === '1 in 1,546', `labels: and switches to "1 in N" once they do not (${ladderLabel(0.00064696)})`);
  check(ladderLabel(0.01) === '1.0%', 'labels: the switch happens at one per cent, not before');

  // Nothing to say about a single leg or an empty slip.
  check(anatomy([leg('A', 60)]) === null, 'parlay: one leg is not a parlay');
  check(anatomy([]) === null, 'parlay: an empty slip has no anatomy');

  // The anatomy must agree with the pricing it is built from, haircut and all.
  const sameGame = [leg('A', 60, -110, 'g1'), leg('B', 55, -110, 'g1'), leg('C', 70, -110, 'g2')];
  const sg = parlay(sameGame);
  const sa = anatomy(sameGame)!;
  check(Math.abs(sa.oneIn - 1 / sg.prob) < 1e-9, 'parlay: the odds shown match the price the slip was given');
  /*
   * The ladder is the plain product; the price is not. Same-game legs land
   * together more often than chance, so the quoted probability sits ABOVE the
   * multiplication — which is why the ladder is labelled as what it is rather
   * than passed off as the price.
   */
  check(sa.ladder[2].prob < sg.prob,
    `parlay: with correlated legs the price beats the plain product (${sa.ladder[2].prob.toFixed(3)} vs ${sg.prob.toFixed(3)})`);
  const independentOnly = parlay([leg('A', 60, -110, 'g1'), leg('B', 55, -110, 'g2'), leg('C', 70, -110, 'g3')]);
  const ia = anatomy([leg('A', 60, -110, 'g1'), leg('B', 55, -110, 'g2'), leg('C', 70, -110, 'g3')])!;
  check(Math.abs(ia.ladder[2].prob - independentOnly.prob) < 1e-9,
    'parlay: with no shared game the ladder and the price are the same number');
}

// ---- the account that owns the build ---------------------------------------
console.log('\n— Owner access');
{
  /*
   * The address is deliberately absent from this file as well as from the
   * module. Writing it here would publish it just as surely — the repository is
   * public — which would undo the only reason the digest exists.
   *
   * So the real account is checked only when the address is supplied from
   * outside, and the rest is checked against made-up ones: the comparison has
   * to be exact, and it has to ignore case and stray spaces.
   */
  const supplied = process.env.SIMTOAD_OWNER_EMAIL;
  if (supplied) {
    check(isOwner(supplied), 'owner: the supplied owner address is recognised');
    check(isOwner(`  ${supplied.toUpperCase()}  `), 'owner: case and stray spaces do not matter');
  } else {
    console.log('  – owner: set SIMTOAD_OWNER_EMAIL to check the real account against the digest');
  }
  check(!isOwner('someone@example.com'), 'owner: an unrelated address is not the owner');
  check(!isOwner('owner@example.co'), 'owner: nor one a character away from anything');
  check(!isOwner(null) && !isOwner(undefined) && !isOwner(''), 'owner: a signed-out session is never the owner');
  // Case and spacing are normalised, shown on an address that is not anybody's.
  check(digest('A@B.COM ') !== digest('A@B.COM'), 'owner: the raw digest is whitespace-sensitive, which is why isOwner trims');
  check(isOwner('x@y.z') === isOwner('  X@Y.Z  '), 'owner: and isOwner normalises both the same way');
  check(digest('anything').length === 8 && !/[^0-9a-f]/.test(digest('anything')), 'owner: the stored form is an 8-character digest');

  const e = OWNER_ENTITLEMENTS;
  check(e.simsPerDay === Infinity && e.edgeBoardDepth === Infinity && e.follows === Infinity, 'owner: nothing is metered');
  check(e.props && e.lab && e.calibration && e.lineMoves && e.customWeights && e.apiAccess, 'owner: every gated surface is open');
  /*
   * The one that would have gone unnoticed: Desk sells eight legs, and the
   * performance tracker is built around fifteen. Spreading the top tier here
   * would have silently inherited the eight.
   */
  check(e.parlayLegs === 15, `owner: fifteen legs, not the tier's eight (${e.parlayLegs})`);
  check(e.parlayLegs > TIER_BY_ID.franchise.entitlements.parlayLegs, 'owner: and more than the top paid tier');
}

// ---- parlays, kept and scored ----------------------------------------------
console.log('\n— Ticket grading');
{
  const leg = (status: TicketLeg['status'], prob = 0.6): TicketLeg =>
    ({ gameId: `g${Math.random()}`, label: 'L', prob, american: -110, status });
  const tk = (legs: TicketLeg[], modelProb = 0.2): Ticket =>
    ({ id: 't', legs, modelProb, bookMultiple: 6, stake: 1, savedAt: 0, status: 'open' });

  check(gradeTicket(tk([leg('won'), leg('won')])).status === 'won', 'ticket: every leg in is a win');
  check(gradeTicket(tk([leg('won'), leg('lost')])).status === 'lost', 'ticket: one leg out is a loss');
  check(gradeTicket(tk([leg('won'), leg('open')])).status === 'open', 'ticket: an unsettled leg leaves it open');
  /*
   * A pushed leg is voided by the book and the parlay pays on the rest. Calling
   * it a loss would blame the model for a number that landed exactly on the
   * line, and would quietly depress every calibration figure below.
   */
  check(gradeTicket(tk([leg('won'), leg('push')])).status === 'won', 'ticket: a push is removed, not lost');
  check(gradeTicket(tk([leg('push'), leg('lost')])).status === 'lost', 'ticket: and does not rescue a loser');
  check(gradeTicket(tk([leg('push'), leg('push')])).status === 'void', 'ticket: all pushes is void, not won');
  // A loss is final even with legs still to play: the parlay is already dead.
  check(gradeTicket(tk([leg('lost'), leg('open')])).status === 'lost', 'ticket: a dead parlay does not wait for the rest');

  console.log('\n— Calibration from your own tickets');
  const many = (n: number, prob: number, wins: number): Ticket[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `t${i}`, legs: [leg(i < wins ? 'won' : 'lost', prob)], modelProb: prob,
      bookMultiple: 1 / prob, stake: 1, savedAt: 0,
      status: i < wins ? 'won' : 'lost',
    } as Ticket));

  /*
   * The trap this exists to avoid. Ten tickets priced at 4% expect 0.4 wins
   * between them, so zero winners is the overwhelmingly likely outcome whether
   * the model is right or hopeless. A raw ratio reads 0 and declares the model
   * worthless on no evidence at all.
   */
  const thin = calibrationOf(many(10, 0.04, 0));
  check(thin.factor > 0.9, `calibration: ten losing long shots prove nothing (factor ${thin.factor})`);
  check(thin.reliability < 0.1, `calibration: and it says so (reliability ${thin.reliability})`);

  // A sample with real information in it is allowed to move the number.
  const rich = calibrationOf(many(40, 0.5, 10));
  check(rich.factor < 0.75, `calibration: ten wins from twenty expected is a real miss (factor ${rich.factor})`);
  check(rich.reliability > 0.9, `calibration: carried by a sample that can tell (reliability ${rich.reliability})`);
  const honest = calibrationOf(many(40, 0.5, 20));
  check(Math.abs(honest.factor - 1) < 0.05, `calibration: a model that is right is left alone (factor ${honest.factor})`);
  check(calibrationOf([]).factor === 1 && calibrationOf([]).reliability === 0, 'calibration: no history means no correction');

  console.log('\n— Performance');
  const perf = performanceOf([
    ...many(3, 0.5, 2),
    { id: 'o', legs: [leg('open')], modelProb: 0.3, bookMultiple: 3, stake: 1, savedAt: 0, status: 'open' },
  ]);
  check(perf.settled === 3 && perf.won === 2 && perf.open === 1, `performance: settled and open are counted apart (${perf.settled}/${perf.open})`);
  check(perf.roi != null && perf.roi > 0, `performance: two winners at even money is profit (roi ${perf.roi?.toFixed(2)})`);
  check(perf.byLegs.length === 1 && perf.byLegs[0].legs === 1, 'performance: tickets are banded by how many legs they carried');
  check(performanceOf([]).roi === null, 'performance: nothing settled means no ROI, not zero');
}

console.log('\n— Building for a target payout');
{
  const c = (label: string, prob: number, multiple: number): Candidate => ({ gameId: label, label, prob, multiple });
  /*
   * The question a long parlay actually asks: of all the ways to reach a
   * payout, which is likeliest? Reaching for the longest prices is the obvious
   * answer and the wrong one.
   */
  const pool = [
    c('solid', 0.80, 1.25),   // gives up little, buys little
    c('fair', 0.50, 2.00),    // the efficient middle
    c('long', 0.20, 5.00),    // buys a lot, costs a lot
    c('lotto', 0.02, 50.0),   // terrible value per unit of payout
    c('lock', 0.99, 1.01),    // buys essentially nothing
  ];
  const built = buildTicket(pool, 10);
  check(built.reachedTarget && built.multiple >= 10, `build: the target is reached (${built.multiple.toFixed(1)}x)`);
  check(!built.legs.some((l) => l.label === 'lock'), 'build: a 99% leg buys nothing and is not used');
  // The efficient legs beat the lottery ticket on probability for the same payout.
  const lottoOnly = pool.filter((p) => p.label === 'lotto').reduce((a, p) => a * p.prob, 1);
  check(built.prob > lottoOnly, `build: the chosen set beats simply taking the longest price (${built.prob.toFixed(4)} vs ${lottoOnly.toFixed(4)})`);

  // Nothing is added once the target is met: overshooting is probability spent
  // on a payout nobody asked for.
  const small = buildTicket(pool, 2);
  check(small.multiple >= 2 && small.legs.length <= 2, `build: a modest target takes few legs (${small.legs.length})`);
  check(small.prob > built.prob, 'build: and is likelier than the bigger one');

  // Caps and impossible targets.
  const capped = buildTicket(Array.from({ length: 40 }, (_, i) => c(`x${i}`, 0.6, 1.6)), 1e9, MAX_LEGS);
  check(capped.legs.length === MAX_LEGS, `build: never more legs than the cap (${capped.legs.length})`);
  check(!capped.reachedTarget, 'build: an unreachable target is reported as unreached, not faked');
  check(buildTicket([], 10).legs.length === 0, 'build: nothing to pick from yields nothing');
  check(buildTicket(pool, 10, 15, { factor: 0.5, reliability: 1, basis: 't' }).adjusted < built.prob,
    'build: a model your own history says is flattering gets marked down');
  // The correction lands once on the ticket, not once per leg.
  const half = buildTicket(pool, 10, 15, { factor: 0.5, reliability: 1, basis: 't' });
  check(Math.abs(half.adjusted - half.prob * 0.5) < 1e-9, 'build: and lands once, not compounded through every leg');
}

// ---- player props from the exchange ----------------------------------------
console.log('\n— Kalshi props');
{
  check(readSeries('KXNBAPTS')?.stat === 'points' && readSeries('KXNBAPTS')?.league === 'nba', 'kalshi: a points series is read');
  check(readSeries('KXWNBAREB')?.league === 'wnba', 'kalshi: the WNBA is not read as the NBA');
  check(readSeries('KXNCAAMBPTS')?.league === 'mbb', 'kalshi: college is not read as the pro league');
  /*
   * The ordering traps. PASS is a prefix of PASSYDS and PASSTDS, and REC is a
   * prefix of RECYDS — matching the short one first would file receiving yards
   * as receptions and passing touchdowns as passing yards.
   */
  check(readSeries('KXNFLRECYDS')?.stat === 'receiving yards', 'kalshi: receiving yards is not receptions');
  check(readSeries('KXNFLREC')?.stat === 'receptions', 'kalshi: and receptions is still receptions');
  check(readSeries('KXNFLPASSYDS')?.stat === 'passing yards' && readSeries('KXNFLPASSTDS')?.stat === 'passing touchdowns',
    'kalshi: passing yards and passing touchdowns are told apart');
  /*
   * Variants ask a different question — head to head, precise, protected — and
   * filing them as the plain prop would mix two markets in one column.
   */
  check(readSeries('KXNFLRECYDSH2H') === null, 'kalshi: a head-to-head variant is not the plain prop');
  check(readSeries('KXNFLPASSYDSPRECISE') === null && readSeries('KXNFLRECPROT') === null, 'kalshi: nor is precise or protected');
  check(readSeries('KXWTATOURNWIN') === null, 'kalshi: a league this feed does not carry is skipped');
  check(readSeries('') === null && readSeries('nonsense') === null, 'kalshi: rubbish yields nothing');

  // Prices are decimal strings of dollars; a contract at 16c is a 16% market.
  check(midProb('0.1500', '0.1600') === 0.155, `kalshi: the mid of the quotes is the probability (${midProb('0.1500', '0.1600')})`);
  check(midProb('0.8400', '0.8500') === 0.845, 'kalshi: and at the other end too');
  check(midProb('0.0000', '0.1600') === 0.16, 'kalshi: one side alone is still information');
  check(midProb('0.0000', '0.0000') === null, 'kalshi: a market with neither gets no number rather than a zero');
  check(midProb(undefined, undefined) === null && midProb('1.0000', '1.0000') === null, 'kalshi: and nothing impossible is accepted');

  // A real market, exactly as the exchange sent it.
  const real = {
    ticker: 'KXNBAPTS-26DEC27MILORL-MILBBURRIES0-20',
    event_ticker: 'KXNBAPTS-26DEC27MILORL',
    title: 'Brayden Burries: 20+ points',
    yes_sub_title: 'Brayden Burries: 20+',
    floor_strike: 19.5,
    strike_type: 'greater',
    status: 'active',
    yes_bid_dollars: '0.1500',
    yes_ask_dollars: '0.1600',
    close_time: '2026-12-29T23:00:00Z',
  };
  const p = parseMarket(real, 'KXNBAPTS')!;
  check(!!p, 'kalshi: a live market parses');
  check(p.player === 'Brayden Burries', `kalshi: the player is taken from the market's own words (${p.player})`);
  check(p.line === 19.5 && p.stat === 'points', `kalshi: with its line and stat (${p.line} ${p.stat})`);
  check(p.prob === 0.155, `kalshi: and the market's own probability (${p.prob})`);
  // A settled market's price is its result, not a forecast.
  check(parseMarket({ ...real, status: 'settled' }, 'KXNBAPTS') === null, 'kalshi: a settled market is not a price');
  /*
   * Strike type decides the side. Reading anything but "greater" as an over
   * would invert every one of them while still looking plausible on screen.
   */
  check(parseMarket({ ...real, strike_type: 'less' }, 'KXNBAPTS') === null, 'kalshi: a non-over strike is not read as an over');
  check(readPlayer({ yes_sub_title: 'Tari Eason: 5+' }) === 'Tari Eason', 'kalshi: the name stops at the colon');
  check(readPlayer({ title: 'Someone Else: 10+ points' }) === 'Someone Else', 'kalshi: the title is used when there is no subtitle');
}

// ---- our number next to the market's ---------------------------------------
console.log('\n— Prop edge');
{
  // A man averaging 20 is better than even to clear 19.5 and a long way from
  // clearing 29.5. The direction and the rough scale are the whole job.
  const at20 = overProbability(20.5, 19.5, 'points')!;
  check(at20 > 0.5 && at20 < 0.6, `edge: just over his average is a shade better than even (${at20})`);
  check(overProbability(20.5, 29.5, 'points')! < 0.15, 'edge: well above it is unlikely');
  check(overProbability(20.5, 9.5, 'points')! > 0.9, 'edge: well below it is likely');
  // Monotone in the line, which a sign slip would break while still looking sane.
  const ladder = [9.5, 14.5, 19.5, 24.5].map((l) => overProbability(20.5, l, 'points')!);
  check(ladder.every((v, i) => i === 0 || v <= ladder[i - 1]), `edge: a higher line is never likelier (${ladder.join(' ')})`);

  /*
   * Rare counting stats. A normal curve around 0.4 goals puts real probability
   * below zero and misprices the question anyone actually asks — will he score
   * at all — so these are summed as Poisson.
   */
  const scores = overProbability(0.4, 0.5, 'goals')!;
  check(scores > 0.25 && scores < 0.40, `edge: a 0.4-goal forward scores about a third of the time (${scores})`);
  check(overProbability(0.4, 1.5, 'goals')! < 0.1, 'edge: and two in a game is rare');
  check(overProbability(0.4, 0.5, 'goals')! > overProbability(0.4, 1.5, 'goals')!, 'edge: still monotone on the Poisson side');

  // Nothing to go on yields nothing, never a number that looks as solid as a price.
  check(overProbability(null, 19.5, 'points') === null, 'edge: no average, no number');
  check(overProbability(20, null, 'points') === null, 'edge: no line, no number');
  check(overProbability(20, 19.5, 'interceptions returned') === null, 'edge: a stat nobody has a spread for gets none');
  check(overProbability(-1, 5, 'points') === null, 'edge: a nonsense average is refused');

  // Joining the exchange's names to a roster's.
  check(nameKey('Brayden Burries') === nameKey('brayden  burries'), 'names: case and spacing do not matter');
  check(nameKey('Michael Porter Jr.') === nameKey('Michael Porter'), 'names: a suffix does not split one player in two');
  check(nameKey('Luka Dončić') === nameKey('Luka Doncic'), 'names: nor does an accent');
  check(nameKey('A. Smith') !== nameKey('B. Smith'), 'names: and genuinely different people stay different');

  check(averageFor([{ label: 'PPG', value: '20.5' }], 'points') === 20.5, 'averages: a per-game label is read');
  check(averageFor([{ label: 'RPG', value: '3.4' }], 'rebounds') === 3.4, 'averages: for each stat it knows');
  check(averageFor([{ label: 'PPG', value: '20.5' }], 'rebounds') === null, 'averages: and never the wrong stat');
  check(averageFor([], 'points') === null && averageFor(null, 'points') === null, 'averages: nothing yields nothing');
}

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll engine checks passed.');
if (failures) throw new Error(`${failures} engine check(s) failed`);
