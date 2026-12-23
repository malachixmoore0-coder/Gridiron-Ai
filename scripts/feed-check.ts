/**
 * Does the build still tell a dead feed from a quiet one?
 *
 *   npm run test:feed
 *
 * This is the regression that matters most in the pipeline and the one no
 * amount of typechecking catches: for nine days every league returned nothing,
 * every workflow went green, and the app served a stale board. The failure was
 * not in any calculation — it was that two different facts collapsed into one
 * empty array and the build picked the reassuring interpretation.
 *
 * So the three cases are pinned here against a fake scoreboard: the feed
 * refusing, the feed answering with no games, and the feed answering with some.
 */
import { discoverDivision, loadRange, SCOREBOARD_LIMIT, ScoreboardUnavailable } from '../pipeline/multi/espn';

let failures = 0;
const check = (ok: boolean, what: string) => {
  console.log(`  ${ok ? '✓' : '✗'} ${what}`);
  if (!ok) failures += 1;
};

const realFetch = globalThis.fetch;
/** Every `dates=` value the stub was asked for, so the test can see the syntax used. */
let asked: string[] = [];
/** Every `groups=` value, so the test can see which division was asked for. */
let askedGroups: (string | null)[] = [];

const stub = (mode: 'dead' | 'empty' | 'games' | 'no-ranges' | 'full') => {
  globalThis.fetch = (async (url: string) => {
    const q = new URL(url).searchParams;
    asked.push(q.get('dates') ?? '');
    askedGroups.push(q.get('groups'));
    /*
     * A feed with far more games than one read can carry. A wide window comes
     * back brim-full — which is indistinguishable from a complete answer unless
     * something checks — and a single day fits.
     */
    if (mode === 'full') {
      const wide = /-/.test(asked[asked.length - 1]) || asked[asked.length - 1].length <= 6;
      const n = wide ? SCOREBOARD_LIMIT : 3;
      return { ok: true, status: 200, json: async () => ({
        events: Array.from({ length: n }, (_, i) => ({
          id: `${asked[asked.length - 1]}-${i}`, date: '2026-12-20T23:05Z',
          competitions: [{ date: '2026-12-20T23:05Z', status: { type: { state: 'pre', completed: false } },
            venue: { fullName: 'Arena', address: { city: 'Town' } },
            competitors: [{ homeAway: 'home', team: { id: '10', abbreviation: 'HOM' } }, { homeAway: 'away', team: { id: '20', abbreviation: 'AWY' } }] }],
        })),
      }) } as Response;
    }
    if (mode === 'dead') return { ok: false, status: 503, json: async () => ({}) } as Response;
    // ESPN from mid-September 2026: a date *range* is refused, a single day is fine.
    if (mode === 'no-ranges' && /-/.test(asked[asked.length - 1])) {
      return { ok: false, status: 400, json: async () => ({}) } as Response;
    }
    const events = mode === 'games' || mode === 'no-ranges'
      ? [{ id: '1', date: '2026-09-20T23:05Z', competitions: [{ date: '2026-09-20T23:05Z', status: { type: { state: 'pre', completed: false } },
          venue: { fullName: 'Park', address: { city: 'Town' } },
          competitors: [{ homeAway: 'home', team: { id: '10', abbreviation: 'HOM' } }, { homeAway: 'away', team: { id: '20', abbreviation: 'AWY' } }] }] }]
      : [];
    return { ok: true, status: 200, json: async () => ({ events }) } as Response;
  }) as typeof fetch;
};

const from = new Date('2026-09-18T00:00:00Z');
const to = new Date('2026-09-24T00:00:00Z');

