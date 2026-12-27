/**
 * Parlays, kept and scored.
 *
 * A single pick is easy to grade and the card already does it. A parlay is not
 * the same object: it wins only if every leg does, its probability is a product
 * rather than an average, and the thing worth knowing about it is not whether
 * this one came in but whether the model's number meant anything across all of
 * them. So a ticket is stored whole, frozen at the moment it was built — the
 * legs, the probability the model gave it, the price the book was paying — and
 * graded as one when its last leg settles.
 *
 * Freezing matters. Grade a ticket against today's model and you are scoring a
 * forecast that has already seen some of the results, which is the same
 * self-deception as re-rolling a finished series. What the model said then is
 * what it is held to.
 *
 * The second half is what the history is for. If tickets the model priced at 5%
 * come in 5% of the time, its number is worth trusting and a long shot is
 * honestly a long shot. If they come in half as often, every multiplier on the
 * screen is flattering and the correction belongs in the next one. Measuring
 * that takes a great many tickets, so the correction is shrunk hard toward
 * "no correction" and says plainly how little it knows.
 */

/** The most legs a ticket can carry. */
export const MAX_LEGS = 15;

export type TicketStatus = 'open' | 'won' | 'lost' | 'void';
export type LegStatus = 'open' | 'won' | 'lost' | 'push';

export interface TicketLeg {
  /** The saved pick this came from, when it came from one. */
  pickId?: string;
  gameId: string;
  label: string;
  /** The model's probability for this leg, as a fraction, frozen at save time. */
  prob: number;
  /** American odds taken, when a price was attached. */
  american: number | null;
  status: LegStatus;
}

export interface Ticket {
  id: string;
  legs: TicketLeg[];
  /** The parlay probability the model gave, correlation haircut included. */
  modelProb: number;
  /** Total return per unit staked at the book's price, stake included. */
  bookMultiple: number | null;
  /** Units risked. One by default — this measures calibration, not bankroll. */
  stake: number;
  savedAt: number;
  settledAt?: number;
  status: TicketStatus;
}

/**
 * Where a ticket stands.
 *
 * A pushed leg is removed rather than lost: the book voids it and the parlay
 * pays on the rest, and treating it as a loss would blame the model for a
 * number that landed exactly on the line. A ticket whose every leg pushes is
 * void, not won.
 */
export function gradeTicket(t: Ticket): Ticket {
  const live = t.legs.filter((l) => l.status !== 'push');
  if (!live.length) return { ...t, status: 'void', settledAt: t.settledAt ?? Date.now() };
  if (live.some((l) => l.status === 'lost')) {
    return { ...t, status: 'lost', settledAt: t.settledAt ?? Date.now() };
  }
  if (live.every((l) => l.status === 'won')) {
    return { ...t, status: 'won', settledAt: t.settledAt ?? Date.now() };
  }
  return { ...t, status: 'open' };
}

export interface LegBand { legs: number; n: number; won: number; expected: number }

export interface TicketPerformance {
  tickets: number;
  settled: number;
  won: number;
  lost: number;
  open: number;
  void: number;
  staked: number;
  returned: number;
  /** Profit per unit staked. Null until something has settled. */
  roi: number | null;
  /** How many the model expected to win, and how many did. */
  expected: number;
  actual: number;
  byLegs: LegBand[];
  calibration: Calibration;
}

/**
 * How much of the model's stated probability to believe, from this person's own
 * settled tickets.
 *
 * A factor of 1 means take the model at its word. Below 1 means its tickets
 * come in less often than it claims and the next one should be marked down.
 *
 * The shrinking is the whole point. Ten tickets cannot tell a 4% model from a
 * 2% one — at those odds ten tickets will almost always contain zero winners
 * whichever is true, and a raw ratio would read 0 and declare the model
 * worthless. Reliability grows with how many wins the sample actually contains,
 * not how many tickets, because a hundred long shots that all lost carry about
 * as much information as one.
 */
export interface Calibration {
  factor: number;
  /** 0 to 1: how much of the raw correction survived. */
  reliability: number;
  basis: string;
}

/** Below this many expected wins, a sample says nothing about a rate. */
const INFORMATIVE_WINS = 8;

export function calibrationOf(settled: Ticket[]): Calibration {
  const scored = settled.filter((t) => t.status === 'won' || t.status === 'lost');
  const expected = scored.reduce((a, t) => a + t.modelProb, 0);
  const actual = scored.filter((t) => t.status === 'won').length;
  if (!scored.length || expected <= 0) {
    return { factor: 1, reliability: 0, basis: 'no settled tickets yet' };
  }
  const raw = actual / expected;
  /*
   * Information is carried by the expected number of wins, not the number of
   * tickets. Twenty tickets at 2% expect 0.4 wins between them and tell you
   * almost nothing; twenty at 60% expect twelve and tell you a good deal.
   */
  const reliability = Math.min(1, expected / INFORMATIVE_WINS);
  const factor = 1 + (raw - 1) * reliability;
  return {
    factor: Math.round(factor * 1000) / 1000,
    reliability: Math.round(reliability * 1000) / 1000,
    basis: `${actual} won against ${expected.toFixed(1)} expected over ${scored.length} ticket${scored.length === 1 ? '' : 's'}`,
  };
}

