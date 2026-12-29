/** Things over the road, and things further off that you would know the place by. */

import type { Road } from "@/lib/ghost/road";
import { RAILS, type GhostSurroundings } from "@/lib/ghost/surroundings";
import type { Crossover } from "./crossover";
import type { Ground } from "./ground";
import { Solid, type Point } from "./solids";

/** What the pieces are made of. The material reads these. */
export const BIT = { concrete: 0, steel: 1, banner: 2, lamp: 3, fence: 4, hedge: 5, rail: 6, white: 7, flag: 8 } as const;

/** Bridges over the lap. Footbridges carry a banner; roads carry on past the fence. */
export function buildBridges(map: GhostSurroundings, road: Road, ground: Ground, crossovers: readonly Crossover[] = []): Solid {
  const out = new Solid();
  map.bridges.forEach(({ p, way, w, s, foot }, id) => {
    // On the map the lap is a bridge over itself. That one is built already, and it is the road.
    if (crossovers.some(({ under }) => Math.abs(under * road.spacing - s) < 25)) return;
    const i = road.indexAt(s);
    const x = p[0] / 10, z = -p[1] / 10, dx = way[0], dz = -way[1];
    // Clear of the wall on both sides, measured the way the bridge goes.
    const across = Math.max(0.35, Math.abs(dx * road.right[i * 3] + dz * road.right[i * 3 + 2]));
    const reach = Math.max(road.halfLeft[i] + road.wallLeft[i], road.halfRight[i] + road.wallRight[i]) / across + 2.5;
    const wide = w / 20, deck = road.center[i * 3 + 1] + 5.6, thick = foot ? 0.55 : 1.1;
    const at = (along: number, off: number, up: number): Point => [x + dx * along - dz * off, deck + up, z + dz * along + dx * off];
    const slab = (a: number, b: number, o0: number, o1: number, y0: number, y1: number, part: number) => {
      out.quad(at(a, o0, y0), at(b, o0, y0), at(b, o0, y1), at(a, o0, y1), part, id);
      out.quad(at(b, o1, y0), at(a, o1, y0), at(a, o1, y1), at(b, o1, y1), part, id);
      out.quad(at(a, o0, y1), at(b, o0, y1), at(b, o1, y1), at(a, o1, y1), part, id);
      out.quad(at(a, o1, y0), at(b, o1, y0), at(b, o0, y0), at(a, o0, y0), part, id);
    };
    slab(-reach, reach, -wide, wide, 0, thick, foot ? BIT.steel : BIT.concrete);
    for (const side of [-1, 1]) {
      const o = side * wide;
      if (foot) {
        // The banner faces whoever is coming.
        out.quad(at(-reach, o * 1.02, thick - 0.75), at(reach, o * 1.02, thick - 0.75), at(reach, o * 1.02, thick + 1.15), at(-reach, o * 1.02, thick + 1.15), BIT.banner, id,
          side === 1 ? [0, 0, reach * 2, 0, reach * 2, 1, 0, 1] : [reach * 2, 0, 0, 0, 0, 1, reach * 2, 1]);
        out.beam(at(-reach, o, thick + 2.6), at(reach, o, thick + 2.6), 0.1, BIT.steel);
        for (let a = -reach; a <= reach + 0.1; a += reach / 4) out.beam(at(a, o, thick), at(a, o, thick + 2.6), 0.09, BIT.steel);
      } else {
        slab(-reach - 12, reach + 12, o - 0.15, o + 0.15, thick, thick + 1.0, BIT.concrete);
      }
    }
    if (!foot) for (const side of [-1, 1]) slab(side * reach, side * (reach + 14), -wide, wide, side > 0 ? 0 : 0, thick, BIT.concrete);
    for (const side of [-1, 1]) {
      const a = side * (reach - 0.6);
      const feet = ground.heightAt(x + dx * a, z + dz * a) - 1;
      for (const o of [-wide * 0.75, wide * 0.75]) {
        const top = at(a, o, 0);
        out.beam([top[0], feet, top[2]], top, foot ? 0.42 : 0.95, foot ? BIT.steel : BIT.concrete, id);
      }
      if (foot) {
        // The stairs up to it.
        const turn = Math.atan2(-dz, dx);
        const far = at(side * (reach + 1.4), 0, 0);
        out.box(far[0], feet, far[2], 2.6, deck - feet + thick, wide * 2 + 1.6, turn, BIT.steel, id);
      }
    }
  });
  return out;
}

