/** Where a lap goes over itself. Of all of them, only Suzuka does. */

import type { Road } from "@/lib/ghost/road";
import type { RoadField } from "./build";
import type { Ground } from "./ground";
import { BIT } from "./overhead";
import { Solid, type Point } from "./solids";

/** Metres of lap apart, and of height, before it is another road and not a bend in this one. */
const APART_M = 200;
const HEADROOM_M = 2.5;
const DECK_M = 1.2;
/** Taller than the steel barrier, and this far in front of it, so there is only ever one of them to see. */
const PARAPET_M = 1.12;
const INSIDE_M = -0.08;
const REACH_M = 70;

export interface Crossover {
  /** Road samples: the middle of the bridge, and the road under it. */
  over: number;
  under: number;
  /** First and last sample with nothing but air below, at the left edge and at the right. They can run past the line. */
  gap: [left: [number, number], right: [number, number]];
}

const edge = (road: Road, i: number, side: -1 | 1) =>
  (side === -1 ? road.halfLeft[i] + road.wallLeft[i] : road.halfRight[i] + road.wallRight[i]);

export function findCrossovers(road: Road, field: RoadField): Crossover[] {
  const { count, center, right, spacing } = road;
  const wrap = (i: number) => ((i % count) + count) % count;
  const out: Crossover[] = [];
  for (let i = 0; i < count; i += 1) {
    const x = center[i * 3], y = center[i * 3 + 1], z = center[i * 3 + 2];
    if (field.otherRoad(x, z, i, APART_M) > spacing * 1.6 || out.some(({ over }) => Math.abs(over - i) * spacing < APART_M)) continue;
    let under = -1, nearest = Infinity;
    for (let j = 0; j < count; j += 1) {
      const along = Math.abs(j - i);
      if (Math.min(along, count - along) * spacing < APART_M) continue;
      const away = Math.hypot(center[j * 3] - x, center[j * 3 + 2] - z);
      if (away < nearest) [nearest, under] = [away, j];
    }
    if (under < 0 || y - center[under * 3 + 1] < HEADROOM_M) continue;
    const reach = Math.round(REACH_M / spacing);
    /** Is the edge of the top road at sample `k` above the bottom road, or what is beside it? */
    const clear = (k: number, side: -1 | 1) => {
      const n = wrap(k), lat = side * edge(road, n, side);
      const ex = center[n * 3] + right[n * 3] * lat, ez = center[n * 3 + 2] + right[n * 3 + 2] * lat;
      let best = Infinity, across = 0, at = under;
      for (let j = under - reach; j <= under + reach; j += 1) {
        const m = wrap(j), dx = ex - center[m * 3], dz = ez - center[m * 3 + 2], away = dx * dx + dz * dz;
        if (away < best) [best, across, at] = [away, dx * right[m * 3] + dz * right[m * 3 + 2], m];
      }
      return Math.abs(across) < edge(road, at, across > 0 ? 1 : -1) + 1.4;
    };
    const gap = ([-1, 1] as const).map((side): [number, number] => {
      // The edges of a bridge at an angle are not over the road at the same place.
      let from = i, to = i;
      for (let k = 0; k <= reach && !clear(from, side); k += 1) from = i + (k % 2 ? 1 : -1) * Math.ceil(k / 2);
      to = from;
      while (from > i - reach && clear(from - 1, side)) from -= 1;
      while (to < i + reach && clear(to + 1, side)) to += 1;
      return [from, to];
    }) as Crossover["gap"];
    out.push({ over: i, under, gap });
  }
  return out;
}

/** Is there a road below this edge of this one, where there would be a bank? */
export function overAir(crossovers: readonly Crossover[], count: number, i: number, side: -1 | 1): boolean {
  return crossovers.some(({ gap }) => {
    const [from, to] = gap[side === -1 ? 0 : 1];
    return [i - count, i, i + count].some((k) => k >= from && k <= to);
  });
}

/** The bridge itself: its underside, a parapet each side, and a wall at each end holding the bank back. */
export function buildCrossovers(crossovers: readonly Crossover[], road: Road, ground: Ground): Solid {
  const out = new Solid();
  const { count, center, right } = road;
  for (const { gap } of crossovers) {
    const at = (k: number, side: -1 | 1, beyond: number, up: number): Point => {
      const n = ((Math.round(k) % count) + count) % count, lat = side * (edge(road, n, side) + beyond);
      return [center[n * 3] + right[n * 3] * lat, center[n * 3 + 1] + road.rise(n, lat) + up, center[n * 3 + 2] + right[n * 3 + 2] * lat];
    };
    ([-1, 1] as const).forEach((side, s) => {
      const [from, to] = gap[s];
      for (let k = from - 1; k <= to; k += 1) {
        const strip = (b0: number, y0: number, b1: number, y1: number) =>
          out.quad(at(k, side, b0, y0), at(k + 1, side, b0, y0), at(k + 1, side, b1, y1), at(k, side, b1, y1), BIT.concrete, 0.2,
            [k * road.spacing, y0, (k + 1) * road.spacing, y0, (k + 1) * road.spacing, y1 + 0.01, k * road.spacing, y1 + 0.01]);
        strip(INSIDE_M, -0.1, INSIDE_M, PARAPET_M);
        strip(INSIDE_M, PARAPET_M, 0.36, PARAPET_M);
        strip(0.36, PARAPET_M, 0.36, -DECK_M);
      }
    });
    const [left, rightGap] = gap;
    const share = ([from, to]: [number, number], t: number) => from - 1 + (to - from + 2) * t;
    const strips = 10;
    for (let k = 0; k < strips; k += 1) {
      const a = k / strips, b = (k + 1) / strips;
      out.quad(at(share(left, a), -1, 0.36, -DECK_M), at(share(left, b), -1, 0.36, -DECK_M), at(share(rightGap, b), 1, 0.36, -DECK_M), at(share(rightGap, a), 1, 0.36, -DECK_M), BIT.concrete, 0.7);
    }
    for (const t of [0, 1]) {
      const a = at(share(left, t), -1, 0.36, -DECK_M + 0.1), b = at(share(rightGap, t), 1, 0.36, -DECK_M + 0.1);
      const down = ([x, , z]: Point): Point => [x, ground.heightAt(x, z) - 1.5, z];
      out.quad(down(a), down(b), b, a, BIT.concrete, 0.45);
    }
  }
  return out;
}
