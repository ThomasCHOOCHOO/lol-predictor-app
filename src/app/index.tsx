import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, SafeAreaView, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useLocalSearchParams, router } from 'expo-router';
import { BetSheet } from '../components/BetSheet';
import { decodeAlert } from '../model/alertLink';
import { getTrackedBalances } from '../model/funds';
import { DEFAULT_BALANCES, fundedBooks } from '../model/settings';
import { fetchBoardSnapshot } from '../model/boardSnapshot';
import { fetchScheduleAhead, seriesFormatFor, type SchedEvent } from '../model/grading';
import { buildBetRow, fmtAmerican, fmtDollars, type BetRow, type SidePick } from '../model/betBoard';
import { fmtPct } from '../model/kelly';
import { mergeOddsEvents, type OddsEvent } from '../model/odds';
import { fetchOddsPapi, getOddsPapiKey } from '../model/oddspapi';
import { usePrediction } from '../state/PredictionContext';
import { C, S } from '../theme';


function fmtWhen(iso: string): string {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', {
    timeZone: 'America/Toronto',
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export default function BetsScreen() {
  const { calibrationMode, oddsEvents, setOddsEvents } = usePrediction();
  const [balances, setBalances] = useState<Record<string, number>>(DEFAULT_BALANCES);
  const books = useMemo(() => fundedBooks(balances), [balances]);
  const [hasPapi, setHasPapi] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [updated, setUpdated] = useState<string | null>(null);
  const [bestOf, setBestOf] = useState<Record<string, number>>({});
  const [open, setOpen] = useState<{ id: string; side: 'home' | 'away' } | null>(null);
  const [showPass, setShowPass] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const params = useLocalSearchParams<{ alert?: string }>();

  const load = useCallback(
    async (withBooks: boolean) => {
      setLoading(true);
      setError(null);
      try {
        const board = await fetchBoardSnapshot().then((r) => r.events, () => [] as OddsEvent[]);
        let papi: OddsEvent[] = [];
        if (withBooks) {
          const key = await getOddsPapiKey();
          if (key) papi = (await fetchOddsPapi(key)).events;
        }
        const merged = mergeOddsEvents(papi, board);
        if (merged.length === 0) setError('No LoL odds right now.');
        setOddsEvents(merged);
        setUpdated(new Date().toISOString());
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load odds.');
      } finally {
        setNow(Date.now());
        setLoading(false);
      }
    },
    [setOddsEvents],
  );

  useEffect(() => {
    (async () => {
      const [bal, k] = await Promise.all([getTrackedBalances(), getOddsPapiKey()]);
      setBalances(bal);
      setHasPapi(!!k);
      // Phone alert link: the priced match rides in the URL, so no odds request.
      const alert = decodeAlert(typeof params.alert === 'string' ? params.alert : null);
      if (alert) {
        setOddsEvents([alert.event, ...oddsEvents.filter((e) => e.id !== alert.event.id)]);
        setBestOf((m) => ({ ...m, [alert.event.id]: alert.bestOf }));
        setUpdated(alert.event.bookmakers[0]?.lastUpdate ?? new Date().toISOString());
        setOpen({ id: alert.event.id, side: alert.side });
        router.setParams({ alert: undefined });
        return;
      }
      // Free source only on open; OddsPapi (quota) only when you tap refresh.
      if (oddsEvents.length === 0) await load(false);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Each match's Bo1/Bo3/Bo5 from the free LoL Esports schedule. A format you
  // picked on a row, or one carried by a phone alert, is kept.
  const [sched, setSched] = useState<SchedEvent[] | null>(null);
  useEffect(() => {
    if (sched !== null || oddsEvents.length === 0) return;
    fetchScheduleAhead(1).then(setSched, () => setSched([]));
  }, [oddsEvents.length, sched]);
  const schedBo = useMemo(() => {
    const out: Record<string, number> = {};
    if (!sched) return out;
    for (const e of oddsEvents) {
      const n = seriesFormatFor(sched, e.homeTeam, e.awayTeam, e.commenceTime);
      if (n !== null) out[e.id] = n;
    }
    return out;
  }, [sched, oddsEvents]);

  const rows = useMemo(
    () =>
      oddsEvents.map((e) =>
        buildBetRow(e, { myBooks: books, bestOf: bestOf[e.id] ?? schedBo[e.id] ?? 3, bankroll: 0, calibration: calibrationMode, now, balances }),
      ),
    [oddsEvents, books, balances, bestOf, schedBo, calibrationMode, now],
  );
  const upcoming = rows.filter((r) => !r.started);
  const bets = upcoming.filter((r) => r.bet);
  const pass = upcoming.filter((r) => !r.bet);
  const started = rows.filter((r) => r.started);
  const total = bets.reduce((s, r) => s + (r.bet?.stake ?? 0), 0);

  const openRow = rows.find((r) => r.event.id === open?.id) ?? null;
  const openPick: SidePick | null = openRow ? (open?.side === 'home' ? openRow.home : openRow.away) : null;

  return (
    <SafeAreaView style={S.screen}>
      <ScrollView
        contentContainerStyle={S.scroll}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={() => void load(true)} tintColor={C.dim} />}
      >
        <View style={st.head}>
          <View style={{ flex: 1 }}>
            <Text style={S.h1}>Bets</Text>
            <Text style={S.faint}>
              {updated ? `Updated ${fmtWhen(updated)}` : 'Loading odds'} · {fundsLine(balances)}
            </Text>
          </View>
          <Pressable style={st.refresh} onPress={() => void load(true)} disabled={loading} accessibilityLabel="Refresh odds">
            {loading ? <ActivityIndicator color={C.text} /> : <Text style={st.refreshText}>Refresh</Text>}
          </Pressable>
        </View>
        {!hasPapi && (
          <Text style={[S.faint, { marginBottom: 12 }]}>Pinnacle prices only, as a reference. Add an OddsPapi key in More to price the books you can bet at.</Text>
        )}

        <View style={st.summary}>
          <Text style={st.sumBig}>{bets.length}</Text>
          <Text style={st.sumText}>
            {bets.length === 1 ? 'bet' : 'bets'} to review{bets.length > 0 ? ` · ${fmtDollars(total)} total` : ''}
          </Text>
        </View>

        {error && <Text style={[S.dim, { marginBottom: 12 }]}>{error}</Text>}

        {bets.map((r) => (
          <MatchCard key={r.event.id} row={r} onOpen={(side) => setOpen({ id: r.event.id, side })} />
        ))}
        {bets.length === 0 && !loading && upcoming.length > 0 && (
          <Text style={[S.dim, { marginBottom: 12 }]}>Nothing passes your rule right now.</Text>
        )}

        {pass.length > 0 && (
          <Fold title={`No bet (${pass.length})`} open={showPass} onToggle={() => setShowPass((s) => !s)}>
            {pass.map((r) => (
              <MatchCard key={r.event.id} row={r} onOpen={(side) => setOpen({ id: r.event.id, side })} />
            ))}
          </Fold>
        )}

        {started.length > 0 && <StartedFold rows={started} onOpen={(id, side) => setOpen({ id, side })} />}
      </ScrollView>

      {openRow && openPick && (
        <BetSheet
          key={`${openRow.event.id}|${open?.side}`}
          row={openRow}
          pick={openPick}
          onClose={() => {
            setOpen(null);
            void getTrackedBalances().then(setBalances); // an approve just moved money
          }}
          onBestOf={(n) => setBestOf((m) => ({ ...m, [openRow.event.id]: n }))}
        />
      )}
    </SafeAreaView>
  );
}

const SHORT: Record<string, string> = { bet365: 'b365', betway: 'Betway', betrivers: 'BetRivers', pinnacle: 'Pinnacle', draftkings: 'DK' };
function fundsLine(b: Record<string, number>): string {
  const parts = Object.entries(b)
    .filter(([, v]) => v >= 1)
    .map(([k, v]) => `${SHORT[k] ?? k} $${Math.floor(v)}`);
  return parts.length ? parts.join(' · ') : 'No money at any book (More)';
}

function Fold({ title, open, onToggle, children }: { title: string; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  return (
    <View style={{ marginTop: 8 }}>
      <Pressable style={st.fold} onPress={onToggle} accessibilityRole="button">
        <Text style={st.foldText}>{title}</Text>
        <Text style={st.foldText}>{open ? 'Hide' : 'Show'}</Text>
      </Pressable>
      {open && children}
    </View>
  );
}

function StartedFold({ rows, onOpen }: { rows: BetRow[]; onOpen: (id: string, side: 'home' | 'away') => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Fold title={`Started or past (${rows.length})`} open={open} onToggle={() => setOpen((s) => !s)}>
      {rows.map((r) => (
        <MatchCard key={r.event.id} row={r} onOpen={(side) => onOpen(r.event.id, side)} />
      ))}
    </Fold>
  );
}

function SideLine({ pick, p, isBet, onPress }: { pick: SidePick | null; p: number | null; isBet: boolean; onPress: () => void }) {
  return (
    <Pressable style={st.side} onPress={onPress} disabled={!pick} accessibilityRole="button">
      <Text style={[st.teamName, isBet && { color: C.green }]} numberOfLines={1}>
        {pick?.team ?? '—'}
      </Text>
      <Text style={st.pct}>{p !== null ? fmtPct(p, 0) : ''}</Text>
      <Text style={[st.price, isBet && { color: C.green }]}>{pick ? fmtAmerican(pick.american) : '—'}</Text>
    </Pressable>
  );
}

function MatchCard({ row, onOpen }: { row: BetRow; onOpen: (side: 'home' | 'away') => void }) {
  const b = row.bet;
  const e = row.event;
  return (
    <View style={S.card}>
      <View style={st.cardTop}>
        <Text style={S.faint}>{fmtWhen(e.commenceTime)} · Bo{row.bestOf}</Text>
        <Text style={S.faint}>{row.pMarket !== null ? 'model + market' : 'model'} · best price</Text>
      </View>
      <SideLine
        pick={row.home ?? ({ team: e.homeTeam } as SidePick)}
        p={row.pHome}
        isBet={b?.side === 'home'}
        onPress={() => row.home && onOpen('home')}
      />
      <SideLine
        pick={row.away ?? ({ team: e.awayTeam } as SidePick)}
        p={row.pHome !== null ? 1 - row.pHome : null}
        isBet={b?.side === 'away'}
        onPress={() => row.away && onOpen('away')}
      />
      {row.pMarket !== null ? (
        <Text style={S.faint} numberOfLines={1}>
          {e.homeTeam}: Pinnacle fair {fmtPct(row.pMarket, 0)}
          {row.pModel !== null ? ` · model ${fmtPct(row.pModel, 0)}` : ''}
          {row.staleBooks.length ? ` · stale: ${row.staleBooks.join(', ')}` : ''}
        </Text>
      ) : null}
      {b && row.modelNote ? (
        <Text style={[S.faint, { color: C.amber }]} numberOfLines={1}>
          {row.modelNote}
        </Text>
      ) : null}
      {b ? (
        <Pressable style={st.slip} onPress={() => onOpen(b.side)} accessibilityRole="button">
          <View style={{ flex: 1 }}>
            <Text style={st.slipTitle} numberOfLines={1}>
              Bet {b.team} {fmtAmerican(b.american)}
            </Text>
            <Text style={st.slipSub} numberOfLines={1}>
              {b.book.title} · +{fmtPct(b.roi, 0)} edge
            </Text>
          </View>
          <Text style={st.slipStake}>{fmtDollars(b.stake)}</Text>
        </Pressable>
      ) : (
        <Text style={st.pass}>{row.reason}</Text>
      )}
    </View>
  );
}

const st = StyleSheet.create({
  head: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 8, gap: 12 },
  refresh: { backgroundColor: C.card2, borderRadius: 999, minHeight: 44, minWidth: 92, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  refreshText: { color: C.text, fontSize: 15, fontWeight: '700' },
  summary: { flexDirection: 'row', alignItems: 'baseline', gap: 10, marginVertical: 12 },
  sumBig: { color: C.text, fontSize: 44, fontWeight: '800', letterSpacing: -1, fontVariant: ['tabular-nums'] },
  sumText: { color: C.dim, fontSize: 16, fontWeight: '600', flexShrink: 1 },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 },
  side: { flexDirection: 'row', alignItems: 'center', minHeight: 44, gap: 10 },
  teamName: { color: C.text, fontSize: 18, fontWeight: '700', flex: 1 },
  pct: { color: C.dim, fontSize: 15, width: 48, textAlign: 'right', fontVariant: ['tabular-nums'] },
  price: { color: C.text, fontSize: 18, fontWeight: '800', width: 64, textAlign: 'right', fontVariant: ['tabular-nums'] },
  slip: { flexDirection: 'row', alignItems: 'center', backgroundColor: C.green, borderRadius: 14, paddingHorizontal: 14, minHeight: 60, marginTop: 10, gap: 12 },
  slipTitle: { color: C.onGreen, fontSize: 16, fontWeight: '800' },
  slipSub: { color: C.onGreen, opacity: 0.75, fontSize: 13, fontWeight: '600', marginTop: 1 },
  slipStake: { color: C.onGreen, fontSize: 22, fontWeight: '800', fontVariant: ['tabular-nums'] },
  pass: { color: C.faint, fontSize: 14, marginTop: 8 },
  fold: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 48, marginBottom: 4 },
  foldText: { color: C.dim, fontSize: 15, fontWeight: '700' },
});
