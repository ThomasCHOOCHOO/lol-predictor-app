import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import {
  LIVE_BUCKETS,
  LiveGame,
  LiveGameState,
  LiveMatch,
  MatchGameInfo,
  RoleGoldDiff,
  UpcomingMatch,
  bucketFor,
  computeDeplNet,
  elapsedMinutes,
  fetchLiveGame,
  fetchLiveMatches,
  fetchUpcomingWorlds,
  fetchMatchGames,
  fetchMatchScore,
  fetchOcrSnapshot,
  fetchWindow,
  fetchPlayers,
  type PlayerLine,
  getOcrUrl,
  liveProba,
  liveProbaA,
  loadSeriesState,
  mapTeamCode,
  ocrToLiveState,
  preLogit,
  saveSeriesState,
  setOcrUrl,
  snapshot,
} from '../model/live';
import { LIVE_V2, LiveStateV2, ObjectiveTracker, contributionsV2, liveProbaV2, stateV2 } from '../model/liveV2';
import { predictMatchup, seriesConversion } from '../model/predict';
import {
  SeriesState,
  initSeries,
  mapWinProb,
  recordGame,
  seriesWinProb,
  withNextBlue,
} from '../model/seriesState';
import { LiveBetLogger } from '../components/LiveBetLogger';
import { canon } from '../model/clv';
import { usePrediction } from '../state/PredictionContext';
import { C, S } from '../theme';

const POLL_MS = 12000;

/** "Bo5" -> 5. Falls back to 5 (Worlds Play-In/Knockout default) when the
 *  feed omits the strategy count. */
function parseBestOf(strategy?: string): number {
  const m = strategy ? /Bo(\d+)/i.exec(strategy) : null;
  const n = m ? parseInt(m[1], 10) : NaN;
  return Number.isInteger(n) && n >= 1 ? n : 5;
}

/**
 * Fold newly completed games into a SeriesState.
 *
 * The GW API exposes no per-game winner, so a completed game's winner is
 * attributed from the match-level gameWins delta: if exactly one game is
 * missing and the score moved by exactly one win for one team, that team
 * won it. Anything else is ambiguous — if several games finished while the
 * tab was away (or the score feed jumped), the posterior restarts from
 * the prior at the live score instead of fabricating a per-game order.
 * The banked score is preserved; only the μ adjustment resets. Games
 * covered by a restart are marked via accountedThrough so they are not
 * re-processed on later polls.
 *
 * closingFor/picksFor resolve the closing live estimate and picks for a
 * game id (null/empty when the tab wasn't watching that game — catch-up
 * then uses a neutral closing estimate of 0.5 and no picks).
 */
function reconcileSeries(
  base: SeriesState,
  match: LiveMatch,
  games: MatchGameInfo[],
  score: Record<string, number> | null,
  closingFor: (gameId: string) => number | null,
  picksFor: (game: MatchGameInfo) => { a: string[]; b: string[] },
  fresh: () => SeriesState,
): SeriesState {
  const liveA = score?.[match.blueCode];
  const liveB = score?.[match.redCode];
  if (liveA === undefined || liveB === undefined) return base; // no score info
  if (liveA < base.a || liveB < base.b) return base; // score feed lagging behind state
  const completed = games
    .filter((g) => g.state === 'completed')
    .sort((x, y) => x.number - y.number);
  const missing = completed.filter((g) => g.number > base.accountedThrough);
  if (missing.length === 0) return base;
  const dA = liveA - base.a;
  const dB = liveB - base.b;
  if (dA + dB === 0) return base; // score hasn't moved yet — defer attribution
  if (missing.length === 1 && ((dA === 1 && dB === 0) || (dA === 0 && dB === 1))) {
    const g = missing[0];
    const picks = picksFor(g);
    const next = recordGame(base, {
      gameNumber: g.number,
      winnerA: dA === 1,
      closingC: closingFor(g.gameId) ?? 0.5,
      blueA: g.blueCode === match.blueCode,
      draftLift: 0, // no draft source in the Live tab yet
      picksA: picks.a,
      picksB: picks.b,
    });
    const deplNet = computeDeplNet(next.teamA, next.teamB, next.usedChamps);
    return deplNet === next.deplNet ? next : { ...next, deplNet };
  }
  const freshState = fresh();
  return {
    ...freshState,
    a: liveA,
    b: liveB,
    accountedThrough: Math.max(...completed.map((g) => g.number)),
  };
}

