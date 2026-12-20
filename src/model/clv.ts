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
  /* ---- added for auto grading (optional: older ledger rows lack them) ---- */
  /** 'pre' = before the match (default), 'live' = in-play. */
  kind?: BetKind;
  /** 'match' = series winner (default), 'map' = one map's winner. */
  market?: BetMarket;
  /** Map number for map bets. */
  mapNumber?: number | null;
  /** Game clock when a live bet was logged. */
  gameMinute?: number | null;
  /** lolesports match id, when known (live bets), so the result is found exactly. */
  lolesportsMatchId?: string | null;
  /** Where the result came from: the LoL Esports feed, or your tap. */
  resultSource?: 'auto' | 'manual' | null;
  /** Why a result could not be graded automatically. */
  gradeNote?: string | null;
  /* ---- slip-price check (roadmap item 2, Dec 2026): can alerts actually be filled? ---- */
  /** The price the app showed when you approved (american is replaced by the slip price). */
  alertedAmerican?: number | null;
  /** The price on the book's bet slip, as you entered it. null = not entered yet. */
  slipAmerican?: number | null;
  /** 'gone' = the book no longer offered the bet. */
  slipStatus?: 'ok' | 'gone' | null;
}

export type BetKind = 'pre' | 'live';
export type BetMarket = 'match' | 'map';

export const kindOf = (b: LedgerBet): BetKind => b.kind ?? 'pre';
export const marketOf = (b: LedgerBet): BetMarket => b.market ?? 'match';

/**
 * Live bets have no pre-match close. They are graded against Pinnacle's
 * no-vig price on the same market this many minutes after the bet: if the
 * sharp price moved your way, the bet was good whatever the result.
 */
export const LIVE_CLV_LAG_MIN = 5;

/** OddsPapi market ids: 181 = series moneyline, 1847/1849/1851/1853/1855 = map 1..5 winner. */
export function marketIdFor(b: Pick<LedgerBet, 'market' | 'mapNumber'>): string {
  if ((b.market ?? 'match') === 'map' && b.mapNumber && b.mapNumber >= 1 && b.mapNumber <= 5) return String(1845 + 2 * b.mapNumber);
  return MONEYLINE_MARKET;
}

