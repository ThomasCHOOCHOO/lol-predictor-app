import { agreementAdjust, binNForP, decimalToAmerican, kelly, recommendKelly } from './kelly';
import { BookmakerOdds, OddsEvent, mapOddsTeamName } from './odds';
import { seriesConversion } from './predict';
import type { CalibrationMode } from './types';

/**
 * Bets board: one row per match, priced against the model with the user's
 * standing alert rule (handoff section 8):
 *   FAVOURITE  model p >= 50%, ROI edge >= 5%, Bo3/Bo5 only, adaptive Kelly.
 *   UNDERDOG   model p <  50%, ROI edge 5-20% only, quarter Kelly max.
 *   Bo1        always PASS.
 * ROI edge = p * decimal - 1. Pinnacle disagreement halves Kelly (floor quarter).
 * Only the user's own books are priced (best price among them).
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
  pinnacleNote: string | null;
}

export interface BetRow {
  event: OddsEvent;
  bestOf: number;
  modelOk: boolean;
  pHome: number | null;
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

function pickSide(
  e: OddsEvent,
  side: Side,
  p: number,
  books: BookmakerOdds[],
  bankroll: number,
): SidePick | null {
  let best: BookmakerOdds | null = null;
  for (const b of books) {
    const price = side === 'home' ? b.home : b.away;
    if (price === null) continue;
    const cur = best ? (side === 'home' ? best.home : best.away) : null;
    if (cur === null || price > (cur ?? 0)) best = b;
  }
  if (!best) return null;
  const decimal = (side === 'home' ? best.home : best.away) as number;
  const k = kelly(decimal, p);
  const roi = p * decimal - 1;
  let frac: 0 | 0.25 | 0.5 | 1 = 0;
  let pinnacleNote: string | null = null;
  if (k && k.bet) {
    frac = recommendKelly(k.edge, binNForP(k.p)).frac;
    const pin = e.bookmakers.find((b) => b.key === 'pinnacle');
    if (pin && best.key !== 'pinnacle') {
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
  return {
    side,
    team: side === 'home' ? e.homeTeam : e.awayTeam,
    p,
    decimal,
    american: decimalToAmerican(decimal) ?? 0,
    book: best,
    roi,
    fStar,
    frac,
    kellyLabel: fracLabel(frac),
    stake: Math.round(fStar * frac * bankroll * 100) / 100,
    pinnacleNote,
  };
}

function passesRule(s: SidePick, bestOf: number): string | null {
  if (bestOf < 3) return 'Bo1, skipped by your rule';
  if (s.roi < ALERT_EDGE) return null;
  if (s.p < 0.5 && s.roi > DOG_EDGE_CAP) return 'Underdog edge over 20%, skipped by your rule';
  if (s.stake <= 0) return null;
  return 'ok';
}

export function buildBetRow(
  e: OddsEvent,
  opts: { myBooks: Set<string>; bestOf: number; bankroll: number; calibration: CalibrationMode; now: number },
): BetRow {
  const started = !!e.commenceTime && new Date(e.commenceTime).getTime() <= opts.now;
  const homeM = mapOddsTeamName(e.homeTeam);
  const awayM = mapOddsTeamName(e.awayTeam);
  const books = e.bookmakers.filter((b) => opts.myBooks.has(b.key));
  const base = { event: e, bestOf: opts.bestOf, started };
  if (!homeM || !awayM) {
    return { ...base, modelOk: false, pHome: null, bet: null, home: null, away: null, reason: 'Team not in the model' };
  }
  const pHome = seriesConversion(homeM, awayM, opts.bestOf, opts.calibration).pSeries;
  const home = pickSide(e, 'home', pHome, books, opts.bankroll);
  const away = pickSide(e, 'away', 1 - pHome, books, opts.bankroll);
  if (!home && !away) {
    return { ...base, modelOk: true, pHome, bet: null, home, away, reason: 'No price at your books' };
  }
  const cands = [home, away].filter((s): s is SidePick => s !== null).sort((a, b) => b.roi - a.roi);
  for (const s of cands) {
    const r = passesRule(s, opts.bestOf);
    if (r === 'ok') return { ...base, modelOk: true, pHome, bet: s, home, away, reason: '' };
    if (r) return { ...base, modelOk: true, pHome, bet: null, home, away, reason: r };
  }
  const top = cands[0];
  return {
    ...base,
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
