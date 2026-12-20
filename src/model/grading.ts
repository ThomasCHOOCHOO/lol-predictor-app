import { canon, kindOf, marketOf, type LedgerBet } from './clv';
import { gw, loadSeriesState, mapTeamCode } from './live';
import type { SeriesState } from './seriesState';

/**
 * Automatic results for the bet ledger, from the free LoL Esports schedule
 * (the same API the Live tab uses, no quota). A completed match carries each
 * team's outcome ('win' / 'loss') and maps won.
 *
 *   Series bets: graded from the match outcome.
 *   Map bets:    the API has no per-map winner. Graded from the Live tab's
 *                saved series record when it watched that map, else when the
 *                final score decides it (a sweep, or the last map played).
 *                Otherwise left for you to tap Won / Lost, with a note.
 *
 * Only bets with no result are touched, so a manual tap always wins.
 */

export interface SchedTeam {
  name: string;
  code: string;
  outcome: 'win' | 'loss' | null;
  gameWins: number | null;
}

export interface SchedEvent {
  matchId: string;
  startTime: string;
  state: string;
  teams: [SchedTeam, SchedTeam];
  /** Series format from match.strategy (bestOf count), null when the feed has none. */
  bestOf: number | null;
}

export function toSchedEvent(e: any): SchedEvent | null {
  const ts: any[] = e?.match?.teams ?? [];
  if (ts.length < 2 || !e?.match?.id) return null;
  const t = (x: any): SchedTeam => ({
    name: String(x?.name ?? ''),
    code: String(x?.code ?? ''),
    outcome: x?.result?.outcome === 'win' || x?.result?.outcome === 'loss' ? x.result.outcome : null,
    gameWins: typeof x?.result?.gameWins === 'number' ? x.result.gameWins : null,
  });
  const n = e?.match?.strategy?.count;
  const bestOf = typeof n === 'number' && Number.isInteger(n) && n >= 1 ? n : null;
  return { matchId: String(e.match.id), startTime: String(e?.startTime ?? ''), state: String(e?.state ?? ''), teams: [t(ts[0]), t(ts[1])], bestOf };
}

/** Index (0/1) of the bet's team in the event, or -1. */
export function teamIndex(ev: SchedEvent, team: string): number {
  const want = canon(team);
  return ev.teams.findIndex((t) => {
    if (t.name && canon(t.name) === want) return true;
    const mapped = mapTeamCode(t.code);
    if (mapped && canon(mapped) === want) return true;
    return t.code !== '' && t.code.toLowerCase() === team.trim().toLowerCase();
  });
}

/** The event for a bet: exact match id if known, else both teams within 36 h of the start. */
export function findEvent(events: SchedEvent[], bet: LedgerBet): SchedEvent | null {
  if (bet.lolesportsMatchId) {
    const hit = events.find((e) => e.matchId === bet.lolesportsMatchId);
    if (hit) return hit;
  }
  const target = Date.parse(
    kindOf(bet) === 'live' ? bet.placedAt : bet.commenceTime ?? `${bet.matchDate}T12:00:00Z`,
  );
  let best: SchedEvent | null = null;
  let bestGap = 36 * 3_600_000;
  for (const e of events) {
    const a = teamIndex(e, bet.homeTeam);
    const b = teamIndex(e, bet.awayTeam);
    if (a < 0 || b < 0 || a === b) continue;
    const gap = Math.abs(Date.parse(e.startTime) - target);
    if (Number.isFinite(gap) && gap <= bestGap) {
      best = e;
      bestGap = gap;
    }
  }
  return best;
}

export interface Grade {
  result: 'W' | 'L' | null;
  note: string | null;
}

/**
 * Pure grading of one bet against its event (and the Live tab's series
 * record, for map bets). result null = not gradable yet; note says why.
 */
export function gradeBet(bet: LedgerBet, ev: SchedEvent | null, series: SeriesState | null = null): Grade {
  if (!ev) return { result: null, note: 'Match not found in the LoL Esports schedule' };
  const i = teamIndex(ev, bet.team);
  if (i < 0) return { result: null, note: `Team "${bet.team}" not matched in the schedule` };
  const me = ev.teams[i];
  const them = ev.teams[1 - i];
  if (ev.state !== 'completed' || me.outcome === null) return { result: null, note: 'Match not finished yet' };
  const wonSeries = me.outcome === 'win';
  if (marketOf(bet) === 'match') return { result: wonSeries ? 'W' : 'L', note: null };

  const n = bet.mapNumber ?? 0;
  if (n < 1) return { result: null, note: 'Map number missing, tap Won or Lost' };
  // 1. The Live tab watched the map: its record has the winner.
  if (series) {
    const rec = series.history.find((h) => h.gameNumber === n);
    if (rec) {
      const aIsMe = canon(series.teamA) === canon(bet.team);
      const bIsMe = canon(series.teamB) === canon(bet.team);
      if (aIsMe || bIsMe) return { result: rec.winnerA === aIsMe ? 'W' : 'L', note: null };
    }
  }
  // 2. The final score decides it.
  const mw = me.gameWins;
  const tw = them.gameWins;
  if (mw === null || tw === null) return { result: null, note: 'No map score in the feed, tap Won or Lost' };
  const played = mw + tw;
  if (n > played) return { result: null, note: `Map ${n} was not played (void at the book), mark Not placed` };
  if (Math.min(mw, tw) === 0 || n === played) return { result: wonSeries ? 'W' : 'L', note: null };
  return { result: null, note: `Map ${n} winner not in the feed (${mw}-${tw} series), tap Won or Lost` };
}

