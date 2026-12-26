/** Small things there are a lot of: parked cars, yachts, light panels, big screens. */

import {
  CanvasTexture, Color, InstancedBufferAttribute, LinearFilter, Matrix4, Quaternion, SRGBColorSpace, Vector3, type BufferGeometry,
} from "three";

import type { Road } from "@/lib/ghost/road";
import type { GhostSurroundings } from "@/lib/ghost/surroundings";
import type { GhostRuntime } from "../runtime";
import type { RoadField } from "./build";
import type { Ground } from "./ground";
import { BIT } from "./overhead";
import { Solid, type Point } from "./solids";
import type { Stand } from "./stands";

/** What the pieces of a car or a boat are. */
export const TRIM = { paint: 0, glass: 1, dark: 2, deck: 3, lamp: 4 } as const;

const UP = new Vector3(0, 1, 0);
const turned = (x: number, y: number, z: number, turn: number, size = 1) =>
  new Matrix4().compose(new Vector3(x, y, z), new Quaternion().setFromAxisAngle(UP, turn), new Vector3(size, size, size));

/** A family car, from far enough off that it does not matter whose. Nose along +X. */
function carGeometry(): BufferGeometry {
  const s = new Solid();
  // Rings of points along the car: x, half width, bottom, top.
  const loft = (sections: readonly (readonly [number, number, number, number])[], part: number) => {
    for (let i = 0; i < sections.length - 1; i += 1) {
      const [x0, w0, a0, b0] = sections[i], [x1, w1, a1, b1] = sections[i + 1];
      for (const side of [-1, 1] as const) s.quad([x0, a0, w0 * side], [x1, a1, w1 * side], [x1, b1, w1 * 0.94 * side], [x0, b0, w0 * 0.94 * side], part, 0, undefined, [0, 0.15, side]);
      s.quad([x0, b0, -w0 * 0.94], [x1, b1, -w1 * 0.94], [x1, b1, w1 * 0.94], [x0, b0, w0 * 0.94], part, 0, undefined, [0, 1, 0]);
    }
  };
  loft([[-2.2, 0.78, 0.35, 0.78], [-1.9, 0.88, 0.24, 0.96], [-0.6, 0.90, 0.24, 0.94], [0.9, 0.90, 0.24, 0.90], [1.9, 0.85, 0.24, 0.76], [2.2, 0.72, 0.34, 0.62]], TRIM.paint);
  s.quad([-2.2, 0.35, -0.78], [-2.2, 0.35, 0.78], [-2.2, 0.78, 0.74], [-2.2, 0.78, -0.74], TRIM.paint, 0, undefined, [-1, 0, 0]);
  s.quad([2.2, 0.34, 0.72], [2.2, 0.34, -0.72], [2.2, 0.62, -0.68], [2.2, 0.62, 0.68], TRIM.dark, 0, undefined, [1, 0, 0]);
  const cabin: [number, number, number][] = [[-1.75, 0.80, 0.94], [-1.15, 0.66, 1.42], [0.15, 0.66, 1.44], [0.95, 0.80, 0.90]];
  for (let i = 0; i < 3; i += 1) {
    const [x0, w0, y0] = cabin[i], [x1, w1, y1] = cabin[i + 1];
    s.quad([x0, y0, -w0], [x1, y1, -w1], [x1, y1, w1], [x0, y0, w0], i === 1 ? TRIM.paint : TRIM.glass, 0, undefined, [i === 1 ? 0 : i === 0 ? -0.6 : 0.6, 0.8, 0]);
  }
  for (const side of [-1, 1] as const) {
    s.quad([-1.7, 0.94, 0.82 * side], [0.9, 0.9, 0.82 * side], [0.12, 1.4, 0.68 * side], [-1.12, 1.38, 0.68 * side], TRIM.glass, 0, undefined, [0, 0.3, side]);
    for (const x of [-1.35, 1.32]) s.quad([x - 0.33, 0, 0.91 * side], [x + 0.33, 0, 0.91 * side], [x + 0.33, 0.64, 0.91 * side], [x - 0.33, 0.64, 0.91 * side], TRIM.dark, 0, undefined, [0, 0, side]);
  }
  return s.build();
}

