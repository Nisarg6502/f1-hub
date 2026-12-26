/**
 * Grandstands, built along the line their front row sits on.
 *
 * Where the map has them they follow the real footprint, curve and all. A
 * street circuit puts its stands up for the weekend, so nobody has mapped them;
 * those go where the straights and the big stops are.
 */

import type { Road } from "@/lib/ghost/road";
import type { GhostSurroundings } from "@/lib/ghost/surroundings";
import type { LapPlayer } from "@/lib/ghost/lap";
import { brakingZones, type RoadField } from "./build";
import type { Ground, LandMap } from "./ground";
import { Solid, type Point } from "./solids";

/** What the pieces are made of. The material reads these. */
export const PART = { concrete: 0, seat: 1, cladding: 2, roof: 3, steel: 4, tread: 5 } as const;

export interface Stand {
  /** World x and z along the front, seats to the left of travel. */
  front: { x: number; z: number }[];
  depth: number[];
  height: number;
  roof: boolean;
  /** Metres round the lap of the road it looks at. */
  s: number;
  /** Put up for the weekend: scaffolding, and no back wall. */
  temporary: boolean;
}

export function mappedStands(map: GhostSurroundings, field: RoadField): Stand[] {
  return map.stands.map(({ p, d, h, roof }) => {
    const front = d.map((_, i) => ({ x: p[i * 2] / 10, z: -p[i * 2 + 1] / 10 }));
    const middle = front[Math.floor(front.length / 2)];
    const { index } = field.near(middle.x, middle.z);
    return { front, depth: d.map((v) => v / 10), height: h / 10, roof, temporary: false, s: Math.max(0, index) * field.road.spacing };
  });
}

/** Stands for a circuit whose own are not on the map. */
export function raiseStands(
  road: Road, field: RoadField, pole: LapPlayer, pits: -1 | 1, land: LandMap | null, blocked: (x: number, z: number) => boolean,
): Stand[] {
  const out: Stand[] = [];
  const spots: { s: number; side: -1 | 1; long: number }[] = [];
  for (let s = -250; s < 190; s += 58) spots.push({ s, side: pits === 1 ? -1 : 1, long: 52 });
  for (const zone of brakingZones(pole, 9)) {
    const side: -1 | 1 = road.curvature[road.indexAt(zone.apex)] > 0 ? -1 : 1;
    for (const offset of [-118, -66, 30]) spots.push({ s: zone.apex + offset, side, long: 44 });
  }
  const depth = 11;
  for (const { s: from, side, long } of spots) {
    const front: Stand["front"] = [];
    let clear = true;
    const count = Math.round(long / 5);
    for (let k = 0; k <= count && clear; k += 1) {
      // Seats to the left of travel, whichever side of the road it is on.
      const s = from + (side === 1 ? count - k : k) * 5;
      const i = road.indexAt(s);
      const lat = side * (road.edgeAt(s, side) + road.wallAt(s, side) + 3.4);
      const at = (more: number) => ({
        x: road.center[i * 3] + road.right[i * 3] * (lat + side * more), z: road.center[i * 3 + 2] + road.right[i * 3 + 2] * (lat + side * more),
      });
      front.push(at(0));
      if (Math.abs(road.curvature[i]) > 0.014) clear = false;
      for (const more of [0, depth / 2, depth + 1]) {
        const { x, z } = at(more);
        const what = land?.at(x, z);
        if (blocked(x, z) || (what && what.water > 0.3) || field.near(x, z).beyond < 2.2) clear = false;
      }
    }
    const middle = front[Math.floor(front.length / 2)];
    if (!clear || out.some(({ front: other }) => other.some((p) => Math.hypot(p.x - middle.x, p.z - middle.z) < 40))) continue;
    out.push({ front, depth: front.map(() => depth), height: 7.6, roof: false, temporary: true, s: ((from + long / 2) % road.length + road.length) % road.length });
  }
  return out;
}

