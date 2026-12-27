/**
 * Player props, ours against the exchange's.
 *
 * Kalshi prices a player going over a number and that price is already a
 * probability. On its own it is just Kalshi with a different font, so every row
 * carries our own chance beside it, worked out from what that player has
 * actually done, and the gap between the two.
 *
 * The gap is presented as a question rather than an edge, and the reason is in
 * the data. The widest disagreements are almost always ours being naive: a
 * quarterback who took the job in November averages the weeks he barely played,
 * and the market knows he is starting now. So every row shows how many games
 * our number rests on, and sorting defaults to agreement rather than to the
 * biggest gap — leading with the widest gaps would lead with our worst rows.
 */
import React, { useMemo, useState } from 'react';
import { View, Text, ScrollView, TouchableOpacity, TextInput, StyleSheet, ActivityIndicator } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { colors, numeric, radius, spacing, clearance } from '@/theme';
import { TabHeader } from '@/components/TabHeader';
import { useActiveLeague } from '@/league/LeagueContext';
import { useSports } from '@/sports/SportsContext';
import { DATA_URL } from '@/context/TeamsContext';
import { LEAGUE_BY_KEY } from '@/sports/types';
import type { SportPropMarket, SportPropsFile } from '@/sports/feed';
import { haptic } from '@/utils/haptics';

type Sort = 'agree' | 'gap' | 'likely';

/** Below this many games, our average is a guess wearing a decimal point. */
const THIN_SAMPLE = 5;

