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
  Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

import type { IdealLap } from "@/lib/ghost/physics";
import { KERB_M } from "@/lib/ghost/physics";
import type { LapPlayer } from "@/lib/ghost/lap";
import { CONCRETE, type Road } from "@/lib/ghost/road";
import { clearFromAbove, type Flight } from "./flight";
import type { Ground, LandMap } from "./ground";
import type { Stand } from "./stands";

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
   * Distance to the nearest road within about 80 m, how far beyond its barrier
   * that is, and the height the ground should meet there. Where two parts of the
   * lap are close (Suzuka crosses over itself) the ground belongs to whichever
   * is lower.
   */
  near(x: number, z: number): { distance: number; beyond: number; index: number; floor: number; bank: number } {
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
    if (index < 0) return { distance, beyond: distance, index, floor: 0, bank: 0 };
    let floor = this.surfaceUnder(index, x, z);
    const apart = 70 / road.spacing;
    for (const i of close) {
      const along = Math.abs(i - index);
      if (Math.min(along, road.count - along) < apart) continue;
      floor = Math.min(floor, road.center[i * 3 + 1]);
    }
    return { distance, beyond: distance - this.reach(index, x, z), index, floor, bank: Math.abs(road.right[index * 3 + 1]) };
  }

  /** From the centre of the road at sample `i` to its barrier, on the side a point is on. */
  private reach(i: number, x: number, z: number): number {
    const road = this.road;
    const across = (x - road.center[i * 3]) * road.right[i * 3] + (z - road.center[i * 3 + 2]) * road.right[i * 3 + 2];
    return across > 0 ? road.halfRight[i] + road.wallRight[i] : road.halfLeft[i] + road.wallLeft[i];
  }

  /** Height of the road and its run-off at sample `i`, carried on level from the barrier. */
  private surfaceUnder(i: number, x: number, z: number): number {
    const road = this.road;
    const dx = x - road.center[i * 3];
    const dz = z - road.center[i * 3 + 2];
    const along = Math.max(-6, Math.min(6, dx * road.tangent[i * 3] + dz * road.tangent[i * 3 + 2]));
    const across = dx * road.right[i * 3] + dz * road.right[i * 3 + 2];
    const lat = Math.max(-road.halfLeft[i] - road.wallLeft[i], Math.min(road.halfRight[i] + road.wallRight[i], across));
    return road.center[i * 3 + 1] + road.tangent[i * 3 + 1] * along + road.rise(i, lat);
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
/** On streets they are only where a corner is tight enough to cut. */
export function buildKerbs(road: Road, street = false): BufferGeometry[] {
  const metres = (m: number) => Math.round(m / road.spacing);
  return ([-1, 1] as const).map((side) => {
    const inside = new Uint8Array(road.count);
    const outside = new Uint8Array(road.count);
    for (let i = 0; i < road.count; i += 1) {
      if (road.curvature[i] * side > (street ? 0.0125 : 0.0055)) inside[i] = 1;
      if (road.curvature[i] * side < (street ? -0.021 : -0.0075)) outside[i] = 1;
    }
    const inner = dilate(inside, metres(street ? 4 : 8), metres(street ? 4 : 8));
    // Exit kerb: starts mid-corner on the outside and runs on down the road.
    const exit = dilate(outside, 0, metres(street ? 12 : 34));
    const half = side === -1 ? road.halfLeft : road.halfRight;
    return buildStrip(
      road,
      (i) => beside(road, i, side * (half[i] - 0.04), 0.012),
      (i) => beside(road, i, side * (half[i] + KERB_M), 0.07),
      (i) => inner[i] === 1 || exit[i] === 1,
    );
  });
}

/** Where a barrier can stand on one side: not on another piece of the road. */
function clearance(road: Road, field: RoadField, side: -1 | 1): Uint8Array {
  const half = side === -1 ? road.halfLeft : road.halfRight;
  const wall = side === -1 ? road.wallLeft : road.wallRight;
  const clear = new Uint8Array(road.count);
  for (let i = 0; i < road.count; i += 1) {
    const lat = side * (half[i] + wall[i]);
    const x = road.center[i * 3] + road.right[i * 3] * lat;
    const z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat;
    // On the inside of a tight corner the offset curve folds back on itself.
    const folds = road.curvature[i] * lat > 0.86;
    clear[i] = !folds && field.otherRoad(x, z, i) > half[i] + 0.9 ? 1 : 0;
  }
  return clear;
}

/** Height of the ground beside the barrier, above the centre of the road, plus `up`. */
const beside = (road: Road, i: number, lat: number, up: number): StripPoint =>
  ({ lat, up: road.rise(i, lat) - road.right[i * 3 + 1] * lat + up });

export const STEEL_HEIGHT = 0.96;
export const WALL_HEIGHT = 1.08;

/**
 * Barriers both sides: the face, and for concrete the top and the back of it.
 * Left out where they would stand on another piece of road.
 */
export function buildBarriers(road: Road, field: RoadField): { faces: BufferGeometry[]; tops: BufferGeometry[] } {
  const faces: BufferGeometry[] = [], tops: BufferGeometry[] = [];
  for (const side of [-1, 1] as const) {
    const half = side === -1 ? road.halfLeft : road.halfRight;
    const wall = side === -1 ? road.wallLeft : road.wallRight;
    const kind = side === -1 ? road.kindLeft : road.kindRight;
    const clear = clearance(road, field, side);
    const height = (i: number) => (kind[i] === CONCRETE ? WALL_HEIGHT : STEEL_HEIGHT);
    const lat = (i: number, more: number) => side * (half[i] + wall[i] + more);
    faces.push(buildStrip(
      road, (i) => beside(road, i, lat(i, 0), -1.2), (i) => beside(road, i, lat(i, 0), height(i)),
      (i) => clear[i] === 1, 2, (i) => [height(i) + 1.2, side * kind[i]],
    ));
    tops.push(
      buildStrip(
        road, (i) => beside(road, i, lat(i, 0), height(i)), (i) => beside(road, i, lat(i, 0.32), height(i)),
        (i) => clear[i] === 1 && kind[i] === CONCRETE, 2, () => [0.32, side * CONCRETE],
      ),
      buildStrip(
        road, (i) => beside(road, i, lat(i, 0.32), -1.2), (i) => beside(road, i, lat(i, 0.32), height(i)),
        (i) => clear[i] === 1 && kind[i] === CONCRETE, 2, (i) => [height(i) + 1.2, side * CONCRETE],
      ),
    );
  }
  return { faces, tops };
}

/** Tyres and foam in front of the wall, where a car that did not stop would arrive. */
export function buildCushions(road: Road, field: RoadField, pole: LapPlayer): BufferGeometry[] {
  const wanted: Record<-1 | 1, Uint8Array> = { [-1]: new Uint8Array(road.count), 1: new Uint8Array(road.count) };
  for (const zone of brakingZones(pole, 10)) {
    const apex = road.indexAt(zone.apex);
    const side = road.curvature[apex] > 0 ? -1 : 1;
    const metres = (m: number) => Math.round(m / road.spacing);
    for (let k = -metres(26); k < metres(18); k += 1) wanted[side][(apex + k + road.count) % road.count] = 1;
  }
  return ([-1, 1] as const).map((side) => {
    const half = side === -1 ? road.halfLeft : road.halfRight;
    const wall = side === -1 ? road.wallLeft : road.wallRight;
    const clear = clearance(road, field, side);
    const lat = (i: number, less: number) => side * (half[i] + wall[i] - less);
    const keep = (i: number) => clear[i] === 1 && wanted[side][i] === 1 && wall[i] > 2.4;
    // Their face is where the car stops, so the blocks go back over the wall.
    const front = buildStrip(road, (i) => beside(road, i, lat(i, 0.04), -0.3), (i) => beside(road, i, lat(i, 0.04), 1.14), keep, 1, () => [1.44, side]);
    const top = buildStrip(road, (i) => beside(road, i, lat(i, 0.04), 1.14), (i) => beside(road, i, lat(i, -0.9), 1.14), keep, 1, () => [0.94, side * 2]);
    const both = mergeGeometries([front, top]);
    front.dispose();
    top.dispose();
    return both;
  });
}

export const FENCE_HEIGHT = 3.1;

/** Tell the skyline about both barriers, and any fence on top. */
export function raiseBarriers(skyline: Skyline, road: Road, field: RoadField, fenced: readonly Uint8Array[]) {
  ([-1, 1] as const).forEach((side, k) => {
    const half = side === -1 ? road.halfLeft : road.halfRight;
    const wall = side === -1 ? road.wallLeft : road.wallRight;
    const clear = clearance(road, field, side);
    for (let i = 0; i < road.count; i += 1) {
      if (!clear[i]) continue;
      const lat = side * (half[i] + wall[i]);
      const x = road.center[i * 3] + road.right[i * 3] * lat, z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat;
      const top = road.center[i * 3 + 1] + road.rise(i, lat) + WALL_HEIGHT + (fenced[k][i] ? FENCE_HEIGHT : 0);
      for (let along = 0; along < road.spacing; along += 1.5) {
        skyline.addRail(x + road.tangent[i * 3] * along, z + road.tangent[i * 3 + 2] * along, top);
      }
    }
  });
}

/** Where there is catch fencing: all round a street circuit, else in front of where people sit. */
export function fenceAlong(road: Road, field: RoadField, stands: readonly Stand[] | null): Uint8Array[] {
  return ([-1, 1] as const).map((side) => {
    const wanted = new Uint8Array(road.count).fill(stands ? 0 : 1);
    stands?.forEach(({ front }) => front.forEach(({ x, z }) => {
      const { index, distance } = field.near(x, z);
      if (index < 0 || distance > 75) return;
      const across = (x - road.center[index * 3]) * road.right[index * 3] + (z - road.center[index * 3 + 2]) * road.right[index * 3 + 2];
      if (Math.sign(across) !== side) return;
      const reach = Math.round(16 / road.spacing);
      for (let k = -reach; k <= reach; k += 1) wanted[(index + k + road.count) % road.count] = 1;
    }));
    return wanted;
  });
}

/** The fence itself: up from the barrier, then leaning in over the track. */
export function buildFences(road: Road, field: RoadField, wanted: readonly Uint8Array[]): BufferGeometry[] {
  return ([-1, 1] as const).map((side, k) => {
    const half = side === -1 ? road.halfLeft : road.halfRight;
    const wall = side === -1 ? road.wallLeft : road.wallRight;
    const clear = clearance(road, field, side);
    const keep = (i: number) => clear[i] === 1 && wanted[k][i] === 1;
    const at = (more: number, up: number) => (i: number) => beside(road, i, side * (half[i] + wall[i] + more), up);
    const straight = STEEL_HEIGHT + FENCE_HEIGHT - 0.8;
    const lower = buildStrip(road, at(0.16, STEEL_HEIGHT - 0.1), at(0.16, straight), keep, 2, () => [straight - STEEL_HEIGHT + 0.1, side]);
    const upper = buildStrip(road, at(0.16, straight), at(-0.45, straight + 0.72), keep, 2, () => [0.94, side]);
    const both = mergeGeometries([lower, upper]);
    lower.dispose();
    upper.dispose();
    return both;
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
export function placeLights(road: Road, field: RoadField, ground: Ground): Placement[] {
  const out: Placement[] = [];
  const pitch = 46;
  const count = Math.floor(road.length / pitch);
  for (let k = 0; k < count; k += 1) {
    const s = (k + 0.5) * (road.length / count);
    const i = road.indexAt(s);
    const side = k % 2 === 0 ? 1 : -1;
    const lat = side * (road.edgeAt(s, side) + road.wallAt(s, side) + 1.4);
    if (road.curvature[i] * lat > 0.8) continue;
    const x = road.center[i * 3] + road.right[i * 3] * lat;
    const z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat;
    if (field.otherRoad(x, z, i) < 12) continue;
    const y = Math.min(ground.heightAt(x, z), road.center[i * 3 + 1] + road.rise(i, lat));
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
const STAND_DEPTH = 15;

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

/** The pit building, in lengths, for a circuit that has none on the map. */
export function placePits(road: Road, field: RoadField, ground: Ground, blocked: (x: number, z: number) => boolean): Placement[] {
  const out: Placement[] = [];
  const side = pitSide(road);
  for (let s = -230; s <= 160; s += STAND_LENGTH + 3) {
    const i = road.indexAt(s);
    if (Math.abs(road.curvature[i]) > 0.012) continue;
    const lat = side * (road.edgeAt(s, side) + road.wallAt(s, side) + 4);
    const at = (along: number, deep: number) => [
      road.center[i * 3] + road.tangent[i * 3] * along + road.right[i * 3] * (lat + side * deep),
      road.center[i * 3 + 2] + road.tangent[i * 3 + 2] * along + road.right[i * 3 + 2] * (lat + side * deep),
    ] as const;
    const clear = [-1, 0, 1].every((end) => [0, 9, STAND_DEPTH + 3].every((deep) => {
      const [x, z] = at((end * (STAND_LENGTH + 3)) / 2, deep);
      return !blocked(x, z) && field.near(x, z).beyond > 1.5;
    }));
    if (!clear) continue;
    const [x, z] = at(0, 0);
    out.push({
      matrix: facing(x, Math.max(ground.heightAt(x, z), road.center[i * 3 + 1] - 1), z, -road.right[i * 3] * side, -road.right[i * 3 + 2] * side),
      s: ((s % road.length) + road.length) % road.length,
    });
  }
  return out;
}

/** 150 / 100 / 50 boards before the big stops, on the outside of the corner. */
export function placeBoards(road: Road, field: RoadField, pole: LapPlayer) {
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
      const lat = side * (road.edgeAt(s, side) + Math.min(road.wallAt(s, side) - 0.6, 4));
      const x = road.center[i * 3] + road.right[i * 3] * lat;
      const z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat;
      if (field.otherRoad(x, z, i) < 12) continue;
      out.push({
        matrix: facing(
          x, road.center[i * 3 + 1] + road.rise(i, lat) - 0.3, z, -road.tangent[i * 3], -road.tangent[i * 3 + 2],
        ),
        s: ((s % road.length) + road.length) % road.length,
        metres,
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Trees                                                               */
/* ------------------------------------------------------------------ */

function insideRing(x: number, z: number, ring: readonly number[]): boolean {
  let inside = false;
  const count = ring.length / 2;
  for (let i = 0, j = count - 1; i < count; j = i, i += 1) {
    const xi = ring[i * 2], zi = ring[i * 2 + 1], xj = ring[j * 2], zj = ring[j * 2 + 1];
    if (zi > z !== zj > z && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}

/** x, y, z, radius, height per tree: the mapped ones, then woods where the map has woods. */
export function plantTrees(
  road: Road,
  field: RoadField,
  ground: Ground,
  land: LandMap | null,
  mapped: readonly number[],
  blocked: (x: number, z: number) => boolean,
  options: { limit: number; density: number; seed: number },
): Float32Array {
  const random = mulberry32(options.seed);
  const spots: number[] = [];
  const add = (x: number, z: number, short = 1) => {
    if (blocked(x, z)) return;
    const height = (8 + random() * 8) * short;
    spots.push(x, ground.heightAt(x, z) - 0.35, z, 2.2 + random() * 1.9, height);
  };
  const cell = 5.5;
  const used = new Set<number>();
  const keyOf = (x: number, z: number) => (Math.floor(x / cell) + 4096) * 8192 + Math.floor(z / cell) + 4096;
  // Nearest the road first, so that it is the far ones a phone goes without.
  const singles = Array.from({ length: mapped.length / 2 }, (_, i) => ({ x: mapped[i * 2] / 10, z: -mapped[i * 2 + 1] / 10 }))
    .map((tree) => ({ ...tree, beyond: field.near(tree.x, tree.z).beyond }))
    .sort((a, b) => a.beyond - b.beyond);
  for (const { x, z, beyond } of singles) {
    if (beyond < 2.2 || spots.length / 5 >= options.limit * 0.6) continue;
    used.add(keyOf(x, z));
    add(x, z, 0.85);
  }
  // Walk the lap and plant beside it. Trees the camera can never get near are
  // not worth drawing, so nothing goes further out than about 190 m.
  const rounds = 14;
  for (let round = 0; round < rounds; round += 1) {
    for (let i = round % 3; i < road.count && spots.length / 5 < options.limit; i += Math.round(6 / road.spacing)) {
      const side = random() < 0.5 ? -1 : 1;
      const from = side === 1 ? road.halfRight[i] + road.wallRight[i] : road.halfLeft[i] + road.wallLeft[i];
      const lat = side * (from + 3.5 + ((round + random()) / rounds) ** 1.35 * 185);
      const x = road.center[i * 3] + road.right[i * 3] * lat + (random() - 0.5) * 5;
      const z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat + (random() - 0.5) * 5;
      const key = keyOf(x, z);
      if (used.has(key)) continue;
      const what = land?.at(x, z);
      const bare = what ? what.tarmac + what.water + what.gravel + what.paving * 0.8 : 0;
      if (bare > 0.35) continue;
      const wanted = what && what.wood > 0.5
        || (!what || what.wood < 0.2) && Math.sin(x * 0.011) + Math.cos(z * 0.013) + Math.sin((x + z) * 0.006)
          > (land ? 2.35 : 1.5) - options.density * (land ? 1.1 : 2);
      if (!wanted || field.near(x, z).beyond < 3) continue;
      used.add(key);
      add(x, z);
    }
  }
  return new Float32Array(spots.slice(0, options.limit * 5));
}

/** Is this spot inside any of these outlines? */
export function outlines(rings: readonly (readonly number[])[]): (x: number, z: number) => boolean {
  const boxes = rings.map((ring) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < ring.length; i += 2) {
      x0 = Math.min(x0, ring[i]); x1 = Math.max(x1, ring[i]);
      z0 = Math.min(z0, ring[i + 1]); z1 = Math.max(z1, ring[i + 1]);
    }
    return { ring, x0: x0 - 1.5, x1: x1 + 1.5, z0: z0 - 1.5, z1: z1 + 1.5 };
  });
  const size = 60;
  const cells = new Map<number, typeof boxes>();
  const key = (i: number, j: number) => (i + 4096) * 8192 + j + 4096;
  for (const box of boxes) {
    for (let i = Math.floor(box.x0 / size); i <= Math.floor(box.x1 / size); i += 1) {
      for (let j = Math.floor(box.z0 / size); j <= Math.floor(box.z1 / size); j += 1) {
        const at = key(i, j), cell = cells.get(at);
        if (cell) cell.push(box);
        else cells.set(at, [box]);
      }
    }
  }
  return (x, z) => (cells.get(key(Math.floor(x / size), Math.floor(z / size))) ?? [])
    .some((box) => x >= box.x0 && x <= box.x1 && z >= box.z0 && z <= box.z1 && insideRing(x, z, box.ring));
}

/* ------------------------------------------------------------------ */
/* Lines of sight                                                      */
/* ------------------------------------------------------------------ */

const SKY_CELL_M = 5;
/** Buildings need a finer one: a street in Monaco is only two of the others wide. */
const SOLID_CELL_M = 2;
/** Nothing further from the road than this comes between two places on it, or a helicopter and it. */
const SOLID_REACH_M = 130;
const RAIL_CELL_M = 2;

/** A coarse map of how tall things are, for asking whether A can see B. */
export class Skyline {
  private readonly tops = new Map<number, number>();
  /** The same for buildings and grandstands, row by row from the corner at `x0`, `z0`. */
  private readonly solids: Float32Array;
  private readonly across: number;
  private readonly down: number;
  private readonly x0: number;
  private readonly z0: number;
  /** Barriers and fences: too thin for the coarse map, too solid to see through. */
  private readonly rails = new Map<number, number>();

  constructor(private readonly ground: Ground, road: Road) {
    this.x0 = road.min.x - SOLID_REACH_M;
    this.z0 = road.min.z - SOLID_REACH_M;
    this.across = Math.ceil((road.max.x + SOLID_REACH_M - this.x0) / SOLID_CELL_M);
    this.down = Math.ceil((road.max.z + SOLID_REACH_M - this.z0) / SOLID_CELL_M);
    this.solids = new Float32Array(this.across * this.down).fill(-Infinity);
  }

  private key(x: number, z: number, cell = SKY_CELL_M): number {
    return (Math.floor(x / cell) + 8192) * 16384 + (Math.floor(z / cell) + 8192);
  }

  private raise(x: number, z: number, top: number) {
    const key = this.key(x, z);
    const now = this.tops.get(key);
    if (now === undefined || now < top) this.tops.set(key, top);
  }

  /** Part of one row of the fine map, from `a` to `b`. */
  private raiseRow(row: number, a: number, b: number, top: number) {
    if (row < 0 || row >= this.down) return;
    const from = Math.max(0, Math.floor((a - this.x0) / SOLID_CELL_M)), to = Math.min(this.across - 1, Math.floor((b - this.x0) / SOLID_CELL_M));
    for (let at = row * this.across + from; at <= row * this.across + to; at += 1) if (this.solids[at] < top) this.solids[at] = top;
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

  addRing(ring: readonly number[], top: number) {
    let first = Infinity, last = -Infinity;
    for (let i = 0; i < ring.length; i += 2) {
      const j = (i + 2) % ring.length;
      first = Math.min(first, ring[i + 1]);
      last = Math.max(last, ring[i + 1]);
      // Every square its walls touch, then what is inside them.
      const steps = Math.ceil(Math.hypot(ring[j] - ring[i], ring[j + 1] - ring[i + 1]) / (SOLID_CELL_M * 0.6)) || 1;
      for (let k = 0; k <= steps; k += 1) {
        const x = ring[i] + ((ring[j] - ring[i]) * k) / steps, z = ring[i + 1] + ((ring[j + 1] - ring[i + 1]) * k) / steps;
        this.raiseRow(Math.floor((z - this.z0) / SOLID_CELL_M), x, x, top);
      }
    }
    const crossings: number[] = [];
    for (let row = Math.max(0, Math.floor((first - this.z0) / SOLID_CELL_M)); row <= Math.min(this.down - 1, Math.floor((last - this.z0) / SOLID_CELL_M)); row += 1) {
      const z = this.z0 + (row + 0.5) * SOLID_CELL_M;
      crossings.length = 0;
      for (let i = 0; i < ring.length; i += 2) {
        const j = (i + 2) % ring.length;
        if (ring[i + 1] > z === ring[j + 1] > z) continue;
        crossings.push(ring[i] + ((ring[j] - ring[i]) * (z - ring[i + 1])) / (ring[j + 1] - ring[i + 1]));
      }
      crossings.sort((p, q) => p - q);
      for (let k = 0; k + 1 < crossings.length; k += 2) this.raiseRow(row, crossings[k], crossings[k + 1], top);
    }
  }

  topAt(x: number, z: number): number {
    return Math.max(this.tops.get(this.key(x, z)) ?? -Infinity, this.solidAt(x, z));
  }

  private solidAt(x: number, z: number): number {
    const col = Math.floor((x - this.x0) / SOLID_CELL_M), row = Math.floor((z - this.z0) / SOLID_CELL_M);
    return col < 0 || row < 0 || col >= this.across || row >= this.down ? -Infinity : this.solids[row * this.across + col];
  }

  /** Does a building or a grandstand hide B from A, or stand where A is? */
  hides(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    const steps = Math.ceil(Math.hypot(bx - ax, bz - az) / (SOLID_CELL_M * 0.8));
    for (let k = 0; k < steps; k += 1) {
      const u = k / steps;
      if (ay + (by - ay) * u < this.solidAt(ax + (bx - ax) * u, az + (bz - az) * u)) return true;
    }
    return false;
  }

  sees(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean {
    const distance = Math.hypot(bx - ax, bz - az);
    const steps = Math.ceil(distance / 4);
    for (let k = 1; k < steps; k += 1) {
      const u = k / steps;
      const x = ax + (bx - ax) * u;
      const y = ay + (by - ay) * u;
      const z = az + (bz - az) * u;
      if (y < this.ground.heightAt(x, z) + 0.45 || y < (this.tops.get(this.key(x, z)) ?? -Infinity)) return false;
    }
    if (this.hides(ax, ay, az, bx, by, bz)) return false;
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
  /** Whether the car can be seen from the air for all of it. */
  fromAbove: boolean;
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
  road: Road, field: RoadField, skyline: Skyline, pole: LapPlayer, masts: readonly Placement[], tunnels: readonly { from: number; to: number }[],
  flight: Flight,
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
      const gap = road.wallAt(s, side);
      // In front of the fence, looking over the barrier.
      const lat = side * (half + gap - 0.15);
      if (road.curvature[i] * lat > 0.8) continue;
      const x = road.center[i * 3] + road.right[i * 3] * lat;
      const z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat;
      if (field.near(x, z).distance < half + gap * 0.7) continue;
      // Nor hard up against a lamp post.
      if (masts.some(({ matrix: { elements } }) => Math.hypot(elements[12] - x, elements[14] - z) < 20)) continue;
      for (const height of [1.9, 5.2, 10]) {
        const y = road.center[i * 3 + 1] + road.rise(i, lat) + height;
        // Under a tunnel's ceiling, or not in it at all.
        if (height > 3 && tunnels.some(({ from, to }) => s > from - 30 && s < to + 30)) continue;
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
      if (lead < 2 || lead > 19) continue;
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
      shots.push({ from: k * bin, to: (k + bestRun) * bin, camera: { x: best.x, y: best.y, z: best.z }, fromAbove: true });
      previous = best;
      k += bestRun;
    } else {
      // Nothing works from here. Hand over for a moment and look again.
      const last = shots[shots.length - 1];
      if (last && !last.camera) last.to = (k + 6) * bin;
      else shots.push({ from: k * bin, to: (k + 6) * bin, camera: null, fromAbove: true });
      k += 6;
    }
  }
  return shots.map((shot) => ({ ...shot, fromAbove: clearFromAbove(flight, road, shot.from, shot.to) }));
}
