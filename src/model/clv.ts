import AsyncStorage from '@react-native-async-storage/async-storage';
import { americanToDecimal } from './boardSnapshot';
import { decimalToAmerican } from './kelly';
import { mapOddsTeamName } from './odds';
import { normalizeTeamName } from './oddspapi';

/**
 * Closing line value (CLV): did the price you took beat the market's final
 * pre-match price? It is the fastest honest read on whether the model has an
 * edge, because it needs no match results and converges far faster than P/L.
 *
 *   fair close p = Pinnacle's last pre-start two-way price, de-vigged
 *   CLV        = taken decimal * fair close p - 1   (expected ROI at close)
 *
 * Positive CLV over many bets means the market moved toward the model after
 * you bet: real edge. P/L on a handful of bets is mostly luck.
 *
 * Closing prices come from OddsPapi's historical-odds endpoint, which the free
 * plan serves for settled fixtures only (so a close is fetchable once the
 * match is over). It records a row each time a book moves its price; the close
 * is the last active row before the scheduled start (not the actual start,
 * and not the last row overall, which is often in-play).
 */

const LEDGER_KEY = 'bet_ledger_v1';
const ODDS_PAPI_BASE = 'https://api.oddspapi.io/v4';
const LOL_SPORT_ID = 18;
const MONEYLINE_MARKET = '181';
const OUTCOME_HOME = '181'; // participant1
const OUTCOME_AWAY = '182'; // participant2
/** OddsPapi allows one historical-odds call per 5 s per key. */
export const HISTORY_COOLDOWN_MS = 5500;

export type Side = 'home' | 'away';

export interface ClosePrices {
  /** Pinnacle closing decimal prices, participant1 / participant2. */
  pinHome: number | null;
  pinAway: number | null;
  /** The book you bet at, on your side, at close (null if not priced). */
  bookSide: number | null;
  /** createdAt of the latest row used. */
  at: string | null;
}

export interface LedgerBet {
  id: string;
  origin: 'app' | 'worlds2026';
  placedAt: string;
  /** OddsPapi fixture id ("id18..."), when known. */
  fixtureId: string | null;
  /** Scheduled start (ISO). For seeded bets, filled when the fixture is found. */
  commenceTime: string | null;
  /** YYYY-MM-DD of the match (UTC), used to find the fixture when the id is missing. */
  matchDate: string;
  homeTeam: string;
  awayTeam: string;
  side: Side;
  team: string;
  book: string;
  american: number;
  stake: number | null;
  modelP: number | null;
  /** Pinnacle price on your side when you approved, if the board had it. */
  pinAtBet: number | null;
  /** true = placed, false = not placed, null = not confirmed yet. */
  placed: boolean | null;
  result: 'W' | 'L' | null;
  close: ClosePrices | null;
  closeError: string | null;
}

/* ---------------------------- pure math ---------------------------- */

/** De-vig a two-way price by normalising implied probabilities. */
export function fairProb(dSide: number, dOther: number): number | null {
  if (!(dSide > 1) || !(dOther > 1)) return null;
  const a = 1 / dSide;
  const b = 1 / dOther;
  return a / (a + b);
}

/** Fair closing probability for the bet's side, or null without a full Pinnacle close. */
export function closeFairP(bet: LedgerBet): number | null {
  const c = bet.close;
  if (!c || c.pinHome === null || c.pinAway === null) return null;
  return bet.side === 'home' ? fairProb(c.pinHome, c.pinAway) : fairProb(c.pinAway, c.pinHome);
}

/** CLV as expected ROI at the close: taken decimal * fair close p - 1. */
export function clvOf(bet: LedgerBet): number | null {
  const p = closeFairP(bet);
  const d = americanToDecimal(bet.american);
  if (p === null || d === null) return null;
  return d * p - 1;
}

/** Fair closing price as American odds (no vig), for display. */
export function fairCloseAmerican(bet: LedgerBet): number | null {
  const p = closeFairP(bet);
  if (p === null || p <= 0 || p >= 1) return null;
  return decimalToAmerican(1 / p);
}

