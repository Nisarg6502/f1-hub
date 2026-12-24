/**
 * Playing a lap back: where the car is, and what it is doing, at any instant.
 *
 * Stateless on purpose. Everything on screen (cars, trails, HUD, engine note)
 * asks "what is true at time t?", so scrubbing, slow motion and reverse all
 * work without any part of the scene having to be rewound.
 */

import type { GhostLap } from "./types";

export interface LapSample {
  /** Metres past the start line. */
  s: number;
  /** Metres right of the centreline. */
  lat: number;
  /** km/h. */
  speed: number;
  throttle: number;
  braking: boolean;
  gear: number;
  rpm: number;
  /** True once the lap is over and the car has crossed the line. */
  finished: boolean;
}

export const emptySample = (): LapSample => ({
  s: 0,
  lat: 0,
  speed: 0,
  throttle: 0,
  braking: false,
  gear: 1,
  rpm: 0,
  finished: false,
});

const MAX_RPM = 12_400;

export class LapPlayer {
  readonly seconds: number;
  readonly count: number;
  private readonly dt: number;
  private readonly s: Float32Array;
  private readonly lat: Float32Array;
  private readonly v: Float32Array;

  constructor(
    readonly lap: GhostLap,
    dt: number,
    readonly length: number,
    private readonly ratios: Record<string, number>,
  ) {
    this.dt = dt;
    this.seconds = lap.seconds;
    this.count = lap.s_dm.length;
    this.s = Float32Array.from(lap.s_dm, (value) => value / 10);
    this.lat = Float32Array.from(lap.lat_cm, (value) => value / 100);
    this.v = Float32Array.from(lap.v);
  }

  /** Time of stored sample `i`. The last one sits on the lap time, off the grid. */
  private timeOf(i: number): number {
    return i >= this.count - 1 ? this.seconds : i * this.dt;
  }

  /** Index of the segment containing `t`, which must be inside the lap. */
  private segmentAt(t: number): number {
    return Math.min(this.count - 2, Math.max(0, Math.floor(t / this.dt)));
  }

  /**
   * Distance at `t`, before the line and after it as well.
   *
   * Outside the lap the car carries on at the speed it had, which is what lets
   * ten cars approach the line together and roll out after it instead of
   * appearing and vanishing on it.
   */
  distanceAt(t: number): number {
    if (t <= 0) return (this.v[0] / 3.6) * t;
    if (t >= this.seconds) {
      return this.length + (this.v[this.count - 1] / 3.6) * (t - this.seconds);
    }
    const i = this.segmentAt(t);
    const t0 = this.timeOf(i);
    const t1 = this.timeOf(i + 1);
    const h = t1 - t0;
    const u = (t - t0) / h;
    const s0 = this.s[i];
    const s1 = this.s[i + 1];
    // Cubic Hermite through the stored distances, using neighbouring slopes.
    // Linear interpolation would hold the speed constant for a fifth of a
    // second at a time, and the eye reads that as a stutter in the chase view.
    const slope = (s1 - s0) / h;
    const before = i > 0 ? (s0 - this.s[i - 1]) / (t0 - this.timeOf(i - 1)) : slope;
    const after =
      i + 2 < this.count ? (this.s[i + 2] - s1) / (this.timeOf(i + 2) - t1) : slope;
    const m0 = Math.min((before + slope) / 2, 3 * slope) * h;
    const m1 = Math.min((after + slope) / 2, 3 * slope) * h;
    const u2 = u * u;
    const u3 = u2 * u;
    return (
      (2 * u3 - 3 * u2 + 1) * s0 +
      (u3 - 2 * u2 + u) * m0 +
      (-2 * u3 + 3 * u2) * s1 +
      (u3 - u2) * m1
    );
  }

  private channel(values: ArrayLike<number>, t: number): number {
    if (t <= 0) return values[0];
    if (t >= this.seconds) return values[this.count - 1];
    const i = this.segmentAt(t);
    const t0 = this.timeOf(i);
    const u = (t - t0) / (this.timeOf(i + 1) - t0);
    return values[i] + (values[i + 1] - values[i]) * u;
  }

