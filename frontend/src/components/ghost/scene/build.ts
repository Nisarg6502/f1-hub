/**
 * Geometry for the Ghost Lap world.
 *
 * Everything here is derived from the `Road`, so a circuit needs nothing more
 * than its payload to get tarmac, kerbs, barriers, lights and somewhere for the
 * crowd to sit. Real footprints from OpenStreetMap are added where we have them.
 */

import {
  BufferAttribute,
  BufferGeometry,
  Matrix4,
  Quaternion,
  ShapeUtils,
  Vector2,
  Vector3,
} from "three";

import type { IdealLap } from "@/lib/ghost/physics";
import { KERB_M } from "@/lib/ghost/physics";
import type { LapPlayer } from "@/lib/ghost/lap";
import type { Road } from "@/lib/ghost/road";
import type { GhostTrack } from "@/lib/ghost/types";
import type { TrackSceneryPayload } from "@/lib/track-scenery";

/** Deterministic PRNG, so a circuit looks the same on every visit. */
export function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const seedOf = (text: string) =>
  Array.from(text).reduce((sum, ch) => Math.imul(sum ^ ch.charCodeAt(0), 16777619), 2166136261) >>> 0;

/* ------------------------------------------------------------------ */
/* Where is the nearest bit of road?                                   */
/* ------------------------------------------------------------------ */

/** Spatial hash over the centreline, for "is this spot clear of the track?". */
export class RoadField {
  private readonly cells = new Map<number, number[]>();
  private readonly size = 40;

  constructor(readonly road: Road) {
    for (let i = 0; i < road.count; i += 2) {
      const key = this.key(road.center[i * 3], road.center[i * 3 + 2]);
      const cell = this.cells.get(key);
      if (cell) cell.push(i);
      else this.cells.set(key, [i]);
    }
  }

  private key(x: number, z: number): number {
    return (Math.floor(x / this.size) + 4096) * 8192 + (Math.floor(z / this.size) + 4096);
  }

  /**
   * Distance to the nearest road within about 80 m, and the height the ground
   * should meet there. Where two parts of the lap are close (Suzuka crosses over
   * itself) the ground belongs to whichever is lower.
   */
  near(x: number, z: number): { distance: number; index: number; floor: number; bank: number } {
    const road = this.road;
    let distance = Infinity;
    let index = -1;
    const close: number[] = [];
    for (let cx = -2; cx <= 2; cx += 1) {
      for (let cz = -2; cz <= 2; cz += 1) {
        const cell = this.cells.get(this.key(x + cx * this.size, z + cz * this.size));
        if (!cell) continue;
        for (const i of cell) {
          const d = Math.hypot(road.center[i * 3] - x, road.center[i * 3 + 2] - z);
          if (d < distance) {
            distance = d;
            index = i;
          }
          if (d < 26) close.push(i);
        }
      }
    }
    if (index < 0) return { distance, index, floor: 0, bank: 0 };
    let floor = this.surfaceUnder(index, x, z);
    const apart = 70 / road.spacing;
    for (const i of close) {
      const along = Math.abs(i - index);
      if (Math.min(along, road.count - along) < apart) continue;
      floor = Math.min(floor, road.center[i * 3 + 1]);
    }
    return { distance, index, floor, bank: Math.abs(road.right[index * 3 + 1]) };
  }

  /** Height of the road surface plane at sample `i`, extended out to a point. */
  private surfaceUnder(i: number, x: number, z: number): number {
    const road = this.road;
    const dx = x - road.center[i * 3];
    const dz = z - road.center[i * 3 + 2];
    const along = Math.max(-6, Math.min(6, dx * road.tangent[i * 3] + dz * road.tangent[i * 3 + 2]));
    const across = dx * road.right[i * 3] + dz * road.right[i * 3 + 2];
    const lat = Math.max(-road.halfLeft[i], Math.min(road.halfRight[i], across));
    return road.center[i * 3 + 1] + road.tangent[i * 3 + 1] * along + road.right[i * 3 + 1] * lat;
  }

  /** Distance to the nearest road that is not the stretch around `index`. */
  otherRoad(x: number, z: number, index: number, skipMetres = 90): number {
    const road = this.road;
    const skip = skipMetres / road.spacing;
    let distance = Infinity;
    for (let cx = -1; cx <= 1; cx += 1) {
      for (let cz = -1; cz <= 1; cz += 1) {
        const cell = this.cells.get(this.key(x + cx * this.size, z + cz * this.size));
        if (!cell) continue;
        for (const i of cell) {
          const along = Math.abs(i - index);
          if (Math.min(along, road.count - along) < skip) continue;
          distance = Math.min(
            distance,
            Math.hypot(road.center[i * 3] - x, road.center[i * 3 + 2] - z),
          );
        }
      }
    }
    return distance;
  }
}

/* ------------------------------------------------------------------ */
/* Ground                                                              */
/* ------------------------------------------------------------------ */

