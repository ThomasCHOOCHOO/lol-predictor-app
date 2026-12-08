import type { OddsEvent } from './odds';
import { seriesProb } from './predict';

/**
 * Market blend (model v1.4.2 + market price), shipped 2026-12-08 on Thomas's
 * call. Source: lol-worlds-model reports/market_feature_test.md (model PR 6).
 *
 * Per map, blue perspective:
 *   p = sigmoid(b0 + b1 * logit(model map p) + b2 * logit(market map p))
 * where the market map p is the de-vigged series price turned back into a
 * per-map probability (independent maps, the inverse of seriesProb).
 *
 * The coefficients were fit on 7,882 games (Sep 2025 to Dec 2026) against
 * Polymarket/Kalshi prices at fixed times before the first game. The market
 * gets sharper as the match nears, so the weights depend on hours to start:
 * far out the model keeps real weight; in the last hour the blend is almost
 * the market. Against the closing price the model adds ~nothing on tier-1
 * leagues (the test's EDGE check), so late edges shrink to near zero on
 * purpose: bet early.
 *
 * Caveat (in the report): weights were fit on exchange prices, not Pinnacle.
 * If Pinnacle's early lines are sharper than Polymarket's, edges far from
 * start are still overstated.
 */

export interface BlendCoefs {
  /** Applies when the price is at least this many hours before start. */
  minHours: number;
  b0: number;
  bModel: number;
  bMarket: number;
}

/**
 * ship_full fit, all leagues, 7,882 games (in-sample; model weight probably a
 * little high). Ordered from furthest out to closest. The "open" fit (model
 * 0.71 / market 0.69) is NOT used: it depends on catching a line in its first
 * hour, which the app cannot tell, and Polymarket opens were stale.
 */
export const BLEND_SCHEDULE: BlendCoefs[] = [
  { minHours: 24, b0: 0.046, bModel: 0.3856, bMarket: 0.9048 }, // T-24h
  { minHours: 6, b0: 0.0814, bModel: 0.2306, bMarket: 0.9867 }, // T-6h
  { minHours: 1, b0: 0.0759, bModel: 0.2277, bMarket: 0.992 }, // T-1h
  { minHours: -Infinity, b0: 0.0734, bModel: 0.2265, bMarket: 1.0058 }, // close
];

const EPS = 1e-4;
const logit = (p: number) => {
  const q = Math.min(Math.max(p, EPS), 1 - EPS);
  return Math.log(q / (1 - q));
};
const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

export function coefsFor(hoursToStart: number): BlendCoefs {
  return BLEND_SCHEDULE.find((c) => hoursToStart >= c.minHours) ?? BLEND_SCHEDULE[BLEND_SCHEDULE.length - 1];
}

/** Per-map p that gives series price P in a best-of-N (inverse of seriesProb). */
export function mapPFromSeries(P: number, bestOf: number): number {
  if (!Number.isInteger(bestOf) || bestOf <= 1) return P;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (seriesProb(mid, bestOf) < P) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export interface MarketRef {
  /** De-vigged P(home wins the series). */
  pSeries: number;
  source: string;
}

/**
 * The market's fair price for the home team: Pinnacle when it quotes the
 * match (sharpest, even with no money there), else the median of every
 * book's de-vigged price. Proportional de-vig.
 */
export function marketRef(e: OddsEvent): MarketRef | null {
  const fair = (h: number | null, a: number | null) =>
    h && a && h > 1 && a > 1 ? (1 / h) / (1 / h + 1 / a) : null;
  const pin = e.bookmakers.find((b) => b.key === 'pinnacle');
  const pp = pin ? fair(pin.home, pin.away) : null;
  if (pp !== null) return { pSeries: pp, source: 'Pinnacle' };
  const all = e.bookmakers
    .map((b) => fair(b.home, b.away))
    .filter((x): x is number => x !== null)
    .sort((a, b) => a - b);
  if (all.length === 0) return null;
  const m = all.length >> 1;
  const med = all.length % 2 ? all[m] : (all[m - 1] + all[m]) / 2;
  return { pSeries: med, source: all.length === 1 ? '1 book' : `median of ${all.length} books` };
}

export interface BlendResult {
  /** Blended P(home wins the series). */
  pSeries: number;
  /** Model-only P(home wins the series), for display. */
  pModelSeries: number;
  marketSeries: number;
  marketSource: string;
  coefs: BlendCoefs;
}

/**
 * Blend the model with the market. pMapAsBlue / pMapAsRed are the model's
 * P(home wins one map) with home on blue / on red (seriesConversion).
 */
export function blendSeries(
  pMapAsBlue: number,
  pMapAsRed: number,
  bestOf: number,
  e: OddsEvent,
  now: number,
): BlendResult | null {
  const ref = marketRef(e);
  if (!ref) return null;
  const start = e.commenceTime ? new Date(e.commenceTime).getTime() : NaN;
  const hours = Number.isFinite(start) ? (start - now) / 3_600_000 : 0;
  const c = coefsFor(hours);
  const mMap = mapPFromSeries(ref.pSeries, bestOf);
  // home on blue: blue-perspective formula directly.
  const asBlue = sigmoid(c.b0 + c.bModel * logit(pMapAsBlue) + c.bMarket * logit(mMap));
  // home on red: score the away team as blue, then flip.
  const asRed = 1 - sigmoid(c.b0 + c.bModel * logit(1 - pMapAsRed) + c.bMarket * logit(1 - mMap));
  const neutral = (asBlue + asRed) / 2;
  const modelNeutral = (pMapAsBlue + pMapAsRed) / 2;
  return {
    pSeries: seriesProb(neutral, bestOf),
    pModelSeries: seriesProb(modelNeutral, bestOf),
    marketSeries: ref.pSeries,
    marketSource: ref.source,
    coefs: c,
  };
}
