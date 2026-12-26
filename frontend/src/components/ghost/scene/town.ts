/** Buildings, each built like what the map says it is. */

import { ShapeUtils, Vector2 } from "three";

import { CROWNS, ROOFS, STYLES, type GhostSurroundings, type Style } from "@/lib/ghost/surroundings";
import type { Ground } from "./ground";
import { linear, Solid, type Point } from "./solids";

/** What a wall is made of. The material reads these. */
export const WALL = { plaster: 0, brick: 1, stone: 2, dark: 3, bands: 4, glass: 5, sheet: 6, pit: 7, canvas: 8, block: 9, belle: 10, decks: 11, plain: 12, rail: 13, slab: 14, terraced: 15 } as const;
export const TOP = { gravel: 0, tiles: 1, sheet: 2, slate: 3, plant: 4, canvas: 5, dome: 6 } as const;

const STYLE_WALLS: Record<Style, readonly number[]> = {
  plain: [WALL.block, WALL.plaster, WALL.sheet], pit: [WALL.pit], shed: [WALL.sheet, WALL.sheet, WALL.block], canopy: [WALL.canvas],
  house: [WALL.plaster, WALL.plaster, WALL.brick], flats: [WALL.plaster, WALL.plaster, WALL.plaster, WALL.stone, WALL.brick],
  office: [WALL.bands, WALL.stone, WALL.dark, WALL.brick], stone: [WALL.block, WALL.plaster], belle: [WALL.belle], decks: [WALL.decks],
};

/** From one floor to the next, as the material draws them. */
const STOREY = 3.15;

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
  /** Colours the fronts are painted, where they have balconies all the way up. */
  fronts?: readonly string[];
  /** Metres from a point to the nearest barrier, for what is worth building in full. */
  away?: (x: number, z: number) => number;
}

/** Flat roofs people sit out on. */
const TERRACES: Point[] = [[0.46, 0.38, 0.30], [0.50, 0.48, 0.44], [0.38, 0.22, 0.14], [0.56, 0.55, 0.52], [0.33, 0.32, 0.30]];

/** Towers, domes and spires that stand on a roof. */
function buildCrown(pieces: readonly number[][], roof: number, walls: Solid, roofs: Solid) {
  for (const [kind, e, n, up, w, d, h, degrees, wall, top] of pieces) {
    const x = e / 10, z = -n / 10, y = roof + up / 10, a = w / 20, b = d / 20, tall = h / 10;
    const turn = (degrees * Math.PI) / 180, c = Math.cos(turn), s = Math.sin(turn);
    const at = (across: number, back: number, height: number): Point => [x + c * across + s * back, y + height, z - s * across + c * back];
    walls.colour = linear(wall);
    roofs.colour = linear(top);
    const shape = CROWNS[kind];
    if (shape === "box") {
      const ring = [[-a, b], [a, b], [a, -b], [-a, -b]] as const;
      ring.forEach(([p, q], k) => {
        const [p1, q1] = ring[(k + 1) % 4];
        walls.quad(at(p, q, 0), at(p1, q1, 0), at(p1, q1, tall), at(p, q, tall), WALL.plain, 0.5);
      });
      roofs.quad(at(-a, b, tall), at(a, b, tall), at(a, -b, tall), at(-a, -b, tall), TOP.dome, 0.5);
      continue;
    }
    const around = 36, rows = shape === "dome" ? 9 : 1;
    for (let k = 0; k < around; k += 1) {
      const [t0, t1] = [k, k + 1].map((v) => (v / around) * Math.PI * 2);
      for (let r = 0; r < rows; r += 1) {
        const ring = (v: number) => (shape === "drum" ? [1, v] : shape === "spire" ? [1 - v, v] : [Math.cos((v * Math.PI) / 2), Math.sin((v * Math.PI) / 2)]);
        const [r0, y0] = ring(r / rows), [r1, y1] = ring((r + 1) / rows);
        const p = (t: number, out: number, lift: number) => at(Math.cos(t) * a * out, Math.sin(t) * b * out, lift * tall);
        const middle = (t0 + t1) / 2, lean = shape === "drum" ? 0 : shape === "spire" ? 0.4 : Math.sin(((r + 0.5) / rows) * Math.PI * 0.5);
        const nx = Math.cos(middle), nz = Math.sin(middle), flat = Math.sqrt(1 - lean * lean);
        (shape === "drum" ? walls : roofs).quad(p(t0, r0, y0), p(t1, r0, y0), p(t1, r1, y1), p(t0, r1, y1), shape === "drum" ? WALL.plain : TOP.dome, 0.5, undefined,
          [(c * nx + s * nz) * flat, lean, (-s * nx + c * nz) * flat]);
      }
    }
  }
  walls.colour = null;
  roofs.colour = null;
}

