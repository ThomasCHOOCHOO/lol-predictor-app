import { router } from 'expo-router';
import * as Linking from 'expo-linking';
import React, { useMemo, useState } from 'react';
import { Platform, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { KELLY_CAVEAT, agreementAdjust, binNForP, fmtMoney, fmtPct, kelly, parseOddsInput, recommendKelly } from '../model/kelly';
import { MODEL_VERSION } from '../model/artifacts';
import { seriesConversion } from '../model/predict';
import { ONTARIO_BOOK_HOME, betLinkNote, resolveBetLink } from '../model/betLinks';
import { appendBetDecision } from '../model/betLog';
import { addApprovedBet } from '../model/clv';
import { usePrediction, type BetTarget, type KellySide } from '../state/PredictionContext';
import { C, S } from '../theme';

export default function KellyScreen() {
  const { result, kellySide, setKellySide, oddsText, setOddsText, bankrollText, setBankrollText, pinBlue, pinRed, probMode, bestOf, calibrationMode, betTarget } = usePrediction();

  // Effective probability for the chosen side: in pre-draft Series mode the
  // bet is a series bet, so use the series-converted prob (built from the
  // side-averaged per-map prob). Otherwise use the per-map prob.
  const { p, pBlueEff, pRedEff, pNeutral } = useMemo(() => {
    if (!result) return { p: null, pBlueEff: 0, pRedEff: 0, pNeutral: null as number | null };
    if (result.mode === 'predraft' && probMode === 'series') {
      const conv = seriesConversion(result.blue, result.red, bestOf, calibrationMode);
      return {
        p: kellySide === 'blue' ? conv.pSeries : 1 - conv.pSeries,
        pBlueEff: conv.pSeries,
        pRedEff: 1 - conv.pSeries,
        pNeutral: conv.pNeutral,
      };
    }
    return {
      p: kellySide === 'blue' ? result.pBlue : 1 - result.pBlue,
      pBlueEff: result.pBlue,
      pRedEff: 1 - result.pBlue,
      pNeutral: null as number | null,
    };
  }, [result, kellySide, probMode, bestOf, calibrationMode]);

  const sideName = result ? (kellySide === 'blue' ? result.blue : result.red) : null;
  // Odds field accepts decimal (1.85) OR American (-122 / +183) — auto-detected.
  const parsedOdds = parseOddsInput(oddsText);
  const odds = parsedOdds ? parsedOdds.decimal : NaN;
  const bankroll = parseFloat(bankrollText.replace(',', '.'));
  const k = p !== null ? kelly(odds, p) : null;
  const hasBankroll = Number.isFinite(bankroll) && bankroll > 0;
  const rec = k && k.bet ? recommendKelly(k.edge, binNForP(k.p)) : null;

  // Smart-money agreement: Pinnacle's price on this side vs the book's price.
  const dPinX = kellySide === 'blue' ? pinBlue : pinRed;
  const dPinOther = kellySide === 'blue' ? pinRed : pinBlue;
  const agr = k && k.bet && rec ? agreementAdjust(k.p, k.odds, dPinX, dPinOther, rec.frac) : null;
  const finalFrac = agr ? agr.adjFrac : (rec ? rec.frac : null);
  const reason = rec
    ? rec.reason +
      (agr && agr.agrees === true
        ? ' Pinnacle agrees.'
        : agr && agr.agrees === false
          ? ' Pinnacle disagrees — sizing down.'
          : '')
    : '';

  const stakeAmount = (frac: number): number | null =>
    k && hasBankroll ? Math.max(0, k.fStar * frac) * bankroll : null;
  const stake = (frac: number) =>
    k && hasBankroll ? fmtMoney(Math.max(0, k.fStar * frac) * bankroll) : '—';

  return (
    <SafeAreaView style={S.screen}>
      <ScrollView contentContainerStyle={S.scroll} keyboardShouldPersistTaps="handled">
        <Text style={S.h1}>Kelly sizing</Text>
        <Text style={[S.dim, { marginBottom: 12 }]}>
          Enter the book&apos;s odds as decimal (1.85) or American (-122 / +183) — the app sizes the stake from the model&apos;s calibrated probability.
        </Text>

        {!result ? (
          <View style={S.card}>
            <Text style={S.body}>No prediction yet.</Text>
            <Text style={[S.dim, { marginTop: 6, marginBottom: 12 }]}>
              Run a prediction on the Predict tab first — Kelly needs the model&apos;s win probability.
            </Text>
            <Pressable style={S.btn} onPress={() => router.replace('/predict')}>
              <Text style={S.btnText}>Go to Predict</Text>
            </Pressable>
          </View>
        ) : (
          <>
            <View style={S.card}>
              <Text style={S.label}>Betting side</Text>
              <View style={styles.segment}>
                {(['blue', 'red'] as KellySide[]).map((s) => {
                  const name = s === 'blue' ? result.blue : result.red;
                  const prob = s === 'blue' ? pBlueEff : pRedEff;
                  const active = kellySide === s;
                  return (
                    <Pressable
                      key={s}
                      style={[styles.segBtn, active && { backgroundColor: s === 'blue' ? C.blue : C.red }]}
                      onPress={() => setKellySide(s)}
                    >
                      <Text style={[styles.segText, active && styles.segTextActive]} numberOfLines={1}>
                        {name}
                      </Text>
                      <Text style={[styles.segSub, active && styles.segTextActive]}>{fmtPct(prob)}</Text>
                    </Pressable>
                  );
                })}
              </View>
              {result.mode === 'predraft' && probMode === 'series' && (
                <Text style={[S.dim, { marginBottom: 12 }]}>
                  Using Bo{bestOf} series probability{pNeutral !== null ? ` · neutral per-map ${fmtPct(pNeutral, 0)}` : ''}.
                </Text>
              )}
              <Text style={[S.faint, { marginBottom: 12 }]}>
                Calibration: {result.calibration === 'honest' ? 'Honest' : `Standard (v${MODEL_VERSION})`} — switch in the Model tab.
              </Text>
              <Text style={S.label}>Odds (your book) — decimal or American</Text>
              <TextInput
                style={[S.input, { marginBottom: 4 }]}
                placeholder="e.g. 1.85 or -122"
                placeholderTextColor={C.faint}
                keyboardType="numbers-and-punctuation"
                autoCapitalize="none"
                autoCorrect={false}
                value={oddsText}
                onChangeText={setOddsText}
              />
              {parsedOdds && (
                <Text style={[S.faint, { marginBottom: 12 }]}>
                  {parsedOdds.format === 'american'
                    ? `≈ ${parsedOdds.decimal.toFixed(2)} decimal`
                    : `≈ ${parsedOdds.american > 0 ? '+' : ''}${parsedOdds.american} American`}
                </Text>
              )}
              <Text style={S.label}>Bankroll (optional)</Text>
              <TextInput
                style={S.input}
                placeholder="e.g. 1000"
                placeholderTextColor={C.faint}
                keyboardType="decimal-pad"
                value={bankrollText}
                onChangeText={setBankrollText}
              />
            </View>

            {k ? (
              <View style={S.card}>
                {k.bet ? (
                  <>
                    <View style={[S.row, { justifyContent: 'space-between', marginBottom: 4 }]}>
                      <Text style={S.h2}>Edge found</Text>
                      <Text style={[styles.edge, { color: C.green }]}>+{fmtPct(k.edge)}</Text>
                    </View>
                    <Text style={[S.dim, { marginBottom: 12 }]}>
                      Model {fmtPct(k.p, 1)} vs implied {fmtPct(k.implied, 1)} on {sideName} @ {k.odds.toFixed(2)} ({parsedOdds && parsedOdds.american > 0 ? '+' : ''}{parsedOdds?.american})
                    </Text>
                    <KellyRow label="Full Kelly" frac={1} fStar={k.fStar} amount={stake(1)} highlight={finalFrac === 1} recommended={finalFrac === 1} />
                    <KellyRow label="Half Kelly" frac={0.5} fStar={k.fStar} amount={stake(0.5)} highlight={finalFrac === 0.5} recommended={finalFrac === 0.5} />
                    <KellyRow label="Quarter Kelly" frac={0.25} fStar={k.fStar} amount={stake(0.25)} highlight={finalFrac === 0.25} recommended={finalFrac === 0.25} />
                    {rec && (
                      <Text style={[S.dim, { marginTop: 10 }]}>
                        {reason}
                      </Text>
                    )}
                    {agr && (
                      <Text style={[S.dim, { marginTop: 6 }]}>
                        {agr.agrees === true ? '✓ ' : agr.agrees === false ? '⚠ ' : '• '}{agr.note}
                      </Text>
                    )}
                    {!hasBankroll && (
                      <Text style={[S.faint, { marginTop: 8 }]}>Enter a bankroll to see dollar stakes.</Text>
                    )}
                  </>
                ) : (
                  <>
                    <Text style={[S.h2, { color: C.red }]}>NO BET</Text>
                    <Text style={[S.dim, { marginTop: 6 }]}>
                      Model {fmtPct(k.p, 1)} vs implied {fmtPct(k.implied, 1)} — edge {fmtPct(k.edge)}.
                      The price is fair or worse; Kelly says stake nothing.
                    </Text>
                  </>
                )}
              </View>
            ) : (
              <View style={S.card}>
                <Text style={S.dim}>Enter valid odds above 1.00 (decimal) or ±100+ (American) to compute Kelly stakes.</Text>
              </View>
            )}

            {k && k.bet && betTarget && parsedOdds && sideName && finalFrac !== null && (
              <BetTicket
                key={`${betTarget.bookKey}|${betTarget.homeTeam}|${betTarget.awayTeam}|${kellySide}|${parsedOdds.american}`}
                target={betTarget}
                side={kellySide === 'blue' ? 'home' : 'away'}
                sideName={sideName}
                american={parsedOdds.american}
                modelP={k.p}
                edge={k.edge}
                kellyLabel={finalFrac === 1 ? 'Full Kelly' : finalFrac === 0.5 ? 'Half Kelly' : 'Quarter Kelly'}
                stake={stakeAmount(finalFrac)}
              />
            )}

            <View style={[S.card, { borderColor: C.amber }]}>
              <Text style={[S.body, { color: C.amber, fontWeight: '600', marginBottom: 4 }]}>⚠️ Read this</Text>
              <Text style={S.dim}>{KELLY_CAVEAT}</Text>
            </View>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

/**
 * Per-bet APPROVE / SKIP. APPROVE only opens the book (bet slip, match page,
 * or book home); the user enters the stake and confirms at the book. The app
 * never places a bet.
 */
function BetTicket({ target, side, sideName, american, modelP, edge, kellyLabel, stake }: {
  target: BetTarget;
  side: 'home' | 'away';
  sideName: string;
  american: number;
  modelP: number;
  edge: number;
  kellyLabel: string;
  stake: number | null;
}) {
  const [decided, setDecided] = useState<'APPROVE' | 'SKIP' | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const link = resolveBetLink(target.bookKey, target, side);

  const amText = `${american > 0 ? '+' : ''}${american}`;
  // Checked once per ticket (the parent keys the ticket by pick, so a new pick remounts it).
  const [started] = useState(
    () => !!target.commenceTime && new Date(target.commenceTime).getTime() <= Date.now(),
  );
  const match = `${target.homeTeam} vs ${target.awayTeam}`;

  const record = (decision: 'APPROVE' | 'SKIP') =>
    appendBetDecision({
      ts: new Date().toISOString(),
      decision,
      book: target.bookKey,
      match,
      side: sideName,
      american,
      modelP,
      edge,
      kellyLabel,
      stake: stake !== null ? Math.round(stake * 100) / 100 : null,
      linkKind: link?.kind ?? null,
    });

  // Web: new tab, so the app stays open (and the call stays inside the tap,
  // so popup blockers allow it). Native: hand off to the browser / book app.
  const open = async (url: string) => {
    setOpenError(null);
    try {
      if (Platform.OS === 'web') {
        window.open(url, '_blank', 'noopener,noreferrer');
      } else {
        await Linking.openURL(url);
      }
    } catch {
      setOpenError(`Could not open ${url}`);
    }
  };

  const approve = async () => {
    setDecided('APPROVE');
    // Open first: the browser only allows a new tab inside the tap itself.
    if (link) await open(link.url);
    await record('APPROVE');
    await addApprovedBet({
      eventId: '',
      commenceTime: target.commenceTime,
      homeTeam: target.homeTeam,
      awayTeam: target.awayTeam,
      side,
      book: target.bookKey,
      american,
      stake: stake !== null ? Math.round(stake * 100) / 100 : null,
      modelP,
      pinAtBet: null,
    });
  };

  const skip = async () => {
    setDecided('SKIP');
    await record('SKIP');
  };

  const home = ONTARIO_BOOK_HOME[target.bookKey];

  return (
    <View style={[S.card, { borderColor: C.green }]}>
      <Text style={S.label}>Bet ticket</Text>
      <Text style={[S.h2, { marginBottom: 4 }]}>
        {sideName} {amText} at {target.bookTitle}
      </Text>
      <Text style={[S.dim, { marginBottom: 4 }]}>
        {match} · model {fmtPct(modelP, 1)} · edge +{fmtPct(edge)}
      </Text>
      <Text style={[S.body, { marginBottom: 8 }]}>
        Stake: {stake !== null ? fmtMoney(stake) : 'enter a bankroll above'} ({kellyLabel})
      </Text>
      {edge < 0.05 ? (
        <Text style={[S.body, { color: C.amber, marginBottom: 8 }]}>
          ⚠ Edge is under your 5% alert bar.
        </Text>
      ) : modelP < 0.5 && edge > 0.2 ? (
        <Text style={[S.body, { color: C.amber, marginBottom: 8 }]}>
          ⚠ Underdog edge over 20%: your rule says skip these.
        </Text>
      ) : null}
      {started ? (
        <Text style={[S.body, { color: C.amber, marginBottom: 8 }]}>
          ⚠ Match start time has passed. This price may be stale or in-play; re-check before betting.
        </Text>
      ) : null}
      {link ? (
        <Text style={[S.faint, { marginBottom: 10 }]}>{betLinkNote(link.kind)}</Text>
      ) : (
        <Text style={[S.faint, { marginBottom: 10 }]}>No link for this book. Place it by hand if you approve.</Text>
      )}
      {decided === null ? (
        <View style={[S.row, { gap: 8 }]}>
          <Pressable style={[S.btn, { flex: 1, backgroundColor: C.green }]} onPress={() => void approve()}>
            <Text style={S.btnText}>APPROVE{link ? ` · open ${target.bookTitle}` : ''}</Text>
          </Pressable>
          <Pressable style={[S.btn, { flex: 1, backgroundColor: C.card2 }]} onPress={() => void skip()}>
            <Text style={[S.btnText, { color: C.text }]}>SKIP</Text>
          </Pressable>
        </View>
      ) : (
        <>
          <Text style={[S.body, { fontWeight: '700', color: decided === 'APPROVE' ? C.green : C.dim }]}>
            {decided === 'APPROVE'
              ? `Approved. Confirm ${stake !== null ? fmtMoney(stake) : 'the stake'} at ${amText} on ${target.bookTitle}; if the price moved, re-check here first.`
              : 'Skipped.'}
          </Text>
          {decided === 'APPROVE' && link && (
            <Pressable onPress={() => void open(link.url)} style={{ marginTop: 8 }}>
              <Text style={{ color: C.blue }}>Open {target.bookTitle} again</Text>
            </Pressable>
          )}
          {decided === 'APPROVE' && link && link.kind !== 'book' && home && (
            <Pressable onPress={() => void open(home)} style={{ marginTop: 6 }}>
              <Text style={{ color: C.blue }}>Link not working? Open {target.bookTitle} Ontario home</Text>
            </Pressable>
          )}
        </>
      )}
      {openError && <Text style={[S.faint, { color: C.red, marginTop: 6 }]}>{openError}</Text>}
    </View>
  );
}

function KellyRow({ label, frac, fStar, amount, highlight, recommended }: {
  label: string; frac: number; fStar: number; amount: string; highlight: boolean; recommended: boolean;
}) {
  const pct = Math.max(0, fStar * frac);
  return (
    <View style={[styles.krow, highlight && styles.krowHi]}>
      <View>
        <Text style={[S.body, { fontWeight: '700' }]}>{label}{recommended ? ' ★' : ''}</Text>
        <Text style={S.dim}>{fmtPct(pct, 2)} of bankroll</Text>
      </View>
      <Text style={[styles.amount, highlight && { color: C.green }]}>{amount}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  segment: { flexDirection: 'row', backgroundColor: C.card2, borderRadius: 12, padding: 4, marginBottom: 12, borderWidth: 1, borderColor: C.border },
  segBtn: { flex: 1, paddingVertical: 10, borderRadius: 9, alignItems: 'center', paddingHorizontal: 4 },
  segText: { color: C.dim, fontSize: 13, fontWeight: '700' },
  segSub: { color: C.faint, fontSize: 12, marginTop: 2 },
  segTextActive: { color: '#06121F' },
  edge: { fontSize: 22, fontWeight: '800' },
  krow: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center',
    paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.border,
  },
  krowHi: { backgroundColor: 'rgba(61,220,132,0.07)', marginHorizontal: -14, paddingHorizontal: 14, borderRadius: 8 },
  amount: { color: C.text, fontSize: 18, fontWeight: '800' },
});
