/**
 * A 2026 single-seater, built from numbers.
 *
 * One shape for all eleven teams: the proportions are the rulebook's, set
 * against side views of the real cars so that each team's livery falls where it
 * should. No model is downloaded. Bodywork is lofted through
 * cross-sections, wings are real aerofoil sections, and the shade under and
 * between the parts is worked out once, here, so it costs nothing to draw.
 *
 * Local axes: +Z forward, +Y up, +X left. Origin on the road under the middle
 * of the car. Metres.
 */

import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CatmullRomCurve3,
  CylinderGeometry,
  ExtrudeGeometry,
  LatheGeometry,
  Matrix4,
  Shape,
  SphereGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/** What a piece is made of. Read by the car shader. */
export const PART = {
  carbon: 0, paint: 1, accent: 2, helmet: 3, light: 4, visor: 5, metal: 6,
  mirror: 7, rubber: 8, sidewall: 9, rim: 10, nut: 11, cloth: 12, screen: 13, dark: 14, floor: 15, halo: 16, flap: 17, badge: 18,
} as const;
type Part = (typeof PART)[keyof typeof PART];

const FRONT_AXLE = 1.72;
const REAR_AXLE = -1.68;
export const WHEEL_RADIUS = 0.36;

export interface WheelSpot {
  x: number;
  y: number;
  z: number;
  width: number;
  steers: boolean;
}

export const WHEELS: WheelSpot[] = [
  { x: 0.8, y: WHEEL_RADIUS, z: FRONT_AXLE, width: 0.29, steers: true },
  { x: -0.8, y: WHEEL_RADIUS, z: FRONT_AXLE, width: 0.29, steers: true },
  { x: 0.765, y: WHEEL_RADIUS, z: REAR_AXLE, width: 0.375, steers: false },
  { x: -0.765, y: WHEEL_RADIUS, z: REAR_AXLE, width: 0.375, steers: false },
];

/* ------------------------------------------------------------------ */
/* Tools                                                               */
/* ------------------------------------------------------------------ */

/**
 * A smooth curve through rows of `[at, a, b, c…]`, for every column at once.
 * Monotone, so a body panel never bulges past the sections that define it.
 */
function through(rows: readonly (readonly number[])[]): (at: number) => number[] {
  const sorted = [...rows].sort((a, b) => a[0] - b[0]);
  const n = sorted.length;
  const columns = sorted[0].length - 1;
  const slopes: number[][] = [];
  for (let c = 1; c <= columns; c += 1) {
    const secant = Array.from({ length: n - 1 }, (_, i) =>
      (sorted[i + 1][c] - sorted[i][c]) / (sorted[i + 1][0] - sorted[i][0]));
    slopes.push(sorted.map((_, i) => {
      if (i === 0) return secant[0];
      if (i === n - 1) return secant[n - 2];
      const a = secant[i - 1], b = secant[i];
      return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
    }));
  }
  return (at) => {
    let i = 0;
    while (i < n - 2 && at > sorted[i + 1][0]) i += 1;
    const span = sorted[i + 1][0] - sorted[i][0];
    const t = Math.max(0, Math.min(1, (at - sorted[i][0]) / span));
    const t2 = t * t, t3 = t2 * t;
    return slopes.map((slope, c) =>
      (2 * t3 - 3 * t2 + 1) * sorted[i][c + 1] + (t3 - 2 * t2 + t) * span * slope[i] +
      (3 * t2 - 2 * t3) * sorted[i + 1][c + 1] + (t3 - t2) * span * slope[i + 1]);
  };
}

