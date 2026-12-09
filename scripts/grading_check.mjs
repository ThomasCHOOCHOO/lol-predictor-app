/** Bet grading check: auto results (lolesports schedule), live / map CLV
 *  parsing from OddsPapi history, and the bet review's buckets and verdicts.
 *  Pure functions only, no network.
 *  Usage: node scripts/grading_check.mjs
 */
import { execSync } from 'child_process';
import { createRequire } from 'module';
import Module from 'module';
import { copyFileSync, mkdirSync, readdirSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = dirname(here);
const buildDir = join(tmpdir(), 'grading_build');
const require = createRequire(import.meta.url);
execSync(`npx tsc -p scripts/tsconfig.parity.json --outDir "${buildDir}"`, { cwd: appDir, stdio: 'pipe' });
mkdirSync(join(buildDir, 'data'), { recursive: true });
for (const f of readdirSync(join(appDir, 'src/data'))) if (f.endsWith('.json')) copyFileSync(join(appDir, 'src/data', f), join(buildDir, 'data', f));

// Native storage modules can't load in node: stub them (only pure code is tested).
const mem = new Map();
const store = { getItem: async (k) => mem.get(k) ?? null, setItem: async (k, v) => void mem.set(k, v), removeItem: async (k) => void mem.delete(k) };
const stubs = {
  '@react-native-async-storage/async-storage': { __esModule: true, default: store },
  'expo-secure-store': { getItemAsync: store.getItem, setItemAsync: store.setItem, deleteItemAsync: store.removeItem },
  'react-native': { Platform: { OS: 'web' } },
};
const origLoad = Module._load;
Module._load = function (req, ...rest) {
  if (req in stubs) return stubs[req];
  return origLoad.call(this, req, ...rest);
};

const clv = require(join(buildDir, 'model/clv.js'));
const grading = require(join(buildDir, 'model/grading.js'));
const review = require(join(buildDir, 'model/betReview.js'));

let fail = 0;
let pass = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) pass++;
  else {
    fail++;
    console.log('FAIL', name, 'got', JSON.stringify(got), 'want', JSON.stringify(want));
  }
};
const near = (name, got, want, tol = 1e-9) => eq(name, got !== null && Math.abs(got - want) < tol, true);

const bet = (o) => ({
  id: o.id ?? 'b', origin: 'app', placedAt: '2027-01-20T16:00:00Z', fixtureId: null, commenceTime: '2027-01-20T17:00:00Z',
  matchDate: '2027-01-20', homeTeam: 'T1', awayTeam: 'Gen.G', side: 'home', team: 'T1', book: 'bet365', american: 120,
  stake: 10, modelP: 0.5, pinAtBet: null, placed: true, result: null, close: null, closeError: null, ...o,
});
const ev = (state, t1, t2, w1, w2, id = 'm1', start = '2027-01-20T17:00:00Z') => ({
  matchId: id, startTime: start, state,
  teams: [
    { name: 'T1', code: 'T1', outcome: t1, gameWins: w1 },
    { name: 'Gen.G', code: 'GEN', outcome: t2, gameWins: w2 },
  ],
});

/* ---- results ---- */
eq('series win', grading.gradeBet(bet({}), ev('completed', 'win', 'loss', 2, 1)).result, 'W');
eq('series loss', grading.gradeBet(bet({ side: 'away', team: 'Gen.G' }), ev('completed', 'win', 'loss', 2, 1)).result, 'L');
eq('not finished', grading.gradeBet(bet({}), ev('inProgress', null, null, 1, 0)).result, null);
eq('no event', grading.gradeBet(bet({}), null).result, null);
const map = (n, o = {}) => bet({ kind: 'live', market: 'map', mapNumber: n, ...o });
eq('map sweep', grading.gradeBet(map(2), ev('completed', 'win', 'loss', 2, 0)).result, 'W');
eq('map last played', grading.gradeBet(map(3, { side: 'away', team: 'Gen.G' }), ev('completed', 'win', 'loss', 2, 1)).result, 'L');
eq('map ambiguous', grading.gradeBet(map(1), ev('completed', 'win', 'loss', 2, 1)).result, null);
eq('map not played', grading.gradeBet(map(3), ev('completed', 'win', 'loss', 2, 0)).note.includes('not played'), true);
const series = { teamA: 'Gen.G', teamB: 'T1', history: [{ gameNumber: 1, winnerA: true }] };
eq('map from series record', grading.gradeBet(map(1), ev('completed', 'win', 'loss', 2, 1), series).result, 'L');
eq('team by code', grading.teamIndex(ev('completed', 'win', 'loss', 2, 1), 'GEN'), 1);

