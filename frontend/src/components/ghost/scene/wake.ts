/**
 * The water each car leaves in the air, described once for everything that
 * draws it.
 *
 * A wake is the path the car has just taken, as a short chain of points going
 * back three seconds, each knowing how hard the tyres were throwing water when
 * the car was there. It is read off the lap, never stored, so it is right after
 * a jump and runs backwards when the lap does.
 */

import { Data3DTexture, LinearFilter, RepeatWrapping, RGFormat, Vector4, type IUniform } from "three";

import { emptyPose } from "@/lib/ghost/road";
import type { Actor, GhostRuntime } from "../runtime";
import { mulberry32 } from "./build";

/** The most cars whose water is drawn at once. */
export const WAKES = 4;
/** Seconds ago, for each point of the chain: close together where it matters. */
const AGES = [0, 0.03, 0.07, 0.12, 0.19, 0.28, 0.4, 0.55, 0.74, 0.98, 1.3, 1.7, 2.2, 2.9];
export const NODES = AGES.length;

export interface WakeUniforms {
  [key: string]: IUniform;
  /** Where it was, at road height, and how many metres behind it is now. */
  uNode: IUniform<Vector4[]>;
  /** Which way was right (flat), how hard it was throwing water, and seconds ago. */
  uSide: IUniform<Vector4[]>;
  /** The light on the back, and how bright it is. */
  uTail: IUniform<Vector4[]>;
  /** Metres round the lap, and km/h over a hundred. */
  uGone: IUniform<Vector4[]>;
  /** Corners of a box round each wake. */
  uLow: IUniform<Vector4[]>;
  uHigh: IUniform<Vector4[]>;
  uWakes: IUniform<number>;
  /** The lap clock. */
  uClock: IUniform<number>;
  /** The car in focus, and how clear a view of it to keep. */
  uClear: IUniform<Vector4>;
}

const many = (count: number) => Array.from({ length: count }, () => new Vector4());

export const createWakes = (): WakeUniforms => ({
  uNode: { value: many(WAKES * NODES) },
  uSide: { value: many(WAKES * NODES) },
  uTail: { value: many(WAKES) },
  uGone: { value: many(WAKES) },
  uLow: { value: many(WAKES) },
  uHigh: { value: many(WAKES) },
  uWakes: { value: 0 },
  uClock: { value: 0 },
  uClear: { value: new Vector4() },
});

/** The light on the back of a car in the wet: four flashes a second. */
export function beaconAt(clock: number, car: number): number {
  return (((clock * 3.6 + car * 0.31) % 1) + 1) % 1 < 0.55 ? 1 : 0.12;
}

function speedAt(runtime: GhostRuntime, actor: Actor, t: number): number {
  return runtime.driving && actor === runtime.you ? actor.sample.speed : actor.player.speedAt(t);
}

const pose = emptyPose();

export function updateWakes(runtime: GhostRuntime, uniforms: WakeUniforms, most: number, wet: number) {
  const { clock, view, hero } = runtime;
  uniforms.uClock.value = clock + 200;
  // From up on the map a plume is smaller than a pixel.
  if (wet <= 0 || runtime.mapView > 0) {
    uniforms.uWakes.value = 0;
    return;
  }
  const cars = runtime.nearest(Math.min(most, WAKES));
  uniforms.uWakes.value = cars.length;
  cars.forEach(({ actor, index }, c) => {
    const { frame } = actor;
    const low = uniforms.uLow.value[c].set(Infinity, Infinity, Infinity, 0);
    const high = uniforms.uHigh.value[c].set(-Infinity, -Infinity, -Infinity, 0);
    let behind = 0, x = 0, z = 0;
    AGES.forEach((age, i) => {
      const p = runtime.trailAt(actor, age, pose);
      const step = i === 0 ? 0 : Math.hypot(p.x - x, p.z - z);
      behind += step;
      x = p.x;
      z = p.z;
      const flat = Math.hypot(p.rx, p.rz) || 1;
      const speed = speedAt(runtime, actor, clock - age) / 3.6;
      // A driven car has only been anywhere since it set off.
      const thrown = i > 0 && step < 0.01 ? 0 : Math.min(1, Math.max(0, (speed - 11) / 56));
      uniforms.uNode.value[c * NODES + i].set(p.x, p.y, p.z, behind);
      uniforms.uSide.value[c * NODES + i].set(p.rx / flat, p.rz / flat, thrown * wet, age);
      low.set(Math.min(low.x, p.x - 6), Math.min(low.y, p.y - 0.4), Math.min(low.z, p.z - 6), 0);
      high.set(Math.max(high.x, p.x + 6), Math.max(high.y, p.y + 7), Math.max(high.z, p.z + 6), 0);
    });
    uniforms.uTail.value[c].set(
      frame.x - frame.fx * 2.5 + frame.ux * 0.36, frame.y - frame.fy * 2.5 + frame.uy * 0.36, frame.z - frame.fz * 2.5 + frame.uz * 0.36,
      beaconAt(clock, index) * wet,
    );
    uniforms.uGone.value[c].set(frame.rolled, actor.sample.speed / 100, index, 0);
  });
  uniforms.uClear.value.set(hero.frame.x, hero.frame.y + 0.55, hero.frame.z, view.clear);
}

/** Rough cloud that tiles in every direction: billows in red, fine grain in green. */
export function cloudTexture(size: number): Data3DTexture {
  const random = mulberry32(80711);
  const lattice = (cells: number) => {
    const values = Float32Array.from({ length: cells ** 3 }, () => random());
    const scale = cells / size;
    return (x: number, y: number, z: number) => {
      const px = x * scale, py = y * scale, pz = z * scale;
      const ix = Math.floor(px), iy = Math.floor(py), iz = Math.floor(pz);
      const ease = (t: number) => t * t * (3 - 2 * t);
      const u = ease(px - ix), v = ease(py - iy), w = ease(pz - iz);
      const jx = (ix + 1) % cells, jy = (iy + 1) % cells, jz = (iz + 1) % cells;
      const at = (a: number, b: number, c: number) => values[(c * cells + b) * cells + a];
      const row = (b: number, c: number) => at(ix, b, c) + (at(jx, b, c) - at(ix, b, c)) * u;
      const sheet = (c: number) => row(iy, c) + (row(jy, c) - row(iy, c)) * v;
      return sheet(iz) + (sheet(jz) - sheet(iz)) * w;
    };
  };
  const big = [4, 8, 16].map(lattice);
  const fine = [16, 32].map(lattice);
  /** Folded over, so it has the creases a billow has. */
  const fold = (value: number) => 1 - Math.abs(value * 2 - 1);
  const data = new Uint8Array(size ** 3 * 2);
  let k = 0;
  for (let z = 0; z < size; z += 1) {
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const a = fold(big[0](x, y, z)) * 0.5 + fold(big[1](x, y, z)) * 0.32 + big[2](x, y, z) * 0.18;
        const b = fine[0](x, y, z) * 0.55 + fine[1](x, y, z) * 0.45;
        data[k] = Math.max(0, Math.min(255, (a - 0.22) * 1.7 * 255));
        data[k + 1] = Math.max(0, Math.min(255, (b - 0.2) * 1.65 * 255));
        k += 2;
      }
    }
  }
  const texture = new Data3DTexture(data, size, size, size);
  texture.format = RGFormat;
  texture.minFilter = texture.magFilter = LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = RepeatWrapping;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}
