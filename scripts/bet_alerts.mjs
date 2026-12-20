/** Phone alerts for value bets.
 *
 *  Runs on a schedule (.github/workflows/bet-alerts.yml). Prices upcoming LoL
 *  fixtures with OddsPapi, applies the app's own alert rule (src/model/betBoard.ts,
 *  same code the Bets tab runs) and pushes each new BET to Thomas's phone via
 *  ntfy. The push opens the app's bet sheet for that pick; Approve there logs
 *  CLV and opens the book. Nothing here ever logs in to a book or places a bet.
 *
 *  Quota: OddsPapi free is ~250 requests/month, shared with the app's Refresh.
 *  The checker keeps its own monthly budget (ALERT_BUDGET, default 150) and
 *  spreads it evenly over the days left in the month:
 *    - fixtures list: 1 request, at most once per FIXTURE_REFRESH_HOURS (24)
 *    - odds: 1 request per fixture, once when it is 1-6 h from start
 *      (PRICE_LEAD_MIN_HOURS / PRICE_LEAD_MAX_HOURS), plus up to two retries
 *      2 h apart if Pinnacle or the funded books had no price yet. Since
 *      2026-12-10 a bet is a funded book beating Pinnacle's no-vig price
 *      (betBoard.ts); Pinnacle's first quote is a median 19 h before start
 *      and only ~35% of 2026 series had one at T-24h, vs ~92% at T-6h
 *      (lol-worlds-model reports/pinnacle_edge_test.md).
 *  An hourly run with nothing due makes zero requests.
 *
 *  Usage:
 *    node scripts/bet_alerts.mjs            normal run
 *    node scripts/bet_alerts.mjs --test     send one sample push (no OddsPapi call)
 *    node scripts/bet_alerts.mjs --dry-run  print pushes instead of sending
 *    --mock <fixtures.json> <odds.json>     use local payloads instead of OddsPapi
 *  Env: ODDSPAPI_KEY, NTFY_TOPIC (required to send), NTFY_SERVER (https://ntfy.sh),
 *       ALERT_BUDGET (150), BANKROLL (100), BALANCES (repo SECRET, JSON like {"bet365":100}),
 *       ALERT_BOOKS (bet365,betway,betrivers; used only when BALANCES is not set),
 *       CALIBRATION (standard), BEST_OF (3, fallback when the LoL Esports schedule has no format),
 *       APP_URL, STATE_FILE (.alert-state/state.json)
 */
import { execSync } from 'child_process';
import { createRequire } from 'module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = dirname(here);
const args = process.argv.slice(2);
const TEST = args.includes('--test');
const DRY = args.includes('--dry-run');
const mockIdx = args.indexOf('--mock');
const MOCK = mockIdx >= 0 ? { fixtures: args[mockIdx + 1], odds: args[mockIdx + 2] } : null;

