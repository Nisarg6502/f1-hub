/**
 * A single-seater, built from numbers.
 *
 * Generic on purpose: the silhouette of a modern car, not a copy of any team's.
 * Nothing is downloaded, and one merged buffer means a car is one draw call plus
 * its wheels, so ten of them cost almost nothing.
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
  LatheGeometry,
  Matrix4,
  SphereGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export const PART = { carbon: 0, livery: 1, accent: 2, helmet: 3, light: 4 } as const;
type Part = (typeof PART)[keyof typeof PART];

interface Station {
  z: number;
  w: number;
  h: number;
  y: number;
  x?: number;
}

/** Skin a run of rounded cross-sections. The shape every bit of bodywork is. */
function loft(stations: Station[], squareness = 3.2, segments = 18): BufferGeometry {
  const positions: number[] = [];
  const indices: number[] = [];
  stations.forEach((st) => {
    for (let k = 0; k < segments; k += 1) {
      const a = (k / segments) * Math.PI * 2;
      const c = Math.cos(a);
      const s = Math.sin(a);
      // Superellipse: 2 is an ellipse, higher is a rounded box.
      const r = (Math.abs(c) ** squareness + Math.abs(s) ** squareness) ** (-1 / squareness);
      positions.push((st.x ?? 0) + (c * r * st.w) / 2, st.y + (s * r * st.h) / 2, st.z);
    }
  });
  for (let i = 0; i < stations.length - 1; i += 1) {
    for (let k = 0; k < segments; k += 1) {
      const a = i * segments + k;
      const b = i * segments + ((k + 1) % segments);
      indices.push(a, a + segments, b, b, a + segments, b + segments);
    }
  }
  for (const [ring, flip] of [[0, false], [stations.length - 1, true]] as const) {
    const st = stations[ring];
    const centre = positions.length / 3;
    positions.push(st.x ?? 0, st.y, st.z);
    for (let k = 0; k < segments; k += 1) {
      const a = ring * segments + k;
      const b = ring * segments + ((k + 1) % segments);
      if (flip) indices.push(centre, b, a);
      else indices.push(centre, a, b);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(positions), 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

function box(w: number, h: number, d: number, x: number, y: number, z: number, pitch = 0, yaw = 0, roll = 0) {
  const geometry = new BoxGeometry(w, h, d);
  const matrix = new Matrix4().makeRotationX(pitch);
  matrix.premultiply(new Matrix4().makeRotationZ(roll));
  matrix.premultiply(new Matrix4().makeRotationY(yaw));
  matrix.setPosition(x, y, z);
  geometry.applyMatrix4(matrix);
  return geometry;
}

function rod(from: Vector3, to: Vector3, radius: number) {
  return new TubeGeometry(new CatmullRomCurve3([from, to]), 1, radius, 5, false);
}

const FRONT_AXLE = 1.72;
const REAR_AXLE = -1.68;
const FRONT_TRACK = 0.8;
const REAR_TRACK = 0.77;
export const WHEEL_RADIUS = 0.36;

export interface WheelSpot {
  x: number;
  y: number;
  z: number;
  width: number;
  steers: boolean;
}

export const WHEELS: WheelSpot[] = [
  { x: FRONT_TRACK, y: WHEEL_RADIUS, z: FRONT_AXLE, width: 0.29, steers: true },
  { x: -FRONT_TRACK, y: WHEEL_RADIUS, z: FRONT_AXLE, width: 0.29, steers: true },
  { x: REAR_TRACK, y: WHEEL_RADIUS, z: REAR_AXLE, width: 0.37, steers: false },
  { x: -REAR_TRACK, y: WHEEL_RADIUS, z: REAR_AXLE, width: 0.37, steers: false },
];

export function buildCarBody(): BufferGeometry {
  const parts: { geometry: BufferGeometry; part: Part }[] = [];
  const add = (part: Part, ...geometries: BufferGeometry[]) =>
    geometries.forEach((geometry) => parts.push({ geometry, part }));
  const mirror = (make: (side: 1 | -1) => BufferGeometry) => [make(1), make(-1)];

  // Tub and nose.
  add(
    PART.livery,
    loft([
      { z: 2.62, w: 0.13, h: 0.07, y: 0.235 },
      { z: 2.5, w: 0.21, h: 0.12, y: 0.25 },
      { z: 2.1, w: 0.27, h: 0.18, y: 0.3 },
      { z: 1.6, w: 0.38, h: 0.29, y: 0.37 },
      { z: 1.05, w: 0.5, h: 0.39, y: 0.42 },
      { z: 0.62, w: 0.6, h: 0.45, y: 0.44 },
      { z: 0.2, w: 0.68, h: 0.47, y: 0.42 },
      { z: -0.4, w: 0.72, h: 0.48, y: 0.42 },
      { z: -1.1, w: 0.52, h: 0.42, y: 0.4 },
      { z: -1.75, w: 0.3, h: 0.32, y: 0.38 },
      { z: -2.2, w: 0.17, h: 0.2, y: 0.36 },
    ]),
  );
  // Engine cover, airbox and fin.
  add(
    PART.livery,
    loft([
      { z: -0.12, w: 0.25, h: 0.2, y: 0.87 },
      { z: -0.2, w: 0.3, h: 0.3, y: 0.83 },
      { z: -0.55, w: 0.34, h: 0.5, y: 0.72 },
      { z: -1.1, w: 0.25, h: 0.5, y: 0.62 },
      { z: -1.7, w: 0.12, h: 0.4, y: 0.56 },
      { z: -2.05, w: 0.05, h: 0.26, y: 0.55 },
    ], 2.6),
    box(0.018, 0.3, 0.95, 0, 0.8, -1.45, -0.16),
  );
  add(PART.carbon, loft([
    { z: -0.1, w: 0.19, h: 0.14, y: 0.875 },
    { z: -0.16, w: 0.19, h: 0.14, y: 0.875 },
  ], 2.4));
  // Cockpit opening and headrest.
  add(PART.carbon, box(0.46, 0.04, 0.82, 0, 0.652, 0.24, 0.05), box(0.4, 0.13, 0.12, 0, 0.7, -0.14));

  // Sidepods, undercut and tapering to the gearbox.
  add(
    PART.livery,
    ...mirror((side) =>
      loft([
        { z: 0.48, w: 0.4, h: 0.3, y: 0.47, x: side * 0.5 },
        { z: 0.34, w: 0.46, h: 0.38, y: 0.43, x: side * 0.52 },
        { z: -0.1, w: 0.5, h: 0.4, y: 0.4, x: side * 0.51 },
        { z: -0.7, w: 0.42, h: 0.34, y: 0.34, x: side * 0.45 },
        { z: -1.25, w: 0.24, h: 0.22, y: 0.26, x: side * 0.34 },
        { z: -1.55, w: 0.1, h: 0.12, y: 0.2, x: side * 0.26 },
      ], 3),
    ),
  );
  add(
    PART.carbon,
    ...mirror((side) =>
      loft([
        { z: 0.51, w: 0.33, h: 0.2, y: 0.49, x: side * 0.5 },
        { z: 0.45, w: 0.33, h: 0.2, y: 0.49, x: side * 0.5 },
      ], 3.4),
    ),
  );
  // A light stripe down the flank, so the car reads as painted, not moulded.
  add(PART.accent, ...mirror((side) => box(0.012, 0.045, 1.15, side * 0.765, 0.43, 0.02, 0.02, side * 0.03)));
  add(PART.accent, box(0.1, 0.012, 1.05, 0, 0.505, 1.55, 0.155));

  // Floor, diffuser and plank.
  add(
    PART.carbon,
    box(1.5, 0.03, 2.35, 0, 0.085, -0.35),
    box(1.02, 0.03, 0.62, 0, 0.17, -1.86, 0.3),
    ...mirror((side) => box(0.02, 0.11, 1.0, side * 0.75, 0.13, 0.1)),
    ...mirror((side) => box(0.02, 0.2, 0.5, side * 0.34, 0.17, -1.86)),
  );

  // Front wing: three elements between endplates.
  add(PART.livery, box(1.78, 0.022, 0.24, 0, 0.115, 2.56, -0.08));
  add(PART.accent, box(1.72, 0.018, 0.17, 0, 0.165, 2.38, -0.3));
  add(PART.carbon, box(1.7, 0.016, 0.13, 0, 0.215, 2.25, -0.48));
  add(PART.livery, ...mirror((side) => box(0.02, 0.24, 0.56, side * 0.9, 0.19, 2.44, 0, side * 0.08)));
  add(PART.carbon, ...mirror((side) => box(0.02, 0.12, 0.16, side * 0.09, 0.17, 2.5)));

  // Rear wing.
  add(PART.livery, box(0.98, 0.022, 0.26, 0, 0.86, -2.2, 0.1));
  add(PART.accent, box(0.98, 0.018, 0.16, 0, 0.935, -2.36, 0.55));
  add(PART.livery, ...mirror((side) => box(0.02, 0.5, 0.48, side * 0.5, 0.76, -2.26)));
  add(PART.carbon, box(0.04, 0.42, 0.13, 0, 0.62, -2.14, 0.12), box(0.78, 0.016, 0.16, 0, 0.42, -2.2, 0.2));
  add(PART.light, box(0.09, 0.13, 0.02, 0, 0.37, -2.32), ...mirror((side) => box(0.018, 0.3, 0.018, side * 0.5, 0.75, -2.51)));

  // Halo.
  const halo = new CatmullRomCurve3([
    new Vector3(0.33, 0.66, -0.18),
    new Vector3(0.32, 0.83, 0.05),
    new Vector3(0.24, 0.87, 0.38),
    new Vector3(0, 0.875, 0.56),
    new Vector3(-0.24, 0.87, 0.38),
    new Vector3(-0.32, 0.83, 0.05),
    new Vector3(-0.33, 0.66, -0.18),
  ]);
  add(PART.carbon, new TubeGeometry(halo, 28, 0.032, 7, false));
  add(PART.carbon, rod(new Vector3(0, 0.87, 0.56), new Vector3(0, 0.64, 0.74), 0.024));

  // Driver.
  const helmet = new SphereGeometry(0.135, 14, 10);
  helmet.scale(0.95, 1, 1.15);
  helmet.translate(0, 0.76, 0.12);
  add(PART.helmet, helmet);
  add(PART.carbon, box(0.2, 0.05, 0.04, 0, 0.775, 0.262));

  // Mirrors and suspension.
  add(PART.livery, ...mirror((side) => box(0.17, 0.06, 0.06, side * 0.52, 0.74, 0.62)));
  for (const wheel of WHEELS) {
    const side = Math.sign(wheel.x);
    const root = wheel.z > 0 ? 0.2 : 0.14;
    for (const [dy, dz] of [[0.13, 0.2], [0.13, -0.2], [-0.1, 0.24], [-0.1, -0.24]]) {
      add(
        PART.carbon,
        rod(
          new Vector3(side * root, wheel.y + dy * 0.7, wheel.z + dz),
          new Vector3(wheel.x - side * wheel.width * 0.4, wheel.y + dy, wheel.z),
          0.013,
        ),
      );
    }
  }

  const merged = mergeGeometries(
    parts.map(({ geometry, part }) => {
      const flat = geometry.index ? geometry.toNonIndexed() : geometry;
      const clean = new BufferGeometry();
      clean.setAttribute("position", flat.getAttribute("position"));
      clean.setAttribute("normal", flat.getAttribute("normal"));
      const count = flat.getAttribute("position").count;
      clean.setAttribute("aPart", new BufferAttribute(new Float32Array(count).fill(part), 1));
      return clean;
    }),
  );
  merged.computeBoundingSphere();
  return merged;
}

/** One wheel of unit width, axle along X. Scaled per corner. */
export function buildWheel(): { tyre: BufferGeometry; rim: BufferGeometry; band: BufferGeometry } {
  const r = WHEEL_RADIUS;
  const profile = [
    [0.22, -0.5], [r - 0.045, -0.5], [r - 0.012, -0.43], [r, -0.3],
    [r, 0.3], [r - 0.012, 0.43], [r - 0.045, 0.5], [0.22, 0.5],
  ].map(([radius, y]) => new Vector2(radius, y));
  const tyre = new LatheGeometry(profile, 30);
  tyre.rotateZ(Math.PI / 2);
  const rim = new CylinderGeometry(0.225, 0.225, 0.94, 24);
  rim.rotateZ(Math.PI / 2);
  // The compound stripe on the sidewall, both faces.
  const band = mergeGeometries(
    [-0.505, 0.505].map((x) => {
      const ring = new LatheGeometry([new Vector2(0.262, 0), new Vector2(0.292, 0)], 30);
      ring.rotateZ(Math.PI / 2);
      ring.translate(x, 0, 0);
      return ring;
    }),
  );
  return { tyre, rim, band };
}
