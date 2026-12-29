/**
 * Driving model for "beat the ghost".
 *
 * An arcade car with honest limits. It cannot spin, because losing a lap to a
 * keyboard's idea of steering is not fun, but how fast it can go round any
 * corner comes from the same three things that limit the real one: tyre grip
 * that grows with downforce, braking that shares that grip, and an engine that
 * runs out of puff against drag.
 *
 * The grip level is not a number somebody liked. `calibrate` solves it per
 * circuit so that a perfect lap in this car takes as long as the real pole lap
 * did, which is what makes the ghost a fair opponent everywhere.
 *
 * Pure functions and plain objects: no three.js, no DOM, so a bot can drive
 * every circuit in a unit test.
 */

import type { LapPlayer } from "./lap";
import type { Road } from "./road";

export interface CarSpec {
  /** Tyre grip multiplier, averaged over the lap. Solved by `calibrate`. */
  grip: number;
  /**
   * The same, at each road sample. No single number fits a whole circuit: real
   * cars find far more grip in one corner than the next, from camber, surface,
   * tyre temperature and how much downforce the corner lets them use.
   */
  local: Float32Array;
  /** Speed at which drive and drag balance, m/s. From the round's real top speed. */
  topSpeed: number;
}

/** Usable engine power per kilo, W/kg. */
const POWER = 800;
/** Traction limit off slow corners, m/s2. */
const TRACTION = 13.5;
const LATERAL_BASE = 19.5;
const LATERAL_AERO = 0.0056;
const BRAKE_BASE = 17;
const BRAKE_AERO = 0.0046;
/** Bounds on the fitted grip. Outside them it is GPS noise, not a corner. */
const MIN_GRIP = 0.6;
const MAX_GRIP = 4;
const GRAVITY = 9.81;
/** Tightest the wheels can physically turn the car, 1/m. */
const MAX_LOCK = 1 / 6.2;
/** How far past the white line a kerb still counts as road. */
export const KERB_M = 1.1;

export interface DriveInput {
  /** -1 full left, 1 full right. */
  steer: number;
  throttle: number;
  brake: number;
}

export interface DriveState {
  x: number;
  y: number;
  z: number;
  /** World heading, radians: atan2(z, x). Increases turning right. */
  heading: number;
  /** m/s. */
  speed: number;
  /** Smoothed steering, -1..1. */
  steer: number;
  /** How fast the wheel is being turned, per second. */
  hands: number;
  throttle: number;
  brake: number;
  /** Share of the available cornering grip in use, 0..1+. */
  load: number;
  gear: number;
  /** Seconds of drive still cut by the last gear change. */
  shift: number;
  index: number;
  s: number;
  lat: number;
  onGrass: boolean;
  /** Set for one step when the car touches a barrier; the closing speed. */
  impact: number;
  /** Total metres of progress, which unlike `s` never wraps. */
  progress: number;
}

/** Cornering the tyres can hold at speed `v`, at road sample `i`. */
export function lateralLimit(spec: CarSpec, v: number, i: number): number {
  return spec.local[i] * (LATERAL_BASE + LATERAL_AERO * v * v);
}

export function brakeLimit(spec: CarSpec, v: number): number {
  // Braking scales with the square root of the grip multiplier: a circuit where
  // the calibrated car corners 20% harder should not also stop 20% shorter, or
  // tracks with no fast corners end up with cartoon braking zones.
  return Math.sqrt(spec.grip) * (BRAKE_BASE + BRAKE_AERO * v * v);
}

function dragCoefficient(spec: CarSpec): number {
  return POWER / spec.topSpeed ** 3;
}

export function driveLimit(spec: CarSpec, v: number): number {
  return Math.min(TRACTION, POWER / Math.max(v, 8));
}

export function dragAt(spec: CarSpec, v: number): number {
  return dragCoefficient(spec) * v * v + 0.15;
}