export interface Tunnel {
  from: number;
  to: number;
  height: number;
}

/** Where the lap goes under cover, and how high the ceiling is. */
export const tunnelsOf = (map: GhostSurroundings | null): Tunnel[] =>
  (map?.tunnels ?? []).map(([from, to]) => ({ from, to, height: to - from > 120 ? 5.4 : 6 }));

/** 0 in the open, 1 well inside a tunnel. */
export function coverAt(tunnels: readonly Tunnel[], s: number): number {
  let cover = 0;
  for (const { from, to } of tunnels) cover = Math.max(cover, Math.min(1, Math.max(0, (s - from) / 14)) * Math.min(1, Math.max(0, (to - s) / 14)));
  return cover;
}

/** Behind the fence, and in front of the nearest building: they stand 0.3 m past the barrier. */
const LINING_M = 0.25;

/** Walls, a ceiling and a line of lamps down each side of it. */
export function buildTunnels(tunnels: readonly Tunnel[], road: Road): { shell: Solid; lamps: Solid } {
  const shell = new Solid();
  const lamps = new Solid();
  for (const { from, to, height } of tunnels) {
    const steps = Math.max(2, Math.round((to - from) / 3.2));
    const at = (k: number, side: -1 | 0 | 1, up: number, inset = 0): Point => {
      const i = road.indexAt(from + ((to - from) * k) / steps);
      const lat = side === 0 ? 0 : side * ((side === 1 ? road.halfRight[i] + road.wallRight[i] : road.halfLeft[i] + road.wallLeft[i]) + LINING_M - inset);
      return [road.center[i * 3] + road.right[i * 3] * lat, road.center[i * 3 + 1] + up, road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat];
    };
    for (let k = 0; k < steps; k += 1) {
      const a = ((to - from) * k) / steps, b = ((to - from) * (k + 1)) / steps;
      for (const side of [-1, 1] as const) {
        shell.quad(at(k, side, -0.5), at(k + 1, side, -0.5), at(k + 1, side, height), at(k, side, height), BIT.concrete, 0.5, [a, 0, b, 0, b, height, a, height]);
        // The outside of it, for cameras that are not in it.
        shell.quad(at(k + 1, side, -2, -1), at(k, side, -2, -1), at(k, side, height + 1, -1), at(k + 1, side, height + 1, -1), BIT.concrete, 0.3, [b, 0, a, 0, a, height + 1, b, height + 1]);
        if (k % 2 === 0) {
          const p = at(k, side, height - 0.35, 1.5), q = at(k + 0.62, side, height - 0.35, 1.5);
          lamps.beam(p, [p[0] + (q[0] - p[0]), q[1], p[2] + (q[2] - p[2])], 0.24, BIT.lamp);
        }
      }
      shell.quad(at(k, 1, height), at(k + 1, 1, height), at(k + 1, -1, height), at(k, -1, height), BIT.concrete, 0.7, [0, a, 0, b, 14, b, 14, a]);
      shell.quad(at(k, -1, height + 1, -1), at(k + 1, -1, height + 1, -1), at(k + 1, 1, height + 1, -1), at(k, 1, height + 1, -1), BIT.concrete, 0.2, [0, a, 0, b, 14, b, 14, a]);
    }
    for (const k of [0, steps]) {
      shell.quad(at(k, -1, height), at(k, 1, height), at(k, 1, height + 1.6), at(k, -1, height + 1.6), BIT.concrete, 0.4);
      for (const side of [-1, 1] as const) shell.quad(at(k, side, -2), at(k, side, -2, -1), at(k, side, height + 1.6, -1), at(k, side, height + 1.6), BIT.concrete, 0.4);
    }
  }
  return { shell, lamps };
}

