/** Buildings, each built like what the map says it is. */

import { ShapeUtils, Vector2 } from "three";

import { ROOFS, STYLES, type GhostSurroundings, type Style } from "@/lib/ghost/surroundings";
import type { Ground } from "./ground";
import { Solid, type Point } from "./solids";

/** What a wall is made of. The material reads these. */
export const WALL = { plaster: 0, brick: 1, stone: 2, dark: 3, bands: 4, glass: 5, sheet: 6, pit: 7, canvas: 8, block: 9 } as const;
export const TOP = { gravel: 0, tiles: 1, sheet: 2, slate: 3, plant: 4, canvas: 5, dome: 6 } as const;

const STYLE_WALLS: Record<Style, readonly number[]> = {
  plain: [WALL.block, WALL.plaster, WALL.sheet], pit: [WALL.pit], shed: [WALL.sheet, WALL.sheet, WALL.block], canopy: [WALL.canvas],
  house: [WALL.plaster, WALL.plaster, WALL.brick], flats: [WALL.plaster, WALL.plaster, WALL.plaster, WALL.stone, WALL.brick],
  office: [WALL.bands, WALL.stone, WALL.dark, WALL.brick], stone: [WALL.block, WALL.plaster],
};

export interface Town {
  walls: ReturnType<Solid["build"]>;
  roofs: ReturnType<Solid["build"]>;
  /** Footprints, world x and z, with the height of the roof. */
  blocks: { ring: number[]; top: number; style: Style }[];
}

export interface TownOptions {
  /** Terracotta and shutters, rather than slate. */
  southern: boolean;
  /** A business district: tall means glass. */
  downtown: boolean;
}

