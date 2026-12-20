import { binNForP, decimalToAmerican, kelly, recommendKelly } from './kelly';
import { BookmakerOdds, OddsEvent, mapOddsTeamName } from './odds';
import { marketRef } from './marketBlend';
import { seriesConversion } from './predict';
import type { CalibrationMode } from './types';

/**
 * Bets board: one row per match, priced against the model with the user's
 * standing alert rule (handoff section 8):
 *   FAVOURITE  model p >= 50%, ROI edge >= 5%, Bo3/Bo5 only, adaptive Kelly.
 *   UNDERDOG   model p <  50%, ROI edge 5-20% only, quarter Kelly max.
 *   Bo1        always PASS.
 * ROI edge = p * decimal - 1. Pinnacle disagreement halves Kelly (floor quarter).
 * Only books with money are priced. Each book is sized on its own price x its
 * own tracked balance (whole dollars, never above the balance); the book with the
 * most expected profit (stake x edge) among those passing the rule is the bet.
 * Pinnacle is always the reference for the agreement check even with $0 there.
 *
 * p is PINNACLE'S NO-VIG PRICE (since 2026-12-10, Thomas's call after
 * lol-worlds-model reports/pinnacle_edge_test.md): on 2,034 2026 series the
 * model added nothing to Pinnacle at any time before start, and the old
 * model + market blend scored slightly worse than Pinnacle alone. The value
 * that exists is a funded book paying clearly more than Pinnacle's fair price.
 * So: edge = book decimal x Pinnacle fair p - 1, no Pinnacle quote = no bet,
 * and guards against stale soft-book lines (the backtest found ~40% of 5%+
 * gaps came from quotes 6+ h old):
 *   - the book's quote must have changed within STALE_HOURS,
 *   - an edge over MAX_EDGE (any side) is skipped as a likely bad line.
 * The model is a sanity check only: modelNote flags a 10+ point disagreement.
 */

export const ALERT_EDGE = 0.05;
export const DOG_EDGE_CAP = 0.2;
/** Any edge above this vs Pinnacle is more likely a stale or wrong line than value. */
export const MAX_EDGE = 0.2;
/** A funded book's quote older than this (last price change) is treated as stale. */
export const STALE_HOURS = 6;
/** Model vs Pinnacle gap (series p) that earns a warning on the bet. */
export const MODEL_FLAG = 0.1;

export type Side = 'home' | 'away';

export interface SidePick {
  side: Side;
  team: string;
  p: number;
  decimal: number;
  american: number;
  book: BookmakerOdds;
  roi: number;
  fStar: number;
  frac: 0 | 0.25 | 0.5 | 1;
  kellyLabel: string;
  stake: number;
  /** Set when the Kelly stake was cut to the money left at this book. */
  cappedAt: number | null;
  /** Money at this book the stake was sized on (null = flat bankroll). */
  balance: number | null;
  pinnacleNote: string | null;
  /** stake x ROI edge: what picks the book. */
  expProfit: number;
  /** Other books that also pass the rule, for the sheet. */
  alternatives?: { book: string; american: number; stake: number; expProfit: number }[];
}

export interface BetRow {
  event: OddsEvent;
  bestOf: number;
  modelOk: boolean;
  pHome: number | null;
  /** Model-only P(home wins series), before the market blend. */
  pModel: number | null;
  /** Pinnacle's no-vig P(home wins series), the fair price bets are measured on. */
  pMarket: number | null;
  marketSource: string | null;
  /** Set when the model disagrees with Pinnacle on the bet side by MODEL_FLAG or more. */
  modelNote: string | null;
  /** Funded books dropped because their quote is older than STALE_HOURS. */
  staleBooks: string[];
  /** The side to bet, when the rule says BET. */
  bet: SidePick | null;
  /** Best value on each side among the user's books, for display. */
  home: SidePick | null;
  away: SidePick | null;
  reason: string;
  started: boolean;
}

function fracLabel(f: number): string {
  return f === 1 ? 'Full Kelly' : f === 0.5 ? 'Half Kelly' : f === 0.25 ? 'Quarter Kelly' : 'No bet';
}

/** Size one side at one book: Kelly from THIS book's price, times THIS book's balance. */
function sizeAt(
  e: OddsEvent,
  side: Side,
  p: number,
  book: BookmakerOdds,
  bankroll: number,
  balances?: Record<string, number>,
): SidePick | null {
  const price = side === 'home' ? book.home : book.away;
  if (price === null) return null;
  const decimal = price;
  const k = kelly(decimal, p);
  const roi = p * decimal - 1;
  let frac: 0 | 0.25 | 0.5 | 1 = 0;
  const pinnacleNote: string | null = null;
  if (k && k.bet) {
    // Fraction thresholds use the same ROI edge (p x decimal - 1) as the alert rule.
    frac = recommendKelly(roi, binNForP(k.p)).frac;
    // p is Pinnacle's own fair price, so the old Pinnacle-agreement halving no longer applies.
    if (p < 0.5 && frac > 0.25) frac = 0.25;
  }
  const fStar = k ? Math.max(0, k.fStar) : 0;
  // Kelly on the money at this book when balances are tracked, else the flat bankroll.
  const bal = balances?.[book.key];
  const roll = bal !== undefined ? bal : bankroll;
  let stake = Math.round(fStar * frac * roll); // whole dollars
  let cappedAt: number | null = null;
  if (bal !== undefined && stake > Math.floor(bal)) {
    stake = Math.floor(bal);
    cappedAt = stake;
  }
  return {
    side,
    team: side === 'home' ? e.homeTeam : e.awayTeam,
    p,
    decimal,
    american: decimalToAmerican(decimal) ?? 0,
    book,
    roi,
    fStar,
    frac,
    kellyLabel: fracLabel(frac),
    stake,
    cappedAt,
    balance: bal ?? null,
    pinnacleNote,
    expProfit: stake * roi,
  };
}

