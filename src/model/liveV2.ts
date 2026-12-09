import liveV2Raw from '../data/live_v2.json';
import type { LiveFrame } from './live';

/**
 * Live win probability v2: one model for ANY minute from 5 min on, using the
 * full game state the lolesports feed reports (gold, towers, inhibitors,
 * dragons / soul point / soul / elder, baron) on top of the pre-game prob.
 *
 * Trained in the model repo (src/train_live_v2.py) on 26k games with
 * Leaguepedia objective timelines; beat the v1 bucket model on the shipping
 * gate (reports/live_v2.md). Each feature's weight moves smoothly with game
 * time: logit = b + sum_f x_f * (c_f + c_f_t * tau + c_f_t2 * tau^2)
 * with tau = (clip(minutes, 5, 45) - 20) / 10. No calibration map: the
 * plain LR was within 0.02 ECE on the test games.
 *
 * Every feature is blue minus red. Gold is TRUE team gold (1x, no doubling).
 */

export interface LiveV2Json {
  version: string;
  features: string[];
  names: string[];
  coef: number[];
  intercept: number;
  tau: { clip_min: [number, number]; center: number; scale: number };
  buffs_s: { baron: number; elder: number; inhib_respawn: number };
  min_minute: number;
}

export const LIVE_V2 = liveV2Raw as unknown as LiveV2Json;

export interface LiveStateV2 {
  minutes: number;
  goldK: number; // blue - red team gold, thousands
  towers: number; // towers destroyed by blue - by red
  inhibsDown: number; // enemy inhibitors currently down (blue's kills - red's, last 5 min)
  drakes: number; // elemental drakes (elder excluded)
  soulPoint: number; // +1 blue on 3 drakes without soul taken, -1 red
  soul: number; // +1 blue has soul (4+ drakes), -1 red
  elderBuff: number; // +1 blue has elder buff now, -1 red
  baronBuff: number; // +1 blue has baron buff now, -1 red
  barons: number; // barons taken, blue - red
}

const FEATURE_VALUE: Record<string, (s: LiveStateV2, preLogit: number) => number> = {
  pre_logit: (_s, p) => p,
  gold_k: (s) => s.goldK,
  towers: (s) => s.towers,
  inhibs_down: (s) => s.inhibsDown,
  drakes: (s) => s.drakes,
  soul_point: (s) => s.soulPoint,
  soul: (s) => s.soul,
  elder_buff: (s) => s.elderBuff,
  baron_buff: (s) => s.baronBuff,
  barons: (s) => s.barons,
};

export function tauOf(minutes: number, m: LiveV2Json = LIVE_V2): number {
  const [lo, hi] = m.tau.clip_min;
  return (Math.min(Math.max(minutes, lo), hi) - m.tau.center) / m.tau.scale;
}

/** P(blue wins) from the game state. Null before min_minute (use pre-game). */
export function liveProbaV2(preLogit: number, s: LiveStateV2, m: LiveV2Json = LIVE_V2): number | null {
  if (!Number.isFinite(s.minutes) || s.minutes < m.min_minute) return null;
  const t = tauOf(s.minutes, m);
  const coef: Record<string, number> = {};
  m.names.forEach((n, i) => (coef[n] = m.coef[i]));
  let z = m.intercept + (coef._t ?? 0) * t + (coef._t2 ?? 0) * t * t;
  for (const f of m.features) {
    const get = FEATURE_VALUE[f];
    if (!get) return null; // artifact asks for a feature the app can't fill
    const x = get(s, preLogit);
    z += x * ((coef[f] ?? 0) + (coef[`${f}_t`] ?? 0) * t + (coef[`${f}_t2`] ?? 0) * t * t);
  }
  return 1 / (1 + Math.exp(-z));
}

/** Logit change each feature contributes right now (for the "why" list). */
export function contributionsV2(preLogit: number, s: LiveStateV2, m: LiveV2Json = LIVE_V2): Record<string, number> {
  const t = tauOf(s.minutes, m);
  const coef: Record<string, number> = {};
  m.names.forEach((n, i) => (coef[n] = m.coef[i]));
  const out: Record<string, number> = {};
  for (const f of m.features) {
    const get = FEATURE_VALUE[f];
    if (!get) continue;
    out[f] = get(s, preLogit) * ((coef[f] ?? 0) + (coef[`${f}_t`] ?? 0) * t + (coef[`${f}_t2`] ?? 0) * t * t);
  }
  return out;
}

const isElder = (d: string) => d.toLowerCase().includes('elder');

/**
 * Split each side's feed `dragons` list into elementals and elders without
 * trusting the feed's label alone. Rule: once a team has 4 elemental drakes
 * (soul), every later dragon, by either team, is an elder. A dragon labelled
 * "elder" is always an elder.
 * `prev` is the split from the previous frame (null for the first frame seen).
 * On the first frame the order is unknown, so: a team with 4+ entries has
 * soul (its first 4 are elementals), and the other team can hold at most 3
 * elementals (anything past 3 is an elder).
 */
