import { useFocusEffect } from 'expo-router';
import React, { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { fmtAmerican } from '../model/betBoard';
import { REVIEW_AT, reviewBets, reviewText, type Group, type Review } from '../model/betReview';
import {
  clvOf,
  fairCloseAmerican,
  fetchMissingCloses,
  kindOf,
  ledgerCsv,
  loadLedger,
  marketOf,
  needsClose,
  pnlOf,
  saveLedger,
  summarize,
  slipSummary,
  SLIP_TARGET,
  updateLedgerBet,
  type LedgerBet,
} from '../model/clv';
import { gradeResults } from '../model/grading';
import { storeGet, storeSet } from '../model/odds';
import { fmtMoney } from '../model/kelly';
import { BOOK_TITLES, getOddsPapiKey } from '../model/oddspapi';
import { C, S } from '../theme';

/** Closes cost OddsPapi quota, so the automatic fetch runs at most this often. */
const AUTO_CLOSE_SLOT = 'clv_auto_close_at';
const AUTO_CLOSE_EVERY_MS = 6 * 3_600_000;

/**
 * CLV and bet review: every approved bet (pre-game and live), the price
 * taken, and Pinnacle's de-vigged benchmark price. Opening the screen grades
 * it automatically: results from the free LoL Esports schedule every time,
 * closes from OddsPapi history at most every 6 h (finished matches only,
 * one call per 5 s). The review splits graded bets by type, book, timing,
 * edge and price, and flags what to cut once ~100 are in.
 */
export default function ClvScreen() {
  const [bets, setBets] = useState<LedgerBet[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      let alive = true;
      void (async () => {
        let cur = await loadLedger();
        if (alive) setBets(cur);
        // 1. Results: free, every visit.
        const r = await gradeResults(cur);
        if (r.graded > 0 || r.bets !== cur) {
          cur = r.bets;
          await saveLedger(cur);
          if (alive) setBets(cur);
        }
        // 2. Closes: OddsPapi quota, so at most every 6 h and only when a bet needs one.
        const key = await getOddsPapiKey();
        const last = Number((await storeGet(AUTO_CLOSE_SLOT)) ?? 0);
        if (!key || needsClose(cur, Date.now()).length === 0 || Date.now() - last < AUTO_CLOSE_EVERY_MS) {
          if (alive && r.graded > 0) setMsg(`Graded ${r.graded} result${r.graded > 1 ? 's' : ''}.`);
          return;
        }
        await storeSet(AUTO_CLOSE_SLOT, String(Date.now()));
        if (alive) setBusy('Grading closes');
        cur = await fetchMissingCloses(key, cur, (d, t) => alive && setBusy(t === 0 ? null : `Grading closes ${d} of ${t}`));
        await saveLedger(cur);
        if (alive) {
          setBets(cur);
          setBusy(null);
          setMsg(`Graded ${r.graded} result${r.graded === 1 ? '' : 's'} and fetched closes.`);
        }
      })();
      return () => {
        alive = false;
      };
    }, []),
  );

  const sum = useMemo(() => summarize(bets), [bets]);
  const slip = useMemo(() => slipSummary(bets), [bets]);
  const review = useMemo(() => reviewBets(bets, (k) => BOOK_TITLES[k] ?? k), [bets]);
  const sorted = useMemo(() => [...bets].sort((a, b) => b.matchDate.localeCompare(a.matchDate)), [bets]);

  const fetchCloses = async () => {
    setMsg(null);
    const key = await getOddsPapiKey();
    if (!key) {
      setMsg('Add your OddsPapi key in More, All odds, then try again.');
      return;
    }
    setBusy('Starting');
    const graded = await gradeResults(bets);
    const next = await fetchMissingCloses(key, graded.bets, (d, t) => setBusy(t === 0 ? null : `Fetching ${d} of ${t}`));
    await storeSet(AUTO_CLOSE_SLOT, String(Date.now()));
    await saveLedger(next);
    setBets(next);
    setBusy(null);
    const errs = next.filter((b) => b.closeError).length;
    setMsg(
      (errs ? `${errs} bet${errs > 1 ? 's' : ''} without a close yet. Reason shown on each.` : 'Closes up to date.') +
        (graded.error ? ` ${graded.error}.` : ''),
    );
  };

  const patch = async (id: string, p: Partial<LedgerBet>) => setBets(await updateLedgerBet(id, p));

  const copyText = async (text: string, what: string) => {
    try {
      if (Platform.OS === 'web' && navigator.clipboard) {
        await navigator.clipboard.writeText(text);
        setMsg(`${what} copied.`);
      } else setMsg('Copy works in the web app.');
    } catch {
      setMsg('Could not copy.');
    }
  };

  const mean = sum.meanClv;
  return (
    <SafeAreaView style={S.screen}>
      <ScrollView contentContainerStyle={S.scroll}>
        <View style={S.card}>
          <Text style={S.label}>Average CLV vs Pinnacle close</Text>
          <Text style={[st.big, { color: mean === null ? C.dim : mean >= 0 ? C.green : C.red }]}>
            {mean === null ? '—' : `${mean >= 0 ? '+' : ''}${(mean * 100).toFixed(1)}%`}
          </Text>
          <Text style={S.dim}>
            {sum.withClose > 0
              ? `Beat the close on ${sum.beatClose} of ${sum.withClose} bets`
              : 'No closes yet. They fill in after each match.'}
          </Text>
          <Text style={[S.faint, { marginTop: 4 }]}>
            {sum.ci
              ? `95% range ${(sum.ci[0] * 100).toFixed(1)}% to ${(sum.ci[1] * 100).toFixed(1)}%${sum.ci[0] > 0 ? ', edge confirmed' : sum.ci[1] < 0 ? ', model is behind the market' : ', not proven yet'}`
              : `Need 10+ closes for a 95% range (have ${sum.withClose}). About 50 gives a real read.`}
          </Text>
          <Text style={[S.faint, { marginTop: 4 }]}>
            {slip.checked > 0
              ? `Slip check: ${slip.fillable} of ${slip.checked} alerts fillable at the shown price (${Math.round((slip.rate ?? 0) * 100)}%, target ${Math.round(SLIP_TARGET * 100)}%)`
              : 'Slip check: enter the slip price after Approve to see how often alerts can really be filled.'}
          </Text>
          <View style={st.tiles}>
            <Tile k="Bets" v={String(sum.counted)} />
            <Tile k="Staked" v={fmtMoney(sum.staked)} />
            <Tile k="P/L" v={`${sum.pnl >= 0 ? '+' : '-'}${fmtMoney(Math.abs(sum.pnl))}`} color={sum.pnl >= 0 ? C.green : C.red} />
          </View>
        </View>

        <Pressable style={[S.btn, busy !== null && { opacity: 0.6 }]} onPress={() => void fetchCloses()} disabled={busy !== null}>
          {busy ? (
            <View style={[S.row, { gap: 10 }]}>
              <ActivityIndicator color={C.bg} />
              <Text style={S.btnText}>{busy}</Text>
            </View>
          ) : (
            <Text style={S.btnText}>Grade now</Text>
          )}
        </Pressable>
        {msg && <Text style={[S.dim, { marginTop: 8 }]}>{msg}</Text>}

        <ReviewCard r={review} onCopy={() => void copyText(reviewText(review), 'Review')} />

        <Text style={[S.label, { marginTop: 16 }]}>Bets</Text>
        {sorted.map((b) => (
          <BetCard key={b.id} b={b} onPatch={(p) => void patch(b.id, p)} />
        ))}

        <Pressable onPress={() => void copyText(ledgerCsv(bets), 'CSV')} hitSlop={8} style={{ marginTop: 8 }}>
          <Text style={st.link}>Copy as CSV</Text>
        </Pressable>
        <Text style={[S.faint, { marginTop: 12 }]}>
          CLV = your price x Pinnacle&apos;s no-vig closing chance - 1. Positive means the line moved your way after you bet.
          Live bets are graded against Pinnacle 5 min after the bet. Results come from the LoL Esports schedule; tap Won or Lost
          to override. Closes come from OddsPapi history once a match is finished. Bets marked Not placed are left out.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

function Tile({ k, v, color }: { k: string; v: string; color?: string }) {
  return (
    <View style={st.tile}>
      <Text style={S.faint}>{k}</Text>
      <Text style={[st.tileV, color ? { color } : null]}>{v}</Text>
    </View>
  );
}

function BetCard({ b, onPatch }: { b: LedgerBet; onPatch: (p: Partial<LedgerBet>) => void }) {
  const [editing, setEditing] = useState(false);
  const [price, setPrice] = useState(String(b.american));
  const clv = clvOf(b);
  const fair = fairCloseAmerican(b);
  const pnl = pnlOf(b);
  const off = b.placed === false;
  const opp = b.team === b.homeTeam ? b.awayTeam : b.homeTeam;

  const savePrice = () => {
    const v = parseInt(price.replace('+', ''), 10);
    if (Number.isFinite(v) && Math.abs(v) >= 100) onPatch({ american: v });
    setEditing(false);
  };

  return (
    <View style={[S.card, off && { opacity: 0.5 }]}>
      <View style={[S.row, { justifyContent: 'space-between', gap: 8 }]}>
        <Text style={st.team} numberOfLines={1}>{b.team}</Text>
        <Text style={[st.clv, { color: clv === null ? C.dim : clv >= 0 ? C.green : C.red }]}>
          {clv === null ? '—' : `${clv >= 0 ? '+' : ''}${(clv * 100).toFixed(1)}%`}
        </Text>
      </View>
      <Text style={S.faint}>
        {kindOf(b) === 'live'
          ? `Live · ${marketOf(b) === 'map' ? `Map ${b.mapNumber ?? '?'}` : 'Series'}${b.gameMinute != null ? ` · ${b.gameMinute.toFixed(0)} min` : ''} · `
          : ''}
        vs {opp} · {b.matchDate} · {BOOK_TITLES[b.book] ?? b.book}
        {b.stake !== null ? ` · ${fmtMoney(b.stake)}` : ''}
        {b.result && b.resultSource === 'auto' ? ' · result auto' : ''}
      </Text>

      <View style={[S.row, { gap: 16, marginTop: 8 }]}>
        {editing ? (
          <View style={[S.row, { gap: 8 }]}>
            <TextInput
              style={[S.input, { width: 96, paddingVertical: 8 }]}
              value={price}
              onChangeText={setPrice}
              keyboardType="numbers-and-punctuation"
              autoFocus
              onSubmitEditing={savePrice}
              accessibilityLabel="Price you got, American odds"
            />
            <Pressable onPress={savePrice} hitSlop={8}>
              <Text style={st.link}>Save</Text>
            </Pressable>
          </View>
        ) : (
          <Pressable onPress={() => setEditing(true)} hitSlop={8} accessibilityLabel="Edit price taken">
            <Text style={st.kv}>
              Took <Text style={st.strong}>{fmtAmerican(b.american)}</Text>
            </Text>
          </Pressable>
        )}
        <Text style={st.kv}>
          Close <Text style={st.strong}>{fair === null ? '—' : fmtAmerican(fair)}</Text>
        </Text>
        {pnl !== null && (
          <Text style={[st.kv, { color: pnl >= 0 ? C.green : C.red }]}>
            {pnl >= 0 ? '+' : '-'}{fmtMoney(Math.abs(pnl))}
          </Text>
        )}
      </View>
      {b.closeError && <Text style={[S.faint, { color: C.amber, marginTop: 6 }]}>{b.closeError}</Text>}
      {!b.result && b.gradeNote && <Text style={[S.faint, { color: C.amber, marginTop: 4 }]}>{b.gradeNote}</Text>}

      <View style={[S.row, { gap: 8, marginTop: 10, flexWrap: 'wrap' }]}>
        {b.placed !== true && (
          <>
            <Text style={[S.faint, { marginRight: 2 }]}>{b.placed === null ? 'Placed?' : 'Not placed'}</Text>
            <Pill on={false} label="Yes" onPress={() => onPatch({ placed: true })} />
            {b.placed === null && <Pill on={false} label="No" onPress={() => onPatch({ placed: false })} />}
          </>
        )}
        <Pill on={b.result === 'W'} label="Won" onPress={() => onPatch(b.result === 'W' ? { result: null, resultSource: null } : { result: 'W', resultSource: 'manual' })} />
        <Pill on={b.result === 'L'} label="Lost" onPress={() => onPatch(b.result === 'L' ? { result: null, resultSource: null } : { result: 'L', resultSource: 'manual' })} />
        {b.placed === true && <Pill on={false} label="Not placed" onPress={() => onPatch({ placed: false })} />}
      </View>
    </View>
  );
}

const VERDICT: Record<string, { label: string; color: string }> = {
  keep: { label: 'Keep', color: C.green },
  cut: { label: 'Cut', color: C.red },
  weak: { label: 'Weak', color: C.amber },
  unclear: { label: 'Too early', color: C.dim },
};

const pct = (v: number | null) => (v === null ? '—' : `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`);

function ReviewCard({ r, onCopy }: { r: Review; onCopy: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={[S.card, { marginTop: 16 }]}>
      <Text style={S.label}>Bet review</Text>
      {r.ready ? (
        <Text style={S.body}>
          {r.cuts.length
            ? `Cut: ${r.cuts.map((c) => c.group.key).join(', ')}. The close beats you on these.`
            : `${r.graded} bets graded. Nothing losing to the close yet.`}
        </Text>
      ) : (
        <>
          <Text style={S.body}>
            {r.graded} of {REVIEW_AT} bets graded. Review is due at {REVIEW_AT}.
          </Text>
          <View style={st.bar}>
            <View style={[st.barFill, { width: `${Math.min(100, (r.graded / REVIEW_AT) * 100)}%` }]} />
          </View>
          <Text style={S.faint}>Early numbers below are mostly noise. Don&apos;t cut anything yet.</Text>
        </>
      )}
      <Pressable onPress={() => setOpen((o) => !o)} hitSlop={8} style={{ marginTop: 10 }}>
        <Text style={st.link}>{open ? 'Hide breakdown' : 'Show breakdown'}</Text>
      </Pressable>
      {open && (
        <>
          {r.dims.map((d) => (
            <View key={d.title} style={{ marginTop: 12 }}>
              <Text style={[S.faint, { fontWeight: '700' }]}>{d.title}</Text>
              {d.groups.length === 0 ? (
                <Text style={S.faint}>No graded bets.</Text>
              ) : (
                d.groups.map((g) => <GroupRow key={g.key} g={g} />)
              )}
            </View>
          ))}
          <Pressable onPress={onCopy} hitSlop={8} style={{ marginTop: 12 }}>
            <Text style={st.link}>Copy review as text</Text>
          </Pressable>
          <Text style={[S.faint, { marginTop: 8 }]}>
            Keep = 95% range of CLV above 0. Cut = range below 0 on 15+ closes. Weak = average below 0, not proven. CLV leads; P/L on a
            few dozen bets is mostly luck.
          </Text>
        </>
      )}
    </View>
  );
}

function GroupRow({ g }: { g: Group }) {
  const v = VERDICT[g.verdict];
  return (
    <View style={st.gRow}>
      <View style={{ flex: 1 }}>
        <Text style={st.gKey} numberOfLines={1}>{g.key}</Text>
        <Text style={S.faint}>
          {g.n} bets · W-L {g.wins}-{g.settled - g.wins} · P/L {g.pnl >= 0 ? '+' : '-'}{fmtMoney(Math.abs(g.pnl))}
          {g.roi !== null ? ` (${pct(g.roi)})` : ''}
        </Text>
      </View>
      <View style={{ alignItems: 'flex-end' }}>
        <Text style={[st.gClv, { color: g.meanClv === null ? C.dim : g.meanClv >= 0 ? C.green : C.red }]}>{pct(g.meanClv)}</Text>
        <Text style={[S.faint, { color: v.color, fontWeight: '700' }]}>{v.label}</Text>
      </View>
    </View>
  );
}

function Pill({ on, label, onPress }: { on: boolean; label: string; onPress: () => void }) {
  return (
    <Pressable style={[st.pill, on && { backgroundColor: C.text }]} onPress={onPress} accessibilityRole="button">
      <Text style={[st.pillText, on && { color: C.bg }]}>{label}</Text>
    </Pressable>
  );
}

const st = StyleSheet.create({
  big: { fontSize: 44, fontWeight: '800', letterSpacing: -1, fontVariant: ['tabular-nums'] },
  tiles: { flexDirection: 'row', gap: 8, marginTop: 14 },
  tile: { flex: 1, backgroundColor: C.card2, borderRadius: 12, padding: 10 },
  tileV: { color: C.text, fontSize: 18, fontWeight: '800', fontVariant: ['tabular-nums'] },
  team: { color: C.text, fontSize: 20, fontWeight: '800', flexShrink: 1 },
  clv: { fontSize: 20, fontWeight: '800', fontVariant: ['tabular-nums'] },
  kv: { color: C.dim, fontSize: 15 },
  strong: { color: C.text, fontWeight: '700' },
  link: { color: C.blue, fontSize: 15, fontWeight: '600' },
  pill: { minHeight: 36, paddingHorizontal: 12, borderRadius: 999, backgroundColor: C.card2, justifyContent: 'center' },
  pillText: { color: C.dim, fontSize: 14, fontWeight: '700' },
  bar: { height: 6, borderRadius: 3, backgroundColor: C.card2, marginVertical: 8, overflow: 'hidden' },
  barFill: { height: 6, backgroundColor: C.green },
  gRow: { flexDirection: 'row', gap: 8, paddingVertical: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.card2 },
  gKey: { color: C.text, fontSize: 15, fontWeight: '700' },
  gClv: { fontSize: 16, fontWeight: '800', fontVariant: ['tabular-nums'] },
});