const ROW_DEEP = 0.84;

/** Which way each point along the front faces: outward, towards the road. */
function outward({ front }: Stand): { x: number; z: number }[] {
  return front.map((_, i) => {
    const a = front[Math.max(0, i - 1)], b = front[Math.min(front.length - 1, i + 1)];
    const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    return { x: -(b.z - a.z) / l, z: (b.x - a.x) / l };
  });
}

/** Built on the slope, level across: a straight line through the ground's ends. */
function footing({ front }: Stand, out: readonly { x: number; z: number }[], long: readonly number[], ground: Ground): number[] {
  const n = front.length;
  const feet = front.map((p, i) => ground.heightAt(p.x - out[i].x * 3, p.z - out[i].z * 3));
  const start = (feet[0] + feet[Math.min(1, n - 1)]) / 2, end = (feet[n - 1] + feet[Math.max(0, n - 2)]) / 2;
  return long.map((l) => start + ((end - start) * l) / Math.max(1, long[n - 1]));
}

/** How far along the front each point is. */
function lengths({ front }: Stand): number[] {
  const long = [0];
  for (let i = 1; i < front.length; i += 1) long.push(long[i - 1] + Math.hypot(front[i].x - front[i - 1].x, front[i].z - front[i - 1].z));
  return long;
}

/** What a stand takes up, roof and all, a piece at a time because it follows the slope. */
export function standBlocks(stand: Stand, ground: Ground): { ring: number[]; top: number }[] {
  const { front, depth, height, roof } = stand;
  const out = outward(stand), base = footing(stand, out, lengths(stand), ground);
  const at = (i: number, deep: number) => [front[i].x - out[i].x * deep, front[i].z - out[i].z * deep];
  const lip = roof ? ROOF_LIP_M : 0;
  return front.slice(1).map((_, i) => ({
    ring: [...at(i, -lip), ...at(i + 1, -lip), ...at(i + 1, depth[i + 1] + 0.8), ...at(i, depth[i] + 0.8)],
    // Up to the front edge of the roof, or the heads of the back row.
    top: Math.max(base[i], base[i + 1]) + height + 1.5,
  }));
}

/** How far a roof reaches out past the front row. */
const ROOF_LIP_M = 2;

