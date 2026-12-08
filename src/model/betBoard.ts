import { agreementAdjust, binNForP, decimalToAmerican, kelly, recommendKelly } from './kelly';
import { BookmakerOdds, OddsEvent, mapOddsTeamName } from './odds';
import { blendSeries } from './marketBlend';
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
 * p is the MARKET BLEND (marketBlend.ts, shipped 2026-12-08): the model's
 * map p blended with the market's de-vigged price (Pinnacle, else the
 * median book), weighted by hours to start. pModel keeps the model-only
 * number for display. With no market price, p falls back to the model.
 */

export const ALERT_EDGE = 0.05;
export const DOG_EDGE_CAP = 0.2;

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
  /** De-vigged market P(home wins series) the blend used, and where from. */
  pMarket: number | null;
  marketSource: string | null;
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
  let pinnacleNote: string | null = null;
  if (k && k.bet) {
    frac = recommendKelly(k.edge, binNForP(k.p)).frac;
    const pin = e.bookmakers.find((b) => b.key === 'pinnacle');
    if (pin && book.key !== 'pinnacle') {
      const dX = side === 'home' ? pin.home : pin.away;
      const dO = side === 'home' ? pin.away : pin.home;
      const agr = agreementAdjust(k.p, decimal, dX, dO, frac);
      frac = agr.adjFrac;
      if (agr.agrees === false) pinnacleNote = 'Pinnacle disagrees, stake halved';
      else if (agr.agrees === true) pinnacleNote = 'Pinnacle agrees';
    }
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
  const books = e.bookmakers.filter((b) => opts.myBooks.has(b.key));
  const base = { event: e, bestOf: opts.bestOf, started };
  if (!homeM || !awayM) {
    return {
      ...base, modelOk: false, pHome: null, pModel: null, pMarket: null, marketSource: null,
      bet: null, home: null, away: null, reason: 'Team not in the model',
    };
  }
  const conv = seriesConversion(homeM, awayM, opts.bestOf, opts.calibration);
  const blend = blendSeries(conv.pMapAsBlue, conv.pMapAsRed, opts.bestOf, e, opts.now);
  const pHome = blend ? blend.pSeries : conv.pSeries;
  const mk = { pModel: conv.pSeries, pMarket: blend?.marketSeries ?? null, marketSource: blend?.marketSource ?? null };
  const home = pickSide(e, 'home', pHome, books, opts.bankroll, opts.bestOf, opts.balances);
  const away = pickSide(e, 'away', 1 - pHome, books, opts.bankroll, opts.bestOf, opts.balances);
  if (!home && !away) {
    return { ...base, ...mk, modelOk: true, pHome, bet: null, home, away, reason: 'No price at your books' };
  }
  const cands = [home, away]
    .filter((s): s is SidePick => s !== null)
    .sort((a, b) => b.expProfit - a.expProfit || b.roi - a.roi);
  for (const s of cands) {
    const r = passesRule(s, opts.bestOf);
    if (r === 'ok') return { ...base, ...mk, modelOk: true, pHome, bet: s, home, away, reason: '' };
    if (r) return { ...base, ...mk, modelOk: true, pHome, bet: null, home, away, reason: r };
  }
  const top = cands[0];
  return {
    ...base,
    ...mk,
    modelOk: true,
    pHome,
    bet: null,
    home,
    away,
    reason: top.roi > 0 ? `Edge ${(top.roi * 100).toFixed(1)}%, under your 5% bar` : 'No edge',
  };
}

export function fmtAmerican(a: number): string {
  return `${a > 0 ? '+' : ''}${a}`;
}

/** Stakes are whole dollars: $20, not $20.00. */
export function fmtDollars(v: number): string {
  return `$${Math.round(v)}`;
}
