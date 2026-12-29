/**
 * The land a circuit lies in: the ground near the road, the run-off, the water,
 * and the country beyond.
 */

import { BufferAttribute, BufferGeometry, ShapeUtils, Vector2 } from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

import type { Road } from "@/lib/ghost/road";
import type { GhostSurroundings } from "@/lib/ghost/surroundings";
import type { GhostWorld } from "../scenery";
import type { RoadField } from "./build";

const GROUND_MARGIN_M = 420;
const GROUND_MAX_SIDE = 300;
/** The ground sits this far below the tarmac beside it. */
const GROUND_DROP_M = 0.28;
/** From the barrier out to where the land goes its own way. */
const EASE_M = 46;

export class Ground {
  readonly nx: number;
  readonly nz: number;
  readonly stepX: number;
  readonly stepZ: number;
  readonly x0: number;
  readonly z0: number;
  readonly heights: Float32Array;
  readonly geometry: BufferGeometry;
  readonly low: number;
  readonly high: number;

  constructor(road: Road, field: RoadField, map: GhostSurroundings | null) {
    this.x0 = road.min.x - GROUND_MARGIN_M;
    this.z0 = road.min.z - GROUND_MARGIN_M;
    const width = road.max.x - road.min.x + GROUND_MARGIN_M * 2;
    const depth = road.max.z - road.min.z + GROUND_MARGIN_M * 2;
    this.nx = Math.min(GROUND_MAX_SIDE, Math.ceil(width / 11) + 1);
    this.nz = Math.min(GROUND_MAX_SIDE, Math.ceil(depth / 11) + 1);
    this.stepX = width / (this.nx - 1);
    this.stepZ = depth / (this.nz - 1);
    this.heights = new Float32Array(this.nx * this.nz);

    const terrain = map?.terrain;
    const far = (x: number, z: number): number => {
      if (terrain) {
        // Payload rows run north, world z runs south.
        const cu = Math.max(0, Math.min(terrain.nx - 1.001, (x - terrain.origin_e_m) / terrain.spacing_m));
        const cv = Math.max(0, Math.min(terrain.ny - 1.001, (-z - terrain.origin_n_m) / terrain.spacing_m));
        const i = Math.floor(cu), j = Math.floor(cv);
        const fu = cu - i, fv = cv - j;
        const at = (a: number, b: number) => terrain.u_dm[b * terrain.nx + a] / 10;
        return (at(i, j) * (1 - fu) + at(i + 1, j) * fu) * (1 - fv) + (at(i, j + 1) * (1 - fu) + at(i + 1, j + 1) * fu) * fv;
      }
      // No elevation model: lay the ground through the road's own heights.
      let sum = 0;
      let weight = 0;
      const stride = Math.max(1, Math.floor(road.count / 90));
      for (let k = 0; k < road.count; k += stride) {
        const dx = road.center[k * 3] - x;
        const dz = road.center[k * 3 + 2] - z;
        const w = 1 / (400 + dx * dx + dz * dz) ** 1.5;
        sum += road.center[k * 3 + 1] * w;
        weight += w;
      }
      return sum / weight - 1;
    };

    let low = Infinity;
    let high = -Infinity;
    const positions = new Float32Array(this.nx * this.nz * 3);
    // 0 beside the road, 1 in open country. Drives the ground's colouring.
    const wild = new Float32Array(this.nx * this.nz);
    // The apron has to reach past the barrier by a whole cell, or the triangle
    // that spans it would cut up through the verge.
    const apron = Math.max(this.stepX, this.stepZ) * 1.5;
    for (let j = 0; j < this.nz; j += 1) {
      for (let i = 0; i < this.nx; i += 1) {
        const k = j * this.nx + i;
        const x = this.x0 + i * this.stepX;
        const z = this.z0 + j * this.stepZ;
        const near = field.near(x, z);
        const blend = Math.min(1, Math.max(0, (near.beyond - apron) / EASE_M));
        const eased = blend * blend * (3 - 2 * blend);
        const wilds = eased > 0 ? far(x, z) : 0;
        this.heights[k] = eased >= 1
          ? wilds
          : // The grid is coarser than a banked road is wide, so give it more room there.
            (near.floor - GROUND_DROP_M - near.bank * 5) * (1 - eased) + wilds * eased;
        wild[k] = eased;
        positions[k * 3] = x;
        positions[k * 3 + 2] = z;
      }
    }
    // Nothing may rise above the run-off, whoever's it is: where a lower piece of
    // the lap has thirty metres of gravel, a higher one can be the nearer. Every
    // corner of a cell the run-off passes through stays under it.
    const lid = new Float32Array(this.nx * this.nz).fill(Infinity);
    for (let i = 0; i < road.count; i += 2) {
      for (const side of [-1, 1] as const) {
        const reach = (side === 1 ? road.halfRight[i] + road.wallRight[i] : road.halfLeft[i] + road.wallLeft[i]) + 1;
        const steps = Math.ceil(reach / 3);
        for (let n = 0; n <= steps; n += 1) {
          const lat = (side * reach * n) / steps;
          const u = Math.floor((road.center[i * 3] + road.right[i * 3] * lat - this.x0) / this.stepX);
          const v = Math.floor((road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat - this.z0) / this.stepZ);
          const top = road.center[i * 3 + 1] + road.rise(i, lat) - GROUND_DROP_M;
          for (const k of [v * this.nx + u, v * this.nx + u + 1, (v + 1) * this.nx + u, (v + 1) * this.nx + u + 1]) {
            if (top < lid[k]) lid[k] = top;
          }
        }
      }
    }
    // Halfway between two roads at different heights, the nearest one changes and
    // the ground would jump. Let everything between them settle into a slope.
    for (let k = 0; k < lid.length; k += 1) this.heights[k] = Math.min(this.heights[k], lid[k]);
    for (let pass = 0; pass < 36; pass += 1) {
      for (let j = 1; j < this.nz - 1; j += 1) {
        for (let i = 1; i < this.nx - 1; i += 1) {
          const k = j * this.nx + i;
          if (wild[k] <= 0 || wild[k] >= 1) continue;
          const around = (this.heights[k - 1] + this.heights[k + 1] + this.heights[k - this.nx] + this.heights[k + this.nx]) / 4;
          this.heights[k] = Math.min(this.heights[k] + (around - this.heights[k]) * 0.9, lid[k]);
        }
      }
    }
    for (let k = 0; k < this.heights.length; k += 1) {
      const h = this.heights[k];
      positions[k * 3 + 1] = h;
      low = Math.min(low, h);
      high = Math.max(high, h);
    }
    this.low = low;
    this.high = high;

    const indices = new Uint32Array((this.nx - 1) * (this.nz - 1) * 6);
    let o = 0;
    for (let j = 0; j < this.nz - 1; j += 1) {
      for (let i = 0; i < this.nx - 1; i += 1) {
        const a = j * this.nx + i;
        const c = a + this.nx;
        indices.set([a, c, a + 1, a + 1, c, c + 1], o);
        o += 6;
      }
    }
    this.geometry = new BufferGeometry();
    this.geometry.setAttribute("position", new BufferAttribute(positions, 3));
    this.geometry.setAttribute("aWild", new BufferAttribute(wild, 1));
    this.geometry.setIndex(new BufferAttribute(indices, 1));
    this.geometry.computeVertexNormals();
    this.geometry.computeBoundingSphere();
  }