export function PropsScreen() {
  const view = useActiveLeague();
  const { feeds, ensure } = useSports();
  const meta = LEAGUE_BY_KEY[view.id];
  const [q, setQ] = useState('');
  const [stat, setStat] = useState<string | null>(null);
  const [sort, setSort] = useState<Sort>('agree');

  React.useEffect(() => { ensure(view.id); }, [view.id, ensure]);

  /*
   * The generic leagues publish props under their own slug and arrive with the
   * rest of their feed. The NFL predates them and sits at the root, outside
   * that loader entirely — which is why this screen first told the owner there
   * were no NFL markets while eight hundred of them sat in the file.
   */
  const [rootProps, setRootProps] = useState<{ file: SportPropsFile | null; loading: boolean }>({ file: null, loading: false });
  const bespoke = view.bespoke;
  React.useEffect(() => {
    if (!bespoke) return;
    let live = true;
    setRootProps({ file: null, loading: true });
    fetch(`${DATA_URL}/props.json`, { headers: { accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (live) setRootProps({ file: j as SportPropsFile | null, loading: false }); })
      .catch(() => { if (live) setRootProps({ file: null, loading: false }); });
    return () => { live = false; };
  }, [bespoke, view.id]);

  const file = bespoke ? rootProps.file : feeds[view.id]?.props ?? null;
  const loading = bespoke ? rootProps.loading : !!feeds[view.id]?.loading;

  const rows = useMemo(() => {
    const all = (file?.markets ?? []) as SportPropMarket[];
    const needle = q.trim().toLowerCase();
    const filtered = all.filter((m) => {
      if (m.prob == null) return false;
      if (stat && m.stat !== stat) return false;
      if (needle && !m.player.toLowerCase().includes(needle)) return false;
      return true;
    });
    const gap = (m: SportPropMarket) => (m.edge == null ? -1 : Math.abs(m.edge));
    if (sort === 'gap') return filtered.sort((a, b) => gap(b) - gap(a));
    if (sort === 'likely') return filtered.sort((a, b) => (b.prob ?? 0) - (a.prob ?? 0));
    // Agreement first: the rows where both numbers say the same thing are the
    // ones where our number is behaving, which is where to start reading.
    return filtered.sort((a, b) => {
      if (a.edge == null) return 1;
      if (b.edge == null) return -1;
      return gap(a) - gap(b);
    });
  }, [file, q, stat, sort]);

  const withOurs = rows.filter((m) => m.model != null).length;

  return (
    <SafeAreaView edges={['top']} style={styles.safe}>
      <TabHeader
        title="Props"
        subtitle={file ? `${meta.name} · ${rows.length} market${rows.length === 1 ? '' : 's'} on Kalshi` : meta.name}
      />

      {!file && !loading && (
        <View style={styles.empty}>
          <Ionicons name="pricetags-outline" size={26} color={colors.inkFaint} />
          <Text style={styles.emptyText}>
            Kalshi lists no player markets for {meta.name} right now. It carries basketball, football and hockey
            while they are playing; the rest of the board has none to price.
          </Text>
        </View>
      )}
      {loading && !file && <ActivityIndicator color={colors.green} style={{ marginTop: 40 }} />}

      {!!file && (
        <>
          <View style={styles.search}>
            <Ionicons name="search" size={14} color={colors.inkGhost} />
            <TextInput
              style={styles.input}
              value={q}
              onChangeText={setQ}
              placeholder="Search a player"
              placeholderTextColor={colors.inkGhost}
              autoCorrect={false}
            />
            {!!q && (
              <TouchableOpacity onPress={() => setQ('')} accessibilityRole="button" accessibilityLabel="Clear search">
                <Ionicons name="close-circle" size={15} color={colors.inkGhost} />
              </TouchableOpacity>
            )}
          </View>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chips} contentContainerStyle={styles.chipsInner}>
            <Chip label="All" on={stat == null} onPress={() => setStat(null)} />
            {file.stats.map((s) => <Chip key={s} label={s} on={stat === s} onPress={() => setStat(s)} />)}
          </ScrollView>

          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chips} contentContainerStyle={styles.chipsInner}>
            <Chip label="Closest agreement" on={sort === 'agree'} onPress={() => setSort('agree')} />
            <Chip label="Biggest gap" on={sort === 'gap'} onPress={() => setSort('gap')} />
            <Chip label="Most likely" on={sort === 'likely'} onPress={() => setSort('likely')} />
          </ScrollView>

          <ScrollView contentContainerStyle={styles.body}>
            {sort === 'gap' && (
              <Text style={styles.warn}>
                Read these the other way round. The widest gaps are usually our number being naive rather than the
                market being wrong — a player who has just moved into a bigger role still averages the weeks he did
                not have it. Check the games count on each row.
              </Text>
            )}

            {rows.slice(0, 300).map((m) => {
              const thin = m.games != null && m.games < THIN_SAMPLE;
              return (
                <View key={m.ticker} style={styles.row}>
                  <View style={styles.rowTop}>
                    <Text style={styles.player} numberOfLines={1}>{m.player}</Text>
                    <Text style={styles.line} numberOfLines={1}>{m.line != null ? `${m.line}+` : ''} {m.stat}</Text>
                  </View>
                  <View style={styles.nums}>
                    <Num label="KALSHI" value={`${((m.prob ?? 0) * 100).toFixed(0)}%`} />
                    <Num
                      label="OURS"
                      value={m.model == null ? '—' : `${(m.model * 100).toFixed(0)}%`}
                      tone={m.model == null ? colors.inkGhost : undefined}
                    />
                    <Num
                      label="GAP"
                      // Rounding a gap of -0.4 to a whole number printed "-0",
                      // which reads as a direction rather than as agreement.
                      value={m.edge == null ? '—' : gapLabel(m.edge)}
                      tone={m.edge == null ? colors.inkGhost : Math.abs(m.edge) < 0.05 ? colors.inkDim : m.edge > 0 ? colors.green : colors.negative}
                    />
                  </View>
                  <Text style={styles.basis} numberOfLines={1}>
                    {m.model == null
                      ? 'No season of his on file for this stat, so no number of ours to compare.'
                      : `He averages ${trim(m.average)}${m.games != null ? ` over ${m.games} game${m.games === 1 ? '' : 's'}` : ''}.${thin ? ' Too few to lean on.' : ''}`}
                  </Text>
                </View>
              );
            })}

            <Text style={styles.foot}>
              {`${withOurs} of these ${rows.length} carry a number of ours. `}
              Ours comes from what the player has actually done — it knows nothing about tonight's opponent, his
              minutes, or who else is out. The market knows all of it. Treat a disagreement as somewhere to look,
              not as an edge.
            </Text>
            <Text style={styles.foot}>
              Prices are mid-market on Kalshi, a regulated exchange. DraftKings and Underdog do not publish theirs.
            </Text>
          </ScrollView>
        </>
      )}
    </SafeAreaView>
  );
}