/** Skin rows of points. Each row is a flat run of x, y, z. */
function skin(rows: number[][], closed: boolean, flip = false): BufferGeometry {
  const across = rows[0].length / 3;
  const index: number[] = [];
  const last = closed ? across : across - 1;
  for (let i = 0; i < rows.length - 1; i += 1) {
    for (let k = 0; k < last; k += 1) {
      const a = i * across + k, b = i * across + ((k + 1) % across);
      const c = a + across, d = b + across;
      if (flip) index.push(a, b, c, b, d, c);
      else index.push(a, c, b, b, c, d);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(rows.flat()), 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

/** Close off the end of a skin with a fan of its own, so the edge stays sharp. */
function cap(row: number[], flip: boolean): BufferGeometry {
  const count = row.length / 3;
  const middle = [0, 0, 0];
  for (let k = 0; k < row.length; k += 1) middle[k % 3] += row[k] / count;
  const index: number[] = [];
  for (let k = 0; k < count; k += 1) {
    const next = (k + 1) % count;
    if (flip) index.push(count, next, k);
    else index.push(count, k, next);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array([...row, ...middle]), 3));
  geometry.setIndex(index);
  geometry.computeVertexNormals();
  return geometry;
}

interface Section {
  z: number;
  x: number;
  /** Half width at the widest point. */
  w: number;
  bottom: number;
  widest: number;
  top: number;
  /** 2 is an ellipse, more is a rounded box, less is pinched. */
  over: number;
  under: number;
}

function ring(s: Section, segments: number): number[] {
  const out: number[] = [];
  for (let k = 0; k < segments; k += 1) {
    const a = (k / segments) * Math.PI * 2;
    const c = Math.cos(a), v = Math.sin(a);
    const n = v >= 0 ? s.over : s.under;
    const r = (Math.abs(c) ** n + Math.abs(v) ** n) ** (-1 / n);
    out.push(s.x + c * r * s.w, s.widest + v * r * (v >= 0 ? s.top - s.widest : s.widest - s.bottom), s.z);
  }
  return out;
}

/** Bodywork through `[z, x, w, bottom, widest, top, over, under]` sections. */
function body(
  keys: readonly (readonly number[])[], step: number, segments: number,
): { rows: number[][]; geometry: BufferGeometry } {
  const at = through(keys);
  const from = Math.max(...keys.map((key) => key[0]));
  const to = Math.min(...keys.map((key) => key[0]));
  const count = Math.max(2, Math.round((from - to) / step));
  const rows = Array.from({ length: count + 1 }, (_, i) => {
    const z = from + ((to - from) * i) / count;
    const [x, w, bottom, widest, top, over, under] = at(z);
    return ring({ z, x, w, bottom, widest, top, over, under }, segments);
  });
  return { rows, geometry: skin(rows, true) };
}

/** An opening with a lip and a throat running back into the dark. */
function intake(mouth: number[], back: number, lip = 0.9): { edge: BufferGeometry; throat: BufferGeometry } {
  const count = mouth.length / 3;
  const middle = [0, 0, 0];
  for (let k = 0; k < mouth.length; k += 1) middle[k % 3] += mouth[k] / count;
  const shrink = (by: number, dz: number) =>
    mouth.map((value, k) => (k % 3 === 2 ? value + dz : middle[k % 3] + (value - middle[k % 3]) * by));
  return {
    edge: skin([mouth, shrink((1 + lip) / 2, 0.008), shrink(lip, 0)], true, true),
    throat: mergeGeometries([
      skin([shrink(lip, 0), shrink(lip * 0.96, -back * 0.4), shrink(lip * 0.7, -back)], true, true),
      cap(shrink(lip * 0.7, -back), false),
    ]),
  };
}

interface WingStation {
  x: number;
  /** Leading edge. */
  z: number;
  y: number;
  chord: number;
  /** Nose-down incidence, radians: the trailing edge is the high end. */
  tilt: number;
}

/** A wing element: an inverted, cambered aerofoil swept through stations. */
function wing(stations: WingStation[], thickness = 0.11, camber = 0.09, spans = 26): BufferGeometry {
  const at = through(stations.map((s) => [s.x, s.z, s.y, s.chord, s.tilt]));
  const from = Math.min(...stations.map((s) => s.x));
  const to = Math.max(...stations.map((s) => s.x));
  const half = 11;
  const rows = Array.from({ length: spans + 1 }, (_, i) => {
    const x = from + ((to - from) * i) / spans;
    const [z, y, chord, tilt] = at(x);
    const row: number[] = [];
    for (let k = 0; k < half * 2; k += 1) {
      const upper = k <= half;
      const u = upper ? 1 - k / half : (k - half) / half;
      const t = u * u;
      const thick = 5 * thickness *
        (0.2969 * Math.sqrt(t) - 0.126 * t - 0.3516 * t * t + 0.2843 * t ** 3 - 0.1036 * t ** 4);
      const mean = -camber * 4 * t * (1 - t);
      const along = t * chord;
      const off = (mean + (upper ? thick : -thick)) * chord;
      row.push(x, y + along * Math.sin(tilt) + off * Math.cos(tilt), z - along * Math.cos(tilt) + off * Math.sin(tilt));
    }
    return row;
  });
  return mergeGeometries([skin(rows, true), cap(rows[0], true), cap(rows[rows.length - 1], false)]);
}

/** A flat plate from a `[z, y]` outline, standing at `x`. */
function plate(outline: [number, number][], x: number, thickness = 0.012, corner = 0.03): BufferGeometry {
  const shape = new Shape();
  const n = outline.length;
  outline.forEach((point, k) => {
    const before = outline[(k + n - 1) % n], after = outline[(k + 1) % n];
    const ease = (to: [number, number]) => {
      const d = Math.hypot(to[0] - point[0], to[1] - point[1]);
      const u = Math.min(0.45, corner / d);
      return [point[0] + (to[0] - point[0]) * u, point[1] + (to[1] - point[1]) * u] as const;
    };
    const [az, ay] = ease(before), [bz, by] = ease(after);
    if (k === 0) shape.moveTo(az, ay);
    else shape.lineTo(az, ay);
    shape.quadraticCurveTo(point[0], point[1], bz, by);
  });
  shape.closePath();
  const geometry = new ExtrudeGeometry(shape, {
    depth: thickness, bevelEnabled: true, bevelThickness: 0.003, bevelSize: 0.003, bevelSegments: 1, curveSegments: 5,
  });
  // The shape is drawn in z, y and pushed out along x.
  geometry.applyMatrix4(new Matrix4().set(0, 0, 1, x - thickness / 2, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1));
  const index = geometry.index;
  if (!index) {
    // That swap of axes is a reflection, so the faces need turning round.
    const position = geometry.getAttribute("position") as BufferAttribute;
    const array = position.array as Float32Array;
    for (let i = 0; i < array.length; i += 9) {
      for (let k = 0; k < 3; k += 1) {
        const swap = array[i + 3 + k];
        array[i + 3 + k] = array[i + 6 + k];
        array[i + 6 + k] = swap;
      }
    }
    geometry.computeVertexNormals();
  }
  return geometry;
}

function box(
  w: number, h: number, d: number, x: number, y: number, z: number, pitch = 0, yaw = 0, roll = 0,
): BufferGeometry {
  const geometry = new BoxGeometry(w, h, d);
  const matrix = new Matrix4().makeRotationX(pitch);
  matrix.premultiply(new Matrix4().makeRotationZ(roll));
  matrix.premultiply(new Matrix4().makeRotationY(yaw));
  matrix.setPosition(x, y, z);
  return geometry.applyMatrix4(matrix);
}

/** A strut, flattened front to back like the real, faired ones. */
function strut(from: Vector3, to: Vector3, chord: number, thick = 0.32): BufferGeometry {
  const length = from.distanceTo(to);
  const geometry = new CylinderGeometry(chord / 2, chord / 2, length, 10, 1, true);
  const y = to.clone().sub(from).normalize();
  const z = new Vector3(0, 0, 1);
  const x = new Vector3().crossVectors(y, z).normalize();
  z.crossVectors(x, y).normalize();
  const matrix = new Matrix4().makeBasis(x.multiplyScalar(thick), y, z);
  matrix.setPosition(from.clone().add(to).multiplyScalar(0.5));
  geometry.applyMatrix4(matrix);
  geometry.computeVertexNormals();
  return geometry;
}

const tube = (points: Vector3[], radius: number, steps = 40, sides = 10) =>
  new TubeGeometry(new CatmullRomCurve3(points), steps, radius, sides, false);
const v3 = (x: number, y: number, z: number) => new Vector3(x, y, z);

/* ------------------------------------------------------------------ */
/* The car                                                             */
/* ------------------------------------------------------------------ */

const TUB = [
  // z, x, half width, bottom, widest, top, over, under
  [2.625, 0, 0.06, 0.182, 0.198, 0.212, 2.4, 2.4],
  [2.612, 0, 0.098, 0.168, 0.198, 0.226, 2.8, 2.6],
  [2.57, 0, 0.128, 0.157, 0.2, 0.244, 3.2, 2.8],
  [2.47, 0, 0.148, 0.156, 0.214, 0.282, 3.8, 3],
  [2.15, 0, 0.172, 0.208, 0.302, 0.396, 4, 3.2],
  [1.72, 0, 0.198, 0.25, 0.39, 0.525, 3.9, 3.2],
  [1.3, 0, 0.23, 0.215, 0.415, 0.602, 3.6, 3.2],
  [0.95, 0, 0.262, 0.15, 0.41, 0.648, 3.1, 3.2],
  [0.6, 0, 0.318, 0.1, 0.4, 0.665, 3.4, 3.2],
  [0.2, 0, 0.352, 0.085, 0.4, 0.665, 3.8, 3.2],
  [-0.2, 0, 0.35, 0.085, 0.38, 0.66, 3.6, 3.2],
  [-0.6, 0, 0.3, 0.085, 0.36, 0.56, 3, 3],
  [-1.1, 0, 0.22, 0.1, 0.32, 0.46, 2.8, 3],
  [-1.7, 0, 0.13, 0.17, 0.31, 0.42, 2.8, 3],
  [-2.05, 0, 0.082, 0.235, 0.33, 0.405, 2.8, 3],
  [-2.32, 0, 0.055, 0.27, 0.33, 0.385, 3, 3],
];

/** Half width of the cockpit opening. */
const COCKPIT = through([
  [-0.17, 0.2], [-0.05, 0.25], [0.2, 0.262], [0.45, 0.225], [0.65, 0.14], [0.76, 0.02],
]);

function tub(): { paint: BufferGeometry; bucket: BufferGeometry; tail: BufferGeometry } {
  const { rows } = body(TUB, 0.026, 88);
  const across = rows[0].length / 3;
  const inside: boolean[] = [];
  for (const row of rows) {
    const z = row[2];
    const open = z < 0.76 && z > -0.17 ? COCKPIT(z)[0] : 0;
    for (let k = 0; k < across; k += 1) {
      const top = k > 0 && k < across / 2;
      const under = top && open > 0 && Math.abs(row[k * 3]) < open;
      inside.push(under);
      if (under) {
        const u = Math.abs(row[k * 3]) / open;
        row[k * 3 + 1] = 0.3 + 0.1 * u ** 6;
      }
    }
  }
  const whole = skin(rows, true);
  // Split the faces: anything touching the opening is the dark inside of it.
  const index = Array.from(whole.index!.array);
  const paint: number[] = [];
  const bucket: number[] = [];
  for (let i = 0; i < index.length; i += 3) {
    const face = index.slice(i, i + 3);
    (face.some((v) => inside[v]) ? bucket : paint).push(...face);
  }
  const part = (faces: number[]) => {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", whole.getAttribute("position"));
    geometry.setIndex(faces);
    // Each side of the cut gets its own normals, or the rim smears over it.
    const flat = geometry.toNonIndexed();
    const out = weld(flat);
    out.computeVertexNormals();
    return out;
  };
  return { paint: part(paint), bucket: part(bucket), tail: cap(rows[rows.length - 1], true) };
}

/** Rejoin a soup of triangles by position. */
function weld(soup: BufferGeometry): BufferGeometry {
  const from = soup.getAttribute("position");
  const seen = new Map<string, number>();
  const positions: number[] = [];
  const index: number[] = [];
  for (let i = 0; i < from.count; i += 1) {
    const x = from.getX(i), y = from.getY(i), z = from.getZ(i);
    const key = `${Math.round(x * 5e4)},${Math.round(y * 5e4)},${Math.round(z * 5e4)}`;
    let at = seen.get(key);
    if (at === undefined) {
      at = positions.length / 3;
      seen.set(key, at);
      positions.push(x, y, z);
    }
    index.push(at);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geometry.setIndex(index);
  return geometry;
}

const COVER = [
  [-0.07, 0, 0.098, 0.79, 0.875, 0.973, 2.4, 2.2],
  [-0.15, 0, 0.128, 0.74, 0.865, 0.985, 2.6, 2.4],
  [-0.4, 0, 0.165, 0.55, 0.77, 0.98, 2.4, 2.6],
  [-0.75, 0, 0.19, 0.4, 0.63, 0.94, 1.95, 2.6],
  [-1.15, 0, 0.165, 0.34, 0.52, 0.83, 1.65, 2.6],
  [-1.55, 0, 0.113, 0.32, 0.44, 0.65, 1.8, 2.6],
  [-1.95, 0, 0.066, 0.33, 0.41, 0.505, 2, 2.6],
  [-2.12, 0, 0.05, 0.36, 0.41, 0.462, 2, 2.4],
];

const POD = [
  [0.46, 0.475, 0.225, 0.415, 0.5, 0.592, 3.4, 2.6],
  [0.38, 0.485, 0.25, 0.35, 0.51, 0.618, 3.4, 2],
  [0.15, 0.49, 0.262, 0.215, 0.505, 0.625, 3.4, 1.55],
  [-0.2, 0.47, 0.262, 0.125, 0.46, 0.6, 3, 1.45],
  [-0.6, 0.42, 0.242, 0.095, 0.375, 0.525, 2.6, 1.6],
  [-1, 0.345, 0.195, 0.09, 0.28, 0.42, 2.4, 1.9],
  [-1.35, 0.255, 0.135, 0.095, 0.215, 0.32, 2.3, 2.2],
  [-1.62, 0.19, 0.07, 0.115, 0.185, 0.245, 2.3, 2.3],
];

/** The hoop over the driver, from the car's left, round the front, to its right. */
const HOOP = [
  [0.255, 0.712, -0.1], [0.284, 0.764, 0.06], [0.292, 0.808, 0.2], [0.25, 0.848, 0.4], [0.138, 0.866, 0.57], [0, 0.862, 0.632],
  [-0.138, 0.866, 0.57], [-0.25, 0.848, 0.4], [-0.292, 0.808, 0.2], [-0.284, 0.764, 0.06], [-0.255, 0.712, -0.1],
] as const;

/**
 * Not a pipe: a box section with round corners, wearing a fairing with room on
 * it for names. `uv` unrolls it. Across is the way round the hoop, 0 at its left
 * end. Up starts at the bottom of the outside: 0 to 1 is the outer face, 1 to 2
 * the top and what slopes down behind it, which is the side the camera over the
 * driver's head looks at, and past 2 is underneath.
 */
function halo(): BufferGeometry {
  const curve = new CatmullRomCurve3(HOOP.map((p) => new Vector3(...p)));
  const steps = 96;
  // Out, up, and which strip it belongs to with how far up it.
  const section: [number, number, number][] = [
    [0.02, -0.03, 0], [0.0275, -0.02, 0.12], [0.0285, 0, 0.5], [0.0265, 0.021, 0.88], [0.0225, 0.029, 1],
    [0.0225, 0.029, 1.001], [0.006, 0.0335, 1.28], [-0.012, 0.029, 1.55], [-0.0225, 0.015, 1.8], [-0.0265, -0.004, 1.999],
    [-0.0265, -0.004, 2.1], [-0.018, -0.03, 2.5], [0.02, -0.03, 3],
  ];
  const at: number[] = [], normal: number[] = [], uv: number[] = [], index: number[] = [];
  const up = new Vector3(0, 1, 0);
  for (let i = 0; i <= steps; i += 1) {
    const u = i / steps;
    const p = curve.getPointAt(u), along = curve.getTangentAt(u);
    const out = new Vector3().crossVectors(up, along).negate().setY(0).normalize();
    if (out.x * p.x + out.z * (p.z - 0.15) < 0) out.negate();
    const lift = new Vector3().crossVectors(along, out).normalize();
    if (lift.y < 0) lift.negate();
    // Deeper where it meets the car.
    const grow = 1 + 0.5 * Math.max(0, Math.abs(u * 2 - 1) - 0.8) / 0.2;
    section.forEach(([o, h, v], k) => {
      at.push(p.x + out.x * o + lift.x * h * grow, p.y + out.y * o + lift.y * h * grow, p.z + out.z * o + lift.z * h * grow);
      const before = section[Math.max(0, k - 1)], after = section[Math.min(section.length - 1, k + 1)];
      const run = after[0] - before[0], rise = after[1] - before[1], size = Math.hypot(run, rise) || 1;
      normal.push(...["x", "y", "z"].map((axis) => (out[axis as "x"] * rise - lift[axis as "x"] * run) / size));
      uv.push(u, v);
    });
    if (i === steps) break;
    for (let k = 0; k < section.length - 1; k += 1) {
      const a = i * section.length + k, b = a + section.length;
      index.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(at), 3));
  geometry.setAttribute("normal", new BufferAttribute(new Float32Array(normal), 3));
  geometry.setAttribute("uv", new BufferAttribute(new Float32Array(uv), 2));
  geometry.setIndex(index);
  return geometry;
}

/** A label facing forwards. Its `uv` runs across and up as you read it from ahead. */
function badge(x: number, y: number, z: number, half: number, tall: number): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array([
    x - half, y - tall, z, x + half, y - tall, z, x + half, y + tall, z, x - half, y + tall, z,
  ]), 3));
  geometry.setAttribute("normal", new BufferAttribute(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]), 3));
  geometry.setAttribute("uv", new BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  return geometry;
}