/* ------------------------------------------------------------------ */
/* The ideal lap                                                       */
/* ------------------------------------------------------------------ */

export interface IdealLap {
  /** Fastest sensible speed at each road sample, m/s. */
  speed: Float32Array;
  /** Racing line, metres right of centre, at each road sample. */
  line: Float32Array;
  /** Curvature of the racing line itself, 1/m, positive right. */
  bend: Float32Array;
  seconds: number;
}

/** The pole lap's line, sampled on the road's own grid and smoothed. */
export function racingLine(road: Road, pole: LapPlayer): Float32Array {
  const raw = new Float32Array(road.count);
  // One forward sweep in time, rather than an inverse lookup per sample.
  let k = 0;
  const step = 0.02;
  let previousS = pole.distanceAt(0);
  let previousLat = pole.lateralAt(0);
  for (let t = step; t <= pole.seconds + step && k < road.count; t += step) {
    const s = pole.distanceAt(Math.min(t, pole.seconds));
    const lat = pole.lateralAt(Math.min(t, pole.seconds));
    while (k < road.count && k * road.spacing <= s) {
      const u = s > previousS ? (k * road.spacing - previousS) / (s - previousS) : 0;
      raw[k] = previousLat + (lat - previousLat) * Math.max(0, Math.min(1, u));
      k += 1;
    }
    previousS = s;
    previousLat = lat;
  }
  for (; k < road.count; k += 1) raw[k] = previousLat;

  const out = new Float32Array(road.count);
  const reach = Math.round(12 / road.spacing);
  for (let i = 0; i < road.count; i += 1) {
    let sum = 0;
    let weight = 0;
    for (let j = -reach; j <= reach; j += 1) {
      const w = 1 - Math.abs(j) / (reach + 1);
      sum += raw[(i + j + road.count) % road.count] * w;
      weight += w;
    }
    const edgeRight = road.halfRight[i] - 1;
    const edgeLeft = -(road.halfLeft[i] - 1);
    out[i] = Math.max(edgeLeft, Math.min(edgeRight, sum / weight));
  }
  return out;
}

interface LineShape {
  line: Float32Array;
  bend: Float32Array;
  /** Metres of racing line per road sample. */
  stride: Float32Array;
  grade: Float32Array;
}

export function lineShape(road: Road, pole: LapPlayer): LineShape {
  const line = racingLine(road, pole);
  const n = road.count;
  const x = new Float32Array(n);
  const y = new Float32Array(n);
  const z = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    x[i] = road.center[i * 3] + road.right[i * 3] * line[i];
    y[i] = road.center[i * 3 + 1] + road.right[i * 3 + 1] * line[i];
    z[i] = road.center[i * 3 + 2] + road.right[i * 3 + 2] * line[i];
  }
  const bend = new Float32Array(n);
  const stride = new Float32Array(n);
  const grade = new Float32Array(n);
  const reach = Math.max(2, Math.round(9 / road.spacing));
  for (let i = 0; i < n; i += 1) {
    const a = (i - reach + n) % n;
    const b = (i + reach) % n;
    const j = (i + 1) % n;
    stride[i] = Math.hypot(x[j] - x[i], z[j] - z[i]);
    const ax = x[i] - x[a];
    const az = z[i] - z[a];
    const bx = x[b] - x[i];
    const bz = z[b] - z[i];
    const la = Math.hypot(ax, az) || 1;
    const lb = Math.hypot(bx, bz) || 1;
    // Angle between the chords in and out, over their mean length: the
    // curvature of the circle through three points on the line.
    bend[i] = Math.atan2(ax * bz - az * bx, ax * bx + az * bz) / ((la + lb) / 2);
    grade[i] = (y[b] - y[a]) / (la + lb);
  }
  return { line, bend, stride, grade };
}