/** Bets with no result whose match should have started a while ago. */
export function needsResult(bets: LedgerBet[], now: number): LedgerBet[] {
  const H = 3_600_000;
  return bets.filter((b) => {
    if (b.placed === false || b.result !== null) return false;
    const t = Date.parse(kindOf(b) === 'live' ? b.placedAt : b.commenceTime ?? `${b.matchDate}T12:00:00Z`);
    return Number.isFinite(t) && t + 0.5 * H < now;
  });
}

/* ----------------------------- network ----------------------------- */

/**
 * Leagues to search. getSchedule with no leagueId returns only a few default
 * leagues (Worlds, LEC, LCP on 2026-12-09), so name them. Ids from getLeagues.
 */
export const SCHEDULE_LEAGUE_IDS = [
  '98767975604431411', // worlds
  '98767991325878492', // msi
  '113464388705111224', // first_stand
  '98767991310872058', // lck
  '98767991314006698', // lpl
  '98767991302996019', // lec
  '113476371197627891', // lcp
  '113470291645289904', // lta_n
  '113475181634818701', // lta_s
  '113475149040947852', // lta_cross
  '98767991299243165', // lcs
  '98767991332355509', // cblol
  '116096325848746167', // americas_cup
  '98767991335774713', // lck_challengers_league
  '100695891328981122', // emea_masters
  '98767991349978712', // ljl
  '104366947889790212', // pcs
  '107213827295848783', // vcs
].join(',');

/**
 * Schedule events across all leagues, paging back until the oldest bet's
 * date is covered (max 8 pages). Each page is one free call.
 */
export async function fetchScheduleBack(oldestMs: number, maxPages = 8): Promise<SchedEvent[]> {
  const out: SchedEvent[] = [];
  let token: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const j: any = await gw(`getSchedule?leagueId=${SCHEDULE_LEAGUE_IDS}${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`);
    const events: any[] = j?.data?.schedule?.events ?? [];
    let earliest = Infinity;
    for (const e of events) {
      const ev = toSchedEvent(e);
      if (ev) out.push(ev);
      const t = Date.parse(e?.startTime ?? '');
      if (Number.isFinite(t)) earliest = Math.min(earliest, t);
    }
    token = j?.data?.schedule?.pages?.older ?? null;
    if (!token || !events.length || earliest < oldestMs - 36 * 3_600_000) break;
  }
  return out;
}

/**
 * Upcoming schedule across all leagues: the default page (around now) plus
 * `newerPages` pages forward. Free, no quota. Used for each match's format.
 */
export async function fetchScheduleAhead(newerPages = 1): Promise<SchedEvent[]> {
  const out: SchedEvent[] = [];
  let token: string | null = null;
  for (let page = 0; page <= newerPages; page++) {
    const j: any = await gw(`getSchedule?leagueId=${SCHEDULE_LEAGUE_IDS}${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`);
    const events: any[] = j?.data?.schedule?.events ?? [];
    for (const e of events) {
      const ev = toSchedEvent(e);
      if (ev) out.push(ev);
    }
    token = j?.data?.schedule?.pages?.newer ?? null;
    if (!token || !events.length) break;
  }
  return out;
}

/**
 * Best-of for an odds fixture: the schedule event with both teams whose start
 * is closest to the fixture's (within 12 h). null = not found, caller falls back.
 */
export function seriesFormatFor(events: SchedEvent[], homeTeam: string, awayTeam: string, commenceTime: string): number | null {
  const target = Date.parse(commenceTime);
  if (!Number.isFinite(target)) return null;
  let best: SchedEvent | null = null;
  let bestGap = 12 * 3_600_000;
  for (const e of events) {
    const a = teamIndex(e, homeTeam);
    const b = teamIndex(e, awayTeam);
    if (a < 0 || b < 0 || a === b) continue;
    const gap = Math.abs(Date.parse(e.startTime) - target);
    if (Number.isFinite(gap) && gap <= bestGap) {
      best = e;
      bestGap = gap;
    }
  }
  return best?.bestOf ?? null;
}

/**
 * Grade every ungraded bet that should be finished. Never throws: a feed
 * failure leaves bets as they were. Returns the new ledger and how many
 * were graded.
 */
export async function gradeResults(bets: LedgerBet[], now = Date.now()): Promise<{ bets: LedgerBet[]; graded: number; error: string | null }> {
  const todo = needsResult(bets, now);
  if (!todo.length) return { bets, graded: 0, error: null };
  const oldest = Math.min(
    ...todo.map((b) => Date.parse(kindOf(b) === 'live' ? b.placedAt : b.commenceTime ?? `${b.matchDate}T00:00:00Z`)),
  );
  let events: SchedEvent[];
  try {
    events = await fetchScheduleBack(oldest);
  } catch {
    return { bets, graded: 0, error: 'Could not reach the LoL Esports schedule' };
  }
  const byId = new Map<string, LedgerBet>();
  let graded = 0;
  for (const b of todo) {
    const ev = findEvent(events, b);
    const series = marketOf(b) === 'map' && ev ? await loadSeriesState(ev.matchId) : null;
    const g = gradeBet(b, ev, series);
    if (g.result) graded += 1;
    byId.set(b.id, {
      ...b,
      result: g.result,
      resultSource: g.result ? 'auto' : b.resultSource ?? null,
      gradeNote: g.note,
      lolesportsMatchId: b.lolesportsMatchId ?? ev?.matchId ?? null,
    });
  }
  return { bets: bets.map((b) => byId.get(b.id) ?? b), graded, error: null };
}