/** The raised sides of the cockpit, which the halo runs back into. */
const SHOULDER = [
  [0.29, 0.262, 0.018, 0.63, 0.655, 0.675, 2.6, 2.6],
  [0.21, 0.255, 0.05, 0.58, 0.68, 0.762, 2.8, 2.6],
  [0.02, 0.245, 0.068, 0.56, 0.68, 0.79, 3, 2.6],
  [-0.2, 0.205, 0.085, 0.56, 0.68, 0.792, 2.8, 2.6],
  [-0.48, 0.14, 0.105, 0.56, 0.67, 0.78, 2.4, 2.6],
  [-0.75, 0.09, 0.09, 0.56, 0.64, 0.72, 2.2, 2.6],
];

/** Half width of the floor along the car. */
const FLOOR = through([
  [1.02, 0.34], [0.95, 0.56], [0.8, 0.69], [0.4, 0.755], [-0.2, 0.772], [-0.85, 0.765],
  [-1.12, 0.67], [-1.28, 0.555], [-1.5, 0.52], [-2.05, 0.51],
]);

function floor(): BufferGeometry[] {
  const across = 36;
  const sheet = (lift: number, flip: boolean) => {
    const rows = Array.from({ length: 78 }, (_, i) => {
      const z = 1.02 - (3.07 * i) / 77;
      const [half] = FLOOR(z);
      // The diffuser climbs away behind the rear axle.
      const kick = Math.max(0, -1.42 - z);
      return Array.from({ length: across + 1 }, (_unused, k) => {
        const u = (k / across) * 2 - 1;
        const curl = 0.026 * Math.abs(u) ** 9 * (z > -1.1 ? 1 : 0);
        return [u * half, 0.052 + lift + curl + kick * 0.36 * (1 - 0.15 * Math.abs(u) ** 4), z];
      }).flat();
    });
    return skin(rows, false, flip);
  };
  return [sheet(0.022, true), sheet(0, false), box(0.3, 0.02, 2.5, 0, 0.044, -0.15)];
}

