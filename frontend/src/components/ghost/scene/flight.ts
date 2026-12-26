import type { LapPlayer } from "@/lib/ghost/lap";
import type { Road } from "@/lib/ghost/road";
import type { Skyline } from "./build";

/**
 * Where the helicopter flies.
 *
 * It follows the car from behind and to one side, looking down at it. Between
 * tall buildings that is often a view of a wall, so where one would be in the
 * way it works round to look along the street, or climbs to look over it. The
 * whole route is worked out once, so that it has started moving before the
 * building arrives rather than after.
 */

/** Metres from the car. */
export const REACH = 42.8;
/** How far round from straight behind, and how steeply down, given the choice. Radians. */
const TURN = 0.7;
const TILT = 0.653;
/** How far it drifts either side of that. */
const SWAY = 0.5;

const BIN_M = 10;
const TILTS = [TILT, 0.84, 1.02, 1.2, 1.36];
const TURN_STEP = 0.2;
/** Never past the car's shoulder: it looks ahead of the car, so it would be looking back. */
const TURNS = Array.from({ length: 15 }, (_, k) => -1.3 + k * TURN_STEP);
const SWEEP = [-1, -0.5, 0, 0.5, 1];
/** The road is planned for this far either side of the middle: nobody drives down the centre line. */
const LANES = [0, -2.2, 2.2];
/** Out of sight for less than this many seconds is a blink, and mostly the map of heights being careful. */
const BLINK = 0.3;
const LONG_TUNNEL_M = 150;
/** Places either side of a building where it may begin to move, or still be moving back. */
const NOTICE = 14;

export interface Flight {
  /** One of each for every `BIN_M` of the lap. */
  turn: Float32Array;
  tilt: Float32Array;
  sway: Float32Array;
  /** 1 where the car can be seen from it. */
  clear: Uint8Array;
  /** Tunnels too long to sit and wait over, metres. */
  under: readonly { from: number; to: number }[];
}

export interface Perch { turn: number; tilt: number; sway: number }

/** From the car to the helicopter, along each of the world's axes. */
export function perchOffset(yaw: number, tilt: number, out: { x: number; y: number; z: number }) {
  const level = Math.cos(tilt) * REACH;
  out.x = -Math.cos(yaw) * level;
  out.y = Math.sin(tilt) * REACH;
  out.z = -Math.sin(yaw) * level;
}

export function planFlight(road: Road, skyline: Skyline, pole: LapPlayer, tunnels: readonly { from: number; to: number }[]): Flight {
  const bins = Math.max(8, Math.floor(road.length / BIN_M));
  const offset = { x: 0, y: 0, z: 0 };
  const hidden = (k: number, turn: number, tilt: number): boolean => {
    const i = road.indexAt((k / bins) * road.length);
    perchOffset(Math.atan2(road.tangent[i * 3 + 2], road.tangent[i * 3]) + turn, tilt, offset);
    return LANES.some((lat) => {
      const x = road.center[i * 3] + road.right[i * 3] * lat, y = road.center[i * 3 + 1] + 0.6, z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat;
      return skyline.hides(x + offset.x, y + offset.y, z + offset.z, x, y, z);
    });
  };
  const flight: Flight = {
    turn: new Float32Array(bins).fill(TURN), tilt: new Float32Array(bins).fill(TILT),
    sway: new Float32Array(bins).fill(SWAY), clear: new Uint8Array(bins).fill(1),
    under: tunnels.filter(({ from, to }) => to - from > LONG_TUNNEL_M),
  };
  const open = Array.from({ length: bins }, (_, k) => SWEEP.every((way) => !hidden(k, TURN + way * SWAY, TILT)));
  if (!open.every(Boolean)) {
    const [turn, tilt] = route(open, hidden);
    flight.turn.set(eased(turn, 5));
    flight.tilt.set(eased(tilt, 5));
    const lost = Uint8Array.from({ length: bins }, (_, k) => Number(hidden(k, flight.turn[k], flight.tilt[k])));
    for (let k = 0; k < bins; k += 1) {
      if (!lost[k] || lost[(k + bins - 1) % bins]) continue;
      let run = 1;
      while (run < bins && lost[(k + run) % bins]) run += 1;
      const at = (n: number) => pole.timeAt(Math.min(road.length, (n / bins) * road.length));
      const seconds = k + run <= bins ? at(k + run) - at(k) : at(bins) - at(k) + at(k + run - bins);
      if (seconds > BLINK) for (let d = 0; d < run; d += 1) flight.clear[(k + d) % bins] = 0;
    }
    const room = Float32Array.from({ length: bins }, (_, k) => {
      let free = SWAY;
      while (free > 0.02 && SWEEP.some((way) => hidden(k, flight.turn[k] + way * free, flight.tilt[k]))) free -= 0.1;
      return Math.max(0, free);
    });
    // As little as anywhere near, so that easing in and out never overshoots.
    flight.sway.set(eased(room.map((_, k) => {
      let least = SWAY;
      for (let d = -6; d <= 6; d += 1) least = Math.min(least, room[(k + d + bins) % bins]);
      return least;
    }), 5));
  }
  for (let k = 0; k < bins; k += 1) {
    if (isUnder(tunnels, road, (k / bins) * road.length)) flight.clear[k] = 0;
  }
  return flight;
}