/** A motor yacht one metre long, bow along +X, floating at zero. */
function boatGeometry(): BufferGeometry {
  const s = new Solid();
  const hull = [[-0.5, 0.115, 0.075], [-0.2, 0.13, 0.08], [0.15, 0.125, 0.09], [0.38, 0.07, 0.105], [0.5, 0.004, 0.118]] as const;
  for (let i = 0; i < hull.length - 1; i += 1) {
    const [x0, w0, h0] = hull[i], [x1, w1, h1] = hull[i + 1];
    for (const side of [-1, 1] as const) {
      s.quad([x0, -0.03, w0 * 0.72 * side], [x1, -0.03, w1 * 0.6 * side], [x1, h1, w1 * side], [x0, h0, w0 * side], TRIM.paint, 0, undefined, [i > 2 ? 0.6 : 0.05, 0.1, side]);
      s.quad([x0, h0 * 0.42, w0 * 0.905 * side], [x1, h1 * 0.42, w1 * 0.87 * side], [x1, h1 * 0.66, w1 * 0.94 * side], [x0, h0 * 0.66, w0 * 0.955 * side], TRIM.glass, 0, undefined, [0.05, 0.1, side]);
    }
    s.quad([x0, h0, -w0], [x1, h1, -w1], [x1, h1, w1], [x0, h0, w0], TRIM.deck, 0, undefined, [0, 1, 0]);
  }
  s.quad([-0.5, -0.03, -0.083], [-0.5, -0.03, 0.083], [-0.5, 0.075, 0.115], [-0.5, 0.075, -0.115], TRIM.paint, 0, undefined, [-1, 0, 0]);
  const tier = (from: number, to: number, w: number, y: number, h: number, rake: number) => {
    const face = (a: Point, b: Point, c: Point, d: Point, part: number, n: Point) => s.quad(a, b, c, d, part, 0, undefined, n);
    for (const side of [-1, 1] as const) {
      face([from, y, w * side], [to, y, w * 0.8 * side], [to - rake, y + h, w * 0.76 * side], [from + rake * 0.2, y + h, w * 0.96 * side], TRIM.paint, [0, 0.1, side]);
      face([from + 0.02, y + h * 0.3, w * 1.005 * side], [to - rake * 0.4, y + h * 0.3, w * 0.81 * side], [to - rake * 0.85, y + h * 0.82, w * 0.785 * side], [from + 0.03, y + h * 0.82, w * 0.985 * side], TRIM.glass, [0, 0.1, side]);
    }
    face([to, y, w * 0.8], [to, y, -w * 0.8], [to - rake, y + h, -w * 0.76], [to - rake, y + h, w * 0.76], TRIM.glass, [1, 0.5, 0]);
    face([from, y, -w], [from, y, w], [from, y + h, w * 0.96], [from, y + h, -w * 0.96], TRIM.glass, [-1, 0, 0]);
    face([from - 0.05, y + h, -w], [to - rake * 0.9, y + h, -w * 0.78], [to - rake * 0.9, y + h, w * 0.78], [from - 0.05, y + h, w], TRIM.paint, [0, 1, 0]);
  };
  tier(-0.34, 0.24, 0.1, 0.085, 0.062, 0.09);
  tier(-0.24, 0.1, 0.078, 0.147, 0.05, 0.07);
  s.beam([-0.14, 0.197, 0], [-0.17, 0.27, 0], 0.012, TRIM.paint);
  s.beam([-0.17, 0.235, -0.045], [-0.17, 0.235, 0.045], 0.01, TRIM.paint);
  s.box(-0.3, 0.076, 0, 0.16, 0.004, 0.14, 0, TRIM.lamp);
  return s.build();
}

const CAR_PAINT = ["#e8e9ea", "#d9dbdd", "#0e0f11", "#1d1f23", "#6e7277", "#a9adb1", "#24344f", "#7a1519", "#b9bcbf", "#33383e", "#3f5e84", "#5a4a3a"];
const HULLS = ["#f2f2ef", "#f2f2ef", "#eceae4", "#1a2437", "#f4f4f2", "#2b2f36", "#e6e9ea"];

export interface Crowded {
  geometry: BufferGeometry;
  at: Matrix4[];
}

const painted = (geometry: BufferGeometry, colours: readonly string[], count: number): BufferGeometry => {
  const tint = new Float32Array(count * 3);
  const c = new Color();
  for (let i = 0; i < count; i += 1) c.set(colours[Math.floor(((i * 0.7548) % 1) * colours.length)]).toArray(tint, i * 3);
  geometry.setAttribute("aTint", new InstancedBufferAttribute(tint, 3));
  return geometry;
};

