import { americanToDecimal } from './boardSnapshot';
import { clvOf, edgeAtBet, hoursBeforeStart, kindOf, marketOf, pnlOf, type LedgerBet } from './clv';

/**
 * The bet review: once ~100 bets are graded, split them by kind of bet and
 * see which kinds beat the closing line and which lose to it. CLV leads
 * (it converges ~10x faster than P/L); P/L and ROI are shown beside it.
 *
 * Verdicts, per group:
 *   keep   95% CI of mean CLV above 0 (10+ closes)
 *   cut    95% CI below 0 (15+ closes): the market beats you here, stop
 *   weak   mean CLV below 0 but CI still spans 0 (10+ closes): watch it
 *   unclear otherwise (too few closes or CI spans 0 with mean >= 0)
 */

export const REVIEW_AT = 100;
const CUT_MIN = 15;
const CI_MIN = 10;

export type Verdict = 'keep' | 'cut' | 'weak' | 'unclear';

export interface Group {
  key: string;
  n: number;
  closes: number;
  meanClv: number | null;
  ci: [number, number] | null;
  beat: number;
  settled: number;
  wins: number;
  staked: number;
  pnl: number;
  roi: number | null;
  verdict: Verdict;
}

export interface Dimension {
  title: string;
  groups: Group[];
}

export interface Review {
  /** Bets with a CLV or a result. */
  graded: number;
  ready: boolean;
  overall: Group;
  dims: Dimension[];
  /** Groups marked cut, across dimensions. */
  cuts: { dim: string; group: Group }[];
}

/* --------------------------- bucket rules --------------------------- */

export function typeKey(b: LedgerBet): string {
  if (kindOf(b) === 'pre') return 'Pre-game';
  return marketOf(b) === 'map' ? 'Live, map' : 'Live, series';
}

export function timingKey(b: LedgerBet): string {
  if (kindOf(b) === 'live') {
    const m = b.gameMinute;
    if (m === null || m === undefined) return 'Live, between maps';
    if (m < 10) return 'Live, 0-10 min';
    if (m < 20) return 'Live, 10-20 min';
    if (m < 30) return 'Live, 20-30 min';
    return 'Live, 30+ min';
  }
  const h = hoursBeforeStart(b);
  if (h === null) return 'Pre-game, time unknown';
  if (h < 2) return 'Under 2 h before';
  if (h < 12) return '2-12 h before';
  if (h < 24) return '12-24 h before';
  if (h < 48) return '24-48 h before';
  return '48 h+ before';
}

export function edgeKey(b: LedgerBet): string {
  const e = edgeAtBet(b);
  if (e === null) return 'Edge unknown';
  if (e < 0.03) return 'Edge under 3%';
  if (e < 0.06) return 'Edge 3-6%';
  if (e < 0.1) return 'Edge 6-10%';
  return 'Edge 10%+';
}

export function priceKey(b: LedgerBet): string {
  if (b.american <= -150) return 'Favourite (-150 or shorter)';
  if (b.american < 150) return 'Near even (-149 to +149)';
  return 'Underdog (+150 or longer)';
}

/* ------------------------------ maths ------------------------------ */

export function groupStats(key: string, bets: LedgerBet[]): Group {
  const clvs = bets.map(clvOf).filter((v): v is number => v !== null);
  const n = clvs.length;
  const mean = n ? clvs.reduce((a, v) => a + v, 0) / n : null;
  let ci: [number, number] | null = null;
  if (n >= CI_MIN && mean !== null) {
    const sd = Math.sqrt(clvs.reduce((a, v) => a + (v - mean) ** 2, 0) / (n - 1));
    const half = (1.96 * sd) / Math.sqrt(n);
    ci = [mean - half, mean + half];
  }
  let settled = 0;
  let wins = 0;
  let staked = 0;
  let pnl = 0;
  for (const b of bets) {
    const p = pnlOf(b);
    if (p === null) continue;
    settled += 1;
    if (b.result === 'W') wins += 1;
    staked += b.stake ?? 0;
    pnl += p;
  }
  let verdict: Verdict = 'unclear';
  if (ci && ci[0] > 0) verdict = 'keep';
  else if (ci && ci[1] < 0 && n >= CUT_MIN) verdict = 'cut';
  else if (ci && mean !== null && mean < 0) verdict = 'weak';
  return {
    key,
    n: bets.length,
    closes: n,
    meanClv: mean,
    ci,
    beat: clvs.filter((v) => v > 0).length,
    settled,
    wins,
    staked,
    pnl,
    roi: staked > 0 ? pnl / staked : null,
    verdict,
  };
}

function split(bets: LedgerBet[], keyOf: (b: LedgerBet) => string): Group[] {
  const m = new Map<string, LedgerBet[]>();
  for (const b of bets) {
    const k = keyOf(b);
    m.set(k, [...(m.get(k) ?? []), b]);
  }
  return [...m.entries()].map(([k, v]) => groupStats(k, v)).sort((a, b) => b.n - a.n);
}

export function isGraded(b: LedgerBet): boolean {
  return clvOf(b) !== null || (b.result !== null && b.stake !== null && americanToDecimal(b.american) !== null);
}

export function reviewBets(all: LedgerBet[], bookTitle: (k: string) => string = (k) => k): Review {
  const bets = all.filter((b) => b.placed !== false);
  const graded = bets.filter(isGraded);
  const dims: Dimension[] = [
    { title: 'Pre-game vs live', groups: split(graded, typeKey) },
    { title: 'Book', groups: split(graded, (b) => bookTitle(b.book)) },
    { title: 'Timing', groups: split(graded, timingKey) },
    { title: 'Edge at bet', groups: split(graded, edgeKey) },
    { title: 'Price', groups: split(graded, priceKey) },
  ];
  const cuts = dims.flatMap((d) => d.groups.filter((g) => g.verdict === 'cut').map((group) => ({ dim: d.title, group })));
  return { graded: graded.length, ready: graded.length >= REVIEW_AT, overall: groupStats('All bets', graded), dims, cuts };
}

/** Plain-text review, for pasting into a chat or saving. */
export function reviewText(r: Review): string {
  const pct = (v: number | null) => (v === null ? '-' : `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)}%`);
  const row = (g: Group) =>
    `${g.key}: n=${g.n}, CLV ${pct(g.meanClv)}${g.ci ? ` [${pct(g.ci[0])}, ${pct(g.ci[1])}]` : ''}, ` +
    `beat close ${g.beat}/${g.closes}, W-L ${g.wins}-${g.settled - g.wins}, P/L ${g.pnl >= 0 ? '+' : '-'}$${Math.abs(g.pnl).toFixed(2)}, ` +
    `ROI ${pct(g.roi)}, ${g.verdict}`;
  const lines = [`Bet review, ${r.graded} graded bets${r.ready ? '' : ` (early: review is due at ${REVIEW_AT})`}`, row(r.overall), ''];
  for (const d of r.dims) {
    lines.push(`## ${d.title}`);
    for (const g of d.groups) lines.push(row(g));
    lines.push('');
  }
  lines.push(r.cuts.length ? `Cut: ${r.cuts.map((c) => `${c.dim} / ${c.group.key}`).join('; ')}` : 'Nothing to cut yet.');
  return lines.join('\n');
}