/** Is `s` metres round the lap inside one of these? One can run past the line. */
export function isUnder(tunnels: readonly { from: number; to: number }[], road: Road, s: number): boolean {
  return tunnels.some(({ from, to }) => (s > from && s < to) || s + road.length < to);
}

/** The least trouble all the way round, starting and ending in the same place. */
function route(open: readonly boolean[], hidden: (k: number, turn: number, tilt: number) => boolean): [Float32Array, Float32Array] {
  const bins = open.length, start = Math.max(0, open.indexOf(true));
  const across = TURNS.length, states = across * TILTS.length;
  const usual = Math.round((TURN - TURNS[0]) / TURN_STEP);
  // Out in the open there is nothing to look at, and looking is what takes the time.
  const asUsual = Float32Array.from({ length: states }, (_, n) => (n === usual ? 0 : Infinity));
  const quiet = open.map((_, k) => {
    for (let d = -NOTICE; d <= NOTICE; d += 1) if (!open[(k + d + bins * 2) % bins]) return false;
    return true;
  });
  const cost = (k: number): Float32Array => {
    if (quiet[k]) return asUsual;
    const blocked = Uint8Array.from({ length: states }, (_, n) => Number(hidden(k, TURNS[n % across], TILTS[Math.floor(n / across)])));
    return Float32Array.from({ length: states }, (_, n) => {
      const a = n % across, up = Math.floor(n / across);
      const beside = (a > 0 ? blocked[n - 1] : 1) + (a < across - 1 ? blocked[n + 1] : 1);
      return blocked[n] * 30 + beside * 6 + up * 1.2 + Math.abs(TURNS[a] - TURN) * 0.8;
    });
  };
  const from: Int16Array[] = [];
  const first = cost(start);
  const home = first.indexOf(Math.min(...first));
  let best = new Float32Array(states).fill(Infinity);
  best[home] = 0;
  for (let step = 1; step <= bins; step += 1) {
    const here = cost((start + step) % bins), next = new Float32Array(states).fill(Infinity), came = new Int16Array(states);
    for (let n = 0; n < states; n += 1) {
      const a = n % across, up = Math.floor(n / across);
      for (let da = -1; da <= 1; da += 1) {
        for (let du = -1; du <= 1; du += 1) {
          if (a + da < 0 || a + da >= across || up + du < 0 || up + du >= TILTS.length) continue;
          const m = n + da + du * across, total = best[m] + here[n] + (da ? 2.2 : 0) + (du ? 2.6 : 0);
          if (total < next[n]) {
            next[n] = total;
            came[n] = m;
          }
        }
      }
    }
    best = next;
    from.push(came);
  }
  const turn = new Float32Array(bins), tilt = new Float32Array(bins);
  let n = home;
  for (let step = bins; step >= 1; step -= 1) {
    const k = (start + step) % bins;
    turn[k] = TURNS[n % across];
    tilt[k] = TILTS[Math.floor(n / across)];
    n = from[step - 1][n];
  }
  return [turn, tilt];
}

/** Rounded off over a few places either side, all the way round the lap. */
function eased(values: Float32Array, reach: number): Float32Array {
  const count = values.length;
  return values.map((_, k) => {
    let sum = 0, weight = 0;
    for (let d = -reach; d <= reach; d += 1) {
      const w = reach + 1 - Math.abs(d);
      sum += values[(k + d + count) % count] * w;
      weight += w;
    }
    return sum / weight;
  });
}

/**
 * Move `out` towards where the helicopter should be when the car is `s` metres
 * round: all the way if `ease` is 1, not at all if it is 0.
 */
export function flightAt(flight: Flight, road: Road, s: number, out: Perch, ease = 1) {
  const count = flight.turn.length;
  const at = (((s % road.length) + road.length) % road.length / road.length) * count;
  const a = Math.floor(at) % count, b = (a + 1) % count, u = at - Math.floor(at);
  out.turn += (flight.turn[a] + (flight.turn[b] - flight.turn[a]) * u - out.turn) * ease;
  out.tilt += (flight.tilt[a] + (flight.tilt[b] - flight.tilt[a]) * u - out.tilt) * ease;
  out.sway += (flight.sway[a] + (flight.sway[b] - flight.sway[a]) * u - out.sway) * ease;
}

/** Can the car be seen from the air all the way from one place to another? */
export function clearFromAbove(flight: Flight, road: Road, from: number, to: number): boolean {
  const count = flight.clear.length;
  for (let k = Math.floor((from / road.length) * count); k <= Math.floor((to / road.length) * count); k += 1) {
    if (!flight.clear[((k % count) + count) % count]) return false;
  }
  return true;
}