function solve(shape: LineShape, spec: CarSpec): { speed: Float32Array; seconds: number } {
  const n = shape.line.length;
  const speed = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    const k = Math.abs(shape.bend[i]);
    // k v^2 = grip (base + aero v^2)  =>  v^2 = grip base / (k - grip aero)
    const grip = spec.local[i];
    const room = k - grip * LATERAL_AERO;
    speed[i] =
      room > 1e-6
        ? Math.min(spec.topSpeed, Math.sqrt((grip * LATERAL_BASE) / room))
        : spec.topSpeed;
  }
  const share = (i: number, v: number) => {
    const used = Math.min(1, (Math.abs(shape.bend[i]) * v * v) / lateralLimit(spec, v, i));
    return Math.max(0.18, Math.sqrt(1 - used * used));
  };
  // Twice round each way, so the lap joins up with itself at the line.
  for (let k = 2 * n - 1; k >= 0; k -= 1) {
    const i = k % n;
    const j = (i + 1) % n;
    const v = speed[j];
    const a = brakeLimit(spec, v) * share(j, v) + dragAt(spec, v) + GRAVITY * shape.grade[j];
    speed[i] = Math.min(speed[i], Math.sqrt(v * v + 2 * a * shape.stride[i]));
  }
  for (let k = 0; k < 2 * n; k += 1) {
    const i = k % n;
    const j = (i + 1) % n;
    const v = speed[i];
    const a = driveLimit(spec, v) * share(i, v) - dragAt(spec, v) - GRAVITY * shape.grade[i];
    speed[j] = Math.min(speed[j], Math.sqrt(Math.max(25, v * v + 2 * a * shape.stride[i])));
  }
  let seconds = 0;
  for (let i = 0; i < n; i += 1) {
    seconds += shape.stride[i] / Math.max(4, (speed[i] + speed[(i + 1) % n]) / 2);
  }
  return { speed, seconds };
}

/** Average over `reach` samples either side, weighted, on a closed loop. */
function blur(values: Float32Array, weights: Float32Array, reach: number, fallback: number): Float32Array {
  const n = values.length;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    // A little of the lap average, so a long straight has something to go on.
    let sum = fallback * 0.02;
    let weight = 0.02;
    for (let j = -reach; j <= reach; j += 1) {
      const k = (i + j + n) % n;
      const w = weights[k] * (1 - Math.abs(j) / (reach + 1));
      sum += values[k] * w;
      weight += w;
    }
    out[i] = sum / weight;
  }
  return out;
}

/**
 * Take the steps out. Where the weights begin, at the end of a straight, `blur`
 * goes from the lap's average to a corner's own figure within a few metres, and
 * a car that doubles its grip half-way through turning in jerks round.
 */
function graded(values: Float32Array, reach: number): Float32Array {
  const n = values.length;
  return values.map((_, i) => {
    let sum = 0;
    let weight = 0;
    for (let j = -reach; j <= reach; j += 1) {
      const w = reach + 1 - Math.abs(j);
      sum += values[(i + j + n) % n] * w;
      weight += w;
    }
    return sum / weight;
  });
}

/**
 * Find the car that would do this lap the way the pole car did.
 *
 * Grip is fitted corner by corner: guess, solve the lap, and wherever the answer
 * is slower through a corner than the real car was, give that corner more. Then
 * the whole lot is scaled so a perfect lap takes `pole.seconds * target`.
 *
 * `target` is slightly under 1: a perfect lap should just beat pole, because
 * nobody drives a perfect lap.
 */