export function buildTown(map: GhostSurroundings, ground: Ground, { southern, downtown }: TownOptions): Town | null {
  const walls = new Solid();
  const roofs = new Solid();
  const drawn: Town["blocks"] = [];
  // The Sphere is a building on the map, and something else here.
  const balls = map.marks.filter((mark) => mark.kind === "sphere");
  map.blocks.forEach((block, id) => {
    if (balls.some(({ p, size }) => Math.hypot(block.p[0] - p[0], block.p[1] - p[1]) < size * 5.6)) return;
    const style = STYLES[block.s] ?? "plain";
    const shape = ROOFS[block.r ?? 0];
    const ring: { x: number; z: number }[] = [];
    for (let i = 0; i < block.p.length; i += 2) ring.push({ x: block.p[i] / 10, z: -block.p[i + 1] / 10 });
    const count = ring.length;
    if (count < 3) return;
    let area = 0, base = Infinity, highest = -Infinity;
    ring.forEach((a, k) => {
      const b = ring[(k + 1) % count];
      area += (a.x * b.z - b.x * a.z) / 2;
      const y = ground.heightAt(a.x, a.z);
      base = Math.min(base, y);
      highest = Math.max(highest, y);
    });
    const size = Math.abs(area);
    if (size < 11) return;
    const height = block.h / 10;
    // On a hill the back is a storey shorter than the front, not a storey taller.
    const foot = base + Math.min(highest - base, 4) * 0.5;
    const top = foot + height;
    // The whole part says how tall it is, for whoever lights it.
    const seed = ((id * 0.61803398875) % 0.98) + 0.01 + Math.round(height + (style === "canopy" ? 0 : 0.7));
    const roll = (id * 0.7548776662) % 1;
    const choice = STYLE_WALLS[style];
    let wall = choice[Math.floor(roll * choice.length)];
    if (height > 34) wall = downtown ? [WALL.glass, WALL.bands, WALL.dark, WALL.glass][Math.floor(roll * 4)] : [WALL.plaster, WALL.bands, WALL.stone][Math.floor(roll * 3)];
    else if (style === "plain" && size > 700 && height < 13) wall = WALL.sheet;
    else if (style === "plain" && southern && height > 9) wall = WALL.plaster;
    if (style !== "canopy") drawn.push({ ring: ring.flatMap((p) => [p.x, p.z]), top, style });
    const out = area > 0 ? 1 : -1;
    const low = style === "canopy" ? top - 0.7 : block.l ? foot + block.l / 10 : base - 1.5;

    const sharp = (shape === "gabled" || shape === "hipped" || shape === "" && (style === "house" || style === "shed" && size < 1500)) && count === 4;
    const flat = !sharp && shape !== "pyramidal" && shape !== "dome" && shape !== "onion";
    const parapet = flat && style !== "canopy" && style !== "shed" ? 0.7 : 0;
    let run = 0;
    ring.forEach((a, k) => {
      const b = ring[(k + 1) % count];
      const long = Math.hypot(b.x - a.x, b.z - a.z);
      if (long < 0.2) return;
      const n: Point = [(out * (b.z - a.z)) / long, 0, (-out * (b.x - a.x)) / long];
      // Along the wall, and up from the street.
      const uv = [run, low - foot, run + long, low - foot, run + long, top + parapet - foot, run, top + parapet - foot];
      walls.quad([a.x, low, a.z], [b.x, low, b.z], [b.x, top + parapet, b.z], [a.x, top + parapet, a.z], wall, seed, uv, n);
      run += long;
      if (style === "canopy") roofs.beam([a.x, ground.heightAt(a.x, a.z) - 0.5, a.z], [a.x, low, a.z], 0.24, TOP.sheet, seed);
    });
    const face = (y: number, part: number) => {
      const contour = ring.map((p) => new Vector2(p.x, p.z));
      roofs.fan(ring.map((p): Point => [p.x, y, p.z]), ShapeUtils.triangulateShape(contour, []), part, seed, [0, 1, 0]);
    };
    if (sharp) {
      // The ridge runs the long way.
      const side = (k: number) => Math.hypot(ring[(k + 1) % 4].x - ring[k].x, ring[(k + 1) % 4].z - ring[k].z);
      const o = side(0) >= side(1) ? 0 : 1;
      const [a, b, c, d] = [0, 1, 2, 3].map((k) => ring[(k + o) % 4]);
      const span = side((o + 1) % 4), pitch = style === "shed" ? 0.16 : 0.42;
      const rise = Math.min(4.5, (span / 2) * pitch * 1.6), eave = 0.45;
      const hip = shape === "hipped" ? Math.min(0.42, span / 2 / Math.max(1, side(o))) : 0;
      const mix = (p: typeof a, q: typeof a, t: number) => ({ x: p.x + (q.x - p.x) * t, z: p.z + (q.z - p.z) * t });
      const m0 = mix(d, a, 0.5), m1 = mix(b, c, 0.5);
      const r0 = mix(m0, m1, hip), r1 = mix(m0, m1, 1 - hip);
      const grow = (p: typeof a): Point => {
        const cx = (a.x + b.x + c.x + d.x) / 4, cz = (a.z + b.z + c.z + d.z) / 4, l = Math.hypot(p.x - cx, p.z - cz) || 1;
        return [p.x + ((p.x - cx) / l) * eave, top - 0.05, p.z + ((p.z - cz) / l) * eave];
      };
      const R0: Point = [r0.x, top + rise, r0.z], R1: Point = [r1.x, top + rise, r1.z];
      const [A, B, C, D] = [a, b, c, d].map(grow);
      const part = style === "shed" ? TOP.sheet : southern || roll < 0.45 ? TOP.tiles : TOP.slate;
      const long = side(o), slope = Math.hypot(span / 2, rise);
      const up = (p: Point, q: Point, r: Point, s: Point, uv: number[]) => {
        const ux = q[0] - p[0], uy = q[1] - p[1], uz = q[2] - p[2], vx = s[0] - p[0], vy = s[1] - p[1], vz = s[2] - p[2];
        let n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
        const l = Math.hypot(n[0], n[1], n[2]) || 1;
        n = n.map((v) => (v / l) * (n[1] < 0 ? -1 : 1));
        roofs.quad(p, q, r, s, part, seed, uv, n as unknown as Point);
      };
      up(A, B, R1, R0, [0, 0, long, 0, long, slope, 0, slope]);
      up(C, D, R0, R1, [0, 0, long, 0, long, slope, 0, slope]);
      if (hip) {
        up(B, C, R1, R1, [0, 0, span, 0, span / 2, slope, span / 2, slope]);
        up(D, A, R0, R0, [0, 0, span, 0, span / 2, slope, span / 2, slope]);
      } else {
        walls.quad([b.x, top, b.z], [c.x, top, c.z], R1, R1, wall, seed, [0, height, span, height, span / 2, height + rise, span / 2, height + rise]);
        walls.quad([d.x, top, d.z], [a.x, top, a.z], R0, R0, wall, seed, [0, height, span, height, span / 2, height + rise, span / 2, height + rise]);
      }
      return;
    }
    if (!flat) {
      const x = ring.reduce((sum, p) => sum + p.x, 0) / count, z = ring.reduce((sum, p) => sum + p.z, 0) / count;
      const reach = Math.sqrt(size / Math.PI), steps = shape === "pyramidal" ? 1 : 5;
      ring.forEach((a, k) => {
        const b = ring[(k + 1) % count];
        for (let i = 0; i < steps; i += 1) {
          const at = (p: typeof a, t: number): Point => {
            const out_ = steps === 1 ? 1 - t : Math.cos((t * Math.PI) / 2);
            return [x + (p.x - x) * out_, top + reach * (steps === 1 ? 0.8 * t : Math.sin((t * Math.PI) / 2)), z + (p.z - z) * out_];
          };
          roofs.quad(at(a, i / steps), at(b, i / steps), at(b, (i + 1) / steps), at(a, (i + 1) / steps), steps === 1 ? TOP.tiles : TOP.dome, seed);
        }
      });
      return;
    }
    face(top, style === "canopy" ? TOP.canvas : style === "shed" || wall === WALL.sheet ? TOP.sheet : TOP.gravel);
    if (style === "canopy") face(low, TOP.canvas);
    // Lift housings and air conditioning: what a flat roof has on it, and what
    // makes it look like one from the air.
    if (size > 160 && style !== "canopy" && style !== "shed") {
      const x = ring.reduce((sum, p) => sum + p.x, 0) / count, z = ring.reduce((sum, p) => sum + p.z, 0) / count;
      const a = ring[0], b = ring[1], turn = Math.atan2(-(b.z - a.z), b.x - a.x);
      const wide = Math.sqrt(size), units = Math.min(7, 1 + Math.floor(size / 200));
      for (let k = 0; k < units; k += 1) {
        const p = ((id * 13 + k * 7) * 0.618) % 1, q = ((id * 5 + k * 11) * 0.7548) % 1;
        const dx = (p - 0.5) * wide * 0.5, dz = (q - 0.5) * wide * 0.5;
        const w = k === 0 && height > 9 ? 3 + 2 * p : 1.1 + 1.2 * q;
        roofs.box(x + dx, top, z + dz, w, k === 0 && height > 9 ? 2.3 : 0.9, w * (0.6 + 0.5 * p), turn, TOP.plant, p);
      }
    }
  });
  return walls.empty ? null : { walls: walls.build(), roofs: roofs.build(), blocks: drawn };
}
