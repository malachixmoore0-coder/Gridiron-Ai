/**
 * Parlay Lab.
 *
 * Books make most of their margin on parlays because almost nobody prices one.
 * This does: every leg gets the model's probability, same-game legs get a
 * documented correlation haircut, and the result is shown next to the number
 * the book is offering. When the book is better, it says so.
 *
 * That last part matters. A tool that always says "bet it" is a tout; a tool
 * that tells you the parlay is -EV four times out of five is worth paying for
 * the fifth.
 *
 * The anatomy block underneath exists because the payout is the least
 * informative number on a long slip. A thirty-leg ticket offered at 901x reads
 * as generous until the legs are multiplied out: the true odds were 1 in 1,546,
 * so it should have paid 1,546x and the house was keeping 42% of the stake.
 * Vig per leg is small and compounds exactly as the probabilities do, so a long
 * parlay is two bets getting worse at once — and none of that is visible unless
 * something works it out and says so.
 */
import React, { useMemo, useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { colors, numeric, radius, spacing, type as T, clearance } from '@/theme';
import { useActiveLeague } from '@/league/LeagueContext';
import { LeagueSwitch } from '@/components/LeagueSwitch';
import { useEntitlements } from '@/context/EntitlementsContext';
import { useEngagement } from '@/context/EngagementContext';
import { anatomy, anatomyLabels, ladderLabel, bestQuote, buildEdges, fmtOdds, legsFor, parlay, quotesFor, SAME_GAME_RHO, type BookQuote, type ParlayLeg } from '@/utils/edge';
import { Locked, TierPill } from '@/components/Pro';

interface Props { onUpgrade: () => void; onBack: () => void; }

export function ParlayScreen({ onUpgrade, onBack }: Props) {
  const view = useActiveLeague();
  const ent = useEntitlements();
  const eng = useEngagement();
  const [picked, setPicked] = useState<ParlayLeg[]>([]);
  const [openGame, setOpenGame] = useState<string | null>(null);
  const [showAnatomy, setShowAnatomy] = useState(false);
  /** Chosen sportsbook per game; 'best' shops every leg. */
  const [books, setBooks] = useState<Record<string, string>>({});

  const abbr = (id: string) => view.abbrOf(id);
  const rows = useMemo(
    () => buildEdges(view.weekGames as never, view.records, abbr).filter((r) => !r.played),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [view.weekGames, view.records],
  );

  /** The book a game is currently priced at, defaulting to best available. */
  const quoteFor = (gameId: string, quotes: BookQuote[]): BookQuote => {
    const chosen = books[gameId] ?? 'best';
    if (chosen === 'best') return quotes.length > 1 ? bestQuote(quotes) : quotes[0];
    return quotes.find((q) => q.book === chosen) ?? quotes[0];
  };
  const maxLegs = ent.ent.parlayLegs;
  const priced = useMemo(() => parlay(picked), [picked]);

  const toggle = (leg: ParlayLeg) => {
    setPicked((cur) => {
      if (cur.some((l) => l.key === leg.key)) return cur.filter((l) => l.key !== leg.key);
      if (cur.length >= maxLegs) return cur;
      // One side of a market at a time — you cannot have both sides of a game.
      const market = leg.key.split(':').slice(0, 2).join(':');
      return [...cur.filter((l) => !l.key.startsWith(market)), leg];
    });
  };

  if (maxLegs === 0) {
    return (
      <View style={styles.root}>
        <Header onBack={onBack} onUpgrade={onUpgrade} tier={ent.tier} />
        <View style={{ padding: spacing.lg }}>
          <Locked
            title="Parlay Lab"
            blurb="Price any parlay against the model, with a correlation haircut on same-game legs. It shows the true odds as 1 in N, what the ticket should pay against what the book pays, and how much of your stake they keep — plus which legs are costing you and which are buying you nothing. Quant opens it at four legs; Desk at eight."
            cta="Unlock the Lab"
            onPress={onUpgrade}
            style={{ height: 210 }}
          />
          <Text style={styles.pitch}>
            Most parlays lose because nobody prices them. The Lab shows the fair number next to the offered one, so a
            +650 ticket that should be +900 is obvious before you take it.
          </Text>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.root}>
      <Header onBack={onBack} onUpgrade={onUpgrade} tier={ent.tier} />

      {/* ---- the slip ---- */}
      <View style={styles.slip}>
        <View style={styles.slipHead}>
          <Text style={styles.slipTitle}>{picked.length ? `${picked.length}-leg parlay` : 'Your slip'}</Text>
          <Text style={styles.slipMax}>{picked.length}/{maxLegs === Infinity ? '∞' : maxLegs}</Text>
        </View>
        {picked.length ? (
          <>
            <View style={styles.slipLegs}>
              {picked.map((l) => (
                <TouchableOpacity key={l.key} style={styles.slipLeg} activeOpacity={0.8} onPress={() => toggle(l)}>
                  <Text style={styles.slipLegText}>{l.label}</Text>
                  <Text style={[styles.slipLegProb, numeric]}>{(l.prob * 100).toFixed(0)}%</Text>
                  <Ionicons name="close" size={12} color={colors.inkGhost} />
                </TouchableOpacity>
              ))}
            </View>
            <View style={styles.priceRow}>
              <Price label="MODEL" value={`${(priced.prob * 100).toFixed(1)}%`} />
              <Price label="FAIR" value={fmtOdds(priced.fair)} />
              <Price label="BOOK" value={priced.book == null ? '—' : fmtOdds(priced.book)} />
              <Price
                label="EV"
                value={priced.ev == null ? '—' : `${(priced.ev * 100).toFixed(1)}%`}
                tone={(priced.ev ?? 0) > 0 ? colors.green : colors.negative}
              />
            </View>
            <Text style={styles.verdict}>
              {priced.ev == null
                ? 'Add a leg with a posted price to compare against the book.'
                : priced.ev > 0
                  ? `Worth taking: the book is paying ${fmtOdds(priced.book as number)} on something the model prices at ${fmtOdds(priced.fair)}.`
                  : `Pass. Fair value is ${fmtOdds(priced.fair)} and the book is offering ${fmtOdds(priced.book as number)} — that gap is the house's edge.`}
              {priced.correlated ? `  Same-game legs are haircut ${(SAME_GAME_RHO * 100).toFixed(0)}% per pair; the real book will correlate them too.` : ''}
            </Text>
            {(() => {
              const a = anatomy(picked, priced);
              if (!a) return null;
              const L = anatomyLabels(a);
              return (
                <View style={styles.anatomy}>
                  {/*
                    * The payout is the least informative number on a long slip.
                    * A thirty-leg ticket at 901x reads as generous until the legs
                    * are multiplied out and the fair price turns out to be 1,546x.
                    */}
                  <View style={styles.anatomyTop}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.priceLabel}>TRUE ODDS</Text>
                      <Text style={[styles.anatomyBig, numeric]}>{L.oneIn}</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.priceLabel}>SHOULD PAY</Text>
                      <Text style={[styles.anatomyBig, numeric]}>{L.fair}</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.priceLabel}>BOOK PAYS</Text>
                      <Text style={[styles.anatomyBig, numeric, a.bookMultiple == null ? null : { color: colors.inkDim }]}>
                        {L.book}
                      </Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.priceLabel}>THEY KEEP</Text>
                      <Text style={[styles.anatomyBig, numeric, { color: (a.hold ?? 0) > 0 ? colors.negative : colors.green }]}>
                        {L.hold}
                      </Text>
                    </View>
                  </View>

                  <TouchableOpacity
                    style={styles.anatomyToggle}
                    activeOpacity={0.8}
                    onPress={() => setShowAnatomy((v) => !v)}
                    accessibilityRole="button"
                    accessibilityState={{ expanded: showAnatomy }}
                  >
                    <Text style={styles.anatomyToggleText}>
                      {showAnatomy ? 'Hide the breakdown' : 'Where the odds go'}
                    </Text>
                    <Ionicons name={showAnatomy ? 'chevron-up' : 'chevron-down'} size={12} color={colors.inkGhost} />
                  </TouchableOpacity>

                  {showAnatomy && (
                    <>
                      {/* The damage is not evenly spread, and that is the point. */}
                      <Text style={styles.anatomyHead}>Adding legs, strongest first</Text>
                      {a.ladder
                        .filter((r, i) => r.legs === 1 || r.legs === a.ladder.length || (i + 1) % Math.max(1, Math.ceil(a.ladder.length / 5)) === 0)
                        .map((r) => (
                          <View key={r.legs} style={styles.ladderRow}>
                            <Text style={[styles.ladderLegs, numeric]}>{r.legs} leg{r.legs === 1 ? '' : 's'}</Text>
                            <View style={styles.ladderTrack}>
                              <View style={[styles.ladderFill, { width: `${Math.max(1, r.prob * 100)}%` }]} />
                            </View>
                            <Text style={[styles.ladderPct, numeric]}>
                              {ladderLabel(r.prob)}
                            </Text>
                          </View>
                        ))}

                      {priced.correlated && (
                        // The ladder multiplies; the price does not, because
                        // same-game legs land together more often than chance.
                        // Said here so the last rung is not read as the price.
                        <Text style={styles.anatomyLine}>
                          Legs from the same game land together more often than chance, so the ticket prices a little
                          better than this ladder's last rung.
                        </Text>
                      )}

                      {a.drags.length > 0 && (
                        <>
                          <Text style={styles.anatomyHead}>Costing you the most</Text>
                          {a.drags.map((d) => (
                            <Text key={d.label} style={styles.anatomyLine}>
                              <Text style={styles.anatomyLineKey}>{d.label}</Text>
                              {`  ${(d.prob * 100).toFixed(0)}% — divides your chance by ${d.divisor.toFixed(2)}`}
                            </Text>
                          ))}
                        </>
                      )}

                      {a.deadWeight.length > 0 && (
                        <>
                          <Text style={styles.anatomyHead}>Buying you almost nothing</Text>
                          <Text style={styles.anatomyLine}>
                            {a.deadWeight.map((d) => d.label).join(', ')}
                            {` — ${a.deadWeight.length === 1 ? 'this leg adds' : 'these add'} under `}
                            {`${(Math.max(...a.deadWeight.map((d) => d.addsPct)) * 100).toFixed(0)}% to the payout and still pays full vig.`}
                          </Text>
                        </>
                      )}
                    </>
                  )}
                </View>
              );
            })()}

            {/*
              * Keeping the ticket is what makes any of the rest measurable. A
              * parlay nobody wrote down cannot be graded, and without graded
              * parlays the calibration below has nothing to say.
              */}
            <View style={styles.ticketRow}>
              <TouchableOpacity
                style={styles.keep}
                activeOpacity={0.85}
                onPress={() => {
                  eng.saveTicket({
                    legs: picked.map((l) => ({ pickId: l.key, gameId: l.gameId, label: l.label, prob: l.prob, american: l.american, status: 'open' })),
                    modelProb: priced.prob,
                    bookMultiple: anatomy(picked, priced)?.bookMultiple ?? null,
                    stake: 1,
                  });
                  setPicked([]);
                }}
                accessibilityRole="button"
                accessibilityLabel="Keep this ticket and track how it does"
              >
                <Ionicons name="bookmark-outline" size={13} color={colors.green} />
                <Text style={styles.keepText}>Track this ticket</Text>
              </TouchableOpacity>
            </View>

            {eng.parlay.settled > 0 && (
              <View style={styles.record}>
                <Text style={styles.anatomyHead}>Your parlays so far</Text>
                <Text style={styles.anatomyLine}>
                  <Text style={styles.anatomyLineKey}>{eng.parlay.won}-{eng.parlay.lost}</Text>
                  {`  from ${eng.parlay.settled} settled`}
                  {eng.parlay.roi != null ? `  ·  ${eng.parlay.roi >= 0 ? '+' : ''}${(eng.parlay.roi * 100).toFixed(0)}% on turnover` : ''}
                  {eng.parlay.open ? `  ·  ${eng.parlay.open} still live` : ''}
                </Text>
                <Text style={styles.anatomyLine}>
                  {`The model expected ${eng.parlay.expected.toFixed(1)} of them to come in; ${eng.parlay.actual} did.`}
                </Text>
                {/*
                  * The number this is all for, and the one it would be easiest to
                  * overstate. Ten losing long shots are what ten long shots
                  * normally look like, so the correction stays near 1 until the
                  * sample contains enough expected wins to mean something.
                  */}
                <Text style={styles.anatomyLine}>
                  {eng.parlay.calibration.reliability < 0.25
                    ? `Too early to correct the model from this: ${eng.parlay.calibration.basis}. Long shots lose almost every time whether the price is right or not, so it takes a good many before the record says anything.`
                    : `Your tickets come in ${eng.parlay.calibration.factor < 1 ? 'less' : 'more'} often than the model says — the builder below marks its numbers by ${Math.abs(1 - eng.parlay.calibration.factor) * 100 < 1 ? 'under a' : `${Math.round(Math.abs(1 - eng.parlay.calibration.factor) * 100)}%`} accordingly (${eng.parlay.calibration.basis}).`}
                </Text>
              </View>
            )}

            <TouchableOpacity style={styles.clear} activeOpacity={0.8} onPress={() => setPicked([])}>
              <Text style={styles.clearText}>Clear slip</Text>
            </TouchableOpacity>
          </>
        ) : (
          <Text style={styles.slipEmpty}>Tap legs below to build a ticket. The model prices it as you go.</Text>
        )}
      </View>

      {/* ---- the board ---- */}
      <ScrollView contentContainerStyle={styles.body}>
        {rows.map((r) => {
          const open = openGame === r.gameId;
          const quotes = quotesFor(r.game);
          const quote = quoteFor(r.gameId, quotes);
          const legs = legsFor(r, abbr(r.game.awayId), abbr(r.game.homeId), quote);
          return (
            <View key={r.gameId} style={styles.game}>
              <TouchableOpacity style={styles.gameHead} activeOpacity={0.85} onPress={() => setOpenGame(open ? null : r.gameId)}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.gameTeams}>{abbr(r.game.awayId)} @ {abbr(r.game.homeId)}</Text>
                  <Text style={styles.gameMeta}>
                    {new Date(r.game.kickoff).toLocaleDateString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}
                    {' · '}model edge +{r.spreadEdge.toFixed(1)}{r.edgeUnit === 'pct' ? '%' : ''}
                    {' · '}{quote.name}
                  </Text>
                </View>
                <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={15} color={colors.inkFaint} />
              </TouchableOpacity>
              {open && quotes.length > 1 && (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.bookRow}>
                  {[{ book: 'best', name: 'Best available' }, ...quotes].map((q) => {
                    const on = (books[r.gameId] ?? 'best') === q.book;
                    return (
                      <TouchableOpacity
                        key={q.book}
                        style={[styles.book, on && styles.bookOn]}
                        activeOpacity={0.85}
                        onPress={() => {
                          setBooks((b) => ({ ...b, [r.gameId]: q.book }));
                          // Legs already on the slip were priced at the old book.
                          setPicked((cur) => cur.filter((l) => l.gameId !== r.gameId));
                        }}
                        accessibilityRole="radio"
                        accessibilityState={{ selected: on }}
                      >
                        <Text style={[styles.bookText, on && styles.bookTextOn]}>{q.name}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </ScrollView>
              )}
              {open && quotes.length === 1 && (
                <Text style={styles.oneBook}>
                  One book on file ({quotes[0].name}). Per-book prices land with the next data refresh.
                </Text>
              )}
              {open && (
                <View style={styles.legs}>
                  {legs.map((l) => {
                    const on = picked.some((p) => p.key === l.key);
                    const full = !on && picked.length >= maxLegs;
                    return (
                      <TouchableOpacity
                        key={l.key}
                        style={[styles.leg, on && styles.legOn, full && styles.legFull]}
                        activeOpacity={0.85}
                        onPress={() => toggle(l)}
                        disabled={full}
                      >
                        <Text style={[styles.legLabel, on && { color: colors.bg }]}>{l.label}</Text>
                        <Text style={[styles.legProb, numeric, on && { color: colors.bg }]}>{(l.prob * 100).toFixed(0)}%</Text>
                        {l.american != null && <Text style={[styles.legOdds, numeric, on && { color: colors.bg }]}>{fmtOdds(l.american)}</Text>}
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )}
            </View>
          );
        })}
        {!rows.length && <Text style={styles.slipEmpty}>No open games to price right now.</Text>}
        <Text style={styles.legal}>
          Probabilities come from the same projections the Record tab grades, and prices from the book you selected —
          "best available" shops each leg to whichever book is paying most. Correlation on same-game legs is a flat,
          documented haircut, not a fitted copula: deliberately conservative, and never better than the independent price.
        </Text>
      </ScrollView>
    </View>
  );
}

function Header({ onBack, onUpgrade, tier }: { onBack: () => void; onUpgrade: () => void; tier: ReturnType<typeof useEntitlements>['tier'] }) {
  return (
    <SafeAreaView edges={['top']} style={styles.headSafe}>
      <View style={styles.head}>
        <TouchableOpacity onPress={onBack} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
          <Ionicons name="chevron-back" size={22} color={colors.ink} />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Parlay Lab</Text>
          <Text style={styles.sub}>Fair price vs the book you actually use</Text>
        </View>
        <TierPill tier={tier} onPress={onUpgrade} />
      </View>
      <View style={styles.switchRow}><LeagueSwitch /></View>
    </SafeAreaView>
  );
}

function Price({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <View style={{ flex: 1 }}>
      <Text style={styles.priceLabel}>{label}</Text>
      <Text style={[styles.priceValue, numeric, tone ? { color: tone } : null]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.bg },
  headSafe: { backgroundColor: colors.bg },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
  switchRow: { paddingHorizontal: spacing.lg, paddingBottom: spacing.md },
  title: { ...T.title, color: colors.ink, fontSize: 22 },
  sub: { color: colors.inkFaint, fontSize: 11, fontWeight: '700' },

  slip: { margin: spacing.lg, marginTop: 0, padding: spacing.md, backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.borderHi },
  slipHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  slipTitle: { color: colors.ink, fontSize: 14, fontWeight: '900' },
  slipMax: { color: colors.inkFaint, fontSize: 11, fontWeight: '800' },
  slipEmpty: { color: colors.inkFaint, fontSize: 12, lineHeight: 17, marginTop: 6 },
  slipLegs: { gap: 6, marginTop: spacing.sm },
  slipLeg: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, backgroundColor: colors.cardAlt, borderRadius: radius.sm, paddingHorizontal: spacing.sm, paddingVertical: 7 },
  slipLegText: { color: colors.ink, fontSize: 12, fontWeight: '800', flex: 1 },
  slipLegProb: { color: colors.inkDim, fontSize: 11, fontWeight: '800' },

  priceRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md, paddingTop: spacing.md, borderTopWidth: 1, borderTopColor: colors.divider },
  priceLabel: { color: colors.inkFaint, fontSize: 8, fontWeight: '900', letterSpacing: 0.8 },
  priceValue: { color: colors.ink, fontSize: 16, fontWeight: '900', marginTop: 2 },
  verdict: { color: colors.inkDim, fontSize: 11, lineHeight: 16, marginTop: spacing.sm },
  anatomy: { marginTop: spacing.md, paddingTop: spacing.md, borderTopWidth: 1, borderTopColor: colors.divider },
  anatomyTop: { flexDirection: 'row', gap: spacing.sm },
  anatomyBig: { color: colors.ink, fontSize: 14, fontWeight: '800', marginTop: 2 },
  anatomyToggle: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: spacing.sm },
  anatomyToggleText: { color: colors.inkGhost, fontSize: 11, fontWeight: '700' },
  anatomyHead: { color: colors.inkFaint, fontSize: 10, fontWeight: '800', letterSpacing: 0.6, textTransform: 'uppercase', marginTop: spacing.md, marginBottom: 6 },
  ladderRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginBottom: 5 },
  ladderLegs: { color: colors.inkDim, fontSize: 11, width: 52 },
  ladderTrack: { flex: 1, height: 5, borderRadius: 3, backgroundColor: colors.divider, overflow: 'hidden' },
  ladderFill: { height: 5, borderRadius: 3, backgroundColor: colors.green },
  ladderPct: { color: colors.inkDim, fontSize: 11, width: 74, textAlign: 'right' },
  anatomyLine: { color: colors.inkDim, fontSize: 11, lineHeight: 16, marginBottom: 3 },
  ticketRow: { flexDirection: 'row', marginTop: spacing.md },
  keep: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: spacing.md, paddingVertical: 8, borderRadius: radius.md, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  keepText: { color: colors.green, fontSize: 11, fontWeight: '800' },
  record: { marginTop: spacing.md, paddingTop: spacing.md, borderTopWidth: 1, borderTopColor: colors.divider },
  anatomyLineKey: { color: colors.ink, fontWeight: '700' },
  clear: { alignSelf: 'flex-start', marginTop: spacing.sm },
  clearText: { color: colors.inkGhost, fontSize: 11, fontWeight: '800' },

  body: { padding: spacing.lg, paddingTop: 0, paddingBottom: clearance.overlay },
  game: { marginBottom: spacing.sm, backgroundColor: colors.card, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' },
  gameHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, padding: spacing.md },
  gameTeams: { color: colors.ink, fontSize: 13, fontWeight: '900' },
  gameMeta: { color: colors.inkFaint, fontSize: 10, marginTop: 2 },
  legs: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, padding: spacing.md, paddingTop: 0 },
  bookRow: { gap: 6, paddingHorizontal: spacing.md, paddingBottom: spacing.sm },
  book: { paddingHorizontal: 11, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: colors.cardAlt, borderWidth: 1, borderColor: colors.border },
  bookOn: { borderColor: colors.gold, backgroundColor: colors.goldSoft },
  bookText: { color: colors.inkDim, fontSize: 11, fontWeight: '800' },
  bookTextOn: { color: colors.gold },
  oneBook: { color: colors.inkGhost, fontSize: 11, lineHeight: 16, paddingHorizontal: spacing.md, paddingBottom: spacing.sm },
  leg: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 7, borderRadius: radius.sm, backgroundColor: colors.cardAlt, borderWidth: 1, borderColor: colors.border },
  legOn: { backgroundColor: colors.green, borderColor: colors.green },
  legFull: { opacity: 0.35 },
  legLabel: { color: colors.ink, fontSize: 11, fontWeight: '800' },
  legProb: { color: colors.green, fontSize: 11, fontWeight: '900' },
  legOdds: { color: colors.inkFaint, fontSize: 10, fontWeight: '700' },

  pitch: { color: colors.inkDim, fontSize: 12, lineHeight: 18, marginTop: spacing.lg },
  legal: { color: colors.inkGhost, fontSize: 10, lineHeight: 15, marginTop: spacing.lg, textAlign: 'center' },
});
