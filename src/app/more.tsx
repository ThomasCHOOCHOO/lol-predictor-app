import { router, type Href } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { MODEL_VERSION } from '../model/artifacts';
import { BOOK_TITLES } from '../model/oddspapi';
import { getTrackedBalances } from '../model/funds';
import { BALANCE_BOOKS, saveBalancesNow } from '../model/settings';
import { C, S } from '../theme';

const TOOLS: { href: Href; title: string; sub: string }[] = [
  { href: '/clv', title: 'CLV and bet review', sub: 'Auto-graded bets, closing line value, what to cut' },
  { href: '/odds', title: 'All odds', sub: 'Every book, API keys, pinned books, arbs, screenshot import' },
  { href: '/kelly', title: 'Kelly calculator', sub: 'Size any price by hand' },
  { href: '/parlay', title: 'Derivatives', sub: 'Maps, handicaps, parlays, simulation' },
  { href: '/info', title: 'Model', sub: `v${MODEL_VERSION}, calibration, accuracy` },
];

export default function MoreScreen() {
  return (
    <SafeAreaView style={S.screen}>
      <ScrollView contentContainerStyle={S.scroll} keyboardShouldPersistTaps="handled">
        <Text style={[S.h1, { marginBottom: 16 }]}>More</Text>

        <Balances />

        <Text style={[S.label, { marginTop: 8 }]}>Tools</Text>
        <View style={[S.card, { paddingVertical: 4 }]}>
          {TOOLS.map((t, i) => (
            <Pressable
              key={t.title}
              style={[st.item, i > 0 && st.sep]}
              onPress={() => router.push(t.href)}
              accessibilityRole="link"
            >
              <View style={{ flex: 1 }}>
                <Text style={st.title}>{t.title}</Text>
                <Text style={S.faint}>{t.sub}</Text>
              </View>
              <Text style={st.chev}>›</Text>
            </Pressable>
          ))}
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

/** $ at each book. Bets only go to books above $0; stakes never exceed the balance. */
function Balances() {
  const [text, setText] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<Record<string, string>>({});
  useEffect(() => {
    void getTrackedBalances().then((b) => {
      const t = Object.fromEntries(BALANCE_BOOKS.map((k) => [k, String(Math.round((b[k] ?? 0) * 100) / 100)]));
      setText(t);
      setSaved(t);
    });
  }, []);
  const parsed = Object.fromEntries(BALANCE_BOOKS.map((k) => [k, parseFloat((text[k] ?? '').replace(',', '.'))]));
  const valid = BALANCE_BOOKS.every((k) => Number.isFinite(parsed[k]) && parsed[k] >= 0);
  const dirty = valid && BALANCE_BOOKS.some((k) => text[k] !== saved[k]);
  return (
    <View style={S.card}>
      <Text style={S.label}>Money at each book</Text>
      {BALANCE_BOOKS.map((k) => (
        <View key={k} style={[S.row, { gap: 10, marginBottom: 6, alignItems: 'center' }]}>
          <Text style={[st.title, { flex: 1, marginBottom: 0 }]}>{BOOK_TITLES[k] ?? k}</Text>
          <TextInput
            style={[S.input, { width: 110 }]}
            value={text[k] ?? ''}
            onChangeText={(v) => setText((m) => ({ ...m, [k]: v }))}
            keyboardType="decimal-pad"
            inputMode="decimal"
            accessibilityLabel={`${BOOK_TITLES[k] ?? k} balance in dollars`}
          />
        </View>
      ))}
      <Pressable
        style={[st.save, { marginTop: 4 }, !dirty && { opacity: 0.4 }]}
        disabled={!dirty}
        onPress={async () => {
          await saveBalancesNow(parsed);
          setSaved(text);
        }}
      >
        <Text style={S.btnText}>Save</Text>
      </Pressable>
      <Text style={[S.faint, { marginTop: 8 }]}>
        Tracked for you: approved bets come off, wins graded on CLV add back. Fix a number here after a deposit or withdrawal. Stakes are Kelly x the balance, whole dollars. Pinnacle at $0 still sets the fair price.
      </Text>
    </View>
  );
}

const st = StyleSheet.create({
  save: { backgroundColor: C.text, borderRadius: 12, minHeight: 48, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center' },
  item: { flexDirection: 'row', alignItems: 'center', minHeight: 64, paddingVertical: 10, gap: 12 },
  sep: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.border },
  title: { color: C.text, fontSize: 17, fontWeight: '700', marginBottom: 2 },
  chev: { color: C.faint, fontSize: 26 },
});
