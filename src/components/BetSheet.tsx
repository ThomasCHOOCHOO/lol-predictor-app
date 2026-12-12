import * as Linking from 'expo-linking';
import React, { useState } from 'react';
import { Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { ONTARIO_BOOK_HOME, betLinkNote, resolveBetLink } from '../model/betLinks';
import { isTestEvent } from '../model/alertLink';
import { appendBetDecision } from '../model/betLog';
import { addApprovedBet, recordSlip } from '../model/clv';
import { fmtAmerican, fmtDollars, type BetRow, type SidePick } from '../model/betBoard';
import { fmtPct } from '../model/kelly';
import { C } from '../theme';

/**
 * Bottom-sheet bet slip. APPROVE opens the book at the bet (new tab on web,
 * browser / book app on native) and logs the tap; the user confirms the
 * stake at the book. SKIP logs and closes. The app never places a bet.
 */
export function BetSheet({
  row,
  pick,
  onClose,
  onBestOf,
}: {
  row: BetRow;
  pick: SidePick;
  onClose: () => void;
  onBestOf: (n: number) => void;
}) {
  const [decided, setDecided] = useState<'APPROVE' | 'SKIP' | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [betId, setBetId] = useState<string | null>(null);
  const [slipText, setSlipText] = useState('');
  const [slipSaved, setSlipSaved] = useState<string | null>(null);
  const e = row.event;
  const link = resolveBetLink(pick.book.key, pick.book, pick.side);
  const isBet = row.bet !== null && row.bet.side === pick.side;
  const match = `${e.homeTeam} vs ${e.awayTeam}`;

  const open = async (url: string) => {
    setOpenError(null);
    try {
      if (Platform.OS === 'web') window.open(url, '_blank', 'noopener,noreferrer');
      else await Linking.openURL(url);
    } catch {
      setOpenError('Could not open the book.');
    }
  };

  const record = (decision: 'APPROVE' | 'SKIP') =>
    appendBetDecision({
      ts: new Date().toISOString(),
      decision,
      book: pick.book.key,
      match,
      side: pick.team,
      american: pick.american,
      modelP: pick.p,
      edge: pick.roi,
      kellyLabel: pick.kellyLabel,
      stake: pick.stake,
      linkKind: link?.kind ?? null,
    });

  const approve = async () => {
    setDecided('APPROVE');
    if (link) await open(link.url); // inside the tap, so the browser allows the new tab
    if (isTestEvent(e.id)) return; // test alert: never logged
    await record('APPROVE');
    const pin = e.bookmakers.find((b) => b.key === 'pinnacle');
    const id = await addApprovedBet({
      eventId: e.id,
      commenceTime: e.commenceTime,
      homeTeam: e.homeTeam,
      awayTeam: e.awayTeam,
      side: pick.side,
      book: pick.book.key,
      american: pick.american,
      stake: isBet ? pick.stake : null,
      modelP: pick.p,
      pinAtBet: pin ? (pick.side === 'home' ? pin.home : pin.away) : null,
    });
    setBetId(id);
  };
  const saveSlip = async (american: number | null) => {
    if (!betId) return;
    await recordSlip(betId, american);
    setSlipSaved(american === null ? 'Saved: not offered, marked not placed.' : `Saved: slip price ${fmtAmerican(american)}.`);
  };
  const slipNum = (() => {
    const v = Number(slipText.trim().replace(/^\+/, ''));
    return Number.isFinite(v) && Math.abs(v) >= 100 ? Math.round(v) : null;
  })();
  const skip = async () => {
    if (!isTestEvent(e.id)) await record('SKIP');
    onClose();
  };

  const home = ONTARIO_BOOK_HOME[pick.book.key];
  const warn = row.started
    ? 'Start time has passed. This price may be stale or in-play.'
    : !isBet
      ? row.reason
      : null;

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={st.scrim} onPress={onClose} accessibilityLabel="Close" />
      <View style={st.sheet}>
        <View style={st.grab} />
        <Text style={st.match}>{match}</Text>
        <View style={st.pickRow}>
          <Text style={st.team} numberOfLines={1}>{pick.team}</Text>
          <Text style={st.odds}>{fmtAmerican(pick.american)}</Text>
        </View>
        <Text style={st.book}>at {pick.book.title}</Text>

        <View style={st.stakeBox}>
          <Text style={st.k}>Stake{isBet ? ` · ${pick.kellyLabel}` : ''}</Text>
          <Text style={[st.stake, !isBet && { color: C.dim }]}>{isBet ? fmtDollars(pick.stake) : '$0'}</Text>
          <Text style={st.v}>
            Pinnacle fair {fmtPct(pick.p, 0)} · edge {pick.roi >= 0 ? '+' : ''}{fmtPct(pick.roi)}
          </Text>
          {isBet && (pick.alternatives?.length ?? 0) > 0 && (
            <Text style={st.v}>
              Also: {pick.alternatives!.map((a) => `${a.book} ${fmtAmerican(a.american)} $${a.stake}`).join(' · ')}
            </Text>
          )}
          {isBet && pick.balance !== null && (
            <Text style={st.v}>
              {pick.cappedAt !== null ? 'All' : `${fmtPct(pick.stake / pick.balance, 0)}`} of your ${Math.floor(pick.balance)} at {pick.book.title}
            </Text>
          )}
        </View>

        <View style={st.seg}>
          {[3, 5].map((n) => (
            <Pressable
              key={n}
              style={[st.segBtn, row.bestOf === n && st.segOn]}
              onPress={() => onBestOf(n)}
              accessibilityRole="button"
            >
              <Text style={[st.segText, row.bestOf === n && st.segTextOn]}>Bo{n}</Text>
            </Pressable>
          ))}
        </View>

        {pick.pinnacleNote ? <Text style={st.note}>{pick.pinnacleNote}</Text> : null}
        {isBet && row.modelNote ? <Text style={[st.note, { color: C.amber }]}>{row.modelNote}</Text> : null}
        {warn ? <Text style={[st.note, { color: C.amber }]}>{warn}</Text> : null}

        {decided === 'APPROVE' ? (
          <>
            <Text style={st.done}>
              Approved. Confirm {isBet ? fmtDollars(pick.stake) : 'your stake'} at {fmtAmerican(pick.american)} on {pick.book.title}.
            </Text>
            {betId && !slipSaved && (
              <View style={st.slipBox}>
                <Text style={st.k}>Price on your bet slip?</Text>
                <View style={st.slipRow}>
                  <Pressable style={st.slipBtn} onPress={() => void saveSlip(pick.american)} accessibilityRole="button">
                    <Text style={st.slipBtnText}>Same {fmtAmerican(pick.american)}</Text>
                  </Pressable>
                  <TextInput
                    style={st.slipInput}
                    value={slipText}
                    onChangeText={setSlipText}
                    placeholder="e.g. -120"
                    placeholderTextColor={C.dim}
                    keyboardType="numbers-and-punctuation"
                    accessibilityLabel="Slip price, American odds"
                  />
                  <Pressable
                    style={[st.slipBtn, slipNum === null && { opacity: 0.4 }]}
                    disabled={slipNum === null}
                    onPress={() => slipNum !== null && void saveSlip(slipNum)}
                    accessibilityRole="button"
                  >
                    <Text style={st.slipBtnText}>Save</Text>
                  </Pressable>
                </View>
                <Pressable onPress={() => void saveSlip(null)} hitSlop={8} accessibilityRole="button">
                  <Text style={st.link}>Not offered any more</Text>
                </Pressable>
              </View>
            )}
            {slipSaved && <Text style={st.hint}>{slipSaved}</Text>}
            <Text style={st.hint}>Logged for CLV. If you got a different price or skipped it, fix it in More, CLV.</Text>
            <View style={st.links}>
              {link && (
                <Pressable onPress={() => void open(link.url)} hitSlop={8}>
                  <Text style={st.link}>Open {pick.book.title} again</Text>
                </Pressable>
              )}
              {link && link.kind !== 'book' && home && (
                <Pressable onPress={() => void open(home)} hitSlop={8}>
                  <Text style={st.link}>Open book home</Text>
                </Pressable>
              )}
            </View>
            <Pressable style={st.skip} onPress={onClose}>
              <Text style={st.skipText}>Done</Text>
            </Pressable>
          </>
        ) : (
          <>
            {link && <Text style={st.hint}>{betLinkNote(link.kind)}</Text>}
            <Pressable
              style={[st.approve, !isBet && { backgroundColor: C.card2 }]}
              onPress={() => void approve()}
              accessibilityRole="button"
            >
              <Text style={[st.approveText, !isBet && { color: C.text }]}>
                {isBet ? `Approve · open ${pick.book.title}` : `Bet anyway · open ${pick.book.title}`}
              </Text>
            </Pressable>
            <Pressable style={st.skip} onPress={() => void skip()} accessibilityRole="button">
              <Text style={st.skipText}>Skip</Text>
            </Pressable>
          </>
        )}
        {openError && <Text style={[st.note, { color: C.red }]}>{openError}</Text>}
      </View>
    </Modal>
  );
}