export function parkCars(map: GhostSurroundings, ground: Ground, most: number): Crowded | null {
  const at: Matrix4[] = [];
  for (let i = 0; i + 2 < (map.cars?.length ?? 0) && at.length < most; i += 3) {
    const x = map.cars[i] / 10, z = -map.cars[i + 1] / 10;
    at.push(turned(x, ground.heightAt(x, z) + 0.02, z, (map.cars[i + 2] * Math.PI) / 180, 0.96 + 0.1 * ((i * 0.37) % 1)));
  }
  return at.length ? { geometry: painted(carGeometry(), CAR_PAINT, at.length), at } : null;
}

export function moorBoats(map: GhostSurroundings): Crowded | null {
  const at: Matrix4[] = [];
  const level = (x: number, z: number) => {
    // The body of water whose outline comes nearest.
    let best = Infinity, u = 0;
    for (const water of map.waters) {
      for (let k = 0; k < water.p.length; k += 2) {
        const d = (water.p[k] / 10 - x) ** 2 + (-water.p[k + 1] / 10 - z) ** 2;
        if (d < best) { best = d; u = water.u; }
      }
    }
    return u;
  };
  for (let i = 0; i + 3 < (map.boats?.length ?? 0); i += 4) {
    const x = map.boats[i] / 10, z = -map.boats[i + 1] / 10;
    at.push(turned(x, level(x, z), z, (map.boats[i + 2] * Math.PI) / 180, map.boats[i + 3] / 10));
  }
  return at.length ? { geometry: painted(boatGeometry(), HULLS, at.length), at } : null;
}

/** A light panel for the marshals every couple of hundred metres, green because nothing is wrong. */
export function placePanels(road: Road, field: RoadField): Solid {
  const out = new Solid();
  const count = Math.round(road.length / 190);
  for (let k = 0; k < count; k += 1) {
    const s = ((k + 0.35) * road.length) / count, i = road.indexAt(s);
    const side = k % 2 ? 1 : -1;
    const lat = side * (road.edgeAt(s, side) + road.wallAt(s, side) + 0.5);
    const x = road.center[i * 3] + road.right[i * 3] * lat, z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat;
    if (field.otherRoad(x, z, i) < 9) continue;
    const y = road.center[i * 3 + 1] + road.rise(i, lat);
    // Turned to face the cars, and a little across the road.
    const fx = -road.tangent[i * 3] - road.right[i * 3] * side * 0.45, fz = -road.tangent[i * 3 + 2] - road.right[i * 3 + 2] * side * 0.45;
    const l = Math.hypot(fx, fz), nx = fx / l, nz = fz / l, w = 0.46, h = 0.62;
    const at = (a: number, up: number, off: number): Point => [x - nz * a * w + nx * off, y + 1.95 + up * h, z + nx * a * w + nz * off];
    out.beam([x, y - 0.5, z], [x, y + 2, z], 0.1, BIT.steel);
    out.box(x, y + 1.9, z, 1.06, 0.74, 0.12, Math.atan2(-(nx), -nz), BIT.steel);
    out.quad(at(-1, 0, 0.075), at(1, 0, 0.075), at(1, 1, 0.075), at(-1, 1, 0.075), BIT.flag, k, [0, 0, w * 2, 0, w * 2, h, 0, h]);
  }
  return out;
}