export function calibrate(
  road: Road,
  pole: LapPlayer,
  topSpeedKmh: number,
  target = 0.985,
): { spec: CarSpec; ideal: IdealLap } {
  const shape = lineShape(road, pole);
  const topSpeed = (topSpeedKmh / 3.6) * 1.03;
  const n = road.count;
  const real = Float32Array.from({ length: n }, (_, i) => pole.speedAtDistance(i * road.spacing) / 3.6 / target);

  let spec: CarSpec = { grip: 1.5, local: new Float32Array(n).fill(1.5), topSpeed };
  const reach = Math.round(35 / road.spacing);
  const ease = Math.round(30 / road.spacing);
  for (let round = 0; round < 14; round += 1) {
    const { speed } = solve(shape, spec);
    const wanted = new Float32Array(n);
    const weights = new Float32Array(n);
    let sum = 0;
    let weight = 0;
    for (let i = 0; i < n; i += 1) {
      const used = (Math.abs(shape.bend[i]) * speed[i] ** 2) / lateralLimit(spec, speed[i], i);
      const w = Math.max(0, used - 0.55);
      const change = Math.max(0.8, Math.min(1.25, (real[i] / speed[i]) ** 2));
      wanted[i] = Math.max(MIN_GRIP, Math.min(MAX_GRIP, spec.local[i] * change));
      weights[i] = w;
      sum += wanted[i] * w;
      weight += w;
    }
    const grip = weight > 0 ? sum / weight : spec.grip;
    spec = { grip, local: graded(blur(wanted, weights, reach, grip), ease), topSpeed };
  }

  const scaled = (by: number): CarSpec => ({ grip: spec.grip * by, local: spec.local.map((g) => g * by), topSpeed });
  let lo = 0.4;
  let hi = 2.5;
  for (let k = 0; k < 20; k += 1) {
    const by = (lo + hi) / 2;
    if (solve(shape, scaled(by)).seconds > pole.seconds * target) lo = by;
    else hi = by;
  }
  spec = scaled((lo + hi) / 2);
  const { speed, seconds } = solve(shape, spec);
  return { spec, ideal: { speed, line: shape.line, bend: shape.bend, seconds } };
}

/* ------------------------------------------------------------------ */
/* The car                                                             */
/* ------------------------------------------------------------------ */

export function spawn(road: Road, s: number, lat: number, speed: number): DriveState {
  const index = road.indexAt(s);
  const tx = road.tangent[index * 3];
  const tz = road.tangent[index * 3 + 2];
  return {
    x: road.center[index * 3] + road.right[index * 3] * lat,
    y: road.center[index * 3 + 1] + road.right[index * 3 + 1] * lat,
    z: road.center[index * 3 + 2] + road.right[index * 3 + 2] * lat,
    heading: Math.atan2(tz, tx),
    speed,
    steer: 0,
    hands: 0,
    throttle: 0,
    brake: 0,
    load: 0,
    gear: 1,
    shift: 0,
    index,
    s: index * road.spacing,
    lat,
    onGrass: false,
    impact: 0,
    progress: s,
  };
}

const approach = (value: number, target: number, step: number) =>
  value < target ? Math.min(target, value + step) : Math.max(target, value - step);

const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export interface DriveWorld {
  road: Road;
  spec: CarSpec;
  ratios: Record<string, number>;
}

/** Share of its speed a car loses in a second of rubbing along a barrier. */
const SCRAPE = 0.75;

/** How sharply the wheel settles where it is wanted, and how quickly hands get moving, per second. */
const REACH_RATE = 20;
const HAND_RATE = 32;

const UPSHIFT_RPM = 11_500;
const DOWNSHIFT_RPM = 7_600;

