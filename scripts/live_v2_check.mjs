/** Live v2 check: TS liveProbaV2 vs the model repo's Python reference
 *  (src/live_v2_predict.py) on scripts/live_v2_cases.json, plus the
 *  objective tracker's buff timing on synthetic frames.
 *  Usage: node scripts/live_v2_check.mjs
 */
import { execSync } from 'child_process';
import { createRequire } from 'module';
import { copyFileSync, mkdirSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const appDir = dirname(here);
const buildDir = join(tmpdir(), 'live_v2_build');
const require = createRequire(import.meta.url);
execSync(`npx tsc -p scripts/tsconfig.parity.json --outDir "${buildDir}"`, { cwd: appDir, stdio: 'pipe' });
mkdirSync(join(buildDir, 'data'), { recursive: true });
for (const f of ['phone_artifacts.json', 'live_v2.json', 'honest_calibration.json', 'player_gaps.json', 'live_models_role_gold.json']) {
  copyFileSync(join(appDir, 'src/data', f), join(buildDir, 'data', f));
}
const { liveProbaV2, ObjectiveTracker, stateV2, splitDragons } = require(join(buildDir, 'model/liveV2.js'));

let fail = 0;
const cases = JSON.parse(readFileSync(join(here, 'live_v2_cases.json'), 'utf8'));
for (const c of cases) {
  const s = c.state;
  const st = {
    minutes: c.minutes, goldK: s.gold_k, towers: s.towers, inhibsDown: s.inhibs_down, drakes: s.drakes,
    soulPoint: s.soul_point, soul: s.soul, elderBuff: s.elder_buff, baronBuff: s.baron_buff, barons: s.barons,
  };
  const pre = Math.log(c.pre / (1 - c.pre));
  const p = liveProbaV2(pre, st);
  const ok = c.p === null ? p === null : p !== null && Math.abs(p - c.p) < 1e-9;
  if (!ok) { fail++; console.log('MISMATCH', c, p); }
}
console.log(`prob parity: ${cases.length - fail}/${cases.length} cases within 1e-9`);

// Tracker: baron taken at 20:00 is a buff at 22:00, gone at 23:30;
// a baron that predates the first frame seen never counts as a buff.
const team = (o = {}) => ({ totalGold: 30000, totalKills: 0, towers: 0, inhibitors: 0, barons: 0, dragons: [], ...o });
const fr = (min, blue, red) => ({ gameState: 'in_game', timestampMs: min * 60000, blueTeam: team(blue), redTeam: team(red) });
const tr = new ObjectiveTracker('g1');
const frames = [
  fr(19, {}, { barons: 1, dragons: ['elder'] }), // red baron + elder before tracking: expired
  fr(20, { barons: 1 }, { barons: 1, dragons: ['elder'] }), // blue baron at 20:00
  fr(22, { barons: 1, dragons: ['ocean', 'infernal', 'cloud'] }, { barons: 1, dragons: ['elder'] }),
];
const s1 = stateV2(frames, 22, tr);
const s2 = stateV2([...frames, fr(23.5, { barons: 1, dragons: ['ocean', 'infernal', 'cloud', 'mountain'] }, { barons: 1, dragons: ['elder'] })], 23.5, tr);
const expect = [
  [s1.baronBuff, 1, 'blue baron buff at 22:00'], [s1.barons, 0, 'barons diff'],
  [s1.elderBuff, 0, 'pre-tracking elder expired'], [s1.drakes, 3, 'elder not an elemental drake'],
  [s1.soulPoint, 1, 'blue soul point'], [s2.baronBuff, 0, 'baron buff gone at 23:30'],
  [s2.soul, 1, 'blue soul at 4 drakes'], [s2.soulPoint, 0, 'no soul point once soul taken'],
];
// Elder inference without the feed's label: after a soul, any dragon is an elder.
const d = (n) => Array(n).fill('ocean');
const tr2 = new ObjectiveTracker('g2');
const seq = [
  fr(25, { dragons: d(3) }, { dragons: d(3) }),
  fr(28, { dragons: d(4) }, { dragons: d(3) }),   // blue soul
  fr(33, { dragons: d(4) }, { dragons: d(4) }),   // red's 4th dragon = elder
];
const e1 = stateV2(seq, 33, tr2);
const e2 = stateV2([...seq, fr(37, { dragons: d(5) }, { dragons: d(4) })], 37, tr2); // blue elder at 37
const first = splitDragons(d(3), d(5), null); // joined late: red 4 elementals + 1 elder, blue 3
expect.push(
  [e1.soul, 1, 'blue soul'], [e1.drakes, 1, 'red 4th dragon not elemental'],
  [e1.elderBuff, -1, 'red elder buff inferred'], [e2.elderBuff, 1, 'red buff expired, blue elder active'],
  [first.red.elemental, 4, 'late join: red soul'], [first.red.elder, 1, 'late join: red elder'],
  [first.blue.elemental, 3, 'late join: blue 3 elementals'],
  [splitDragons(d(4), d(4), null).red.elder, 1, 'late join 4-4: other team capped at 3'],
);
for (const [got, want, name] of expect) {
  if (got !== want) { fail++; console.log(`FAIL ${name}: got ${got}, want ${want}`); }
}
console.log(`tracker: ${expect.length - expect.filter(([g, w]) => g !== w).length}/${expect.length} checks pass`);
if (fail) { console.log('LIVE V2 CHECK FAILED'); process.exit(1); }
console.log('LIVE V2 CHECK PASSED');