  heightAt(x: number, z: number): number {
    const u = Math.max(0, Math.min(this.nx - 1.001, (x - this.x0) / this.stepX));
    const v = Math.max(0, Math.min(this.nz - 1.001, (z - this.z0) / this.stepZ));
    const i = Math.floor(u);
    const j = Math.floor(v);
    const fu = u - i;
    const fv = v - j;
    const at = (a: number, b: number) => this.heights[b * this.nx + a];
    return (
      at(i, j) * (1 - fu) * (1 - fv) +
      at(i + 1, j) * fu * (1 - fv) +
      at(i, j + 1) * (1 - fu) * fv +
      at(i + 1, j + 1) * fu * fv
    );
  }
}

/* ------------------------------------------------------------------ */
/* Run-off                                                             */
/* ------------------------------------------------------------------ */

/** Share of the way from the road to the barrier, closest together by the road. */
const ACROSS = [0, 0.05, 0.13, 0.27, 0.5, 0.76, 1];

/**
 * Run-off, from the white line to the barrier.
 *
 * It lies in the plane of the road rather than on the ground mesh, because the
 * car can drive on it: the terrain grid is 11 m a cell and nothing would line up.
 */
export function buildVerges(road: Road): BufferGeometry[] {
  const stride = 2;
  const rows: number[] = [];
  for (let i = 0; i < road.count; i += stride) rows.push(i);
  rows.push(road.count);
  const cols = ACROSS.length;
  return ([-1, 1] as const).map((side) => {
    const half = side === -1 ? road.halfLeft : road.halfRight;
    const wall = side === -1 ? road.wallLeft : road.wallRight;
    const positions = new Float32Array(rows.length * cols * 3);
    const along = new Float32Array(rows.length * cols);
    const out = new Float32Array(rows.length * cols);
    const indices: number[] = [];
    rows.forEach((full, row) => {
      const i = full % road.count;
      const wide = wall[i] + 0.6;
      ACROSS.forEach((share, col) => {
        const v = row * cols + col;
        const beyond = share * wide - 0.1;
        const lat = side * (half[i] + beyond);
        positions[v * 3] = road.center[i * 3] + road.right[i * 3] * lat;
        positions[v * 3 + 1] = road.center[i * 3 + 1] + road.rise(i, lat) - 0.03 - 0.02 * share;
        positions[v * 3 + 2] = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat;
        along[v] = full * road.spacing;
        out[v] = beyond;
        if (row < rows.length - 1 && col < cols - 1) {
          const a = v, b = v + cols;
          if (side === 1) indices.push(a, a + 1, b, b, a + 1, b + 1);
          else indices.push(a, b, a + 1, b, b + 1, a + 1);
        }
      });
    });
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(positions, 3));
    geometry.setAttribute("aDist", new BufferAttribute(along, 1));
    geometry.setAttribute("aOut", new BufferAttribute(out, 1));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
  });
}