/** A gap, with no negative zero: under half a point either way is agreement. */
function gapLabel(edge: number): string {
  const pts = edge * 100;
  if (Math.abs(pts) < 0.5) return '0';
  return `${pts > 0 ? '+' : ''}${pts.toFixed(0)}`;
}

/** One decimal at most: a per-game average of 30.29 is false precision. */
const trim = (n: number | null | undefined) =>
  (n == null ? '—' : Number.isInteger(n) ? String(n) : n.toFixed(1));

function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <TouchableOpacity
      style={[styles.chip, on && styles.chipOn]}
      activeOpacity={0.85}
      onPress={() => { haptic('select'); onPress(); }}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      {...({ 'aria-selected': on } as object)}
    >
      <Text style={[styles.chipText, on && styles.chipTextOn]}>{label}</Text>
    </TouchableOpacity>
  );
}

function Num({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <View style={{ flex: 1 }}>
      <Text style={styles.numLabel}>{label}</Text>
      <Text style={[styles.numValue, numeric, tone ? { color: tone } : null]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  search: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: spacing.lg, marginTop: spacing.sm, paddingHorizontal: spacing.md, paddingVertical: 9, backgroundColor: colors.card, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
  input: { flex: 1, color: colors.ink, fontSize: 13, padding: 0 },
  chips: { flexGrow: 0, flexShrink: 0, marginTop: spacing.sm },
  chipsInner: { paddingHorizontal: spacing.lg, gap: 6, alignItems: 'flex-start' },
  chip: { paddingHorizontal: 11, paddingVertical: 6, borderRadius: radius.pill, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border },
  chipOn: { borderColor: colors.green },
  chipText: { color: colors.inkDim, fontSize: 11, fontWeight: '700', textTransform: 'capitalize' },
  chipTextOn: { color: colors.green },
  body: { padding: spacing.lg, paddingBottom: clearance.dock },
  row: { backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border, padding: spacing.md, marginBottom: spacing.sm },
  rowTop: { flexDirection: 'row', alignItems: 'baseline', gap: spacing.sm },
  player: { color: colors.ink, fontSize: 13, fontWeight: '800', flex: 1 },
  line: { color: colors.inkDim, fontSize: 11, fontWeight: '700', textTransform: 'capitalize' },
  nums: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  numLabel: { color: colors.inkFaint, fontSize: 9, fontWeight: '800', letterSpacing: 0.6 },
  numValue: { color: colors.ink, fontSize: 15, fontWeight: '800', marginTop: 1 },
  basis: { color: colors.inkFaint, fontSize: 10, lineHeight: 14, marginTop: 6 },
  warn: { color: colors.inkDim, fontSize: 11, lineHeight: 16, marginBottom: spacing.md, padding: spacing.md, backgroundColor: colors.card, borderRadius: radius.md, borderWidth: 1, borderColor: colors.border },
  foot: { color: colors.inkFaint, fontSize: 10, lineHeight: 15, marginTop: spacing.md },
  empty: { alignItems: 'center', gap: 10, margin: spacing.lg, padding: spacing.xl, backgroundColor: colors.card, borderRadius: radius.lg, borderWidth: 1, borderColor: colors.border },
  emptyText: { color: colors.inkFaint, fontSize: 12, textAlign: 'center', lineHeight: 17, maxWidth: 300 },
});