/** Everything that moves as one with the chassis. */
const rearPlane = (z: number, y: number, chord: number, tilt: number) =>
  [-0.5, -0.3, 0, 0.3, 0.5].map((x) => ({
    x, z: z + 0.015 * (1 - (x / 0.5) ** 2), y: y - 0.024 * (1 - (x / 0.5) ** 2), chord, tilt,
  }));

/** How far out the front wing's endplates stand: just ahead of the inside of the tyre. */
const TIP = 0.665;

/**
 * One side of a front flap. `uv` is how far out it is, at the size the livery
 * sheet has it, and how far back along the blade.
 */
const halfWing = (side: 1 | -1, z: number, y: number, chord: number, tilt: number, inner: number) => {
  const stations = [inner, 0.24, 0.38, 0.52, TIP - 0.006].map((x) => {
    const out = x / TIP;
    return {
      x: side * x, z: z - 0.1 * out ** 2, y: y - 0.012 * Math.sin(out * Math.PI) + 0.02 * (1 - out),
      chord: chord * (1.06 - 0.2 * out ** 2), tilt: tilt * (1 - 0.2 * out ** 3),
    };
  }).sort((a, b) => a.x - b.x);
  const geometry = wing(stations, 0.07, 0.09, 20);
  const position = geometry.getAttribute("position");
  const at = through(stations.map((s) => [s.x, s.z, s.y, s.chord, s.tilt]));
  const uv = new Float32Array(position.count * 2);
  for (let i = 0; i < position.count; i += 1) {
    const x = position.getX(i);
    const [lead, , long, lean] = at(x);
    uv[i * 2] = x / TIP;
    uv[i * 2 + 1] = (lead - position.getZ(i)) / Math.cos(lean) / long;
  }
  geometry.setAttribute("uv", new BufferAttribute(uv, 2));
  return geometry;
};

