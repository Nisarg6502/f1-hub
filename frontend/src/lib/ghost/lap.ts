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

const MAX_RPM = 12_700;
/** Drivers change up about here. */
const SHIFT_RPM = 12_000;
/** The feed looks at the gear about four times a second, so a change is recorded up to this late. */
const LATE_S = 0.4;
/** Distances are stored in decimetres, so the real one is within this of it, metres. */
const S_ROUNDING = 0.05;
/** Seconds a car goes on drifting across the road once its lap is over. */
const DRIFT_S = 0.6;

/**
 * A smooth curve through points that need not be evenly spaced in time.
 *
 * The natural cubic spline: not only the value but how fast it changes, and how
 * fast that does, run on from one stored sample to the next. There are only
 * five samples a second, and anything less shows as a twitch at each of them.
 */
class Curve {
  /** How fast the value is changing at each point. */
  private readonly slope: Float64Array;

  /** `onward`: it never goes back, so nor may anything between two points. */
  constructor(private readonly at: Float64Array, private readonly value: Float64Array, onward = false) {
    const n = at.length;
    const bend = new Float64Array(n);
    // The usual sweep down and back up for a tridiagonal system.
    const upper = new Float64Array(n);
    for (let i = 1; i < n - 1; i += 1) {
      const before = at[i] - at[i - 1], after = at[i + 1] - at[i];
      const share = before / (before + after);
      const pivot = share * upper[i - 1] + 2;
      upper[i] = (share - 1) / pivot;
      const slopes = (value[i + 1] - value[i]) / after - (value[i] - value[i - 1]) / before;
      bend[i] = ((6 * slopes) / (before + after) - share * bend[i - 1]) / pivot;
    }
    for (let i = n - 2; i >= 0; i -= 1) bend[i] = upper[i] * bend[i + 1] + bend[i];
    this.slope = Float64Array.from({ length: n }, (_, i) => {
      const k = Math.min(i, n - 2), h = at[k + 1] - at[k], whole = (value[k + 1] - value[k]) / h;
      return i === k ? whole - (h * (2 * bend[k] + bend[k + 1])) / 6 : whole + (h * (bend[k] + 2 * bend[k + 1])) / 6;
    });
    if (!onward) return;
    // A car that stops makes the curve ripple through where it stood, a hand's
    // breadth back and forth. This much slope and no more keeps it going one way.
    for (let i = 0; i < n; i += 1) {
      const before = i > 0 ? (value[i] - value[i - 1]) / (at[i] - at[i - 1]) : Infinity;
      const after = i < n - 1 ? (value[i + 1] - value[i]) / (at[i + 1] - at[i]) : Infinity;
      this.slope[i] = Math.max(0, Math.min(this.slope[i], 3 * Math.max(0, Math.min(before, after))));
    }
  }

  private segment(t: number): number {
    let lo = 0, hi = this.at.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (this.at[mid] <= t) lo = mid;
      else hi = mid;
    }
    return lo;
  }

  valueAt(t: number): number {
    const i = this.segment(t), h = this.at[i + 1] - this.at[i], u = (t - this.at[i]) / h, v = 1 - u;
    return (1 + 2 * u) * v * v * this.value[i] + u * v * v * h * this.slope[i]
      + (3 - 2 * u) * u * u * this.value[i + 1] - u * u * v * h * this.slope[i + 1];
  }

  slopeAt(t: number): number {
    const i = this.segment(t), h = this.at[i + 1] - this.at[i], u = (t - this.at[i]) / h, v = 1 - u;
    return (6 * u * v * (this.value[i + 1] - this.value[i])) / h
      + v * (v - 2 * u) * this.slope[i] + u * (u - 2 * v) * this.slope[i + 1];
  }
}

/** The smoothest run of distances that would still have been rounded to these. */
function unround(stored: Float64Array): Float64Array {
  let out = Float64Array.from(stored);
  for (let pass = 0; pass < 12; pass += 1) {
    const from = out;
    out = Float64Array.from(from);
    for (let i = 2; i < stored.length - 3; i += 1) {
      const fitted = (-3 * (from[i - 2] + from[i + 2]) + 12 * (from[i - 1] + from[i + 1]) + 17 * from[i]) / 35;
      out[i] = Math.max(stored[i] - S_ROUNDING, Math.min(stored[i] + S_ROUNDING, fitted));
    }
  }
  // Standing still, what is left of the rounding must not have it creep back.
  for (let i = 1; i < out.length; i += 1) if (stored[i] >= stored[i - 1]) out[i] = Math.max(out[i], out[i - 1]);
  return out;
}