function ProbBar({ pBlue, blue, red }: { pBlue: number; blue: string; red: string }) {
  const pct = Math.round(pBlue * 100);
  return (
    <View>
      <View style={styles.probRow}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.probTeam, { color: C.blue }]} numberOfLines={1}>
            {blue}
          </Text>
          <Text style={styles.probBig}>{pct}%</Text>
        </View>
        <View style={{ flex: 1, alignItems: 'flex-end' }}>
          <Text style={[styles.probTeam, { color: C.red }]} numberOfLines={1}>
            {red}
          </Text>
          <Text style={styles.probBig}>{100 - pct}%</Text>
        </View>
      </View>
      <View style={styles.bar}>
        <View style={[styles.barFill, { flex: pBlue, backgroundColor: C.blue }]} />
        <View style={[styles.barFill, { flex: 1 - pBlue, backgroundColor: C.red }]} />
      </View>
    </View>
  );
}

function StatCell({ label, blue, red }: { label: string; blue: string; red: string }) {
  return (
    <View style={styles.statCell}>
      <Text style={[styles.statVal, { color: C.blue }]}>{blue}</Text>
      <Text style={styles.statLabel}>{label}</Text>
      <Text style={[styles.statVal, { color: C.red }]}>{red}</Text>
    </View>
  );
}