export function pnlOf(bet: LedgerBet): number | null {
  if (bet.result === null || bet.stake === null) return null;
  const d = americanToDecimal(bet.american);
  if (d === null) return null;
  return bet.result === 'W' ? bet.stake * (d - 1) : -bet.stake;
}

export interface ClvSummary {
  counted: number; // bets not marked "not placed"
  withClose: number;
  meanClv: number | null;
  /** 95% CI of mean CLV (normal approx), only with 10+ closes. */
  ci: [number, number] | null;
  beatClose: number; // count with CLV > 0
  staked: number;
  pnl: number;
  settled: number;
}

export function summarize(bets: LedgerBet[]): ClvSummary {
  const counted = bets.filter((b) => b.placed !== false);
  const clvs = counted.map(clvOf).filter((v): v is number => v !== null);
  const n = clvs.length;
  const mean = n > 0 ? clvs.reduce((a, v) => a + v, 0) / n : null;
  let ci: [number, number] | null = null;
  if (n >= 10 && mean !== null) {
    const sd = Math.sqrt(clvs.reduce((a, v) => a + (v - mean) ** 2, 0) / (n - 1));
    const half = (1.96 * sd) / Math.sqrt(n);
    ci = [mean - half, mean + half];
  }
  let staked = 0;
  let pnl = 0;
  let settled = 0;
  for (const b of counted) {
    const p = pnlOf(b);
    if (p === null) continue;
    settled += 1;
    staked += b.stake ?? 0;
    pnl += p;
  }
  return {
    counted: counted.length,
    withClose: n,
    meanClv: mean,
    ci,
    beatClose: clvs.filter((v) => v > 0).length,
    staked,
    pnl,
    settled,
  };
}

/* ------------------------ history parsing ------------------------ */

interface HistRow {
  createdAt: string;
  price: number;
  active: boolean;
}

function rowsFor(bookEntry: any, outcomeId: string): HistRow[] {
  const raw = bookEntry?.markets?.[MONEYLINE_MARKET]?.outcomes?.[outcomeId]?.players?.['0'];
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r: any) => r && typeof r.createdAt === 'string' && typeof r.price === 'number')
    .map((r: any) => ({ createdAt: r.createdAt, price: r.price, active: r.active !== false }));
}

/**
 * Last active price strictly before the scheduled start. OddsPapi rows carry
 * microsecond ISO stamps with offsets; Date parses them fine.
 */
export function closeFromRows(rows: HistRow[], startIso: string): { price: number; at: string } | null {
  const start = Date.parse(startIso);
  if (!Number.isFinite(start)) return null;
  let best: { price: number; at: string; t: number } | null = null;
  for (const r of rows) {
    const t = Date.parse(r.createdAt);
    if (!Number.isFinite(t) || t >= start || !r.active || !(r.price > 1)) continue;
    if (best === null || t >= best.t) best = { price: r.price, at: r.createdAt, t };
  }
  return best ? { price: best.price, at: best.at } : null;
}

/** The historical-odds payload may be the fixture object or a map keyed by fixture id. */
function bookmakersOf(json: any): Record<string, any> | null {
  if (json?.bookmakers && typeof json.bookmakers === 'object') return json.bookmakers;
  if (json && typeof json === 'object') {
    for (const v of Object.values(json)) {
      if ((v as any)?.bookmakers && typeof (v as any).bookmakers === 'object') return (v as any).bookmakers;
    }
  }
  return null;
}

/** Prefer the exact slug; fall back to a variant like "pinnacle+30". */
function bookEntry(books: Record<string, any>, slug: string): any {
  if (books[slug]) return books[slug];
  const k = Object.keys(books).find((x) => x.split('+')[0] === slug);
  return k ? books[k] : null;
}

/**
 * Build closing prices from one historical-odds payload (all outcomes of the
 * fixture for the requested books). Pure: tested without network.
 */
