import { useFocusEffect } from 'expo-router';
import React, { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { fmtAmerican } from '../model/betBoard';
import {
  clvOf,
  fairCloseAmerican,
  fetchMissingCloses,
  ledgerCsv,
  loadLedger,
  pnlOf,
  saveLedger,
  summarize,
  updateLedgerBet,
  type LedgerBet,
} from '../model/clv';
import { fmtMoney } from '../model/kelly';
import { BOOK_TITLES, getOddsPapiKey } from '../model/oddspapi';
import { C, S } from '../theme';

/**
 * CLV: every approved bet, the price taken, and Pinnacle's de-vigged closing
 * price. One button fetches missing closes from OddsPapi history (finished
 * matches only, one call per 5 s).
 */
export default function ClvScreen() {
  const [bets, setBets] = useState<LedgerBet[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      void loadLedger().then(setBets);
    }, []),
  );

  const sum = useMemo(() => summarize(bets), [bets]);
  const sorted = useMemo(() => [...bets].sort((a, b) => b.matchDate.localeCompare(a.matchDate)), [bets]);

  const fetchCloses = async () => {
    setMsg(null);
    const key = await getOddsPapiKey();
    if (!key) {
      setMsg('Add your OddsPapi key in More, All odds, then try again.');
      return;
    }
    setBusy('Starting');
    const next = await fetchMissingCloses(key, bets, (d, t) => setBusy(t === 0 ? null : `Fetching ${d} of ${t}`));
    await saveLedger(next);
    setBets(next);
    setBusy(null);
    const errs = next.filter((b) => b.closeError).length;
    setMsg(errs ? `${errs} bet${errs > 1 ? 's' : ''} without a close yet. Reason shown on each.` : 'Closes up to date.');
  };

  const patch = async (id: string, p: Partial<LedgerBet>) => setBets(await updateLedgerBet(id, p));

  const copyCsv = async () => {
    const csv = ledgerCsv(bets);
    try {
      if (Platform.OS === 'web' && navigator.clipboard) {
        await navigator.clipboard.writeText(csv);
        setMsg('CSV copied.');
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
              : 'No closes yet. Tap Fetch closing lines.'}
          </Text>
          <Text style={[S.faint, { marginTop: 4 }]}>
            {sum.ci
              ? `95% range ${(sum.ci[0] * 100).toFixed(1)}% to ${(sum.ci[1] * 100).toFixed(1)}%${sum.ci[0] > 0 ? ', edge confirmed' : sum.ci[1] < 0 ? ', model is behind the market' : ', not proven yet'}`
              : `Need 10+ closes for a 95% range (have ${sum.withClose}). About 50 gives a real read.`}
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
            <Text style={S.btnText}>Fetch closing lines</Text>
          )}
        </Pressable>
        {msg && <Text style={[S.dim, { marginTop: 8 }]}>{msg}</Text>}

        <Text style={[S.label, { marginTop: 16 }]}>Bets</Text>
        {sorted.map((b) => (
          <BetCard key={b.id} b={b} onPatch={(p) => void patch(b.id, p)} />
        ))}

        <Pressable onPress={() => void copyCsv()} hitSlop={8} style={{ marginTop: 8 }}>
          <Text style={st.link}>Copy as CSV</Text>
        </Pressable>
        <Text style={[S.faint, { marginTop: 12 }]}>
          CLV = your price x Pinnacle&apos;s no-vig closing chance - 1. Positive means the line moved your way after you bet.
          Closes come from OddsPapi history once a match is finished. Bets marked Not placed are left out.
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
        vs {opp} · {b.matchDate} · {BOOK_TITLES[b.book] ?? b.book}
        {b.stake !== null ? ` · ${fmtMoney(b.stake)}` : ''}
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

      <View style={[S.row, { gap: 8, marginTop: 10, flexWrap: 'wrap' }]}>
        {b.placed !== true && (
          <>
            <Text style={[S.faint, { marginRight: 2 }]}>{b.placed === null ? 'Placed?' : 'Not placed'}</Text>
            <Pill on={false} label="Yes" onPress={() => onPatch({ placed: true })} />
            {b.placed === null && <Pill on={false} label="No" onPress={() => onPatch({ placed: false })} />}
          </>
        )}
        <Pill on={b.result === 'W'} label="Won" onPress={() => onPatch({ result: b.result === 'W' ? null : 'W' })} />
        <Pill on={b.result === 'L'} label="Lost" onPress={() => onPatch({ result: b.result === 'L' ? null : 'L' })} />
        {b.placed === true && <Pill on={false} label="Not placed" onPress={() => onPatch({ placed: false })} />}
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
});