eq('findEvent by teams', grading.findEvent([ev('completed', 'win', 'loss', 2, 1, 'x', '2027-01-25T17:00:00Z'), ev('completed', 'win', 'loss', 2, 1, 'y')], bet({}))?.matchId, 'y');
eq('findEvent too far', grading.findEvent([ev('completed', 'win', 'loss', 2, 1, 'x', '2027-01-25T17:00:00Z')], bet({})), null);
eq('findEvent by id', grading.findEvent([ev('completed', 'win', 'loss', 2, 1, 'x', '2027-01-25T17:00:00Z')], bet({ lolesportsMatchId: 'x' }))?.matchId, 'x');
const now = Date.parse('2027-01-20T20:00:00Z');
eq('needsResult', grading.needsResult([bet({ id: 'a' }), bet({ id: 'b', result: 'W' }), bet({ id: 'c', placed: false }), bet({ id: 'd', commenceTime: '2027-01-20T19:45:00Z' })], now).map((b) => b.id), ['a']);
eq('toSchedEvent', grading.toSchedEvent({ startTime: 's', state: 'completed', match: { id: 7, teams: [{ name: 'A', code: 'A', result: { outcome: 'win', gameWins: 3 } }, { name: 'B', code: 'B', result: { outcome: 'loss', gameWins: 1 } }] } }).teams[0], { name: 'A', code: 'A', outcome: 'win', gameWins: 3 });

/* ---- real feed: Worlds 2026 seed bets graded from the actual schedule ---- */
{
  const { readFileSync } = await import('fs');
  const raw = JSON.parse(readFileSync(join(here, 'grading_schedule_worlds2026.json'), 'utf8'));
  const events = raw.data.schedule.events.map(grading.toSchedEvent);
  const got = clv.WORLDS_2026_SEED.map((b) => grading.gradeBet({ ...b, result: null }, grading.findEvent(events, { ...b, result: null })).result);
  eq('Worlds seeds auto-graded = logged results', got, clv.WORLDS_2026_SEED.map((b) => b.result));
}