/** Advance the car by `dt` seconds. Mutates and returns `car`. */
export function step(car: DriveState, input: DriveInput, world: DriveWorld, dt: number): DriveState {
  const { road, spec } = world;
  const v = car.speed;

  // Quicker to straighten than to turn in, and calmer the faster you go: the
  // difference between a twitchy car and one a keyboard can place.
  const wanted = Math.max(-1, Math.min(1, input.steer));
  const easing = Math.sign(wanted) !== Math.sign(car.steer) || Math.abs(wanted) < Math.abs(car.steer);
  const quickest = easing ? 7 : 3.6 + 1.6 * Math.exp(-v / 30);
  // An arrow key is all or nothing. Hands are not: they start and stop gently,
  // and without that the car swings from one lock to the other like a gate.
  const wish = Math.max(-quickest, Math.min(quickest, (wanted - car.steer) * REACH_RATE));
  car.hands += (wish - car.hands) * (1 - Math.exp(-dt * HAND_RATE));
  car.steer = Math.max(-1, Math.min(1, car.steer + car.hands * dt));
  car.throttle = approach(car.throttle, input.throttle, 6 * dt);
  car.brake = approach(car.brake, input.brake, 9 * dt);

  const edge = car.lat > 0 ? road.halfRight[car.index] : road.halfLeft[car.index];
  // Where the barrier is right by the road there is no grass to slow you down,
  // so the last of the kerb does it: the dust and the marbles collect there.
  const room = (car.lat > 0 ? road.wallRight : road.wallLeft)[car.index] - 1.5;
  const beyond = Math.abs(car.lat) - edge - Math.min(KERB_M, Math.max(0, room));
  car.onGrass = beyond > 0;
  const surface = car.onGrass ? 0.42 : 1;

  const available = lateralLimit(spec, v, car.index) * surface;
  // Full lock asks for a touch more than the tyres have. The last few percent
  // is where they scrub, so holding the stick over costs speed.
  const asked = car.steer * Math.min(MAX_LOCK, (1.07 * available) / Math.max(v * v, 1));
  const demand = (Math.abs(asked) * v * v) / available;
  const bend = demand > 1 ? asked / demand : asked;
  car.load = demand;
  const used = Math.min(1, demand);
  const left = Math.max(0.22, Math.sqrt(1 - used * used));

  let a = 0;
  if (car.shift > 0) car.shift -= dt;
  else a += car.throttle * driveLimit(spec, v) * left * surface;
  a -= car.brake * brakeLimit(spec, v) * left * (car.onGrass ? 0.45 : 1);
  a -= dragAt(spec, v);
  a -= 1.6 * used * used; // tyre scrub
  if (demand > 1) a -= 9 * (demand - 1) * 4;
  a -= GRAVITY * road.tangent[car.index * 3 + 1];
  // The further off, the softer it gets: nobody saves time by going straight on.
  // At walking pace it lets go, or a car that has stopped there could never leave.
  if (car.onGrass) a -= 4 * Math.min(1, v / 9) + 0.16 * v * (1 + 1.3 * Math.min(1, Math.max(0, (beyond - 2.5) / 6)));
  car.speed = Math.max(0, v + a * dt);

  car.heading += bend * car.speed * dt;
  car.x += Math.cos(car.heading) * car.speed * dt;
  car.z += Math.sin(car.heading) * car.speed * dt;

  const before = car.s;
  let at = road.locate(car.x, car.z, car.index);

  // Barriers. The car slides along them; it loses what it was carrying into
  // the wall and is turned to face down the road.
  const side = at.lat > 0 ? 1 : -1;
  const limit = road.edgeAt(at.s, side) + road.wallAt(at.s, side) - 0.95;
  car.impact = 0;
  if (Math.abs(at.lat) > limit) {
    const tx = road.tangent[at.index * 3];
    const tz = road.tangent[at.index * 3 + 2];
    const roadHeading = Math.atan2(tz, tx);
    const into = Math.sin(wrapAngle(car.heading - roadHeading)) * side;
    if (into > 0) {
      car.impact = into * car.speed;
      car.speed *= Math.max(0.12, 1 - into * 3.2);
      car.heading = roadHeading - side * 0.02;
    }
    // Leaning on it all the way down the street is no way to save time.
    car.speed *= 1 - SCRAPE * dt;
    const over = Math.abs(at.lat) - limit;
    const flat = Math.hypot(tx, tz) || 1;
    car.x -= (-tz / flat) * side * over;
    car.z -= (tx / flat) * side * over;
    at = road.locate(car.x, car.z, at.index);
  }
  car.index = at.index;
  car.s = at.s;
  car.lat = at.lat;
  let moved = at.s - before;
  if (moved < -road.length / 2) moved += road.length;
  if (moved > road.length / 2) moved -= road.length;
  car.progress += moved;
  car.y = road.heightAt(at.s, at.lat);

  autoShift(car, world.ratios);
  return car;
}