export default function LiveScreen() {
  const { result: ctxResult, calibrationMode } = usePrediction();
  const [matches, setMatches] = useState<LiveMatch[]>([]);
  const [showOcr, setShowOcr] = useState(false);
  const [upcoming, setUpcoming] = useState<UpcomingMatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [match, setMatch] = useState<LiveMatch | null>(null);
  const [game, setGame] = useState<LiveGame | null>(null);
  const [swapped, setSwapped] = useState(false);
  const [snap, setSnap] = useState<LiveGameState | null>(null);
  const [liveP, setLiveP] = useState<number | null>(null);
  /** v2 state (full objectives) behind liveP, oriented to the displayed blue
   *  side. Null when liveP comes from the v1 bucket model (OCR, or < 5 min). */
  const [v2State, setV2State] = useState<LiveStateV2 | null>(null);
  const trackerRef = useRef<ObjectiveTracker | null>(null);
  const [roleGold, setRoleGold] = useState<RoleGoldDiff | null>(null);
  const [players, setPlayers] = useState<PlayerLine[]>([]);
  const [preP, setPreP] = useState<number | null>(null);
  const [priorNote, setPriorNote] = useState<string | null>(null);
  const [feedDown, setFeedDown] = useState(false);
  const [ended, setEnded] = useState(false);
  const [betweenGames, setBetweenGames] = useState(false);
  const [ocrUrl, setOcrUrlState] = useState('');
  const [ocrUrlInput, setOcrUrlInput] = useState('');
  const [ocrFallback, setOcrFallback] = useState(false);
  const [series, setSeries] = useState<SeriesState | null>(null);
  const ocrUrlRef = useRef('');
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  // Stateful series model (v1.4.0 Phase 1): seriesRef mirrors the series
  // state so poll() can reconcile it without stale closures. closingRef
  // holds the latest closing live estimate (A perspective) for the game
  // being polled; picksRef holds that game's picks from window metadata.
  const seriesRef = useRef<SeriesState | null>(null);
  const closingRef = useRef<{ gameId: string; cA: number } | null>(null);
  const picksRef = useRef<{ gameId: string; bluePicks: string[]; redPicks: string[] } | null>(
    null,
  );
  // Latest game/match for the poll interval (avoids stale closures when the
  // game advances mid-series). pollRef always points at the freshest poll.
  const gameIdRef = useRef<string | null>(null);
  const matchRef = useRef<LiveMatch | null>(null);
  const gameRef = useRef<LiveGame | null>(null);
  const pollRef = useRef<(gameId: string | null, m: LiveMatch | null, g: LiveGame | null) => Promise<void>>(
    async () => {},
  );

  // team assignment: feed blue/red side <-> model team (user can swap).
  // Sides can flip between games in a series, so prefer the current game's
  // sides and fall back to the match-level codes.
  const gameBlue = game?.blueCode || match?.blueCode;
  const gameRed = game?.redCode || match?.redCode;
  const blueTeam = swapped ? gameRed : gameBlue;
  const redTeam = swapped ? gameBlue : gameRed;
  const blueModel = blueTeam ? mapTeamCode(blueTeam) ?? blueTeam : null;
  const redModel = redTeam ? mapTeamCode(redTeam) ?? redTeam : null;

  // setState lives only inside the .then() callbacks below, which the
  // set-state-in-effect rule permits (setState in a callback when external
  // state changes). The effect only starts the fetch. Callers set
  // loading/error synchronously before invoking (see the refresh button);
  // on mount the initial state already has loading=true.
  const refreshMatches = useCallback(() => {
    // Live matches first; upcoming Worlds matches in parallel so the
    // tab still pulls something when no game is live. Upcoming fetch
    // failing must not blank the live list (or vice versa).
    fetchLiveMatches().then(
      (data) => {
        setMatches(data);
        setError(null);
        setLoading(false);
      },
      () => {
        setError('Could not reach the LoL Esports API.');
        setLoading(false);
      },
    );
    fetchUpcomingWorlds()
      .then(setUpcoming)
      .catch(() => {});
  }, []);

  useEffect(() => {
    void refreshMatches();
  }, [refreshMatches]);

  // Load the saved stream-OCR worker URL (setState inside .then(), same
  // pattern as the odds-key loading).
  useEffect(() => {
    getOcrUrl().then(
      (u) => {
        if (u) {
          setOcrUrlState(u);
          setOcrUrlInput(u);
          ocrUrlRef.current = u;
        }
      },
      () => {},
    );
  }, []);

  const saveOcrUrl = useCallback(() => {
    const u = ocrUrlInput.trim();
    ocrUrlRef.current = u;
    setOcrUrlState(u);
    void setOcrUrl(u);
  }, [ocrUrlInput]);

  const stopPoll = useCallback(() => {
    if (timer.current) {
      clearInterval(timer.current);
      timer.current = null;
    }
  }, []);

  useEffect(() => stopPoll, [stopPoll]);

  const poll = useCallback(
    async (gameId: string | null, m: LiveMatch | null, g: LiveGame | null) => {
      if (!gameId || !m) return;
      const win = await fetchWindow(gameId);
      const frames = win.frames;
      // Picks for this game (Fearless pool tracking). Only overwrite when
      // the feed actually returned metadata — a stale/empty window must
      // not clobber the last known picks for a game that just ended.
      if (win.bluePicks.length || win.redPicks.length) {
        picksRef.current = { gameId, bluePicks: win.bluePicks, redPicks: win.redPicks };
      }
      const last = frames[frames.length - 1];
      let s = last && last.gameState === 'in_game' ? snapshot(frames, win.gameStartMs) : null;
      if (s) setRoleGold(win.roleGold);
      // v2 needs objective timing (baron/elder buffs, inhib respawns): one
      // tracker per game, fed every window.
      if (!trackerRef.current || trackerRef.current.gameId !== gameId) {
        trackerRef.current = new ObjectiveTracker(gameId);
      }
      let v2s: LiveStateV2 | null = s ? stateV2(frames, s.minutes, trackerRef.current) : null;
      let ocrUsed = false;
      if (!s) {
        // Current game over / not started / feed gap: re-discover the live
        // game instead of stopping. The tab advances across games in a
        // series on its own; it only stops when the match is over.
        const [next, games, score] = await Promise.all([
          fetchLiveGame(m.matchId).catch(() => null),
          fetchMatchGames(m.matchId).catch(() => [] as MatchGameInfo[]),
          fetchMatchScore(m.matchId).catch(() => null),
        ]);
        // Fold completed games into the stateful series model (winner
        // attributed from the gameWins delta — see reconcileSeries).
        if (seriesRef.current) {
          const cur = seriesRef.current;
          const fresh = () => initSeries(cur.teamA, cur.teamB, cur.bestOf, cur.pNeutral, cur.s);
          const closingFor = (gid: string) =>
            closingRef.current?.gameId === gid ? closingRef.current.cA : null;
          const picksFor = (g0: MatchGameInfo) => {
            const p = picksRef.current;
            if (!p || p.gameId !== g0.gameId) return { a: [], b: [] };
            const blueIsA = g0.blueCode === m.blueCode;
            return blueIsA
              ? { a: p.bluePicks, b: p.redPicks }
              : { a: p.redPicks, b: p.bluePicks };
          };
          const rec = reconcileSeries(cur, m, games, score, closingFor, picksFor, fresh);
          if (rec !== cur) {
            seriesRef.current = rec;
            setSeries(rec);
            void saveSeriesState(m.matchId, rec);
          }
        }
        if (!next) {
          setFeedDown(true);
          return;
        }
        if (next.state === 'inProgress' && next.gameId !== gameId) {
          // New game starting: its side is the next unresolved game.
          if (seriesRef.current) {
            const adv = withNextBlue(seriesRef.current, next.blueCode === m.blueCode ? 'A' : 'B');
            if (adv !== seriesRef.current) {
              seriesRef.current = adv;
              setSeries(adv);
              void saveSeriesState(m.matchId, adv);
            }
          }
          setGame(next);
          gameRef.current = next;
          gameIdRef.current = next.gameId;
          setSnap(null);
          setLiveP(null);
          setV2State(null);
          setRoleGold(null);
          setPlayers([]);
          setPreP(null);
          setPriorNote(null);
          setBetweenGames(false);
          setEnded(false);
          setFeedDown(false);
          // No immediate re-poll here: the next interval tick uses the
          // fresh poll closure (via pollRef) with the new game's sides.
          return;
        }
        if (next.state === 'inProgress') {
          // Same game, feed gap: try the stream-OCR fallback before giving up.
          const ocr = ocrUrlRef.current ? await fetchOcrSnapshot(ocrUrlRef.current) : null;
          const ocrState = ocr ? ocrToLiveState(ocr) : null;
          if (ocrState) {
            s = ocrState;
            ocrUsed = true;
            v2s = null; // OCR has gold/kills only: v1 bucket model
            setRoleGold(null); // OCR has team totals only — no per-role gold
          } else {
            setFeedDown(true); // same game, transient feed gap
            return;
          }
        }
        if (next.state === 'unstarted') {
          // Between games the next game's sides are unknown — the DP
          // averages 50/50 over the first step instead of reusing the
          // last game's side.
          if (seriesRef.current && seriesRef.current.nextBlue !== null) {
            const cleared = withNextBlue(seriesRef.current, null);
            seriesRef.current = cleared;
            setSeries(cleared);
            void saveSeriesState(m.matchId, cleared);
          }
          setBetweenGames(true);
          setFeedDown(false);
          return;
        }
        setEnded(true);
        stopPoll();
        return;
      }
      if (!s) return; // unreachable: every !s path above returns or fills s
      setFeedDown(false);
      setOcrFallback(ocrUsed);
      setBetweenGames(false);
      setSnap(s);
      // Per-player lines (details endpoint): display only, feed path only.
      if (!ocrUsed) void fetchPlayers(gameId).then(setPlayers);
      else setPlayers([]);
      // Derive sides from the game being polled (not render closure) so a
      // just-advanced game uses its own sides on the first tick.
      const pollBlue = swapped ? g?.redCode || m.redCode : g?.blueCode || m.blueCode;
      const pollRed = swapped ? g?.blueCode || m.blueCode : g?.redCode || m.redCode;
      const pollBlueModel = pollBlue ? mapTeamCode(pollBlue) ?? pollBlue : null;
      const pollRedModel = pollRed ? mapTeamCode(pollRed) ?? pollRed : null;
      if (pollBlueModel && pollRedModel) {
        // Prior: prefer a draft-adjusted prediction for this exact matchup
        // (run on the Predict tab); fall back to the pre-draft model.
        let priorP: number;
        let note: string | null = null;
        const r = ctxResult;
        const sameSides = r && r.blue === pollBlueModel && r.red === pollRedModel;
        const flippedSides = r && r.blue === pollRedModel && r.red === pollBlueModel;
        if (r && r.mode === 'draft' && (sameSides || flippedSides)) {
          priorP = sameSides ? r.pBlue : 1 - r.pBlue;
          note = 'using draft-adjusted prior';
        } else {
          priorP = predictMatchup(pollBlueModel, pollRedModel, null, { eloField: 'elo', calibration: calibrationMode }).pBlue;
        }
        setPreP(priorP);
        setPriorNote(note);
        const b = bucketFor(s.minutes);
        // v2 (any minute, full objectives) when the feed gave a frame; the
        // state is negated when swapped so it matches the prior's blue team.
        const neg = (x: LiveStateV2): LiveStateV2 => ({
          minutes: x.minutes,
          goldK: -x.goldK,
          towers: -x.towers,
          inhibsDown: -x.inhibsDown,
          drakes: -x.drakes,
          soulPoint: -x.soulPoint,
          soul: -x.soul,
          elderBuff: -x.elderBuff,
          baronBuff: -x.baronBuff,
          barons: -x.barons,
        });
        const v2o = v2s && !ocrUsed ? (swapped ? neg(v2s) : v2s) : null;
        const p2 = v2o ? liveProbaV2(preLogit(priorP), v2o) : null;
        if (p2 !== null && v2o) {
          setLiveP(p2);
          setV2State(v2o);
          closingRef.current = { gameId, cA: pollBlue === m.blueCode ? p2 : 1 - p2 };
        } else if (b !== null) {
          setV2State(null);
          const lr = liveProba(
            { preLogit: preLogit(priorP), goldDiffK: s.goldDiffK, killDiff: s.killDiff },
            b,
          );
          setLiveP(lr ? lr.pCal : null);
          if (lr) {
            // Closing estimate for the series model, in A perspective.
            // (Inherits the tab's existing liveP orientation, including
            // the known swapped-goldDiffK caveat.)
            closingRef.current = {
              gameId,
              cA: pollBlue === m.blueCode ? lr.pCal : 1 - lr.pCal,
            };
          }
        } else {
          setV2State(null);
          setLiveP(null); // <5 min (or OCR < 10 min): fall back to pre-game
        }
      }
    },
    [swapped, stopPoll, ctxResult, calibrationMode],
  );

  // Keep the interval pointed at the freshest poll closure.
  useEffect(() => {
    pollRef.current = poll;
  });

  const selectMatch = useCallback(
    async (m: LiveMatch) => {
      stopPoll();
      setMatch(m);
      matchRef.current = m;
      setSwapped(false);
      setSnap(null);
      setLiveP(null);
      setV2State(null);
      setPreP(null);
      setRoleGold(null);
      setPlayers([]);
      setPriorNote(null);
      setEnded(false);
      setFeedDown(false);
      setBetweenGames(false);
      setOcrFallback(false);
      setSeries(null);
      seriesRef.current = null;
      closingRef.current = null;
      picksRef.current = null;
      setError(null);
      try {
        const g = await fetchLiveGame(m.matchId);
        if (!g) {
          setError('No game found for this match.');
          return;
        }
        setGame(g);
        gameRef.current = g;
        gameIdRef.current = g.gameId;
        // Init the stateful series model: fresh, persisted, or reconciled
        // against the live score (a refresh mid-series resumes it).
        const teamA = mapTeamCode(m.blueCode) ?? m.blueCode;
        const teamB = mapTeamCode(m.redCode) ?? m.redCode;
        const bestOf = parseBestOf(m.strategy);
        const conv = seriesConversion(teamA, teamB, bestOf, calibrationMode);
        const s0 = (preLogit(conv.pMapAsBlue) - preLogit(conv.pMapAsRed)) / 2;
        const fresh = () => initSeries(teamA, teamB, bestOf, conv.pNeutral, s0);
        let base = await loadSeriesState(m.matchId);
        if (!base || base.teamA !== teamA || base.teamB !== teamB || base.bestOf !== bestOf) {
          base = fresh();
        }
        const [games0, score0] = await Promise.all([
          fetchMatchGames(m.matchId).catch(() => [] as MatchGameInfo[]),
          fetchMatchScore(m.matchId).catch(() => null),
        ]);
        let st = reconcileSeries(base, m, games0, score0, () => null, () => ({ a: [], b: [] }), fresh);
        if (g.state === 'inProgress') {
          st = withNextBlue(st, g.blueCode === m.blueCode ? 'A' : 'B');
        }
        seriesRef.current = st;
        setSeries(st);
        await saveSeriesState(m.matchId, st);
        await poll(g.gameId, m, g);
        timer.current = setInterval(
          () => void pollRef.current(gameIdRef.current, matchRef.current, gameRef.current),
          POLL_MS,
        );
      } catch {
        setError('Could not load game details.');
      }
    },
    [poll, stopPoll, calibrationMode],
  );

  const back = useCallback(() => {
    stopPoll();
    setMatch(null);
    matchRef.current = null;
    setGame(null);
    gameRef.current = null;
    gameIdRef.current = null;
    setSnap(null);
    setLiveP(null);
    setV2State(null);
    setPreP(null);
    setRoleGold(null);
    setPriorNote(null);
    setEnded(false);
    setBetweenGames(false);
    setOcrFallback(false);
    setSeries(null);
    seriesRef.current = null;
    closingRef.current = null;
    picksRef.current = null;
  }, [stopPoll]);

  const shownP = liveP ?? preP;
  /** Top drivers of the v2 prob, as "+0.9k gold +0.21, Baron +0.38 ..." in logit. */
  const whyV2 = (pl: number, st: LiveStateV2): string => {
    const label: Record<string, string> = {
      pre_logit: 'pre-game/draft', gold_k: 'gold', towers: 'towers', inhibs_down: 'inhibs down',
      drakes: 'drakes', soul_point: 'soul point', soul: 'soul', elder_buff: 'elder',
      baron_buff: 'baron buff', barons: 'barons',
    };
    const c = Object.entries(contributionsV2(pl, st, LIVE_V2))
      .filter(([, v]) => Math.abs(v) >= 0.05)
      .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))
      .slice(0, 4);
    if (!c.length) return 'Even game state.';
    return 'Why (logit, + favours ' + (blueModel ?? 'blue') + '): ' +
      c.map(([k, v]) => `${label[k] ?? k} ${v >= 0 ? '+' : ''}${v.toFixed(2)}`).join(' · ');
  };
  const seriesP = series ? seriesWinProb(series) : null;
  /** Next-map win prob for the series card, while between games. */
  const nextMapP = series && betweenGames ? mapWinProb(series) : null;
  const bucket = snap ? bucketFor(snap.minutes) : null;

  // Variant A (role gold) shadow comparison — DISPLAY ONLY, never drives
  // sizing. Role gold is oriented to the displayed sides (negated when the
  // user swapped). Note the baseline's gold feature does NOT get this
  // treatment — it carries a known swapped-orientation caveat (see
  // docs/phase1-wave2.md), so A-vs-baseline comparisons while swapped are
  // not apples-to-apples.
  const orientedRoleGold = roleGold
    ? swapped
      ? { top: -roleGold.top, jng: -roleGold.jng, mid: -roleGold.mid, bot: -roleGold.bot, sup: -roleGold.sup }
      : roleGold
    : null;
  const variantA =
    snap && bucket !== null && preP !== null && orientedRoleGold
      ? liveProbaA(
          {
            preLogit: preLogit(preP),
            roleGold: orientedRoleGold,
            killDiff: swapped ? -snap.killDiff : snap.killDiff,
          },
          bucket,
        )
      : null;

  return (
    <SafeAreaView style={S.screen}>
      <ScrollView contentContainerStyle={S.scroll}>
        <Text style={S.h1}>Live win probability</Text>
        <Text style={S.dim}>
          Pre-game model (incl. draft) + live gold, towers, inhibitors, dragons/soul/elder and baron, at any minute from 5:00. Polls the LoL
          Esports feed every {POLL_MS / 1000}s.
        </Text>

        {error && (
          <View style={[S.card, { borderColor: C.red }]}>
            <Text style={[S.body, { color: C.red }]}>{error}</Text>
          </View>
        )}

        {!match && (
          <>
            <Pressable
              style={[S.btn, { marginBottom: 12 }]}
              onPress={() => {
                setError(null);
                setLoading(true);
                void refreshMatches();
              }}
            >
              <Text style={S.btnText}>{loading ? 'Checking…' : 'Refresh live matches'}</Text>
            </Pressable>
            {!loading && matches.length === 0 && !error && (
              <View style={S.card}>
                <Text style={S.body}>No live games right now.</Text>
                <Text style={S.dim}>
                  The tab only polls in-progress games, so between matches it
                  looks empty even when the feed is fine. Upcoming Worlds
                  matches are below — live polling starts when a game goes
                  live, hit Refresh then.
                </Text>
              </View>
            )}
            {!loading && matches.length === 0 && upcoming.length > 0 && (
              <View style={S.card}>
                <Text style={S.label}>Upcoming — Worlds 2026</Text>
                {upcoming.map((u) => {
                  const blueModel = mapTeamCode(u.blueCode) ?? null;
                  const redModel = mapTeamCode(u.redCode) ?? null;
                  const pBlue =
                    blueModel && redModel
                      ? predictMatchup(blueModel, redModel, null, {
                          eloField: 'elo',
                          calibration: calibrationMode,
                        }).pBlue
                      : null;
                  const when = new Date(u.startTimeMs).toLocaleString('en-US', {
                    timeZone: 'America/Toronto',
                    weekday: 'short',
                    month: 'short',
                    day: 'numeric',
                    hour: 'numeric',
                    minute: '2-digit',
                    timeZoneName: 'short',
                  });
                  return (
                    <View key={u.matchId} style={{ marginTop: 10 }}>
                      <Text style={[S.h2, { marginBottom: 0 }]}>
                        {u.blueCode} <Text style={S.faint}>vs</Text> {u.redCode}
                      </Text>
                      <Text style={S.dim}>
                        {when}
                        {u.strategy ? ` · ${u.strategy}` : ''}
                      </Text>
                      {pBlue !== null && blueModel && redModel && (
                        <Text style={S.body}>
                          Pre-game: {blueModel} {(pBlue * 100).toFixed(1)}% · {redModel}{' '}
                          {((1 - pBlue) * 100).toFixed(1)}%
                        </Text>
                      )}
                    </View>
                  );
                })}
              </View>
            )}
            {!loading && matches.length === 0 && upcoming.length === 0 && !error && (
              <Text style={[S.dim, { marginBottom: 12 }]}>
                No upcoming Worlds matches found — check back closer to the next round.
              </Text>
            )}
            {matches.map((m) => (
              <Pressable key={m.matchId} style={S.card} onPress={() => void selectMatch(m)}>
                <Text style={S.label}>{m.league}</Text>
                <Text style={S.h2}>
                  {m.blueCode} <Text style={S.faint}>vs</Text> {m.redCode}
                </Text>
                <Text style={S.dim}>
                  {m.blueName} vs {m.redName}
                  {m.strategy ? ` · ${m.strategy}` : ''}
                </Text>
              </Pressable>
            ))}
            <Pressable onPress={() => setShowOcr((v) => !v)} style={{ minHeight: 44, justifyContent: 'center' }}>
              <Text style={S.faint}>{showOcr ? 'Hide' : 'Show'} stream OCR fallback{ocrUrl ? ' (saved)' : ''}</Text>
            </Pressable>
            {showOcr && (
              <View style={S.card}>
                <Text style={S.label}>Stream OCR fallback (optional)</Text>
                <Text style={[S.dim, { marginBottom: 8 }]}>
                  Worker URL, e.g. http://localhost:8787/snapshot (on your phone use your PC&apos;s LAN
                  IP). Used only when the data feed goes stale.
                </Text>
                <TextInput
                  style={S.input}
                  value={ocrUrlInput}
                  onChangeText={setOcrUrlInput}
                  placeholder="http://localhost:8787/snapshot"
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <Pressable style={[S.btn, { marginTop: 8 }]} onPress={saveOcrUrl}>
                  <Text style={S.btnText}>{ocrUrl ? 'Saved ✓' : 'Save OCR URL'}</Text>
                </Pressable>
              </View>
            )}
          </>
        )}

        {match && (
          <>
            <Pressable style={[S.chip, { alignSelf: 'flex-start', marginBottom: 12 }]} onPress={back}>
              <Text style={S.chipText}>← All live matches</Text>
            </Pressable>

            <View style={S.card}>
              <Text style={S.label}>Watching</Text>
              <Text style={S.h2}>
                {match.blueCode} vs {match.redCode}
                {match.strategy ? ` · ${match.strategy}` : ''}
                {game ? ` · Game ${game.number}` : ''}
              </Text>
              <View style={[S.row, { marginTop: 8, justifyContent: 'space-between' }]}>
                <Text style={S.dim}>
                  Feed blue: <Text style={{ color: C.blue }}>{blueTeam}</Text>
                  {'  '}Feed red: <Text style={{ color: C.red }}>{redTeam}</Text>
                </Text>
                <Pressable style={S.chip} onPress={() => setSwapped((s) => !s)}>
                  <Text style={S.chipText}>Swap sides</Text>
                </Pressable>
              </View>
              {betweenGames && (
                <Text style={[S.body, { color: C.amber, marginTop: 8 }]}>
                  Between games — waiting for the next game to start.
                </Text>
              )}
              {ended && <Text style={[S.body, { color: C.amber, marginTop: 8 }]}>Match over.</Text>}
              {feedDown && (
                <Text style={[S.body, { color: C.amber, marginTop: 8 }]}>
                  Live feed unavailable — showing pre-game probability.
                </Text>
              )}
              {ocrFallback && (
                <Text style={[S.body, { color: C.amber, marginTop: 8 }]}>
                  Live stats via stream OCR (backup — data feed stale).
                </Text>
              )}
            </View>

            {series && (
              <View style={S.card}>
                <Text style={S.label}>Series · stateful model</Text>
                <Text style={S.h2}>
                  {series.teamA} {series.a} – {series.b} {series.teamB}
                </Text>
                {seriesP !== null && (
                  <Text style={[S.body, { marginTop: 8 }]}>
                    {series.teamA} to win the series: {(seriesP * 100).toFixed(1)}%
                  </Text>
                )}
                {nextMapP !== null && (
                  <Text style={S.dim}>
                    Next map: {series.teamA} {(nextMapP * 100).toFixed(1)}% (stateful — updates
                    after each map)
                  </Text>
                )}
                {series.history.length > 0 && (
                  <Text style={S.dim}>
                    Map winners: {series.history.map((h) => (h.winnerA ? 'A' : 'B')).join(' · ')}
                    {'  '}(A = {series.teamA})
                  </Text>
                )}
              </View>
            )}

            {shownP !== null && blueModel && redModel && (
              <View style={S.card}>
                <ProbBar pBlue={shownP} blue={blueModel} red={redModel} />
                <Text style={[S.faint, { marginTop: 8 }]}>
                  {liveP !== null && v2State
                    ? `Live model v2 (gold + objectives) · ${snap!.minutes.toFixed(1)} min`
                    : liveP !== null && bucket !== null
                      ? `Live t=${bucket} model (gold/kills only) · ${snap!.minutes.toFixed(1)} min elapsed`
                      : snap
                        ? `Early game — pre-game model (${snap.minutes.toFixed(1)} min)`
                        : 'Pre-game model'}
                  {priorNote ? ` · ${priorNote}` : ''}
                </Text>
                {liveP !== null && v2State && preP !== null && (
                  <Text style={[S.faint, { marginTop: 4 }]}>
                    {whyV2(preLogit(preP), v2State)}
                  </Text>
                )}
                {liveP !== null && bucket !== null && !v2State && (
                  variantA ? (
                    <Text style={[S.faint, { marginTop: 4 }]}>
                      Variant A (role gold, shadow — uncalibrated): {(variantA.pCal * 100).toFixed(1)}% vs
                      baseline {(liveP * 100).toFixed(1)}%. Shadow only — does not drive sizing.
                    </Text>
                  ) : (
                    <Text style={[S.faint, { marginTop: 4 }]}>
                      Variant A (role gold, shadow): n/a — this frame has no per-role gold.
                    </Text>
                  )
                )}
              </View>
            )}

            {blueModel && redModel && (
              <LiveBetLogger
                matchId={match.matchId}
                blue={blueModel}
                red={redModel}
                mapNumber={game?.number ?? null}
                gameMinute={betweenGames || !snap ? null : snap.minutes}
                pMapBlue={
                  nextMapP !== null && series
                    ? canon(series.teamA) === canon(blueModel) ? nextMapP : 1 - nextMapP
                    : shownP
                }
                pSeriesBlue={
                  seriesP !== null && series
                    ? canon(series.teamA) === canon(blueModel) ? seriesP : 1 - seriesP
                    : null
                }
              />
            )}

            {snap && (
              <View style={S.card}>
                <Text style={S.label}>Game state</Text>
                <View style={S.row}>
                  <StatCell
                    label="Gold diff (k)"
                    blue={(snap.goldDiffK >= 0 ? '+' : '') + snap.goldDiffK.toFixed(1)}
                    red={(snap.goldDiffK <= 0 ? '+' : '') + (-snap.goldDiffK).toFixed(1)}
                  />
                  <StatCell
                    label="Kills"
                    blue={String(Math.max(0, snap.killDiff))}
                    red={String(Math.max(0, -snap.killDiff))}
                  />
                  <StatCell
                    label="Towers"
                    blue={String(snap.blueTowers)}
                    red={String(snap.redTowers)}
                  />
                </View>
                <Text style={[S.dim, { marginTop: 8 }]}>
                  Dragons — <Text style={{ color: C.blue }}>{snap.blueDragons.length || '–'}</Text>
                  {' / '}
                  <Text style={{ color: C.red }}>{snap.redDragons.length || '–'}</Text>
                  {'  '}· Barons —{' '}
                  <Text style={{ color: C.blue }}>{snap.blueBarons}</Text> /{' '}
                  <Text style={{ color: C.red }}>{snap.redBarons}</Text>
                </Text>
              </View>
            )}

            {snap && players.length > 0 && (
              <View style={S.card}>
                <Text style={S.label}>Players · K/D/A · CS · gold (k)</Text>
                {players.map((p) => (
                  <Text
                    key={p.participantId}
                    style={[S.dim, { color: p.side === 'blue' ? C.blue : C.red }]}
                  >
                    {p.role.slice(0, 3).toUpperCase()} {p.champion} ({p.name}) {p.kills}/{p.deaths}/
                    {p.assists} · {p.cs} · {p.goldK.toFixed(1)}
                  </Text>
                ))}
              </View>
            )}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  probRow: { flexDirection: 'row', marginBottom: 8 },
  probTeam: { fontSize: 13, fontWeight: '700' },
  probBig: { color: '#F2F5FA', fontSize: 44, fontWeight: '800' },
  bar: { flexDirection: 'row', height: 10, borderRadius: 5, overflow: 'hidden' },
  barFill: { height: '100%' },
  statCell: { flex: 1, alignItems: 'center' },
  statVal: { fontSize: 18, fontWeight: '800' },
  statLabel: { color: '#5E6B8C', fontSize: 11, marginVertical: 2 },
});