/**
 * One side across the user's books. Each book is sized on its own price and
 * its own balance; among books that pass the rule, the one with the most
 * expected profit (stake x edge) wins. A bigger balance at a slightly worse
 * price can beat a better price at a small balance. With no passing book,
 * the best price is returned for display.
 */
function pickSide(
  e: OddsEvent,
  side: Side,
  p: number,
  books: BookmakerOdds[],
  bankroll: number,
  bestOf: number,
  balances?: Record<string, number>,
): SidePick | null {
  const all = books
    .map((b) => sizeAt(e, side, p, b, bankroll, balances))
    .filter((x): x is SidePick => x !== null);
  if (all.length === 0) return null;
  const ok = all.filter((x) => passesRule(x, bestOf) === 'ok').sort((a, b) => b.expProfit - a.expProfit || b.decimal - a.decimal);
  const chosen = ok[0] ?? [...all].sort((a, b) => b.decimal - a.decimal)[0];
  chosen.alternatives = ok.slice(1).map((x) => ({ book: x.book.title, american: x.american, stake: x.stake, expProfit: x.expProfit }));
  return chosen;
}

function passesRule(s: SidePick, bestOf: number): string | null {
  if (bestOf < 3) return 'Bo1, skipped by your rule';
  if (s.roi < ALERT_EDGE) return null;
  if (s.roi > MAX_EDGE) return `Edge over ${Math.round(MAX_EDGE * 100)}% vs Pinnacle, likely a stale line, skipped`;
  if (s.p < 0.5 && s.roi > DOG_EDGE_CAP) return 'Underdog edge over 20%, skipped by your rule';
  if (s.stake <= 0) return s.fStar > 0 && s.frac > 0 ? 'Stake rounds to $0, skipped' : null;
  return 'ok';
}

export function buildBetRow(
  e: OddsEvent,
  opts: {
    myBooks: Set<string>;
    bestOf: number;
    bankroll: number;
    calibration: CalibrationMode;
    now: number;
    /** $ at each book: Kelly is sized on, and capped at, the chosen book's balance. */
    balances?: Record<string, number>;
  },
): BetRow {
  const started = !!e.commenceTime && new Date(e.commenceTime).getTime() <= opts.now;
  const homeM = mapOddsTeamName(e.homeTeam);
  const awayM = mapOddsTeamName(e.awayTeam);
  const mine = e.bookmakers.filter((b) => opts.myBooks.has(b.key));
  const fresh = (b: BookmakerOdds) => {
    const t = b.lastUpdate ? Date.parse(b.lastUpdate) : NaN;
    return Number.isFinite(t) && opts.now - t <= STALE_HOURS * 3_600_000;
  };
  const books = mine.filter(fresh);
  const staleBooks = mine.filter((b) => !fresh(b)).map((b) => b.title);
  const base = { event: e, bestOf: opts.bestOf, started, staleBooks };
  const ref = marketRef(e);
  const pin = ref && ref.source === 'Pinnacle' ? ref.pSeries : null;
  const conv = homeM && awayM ? seriesConversion(homeM, awayM, opts.bestOf, opts.calibration) : null;
  const mk = { pModel: conv ? conv.pSeries : null, pMarket: pin, marketSource: pin !== null ? 'Pinnacle' : null };
  const empty = { bet: null, home: null, away: null, modelNote: null };
  if (pin === null) {
    return { ...base, ...mk, ...empty, modelOk: !!conv, pHome: null, reason: 'No Pinnacle price yet' };
  }
  const pHome = pin;
  const home = pickSide(e, 'home', pHome, books, opts.bankroll, opts.bestOf, opts.balances);
  const away = pickSide(e, 'away', 1 - pHome, books, opts.bankroll, opts.bestOf, opts.balances);
  const noteFor = (s: SidePick | null) => {
    if (!s || mk.pModel === null) return null;
    const m = s.side === 'home' ? mk.pModel : 1 - mk.pModel;
    return Math.abs(m - s.p) >= MODEL_FLAG
      ? `Model disagrees: ${Math.round(m * 100)}% vs Pinnacle ${Math.round(s.p * 100)}%`
      : null;
  };
  const row = { ...base, ...mk, modelOk: !!conv, pHome, home, away };
  if (!home && !away) {
    const reason = staleBooks.length ? `Only stale prices at your books (${staleBooks.join(', ')})` : 'No price at your books';
    return { ...row, bet: null, modelNote: null, reason };
  }
  const cands = [home, away]
    .filter((s): s is SidePick => s !== null)
    .sort((a, b) => b.expProfit - a.expProfit || b.roi - a.roi);
  // Check every side before giving up: a skip on the better side (stale line,
  // dog cap) must not hide a bet on the other one.
  let skipReason: string | null = null;
  for (const s of cands) {
    const r = passesRule(s, opts.bestOf);
    if (r === 'ok') return { ...row, bet: s, modelNote: noteFor(s), reason: '' };
    if (r && skipReason === null) skipReason = r;
  }
  if (skipReason) return { ...row, bet: null, modelNote: null, reason: skipReason };
  const top = cands[0];
  return {
    ...row,
    bet: null,
    modelNote: null,
    reason: top.roi > 0 ? `${top.book.title} beats Pinnacle by ${(top.roi * 100).toFixed(1)}%, under your 5% bar` : 'No book beats Pinnacle',
  };
}

export function fmtAmerican(a: number): string {
  return `${a > 0 ? '+' : ''}${a}`;
}

/** Stakes are whole dollars: $20, not $20.00. */
export function fmtDollars(v: number): string {
  return `$${Math.round(v)}`;
}