export class LapPlayer {
  readonly seconds: number;
  readonly count: number;
  private readonly dt: number;
  private readonly along: Curve;
  private readonly across: Curve;
  private readonly v: Float32Array;
  private readonly gears: readonly (readonly [number, number])[];
  /** m/s over the line, at the start of the lap and at the end of it. */
  readonly inSpeed: number;
  private readonly outSpeed: number;

  constructor(
    readonly lap: GhostLap,
    dt: number,
    readonly length: number,
    private readonly ratios: Record<string, number>,
  ) {
    this.dt = dt;
    this.seconds = lap.seconds;
    this.count = lap.s_dm.length;
    this.v = Float32Array.from(lap.v);
    // The last sample sits on the lap time, off the grid. Where it falls right
    // after the one before, a few centimetres of rounding between the two would
    // be metres a second, so that one goes.
    const last = this.count - 1;
    const kept = Array.from({ length: this.count }, (_, i) => i)
      .filter((i) => i !== last - 1 || last < 3 || this.seconds - i * dt > dt * 0.5);
    const at = Float64Array.from(kept, (i) => this.timeOf(i));
    this.along = new Curve(at, unround(Float64Array.from(kept, (i) => lap.s_dm[i] / 10)), true);
    this.across = new Curve(at, Float64Array.from(kept, (i) => lap.lat_cm[i] / 100));
    this.inSpeed = Math.max(1, this.along.slopeAt(0));
    this.outSpeed = Math.max(1, this.along.slopeAt(this.seconds));
    this.gears = this.whenChanged();
  }

  /**
   * The gear changes, put back to when they must have happened.
   *
   * By the time a change up is recorded the old gear would have been doing well
   * over the revs anybody uses, and by the time one down is, sometimes the new
   * one would. The speed says when each was at the usual figure.
   */
  private whenChanged(): (readonly [number, number])[] {
    const { gears } = this.lap;
    const out: [number, number][] = [];
    const revs = (gear: number, t: number) => this.speedAt(t) * this.ratioOf(gear);
    gears.forEach(([recorded, gear], i) => {
      let at = recorded;
      if (i > 0) {
        const from = gears[i - 1][1];
        const first = Math.max(out[i - 1][0] + 0.06, recorded - LATE_S);
        const last = Math.min((gears[i + 1]?.[0] ?? this.seconds) - 0.06, recorded + LATE_S / 2);
        if (gear > from) while (at - 0.01 > first && revs(from, at) > SHIFT_RPM) at -= 0.01;
        else while (at + 0.01 < last && revs(gear, at) > SHIFT_RPM) at += 0.01;
      }
      out.push([at, gear]);
    });
    return out;
  }

  private ratioOf(gear: number): number {
    return this.ratios[String(gear)] ?? 40;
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
    if (t <= 0) return this.inSpeed * t;
    if (t >= this.seconds) return this.length + this.outSpeed * (t - this.seconds);
    return this.along.valueAt(t);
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
    // Outside the lap it carries on across the road the way it was going, and settles.
    const drift = (from: number, for_: number) =>
      this.across.valueAt(from) + this.across.slopeAt(from) * Math.sign(for_) * DRIFT_S * (1 - Math.exp(-Math.abs(for_) / DRIFT_S));
    if (t <= 0) return drift(0, t);
    if (t >= this.seconds) return drift(this.seconds, t - this.seconds);
    return this.across.valueAt(t);
  }

  speedAt(t: number): number {
    return this.channel(this.v, t);
  }

  gearAt(t: number): number {
    const { gears } = this;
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
    const revs = this.speedAt(t) * this.ratioOf(this.gearAt(t));
    // Still climbing at the top, if ever more slowly: a note that sticks there sounds broken.
    const over = MAX_RPM - SHIFT_RPM;
    return Math.max(4200, revs > SHIFT_RPM ? SHIFT_RPM + over * Math.tanh((revs - SHIFT_RPM) / (over * 1.6)) : revs);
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
    if (s <= 0) return s / this.inSpeed;
    if (s >= this.length) return this.seconds + (s - this.length) / this.outSpeed;
    let a = 0;
    let b = this.seconds;
    for (let k = 0; k < 26; k += 1) {
      const mid = (a + b) / 2;
      if (this.along.valueAt(mid) < s) a = mid;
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