/**
 * The parts of each wing that lie flat on a straight: where they turn about, and
 * how far. The rear pair turns as one, about a line in its back half, as the
 * rules have it (C3.11.6); the front ones drop at the back.
 */
export const FLAPS: { wing: "front" | "rear"; y: number; z: number; swing: number }[] = [
  { wing: "front", y: 0.17, z: 2.36, swing: 0.37 },
  { wing: "rear", y: 0.965, z: -2.32, swing: 0.62 },
];

export const buildFrontFlaps = (): BufferGeometry => finish(([1, -1] as const).flatMap((side) => [
  { geometry: halfWing(side, 2.475, 0.118, 0.16, 0.42, 0.13), part: PART.carbon },
  { geometry: halfWing(side, 2.345, 0.178, 0.185, 0.72, 0.13), part: PART.flap },
]));

export const buildRearFlap = (): BufferGeometry => finish([
  { geometry: wing(rearPlane(-2.21, 0.878, 0.12, 0.5), 0.09, 0.08, 20), part: PART.accent },
  { geometry: wing(rearPlane(-2.295, 0.93, 0.105, 0.86), 0.08, 0.06, 20), part: PART.paint },
]);

export function buildCarBody(): BufferGeometry {
  const parts: { geometry: BufferGeometry; part: Part }[] = [];
  const add = (part: Part, ...geometries: BufferGeometry[]) =>
    geometries.forEach((geometry) => parts.push({ geometry, part }));
  const both = (make: (side: 1 | -1) => BufferGeometry) => [make(1), make(-1)];

  // Tub, nose and cockpit.
  const shell = tub();
  add(PART.paint, shell.paint);
  add(PART.dark, shell.bucket);
  add(PART.carbon, shell.tail);
  const rim = [-0.15, -0.05, 0.1, 0.28, 0.45, 0.6, 0.71].map((z) => v3(COCKPIT(z)[0], 0.664, z));
  add(PART.carbon, tube([...rim, v3(0, 0.662, 0.765), ...rim.reverse().map((p) => v3(-p.x, p.y, p.z))], 0.017, 90, 8));

  // Headrest, wrapping round behind and beside the helmet.
  add(PART.cloth, tube([v3(0.215, 0.635, 0.26), v3(0.205, 0.65, 0.05), v3(0.13, 0.675, -0.1), v3(0, 0.685, -0.135),
    v3(-0.13, 0.675, -0.1), v3(-0.205, 0.65, 0.05), v3(-0.215, 0.635, 0.26)], 0.048, 40, 10));

  // Engine cover, airbox and fin.
  const cover = body(COVER, 0.035, 48);
  add(PART.paint, cover.geometry);
  const box1 = intake(cover.rows[0], 0.3, 0.84);
  add(PART.carbon, box1.edge);
  add(PART.dark, box1.throat);
  add(PART.carbon, cap(cover.rows[cover.rows.length - 1], true));
  for (const side of [1, -1]) add(PART.carbon, strut(v3(side * 0.012, 0.955, -0.1), v3(side * 0.055, 0.79, -0.13), 0.05, 0.22));
  add(PART.paint, plate([[-0.62, 0.955], [-1, 0.915], [-1.3, 0.875], [-1.44, 0.86], [-1.56, 0.62], [-1.6, 0.5], [-0.95, 0.72]], 0, 0.011, 0.03));
  for (const side of [1, -1]) {
    add(PART.paint, body(SHOULDER.map((row) => row.map((value, k) => (k === 1 ? value * side : value))), 0.03, 30).geometry);
  }
  add(PART.metal, tube([v3(0, 0.44, -1.93), v3(0, 0.455, -2.14)], 0.048, 4, 18));
  add(PART.dark, new CylinderGeometry(0.043, 0.043, 0.01, 18).rotateX(Math.PI / 2).translate(0, 0.455, -2.11));

  // Sidepods.
  for (const side of [1, -1] as const) {
    const pod = body(POD.map((row) => row.map((value, k) => (k === 1 ? value * side : value))), 0.035, 52);
    add(PART.paint, pod.geometry);
    const mouth = intake(pod.rows[0], 0.34, 0.86);
    add(PART.carbon, mouth.edge);
    add(PART.dark, mouth.throat);
    add(PART.carbon, cap(pod.rows[pod.rows.length - 1], true));
    // Louvres over the radiators.
    for (let k = 0; k < 7; k += 1) {
      add(PART.dark, box(0.15 - k * 0.008, 0.006, 0.016, side * (0.445 - k * 0.012), 0.598 - k * 0.0175, -0.24 - k * 0.062, -0.2, side * 0.12, side * -0.1));
    }
    // Mirror, on two stalks.
    const housing = body([
      [0.628, side * 0.588, 0.092, 0.706, 0.733, 0.759, 6, 6], [0.618, side * 0.588, 0.1, 0.7, 0.733, 0.765, 7, 7],
      [0.58, side * 0.588, 0.102, 0.699, 0.733, 0.766, 7, 7], [0.552, side * 0.588, 0.102, 0.7, 0.733, 0.765, 7, 7],
    ], 0.008, 40);
    const back = housing.rows[housing.rows.length - 1];
    add(PART.accent, housing.geometry);
    add(PART.badge, badge(side * 0.588, 0.733, 0.6295, 0.09, 0.026));
    add(PART.mirror, cap(back, true));
    add(PART.carbon, strut(v3(side * 0.29, 0.635, 0.66), v3(side * 0.5, 0.715, 0.59), 0.055, 0.2),
      strut(v3(side * 0.63, 0.59, 0.36), v3(side * 0.63, 0.705, 0.585), 0.045, 0.2));
    // The board beside the floor, and the vanes inside it.
    const board = plate([[1.07, 0.44], [0.753, 0.442], [0.447, 0.287], [0.447, 0.17], [0.55, 0.12], [0.64, 0.095], [1.03, 0.095], [1.065, 0.135]], 0, 0.01, 0.015);
    add(PART.paint, board.applyMatrix4(new Matrix4().makeRotationY(side * -0.12).setPosition(side * 0.81, 0, 0)));
    for (let k = 0; k < 2; k += 1) {
      const lead = plate([[0.95 - k * 0.05, 0.075], [0.92 - k * 0.05, 0.3 - k * 0.03], [0.78 - k * 0.05, 0.33 - k * 0.03], [0.6, 0.09]], 0, 0.008, 0.03);
      lead.applyMatrix4(new Matrix4().makeRotationY(side * -0.16).setPosition(side * (0.42 + k * 0.075) + side * 0.1, 0, 0.02));
      add(PART.carbon, lead);
    }
    // Floor-edge wing.
    add(PART.carbon, plate([[0.42, 0.085], [0.38, 0.15], [-0.6, 0.12], [-0.66, 0.085]], side * 0.752, 0.008, 0.04));
  }

  add(PART.floor, ...floor());
  for (const x of [-0.36, -0.2, 0.2, 0.36]) {
    add(PART.carbon, plate([[-1.42, 0.06], [-1.5, 0.12], [-2.06, 0.275], [-2.06, 0.11]], x, 0.009, 0.02));
  }

  // Front wing: the fixed part of it, dipping under the nose, between shaped endplates.
  const blade = [-TIP, -0.5, -0.33, -0.17, 0, 0.17, 0.33, 0.5, TIP].map((x) => {
    const out = Math.abs(x) / TIP;
    return {
      x, z: 2.655 - 0.11 * out ** 2, y: 0.084 + 0.022 * Math.sin(out * Math.PI) - 0.012 * out ** 3,
      chord: 0.2 + 0.03 * Math.sin(out * Math.PI), tilt: 0.06 + 0.1 * Math.sin(out * Math.PI),
    };
  });
  add(PART.carbon, wing(blade, 0.09, 0.06, 44));
  // The nose stands on it on two pylons, with a bridge between them.
  add(PART.carbon, ...both((side) => plate([[2.6, 0.09], [2.585, 0.2], [2.36, 0.235], [2.38, 0.105]], side * 0.092, 0.016, 0.02)));
  add(PART.carbon, box(0.185, 0.018, 0.12, 0, 0.128, 2.53, -0.12));
  // The slots between the blades are kept open by small brackets.
  for (const x of [0.27, 0.5]) add(PART.carbon, ...both((side) => plate([[2.475, 0.105], [2.46, 0.135], [2.34, 0.19], [2.31, 0.18], [2.4, 0.105]], side * x, 0.005, 0.012)));
  add(PART.paint, ...both((side) => {
    const end = plate([[2.565, 0.052], [2.56, 0.15], [2.51, 0.235], [2.4, 0.305], [2.27, 0.342], [2.1, 0.348], [2.035, 0.31], [2.02, 0.052]], 0, 0.012, 0.03);
    return end.applyMatrix4(new Matrix4().makeRotationY(side * -0.13).setPosition(side * (TIP + 0.302), 0, 0));
  }));
  // Outside that is a ski, turned up at its edge, and a little fin on the plate.
  add(PART.carbon, ...both((side) => {
    const rows = Array.from({ length: 13 }, (_, i) => {
      const u = i / 12, z = 2.6 - 0.6 * u;
      const reach = 0.075 + 0.165 * Math.sin(Math.min(1, u * 1.35) * Math.PI * 0.5);
      return Array.from({ length: 9 }, (_unused, k) => {
        const v = k / 8;
        return [side * (TIP - 0.012 + 0.045 * u + reach * v), 0.05 + 0.052 * v ** 5 * (0.4 + 0.6 * u) + 0.03 * u * u * v, z];
      }).flat();
    });
    const over = skin(rows, false, side > 0);
    const under = skin(rows.map((row) => row.map((value, k) => (k % 3 === 1 ? value - 0.009 : value))), false, side < 0);
    return mergeGeometries([over, under]);
  }));
  add(PART.carbon, ...both((side) => wing([
    { x: side > 0 ? 0.69 : -0.86, z: 2.43, y: 0.165, chord: 0.17, tilt: 0.2 },
    { x: side > 0 ? 0.86 : -0.69, z: 2.43, y: 0.165, chord: 0.17, tilt: 0.2 },
  ], 0.06, 0.05, 4)));
  add(PART.carbon, ...both((side) => plate([[2.42, 0.13], [2.4, 0.21], [2.27, 0.225], [2.24, 0.15]], side * 0.86, 0.007, 0.02)));

  // Rear wing: the fixed part of it, swan-neck pylons, and the lights in its endplates.
  add(PART.paint, wing(rearPlane(-1.995, 0.842, 0.25, 0.14), 0.1, 0.11, 20));
  add(PART.paint, ...both((side) => plate(
    [[-1.8, 0.93], [-1.86, 0.965], [-2.4, 0.975], [-2.405, 0.87], [-2.37, 0.73], [-2.25, 0.45], [-2.25, 0.345], [-2.06, 0.345], [-2, 0.52], [-1.8, 0.72]],
    side * 0.507, 0.012, 0.03,
  )));
  add(PART.carbon, ...both((side) => tube(
    [v3(side * 0.085, 0.42, -1.93), v3(side * 0.088, 0.68, -1.88), v3(side * 0.09, 0.9, -1.96), v3(side * 0.09, 0.9, -2.05), v3(side * 0.09, 0.855, -2.08)],
    0.014, 22, 8,
  )));
  add(PART.carbon, box(0.034, 0.04, 0.2, 0, 0.93, -2.205, 0.3));
  add(PART.light, ...both((side) => box(0.014, 0.24, 0.016, side * 0.507, 0.815, -2.392)));
  add(PART.light, box(0.088, 0.1, 0.012, 0, 0.332, -2.33));
  add(PART.carbon, box(0.11, 0.125, 0.03, 0, 0.332, -2.312));

  // Halo, its pillar, and the fairing over the top.
  add(PART.halo, halo());
  add(PART.accent, strut(v3(0, 0.85, 0.615), v3(0, 0.63, 0.86), 0.085, 0.36));
  // The winglets on its shoulders.
  add(PART.carbon, ...both((side) => plate([[0.5, 0.855], [0.47, 0.892], [0.36, 0.9], [0.34, 0.86]], side * 0.216, 0.005, 0.012)));

  // Driver: helmet, visor, shoulders, wheel and gloves.
  const helmet = new SphereGeometry(0.132, 34, 26);
  helmet.scale(0.93, 1.02, 1.12);
  helmet.translate(0, 0.725, 0.105);
  add(PART.helmet, helmet);
  const visor = new SphereGeometry(0.1335, 34, 10, Math.PI * 0.14, Math.PI * 0.72, Math.PI * 0.41, Math.PI * 0.2);
  visor.scale(0.94, 1.02, 1.13);
  visor.translate(0, 0.725, 0.107);
  add(PART.visor, visor);
  add(PART.cloth, body([
    [0.28, 0, 0.16, 0.4, 0.5, 0.56, 2.4, 2.4], [0.12, 0, 0.215, 0.36, 0.5, 0.605, 2.4, 2.4], [-0.08, 0, 0.2, 0.36, 0.5, 0.615, 2.4, 2.4],
  ], 0.04, 26).geometry);
  add(PART.dark, box(0.27, 0.13, 0.03, 0, 0.555, 0.52, -0.35));
  add(PART.screen, box(0.1, 0.058, 0.004, 0, 0.568, 0.502, -0.35));
  add(PART.cloth, ...both((side) => new SphereGeometry(0.043, 14, 10).scale(0.8, 1.15, 1).translate(side * 0.135, 0.56, 0.505)),
    ...both((side) => strut(v3(side * 0.2, 0.5, 0.2), v3(side * 0.14, 0.54, 0.48), 0.085, 0.95)));

  // Cameras, aerials and probes: small, but the eye looks for them.
  add(PART.accent, body([
    [-0.185, 0, 0.1, 1.012, 1.022, 1.032, 5, 5], [-0.205, 0, 0.112, 1.002, 1.022, 1.041, 5, 5], [-0.29, 0, 0.112, 1.003, 1.021, 1.037, 5, 5], [-0.32, 0, 0.1, 1.012, 1.02, 1.028, 5, 5],
  ], 0.014, 34).geometry);
  add(PART.carbon, box(0.03, 0.045, 0.1, 0, 0.985, -0.255));
  add(PART.accent, ...both((side) => new CylinderGeometry(0.009, 0.011, 0.034, 10).translate(side * 0.042, 1.052, -0.25)));
  add(PART.metal, strut(v3(0, 0.55, 1.62), v3(0, 0.68, 1.6), 0.008, 1), strut(v3(0.05, 0.6, 1.3), v3(0.05, 0.73, 1.28), 0.007, 1),
    strut(v3(-0.05, 0.6, 1.3), v3(-0.05, 0.73, 1.28), 0.007, 1));

  // Suspension and brake ducts.
  for (const wheel of WHEELS) {
    const side = Math.sign(wheel.x);
    const ahead = wheel.z > 0;
    const hub = wheel.x - side * wheel.width * 0.42;
    const root = ahead ? 0.17 : 0.11;
    const base = ahead ? 0.4 : 0.33;
    const legs: [number, number, number, number, number][] = [
      // body y, body z offset, hub y, hub z offset, chord
      [base + 0.1, 0.24, wheel.y + 0.135, 0.02, 0.092],
      [base + 0.08, -0.2, wheel.y + 0.135, -0.02, 0.092],
      [base - 0.12, 0.27, wheel.y - 0.13, 0.02, 0.095],
      [base - 0.12, -0.24, wheel.y - 0.13, -0.02, 0.095],
      ahead ? [base - 0.1, 0.02, wheel.y + 0.1, 0, 0.055] : [base + 0.12, 0.06, wheel.y - 0.08, 0, 0.055],
      ahead ? [base + 0.02, 0.17, wheel.y + 0.04, 0.12, 0.075] : [base, 0.02, wheel.y, 0, 0.09],
    ];
    for (const [y0, dz0, y1, dz1, chord] of legs) {
      add(PART.carbon, strut(v3(side * root, y0, wheel.z + dz0), v3(hub, y1, wheel.z + dz1), chord));
    }
    const drum = new CylinderGeometry(0.205, 0.225, wheel.width * 0.55, 30);
    drum.rotateZ((Math.PI / 2) * -side);
    drum.translate(wheel.x - side * wheel.width * 0.32, wheel.y, wheel.z);
    add(PART.carbon, drum);
    for (let k = 0; k < 3; k += 1) {
      add(PART.carbon, box(0.012, 0.05, 0.16, hub - side * 0.03, wheel.y - 0.05 + k * 0.1, wheel.z + (ahead ? -0.02 : 0.02), 0.15));
    }
  }

  return finish(parts);
}