export function parseClose(json: any, startIso: string, betBook: string, side: Side): ClosePrices | null {
  const books = bookmakersOf(json);
  if (!books) return null;
  const pin = bookEntry(books, 'pinnacle');
  const ph = pin ? closeFromRows(rowsFor(pin, OUTCOME_HOME), startIso) : null;
  const pa = pin ? closeFromRows(rowsFor(pin, OUTCOME_AWAY), startIso) : null;
  const mine = betBook === 'pinnacle' ? pin : bookEntry(books, betBook);
  const ms = mine ? closeFromRows(rowsFor(mine, side === 'home' ? OUTCOME_HOME : OUTCOME_AWAY), startIso) : null;
  if (!ph && !pa && !ms) return null;
  const stamps = [ph?.at, pa?.at, ms?.at].filter((s): s is string => !!s).sort();
  return {
    pinHome: ph?.price ?? null,
    pinAway: pa?.price ?? null,
    bookSide: ms?.price ?? null,
    at: stamps.length ? stamps[stamps.length - 1] : null,
  };
}

/** Pick the fixture for a bet from a fixtures list: same two teams, start nearest the match date. */
export function matchFixture(fixtures: any[], bet: Pick<LedgerBet, 'homeTeam' | 'awayTeam' | 'matchDate' | 'commenceTime'>): any | null {
  const want = new Set([canon(bet.homeTeam), canon(bet.awayTeam)]);
  const target = Date.parse(bet.commenceTime ?? `${bet.matchDate}T12:00:00Z`);
  let best: any = null;
  let bestGap = Infinity;
  for (const f of fixtures) {
    if (typeof f?.participant1Name !== 'string' || typeof f?.participant2Name !== 'string') continue;
    const got = new Set([canon(f.participant1Name), canon(f.participant2Name)]);
    if (got.size !== 2 || [...want].some((t) => !got.has(t))) continue;
    const gap = Math.abs(Date.parse(f.startTime) - target);
    if (Number.isFinite(gap) && gap < bestGap) {
      best = f;
      bestGap = gap;
    }
  }
  return best;
}

function canon(name: string): string {
  const n = normalizeTeamName(name);
  return (mapOddsTeamName(n) ?? n).trim().toLowerCase();
}

/** The bet's side expressed in the fixture's participant order. */
function sideInFixture(bet: LedgerBet, f: any): Side {
  const p1 = canon(f.participant1Name);
  const homeIsP1 = p1 === canon(bet.homeTeam);
  if (homeIsP1) return bet.side;
  return bet.side === 'home' ? 'away' : 'home';
}

/* ----------------------------- network ----------------------------- */

class HttpError extends Error {
  constructor(public status: number, msg: string) {
    super(msg);
  }
}

async function getJson(url: string): Promise<any> {
  let r: Response;
  try {
    r = await fetch(url);
  } catch {
    throw new HttpError(0, 'Network error');
  }
  if (!r.ok) {
    let detail = '';
    try {
      const j = await r.json();
      detail = j?.error?.message ?? j?.message ?? j?.error ?? '';
    } catch {
      /* no body */
    }
    throw new HttpError(r.status, `HTTP ${r.status}${detail ? `: ${String(detail)}` : ''}`);
  }
  return r.json();
}