function autoShift(car: DriveState, ratios: Record<string, number>) {
  if (car.shift > 0) return;
  const kmh = car.speed * 3.6;
  const rpm = (gear: number) => kmh * (ratios[String(gear)] ?? 40);
  if (car.gear < 8 && rpm(car.gear) > UPSHIFT_RPM) {
    car.gear += 1;
    car.shift = 0.03;
  } else if (car.gear > 1 && rpm(car.gear) < DOWNSHIFT_RPM && rpm(car.gear - 1) < UPSHIFT_RPM - 400) {
    car.gear -= 1;
  }
}

/** The gear a car at this speed would already be in. Used when it spawns moving. */
export function settleGear(car: DriveState, ratios: Record<string, number>) {
  for (let k = 0; k < 8; k += 1) {
    car.shift = 0;
    autoShift(car, ratios);
  }
  car.shift = 0;
}

/* ------------------------------------------------------------------ */
/* Help                                                                */
/* ------------------------------------------------------------------ */

/**
 * How hard to brake to make the corners ahead, 0..1.
 *
 * Looks down the road and asks, for every point within stopping distance,
 * whether the car can still get down to that point's speed.
 */
export function brakeAdvice(
  road: Road,
  spec: CarSpec,
  ideal: IdealLap,
  s: number,
  speed: number,
  pace = 0.97,
): number {
  const from = road.indexAt(s);
  let worst = 0;
  const reach = Math.min(road.count, Math.round((30 + speed * 2.6) / road.spacing));
  const usable = brakeLimit(spec, speed * 0.8) * 0.82;
  for (let k = 0; k < reach; k += 2) {
    const target = ideal.speed[(from + k) % road.count] * pace;
    const ahead = Math.max(0, k * road.spacing - speed * 0.06);
    const allowed = Math.sqrt(target * target + 2 * usable * ahead);
    worst = Math.max(worst, (speed - allowed) / 3);
  }
  return Math.min(1, Math.max(0, worst));
}

/**
 * A driver that follows the racing line. Used by the tests to prove every
 * circuit can be driven, and by the steering assist.
 */
export function autopilot(
  car: DriveState,
  world: DriveWorld,
  ideal: IdealLap,
  pace = 0.97,
): DriveInput {
  const { road, spec } = world;
  const lead = 6 + car.speed * 0.28;
  const i = road.indexAt(car.s + lead);
  const tx = road.center[i * 3] + road.right[i * 3] * ideal.line[i];
  const tz = road.center[i * 3 + 2] + road.right[i * 3 + 2] * ideal.line[i];
  const dx = tx - car.x;
  const dz = tz - car.z;
  const angle = wrapAngle(Math.atan2(dz, dx) - car.heading);
  // Pure pursuit: the arc through the target has curvature 2 sin(angle) / d.
  const want = (2 * Math.sin(angle)) / Math.max(1, Math.hypot(dx, dz));
  const full = Math.min(MAX_LOCK, (1.07 * lateralLimit(spec, car.speed, car.index)) / Math.max(car.speed ** 2, 1));
  const steer = Math.max(-1, Math.min(1, want / full));
  const brake = brakeAdvice(road, spec, ideal, car.s, car.speed, pace);
  const target = ideal.speed[road.indexAt(car.s + car.speed * 0.05)] * pace;
  const throttle = brake > 0.02 ? 0 : Math.max(0, Math.min(1, (target - car.speed) / 2 + 0.4));
  return { steer, throttle, brake };
}