(async () => {
  stub('dead');
  const dead = await loadRange('baseball/mlb', from, to);
  check(dead.failed > 0, 'a refusing feed is reported as failed, not as no games');
  check(dead.events.length === 0, 'a refusing feed yields no events');

  stub('empty');
  const quiet = await loadRange('baseball/mlb', from, to);
  check(quiet.failed === 0, 'a feed that answers with no games is NOT reported as failed');
  check(quiet.events.length === 0, 'a quiet day yields no events');

  stub('games');
  const live = await loadRange('baseball/mlb', from, to);
  check(live.failed === 0 && live.events.length === 1, 'a normal day yields its games and no failures');

  // The distinction the nine days turned on.
  check(dead.failed !== quiet.failed, 'a dead feed and a quiet day are now distinguishable');

  /*
   * And the break itself: ESPN answering HTTP 400 to the range syntax it had
   * accepted for years. The build must find a syntax that works rather than
   * reporting fifteen empty leagues.
   */
  asked = [];
  stub('no-ranges');
  const degraded = await loadRange('baseball/mlb', from, to);
  check(degraded.failed === 0, 'a refused date syntax is not counted as a failed read');
  check(degraded.events.length === 1, 'games still arrive after falling back');
  check(asked.some((d) => /-/.test(d)), 'the cheap range syntax is tried first');
  check(asked.some((d) => /^\d{6}$|^\d{8}$/.test(d)), 'a syntax without a range is used after the 400');

  // ---- a window too wide for one read ---------------------------------------
// College basketball plays well over a hundred games on a Saturday. A fortnight
// asked for at once comes back full, and a full answer looks exactly like a
// complete one — which is how a league ends up on a tenth of its schedule with
// every workflow green.
asked = []; askedGroups = [];
stub('full');
const big = await loadRange('basketball/mens-college-basketball', new Date('2026-12-18T00:00:00Z'), new Date('2026-12-24T00:00:00Z'));
check(big.truncated > 0, `a read that came back full is spotted, not trusted (${big.truncated})`);
check(asked.some((d) => !/-/.test(d) && d.length === 8), 'and the window is narrowed to single days');
check(big.events.length > 0 && big.events.length < SCOREBOARD_LIMIT, `the games that arrive are the narrowed ones (${big.events.length})`);
check(new Set(big.events.map((e) => e.id)).size === big.events.length, 'with no duplicates across the re-ask');

// ---- the division filter ---------------------------------------------------
// Without it ESPN's college scoreboards serve only the ranked teams' games.
asked = []; askedGroups = [];
stub('games');
await loadRange('basketball/mens-college-basketball', from, to, 14, '50');
check(askedGroups.every((g) => g === '50'), `the division is sent on every read (${[...new Set(askedGroups)].join(',')})`);
asked = []; askedGroups = [];
stub('games');
await loadRange('baseball/mlb', from, to);
check(askedGroups.every((g) => g === null), 'a league without one asks exactly as it always did');

// ---- finding the division by asking ----------------------------------------
// The first version of this reasoned about ESPN's team payload and was simply
// wrong about its shape, so nothing fired and nothing said so. Asking cannot be
// wrong about the shape: the filter that returns more games wins, or none does.
{
  // A feed where groups=50 unlocks the full slate and the others do nothing.
  globalThis.fetch = (async (url: string) => {
    const g = new URL(url).searchParams.get('groups');
    const n = g === '50' ? 120 : 14;
    return { ok: true, status: 200, json: async () => ({
      events: Array.from({ length: n }, (_, i) => ({
        id: `${g ?? 'none'}-${i}`, date: '2026-12-20T23:05Z',
        competitions: [{ date: '2026-12-20T23:05Z', status: { type: { state: 'pre', completed: false } },
          venue: { fullName: 'Arena', address: { city: 'Town' } },
          competitors: [{ homeAway: 'home', team: { id: '10', abbreviation: 'HOM' } }, { homeAway: 'away', team: { id: '20', abbreviation: 'AWY' } }] }],
      })),
    }) } as Response;
  }) as typeof fetch;
  const found = await discoverDivision('basketball/mens-college-basketball', '20261220');
  check(found.groups === '50', `the division that serves the whole slate is found (${found.groups})`);
  check(found.baseline === 14 && found.best === 120, `and the evidence for it is reported (${found.baseline} -> ${found.best})`);
}
{
  // A feed where no filter changes anything: nothing must be adopted.
  globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => ({
    events: Array.from({ length: 30 }, (_, i) => ({
      id: `x${i}`, date: '2026-12-20T23:05Z',
      competitions: [{ date: '2026-12-20T23:05Z', status: { type: { state: 'pre', completed: false } },
        venue: { fullName: 'Arena', address: { city: 'Town' } },
        competitors: [{ homeAway: 'home', team: { id: '10', abbreviation: 'HOM' } }, { homeAway: 'away', team: { id: '20', abbreviation: 'AWY' } }] }],
    })),
  }) }) as Response) as typeof fetch;
  const none = await discoverDivision('baseball/mlb', '20261220');
  check(none.groups === null, 'a filter that changes nothing is not adopted');
}
{
  // A nose ahead is noise, not a division.
  globalThis.fetch = (async (url: string) => {
    const g = new URL(url).searchParams.get('groups');
    const n = g === '50' ? 32 : 30;
    return { ok: true, status: 200, json: async () => ({
      events: Array.from({ length: n }, (_, i) => ({
        id: `${g ?? 'none'}-${i}`, date: '2026-12-20T23:05Z',
        competitions: [{ date: '2026-12-20T23:05Z', status: { type: { state: 'pre', completed: false } },
          venue: { fullName: 'Arena', address: { city: 'Town' } },
          competitors: [{ homeAway: 'home', team: { id: '10', abbreviation: 'HOM' } }, { homeAway: 'away', team: { id: '20', abbreviation: 'AWY' } }] }],
      })),
    }) } as Response;
  }) as typeof fetch;
  const narrow = await discoverDivision('basketball/mens-college-basketball', '20261220');
  check(narrow.groups === null, `two games more is noise, not a division (${narrow.groups})`);
}
{
  // A feed that refuses the probe entirely must not claim to have found one.
  globalThis.fetch = (async () => ({ ok: false, status: 503, json: async () => ({}) }) as Response) as typeof fetch;
  const dead2 = await discoverDivision('basketball/mens-college-basketball', '20261220');
  check(dead2.groups === null, 'a refusing feed yields no division rather than a guess');
}

globalThis.fetch = realFetch;
  console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll feed checks passed.');
  if (failures) process.exitCode = 1;
})();
