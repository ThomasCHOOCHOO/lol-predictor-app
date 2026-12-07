#!/usr/bin/env node
/*
 * Probe the lolesports livestats feed (window + details) the same way the
 * Live tab does, and dump what it returns. No scraping of lolesports.com:
 * only the esports-api / feed.lolesports.com JSON endpoints the app uses.
 *
 * The x-api-key is read from src/model/live.ts (never hand-typed).
 *
 * Usage (from the repo root):
 *   node scripts/feed_probe.mjs                 # last completed Worlds match
 *   node scripts/feed_probe.mjs --match <id>    # every game of a match
 *   node scripts/feed_probe.mjs --game <id>     # one game
 *   node scripts/feed_probe.mjs --live          # any live game: lag check
 *   add --full to also page every frame of each game (slow)
 *
 * Writes reports/feed_probe/<gameId>.json (full frame timeline + details
 * samples) and prints a short summary per game.
 */
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const KEY = readFileSync(join(ROOT, 'src/model/live.ts'), 'utf8').match(/API_KEY = '([^']+)'/)?.[1];
if (!KEY) throw new Error('API_KEY not found in src/model/live.ts');
const GW = 'https://esports-api.lolesports.com/persisted/gw/';
const FEED = 'https://feed.lolesports.com/livestats/v1/';
const WORLDS = '98767975604431411';
const OUT = join(ROOT, 'reports', 'feed_probe');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const feedTime = (ms) => new Date(Math.floor(ms / 10000) * 10000).toISOString().replace(/\.\d{3}Z$/, 'Z');

async function gw(path) {
  const r = await fetch(`${GW}${path}${path.includes('?') ? '&' : '?'}hl=en-US`, { headers: { 'x-api-key': KEY }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`gw ${path} -> ${r.status}`);
  return r.json();
}
async function feed(kind, gameId, startingTime) {
  const q = startingTime ? `?startingTime=${startingTime}` : '';
  const r = await fetch(`${FEED}${kind}/${gameId}${q}`, { signal: AbortSignal.timeout(15000) });
  if (r.status === 204) return { status: 204, body: null };
  if (!r.ok) return { status: r.status, body: null };
  return { status: r.status, body: await r.json() };
}

const ts = (f) => Date.parse(f.rfc460Timestamp ?? f.rfc3339Timestamp ?? '');
const team = (t) => ({ g: t?.totalGold ?? 0, k: t?.totalKills ?? 0, tw: t?.towers ?? 0, dr: (t?.dragons ?? []).length, b: t?.barons ?? 0, inh: t?.inhibitors ?? 0 });

async function probeGame(gameId) {
  const head = await feed('window', gameId);
  if (!head.body) {
    console.log(`game ${gameId}: no-startingTime window -> HTTP ${head.status}`);
    return;
  }
  const hf = head.body.frames ?? [];
  const meta = head.body.gameMetadata ?? {};
  const allZero = hf.every((f) => !f.blueTeam?.totalGold && !f.redTeam?.totalGold);
  const startMs = ts(hf.find((f) => f.gameState === 'in_game') ?? hf[0]);
  const picks = (s) => (meta[`${s}TeamMetadata`]?.participantMetadata ?? []).map((p) => `${p.role}:${p.championId}`);
  console.log(`\ngame ${gameId}  patch ${meta.patchVersion}`);
  console.log(`  head window: ${hf.length} frames, ${hf[0]?.rfc460Timestamp} .. ${hf.at(-1)?.rfc460Timestamp}, all-zero gold: ${allZero}`);
  console.log(`  blue picks: ${picks('blue').join(' ')}`);
  console.log(`  red  picks: ${picks('red').join(' ')}`);

  // Spot checks: the exact request the app makes at game minute m
  // (startingTime = start + m min, floored to 10 s). Fast: one call each.
  const spot = {};
  for (const m of [10, 15, 20, 25, 30, 35, 40, 45]) {
    const st = feedTime(startMs + m * 60000);
    let w;
    try { w = await feed('window', gameId, st); } catch (e) { w = { status: String(e.name), body: null }; }
    const fr = w.body?.frames ?? [];
    const f = fr.at(-1);
    spot[m] = fr;
    console.log(`  t=${String(m).padStart(2)} ${st}: HTTP ${w.status}, ${fr.length} frames${f ? `, ${f.rfc460Timestamp} ${f.gameState}, clock ${((ts(f) - startMs) / 60000).toFixed(1)} min, blue ${JSON.stringify(team(f.blueTeam))} red ${JSON.stringify(team(f.redTeam))}` : ''}`);
    if (f?.gameState === 'finished') break;
  }

  // Optional full timeline (slow: ~1 request per 10 s of game).
  const frames = [...hf];
  if (process.argv.includes('--full')) {
    let cur = Math.floor(ts(hf.at(-1)) / 10000) * 10000 + 10000;
    for (let i = 0; i < 600; i++) {
      const w = await feed('window', gameId, feedTime(cur));
      const fr = w.body?.frames ?? [];
      if (!fr.length) break;
      const newest = ts(fr.at(-1));
      for (const f of fr) if (ts(f) > ts(frames.at(-1))) frames.push(f);
      if (fr.some((f) => f.gameState === 'finished')) break;
      cur = Math.max(cur + 10000, Math.floor(newest / 10000) * 10000 + 10000);
      if (i % 20 === 0) process.stdout.write(`  paging ${((cur - startMs) / 60000).toFixed(0)} min\r`);
    }
    console.log(`  full: ${frames.length} frames, last state ${frames.at(-1)?.gameState}, span ${((ts(frames.at(-1)) - startMs) / 60000).toFixed(1)} min`);
  }
  const at = (min) => spot[min]?.at(-1) ?? frames.find((f) => ts(f) - startMs >= min * 60000);

  // Details sample at 15 min.
  const t15 = at(15);
  const det = t15 ? await feed('details', gameId, feedTime(ts(t15))) : { status: 'n/a', body: null };
  const dp = det.body?.frames?.at(-1)?.participants ?? [];
  console.log(`  details @15: HTTP ${det.status}, ${dp.length} participants${dp[0] ? `, p1 keys: ${Object.keys(dp[0]).join(',')}` : ''}`);

  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `${gameId}.json`), JSON.stringify({ gameId, gameMetadata: meta, startMs, head: hf, spot, frames, details15: det.body }, null, 0));
  console.log(`  wrote reports/feed_probe/${gameId}.json`);
}