const st = StyleSheet.create({
  slipBox: { marginTop: 12, gap: 8 },
  slipRow: { flexDirection: 'row', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
  slipBtn: { backgroundColor: C.card2, borderRadius: 12, minHeight: 44, paddingHorizontal: 14, justifyContent: 'center' },
  slipBtnText: { color: C.text, fontSize: 15, fontWeight: '700' },
  slipInput: {
    flex: 1,
    minWidth: 90,
    minHeight: 44,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: C.border,
    color: C.text,
    fontSize: 16,
    paddingHorizontal: 12,
  },
  scrim: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)' },
  sheet: {
    backgroundColor: C.card,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 32,
    width: '100%',
    maxWidth: 640,
    alignSelf: 'center',
  },
  grab: { width: 40, height: 5, borderRadius: 3, backgroundColor: C.border, alignSelf: 'center', marginBottom: 14 },
  match: { color: C.dim, fontSize: 14, marginBottom: 6 },
  pickRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 },
  team: { color: C.text, fontSize: 28, fontWeight: '800', letterSpacing: -0.5, flexShrink: 1 },
  odds: { color: C.text, fontSize: 28, fontWeight: '800', fontVariant: ['tabular-nums'] },
  book: { color: C.dim, fontSize: 15, marginTop: 2, marginBottom: 16 },
  stakeBox: {
    backgroundColor: C.card2,
    borderRadius: 16,
    padding: 16,
    marginBottom: 12,
  },
  k: { color: C.dim, fontSize: 13, marginBottom: 2 },
  stake: { color: C.green, fontSize: 40, fontWeight: '800', letterSpacing: -1, fontVariant: ['tabular-nums'] },
  v: { color: C.dim, fontSize: 15, fontWeight: '600', marginTop: 2 },
  seg: { flexDirection: 'row', backgroundColor: C.card2, borderRadius: 12, padding: 4, marginBottom: 12 },
  segBtn: { flex: 1, minHeight: 40, alignItems: 'center', justifyContent: 'center', borderRadius: 9 },
  segOn: { backgroundColor: C.text },
  segText: { color: C.dim, fontSize: 15, fontWeight: '700' },
  segTextOn: { color: C.bg },
  note: { color: C.dim, fontSize: 14, marginBottom: 8 },
  hint: { color: C.faint, fontSize: 13, marginBottom: 10 },
  approve: { backgroundColor: C.green, borderRadius: 16, minHeight: 56, alignItems: 'center', justifyContent: 'center' },
  approveText: { color: C.onGreen, fontSize: 17, fontWeight: '800' },
  skip: { minHeight: 48, alignItems: 'center', justifyContent: 'center', marginTop: 4 },
  skipText: { color: C.dim, fontSize: 16, fontWeight: '700' },
  done: { color: C.green, fontSize: 16, fontWeight: '700', marginBottom: 10 },
  links: { flexDirection: 'row', gap: 20, marginBottom: 4 },
  link: { color: C.blue, fontSize: 15, fontWeight: '600' },
});