export interface DragonSplit {
  blue: { elemental: number; elder: number };
  red: { elemental: number; elder: number };
}

export function splitDragons(blue: string[], red: string[], prev: DragonSplit | null): DragonSplit {
  const labelled = (l: string[]) => l.filter(isElder).length;
  if (!prev) {
    const nb = blue.length - labelled(blue);
    const nr = red.length - labelled(red);
    const cap = (n: number, other: number) => (other >= 4 ? Math.min(n, 3) : Math.min(n, 4));
    const eb = nb >= 4 ? 4 : cap(nb, nr);
    const er = nr >= 4 && nb < 4 ? 4 : cap(nr, nb);
    return {
      blue: { elemental: eb, elder: blue.length - eb },
      red: { elemental: er, elder: red.length - er },
    };
  }
  const out: DragonSplit = { blue: { ...prev.blue }, red: { ...prev.red } };
  for (const side of ['blue', 'red'] as const) {
    const list = side === 'blue' ? blue : red;
    const known = out[side].elemental + out[side].elder;
    for (let i = known; i < list.length; i++) {
      const soulTaken = out.blue.elemental >= 4 || out.red.elemental >= 4;
      if (soulTaken || isElder(list[i])) out[side].elder++;
      else out[side].elemental++;
    }
  }
  return out;
}

/**
 * Remembers WHEN each baron, elder and inhibitor was first seen, so buffs
 * (baron 180 s, elder 150 s) and inhibitor respawns (300 s) can be timed.
 * The feed only gives running counts. Objectives already taken before the
 * first frame this tracker sees have unknown times and count as expired.
 * One tracker per game; call ingest() with every window you fetch.
 */
export class ObjectiveTracker {
  readonly gameId: string;
  private seen = new Map<string, number>();
  private started = false;
  /** Elemental / elder split as of the last frame ingested. */
  dragons: DragonSplit | null = null;

  constructor(gameId: string) {
    this.gameId = gameId;
  }

  ingest(frames: LiveFrame[]): void {
    for (const f of frames) {
      if (f.gameState !== 'in_game') continue;
      if (f.blueTeam.totalGold <= 0 || f.redTeam.totalGold <= 0) continue; // empty-frame guard
      const when = this.started ? f.timestampMs : -Infinity;
      this.dragons = splitDragons(f.blueTeam.dragons, f.redTeam.dragons, this.dragons);
      for (const side of ['blue', 'red'] as const) {
        const t = side === 'blue' ? f.blueTeam : f.redTeam;
        const counts: [string, number][] = [
          ['baron', t.barons],
          ['inhib', t.inhibitors],
          ['elder', this.dragons![side].elder],
        ];
        for (const [kind, n] of counts) {
          for (let i = 1; i <= n; i++) {
            const key = `${side}:${kind}:${i}`;
            if (!this.seen.has(key)) this.seen.set(key, when);
          }
        }
      }
      this.started = true;
    }
  }

  /** Blue minus red count of `kind` taken within the last `windowS` seconds. */
  active(kind: 'baron' | 'inhib' | 'elder', nowMs: number, windowS: number): number {
    let n = 0;
    for (const [key, ms] of this.seen) {
      const [side, k] = key.split(':');
      if (k !== kind || !(ms > nowMs - windowS * 1000)) continue;
      n += side === 'blue' ? 1 : -1;
    }
    return n;
  }
}

/** v2 state from the latest good frame + the tracker. Null with no usable frame. */
export function stateV2(
  frames: LiveFrame[],
  minutes: number,
  tracker: ObjectiveTracker,
  m: LiveV2Json = LIVE_V2,
): LiveStateV2 | null {
  let f: LiveFrame | null = null;
  for (let i = frames.length - 1; i >= 0; i--) {
    const c = frames[i];
    if (c.gameState === 'in_game' && c.blueTeam.totalGold > 0 && c.redTeam.totalGold > 0) {
      f = c;
      break;
    }
  }
  if (!f) return null;
  tracker.ingest(frames);
  const split = tracker.dragons ?? splitDragons(f.blueTeam.dragons, f.redTeam.dragons, null);
  const nb = split.blue.elemental;
  const nr = split.red.elemental;
  const now = f.timestampMs;
  const sgn = (b: boolean, r: boolean) => (b ? 1 : 0) - (r ? 1 : 0);
  return {
    minutes,
    goldK: (f.blueTeam.totalGold - f.redTeam.totalGold) / 1000,
    towers: f.blueTeam.towers - f.redTeam.towers,
    inhibsDown: tracker.active('inhib', now, m.buffs_s.inhib_respawn),
    drakes: nb - nr,
    soulPoint: sgn(nb === 3 && nr < 4, nr === 3 && nb < 4),
    soul: sgn(nb >= 4, nr >= 4),
    elderBuff: tracker.active('elder', now, m.buffs_s.elder),
    baronBuff: tracker.active('baron', now, m.buffs_s.baron),
    barons: f.blueTeam.barons - f.redTeam.barons,
  };
}