async function gamesOfMatch(matchId) {
  const d = await gw(`getEventDetails?id=${matchId}`);
  const games = d?.data?.event?.match?.games ?? [];
  for (const g of games) console.log(`match ${matchId} game ${g.number}: ${g.id} ${g.state}`);
  return games.filter((g) => g.state === 'completed' || g.state === 'inProgress').map((g) => g.id);
}

async function liveLag() {
  const d = await gw('getLive');
  const evs = (d?.data?.schedule?.events ?? []).filter((e) => e.type === 'match' && e.match);
  if (!evs.length) return console.log('No live matches right now.');
  for (const e of evs) {
    const ids = await gamesOfMatch(e.match.id);
    const det = await gw(`getEventDetails?id=${e.match.id}`);
    const live = (det?.data?.event?.match?.games ?? []).find((g) => g.state === 'inProgress');
    if (!live) continue;
    console.log(`\n${e.league?.name}: ${e.match.teams.map((t) => t.code).join(' vs ')} game ${live.id}`);
    const now = Date.now();
    for (const lagS of [0, 20, 30, 45, 60, 90, 120]) {
      const w = await feed('window', live.id, feedTime(now - lagS * 1000));
      const fr = w.body?.frames ?? [];
      const newest = fr.length ? ts(fr.at(-1)) : null;
      console.log(`  lag ${String(lagS).padStart(3)}s -> HTTP ${w.status}, ${fr.length} frames, newest frame age ${newest ? ((now - newest) / 1000).toFixed(0) + 's' : '-'}, gold ${fr.length ? `${fr.at(-1).blueTeam.totalGold}/${fr.at(-1).redTeam.totalGold}` : '-'}`);
    }
    void ids;
  }
}

async function lastWorldsMatch() {
  const d = await gw(`getSchedule?leagueId=${WORLDS}`);
  const evs = (d?.data?.schedule?.events ?? []).filter((e) => e.state === 'completed' && e.match?.id && e.startTime?.startsWith('2026'));
  const e = evs.at(-1);
  if (!e) throw new Error('no completed 2026 Worlds match on the latest schedule page');
  console.log(`Last completed Worlds 2026 match: ${e.match.teams.map((t) => t.code).join(' vs ')} ${e.startTime} (${e.match.id})`);
  return e.match.id;
}

const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
if (process.argv.includes('--live')) await liveLag();
else if (arg('--game')) await probeGame(arg('--game'));
else for (const g of await gamesOfMatch(arg('--match') ?? (await lastWorldsMatch()))) await probeGame(g);