/** Every stand of a circuit: the structure, the people in it and its lights. */
export function buildStands(stands: readonly Stand[], ground: Ground, seed: () => number) {
  const frame = new Solid();
  const people = new Solid();
  const lights = new Solid();
  stands.forEach((stand, id) => {
    const { front, height, roof, temporary } = stand;
    const n = front.length;
    const out = outward(stand), long = lengths(stand), total = long[n - 1];
    const base = footing(stand, out, long, ground);
    const tone = seed();
    const at = (i: number, deep: number, up: number): Point => [front[i].x - out[i].x * deep, base[i] + up, front[i].z - out[i].z * deep];
    /** A band from one height and depth to another, all the way along. */
    const band = (d0: number, y0: number, d1: number, y1: number, part: number, into: Solid = frame, vary = tone) => {
      for (let i = 0; i < n - 1; i += 1) {
        const scale = (k: number, d: number) => (d * stand.depth[k]) / deep;
        into.quad(at(i, scale(i, d0), y0), at(i + 1, scale(i + 1, d0), y0), at(i + 1, scale(i + 1, d1), y1), at(i, scale(i, d1), y1), part, vary,
          [long[i], 0, long[i + 1], 0, long[i + 1], Math.hypot(d1 - d0, y1 - y0), long[i], Math.hypot(d1 - d0, y1 - y0)]);
      }
    };
    const deep = [...stand.depth].sort((a, b) => a - b)[Math.floor(n / 2)];
    const first = temporary ? 1.3 : 1.7;
    const top = height - (roof ? 3.4 : 0.6);
    const two = deep > 17 && top > 9;
    const tiers = two
      ? [{ from: 1.0, to: deep * 0.46, y: first, end: first + (top - first) * 0.36 }, { from: deep * 0.5, to: deep - 0.9, y: first + (top - first) * 0.36 + 2.5, end: top }]
      : [{ from: 1.0, to: deep - 0.9, y: first, end: top }];

    band(0, -3, 0, tiers[0].y + 0.75, PART.concrete);
    band(0, tiers[0].y + 0.75, 0.18, tiers[0].y + 0.75, PART.concrete);
    band(0.18, tiers[0].y + 0.75, 0.18, tiers[0].y - 0.2, PART.concrete);
    band(0.18, tiers[0].y - 0.2, 1.0, tiers[0].y, PART.tread);
    const profile: [number, number][] = [[0, tiers[0].y]];
    let row = Math.floor(tone * 90);
    tiers.forEach((tier, t) => {
      const rows = Math.max(3, Math.floor((tier.to - tier.from) / ROW_DEEP));
      const rise = Math.min(0.6, Math.max(0.16, (tier.end - tier.y) / rows));
      for (let k = 0; k < rows; k += 1) {
        const d = tier.from + k * ROW_DEEP, y = tier.y + k * rise;
        if (k) band(d, y - rise, d, y, PART.concrete);
        band(d, y, d + ROW_DEEP, y, PART.tread);
        // The seats, then whoever is in them.
        band(d + 0.56, y + 0.1, d + 0.7, y + 0.62, PART.seat);
        for (let i = 0; i < n - 1; i += 1) {
          const scale = (j: number) => ((d + 0.42) * stand.depth[j]) / deep;
          people.quad(at(i, scale(i), y), at(i + 1, scale(i + 1), y), at(i + 1, scale(i + 1), y + 2.05), at(i, scale(i), y + 2.05), row, stand.s,
            [long[i], 0, long[i + 1], 0, long[i + 1], 1, long[i], 1]);
        }
        row += 1;
      }
      const last: [number, number] = [tier.from + rows * ROW_DEEP, tier.y + (rows - 1) * rise];
      profile.push(last);
      if (t < tiers.length - 1) {
        const next = tiers[t + 1];
        band(last[0], last[1], next.from - 0.2, last[1], PART.tread);
        band(next.from - 0.2, last[1], next.from - 0.2, next.y + 0.9, PART.cladding);
        profile.push([next.from - 0.2, last[1]], [next.from - 0.2, next.y]);
      }
    });
    const [backD, backY] = profile[profile.length - 1];
    // The back: a parapet and cladding high up, open below, on posts.
    const wall = roof ? Math.max(backY + 1.2, height - 1.4) : backY + 1.25;
    band(backD, wall, backD, backY - 0.4, PART.cladding);
    band(backD + 0.12, backY - (temporary ? 0.3 : 1.6), backD + 0.12, wall, PART.cladding);
    if (!temporary && backY > 6.5) band(backD + 0.1, backY * 0.42, backD + 0.1, backY * 0.42 + 2.6, PART.cladding, frame, 1 - tone);
    band(backD, wall, backD + 0.12, wall, PART.cladding);

    // The two ends, closed off under the seats.
    for (const [i, way] of [[0, -1], [n - 1, 1]] as const) {
      for (let k = 0; k < profile.length - 1; k += 1) {
        const [d0, y0] = profile[k], [d1, y1] = profile[k + 1];
        if (d1 - d0 < 0.1) continue;
        const scale = stand.depth[i] / deep;
        const a = at(i, d0 * scale, -3), b = at(i, d1 * scale, -3), c = at(i, d1 * scale, y1 + 0.7), d = at(i, d0 * scale, y0 + 0.7);
        const uv = [d0, -3, d1, -3, d1, y1 + 0.7, d0, y0 + 0.7];
        if (way === 1) frame.quad(a, b, c, d, temporary ? PART.steel : PART.cladding, tone, uv);
        else frame.quad(b, a, d, c, temporary ? PART.steel : PART.cladding, tone, [uv[2], uv[3], uv[0], uv[1], uv[6], uv[7], uv[4], uv[5]]);
      }
    }
    const bays = Math.max(1, Math.round(total / (temporary ? 4 : 7.5)));
    for (let k = 0; k <= bays; k += 1) {
      const i = Math.min(n - 1, Math.round((k / bays) * (n - 1)));
      const scale = stand.depth[i] / deep;
      frame.beam(at(i, backD * scale + 0.2, -3), at(i, backD * scale + 0.2, roof ? height : backY), temporary ? 0.12 : 0.42, PART.steel, tone);
      frame.beam(at(i, backD * 0.55 * scale, -3), at(i, backD * 0.55 * scale, first + (backY - first) * 0.5), temporary ? 0.12 : 0.36, PART.steel, tone);
      frame.beam(at(i, 1.2, first - 0.5), at(i, backD * scale, backY - 0.6), temporary ? 0.14 : 0.5, PART.steel, tone);
      if (temporary) frame.beam(at(i, 1.2, -1), at(i, backD * scale, backY - 1), 0.08, PART.steel, tone);
      // A rail along the top and up each end stops nobody falling out of a drawing, but you miss it when it is not there.
      if (roof) {
        frame.beam(at(i, backD * scale + 0.2, height - 0.3), at(i, -1.4, height + 0.75), 0.34, PART.steel, tone);
        frame.beam(at(i, backD * scale + 0.2, height * 0.72), at(i, backD * 0.45 * scale, height + 0.2), 0.2, PART.steel, tone);
      }
    }
    if (roof) {
      const lip = 1.1;
      band(-ROOF_LIP_M, height + lip, deep + 0.8, height + 0.05, PART.roof);
      band(deep + 0.8, height - 0.2, -ROOF_LIP_M, height + lip - 0.3, PART.roof, frame, 1 - tone);
      band(-ROOF_LIP_M, height + lip - 0.55, -ROOF_LIP_M, height + lip + 0.25, PART.cladding, frame, tone);
      band(-1.94, height + lip + 0.25, -1.94, height + lip - 0.55, PART.steel);
      for (let d = 1; d < deep; d += 3.1) {
        const y = height + lip - 0.32 - ((d + 2) / (deep + 2.8)) * lip;
        band(d, y - 0.24, d, y, PART.steel);
      }
      for (let l = 1.5; l < total; l += 3.2) {
        const k = Math.min(n - 2, Math.max(0, long.findIndex((v) => v > l) - 1));
        const t = (l - long[k]) / Math.max(0.01, long[k + 1] - long[k]);
        const p = at(k, 0.2, height + lip - 0.72), q = at(k + 1, 0.2, height + lip - 0.72);
        const turn = Math.atan2(-(front[k + 1].z - front[k].z), front[k + 1].x - front[k].x);
        lights.box(p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t, 1.25, 0.08, 0.22, turn, 0, id);
      }
    }
  });
  return { frame: frame.build(), people: people.build(), lights: lights.build() };
}

/** Its footprint, and as far in front as it needs to see, for anything that has to keep out of the way. */
export function footprint(stand: Stand, clear = 0): number[] {
  const n = stand.front.length;
  const back = stand.front.map((p, i) => {
    const a = stand.front[Math.max(0, i - 1)], b = stand.front[Math.min(n - 1, i + 1)];
    const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    return { x: p.x + ((b.z - a.z) / l) * stand.depth[i], z: p.z - ((b.x - a.x) / l) * stand.depth[i] };
  });
  const front = clear === 0 ? stand.front : stand.front.map((p, i) => {
    const l = stand.depth[i] || 1, q = back[i];
    return { x: p.x + ((p.x - q.x) / l) * clear, z: p.z + ((p.z - q.z) / l) * clear };
  });
  return [...front, ...back.reverse()].flatMap((p) => [p.x, p.z]);
}

