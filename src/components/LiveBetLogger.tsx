import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { americanToDecimal } from '../model/boardSnapshot';
import { addLiveBet, type BetMarket } from '../model/clv';
import { BOOK_TITLES } from '../model/oddspapi';
import { BALANCE_BOOKS, fundedBooks, getSavedBalances } from '../model/settings';
import { C, S } from '../theme';

/**
 * Log an in-play bet you placed at a book, so it is graded like a pre-game
 * bet: against Pinnacle's no-vig price 5 min later, and by the result. The
 * model's probability and the game clock at this moment are saved with it,
 * so the review can split live bets by minute and edge.
 */
export function LiveBetLogger({
  matchId,
  blue,
  red,
  mapNumber,
  gameMinute,
  pMapBlue,
  pSeriesBlue,
}: {
  matchId: string;
  blue: string;
  red: string;
  mapNumber: number | null;
  gameMinute: number | null;
  /** Model chance blue wins this (or the next) map. */
  pMapBlue: number | null;
  /** Model chance blue wins the series. */
  pSeriesBlue: number | null;
}) {
  const [open, setOpen] = useState(false);
  const [team, setTeam] = useState<'blue' | 'red'>('blue');
  const [market, setMarket] = useState<BetMarket>('map');
  const [mapPick, setMapPick] = useState<number | null>(null);
  const map = mapPick ?? mapNumber ?? 1;
  const [books, setBooks] = useState<string[]>([]);
  const [book, setBook] = useState<string | null>(null);
  const [price, setPrice] = useState('');
  const [stake, setStake] = useState('');
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    void getSavedBalances().then((s) => {
      const f = fundedBooks(s.balances);
      const list = BALANCE_BOOKS.filter((k) => f.has(k));
      setBooks(list);
      setBook((b) => b ?? list[0] ?? null);
    });
  }, []);

  const pBlue = market === 'map' ? pMapBlue : pSeriesBlue;
  const modelP = pBlue === null ? null : team === 'blue' ? pBlue : 1 - pBlue;
  const american = parseInt(price.replace('+', ''), 10);
  const dec = Number.isFinite(american) && Math.abs(american) >= 100 ? americanToDecimal(american) : null;
  const edge = modelP !== null && dec !== null ? modelP * dec - 1 : null;
  const stakeV = Math.round(parseFloat(stake));

  const save = async () => {
    if (!book || dec === null) {
      setMsg('Enter the American price you got, like -140 or +165.');
      return;
    }
    await addLiveBet({
      lolesportsMatchId: matchId,
      homeTeam: blue,
      awayTeam: red,
      side: team === 'blue' ? 'home' : 'away',
      market,
      mapNumber: market === 'map' ? map : null,
      gameMinute,
      book,
      american,
      stake: Number.isFinite(stakeV) && stakeV > 0 ? stakeV : null,
      modelP,
    });
    setMsg(`Logged ${team === 'blue' ? blue : red} ${american > 0 ? '+' : ''}${american}. Graded on CLV after the match.`);
    setPrice('');
    setStake('');
  };

  if (!open) {
    return (
      <Pressable style={[S.chip, { alignSelf: 'flex-start', marginBottom: 12 }]} onPress={() => setOpen(true)}>
        <Text style={S.chipText}>+ Log a live bet</Text>
      </Pressable>
    );
  }

  return (
    <View style={S.card}>
      <Text style={S.label}>Log a live bet</Text>
      <View style={st.row}>
        <Chip on={team === 'blue'} label={blue} onPress={() => setTeam('blue')} />
        <Chip on={team === 'red'} label={red} onPress={() => setTeam('red')} />
      </View>
      <View style={st.row}>
        <Chip on={market === 'map'} label={`Map ${map}`} onPress={() => setMarket('map')} />
        {market === 'map' && (
          <>
            <Chip on={false} label="-" onPress={() => setMapPick(Math.max(1, map - 1))} />
            <Chip on={false} label="+" onPress={() => setMapPick(Math.min(5, map + 1))} />
          </>
        )}
        <Chip on={market === 'match'} label="Series" onPress={() => setMarket('match')} />
      </View>
      <View style={st.row}>
        {books.map((k) => (
          <Chip key={k} on={book === k} label={BOOK_TITLES[k] ?? k} onPress={() => setBook(k)} />
        ))}
      </View>
      <View style={st.row}>
        <TextInput
          style={[S.input, st.input]}
          value={price}
          onChangeText={setPrice}
          placeholder="Price, e.g. -140"
          placeholderTextColor={C.faint}
          keyboardType="numbers-and-punctuation"
          accessibilityLabel="Price you got, American odds"
        />
        <TextInput
          style={[S.input, st.input]}
          value={stake}
          onChangeText={setStake}
          placeholder="Stake $"
          placeholderTextColor={C.faint}
          keyboardType="numeric"
          accessibilityLabel="Stake in dollars"
        />
      </View>
      <Text style={S.faint}>
        Model {modelP === null ? '—' : `${(modelP * 100).toFixed(1)}%`}
        {edge !== null ? ` · edge ${edge >= 0 ? '+' : ''}${(edge * 100).toFixed(1)}%` : ''}
        {gameMinute !== null ? ` · ${gameMinute.toFixed(0)} min` : ' · between maps'}
      </Text>
      <Pressable style={[S.btn, { marginTop: 10 }]} onPress={() => void save()}>
        <Text style={S.btnText}>Log bet</Text>
      </Pressable>
      {msg && <Text style={[S.dim, { marginTop: 8 }]}>{msg}</Text>}
    </View>
  );
}

function Chip({ on, label, onPress }: { on: boolean; label: string; onPress: () => void }) {
  return (
    <Pressable style={[S.chip, on && { backgroundColor: C.text }]} onPress={onPress} accessibilityRole="button">
      <Text style={[S.chipText, on && { color: C.bg }]}>{label}</Text>
    </Pressable>
  );
}

const st = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  input: { flex: 1, minWidth: 120, paddingVertical: 8 },
});