/* ------------------------------------------------------------------ */
/* Wheels                                                              */
/* ------------------------------------------------------------------ */

/**
 * One wheel, axle along X, outer face towards +X, width 1. Scaled per corner.
 * `uv` is polar: how far round, and how far out.
 */
export function buildWheel(): BufferGeometry {
  const R = WHEEL_RADIUS;
  const bead = 0.232;
  const turn = 72;
  const lathe = (points: [number, number][]) => {
    const geometry = new LatheGeometry(points.map(([r, x]) => new Vector2(r, x)), turn);
    geometry.rotateZ(-Math.PI / 2);
    return geometry;
  };
  // Profiles run from the inner face to the outer, so the normals point out.
  const tread = lathe([[R - 0.02, -0.44], [R - 0.0065, -0.385], [R - 0.0012, -0.3], [R, -0.1], [R, 0.1], [R - 0.0012, 0.3], [R - 0.0065, 0.385], [R - 0.02, 0.44]]);
  const outer = lathe([[R - 0.02, 0.44], [R - 0.042, 0.482], [R - 0.07, 0.499], [bead + 0.025, 0.495], [bead + 0.006, 0.47], [bead, 0.45]]);
  const inner = lathe([[bead, -0.45], [bead + 0.006, -0.47], [bead + 0.025, -0.495], [R - 0.07, -0.499], [R - 0.042, -0.482], [R - 0.02, -0.44]]);
  // Rim: a lip, then a dished face running down to the hub.
  const lip = lathe([[bead + 0.001, 0.45], [bead + 0.001, 0.475], [bead - 0.007, 0.478], [bead - 0.012, 0.462]]);
  const face = lathe([[bead - 0.012, 0.462], [bead - 0.02, 0.4], [0.17, 0.33], [0.1, 0.27], [0.06, 0.262], [0.045, 0.3], [0.0, 0.3]]);
  const nut = lathe([[0.03, 0.28], [0.029, 0.352], [0.02, 0.37], [0.012, 0.372], [0.01, 0.35], [0, 0.35]]);
  const back = lathe([[0, -0.3], [bead - 0.02, -0.34], [bead, -0.45]]);
  return finish([
    { geometry: tread, part: PART.rubber },
    { geometry: outer, part: PART.sidewall },
    { geometry: inner, part: PART.rubber },
    { geometry: lip, part: PART.metal },
    { geometry: face, part: PART.rim },
    { geometry: nut, part: PART.nut },
    { geometry: back, part: PART.dark },
  ], true);
}