/**
 * A bank down from the foot of the barrier, where the ground outside is a good
 * deal lower: the lap runs along a terrace there, and has to stand on something.
 */
export function buildSkirts(road: Road, ground: Ground, overAir: (i: number, side: -1 | 1) => boolean = () => false): BufferGeometry[] {
  return ([-1, 1] as const).map((side) => {
    const half = side === -1 ? road.halfLeft : road.halfRight;
    const wall = side === -1 ? road.wallLeft : road.wallRight;
    const at: number[] = [], index: number[] = [], open: boolean[] = [], air: boolean[] = [];
    for (let row = 0; row <= road.count; row += 2) {
      const i = row % road.count;
      const lat = side * (half[i] + wall[i] + 0.34);
      const x = road.center[i * 3] + road.right[i * 3] * lat, z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat;
      const y = road.center[i * 3 + 1] + road.rise(i, lat);
      const foot = ground.heightAt(x, z);
      open.push(foot < y - 0.9);
      air.push(overAir(i, side));
      // Battered back a little, as banks are.
      const out = side * Math.min(3, (y - foot) * 0.2);
      at.push(x, y - 0.06, z, x + road.right[i * 3] * out, foot - 1.6, z + road.right[i * 3 + 2] * out);
    }
    for (let row = 0; row < open.length - 1; row += 1) {
      const v = row * 2;
      if ((open[row] || open[row + 1]) && !(air[row] || air[row + 1])) index.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(at), 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    return geometry;
  });
}

/* ------------------------------------------------------------------ */
/* Water                                                               */
/* ------------------------------------------------------------------ */

/** Lakes, rivers and the sea, and the banks down to them. */
export function buildWater(map: GhostSurroundings, ground: Ground): { surface: BufferGeometry | null; pools: BufferGeometry | null; banks: BufferGeometry } | null {
  const surfaces: BufferGeometry[] = [], pools: BufferGeometry[] = [];
  const bankAt: number[] = [], bankIndex: number[] = [];
  for (const { u: level, p, holes, swim } of map.waters) {
    const rings = [p, ...holes].map((ring) => {
      const points: Vector2[] = [];
      for (let i = 0; i < ring.length; i += 2) points.push(new Vector2(ring[i] / 10, -ring[i + 1] / 10));
      return points;
    });
    // A pool is filled to just under its edge. A lake lies where it lies.
    const u = swim ? Math.min(...rings[0].map((q) => ground.heightAt(q.x, q.y))) - 0.22 : level;
    const faces = ShapeUtils.triangulateShape(rings[0], rings.slice(1));
    const flat = rings.flat();
    const position = new Float32Array(flat.length * 3);
    flat.forEach((point, i) => position.set([point.x, u, point.y], i * 3));
    const surface = new BufferGeometry();
    surface.setAttribute("position", new BufferAttribute(position, 3));
    const normal = new Float32Array(flat.length * 3);
    for (let i = 1; i < normal.length; i += 3) normal[i] = 1;
    surface.setAttribute("normal", new BufferAttribute(normal, 3));
    surface.setIndex(faces.flat());
    (swim ? pools : surfaces).push(surface);
    for (const ring of rings) {
      ring.forEach((a, i) => {
        const b = ring[(i + 1) % ring.length];
        const v = bankAt.length / 3;
        const top = (q: Vector2) => Math.max(u + 0.1, ground.heightAt(q.x, q.y) + 0.02);
        bankAt.push(a.x, u - 1.5, a.y, b.x, u - 1.5, b.y, b.x, top(b), b.y, a.x, top(a), a.y);
        bankIndex.push(v, v + 1, v + 2, v, v + 2, v + 3);
      });
    }
  }
  if (!surfaces.length && !pools.length) return null;
  const banks = new BufferGeometry();
  banks.setAttribute("position", new BufferAttribute(new Float32Array(bankAt), 3));
  banks.setIndex(bankIndex);
  banks.computeVertexNormals();
  banks.computeBoundingSphere();
  const whole = (parts: BufferGeometry[]) => {
    if (!parts.length) return null;
    const merged = mergeGeometries(parts);
    parts.forEach((geometry) => geometry.dispose());
    merged.computeBoundingSphere();
    return merged;
  };
  return { surface: whole(surfaces), pools: whole(pools), banks };
}

/* ------------------------------------------------------------------ */
/* The country beyond                                                  */
/* ------------------------------------------------------------------ */

/** Real hills, in rings that get further apart as they get further off. */
export function buildCountry(map: GhostSurroundings, ground: Ground): BufferGeometry {
  const { e_m: e, n_m: n, radii_m: radii, spokes, u_m: heights, sea_m: sea } = map.country;
  const cols = spokes + 1;
  const positions = new Float32Array(radii.length * cols * 3);
  /** 1 where it is sea. */
  const wet = new Float32Array(radii.length * cols);
  const x1 = ground.x0 + ground.stepX * (ground.nx - 1), z1 = ground.z0 + ground.stepZ * (ground.nz - 1);
  const under = (x: number, z: number, slack: number) =>
    x > ground.x0 + slack && x < x1 - slack && z > ground.z0 + slack && z < z1 - slack;
  radii.forEach((radius, row) => {
    for (let c = 0; c < cols; c += 1) {
      const v = row * cols + c;
      const turn = (c / spokes) * Math.PI * 2;
      const x = e + Math.cos(turn) * radius, z = -(n + Math.sin(turn) * radius);
      let y = heights[row * spokes + (c % spokes)];
      wet[v] = y <= sea + 0.4 ? 1 : 0;
      // Under the near ground it only has to stay out of sight.
      if (under(x, z, 0)) y = Math.min(y, ground.heightAt(x, z)) - 6 * Math.min(1, Math.min(x - ground.x0, x1 - x, z - ground.z0, z1 - z) / 60);
      // The earth curves away: eight metres in ten kilometres.
      positions.set([x, y - (radius * radius) / 12_742_000, z], v * 3);
    }
  });
  const indices: number[] = [];
  for (let row = 0; row < radii.length - 1; row += 1) {
    for (let c = 0; c < spokes; c += 1) {
      const a = row * cols + c, b = a + cols;
      const hidden = [a, a + 1, b, b + 1].every((v) => under(positions[v * 3], positions[v * 3 + 2], 70));
      if (!hidden) indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("aWet", new BufferAttribute(wet, 1));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

/* ------------------------------------------------------------------ */
/* What the ground is made of, for whoever wants to put something on it */
/* ------------------------------------------------------------------ */

/** The two pictures of the ground, small enough to ask questions of. */
export class LandMap {
  private readonly a: Uint8ClampedArray;
  private readonly b: Uint8ClampedArray;
  private readonly width = 768;
  private readonly height: number;
  private readonly box: GhostSurroundings["ground"];

  constructor({ map, land }: GhostWorld) {
    this.box = map.ground;
    this.height = Math.max(1, Math.round((this.width * map.ground.height_m) / map.ground.width_m));
    const read = (picture: ImageBitmap) => {
      const canvas = document.createElement("canvas");
      canvas.width = this.width;
      canvas.height = this.height;
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      context.drawImage(picture, 0, 0, this.width, this.height);
      return context.getImageData(0, 0, this.width, this.height).data;
    };
    this.a = read(land[0]);
    this.b = read(land[1]);
  }

  /** Shares of each, 0 to 1. Off the edge of the map it is open country. */
  at(x: number, z: number): { gravel: number; tarmac: number; water: number; grass: number; wood: number; paving: number } | null {
    const i = Math.floor(((x - this.box.e_min_m) / this.box.width_m) * this.width);
    const j = Math.floor(((z + this.box.n_max_m) / this.box.height_m) * this.height);
    if (i < 0 || j < 0 || i >= this.width || j >= this.height) return null;
    const k = (j * this.width + i) * 4;
    const { a, b } = this;
    return {
      gravel: a[k] / 255, tarmac: a[k + 1] / 255, water: a[k + 2] / 255,
      grass: b[k] / 255, wood: b[k + 1] / 255, paving: b[k + 2] / 255,
    };
  }
}