/** Big screens across the track from the stands. */
export function placeScreens(road: Road, field: RoadField, ground: Ground, stands: readonly Stand[], blocked: (x: number, z: number) => boolean) {
  const frames = new Solid();
  const faces = new Solid();
  const taken: { x: number; z: number }[] = [];
  const wide = 5.4, tall = 6.1;
  const biggest = [...stands].sort((a, b) => b.front.length * b.depth[0] - a.front.length * a.depth[0]);
  for (const stand of biggest) {
    if (taken.length >= 5) break;
    const middle = stand.front[Math.floor(stand.front.length / 2)];
    const near = field.near(middle.x, middle.z);
    if (near.index < 0 || near.distance > 90) continue;
    const i = near.index;
    const across = (middle.x - road.center[i * 3]) * road.right[i * 3] + (middle.z - road.center[i * 3 + 2]) * road.right[i * 3 + 2];
    const side = across > 0 ? -1 : 1;
    const s = i * road.spacing;
    const lat = side * (road.edgeAt(s, side) + road.wallAt(s, side) + 7);
    const x = road.center[i * 3] + road.right[i * 3] * lat, z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat;
    if (field.near(x, z).beyond < 4 || blocked(x, z) || taken.some((other) => Math.hypot(other.x - x, other.z - z) < 220)) continue;
    taken.push({ x, z });
    const dx = middle.x - x, dz = middle.z - z, l = Math.hypot(dx, dz), nx = dx / l, nz = dz / l;
    const y = ground.heightAt(x, z);
    const at = (a: number, up: number, off: number): Point => [x - nz * a * wide + nx * off, y + 4.2 + up * tall, z + nx * a * wide + nz * off];
    faces.quad(at(1, 0, 0.42), at(-1, 0, 0.42), at(-1, 1, 0.42), at(1, 1, 0.42), 0, 0, [1, 0, 0, 0, 0, 1, 1, 1]);
    const turn = Math.atan2(nx, nz);
    frames.box(x, y + 4.0, z, wide * 2 + 0.7, tall + 0.5, 0.75, turn, BIT.steel);
    for (const a of [-0.7, 0.7]) {
      const p = at(a, 0, -0.1), q = at(a, 0, -2.4);
      frames.beam([p[0], y - 1, p[2]], [p[0], y + 4.2, p[2]], 0.42, BIT.steel);
      frames.beam([q[0], y - 1, q[2]], [p[0], y + 7.4, p[2]], 0.26, BIT.steel);
    }
  }
  return { frames, faces, at: taken };
}

/** What the big screens show: the lap clock, and who is where. */
export class Scoreboard {
  readonly texture: CanvasTexture;
  private readonly context: CanvasRenderingContext2D;
  private last = -1;

  constructor(private readonly runtime: GhostRuntime, private readonly at: readonly { x: number; z: number }[]) {
    const canvas = document.createElement("canvas");
    canvas.width = 512;
    canvas.height = 290;
    // Kept off the graphics card. Fetching it back from there to use as a texture
    // stopped everything for forty milliseconds, every time.
    this.context = canvas.getContext("2d", { willReadFrequently: true })!;
    this.texture = new CanvasTexture(canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.minFilter = LinearFilter;
    this.texture.generateMipmaps = false;
    this.draw();
  }

  /** Twice a second is as often as anybody reads one, and only while there is one in sight. */
  update() {
    const { view, now } = this.runtime;
    const tick = Math.floor(now * 2);
    if (tick === this.last || this.at.every(({ x, z }) => Math.hypot(x - view.x, z - view.z) > 700)) return;
    this.last = tick;
    this.draw();
  }

  private draw() {
    const { runtime, context: c } = this;
    const face = "'Arial Narrow', 'Helvetica Neue', Arial, sans-serif";
    c.fillStyle = "#07080b";
    c.fillRect(0, 0, 512, 290);
    c.fillStyle = "#ff7a2f";
    c.fillRect(0, 0, 512, 62);
    c.fillStyle = "#0b0b0d";
    c.font = `900 40px ${face}`;
    c.textBaseline = "middle";
    c.textAlign = "left";
    c.fillText("APEX", 18, 33);
    c.textAlign = "right";
    const t = Math.max(0, runtime.t);
    c.fillText(`${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`, 494, 33);
    const cars = runtime.onTrack().map((actor) => ({ actor, gap: actor === runtime.hero ? 0 : actor.gap })).sort((a, b) => a.gap - b.gap).slice(0, 5);
    cars.forEach(({ actor, gap }, i) => {
      const y = 86 + i * 43;
      c.fillStyle = i % 2 ? "#0d0f14" : "#151821";
      c.fillRect(0, y - 21, 512, 42);
      c.fillStyle = actor.paint;
      c.fillRect(66, y - 15, 9, 30);
      c.fillStyle = "#f4f4f1";
      c.font = `900 32px ${face}`;
      c.textAlign = "left";
      c.fillText(String(i + 1), 24, y + 1);
      c.fillText(actor.label, 92, y + 1);
      c.textAlign = "right";
      c.font = `700 30px ${face}`;
      const lead = cars[0].gap;
      c.fillText(i === 0 ? "LEADER" : t < 0.4 ? "" : `+${(gap - lead).toFixed(3)}`, 492, y + 1);
    });
    this.texture.needsUpdate = true;
  }
}