function shiftDate(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

/**
 * Find the fixture (if needed) and fetch the closing line for one bet.
 * Returns the updated bet; never throws (errors land in closeError).
 */
export async function fetchCloseForBet(apiKey: string, bet: LedgerBet, wait: () => Promise<void>): Promise<LedgerBet> {
  const k = encodeURIComponent(apiKey);
  let next: LedgerBet = { ...bet, closeError: null };
  try {
    if (!next.fixtureId || !next.commenceTime) {
      const url =
        `${ODDS_PAPI_BASE}/fixtures?apiKey=${k}&sportId=${LOL_SPORT_ID}` +
        `&from=${shiftDate(bet.matchDate, -1)}&to=${shiftDate(bet.matchDate, 1)}`;
      const list = await getJson(url);
      const f = matchFixture(Array.isArray(list) ? list : [], bet);
      if (!f) return { ...next, closeError: 'Match not found at OddsPapi' };
      next = { ...next, fixtureId: String(f.fixtureId), commenceTime: f.startTime ?? next.commenceTime };
      // Re-order the bet to the fixture's participant1/participant2 so later fetches line up.
      if (sideInFixture(bet, f) !== bet.side) {
        next = { ...next, homeTeam: bet.awayTeam, awayTeam: bet.homeTeam, side: bet.side === 'home' ? 'away' : 'home' };
      }
    }
    if (!next.commenceTime) return { ...next, closeError: 'No start time' };
    const books = bet.book === 'pinnacle' ? 'pinnacle' : `pinnacle,${bet.book}`;
    const hist = (b: string) =>
      `${ODDS_PAPI_BASE}/historical-odds?apiKey=${k}&fixtureId=${encodeURIComponent(next.fixtureId as string)}&bookmakers=${b}`;
    await wait();
    let json: any;
    try {
      json = await getJson(hist(books));
    } catch (e) {
      // A slug outside the plan can blank the batch: retry Pinnacle alone.
      if (books === 'pinnacle' || !(e instanceof HttpError) || e.status === 403) throw e;
      await wait();
      json = await getJson(hist('pinnacle'));
    }
    const close = parseClose(json, next.commenceTime, bet.book, next.side);
    if (!close) return { ...next, closeError: 'No pre-match prices in history' };
    return { ...next, close, closeError: close.pinHome && close.pinAway ? null : 'Pinnacle close missing' };
  } catch (e) {
    const s = e instanceof HttpError ? e.status : 0;
    const msg =
      s === 403
        ? 'Not settled yet (free plan reads finished matches only)'
        : s === 401
          ? 'OddsPapi key rejected'
          : s === 404
            ? 'No history for this match'
            : s === 429
              ? 'Rate limited, try again in a minute'
              : e instanceof Error
                ? e.message
                : 'Failed';
    return { ...next, closeError: msg };
  }
}

/**
 * Fetch closes for every bet that needs one and whose start has passed.
 * Sequential, one historical call per 5.5 s. onProgress gets (done, total).
 */
export async function fetchMissingCloses(
  apiKey: string,
  bets: LedgerBet[],
  onProgress: (done: number, total: number) => void,
): Promise<LedgerBet[]> {
  const now = Date.now();
  const todo = bets.filter(
    (b) =>
      b.placed !== false &&
      (b.close === null || b.close.pinHome === null || b.close.pinAway === null) &&
      Date.parse(b.commenceTime ?? `${b.matchDate}T23:59:59Z`) < now,
  );
  let last = 0;
  const wait = async () => {
    const gap = Date.now() - last;
    if (last && gap < HISTORY_COOLDOWN_MS) await sleep(HISTORY_COOLDOWN_MS - gap);
    last = Date.now();
  };
  const out = new Map(bets.map((b) => [b.id, b]));
  let done = 0;
  onProgress(0, todo.length);
  for (const b of todo) {
    out.set(b.id, await fetchCloseForBet(apiKey, b, wait));
    done += 1;
    onProgress(done, todo.length);
  }
  return bets.map((b) => out.get(b.id) as LedgerBet);
}

/* ------------------------------ storage ----------------------------- */

/**
 * Worlds 2026 approved bets from the handoff log (approved_bets.jsonl, 4
 * entries) plus the Nov 8 BLG alert whose placement is unconfirmed. Seeded once.
 */
export const WORLDS_2026_SEED: LedgerBet[] = [
  seed('w26-1024-t1-dk', '2026-10-24', 'T1', 'Dplus Kia', 'away', 'betrivers', 128, 8.85, null, 'W'),
  seed('w26-1025-hle-ig', '2026-10-25', 'Hanwha Life Esports', 'Invictus Gaming', 'away', 'bet365', 300, 2.8, null, 'W'),
  seed('w26-1025-g2-tes', '2026-10-25', 'G2 Esports', 'Top Esports', 'home', 'pinnacle', -115, 23.22, true, 'L'),
  seed('w26-1108-t1-blg', '2026-11-08', 'T1', 'Bilibili Gaming', 'away', 'draftkings', -120, 32, null, 'W'),
  seed('w26-1114-gen-blg', '2026-11-14', 'Gen.G', 'Bilibili Gaming', 'home', 'betrivers', -167, 17, true, 'L'),
];

function seed(
  id: string,
  date: string,
  home: string,
  away: string,
  side: Side,
  book: string,
  american: number,
  stake: number,
  placed: boolean | null,
  result: 'W' | 'L',
): LedgerBet {
  return {
    id,
    origin: 'worlds2026',
    placedAt: `${date}T00:00:00Z`,
    fixtureId: null,
    commenceTime: null,
    matchDate: date,
    homeTeam: home,
    awayTeam: away,
    side,
    team: side === 'home' ? home : away,
    book,
    american,
    stake,
    modelP: null,
    pinAtBet: null,
    placed,
    result,
    close: null,
    closeError: null,
  };
}

export async function loadLedger(): Promise<LedgerBet[]> {
  let bets: LedgerBet[] = [];
  let seeded = false;
  try {
    const raw = await AsyncStorage.getItem(LEDGER_KEY);
    if (raw) {
      const v = JSON.parse(raw);
      if (Array.isArray(v?.bets)) bets = v.bets;
      seeded = v?.seededWorlds2026 === true;
    }
  } catch {
    /* fall through to empty */
  }
  if (!seeded) {
    const have = new Set(bets.map((b) => b.id));
    bets = [...WORLDS_2026_SEED.filter((b) => !have.has(b.id)), ...bets];
    await saveLedger(bets);
  }
  return bets;
}

export async function saveLedger(bets: LedgerBet[]): Promise<void> {
  try {
    await AsyncStorage.setItem(LEDGER_KEY, JSON.stringify({ seededWorlds2026: true, bets }));
  } catch {
    /* storage unavailable: CLV is best-effort */
  }
}

export async function updateLedgerBet(id: string, patch: Partial<LedgerBet>): Promise<LedgerBet[]> {
  const bets = (await loadLedger()).map((b) => (b.id === id ? { ...b, ...patch } : b));
  await saveLedger(bets);
  return bets;
}

/** Called on APPROVE from a Bets slip. The OddsPapi id is kept when the event came from OddsPapi. */
export async function addApprovedBet(input: {
  eventId: string;
  commenceTime: string;
  homeTeam: string;
  awayTeam: string;
  side: Side;
  book: string;
  american: number;
  stake: number | null;
  modelP: number | null;
  pinAtBet: number | null;
}): Promise<void> {
  const bets = await loadLedger();
  const now = new Date().toISOString();
  const fixtureId = input.eventId.startsWith('oddspapi:') ? input.eventId.slice('oddspapi:'.length) : null;
  const start = input.commenceTime || null;
  bets.push({
    id: `app-${now}`,
    origin: 'app',
    placedAt: now,
    fixtureId,
    commenceTime: start,
    matchDate: (start ?? now).slice(0, 10),
    homeTeam: input.homeTeam,
    awayTeam: input.awayTeam,
    side: input.side,
    team: input.side === 'home' ? input.homeTeam : input.awayTeam,
    book: input.book,
    american: input.american,
    stake: input.stake,
    modelP: input.modelP,
    pinAtBet: input.pinAtBet,
    placed: true,
    result: null,
    close: null,
    closeError: null,
  });
  await saveLedger(bets);
}

/** CSV of the ledger, for the model repo's timing analysis. */
export function ledgerCsv(bets: LedgerBet[]): string {
  const head = [
    'id', 'placed_at', 'match_date', 'commence_time', 'fixture_id', 'home', 'away', 'team', 'book',
    'american', 'stake', 'model_p', 'placed', 'result', 'pin_close_home', 'pin_close_away',
    'book_close_side', 'fair_close_p', 'clv', 'pnl',
  ];
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return '';
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = bets.map((b) =>
    [
      b.id, b.placedAt, b.matchDate, b.commenceTime, b.fixtureId, b.homeTeam, b.awayTeam, b.team, b.book,
      b.american, b.stake, b.modelP, b.placed, b.result, b.close?.pinHome, b.close?.pinAway,
      b.close?.bookSide, closeFairP(b)?.toFixed(4), clvOf(b)?.toFixed(4), pnlOf(b)?.toFixed(2),
    ].map(cell).join(','),
  );
  return [head.join(','), ...lines].join('\n');
}
