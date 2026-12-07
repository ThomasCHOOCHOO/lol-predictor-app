import { router, type Href } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { MODEL_VERSION } from '../model/artifacts';
import { getBankroll, setBankroll } from '../model/settings';
import { C, S } from '../theme';

const TOOLS: { href: Href; title: string; sub: string }[] = [
  { href: '/clv', title: 'CLV', sub: 'Did your prices beat Pinnacle\'s close?' },
  { href: '/odds', title: 'All odds', sub: 'Every book, API keys, pinned books, arbs, screenshot import' },
  { href: '/kelly', title: 'Kelly calculator', sub: 'Size any price by hand' },
  { href: '/parlay', title: 'Derivatives', sub: 'Maps, handicaps, parlays, simulation' },
  { href: '/info', title: 'Model', sub: `v${MODEL_VERSION}, calibration, accuracy` },
];

export default function MoreScreen() {
  const [text, setText] = useState('');
  const [saved, setSaved] = useState<number | null>(null);

  useEffect(() => {
    void getBankroll().then((v) => {
      setSaved(v);
      setText(String(v));
    });
  }, []);

  const v = parseFloat(text.replace(',', '.'));
  const dirty = Number.isFinite(v) && v > 0 && v !== saved;

  return (
    <SafeAreaView style={S.screen}>
      <ScrollView contentContainerStyle={S.scroll} keyboardShouldPersistTaps="handled">
        <Text style={[S.h1, { marginBottom: 16 }]}>More</Text>

        <View style={S.card}>
          <Text style={S.label}>Bankroll per book</Text>
          <View style={[S.row, { gap: 10 }]}>
            <TextInput
              style={[S.input, { flex: 1, minWidth: 0, width: 0 }]}
              value={text}
              onChangeText={setText}
              keyboardType="decimal-pad"
              inputMode="decimal"
              accessibilityLabel="Bankroll per book in dollars"
            />
            <Pressable
              style={[st.save, !dirty && { opacity: 0.4 }]}
              disabled={!dirty}
              onPress={async () => {
                await setBankroll(v);
                setSaved(v);
              }}
            >
              <Text style={S.btnText}>Save</Text>
            </Pressable>
          </View>
          <Text style={[S.faint, { marginTop: 8 }]}>Every stake on Bets is Kelly x this amount. Reopen Bets after saving.</Text>
        </View>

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

const st = StyleSheet.create({
  save: { backgroundColor: C.text, borderRadius: 12, minHeight: 48, paddingHorizontal: 20, alignItems: 'center', justifyContent: 'center' },
  item: { flexDirection: 'row', alignItems: 'center', minHeight: 64, paddingVertical: 10, gap: 12 },
  sep: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.border },
  title: { color: C.text, fontSize: 17, fontWeight: '700', marginBottom: 2 },
  chev: { color: C.faint, fontSize: 26 },
});