const env = (k, d) => (process.env[k] && process.env[k].trim()) || d;
const CFG = {
  key: env('ODDSPAPI_KEY', ''),
  topic: env('NTFY_TOPIC', ''),
  ntfy: env('NTFY_SERVER', 'https://ntfy.sh').replace(/\/$/, ''),
  budget: parseInt(env('ALERT_BUDGET', '150'), 10),
  bankroll: parseFloat(env('BANKROLL', '100')),
  // $ at each book: alerts only pick books above $0 and cap the stake at the balance.
  // Pinnacle at $0 is still the fair-price reference (agreement check, CLV).
  // A repo SECRET (masked in the public run logs), never a default in this public
  // repo. Not set = flat BANKROLL sizing at ALERT_BOOKS.
  balances: env('BALANCES', '') ? JSON.parse(env('BALANCES', '{}')) : undefined,
  alertBooks: env('ALERT_BOOKS', 'bet365,betway,betrivers').split(',').map((x) => x.trim()).filter(Boolean),
  calibration: env('CALIBRATION', 'standard'),
  bestOf: parseInt(env('BEST_OF', '3'), 10),
  appUrl: env('APP_URL', 'https://thomaschoochoo.github.io/lol-predictor-app/'),
  stateFile: env('STATE_FILE', join(appDir, '.alert-state/state.json')),
};
CFG.books = CFG.balances ? Object.entries(CFG.balances).filter(([, v]) => v > 0).map(([k]) => k) : CFG.alertBooks;
if (!CFG.balances) console.log(`BALANCES secret not set: stakes use the flat $${CFG.bankroll} bankroll at ${CFG.books.join(', ')}`);
// New names (not LEAD_*): repo vars set for the old 24-48 h window must not carry over.
const LEAD_MIN_H = parseFloat(env('PRICE_LEAD_MIN_HOURS', '1')); // price once inside this window
const LEAD_MAX_H = parseFloat(env('PRICE_LEAD_MAX_HOURS', '6'));
const RETRY_AFTER_H = 2; // another look when Pinnacle or the books had no price yet
const MAX_TRIES = 3;
const FIXTURE_REFRESH_H = parseFloat(env('FIXTURE_REFRESH_HOURS', '24'));
// Tournaments where, in 2026, under 40% of fixtures had both a Pinnacle price
// and a funded-book price (research/oddspapi, model repo reports/pinnacle_edge_test.md
// section 5). No Pinnacle or no funded book = no bet, so pricing them wastes
// the OddsPapi budget. Override with SKIP_TOURNAMENTS (JSON list, [] = none).
// Matched case-insensitively as a substring of the fixture's tournamentName.
export const DEFAULT_SKIP_TOURNAMENTS = [
  'NLC', 'Arabian League', 'LJL', 'HLL', 'LRN', 'LRS', 'Esport Balkan League', 'Finnish Pro League',
  'Streamers Clash', 'VCS', 'PCS', 'LPLOL', 'Hitpoint Masters', 'LIT',
];
const SKIP_TOURNAMENTS = JSON.parse(env('SKIP_TOURNAMENTS', JSON.stringify(DEFAULT_SKIP_TOURNAMENTS)));
export function skipTournament(name, list = SKIP_TOURNAMENTS) {
  const n = String(name ?? '').toLowerCase();
  if (!n) return false;
  return list.some((t) => {
    const k = String(t).toLowerCase();
    // short codes (LIT, LRN, ...) must match a whole word, not part of another name
    return k.length <= 5 ? new RegExp(`(^|[^a-z])${k.replace(/[^a-z0-9]/g, '')}([^a-z]|$)`).test(n) : n.includes(k);
  });
}
const RESEND_DECIMAL_GAIN = 0.05; // re-alert the same pick only if the price got this much better
const API = 'https://api.oddspapi.io/v4';
const H = 3600e3;

/* ---------- compile the app's model code (same as npm run parity) ---------- */
const buildDir = join(tmpdir(), 'bet_alerts_build');
execSync(`npx tsc -p scripts/tsconfig.parity.json --outDir "${buildDir}"`, { cwd: appDir, stdio: 'pipe' }).toString();
// odds.ts imports react-native / expo-secure-store for key storage; Node only needs stubs.
for (const [name, body] of [
  ['react-native', "module.exports = { Platform: { OS: 'node' } };"],
  ['expo-secure-store', 'module.exports = {};'],
  ['@react-native-async-storage/async-storage', 'module.exports = { default: {} };'],
]) {
  const d = join(buildDir, 'node_modules', name);
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, 'index.js'), body);
}
const require = createRequire(import.meta.url);
const { parseOddsPapiEvent } = require(join(buildDir, 'model/oddspapi.js'));
const { buildBetRow, fmtAmerican } = require(join(buildDir, 'model/betBoard.js'));
const { resolveBetLink } = require(join(buildDir, 'model/betLinks.js'));
const { encodeAlert } = require(join(buildDir, 'model/alertLink.js'));
const { fetchScheduleAhead, seriesFormatFor } = require(join(buildDir, 'model/grading.js'));

/* ---------- state (kept between runs by actions/cache) ---------- */
function loadState() {
  try {
    return JSON.parse(readFileSync(CFG.stateFile, 'utf8'));
  } catch {
    return {};
  }
}
function saveState(s) {
  mkdirSync(dirname(CFG.stateFile), { recursive: true });
  writeFileSync(CFG.stateFile, JSON.stringify(s, null, 1));
}
const torontoDate = (t) => new Date(t).toLocaleDateString('en-CA', { timeZone: 'America/Toronto' });
const monthOf = (t) => torontoDate(t).slice(0, 7);