export function performanceOf(tickets: Ticket[]): TicketPerformance {
  const won = tickets.filter((t) => t.status === 'won');
  const lost = tickets.filter((t) => t.status === 'lost');
  const open = tickets.filter((t) => t.status === 'open');
  const voided = tickets.filter((t) => t.status === 'void');
  const settled = [...won, ...lost];

  const staked = settled.reduce((a, t) => a + t.stake, 0);
  // A won ticket returns stake times the multiple; a lost one returns nothing.
  const returned = won.reduce((a, t) => a + t.stake * (t.bookMultiple ?? 1 / Math.max(t.modelProb, 1e-9)), 0);

  const bands = new Map<number, LegBand>();
  for (const t of settled) {
    const n = t.legs.filter((l) => l.status !== 'push').length;
    const b = bands.get(n) ?? { legs: n, n: 0, won: 0, expected: 0 };
    b.n += 1;
    b.won += t.status === 'won' ? 1 : 0;
    b.expected += t.modelProb;
    bands.set(n, b);
  }

  return {
    tickets: tickets.length,
    settled: settled.length,
    won: won.length,
    lost: lost.length,
    open: open.length,
    void: voided.length,
    staked,
    returned,
    roi: staked > 0 ? (returned - staked) / staked : null,
    expected: settled.reduce((a, t) => a + t.modelProb, 0),
    actual: won.length,
    byLegs: [...bands.values()].sort((a, b) => a.legs - b.legs),
    calibration: calibrationOf(settled),
  };
}

/* -------------------------------------------------------------------------- */

export interface Candidate {
  gameId: string;
  label: string;
  /** The model's probability for this leg. */
  prob: number;
  /** Total return per unit for this leg alone, stake included. */
  multiple: number;
}

export interface BuiltTicket {
  legs: Candidate[];
  /** Chance every leg lands, before any calibration correction. */
  prob: number;
  /** Chance after applying what this person's own tickets say about the model. */
  adjusted: number;
  multiple: number;
  /** True when the target payout was actually reached. */
  reachedTarget: boolean;
}

/**
 * Build the likeliest ticket that still pays what you asked for.
 *
 * This is the question a long parlay is really asking and almost nobody asks it
 * out loud: of all the ways to reach a hundred times your money, which set of
 * legs is most likely to get there? Reaching for the biggest prices is the
 * obvious way and the worst one — it buys the payout with whatever legs happen
 * to be longest, not with the legs that give up least probability per unit of
 * payout.
 *
 * Multiplying payouts adds their logarithms, and so does multiplying
 * probabilities, which turns the whole thing into a familiar shape: spend as
 * little log(1/p) as possible to buy log(target) worth of payout. Sorted by how
 * much payout each leg buys per unit of probability surrendered, taking them
 * greedily in that order is the right move, and the ordering is exactly the
 * reason a 99% leg is poor value — it gives up almost nothing and buys almost
 * nothing, so it sits near the bottom whatever its price.
 *
 * Nothing is added once the target is met. A ticket that overshoots has paid
 * probability for a payout nobody asked for.
 */
export function buildTicket(
  candidates: Candidate[],
  targetMultiple: number,
  maxLegs = MAX_LEGS,
  calibration: Calibration = { factor: 1, reliability: 0, basis: 'none' },
): BuiltTicket {
  const usable = candidates.filter((c) => c.prob > 0 && c.prob < 1 && c.multiple > 1);
  const value = (c: Candidate) => Math.log(c.multiple) / Math.log(1 / c.prob);
  const ranked = [...usable].sort((a, b) => value(b) - value(a));

  const legs: Candidate[] = [];
  let multiple = 1;
  let prob = 1;
  for (const c of ranked) {
    if (legs.length >= maxLegs) break;
    if (multiple >= targetMultiple) break;
    legs.push(c);
    multiple *= c.multiple;
    prob *= c.prob;
  }

  /*
   * The correction is applied to the ticket, not to each leg. Applying it per
   * leg would compound it fifteen times over and turn a modest doubt about the
   * model into a claim that nothing ever wins.
   */
  const adjusted = Math.max(0, Math.min(1, prob * calibration.factor));
  return {
    legs,
    prob,
    adjusted,
    multiple,
    reachedTarget: multiple >= targetMultiple,
  };
}