/* ------------------------------------------------------------------ */
/* Finishing                                                           */
/* ------------------------------------------------------------------ */

/** Made of closed shapes, so there is an outside for them to face. */
const SOLID = new Set<Part>([PART.flap, PART.carbon, PART.paint, PART.accent, PART.helmet, PART.cloth, PART.light, PART.metal]);

/** Pieces that say for themselves where on the sheet they are. */
const LETTERED = new Set<Part>([PART.halo, PART.flap, PART.badge]);

/** Round shapes standing in for the car, for working out where light is blocked. */
const BLOCKERS: [number, number, number, number][] = [
  // x, y, z, radius
  [0, 0.36, 1.35, 0.2], [0, 0.4, 0.85, 0.24], [0, 0.36, 0.3, 0.3], [0, 0.36, -0.2, 0.31], [0, 0.55, -0.6, 0.24],
  [0, 0.42, -1.1, 0.24], [0, 0.34, -1.6, 0.16],
  [0.47, 0.38, 0.1, 0.2], [-0.47, 0.38, 0.1, 0.2], [0.42, 0.32, -0.45, 0.2], [-0.42, 0.32, -0.45, 0.2],
  ...WHEELS.map((w): [number, number, number, number] => [w.x, w.y, w.z, 0.3]),
];