function daysLeftInMonth(t) {
  const [y, m, d] = torontoDate(t).split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate() - d + 1;
}

/** Requests this run may spend: an even share of what was left at the start of today. */
export function allowanceToday(state, now, budget) {
  const left = Math.max(0, budget - (state.used ?? 0));
  const spentToday = state.today === torontoDate(now) ? state.usedToday ?? 0 : 0;
  const share = Math.ceil((left + spentToday) / daysLeftInMonth(now));
  return Math.min(left, Math.max(0, share - spentToday));
}

/* ---------- OddsPapi ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let lastCall = 0;
async function papi(path, state) {
  if (MOCK) throw new Error('papi called in mock mode');
  const wait = 1100 - (Date.now() - lastCall);
  if (wait > 0) await sleep(wait);
  lastCall = Date.now();
  state.used = (state.used ?? 0) + 1;
  state.usedToday = (state.usedToday ?? 0) + 1;
  const r = await fetch(`${API}${path}${path.includes('?') ? '&' : '?'}apiKey=${encodeURIComponent(CFG.key)}`);
  if (r.status === 429) throw Object.assign(new Error('OddsPapi quota or rate limit hit (429)'), { quota: true });
  if (r.status === 401 || r.status === 403) throw Object.assign(new Error(`OddsPapi key rejected (${r.status})`), { quota: true });
  if (!r.ok) {
    const body = (await r.text().catch(() => '')).slice(0, 300);
    // OddsPapi answers 404 when a window has no fixtures (offseason): that is "none", not an error.
    if (r.status === 404 && path.startsWith('/fixtures')) {
      console.log(`OddsPapi: no fixtures in window (404: ${body})`);
      return [];
    }
    throw new Error(`OddsPapi HTTP ${r.status} on ${path.split('?')[0]}: ${body}`);
  }
  return r.json();
}

/* ---------- ntfy ---------- */
async function push(msg) {
  const body = { topic: CFG.topic, ...msg };
  if (DRY || !CFG.topic) {
    console.log(`[${DRY ? 'dry-run' : 'no NTFY_TOPIC'}] push:`, JSON.stringify(body, null, 1));
    return;
  }
  const r = await fetch(CFG.ntfy + '/', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  const text = await r.text();
  if (!r.ok) throw new Error(`ntfy HTTP ${r.status}: ${text}`);
  let id = '';
  try {
    id = JSON.parse(text).id ?? '';
  } catch {
    /* plain-text reply */
  }
  // Topic is a secret: log only its shape, so a typo vs the phone's subscription is visible.
  const t = CFG.topic;
  console.log(`pushed: ${msg.title} (id ${id}, server ${CFG.ntfy}, topic ${t.slice(0, 8)}... ${t.length} chars)`);
}

const fmtMoney = (v) => `$${Math.round(v)}`;
const fmtPct = (v) => `${(v * 100).toFixed(0)}%`;
const fmtWhen = (iso) =>
  new Date(iso).toLocaleString('en-US', { timeZone: 'America/Toronto', weekday: 'short', hour: 'numeric', minute: '2-digit' });

export function alertMessage(row, bestOf, assumed = true) {
  const b = row.bet;
  const e = row.event;
  const link = resolveBetLink(b.book.key, b.book, b.side);
  const appLink = `${CFG.appUrl}?alert=${encodeAlert({ side: b.side, bestOf, event: e }, [b.book.key])}`;
  const lines = [
    `Stake ${fmtMoney(b.stake)} (${b.kellyLabel}, ${b.balance ? `${fmtPct(b.stake / b.balance)} of your ${b.book.title} money` : `on a flat ${fmtMoney(CFG.bankroll)} bankroll`}) · Pinnacle fair ${fmtPct(b.p)} · edge +${fmtPct(b.roi)} vs Pinnacle`,
    `${e.homeTeam} vs ${e.awayTeam} · ${fmtWhen(e.commenceTime)} Toronto · Bo${bestOf}${assumed ? ' assumed' : ''}`,
  ];
  if (b.cappedAt !== null) lines.push(`Capped at your ${b.book.title} balance`);
  if (b.alternatives?.length) lines.push(`Also: ${b.alternatives.map((a) => `${a.book} ${fmtAmerican(a.american)} $${a.stake}`).join(' · ')}`);
  lines.push('Tap for the exact stake on your tracked balance.');
  if (b.pinnacleNote) lines.push(b.pinnacleNote);
  if (row.modelNote) lines.push(row.modelNote);
  lines.push('Check the price at the book before you confirm.');
  const actions = [{ action: 'view', label: 'Approve in app', url: appLink, clear: true }];
  if (link) actions.push({ action: 'view', label: `Open ${b.book.title}`, url: link.url });
  return {
    title: `Bet ${b.team} ${fmtAmerican(b.american)} at ${b.book.title}`,
    message: lines.join('\n'),
    tags: ['moneybag'],
    priority: 4,
    click: appLink,
    actions,
  };
}

/* ---------- test push ---------- */
function testRow() {
  const start = new Date(Date.now() + 5 * H).toISOString();
  const event = {
    id: 'test:sample',
    commenceTime: start,
    homeTeam: 'T1',
    awayTeam: 'Gen.G',
    bookmakers: [
      { key: 'pinnacle', title: 'Pinnacle', home: 2.6, away: 1.55, lastUpdate: new Date().toISOString(), source: 'oddspapi' },
      { key: 'bet365', title: 'Bet365', home: 2.55, away: 1.57, lastUpdate: new Date().toISOString(), source: 'oddspapi' },
    ],
  };
  return buildBetRow(event, { myBooks: new Set(CFG.books), bestOf: 3, bankroll: CFG.bankroll, calibration: CFG.calibration, now: Date.now(), balances: CFG.balances });
}

/* ---------- main ---------- */
async function main() {
  if (TEST) {
    const row = testRow();
    const side = row.bet ?? row.home ?? row.away;
    const r = row.bet ? row : { ...row, bet: { ...side, stake: side.stake || 1, kellyLabel: side.kellyLabel } };
    const m = alertMessage(r, 3);
    await push({ ...m, title: `TEST ${m.title}`, message: `Sample alert, not a real price. Tap to check the app opens the bet sheet, then Skip.\n${m.message}` });
    return;
  }
  if (!CFG.key && !MOCK) {
    console.log('ODDSPAPI_KEY not set: nothing to check. Add it under Settings > Secrets and variables > Actions.');
    return;
  }
  const now = Date.now();
  const state = loadState();
  if (state.month !== monthOf(now)) Object.assign(state, { month: monthOf(now), used: 0, budgetWarned: false, quotaWarnedAt: null });
  if (state.today !== torontoDate(now)) Object.assign(state, { today: torontoDate(now), usedToday: 0 });
  state.fixtures ??= {};
  state.sent ??= {};
  let allowance = allowanceToday(state, now, CFG.budget);
  console.log(`budget ${CFG.budget}/mo, used ${state.used}, today ${state.usedToday}, may spend ${allowance} more today`);

  try {
    // 1. fixtures list, at most once a day
    if (MOCK || !state.fixturesAt || now - state.fixturesAt > FIXTURE_REFRESH_H * H) {
      if (MOCK || allowance > 0) {
        const from = new Date(now).toISOString().slice(0, 10);
        const to = new Date(now + 3 * 24 * H).toISOString().slice(0, 10);
        const list = MOCK
          ? JSON.parse(readFileSync(MOCK.fixtures, 'utf8'))
          : await papi(`/fixtures?sportId=18&from=${from}&to=${to}&hasOdds=true`, state);
        if (!MOCK) allowance -= 1;
        state.fixturesAt = now;
        for (const f of Array.isArray(list) ? list : []) {
          if (!f?.fixtureId || !f.startTime) continue;
          const id = String(f.fixtureId);
          state.fixtures[id] = { ...(state.fixtures[id] ?? {}), f };
        }
        console.log(`fixtures: ${Object.keys(state.fixtures).length} tracked`);
      }
    }
    // drop finished fixtures
    for (const [id, x] of Object.entries(state.fixtures)) if (Date.parse(x.f.startTime) < now - 6 * H) delete state.fixtures[id];

    // 2. price fixtures due inside the window, soonest first
    const due = Object.entries(state.fixtures)
      .filter(([, x]) => {
        if (skipTournament(x.f.tournamentName)) return false;
        const lead = (Date.parse(x.f.startTime) - now) / H;
        if (lead < LEAD_MIN_H || lead > LEAD_MAX_H) return false;
        if (!x.pricedAt) return true;
        return x.noPrices && (x.tries ?? 0) < MAX_TRIES && now - x.pricedAt > RETRY_AFTER_H * H;
      })
      .sort((a, b) => Date.parse(a[1].f.startTime) - Date.parse(b[1].f.startTime));
    console.log(`due now: ${due.length}`);
    // Series format from the free LoL Esports schedule (no OddsPapi quota).
    let sched = [];
    if (due.length && !MOCK) {
      try {
        sched = await fetchScheduleAhead(1);
      } catch (err) {
        console.log(`schedule unavailable (${String(err?.message ?? err)}): Bo${CFG.bestOf} assumed`);
      }
    }
    let skippedForBudget = 0;
    for (const [id, x] of due) {
      if (!MOCK && allowance <= 0) {
        skippedForBudget += 1;
        continue;
      }
      const odds = MOCK ? JSON.parse(readFileSync(MOCK.odds, 'utf8')) : await papi(`/odds?fixtureId=${encodeURIComponent(id)}`, state);
      if (!MOCK) allowance -= 1;
      x.pricedAt = now;
      x.tries = (x.tries ?? 0) + 1;
      const event = parseOddsPapiEvent(x.f, odds);
      x.noPrices =
        !event ||
        !event.bookmakers.some((b) => b.key === 'pinnacle') ||
        !event.bookmakers.some((b) => CFG.books.includes(b.key));
      if (!event) continue;
      const found = seriesFormatFor(sched, event.homeTeam, event.awayTeam, event.commenceTime);
      const bestOf = found ?? CFG.bestOf;
      const row = buildBetRow(event, { myBooks: new Set(CFG.books), bestOf, bankroll: CFG.bankroll, calibration: CFG.calibration, now, balances: CFG.balances });
      const label = `${event.homeTeam} vs ${event.awayTeam} (Bo${bestOf}${found ? '' : ' assumed'})`;
      if (!row.bet) {
        console.log(`${label}: no bet (${row.reason})`);
        continue;
      }
      const key = `${id}|${row.bet.side}`;
      const prev = state.sent[key];
      if (prev && row.bet.decimal < prev.decimal + RESEND_DECIMAL_GAIN) {
        console.log(`${label}: already alerted`);
        continue;
      }
      await push(alertMessage(row, bestOf, found === null));
      state.sent[key] = { at: now, decimal: row.bet.decimal, start: x.f.startTime };
    }
    if (skippedForBudget > 0) console.log(`${skippedForBudget} fixture(s) skipped: today's share of the OddsPapi budget is used`);
    if (skippedForBudget > 0 && (state.used ?? 0) >= CFG.budget && !state.budgetWarned) {
      state.budgetWarned = true;
      await push({
        title: 'Bet alerts paused: odds budget used',
        message: `The ${CFG.budget} OddsPapi requests set aside for alerts this month are used. Alerts resume on the 1st. Open the app and tap Refresh to price matches by hand.`,
        tags: ['warning'],
        priority: 3,
        click: CFG.appUrl,
      });
    }
  } catch (err) {
    console.error(String(err?.message ?? err));
    if (err?.quota && !state.quotaWarnedAt) {
      state.quotaWarnedAt = now;
      await push({
        title: 'Bet alerts: OddsPapi refused the request',
        message: `${err.message}. Check the ODDSPAPI_KEY secret or the month's quota. Alerts retry every hour.`,
        tags: ['warning'],
        priority: 3,
      }).catch(() => {});
    }
    process.exitCode = 1;
  } finally {
    for (const [k, v] of Object.entries(state.sent)) if (Date.parse(v.start) < now - 2 * 24 * H) delete state.sent[k];
    if (!MOCK || process.env.STATE_FILE) saveState(state);
  }
}

await main();