/** The moment a bet is graded against: scheduled start (pre-game) or bet time + lag (live). */
export function benchmarkTime(b: LedgerBet): string | null {
  if (kindOf(b) === 'live') {
    const t = Date.parse(b.placedAt);
    return Number.isFinite(t) ? new Date(t + LIVE_CLV_LAG_MIN * 60_000).toISOString() : null;
  }
  return b.commenceTime;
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

/** Model edge when you bet: model p x decimal - 1 (null without a model p). */
export function edgeAtBet(bet: LedgerBet): number | null {
  const d = americanToDecimal(bet.american);
  if (bet.modelP === null || d === null) return null;
  return bet.modelP * d - 1;
}

/** Hours between bet and scheduled start, pre-game app bets only. */
export function hoursBeforeStart(bet: LedgerBet): number | null {
  if (kindOf(bet) === 'live' || bet.origin !== 'app' || !bet.commenceTime) return null;
  const h = (Date.parse(bet.commenceTime) - Date.parse(bet.placedAt)) / 3_600_000;
  return Number.isFinite(h) ? h : null;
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

/**
 * Outcome ids of a market: in 181 they are 181 (participant1) and 182
 * (participant2). Map markets are assumed to follow the same id, id+1
 * pattern; if not, fall back to the two outcome keys in numeric order.
 */
function outcomeIds(bookEntry: any, marketId: string): [string, string] {
  const outs = bookEntry?.markets?.[marketId]?.outcomes;
  const a = marketId;
  const b = String(Number(marketId) + 1);
  if (!outs || (outs[a] && outs[b])) return [a, b];
  const keys = Object.keys(outs).sort((x, y) => Number(x) - Number(y));
  return keys.length >= 2 ? [keys[0], keys[1]] : [a, b];
}

function rowsFor(bookEntry: any, outcomeId: string, marketId: string = MONEYLINE_MARKET): HistRow[] {
  const raw = bookEntry?.markets?.[marketId]?.outcomes?.[outcomeId]?.players?.['0'];
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((r: any) => r && typeof r.createdAt === 'string' && typeof r.price === 'number')
    .map((r: any) => ({ createdAt: r.createdAt, price: r.price, active: r.active !== false }));
}

/**
 * Last active price strictly before the scheduled start. OddsPapi rows carry
 * microsecond ISO stamps with offsets; Date parses them fine.
 */
export function closeFromRows(rows: HistRow[], startIso: string, inclusive = false): { price: number; at: string } | null {
  const start = Date.parse(startIso);
  if (!Number.isFinite(start)) return null;
  let best: { price: number; at: string; t: number } | null = null;
  for (const r of rows) {
    const t = Date.parse(r.createdAt);
    if (!Number.isFinite(t) || (inclusive ? t > start : t >= start) || !r.active || !(r.price > 1)) continue;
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
export function parseClose(
  json: any,
  startIso: string,
  betBook: string,
  side: Side,
  marketId: string = MONEYLINE_MARKET,
  inclusive = false,
): ClosePrices | null {
  const books = bookmakersOf(json);
  if (!books) return null;
  const pin = bookEntry(books, 'pinnacle');
  const at = (entry: any, which: 0 | 1) => {
    if (!entry) return null;
    const ids = marketId === MONEYLINE_MARKET ? [OUTCOME_HOME, OUTCOME_AWAY] : outcomeIds(entry, marketId);
    return closeFromRows(rowsFor(entry, ids[which], marketId), startIso, inclusive);
  };
  const ph = at(pin, 0);
  const pa = at(pin, 1);
  const mine = betBook === 'pinnacle' ? pin : bookEntry(books, betBook);
  const ms = at(mine, side === 'home' ? 0 : 1);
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

/** Comparable team key: OddsPapi / lolesports / model names all map to the model's name. */
export function canon(name: string): string {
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
export async function fetchCloseForBet(
  apiKey: string,
  bet: LedgerBet,
  wait: () => Promise<void>,
  cache?: Map<string, any>,
): Promise<LedgerBet> {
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
    const live = kindOf(next) === 'live';
    if (!next.commenceTime && !live) return { ...next, closeError: 'No start time' };
    const benchAt = benchmarkTime(next);
    if (!benchAt) return { ...next, closeError: 'No bet time' };
    const books = bet.book === 'pinnacle' ? 'pinnacle' : `pinnacle,${bet.book}`;
    const hist = (b: string) =>
      `${ODDS_PAPI_BASE}/historical-odds?apiKey=${k}&fixtureId=${encodeURIComponent(next.fixtureId as string)}&bookmakers=${b}`;
    const get = async (b: string) => {
      const key = `${next.fixtureId}|${b}`;
      if (cache?.has(key)) return cache.get(key);
      await wait();
      const j = await getJson(hist(b));
      cache?.set(key, j);
      return j;
    };
    let json: any;
    try {
      json = await get(books);
    } catch (e) {
      // A slug outside the plan can blank the batch: retry Pinnacle alone.
      if (books === 'pinnacle' || !(e instanceof HttpError) || e.status === 403) throw e;
      json = await get('pinnacle');
    }
    const close = parseClose(json, benchAt, bet.book, next.side, marketIdFor(next), live);
    if (!close) return { ...next, closeError: live ? 'No in-play prices in history for this market' : 'No pre-match prices in history' };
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
 * Bets still missing a full Pinnacle benchmark whose match should be over
 * (the free plan only serves finished fixtures): pre-game bets once the
 * start has passed and the result is in or 4 h have gone by; live bets once
 * graded or 3 h after the bet.
 */
export function needsClose(bets: LedgerBet[], now: number): LedgerBet[] {
  const H = 3_600_000;
  return bets.filter((b) => {
    if (b.placed === false) return false;
    if (b.close && b.close.pinHome !== null && b.close.pinAway !== null) return false;
    if (kindOf(b) === 'live') return b.result !== null || Date.parse(b.placedAt) + 3 * H < now;
    const start = Date.parse(b.commenceTime ?? `${b.matchDate}T23:59:59Z`);
    return start < now && (b.result !== null || start + 4 * H < now);
  });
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
  const todo = needsClose(bets, Date.now());
  let last = 0;
  const wait = async () => {
    const gap = Date.now() - last;
    if (last && gap < HISTORY_COOLDOWN_MS) await sleep(HISTORY_COOLDOWN_MS - gap);
    last = Date.now();
  };
  const out = new Map(bets.map((b) => [b.id, b]));
  // Bets on the same match share one history call (OddsPapi free quota is small).
  const cache = new Map<string, any>();
  let done = 0;
  onProgress(0, todo.length);
  for (const b of todo) {
    out.set(b.id, await fetchCloseForBet(apiKey, b, wait, cache));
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

/**
 * An open app bet for the same match, side and book: still counted as placed
 * (or not yet confirmed) and not graded. Approving the same pick again (a
 * second tap, or the alert link opened twice) returns this one instead of
 * logging a second bet and taking the stake off the balance twice. A bet
 * marked "Not placed" doesn't count, so the pick can be approved again.
 */
export function findOpenDuplicate(
  bets: LedgerBet[],
  input: { eventId: string; commenceTime: string; homeTeam: string; awayTeam: string; side: Side; book: string },
): LedgerBet | null {
  const fixtureId = input.eventId.startsWith('oddspapi:') ? input.eventId.slice('oddspapi:'.length) : null;
  const start = input.commenceTime || null;
  return (
    bets.find((b) => {
      if (b.origin !== 'app' || b.placed === false || b.result !== null) return false;
      if (b.side !== input.side || b.book !== input.book) return false;
      if (fixtureId && b.fixtureId) return b.fixtureId === fixtureId;
      return b.homeTeam === input.homeTeam && b.awayTeam === input.awayTeam && (b.commenceTime ?? null) === start;
    }) ?? null
  );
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
}): Promise<string> {
  const bets = await loadLedger();
  const dup = findOpenDuplicate(bets, input);
  if (dup) return dup.id;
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
    alertedAmerican: input.american,
    slipAmerican: null,
    slipStatus: null,
  });
  await saveLedger(bets);
  return `app-${now}`;
}

/** A slip counts as fillable when the book still offered the bet at no worse
 * than 0.02 decimal below the price the app showed. */
export const SLIP_TOLERANCE = 0.02;
export const SLIP_TARGET = 0.7;

export function isFillable(b: Pick<LedgerBet, 'alertedAmerican' | 'slipAmerican' | 'slipStatus'>): boolean | null {
  if (b.slipStatus === 'gone') return false;
  if (b.slipStatus !== 'ok' || b.slipAmerican == null || b.alertedAmerican == null) return null;
  const got = americanToDecimal(b.slipAmerican);
  const want = americanToDecimal(b.alertedAmerican);
  if (got === null || want === null) return null;
  return got >= want - SLIP_TOLERANCE - 1e-9;
}

export function slipSummary(bets: LedgerBet[]): { checked: number; fillable: number; rate: number | null } {
  const v = bets.map(isFillable).filter((x): x is boolean => x !== null);
  const fillable = v.filter(Boolean).length;
  return { checked: v.length, fillable, rate: v.length ? fillable / v.length : null };
}

/** Record what the slip showed. slipAmerican null = the bet was gone (not placed).
 * The bet's price becomes the slip price, so CLV and P/L use what you really got. */
export async function recordSlip(id: string, slipAmerican: number | null): Promise<LedgerBet[]> {
  const bets = await loadLedger();
  const b = bets.find((x) => x.id === id);
  if (!b) return bets;
  const alerted = b.alertedAmerican ?? b.american;
  const patch: Partial<LedgerBet> =
    slipAmerican === null
      ? { alertedAmerican: alerted, slipAmerican: null, slipStatus: 'gone', placed: false }
      : { alertedAmerican: alerted, slipAmerican, slipStatus: 'ok', american: slipAmerican };
  return updateLedgerBet(id, patch);
}

/** Log an in-play bet from the Live tab. Graded against Pinnacle 5 min later and by the feed's result. */
export async function addLiveBet(input: {
  lolesportsMatchId: string;
  homeTeam: string;
  awayTeam: string;
  side: Side;
  market: BetMarket;
  mapNumber: number | null;
  gameMinute: number | null;
  book: string;
  american: number;
  stake: number | null;
  modelP: number | null;
}): Promise<LedgerBet[]> {
  const bets = await loadLedger();
  const now = new Date().toISOString();
  bets.push({
    id: `live-${now}`,
    origin: 'app',
    placedAt: now,
    fixtureId: null,
    commenceTime: null,
    matchDate: now.slice(0, 10),
    homeTeam: input.homeTeam,
    awayTeam: input.awayTeam,
    side: input.side,
    team: input.side === 'home' ? input.homeTeam : input.awayTeam,
    book: input.book,
    american: input.american,
    stake: input.stake,
    modelP: input.modelP,
    pinAtBet: null,
    placed: true,
    result: null,
    close: null,
    closeError: null,
    kind: 'live',
    market: input.market,
    mapNumber: input.mapNumber,
    gameMinute: input.gameMinute,
    lolesportsMatchId: input.lolesportsMatchId,
    resultSource: null,
    gradeNote: null,
  });
  await saveLedger(bets);
  return bets;
}

/** CSV of the ledger, for the model repo's timing analysis. */
export function ledgerCsv(bets: LedgerBet[]): string {
  const head = [
    'id', 'placed_at', 'match_date', 'commence_time', 'fixture_id', 'home', 'away', 'team', 'book',
    'american', 'stake', 'model_p', 'placed', 'result', 'pin_close_home', 'pin_close_away',
    'book_close_side', 'fair_close_p', 'clv', 'pnl', 'kind', 'market', 'map', 'game_minute',
    'hours_before_start', 'edge_at_bet', 'result_source',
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
      kindOf(b), marketOf(b), b.mapNumber, b.gameMinute?.toFixed(1), hoursBeforeStart(b)?.toFixed(2),
      edgeAtBet(b)?.toFixed(4), b.resultSource,
    ].map(cell).join(','),
  );
  return [head.join(','), ...lines].join('\n');
}