/** Turn a shape the right way out, whichever way round it was wound. */
function outward(geometry: BufferGeometry): BufferGeometry {
  const position = geometry.getAttribute("position");
  const normal = geometry.getAttribute("normal") as BufferAttribute;
  const index = geometry.index!.array;
  const at = (i: number) => [position.getX(i), position.getY(i), position.getZ(i)];
  const middle = [0, 0, 0];
  for (let i = 0; i < position.count; i += 1) at(i).forEach((v, k) => { middle[k] += v / position.count; });
  let volume = 0;
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => at(index[i + k]).map((v, axis) => v - middle[axis]));
    volume += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
  }
  if (volume >= 0) return geometry;
  const turned = Array.from(index);
  for (let i = 0; i < turned.length; i += 3) [turned[i + 1], turned[i + 2]] = [turned[i + 2], turned[i + 1]];
  geometry.setIndex(turned);
  const flipped = new Float32Array(normal.count * 3);
  for (let i = 0; i < flipped.length; i += 1) flipped[i] = -(normal.array as Float32Array)[i];
  geometry.setAttribute("normal", new BufferAttribute(flipped, 3));
  return geometry;
}

function finish(parts: { geometry: BufferGeometry; part: Part }[], polar = false): BufferGeometry {
  const merged = mergeGeometries(
    parts.map(({ geometry, part }) => {
      const indexed = geometry.index ? geometry : weldKeepingNormals(geometry);
      const source = SOLID.has(part) ? outward(indexed) : indexed;
      const clean = new BufferGeometry();
      const position = source.getAttribute("position") as BufferAttribute;
      const normal = source.getAttribute("normal") as BufferAttribute;
      const count = position.count;
      clean.setAttribute("position", position.clone());
      clean.setAttribute("normal", normal.clone());
      const uv = new Float32Array(count * 2);
      const own = source.getAttribute("uv") as BufferAttribute | undefined;
      for (let i = 0; i < count; i += 1) {
        if (own && LETTERED.has(part)) {
          uv[i * 2] = own.getX(i);
          uv[i * 2 + 1] = own.getY(i);
        }
        if (!polar) continue;
        uv[i * 2] = own ? own.getX(i) : 0;
        uv[i * 2 + 1] = Math.hypot(position.getY(i), position.getZ(i)) / WHEEL_RADIUS;
      }
      clean.setAttribute("uv", new BufferAttribute(uv, 2));
      clean.setAttribute("aPart", new BufferAttribute(new Float32Array(count).fill(part), 1));
      clean.setAttribute("aShade", new BufferAttribute(polar ? new Float32Array(count).fill(1) : shade(position, normal), 1));
      clean.setIndex(Array.from(source.index!.array));
      return clean;
    }),
  );
  merged.computeBoundingSphere();
  return merged;
}

function weldKeepingNormals(soup: BufferGeometry): BufferGeometry {
  const count = soup.getAttribute("position").count;
  const out = soup.clone();
  out.setIndex(Array.from({ length: count }, (_, i) => i));
  return out;
}

/** How much of the sky each point can see, 0 to 1. */
function shade(position: BufferAttribute, normal: BufferAttribute): Float32Array {
  const out = new Float32Array(position.count);
  for (let i = 0; i < position.count; i += 1) {
    const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
    const nx = normal.getX(i), ny = normal.getY(i), nz = normal.getZ(i);
    // The road is a floor under everything, closer the lower you are.
    let open = 1 - (0.5 - 0.5 * ny) * Math.exp(-Math.max(0, y - 0.03) * 2.6) * 0.8;
    for (const [bx, by, bz, r] of BLOCKERS) {
      const dx = bx - x, dy = by - y, dz = bz - z;
      const d2 = dx * dx + dy * dy + dz * dz;
      const d = Math.sqrt(d2);
      // A point on the shape itself is not shaded by it.
      if (d < r * 1.12) continue;
      const facing = Math.max(0, (nx * dx + ny * dy + nz * dz) / d);
      open *= 1 - Math.min(0.75, (facing * r * r) / d2);
    }
    out[i] = Math.max(0.08, open);
  }
  return out;
}