export function buildTown(map: GhostSurroundings, ground: Ground, { southern, downtown, fronts, away }: TownOptions): Town | null {
  const paints = fronts?.map((colour) => linear(parseInt(colour.slice(1), 16)));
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
    const foot = block.u ? highest - 0.4 : base + Math.min(highest - base, 4) * 0.5;
    const top = foot + height;
    // The whole part says how tall it is, for whoever lights it.
    const seed = ((id * 0.61803398875) % 0.98) + 0.01 + Math.round(height + (style === "canopy" ? 0 : 0.7));
    const roll = (id * 0.7548776662) % 1;
    const choice = STYLE_WALLS[style];
    let wall = choice[Math.floor(roll * choice.length)];
    if (height > 34) wall = downtown ? [WALL.glass, WALL.bands, WALL.dark, WALL.glass][Math.floor(roll * 4)] : [WALL.plaster, WALL.bands, WALL.stone][Math.floor(roll * 3)];
    else if (style === "plain" && size > 700 && height < 13) wall = WALL.sheet;
    else if (style === "plain" && southern && height > 9) wall = WALL.plaster;
    const near = away ? Math.min(...ring.map((p) => away(p.x, p.z))) : Infinity;
    if (paints && ![WALL.belle, WALL.decks, WALL.pit, WALL.canvas].includes(wall as never) && style !== "shed" && !(downtown && height > 34)) {
      // Nothing here is brick, and hardly anything is glass.
      wall = style === "stone" ? WALL.block : height < 16 && (style === "office" || size > 700) ? WALL.belle : height > 40 && roll > 0.72 ? WALL.decks : WALL.plaster;
    }
    walls.colour = block.c !== undefined ? linear(block.c) : paints && wall !== WALL.sheet ? paints[Math.floor(((id * 0.5698) % 1) * paints.length)] : null;
    roofs.colour = block.q !== undefined ? linear(block.q) : paints && style !== "canopy" && style !== "pit" ? TERRACES[Math.floor(((id * 0.7236) % 1) * TERRACES.length)] : null;
    if (style !== "canopy") drawn.push({ ring: ring.flatMap((p) => [p.x, p.z]), top, style });
    const out = area > 0 ? 1 : -1;
    const low = style === "canopy" ? top - 0.7 : block.l ? foot + block.l / 10 : base - 1.5;

    const sharp = (shape === "gabled" || shape === "hipped" || shape === "" && (style === "house" || style === "shed" && size < 1500)) && count === 4;
    const mansard = shape === "mansard";
    const flat = !sharp && shape !== "pyramidal" && shape !== "dome" && shape !== "onion";
    const parapet = flat && !mansard && style !== "canopy" && style !== "shed" ? 0.7 : 0;
    // Close enough to see the depth of it, so give it some: a slab and a rail at
    // each floor, set in from the corners, on all but the odd wall.
    const terraces = near < 150 && height > 8 && (wall === WALL.plaster || wall === WALL.decks) && (wall === WALL.decks || roll > 0.16);
    let run = 0;
    /** The same plaster, but its balconies are real, so close to it draws none. */
    const face_ = terraces && wall === WALL.plaster ? WALL.terraced : wall;
    ring.forEach((a, k) => {
      const b = ring[(k + 1) % count];
      const long = Math.hypot(b.x - a.x, b.z - a.z);
      if (long < 0.2) return;
      const n: Point = [(out * (b.z - a.z)) / long, 0, (-out * (b.x - a.x)) / long];
      // Along the wall from left to right as the street sees it, whichever way
      // round the outline was drawn, or the signs read backwards. And up from the street.
      const u0 = -out * run, u1 = -out * (run + long);
      const uv = [u0, low - foot, u1, low - foot, u1, top + parapet - foot, u0, top + parapet - foot];
      const inset = wall === WALL.decks ? 0 : roll > 0.55 ? 0.7 : 1.9, deep = wall === WALL.decks ? 1.7 : 1.25;
      const ux = (b.x - a.x) / long, uz = (b.z - a.z) / long;
      const at = (l: number, off: number, y: number): Point => [a.x + ux * l + n[0] * off, y, a.z + uz * l + n[2] * off];
      const flats: [from: number, to: number][] = [];
      let crowded = false;
      if (terraces && long > 7) {
        // Broken into flats along a long front.
        const parts = wall === WALL.decks ? 1 : Math.max(1, Math.round(long / (roll > 0.55 ? 15 : 8.5)));
        for (let part = 0; part < parts; part += 1) {
          const from = (long * part) / parts + inset, to = (long * (part + 1)) / parts - inset;
          if (to - from < 2) continue;
          // Not out over the barrier: at Monaco they came through the side of the tunnel.
          const over = away && near < 60 && [from, (from + to) / 2, to].some((l) => {
            const [x, , z] = at(l, deep, 0);
            return away(x, z) < 0.6;
          });
          if (over) crowded = true;
          else flats.push([from, to]);
        }
      }
      // With no room for real ones it keeps the ones that are painted on.
      const front = crowded && !flats.length ? wall : face_;
      walls.quad([a.x, low, a.z], [b.x, low, b.z], [b.x, top + parapet, b.z], [a.x, top + parapet, a.z], front, seed, uv, n);
      if (flats.length) {
        const paint = walls.colour;
        for (const [from, to] of flats) {
          for (let y = foot + STOREY + 0.4; y < top - 1.2; y += STOREY) {
            if (y < low + 0.5) continue;
            walls.colour = [0.62, 0.59, 0.53];
            walls.quad(at(from, 0, y), at(to, 0, y), at(to, deep, y), at(from, deep, y), WALL.slab, seed, undefined, [0, -1, 0]);
            walls.quad(at(from, 0, y + 0.2), at(to, 0, y + 0.2), at(to, deep, y + 0.2), at(from, deep, y + 0.2), WALL.slab, seed, undefined, [0, 1, 0]);
            walls.quad(at(from, deep, y), at(to, deep, y), at(to, deep, y + 0.2), at(from, deep, y + 0.2), WALL.slab, seed, undefined, n);
            walls.colour = paint;
            walls.quad(at(from, deep, y + 0.2), at(to, deep, y + 0.2), at(to, deep, y + 1.2), at(from, deep, y + 1.2), WALL.rail, seed, undefined, n);
            for (const [end, way] of [[from, -1], [to, 1]] as const) {
              walls.quad(at(end, 0, y + 0.2), at(end, deep, y + 0.2), at(end, deep, y + 1.2), at(end, 0, y + 1.2), WALL.rail, seed, undefined, [ux * way, 0, uz * way]);
            }
          }
        }
        walls.colour = paint;
      }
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
    if (mansard) {
      // A steep skirt of slate with rooms behind it, and a flat top nobody sees.
      const steep = 3.4, back = 1.5;
      const inner = ring.map((p, k) => {
        const q = ring[(k + count - 1) % count], r = ring[(k + 1) % count];
        const side = (m: typeof p, l: typeof p) => { const d = Math.hypot(l.x - m.x, l.z - m.z) || 1; return { x: (-out * (l.z - m.z)) / d, z: (out * (l.x - m.x)) / d }; };
        const one = side(q, p), two = side(p, r), l = Math.max(0.6, 1 + one.x * two.x + one.z * two.z);
        return { x: p.x + ((one.x + two.x) / l) * back, z: p.z + ((one.z + two.z) / l) * back };
      });
      ring.forEach((a, k) => {
        const b = ring[(k + 1) % count], c = inner[(k + 1) % count], d = inner[k], long = Math.hypot(b.x - a.x, b.z - a.z);
        if (long < 0.3) return;
        const nx = (out * (b.z - a.z)) / long, nz = (-out * (b.x - a.x)) / long;
        walls.quad([a.x + nx * 0.35, top - 0.5, a.z + nz * 0.35], [b.x + nx * 0.35, top - 0.5, b.z + nz * 0.35], [b.x + nx * 0.35, top + 0.1, b.z + nz * 0.35], [a.x + nx * 0.35, top + 0.1, a.z + nz * 0.35], WALL.plain, seed, undefined, [nx, 0, nz]);
        roofs.quad([a.x, top, a.z], [b.x, top, b.z], [c.x, top + steep, c.z], [d.x, top + steep, d.z], TOP.slate, seed, [0, 0, long, 0, long, 3.7, 0, 3.7], [nx * 0.92, 0.4, nz * 0.92]);
        const windows = near < 260 ? Math.floor(long / 3.6) : 0, turn = Math.atan2(-(b.z - a.z), b.x - a.x);
        for (let i = 0; i < windows; i += 1) {
          const t = (i + 0.5) / windows;
          walls.box(a.x + (b.x - a.x) * t - nx * 0.75, top + 0.5, a.z + (b.z - a.z) * t - nz * 0.75, 1.35, 1.9, 1.5, turn, WALL.plain, seed);
          walls.box(a.x + (b.x - a.x) * t - nx * 0.02, top + 0.75, a.z + (b.z - a.z) * t - nz * 0.02, 0.85, 1.35, 0.08, turn, WALL.glass, seed);
        }
      });
      const contour = inner.map((p) => new Vector2(p.x, p.z));
      roofs.fan(inner.map((p): Point => [p.x, top + steep, p.z]), ShapeUtils.triangulateShape(contour, []), TOP.gravel, seed, [0, 1, 0]);
      if (block.x) buildCrown(block.x, top + 0.4, walls, roofs);
      return;
    }
    if (block.x) {
      const [w, r] = [walls.colour, roofs.colour];
      buildCrown(block.x, top, walls, roofs);
      walls.colour = w;
      roofs.colour = r;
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
  walls.colour = null;
  roofs.colour = null;
  return walls.empty ? null : { walls: walls.build(), roofs: roofs.build(), blocks: drawn };
}