  lateralAt(t: number): number {
    if (t <= 0 || t >= this.seconds) return this.channel(this.lat, t);
    const i = this.segmentAt(t);
    const t0 = this.timeOf(i);
    const u = (t - t0) / (this.timeOf(i + 1) - t0);
    // Catmull-Rom, for the same reason as the distance: a kink in the line at
    // every stored sample is visible from behind the car.
    const p0 = this.lat[Math.max(0, i - 1)];
    const p1 = this.lat[i];
    const p2 = this.lat[i + 1];
    const p3 = this.lat[Math.min(this.count - 1, i + 2)];
    return (
      0.5 *
      (2 * p1 +
        (p2 - p0) * u +
        (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u +
        (3 * p1 - p0 - 3 * p2 + p3) * u * u * u)
    );
  }

  speedAt(t: number): number {
    return this.channel(this.v, t);
  }

  gearAt(t: number): number {
    const { gears } = this.lap;
    let gear = gears.length ? gears[0][1] : 1;
    for (const [at, value] of gears) {
      if (at > t) break;
      gear = value;
    }
    return gear;
  }

  /**
   * Engine speed from road speed and gear.
   *
   * The telemetry has rpm in it, but at four samples a second it cannot show a
   * shift: the note would slide between gears instead of dropping. Speed is
   * smooth and the gearbox is a fixed ratio, so this recovers the sawtooth. The
   * ratios themselves are measured from the round's real rpm trace.
   */
  rpmAt(t: number): number {
    const ratio = this.ratios[String(this.gearAt(t))] ?? 40;
    return Math.min(MAX_RPM, Math.max(4200, this.speedAt(t) * ratio));
  }

  pedalsAt(t: number): { throttle: number; braking: boolean } {
    const near = Math.min(this.count - 1, Math.max(0, Math.round(t / this.dt)));
    return { throttle: this.channel(this.lap.th, t), braking: this.lap.br[near] === 1 };
  }

  sample(t: number, out: LapSample): LapSample {
    out.s = this.distanceAt(t);
    out.lat = this.lateralAt(t);
    out.speed = this.speedAt(t);
    const { throttle, braking } = this.pedalsAt(t);
    out.throttle = throttle;
    out.braking = braking;
    out.gear = this.gearAt(t);
    out.rpm = this.rpmAt(t);
    out.finished = t >= this.seconds;
    return out;
  }

  /** When this car was `s` metres past the line. The inverse of `distanceAt`. */
  timeAt(s: number): number {
    if (s <= 0) return s / Math.max(1, this.v[0] / 3.6);
    if (s >= this.length) {
      return this.seconds + (s - this.length) / Math.max(1, this.v[this.count - 1] / 3.6);
    }
    let lo = 0;
    let hi = this.count - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.s[mid] <= s) lo = mid;
      else hi = mid;
    }
    // Two bisection-ish refinements on the smooth curve: the stored samples are
    // up to 19 m apart, and a gap in thousandths needs better than that.
    let a = this.timeOf(lo);
    let b = this.timeOf(hi);
    for (let k = 0; k < 18; k += 1) {
      const mid = (a + b) / 2;
      if (this.distanceAt(mid) < s) a = mid;
      else b = mid;
    }
    return (a + b) / 2;
  }

  /** Speed in km/h at a place rather than a time. */
  speedAtDistance(s: number): number {
    return this.speedAt(this.timeAt(s));
  }
}

/**
 * How far behind (positive) or ahead (negative) `rival` is, in seconds, at the
 * point on the road where `hero` is now.
 */
export function gapAt(hero: LapPlayer, rival: LapPlayer, t: number): number {
  const clamped = Math.min(Math.max(t, 0), hero.seconds);
  return rival.timeAt(hero.distanceAt(clamped)) - clamped;
}

/** Lap time as F1 writes it: 1:44.361. */
export function formatLap(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const minutes = Math.floor(ms / 60_000);
  const rest = ((ms - minutes * 60_000) / 1000).toFixed(3);
  return minutes > 0 ? `${minutes}:${rest.padStart(6, "0")}` : rest;
}

export function formatGap(seconds: number, digits = 3): string {
  // Avoid printing "-0.000", which reads as a mistake.
  const rounded = Number(seconds.toFixed(digits));
  if (rounded === 0) return `0.${"0".repeat(digits)}`;
  return `${rounded > 0 ? "+" : "−"}${Math.abs(rounded).toFixed(digits)}`;
}

/**
 * Who was quicker through each of `count` equal slices of the lap.
 *
 * Returns the index into `players` per slice. This is what broadcasts call
 * track dominance.
 */
export function dominance(players: LapPlayer[], count: number): Uint8Array {
  const out = new Uint8Array(count);
  if (players.length === 0) return out;
  const { length } = players[0];
  const edges = players.map((player) =>
    Array.from({ length: count + 1 }, (_, k) => player.timeAt((length * k) / count)),
  );
  for (let k = 0; k < count; k += 1) {
    let best = Infinity;
    for (let p = 0; p < players.length; p += 1) {
      const took = edges[p][k + 1] - edges[p][k];
      if (took < best - 1e-6) {
        best = took;
        out[k] = p;
      }
    }
  }
  return out;
}