/** Fences, walls and hedges beyond the barrier. */
export function buildRails(map: GhostSurroundings, ground: Ground): Solid {
  const out = new Solid();
  const HEIGHT = { fence: 2.2, wall: 1.5, hedge: 1.9, rail: 0.9 };
  const PART = { fence: BIT.fence, wall: BIT.concrete, hedge: BIT.hedge, rail: BIT.rail };
  map.rails.forEach(({ k, p }, id) => {
    const kind = RAILS[k] ?? "fence";
    const height = HEIGHT[kind];
    let run = 0;
    for (let i = 0; i + 3 < p.length; i += 2) {
      const ax = p[i] / 10, az = -p[i + 1] / 10, bx = p[i + 2] / 10, bz = -p[i + 3] / 10;
      const long = Math.hypot(bx - ax, bz - az);
      const cuts = Math.max(1, Math.ceil(long / 9));
      for (let c = 0; c < cuts; c += 1) {
        const at = (t: number): [number, number] => [ax + (bx - ax) * t, az + (bz - az) * t];
        const [x0, z0] = at(c / cuts), [x1, z1] = at((c + 1) / cuts);
        const y0 = ground.heightAt(x0, z0), y1 = ground.heightAt(x1, z1);
        const u0 = run + (long * c) / cuts, u1 = run + (long * (c + 1)) / cuts;
        const uv = [u0, 0, u1, 0, u1, height, u0, height];
        const face = (o: number) => {
          const nx = (-(bz - az) / long) * o, nz = ((bx - ax) / long) * o;
          out.quad([x0 + nx, y0 - 0.4, z0 + nz], [x1 + nx, y1 - 0.4, z1 + nz], [x1 + nx, y1 + height, z1 + nz], [x0 + nx, y0 + height, z0 + nz], PART[kind], id * 0.37, uv);
        };
        if (kind === "hedge" || kind === "wall") {
          const half = kind === "hedge" ? 0.7 : 0.15;
          face(half);
          face(-half);
          const nx = (-(bz - az) / long) * half, nz = ((bx - ax) / long) * half;
          out.quad([x0 + nx, y0 + height, z0 + nz], [x1 + nx, y1 + height, z1 + nz], [x1 - nx, y1 + height, z1 - nz], [x0 - nx, y0 + height, z0 - nz], PART[kind], id * 0.37, uv);
        } else face(0);
      }
      run += long;
    }
  });
  return out;
}

/** Big wheels: Suzuka's, Singapore's and the one in Las Vegas are all on the map, with their heights. */
export function buildWheels(map: GhostSurroundings, ground: Ground): { frame: Solid; lamps: Solid } {
  const frame = new Solid();
  const lamps = new Solid();
  for (const mark of map.marks) {
    if (mark.kind !== "wheel") continue;
    const x = mark.p[0] / 10, z = -mark.p[1] / 10, y = ground.heightAt(x, z);
    const r = mark.h / 2 - 2, hub = y + mark.h - r, turn = (mark.turn * Math.PI) / 180;
    const cx = Math.cos(turn), cz = -Math.sin(turn);
    const at = (a: number, radius: number, off: number): Point => [
      x + cx * Math.cos(a) * radius - cz * off, hub + Math.sin(a) * radius, z + cz * Math.cos(a) * radius + cx * off,
    ];
    const cabins = Math.max(24, Math.round((r * Math.PI * 2) / 9)), wide = Math.max(1.2, r * 0.035);
    for (let k = 0; k < cabins; k += 1) {
      const a = (k / cabins) * Math.PI * 2, b = ((k + 1) / cabins) * Math.PI * 2;
      for (const off of [-wide, wide]) {
        frame.beam(at(a, r, off), at(b, r, off), r * 0.011 + 0.12, BIT.white);
        frame.beam(at(a, r * 0.94, off), at(b, r * 0.94, off), r * 0.008 + 0.08, BIT.white);
        if (k % 2 === 0) frame.beam(at(a, 0.5, off * 0.4), at(a, r, off), 0.1 + r * 0.002, BIT.white);
      }
      lamps.beam(at(a, r * 1.005, 0), at(a + 0.6 * (b - a), r * 1.005, 0), 0.3 + r * 0.004, BIT.lamp, k / cabins);
      const c = at(a, r + 1.6 + r * 0.012, 0);
      frame.box(c[0], c[1] - 1.3, c[2], 2.2 + r * 0.02, 2.2 + r * 0.016, 2 + r * 0.02, turn, BIT.white, k);
    }
    for (const off of [-1, 1]) {
      for (const lean of [-0.42, 0.42]) {
        frame.beam([x + cx * r * lean - cz * off * r * 0.24, y - 1, z + cz * r * lean + cx * off * r * 0.24], at(0, 0, off * wide * 1.6), 0.7 + r * 0.016, BIT.white);
      }
    }
    frame.beam(at(0, 0, -wide * 1.8), at(0, 0, wide * 1.8), 1.6 + r * 0.02, BIT.steel);
  }
  return { frame, lamps };
}