/* ---- live / map CLV ---- */
const rows = (pairs) => ({ players: { 0: pairs.map(([t, p, a = true]) => ({ createdAt: t, price: p, active: a })) } });
const hist = {
  bookmakers: {
    pinnacle: {
      markets: {
        181: { outcomes: { 181: rows([['2027-01-20T16:50:00Z', 1.8]]), 182: rows([['2027-01-20T16:50:00Z', 2.1]]) } },
        1849: {
          outcomes: {
            1849: rows([['2027-01-20T18:00:00Z', 2.0], ['2027-01-20T18:04:00Z', 1.7], ['2027-01-20T18:06:00Z', 1.2], ['2027-01-20T18:05:30Z', 1.5, false]]),
            1850: rows([['2027-01-20T18:00:00Z', 1.85], ['2027-01-20T18:04:00Z', 2.2], ['2027-01-20T18:06:00Z', 4.5]]),
          },
        },
      },
    },
  },
};
eq('market ids', [clv.marketIdFor({}), clv.marketIdFor({ market: 'map', mapNumber: 1 }), clv.marketIdFor({ market: 'map', mapNumber: 5 })], ['181', '1847', '1855']);
const lb = map(2, { placedAt: '2027-01-20T18:00:30Z', american: 100 });
eq('live bench time', clv.benchmarkTime(lb), '2027-01-20T18:05:30.000Z');
const c = clv.parseClose(hist, clv.benchmarkTime(lb), 'pinnacle', 'home', '1849', true);
eq('live bench rows (last active <= t)', [c.pinHome, c.pinAway], [1.7, 2.2]);
near('live clv', clv.clvOf({ ...lb, close: c }), 2 * ((1 / 1.7) / (1 / 1.7 + 1 / 2.2)) - 1);
const pc = clv.parseClose(hist, '2027-01-20T17:00:00Z', 'pinnacle', 'home');
eq('pre close unchanged', [pc.pinHome, pc.pinAway], [1.8, 2.1]);
const H = 3600000;
eq('needsClose', clv.needsClose([
  bet({ id: 'pre-done', result: 'W' }),
  bet({ id: 'pre-early' }),
  bet({ id: 'live-old', kind: 'live', placedAt: new Date(now - 4 * H).toISOString() }),
  bet({ id: 'live-new', kind: 'live', placedAt: new Date(now - 1 * H).toISOString() }),
  bet({ id: 'has', result: 'W', close: { pinHome: 2, pinAway: 2, bookSide: null, at: null } }),
], now).map((b) => b.id), ['pre-done', 'live-old']);
near('edge at bet', clv.edgeAtBet(bet({ american: 150, modelP: 0.45 })), 0.125);
near('hours before', clv.hoursBeforeStart(bet({})), 1);
eq('hours before live', clv.hoursBeforeStart(bet({ kind: 'live' })), null);

/* ---- review ---- */
eq('buckets', [review.typeKey(map(1)), review.typeKey(bet({})), review.timingKey(bet({})), review.timingKey(map(1, { gameMinute: 22 })),
  review.edgeKey(bet({ american: 150, modelP: 0.45 })), review.priceKey(bet({ american: -200 }))],
  ['Live, map', 'Pre-game', 'Under 2 h before', 'Live, 20-30 min', 'Edge 10%+', 'Favourite (-150 or shorter)']);
const withClv = (id, pFair, extra = {}) => bet({ id, american: 100, close: { pinHome: 1 / pFair, pinAway: 1 / (1 - pFair), bookSide: null, at: null }, ...extra });
const goods = Array.from({ length: 20 }, (_, i) => withClv(`g${i}`, 0.55 + (i % 3) * 0.01, { book: 'bet365', result: 'W' }));
const bads = Array.from({ length: 20 }, (_, i) => withClv(`x${i}`, 0.44 + (i % 3) * 0.01, { book: 'betrivers', result: 'L' }));
const few = Array.from({ length: 5 }, (_, i) => withClv(`f${i}`, 0.4, { book: 'betway' }));
const r = review.reviewBets([...goods, ...bads, ...few, bet({ id: 'np', placed: false, result: 'W' })]);
const books = Object.fromEntries(r.dims.find((d) => d.title === 'Book').groups.map((g) => [g.key, g.verdict]));
eq('verdicts', books, { bet365: 'keep', betrivers: 'cut', betway: 'unclear' });
eq('graded excludes not placed', r.graded, 45);
eq('not ready under 100', r.ready, false);
eq('cuts listed', r.cuts.map((x) => `${x.dim}/${x.group.key}`), ['Book/betrivers']);
const g = r.dims[1].groups.find((x) => x.key === 'bet365');
eq('pnl/roi', [g.wins, g.settled, g.pnl, g.roi], [20, 20, 200, 1]);
eq('ready at 100', review.reviewBets(Array.from({ length: 100 }, (_, i) => withClv(`r${i}`, 0.5))).ready, true);
eq('text mentions cut', review.reviewText(r).includes('Cut: Book / betrivers'), true);

console.log(`grading check: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