const GROUND_MARGIN_M = 420;
const GROUND_MAX_SIDE = 280;
/** The ground sits this far below the tarmac beside it. */
const GROUND_DROP_M = 0.28;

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

  constructor(road: Road, field: RoadField, track: GhostTrack, gap: number) {
    this.x0 = road.min.x - GROUND_MARGIN_M;
    this.z0 = road.min.z - GROUND_MARGIN_M;
    const width = road.max.x - road.min.x + GROUND_MARGIN_M * 2;
    const depth = road.max.z - road.min.z + GROUND_MARGIN_M * 2;
    this.nx = Math.min(GROUND_MAX_SIDE, Math.ceil(width / 11) + 1);
    this.nz = Math.min(GROUND_MAX_SIDE, Math.ceil(depth / 11) + 1);
    this.stepX = width / (this.nx - 1);
    this.stepZ = depth / (this.nz - 1);
    this.heights = new Float32Array(this.nx * this.nz);

    const terrain = track.terrain;
    const far = (x: number, z: number): number => {
      if (terrain) {
        // Payload rows run north, world z runs south.
        const u = (x - terrain.origin_e_m) / terrain.spacing_m;
        const v = (-z - terrain.origin_n_m) / terrain.spacing_m;
        const cu = Math.max(0, Math.min(terrain.nx - 1.001, u));
        const cv = Math.max(0, Math.min(terrain.ny - 1.001, v));
        const i = Math.floor(cu);
        const j = Math.floor(cv);
        const fu = cu - i;
        const fv = cv - j;
        const at = (a: number, b: number) => terrain.u_dm[b * terrain.nx + a] / 10;
        return (
          at(i, j) * (1 - fu) * (1 - fv) +
          at(i + 1, j) * fu * (1 - fv) +
          at(i, j + 1) * (1 - fu) * fv +
          at(i + 1, j + 1) * fu * fv
        );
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
    for (let j = 0; j < this.nz; j += 1) {
      for (let i = 0; i < this.nx; i += 1) {
        const k = j * this.nx + i;
        const x = this.x0 + i * this.stepX;
        const z = this.z0 + j * this.stepZ;
        const near = field.near(x, z);
        // The apron has to reach past the barrier by a whole cell, or the
        // triangle that spans it would cut up through the verge.
        const inner = 8 + gap + Math.max(this.stepX, this.stepZ) * 1.5;
        const blend = Math.min(1, Math.max(0, (near.distance - inner) / 46));
        const eased = blend * blend * (3 - 2 * blend);
        const wilds = eased > 0 ? far(x, z) : 0;
        const h =
          eased >= 1
            ? wilds
            : // The grid is coarser than a banked road is wide, so give it more room there.
              (near.floor - GROUND_DROP_M - near.bank * 5) * (1 - eased) + wilds * eased;
        this.heights[k] = h;
        wild[k] = eased;
        positions[k * 3] = x;
        positions[k * 3 + 2] = z;
      }
    }
    // Halfway between two roads at different heights, the nearest one changes and
    // the ground would jump. Let everything between them settle into a slope.
    for (let pass = 0; pass < 36; pass += 1) {
      for (let j = 1; j < this.nz - 1; j += 1) {
        for (let i = 1; i < this.nx - 1; i += 1) {
          const k = j * this.nx + i;
          if (wild[k] <= 0 || wild[k] >= 1) continue;
          const around = (this.heights[k - 1] + this.heights[k + 1] + this.heights[k - this.nx] + this.heights[k + this.nx]) / 4;
          this.heights[k] += (around - this.heights[k]) * 0.9;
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
/* Tarmac                                                              */
/* ------------------------------------------------------------------ */

/**
 * The racing surface. Carries everything the road shader paints with: distance,
 * lateral position, the racing line and what the pole car was doing there.
 */
export function buildSurface(road: Road, ideal: IdealLap, pole: LapPlayer): BufferGeometry {
  const rows = road.count + 1;
  const across = [-1, -0.34, 0.34, 1];
  const cols = across.length;
  const positions = new Float32Array(rows * cols * 3);
  const normals = new Float32Array(rows * cols * 3);
  const aDist = new Float32Array(rows * cols);
  const aLat = new Float32Array(rows * cols);
  /** half width left, half width right, racing line offset, ideal speed. */
  const aRoad = new Float32Array(rows * cols * 4);
  /** pole speed 0..1 of its range, throttle 0..1, brake 0/1. */
  const aPole = new Float32Array(rows * cols * 3);

  const vMin = Math.min(...pole.lap.v);
  const vMax = Math.max(...pole.lap.v);
  const sample = { s: 0, lat: 0, speed: 0, throttle: 0, braking: false, gear: 1, rpm: 0, finished: false };
  for (let row = 0; row < rows; row += 1) {
    const i = row % road.count;
    const s = row * road.spacing;
    pole.sample(pole.timeAt(Math.min(s, road.length)), sample);
    for (let c = 0; c < cols; c += 1) {
      const lat = across[c] < 0 ? across[c] * road.halfLeft[i] : across[c] * road.halfRight[i];
      const v = row * cols + c;
      for (let axis = 0; axis < 3; axis += 1) {
        positions[v * 3 + axis] = road.center[i * 3 + axis] + road.right[i * 3 + axis] * lat;
        normals[v * 3 + axis] = road.normal[i * 3 + axis];
      }
      aDist[v] = s;
      aLat[v] = lat;
      aRoad.set([road.halfLeft[i], road.halfRight[i], ideal.line[i], ideal.speed[i]], v * 4);
      aPole.set(
        [(sample.speed - vMin) / Math.max(1, vMax - vMin), sample.throttle / 100, sample.braking ? 1 : 0],
        v * 3,
      );
    }
  }
  const indices = new Uint32Array(road.count * (cols - 1) * 6);
  let o = 0;
  for (let row = 0; row < road.count; row += 1) {
    for (let c = 0; c < cols - 1; c += 1) {
      const a = row * cols + c;
      const b = a + cols;
      indices.set([a, a + 1, b, b, a + 1, b + 1], o);
      o += 6;
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("normal", new BufferAttribute(normals, 3));
  geometry.setAttribute("aDist", new BufferAttribute(aDist, 1));
  geometry.setAttribute("aLat", new BufferAttribute(aLat, 1));
  geometry.setAttribute("aRoad", new BufferAttribute(aRoad, 4));
  geometry.setAttribute("aPole", new BufferAttribute(aPole, 3));
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

interface StripPoint {
  /** Metres right of centre. */
  lat: number;
  /** Metres above the road surface plane. */
  up: number;
}

/**
 * A two-edged strip that follows the road, present only where `keep` says so.
 * Kerbs, barriers, light strips and bridge sides are all this.
 */
function buildStrip(
  road: Road,
  a: (i: number) => StripPoint,
  b: (i: number) => StripPoint,
  keep: (i: number) => boolean,
  stride = 1,
  /** Two numbers per row for the material: how wide it is, and what sort. */
  span?: (i: number) => [number, number],
): BufferGeometry {
  const rows: number[] = [];
  for (let i = 0; i < road.count; i += stride) rows.push(i);
  rows.push(road.count);
  const positions = new Float32Array(rows.length * 2 * 3);
  const dist = new Float32Array(rows.length * 2);
  const edge = new Float32Array(rows.length * 2);
  const spans = span ? new Float32Array(rows.length * 4) : null;
  const indices: number[] = [];
  rows.forEach((full, row) => {
    const i = full % road.count;
    if (spans) spans.set([...span!(i), ...span!(i)], row * 4);
    [a(i), b(i)].forEach((point, k) => {
      const v = row * 2 + k;
      for (let axis = 0; axis < 3; axis += 1) {
        positions[v * 3 + axis] =
          road.center[i * 3 + axis] +
          road.right[i * 3 + axis] * point.lat +
          (axis === 1 ? point.up : 0);
      }
      dist[v] = full * road.spacing;
      edge[v] = k;
    });
    if (row < rows.length - 1 && keep(i) && keep(rows[row + 1] % road.count)) {
      const v = row * 2;
      indices.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
    }
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(positions, 3));
  geometry.setAttribute("aDist", new BufferAttribute(dist, 1));
  geometry.setAttribute("aEdge", new BufferAttribute(edge, 1));
  if (spans) geometry.setAttribute("aSpan", new BufferAttribute(spans, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return geometry;
}

function dilate(mask: Uint8Array, before: number, after: number): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i += 1) {
    if (!mask[i]) continue;
    for (let k = -before; k <= after; k += 1) {
      out[(i + k + mask.length) % mask.length] = 1;
    }
  }
  return out;
}

/** Kerbs on the inside of each corner, and on the outside where cars run wide. */
export function buildKerbs(road: Road): BufferGeometry[] {
  const metres = (m: number) => Math.round(m / road.spacing);
  return ([-1, 1] as const).map((side) => {
    const inside = new Uint8Array(road.count);
    const outside = new Uint8Array(road.count);
    for (let i = 0; i < road.count; i += 1) {
      if (road.curvature[i] * side > 0.0055) inside[i] = 1;
      if (road.curvature[i] * side < -0.0075) outside[i] = 1;
    }
    const inner = dilate(inside, metres(8), metres(8));
    // Exit kerb: starts mid-corner on the outside and runs on down the road.
    const exit = dilate(outside, 0, metres(34));
    const half = side === -1 ? road.halfLeft : road.halfRight;
    return buildStrip(
      road,
      (i) => ({ lat: side * (half[i] - 0.04), up: 0.015 }),
      (i) => ({ lat: side * (half[i] + KERB_M), up: 0.075 }),
      (i) => inner[i] === 1 || exit[i] === 1,
    );
  });
}

/** Where there is room for something `lat` metres out, on one side. */
function clearance(road: Road, field: RoadField, side: -1 | 1, gap: number): Uint8Array {
  const half = side === -1 ? road.halfLeft : road.halfRight;
  const clear = new Uint8Array(road.count);
  for (let i = 0; i < road.count; i += 1) {
    const lat = side * (half[i] + gap);
    const x = road.center[i * 3] + road.right[i * 3] * lat;
    const z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat;
    // On the inside of a tight corner the offset curve folds back on itself.
    const folds = road.curvature[i] * lat > 0.82;
    clear[i] = !folds && field.otherRoad(x, z, i) > 9.5 ? 1 : 0;
  }
  return clear;
}

/** Barriers both sides, left out where they would stand on another piece of road. */
export function buildBarriers(road: Road, field: RoadField, gap: number, height: number): BufferGeometry[] {
  return ([-1, 1] as const).map((side) => {
    const half = side === -1 ? road.halfLeft : road.halfRight;
    const clear = clearance(road, field, side, gap);
    return buildStrip(
      road,
      (i) => ({ lat: side * (half[i] + gap), up: -1.2 }),
      (i) => ({ lat: side * (half[i] + gap), up: height }),
      (i) => clear[i] === 1,
      2,
      () => [height + 1.2, side],
    );
  });
}

export const FENCE_HEIGHT = 2.9;

/** Tell the skyline about both barriers, `height` tall. */
export function raiseBarriers(skyline: Skyline, road: Road, field: RoadField, gap: number, height: number) {
  for (const side of [-1, 1] as const) {
    const half = side === -1 ? road.halfLeft : road.halfRight;
    const clear = clearance(road, field, side, gap);
    for (let i = 0; i < road.count; i += 1) {
      if (!clear[i]) continue;
      const lat = side * (half[i] + gap);
      const x = road.center[i * 3] + road.right[i * 3] * lat, z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat;
      for (let along = 0; along < road.spacing; along += 1.5) {
        skyline.addRail(x + road.tangent[i * 3] * along, z + road.tangent[i * 3 + 2] * along, road.center[i * 3 + 1] + height);
      }
    }
  }
}

/** Catch fencing on top of the barrier: all round a street circuit, else where people sit. */
export function buildFences(
  road: Road, field: RoadField, gap: number, height: number, near: readonly Placement[] | null,
): BufferGeometry[] {
  const wanted = new Uint8Array(road.count).fill(near ? 0 : 1);
  const reach = Math.round((STAND_LENGTH * 0.7) / road.spacing);
  near?.forEach(({ s }) => {
    const at = road.indexAt(s);
    for (let k = -reach; k <= reach; k += 1) wanted[(at + k + road.count) % road.count] = 1;
  });
  return ([-1, 1] as const).map((side) => {
    const half = side === -1 ? road.halfLeft : road.halfRight;
    const clear = clearance(road, field, side, gap);
    return buildStrip(
      road,
      (i) => ({ lat: side * (half[i] + gap + 0.05), up: height }),
      (i) => ({ lat: side * (half[i] + gap + 0.05), up: height + FENCE_HEIGHT }),
      (i) => clear[i] === 1 && wanted[i] === 1,
      2,
      () => [FENCE_HEIGHT, side],
    );
  });
}

/**
 * Run-off, from the white line to the barrier.
 *
 * It lies in the plane of the road rather than on the ground mesh, because the
 * car can drive on it: the terrain grid is 11 m a cell and nothing would line up.
 */
export function buildVerges(road: Road, field: RoadField, gap: number): BufferGeometry[] {
  return ([-1, 1] as const).map((side) => {
    const half = side === -1 ? road.halfLeft : road.halfRight;
    const clear = clearance(road, field, side, gap);
    const width = (i: number) => (clear[i] === 1 ? gap + 0.5 : Math.min(gap, 2.2));
    // Gravel lies where a car that misses the corner would end up.
    const tight = new Uint8Array(road.count);
    for (let i = 0; i < road.count; i += 1) if (road.curvature[i] * side < -0.0065) tight[i] = 1;
    const metres = (m: number) => Math.round(m / road.spacing);
    const trap = dilate(tight, metres(26), metres(44));
    return buildStrip(
      road,
      (i) => ({ lat: side * (half[i] - 0.1), up: -0.03 }),
      (i) => ({ lat: side * (half[i] + width(i)), up: -0.05 }),
      () => true,
      2,
      (i) => [width(i) + 0.1, trap[i]],
    );
  });
}

/** Sides for the road slab, so a stretch on a bridge or bank has thickness. */
export function buildSlabSides(road: Road): BufferGeometry[] {
  return ([-1, 1] as const).map((side) => {
    const half = side === -1 ? road.halfLeft : road.halfRight;
    return buildStrip(
      road,
      (i) => ({ lat: side * half[i], up: 0 }),
      (i) => ({ lat: side * (half[i] + 0.4), up: -1.4 }),
      () => true,
      2,
    );
  });
}

/* ------------------------------------------------------------------ */
/* Things beside the road                                              */
/* ------------------------------------------------------------------ */

export interface Placement {
  matrix: Matrix4;
  /** Metres round the lap, for effects that follow the car. */
  s: number;
}

const UP = new Vector3(0, 1, 0);

function facing(x: number, y: number, z: number, towardsX: number, towardsZ: number): Matrix4 {
  const forward = new Vector3(towardsX, 0, towardsZ).normalize();
  const quaternion = new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), forward);
  // setFromUnitVectors is free to roll when the two are opposite; rebuild from yaw.
  quaternion.setFromAxisAngle(UP, Math.atan2(forward.x, forward.z));
  return new Matrix4().compose(new Vector3(x, y, z), quaternion, new Vector3(1, 1, 1));
}

/** Floodlight masts, alternating sides, never standing on another bit of road. */
export function placeLights(road: Road, field: RoadField, ground: Ground, gap: number): Placement[] {
  const out: Placement[] = [];
  const pitch = 46;
  const count = Math.floor(road.length / pitch);
  for (let k = 0; k < count; k += 1) {
    const s = (k + 0.5) * (road.length / count);
    const i = road.indexAt(s);
    const side = k % 2 === 0 ? 1 : -1;
    const half = side === 1 ? road.halfRight[i] : road.halfLeft[i];
    const lat = side * (half + gap + 1.4);
    if (road.curvature[i] * lat > 0.8) continue;
    const x = road.center[i * 3] + road.right[i * 3] * lat;
    const z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat;
    if (field.otherRoad(x, z, i) < 12) continue;
    const y = Math.min(ground.heightAt(x, z), road.center[i * 3 + 1]);
    out.push({
      matrix: facing(x, y, z, -road.right[i * 3] * side, -road.right[i * 3 + 2] * side),
      s,
    });
  }
  return out;
}

/** The heaviest stops on the lap, from what the pole car's speed trace shows. */
export function brakingZones(pole: LapPlayer, count: number): { from: number; apex: number; drop: number }[] {
  const zones: { from: number; apex: number; drop: number }[] = [];
  const v = pole.lap.v;
  let peak = 0;
  for (let i = 1; i < v.length - 1; i += 1) {
    if (v[i] >= v[peak]) peak = i;
    const bottom = v[i] <= v[i - 1] && v[i] < v[i + 1];
    if (bottom && v[peak] - v[i] > 55) {
      zones.push({
        from: pole.lap.s_dm[peak] / 10,
        apex: pole.lap.s_dm[i] / 10,
        drop: v[peak] - v[i],
      });
      peak = i;
    }
  }
  return zones.sort((a, b) => b.drop - a.drop).slice(0, count);
}

export const STAND_LENGTH = 34;
export const STAND_DEPTH = 15;
export const STAND_HEIGHT = 17;

/** Which side of the start straight the pits are on: the inside of the lap. */
export function pitSide(road: Road): -1 | 1 {
  let turned = 0;
  for (let i = 0; i < road.count; i += 1) turned += road.curvature[i] * road.spacing;
  if (Math.abs(turned) > Math.PI) return turned > 0 ? 1 : -1;
  // A figure of eight turns as far one way as the other and has no inside. Take
  // the side the rest of the lap lies on.
  let side = 0;
  for (let i = 0; i < road.count; i += 1) {
    side += (road.center[i * 3] - road.center[0]) * road.right[0] + (road.center[i * 3 + 2] - road.center[2]) * road.right[2];
  }
  return side > 0 ? 1 : -1;
}

/** Grandstands: along the start straight, and looking into the big stops. */
export function placeStands(
  road: Road,
  field: RoadField,
  ground: Ground,
  gap: number,
  pole: LapPlayer,
): (Placement & { pits: boolean })[] {
  const out: (Placement & { pits: boolean })[] = [];
  const inside = pitSide(road);
  const spots: { s: number; side: -1 | 1 }[] = [];
  for (let s = -230; s <= 160; s += STAND_LENGTH + 3) {
    spots.push({ s, side: 1 }, { s, side: -1 });
  }
  for (const zone of brakingZones(pole, 7)) {
    const i = road.indexAt(zone.apex);
    // The outside of the corner is where the view, and the run-off, is.
    const side: -1 | 1 = road.curvature[i] > 0 ? -1 : 1;
    for (const offset of [-95, -58, -21, 40]) spots.push({ s: zone.apex + offset, side });
  }
  const taken: Vector3[] = [];
  for (const spot of spots) {
    const i = road.indexAt(spot.s);
    const half = spot.side === 1 ? road.halfRight[i] : road.halfLeft[i];
    const lat = spot.side * (half + gap + 4);
    if (Math.abs(road.curvature[i]) > 0.012) continue;
    const x = road.center[i * 3] + road.right[i * 3] * lat;
    const z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat;
    if (field.otherRoad(x, z, i) < 30) continue;
    if (field.near(x, z).distance < half + gap + 2.5) continue;
    // The stand is as long as a lorry park: its far corners must clear the road too.
    const overRoad = [-1, 0, 1].some((end) => [0, 9, STAND_DEPTH + 3].some((deep) => {
      const along = (end * (STAND_LENGTH + 3)) / 2, out = spot.side * deep;
      const px = x + road.tangent[i * 3] * along + road.right[i * 3] * out;
      const pz = z + road.tangent[i * 3 + 2] * along + road.right[i * 3 + 2] * out;
      const { distance, index } = field.near(px, pz);
      return index >= 0 && distance < Math.max(road.halfLeft[index], road.halfRight[index]) + 2.5;
    }));
    if (overRoad) continue;
    const spotAt = new Vector3(x, 0, z);
    if (taken.some((other) => other.distanceTo(spotAt) < STAND_LENGTH)) continue;
    taken.push(spotAt);
    const y = Math.max(ground.heightAt(x, z), road.center[i * 3 + 1] - 1);
    out.push({
      matrix: facing(x, y, z, -road.right[i * 3] * spot.side, -road.right[i * 3 + 2] * spot.side),
      pits: spot.side === inside && spot.s >= -230 && spot.s <= 160,
      s: ((spot.s % road.length) + road.length) % road.length,
    });
  }
  return out;
}

/** 150 / 100 / 50 boards before the big stops, on the outside of the corner. */
export function placeBoards(road: Road, field: RoadField, gap: number, pole: LapPlayer) {
  const out: (Placement & { metres: number })[] = [];
  for (const zone of brakingZones(pole, 8)) {
    const turn = road.curvature[road.indexAt(zone.apex)];
    const side = turn > 0 ? -1 : 1;
    // The boards count down to the corner, which starts a little before its
    // slowest point.
    const corner = zone.apex - 22;
    for (const metres of [150, 100, 50]) {
      const s = corner - metres;
      if (s < zone.from - 60) continue;
      const i = road.indexAt(s);
      const half = side === 1 ? road.halfRight[i] : road.halfLeft[i];
      const lat = side * (half + Math.min(gap - 0.6, 4));
      const x = road.center[i * 3] + road.right[i * 3] * lat;
      const z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat;
      if (field.otherRoad(x, z, i) < 12) continue;
      out.push({
        matrix: facing(
          x, road.center[i * 3 + 1] - 0.3, z, -road.tangent[i * 3], -road.tangent[i * 3 + 2],
        ),
        s: ((s % road.length) + road.length) % road.length,
        metres,
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Trees and buildings                                                 */
/* ------------------------------------------------------------------ */

function insideRing(x: number, n: number, ring: number[]): boolean {
  let inside = false;
  const count = ring.length / 2;
  for (let i = 0, j = count - 1; i < count; j = i, i += 1) {
    const ei = ring[i * 2] / 10;
    const ni = ring[i * 2 + 1] / 10;
    const ej = ring[j * 2] / 10;
    const nj = ring[j * 2 + 1] / 10;
    if (ni > n !== nj > n && x < ((ej - ei) * (n - ni)) / (nj - ni) + ei) inside = !inside;
  }
  return inside;
}

const ringBox = (ring: number[]) => {
  let eMin = Infinity, eMax = -Infinity, nMin = Infinity, nMax = -Infinity;
  for (let i = 0; i < ring.length; i += 2) {
    eMin = Math.min(eMin, ring[i] / 10);
    eMax = Math.max(eMax, ring[i] / 10);
    nMin = Math.min(nMin, ring[i + 1] / 10);
    nMax = Math.max(nMax, ring[i + 1] / 10);
  }
  return { ring, eMin, eMax, nMin, nMax };
};

/** x, y, z, radius, height per tree. */
export function plantTrees(
  road: Road,
  field: RoadField,
  ground: Ground,
  gap: number,
  scenery: TrackSceneryPayload | null,
  options: { limit: number; density: number; seed: number },
): Float32Array {
  const random = mulberry32(options.seed);
  const woods = (scenery?.woods_dm ?? []).map(ringBox);
  const holes = (scenery?.wood_holes_dm ?? []).map(ringBox);
  const roofs = (scenery?.buildings ?? []).map((building) => ringBox(building.ring_dm));
  const inAny = (boxes: ReturnType<typeof ringBox>[], x: number, n: number) =>
    boxes.some(
      (box) =>
        x >= box.eMin && x <= box.eMax && n >= box.nMin && n <= box.nMax && insideRing(x, n, box.ring),
    );
  const spots: number[] = [];
  const clear = 8 + gap + 6;
  const add = (x: number, z: number) => {
    if (inAny(roofs, x, -z)) return;
    const height = 7 + random() * 9;
    spots.push(x, ground.heightAt(x, z) - 0.4, z, 2.2 + random() * 1.9, height);
  };

  for (let i = 0; i < (scenery?.trees_dm.length ?? 0); i += 2) {
    const x = scenery!.trees_dm[i] / 10;
    const z = -scenery!.trees_dm[i + 1] / 10;
    const near = field.near(x, z).distance;
    if (near > clear && near < 200) add(x, z);
  }
  // Walk the lap and plant beside it. Trees the camera can never get near are
  // not worth drawing, so nothing goes further out than about 130 m.
  const cell = 9;
  const used = new Set<number>();
  for (let i = 0; i < road.count && spots.length / 5 < options.limit; i += Math.round(7 / road.spacing)) {
    for (let k = 0; k < 5; k += 1) {
      const side = random() < 0.5 ? -1 : 1;
      const lat = side * (clear + 6 + random() ** 1.5 * 115);
      const x = road.center[i * 3] + road.right[i * 3] * lat + (random() - 0.5) * 6;
      const z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat + (random() - 0.5) * 6;
      const key = (Math.floor(x / cell) + 4096) * 8192 + Math.floor(z / cell) + 4096;
      if (used.has(key)) continue;
      const mapped = woods.length > 0;
      // Where OpenStreetMap has mapped the woodland, only plant inside it.
      const wanted = mapped
        ? inAny(woods, x, -z) && !inAny(holes, x, -z)
        : Math.sin(x * 0.011) + Math.cos(z * 0.013) + Math.sin((x + z) * 0.006) >
          1.5 - options.density * 2;
      if (!wanted || field.near(x, z).distance < clear) continue;
      used.add(key);
      add(x, z);
    }
  }
  return new Float32Array(spots.slice(0, options.limit * 5));
}

export interface CityGeometry {
  walls: BufferGeometry;
  roofs: BufferGeometry;
  /** Footprints that were drawn, with the height of their roof. */
  blocks: { ring: number[]; top: number }[];
}

interface Block {
  /** World x/z pairs. */
  ring: number[];
  height: number;
}

function inventBlocks(road: Road, field: RoadField, gap: number, seed: number, tall: number): Block[] {
  const random = mulberry32(seed);
  const blocks: Block[] = [];
  const taken: { x: number; z: number; r: number }[] = [];
  for (let i = 0; i < road.count; i += Math.round(15 / road.spacing)) {
    for (const side of [-1, 1]) {
      for (const depth of [0, 1, 2]) {
        const w = 14 + random() * 20;
        const d = 12 + random() * 18;
        const radius = Math.hypot(w, d) / 2;
        const lat = side * (8 + gap + 14 + radius + depth * 48 + random() * 16);
        const x = road.center[i * 3] + road.right[i * 3] * lat;
        const z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat;
        if (random() < 0.25) continue;
        if (field.near(x, z).distance < radius + 8 + gap + 5) continue;
        if (taken.some((t) => Math.hypot(t.x - x, t.z - z) < t.r + radius + 2)) continue;
        taken.push({ x, z, r: radius });
        const tx = road.tangent[i * 3];
        const tz = road.tangent[i * 3 + 2];
        const corners = [[-w, -d], [w, -d], [w, d], [-w, d]].flatMap(([a, b]) => [
          x + (tx * a - tz * b) / 2,
          z + (tz * a + tx * b) / 2,
        ]);
        blocks.push({ ring: corners, height: 10 + random() ** 2.2 * tall * (0.6 + depth * 0.4) });
      }
    }
  }
  return blocks;
}

/**
 * Buildings, as one buffer of walls and one of roofs.
 *
 * Real footprints where the scenery bake has them. `invent` stands in for
 * street circuits it does not cover yet.
 */
export function buildCity(
  road: Road,
  field: RoadField,
  ground: Ground,
  gap: number,
  scenery: TrackSceneryPayload | null,
  invent: { seed: number; tall: number } | null,
): CityGeometry | null {
  let blocks: Block[] = [];
  if (scenery) {
    for (const building of scenery.buildings) {
      const ring: number[] = [];
      let nearest = Infinity;
      const count = building.ring_dm.length / 2;
      for (let k = 0; k < count; k += 1) {
        const x = building.ring_dm[k * 2] / 10;
        const z = -building.ring_dm[k * 2 + 1] / 10;
        ring.push(x, z);
        nearest = Math.min(nearest, field.near(x, z).distance);
        // Midpoints too: a long wall can cross the road between two far corners.
        const j = (k + 1) % count;
        nearest = Math.min(
          nearest,
          field.near(
            (x + building.ring_dm[j * 2] / 10) / 2,
            (z - building.ring_dm[j * 2 + 1] / 10) / 2,
          ).distance,
        );
      }
      // Anything reaching onto the circuit is a bridge, a tunnel roof or a loose
      // outline. None of them can be told apart from here, and a wall across
      // the track is the one mistake that cannot be shipped.
      if (nearest < 8 + gap + 1.5) continue;
      blocks.push({ ring, height: Math.max(4, building.h_dm / 10) });
    }
  }
  if (blocks.length < 12 && invent) {
    blocks = blocks.concat(inventBlocks(road, field, gap, invent.seed, invent.tall));
  }
  if (blocks.length === 0) return null;

  const wallPositions: number[] = [];
  const wallNormals: number[] = [];
  const wallUvs: number[] = [];
  const wallSeeds: number[] = [];
  const wallIndices: number[] = [];
  const roofPositions: number[] = [];
  const roofIndices: number[] = [];
  const drawn: CityGeometry["blocks"] = [];
  blocks.forEach((block, id) => {
    const count = block.ring.length / 2;
    if (count < 3) return;
    let area = 0;
    let base = Infinity;
    for (let k = 0; k < count; k += 1) {
      const j = (k + 1) % count;
      area += block.ring[k * 2] * block.ring[j * 2 + 1] - block.ring[j * 2] * block.ring[k * 2 + 1];
      base = Math.min(base, ground.heightAt(block.ring[k * 2], block.ring[k * 2 + 1]));
    }
    if (Math.abs(area) < 24) return;
    base -= 1;
    const top = base + 1 + block.height;
    drawn.push({ ring: block.ring, top });
    const sense = area > 0 ? 1 : -1;
    let run = 0;
    const seed = ((id * 0.61803398875) % 1) + 0.001;
    for (let k = 0; k < count; k += 1) {
      const j = (k + 1) % count;
      const x0 = block.ring[k * 2], z0 = block.ring[k * 2 + 1];
      const x1 = block.ring[j * 2], z1 = block.ring[j * 2 + 1];
      const length = Math.hypot(x1 - x0, z1 - z0);
      if (length < 0.2) continue;
      const nx = (sense * (z1 - z0)) / length;
      const nz = (-sense * (x1 - x0)) / length;
      const v = wallPositions.length / 3;
      wallPositions.push(x0, base, z0, x1, base, z1, x1, top, z1, x0, top, z0);
      for (let q = 0; q < 4; q += 1) {
        wallNormals.push(nx, 0, nz);
        wallSeeds.push(seed);
      }
      const height = top - base;
      wallUvs.push(run, 0, run + length, 0, run + length, height, run, height);
      run += length;
      wallIndices.push(v, v + 1, v + 2, v, v + 2, v + 3);
    }
    const start = roofPositions.length / 3;
    const contour: Vector2[] = [];
    for (let k = 0; k < count; k += 1) {
      roofPositions.push(block.ring[k * 2], top, block.ring[k * 2 + 1]);
      contour.push(new Vector2(block.ring[k * 2], block.ring[k * 2 + 1]));
    }
    for (const face of ShapeUtils.triangulateShape(contour, [])) {
      roofIndices.push(start + face[0], start + face[1], start + face[2]);
    }
  });
  if (wallIndices.length === 0) return null;

  const walls = new BufferGeometry();
  walls.setAttribute("position", new BufferAttribute(new Float32Array(wallPositions), 3));
  walls.setAttribute("normal", new BufferAttribute(new Float32Array(wallNormals), 3));
  walls.setAttribute("uv", new BufferAttribute(new Float32Array(wallUvs), 2));
  walls.setAttribute("aSeed", new BufferAttribute(new Float32Array(wallSeeds), 1));
  walls.setIndex(wallIndices);
  walls.computeBoundingSphere();
  const roofs = new BufferGeometry();
  roofs.setAttribute("position", new BufferAttribute(new Float32Array(roofPositions), 3));
  const up = new Float32Array(roofPositions.length);
  for (let i = 1; i < up.length; i += 3) up[i] = 1;
  roofs.setAttribute("normal", new BufferAttribute(up, 3));
  roofs.setIndex(roofIndices);
  roofs.computeBoundingSphere();
  return { walls, roofs, blocks: drawn };
}

/* ------------------------------------------------------------------ */
/* Lines of sight                                                      */
/* ------------------------------------------------------------------ */

const SKY_CELL_M = 5;
const RAIL_CELL_M = 2;

/** A coarse map of how tall things are, for asking whether A can see B. */
export class Skyline {
  private readonly tops = new Map<number, number>();
  /** Barriers and fences: too thin for the coarse map, too solid to see through. */
  private readonly rails = new Map<number, number>();

  constructor(private readonly ground: Ground) {}

  private key(x: number, z: number, cell = SKY_CELL_M): number {
    return (Math.floor(x / cell) + 8192) * 16384 + (Math.floor(z / cell) + 8192);
  }

  private raise(x: number, z: number, top: number) {
    const key = this.key(x, z);
    const now = this.tops.get(key);
    if (now === undefined || now < top) this.tops.set(key, top);
  }

  addRail(x: number, z: number, top: number) {
    const key = this.key(x, z, RAIL_CELL_M);
    this.rails.set(key, Math.max(top, this.rails.get(key) ?? -Infinity));
  }

  addDisc(x: number, z: number, radius: number, top: number) {
    for (let dx = -radius; dx <= radius; dx += Math.max(1, radius)) {
      for (let dz = -radius; dz <= radius; dz += Math.max(1, radius)) this.raise(x + dx, z + dz, top);
    }
  }

  addRing(ring: number[], top: number) {
    let xMin = Infinity, xMax = -Infinity, zMin = Infinity, zMax = -Infinity;
    for (let i = 0; i < ring.length; i += 2) {
      xMin = Math.min(xMin, ring[i]);
      xMax = Math.max(xMax, ring[i]);
      zMin = Math.min(zMin, ring[i + 1]);
      zMax = Math.max(zMax, ring[i + 1]);
      const j = (i + 2) % ring.length;
      const steps = Math.ceil(Math.hypot(ring[j] - ring[i], ring[j + 1] - ring[i + 1]) / 3) || 1;
      for (let k = 0; k <= steps; k += 1) {
        this.raise(
          ring[i] + ((ring[j] - ring[i]) * k) / steps,
          ring[i + 1] + ((ring[j + 1] - ring[i + 1]) * k) / steps,
          top,
        );
      }
    }
    const tenths = ring.map((value) => value * 10);
    for (let x = xMin; x <= xMax; x += SKY_CELL_M) {
      for (let z = zMin; z <= zMax; z += SKY_CELL_M) {
        if (insideRing(x, z, tenths)) this.raise(x, z, top);
      }
    }
  }

  addStand(matrix: Matrix4) {
    const at = new Vector3();
    for (let x = -STAND_LENGTH / 2; x <= STAND_LENGTH / 2; x += 4) {
      for (let z = 1; z >= -STAND_DEPTH; z -= 4) {
        at.set(x, STAND_HEIGHT + 1, z).applyMatrix4(matrix);
        this.raise(at.x, at.z, at.y);
      }
    }
  }

  topAt(x: number, z: number): number {
    return this.tops.get(this.key(x, z)) ?? -Infinity;
  }

  sees(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    const distance = Math.hypot(bx - ax, bz - az);
    const steps = Math.ceil(distance / 4);
    for (let k = 1; k < steps; k += 1) {
      const u = k / steps;
      const x = ax + (bx - ax) * u;
      const y = ay + (by - ay) * u;
      const z = az + (bz - az) * u;
      if (y < this.ground.heightAt(x, z) + 0.45 || y < this.topAt(x, z)) return false;
    }
    // The barrier the camera itself stands at does not count.
    for (let far = 5; far < distance - 2; far += RAIL_CELL_M * 0.8) {
      const u = far / distance;
      const top = this.rails.get(this.key(ax + (bx - ax) * u, az + (bz - az) * u, RAIL_CELL_M));
      if (top !== undefined && ay + (by - ay) * u < top + 0.15) return false;
    }
    return true;
  }
}

export interface TvShot {
  /** The stretch of lap this camera covers, metres. `to` can run past the lap. */
  from: number;
  to: number;
  /** Null where nowhere beside the road has a clean view. */
  camera: { x: number; y: number; z: number } | null;
}

/** Leave out whatever stands close enough to a camera to fill its picture. */
export function clearOf<T extends Placement>(things: readonly T[], shots: readonly TvShot[], reach: number): T[] {
  return things.filter(({ matrix: { elements: at } }) =>
    shots.every(({ camera }) => !camera || Math.hypot(camera.x - at[12], camera.z - at[14]) > reach));
}

/** Fell whatever grows close enough to a camera to fill its picture. */
export function clearTrees(trees: Float32Array, shots: readonly TvShot[]): Float32Array {
  const cameras = shots.flatMap((shot) => (shot.camera ? [shot.camera] : []));
  const kept: number[] = [];
  for (let i = 0; i < trees.length; i += 5) {
    const reach = 16 + trees[i + 3];
    if (cameras.some((camera) => Math.hypot(camera.x - trees[i], camera.z - trees[i + 2]) < reach)) continue;
    for (let j = 0; j < 5; j += 1) kept.push(trees[i + j]);
  }
  return Float32Array.from(kept);
}

/**
 * Cut the lap into trackside shots.
 *
 * Tries hundreds of positions behind the barriers and, walking round the lap,
 * keeps picking the one that can hold the car longest without anything getting
 * in the way. Eau Rouge is why this is not simply "a camera at every corner":
 * from beyond the crest, the road itself hides the car.
 */
export function planShots(
  road: Road, field: RoadField, skyline: Skyline, gap: number, pole: LapPlayer, masts: readonly Placement[],
): TvShot[] {
  const bin = 12;
  const bins = Math.floor(road.length / bin);
  const binAt = (k: number) => road.indexAt((k % bins) * bin);
  const clock = Float32Array.from({ length: bins + 1 }, (_, k) => pole.timeAt(Math.min(road.length, k * bin)));
  const timeOf = (k: number) => clock[k % bins] + Math.floor(k / bins) * pole.seconds;

  const spots: { x: number; y: number; z: number; bin: number }[] = [];
  for (let s = 0; s < road.length; s += 34) {
    // Not beside the start gantry: its leg would stand in the middle of the shot.
    if (s < 45 || s > road.length - 30) continue;
    const i = road.indexAt(s);
    for (const side of [-1, 1] as const) {
      const half = side === 1 ? road.halfRight[i] : road.halfLeft[i];
      // In front of the fence, looking over the barrier.
      const lat = side * (half + gap - 0.15);
      if (road.curvature[i] * lat > 0.8) continue;
      const x = road.center[i * 3] + road.right[i * 3] * lat;
      const z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat;
      if (field.near(x, z).distance < half + gap * 0.7) continue;
      // Nor hard up against a lamp post.
      if (masts.some(({ matrix: { elements } }) => Math.hypot(elements[12] - x, elements[14] - z) < 20)) continue;
      for (const height of [1.9, 5.2, 10]) {
        const y = road.center[i * 3 + 1] + height;
        if (skyline.topAt(x, z) > y - 0.5) continue;
        spots.push({ x, y, z, bin: Math.floor(s / bin) });
      }
    }
  }

  const visible = (spot: (typeof spots)[number], k: number): boolean => {
    const i = binAt(k);
    const x = road.center[i * 3], y = road.center[i * 3 + 1] + 0.6, z = road.center[i * 3 + 2];
    const distance = Math.hypot(x - spot.x, z - spot.z);
    return distance < 210 && skyline.sees(spot.x, spot.y, spot.z, x, y, z);
  };

  const shots: TvShot[] = [];
  let k = 0;
  let previous: (typeof spots)[number] | null = null;
  while (k < bins) {
    let best: (typeof spots)[number] | null = null;
    let bestScore = 0;
    let bestRun = 0;
    for (const spot of spots) {
      // How far ahead of the car this camera is. It should be coming towards us.
      const lead = (spot.bin - k + bins) % bins;
      if (lead < 3 || lead > 19) continue;
      let run = 0;
      while (run < 42 && timeOf(k + run) - timeOf(k) < 6.2 && run - lead < 7 && visible(spot, k + run)) run += 1;
      if (run < 7) continue;
      const seconds = timeOf(k + run) - timeOf(k);
      let score = seconds;
      if (spot.y - road.center[binAt(spot.bin) * 3 + 1] < 3) score += 0.5;
      if (previous && Math.hypot(previous.x - spot.x, previous.z - spot.z) < 60) score -= 1.5;
      if (run <= lead) score -= 0.8;
      if (score > bestScore) {
        bestScore = score;
        best = spot;
        bestRun = run;
      }
    }
    if (best) {
      shots.push({ from: k * bin, to: (k + bestRun) * bin, camera: { x: best.x, y: best.y, z: best.z } });
      previous = best;
      k += bestRun;
    } else {
      // Nothing works from here. Hand over for a moment and look again.
      const last = shots[shots.length - 1];
      if (last && !last.camera) last.to = (k + 6) * bin;
      else shots.push({ from: k * bin, to: (k + 6) * bin, camera: null });
      k += 6;
    }
  }
  return shots;
}
