/** Built things beside the track: stands, the pit building, lights and boards. */

import { BoxGeometry, BufferAttribute, BufferGeometry, CylinderGeometry, Matrix4, PlaneGeometry } from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

import { STAND_DEPTH, STAND_HEIGHT, STAND_LENGTH } from "./build";

const box = (w: number, h: number, d: number, x: number, y: number, z: number, pitch = 0) => {
  const geometry = new BoxGeometry(w, h, d);
  if (pitch) geometry.rotateX(pitch);
  return geometry.translate(x, y, z);
};
const L = STAND_LENGTH;

/** A flight of stairs along the building, with its handrail. */
const flight = (x0: number, y0: number, x1: number, y1: number, z: number) => {
  const run = Math.hypot(x1 - x0, y1 - y0), pitch = Math.atan2(y1 - y0, x1 - x0);
  const at = (thick: number, deep: number, lift: number, out: number) =>
    new BoxGeometry(run, thick, deep).rotateZ(pitch).translate((x0 + x1) / 2, (y0 + y1) / 2 + lift, z + out);
  return [at(0.26, 1.5, 0, 0), at(0.07, 0.07, 1.05, -0.74), at(0.05, 0.05, 0.6, -0.74)];
};

interface Tier {
  rows: number;
  /** Front of the tier, and the height of its first step. */
  z: number;
  y: number;
  deep: number;
  rise: number;
}
const TIERS: Tier[] = [
  { rows: 10, z: -0.5, y: 1.5, deep: 0.82, rise: 0.5 },
  { rows: 8, z: -7.6, y: 9.0, deep: 0.82, rise: 0.62 },
];

/** A two-tier covered grandstand, front along +Z. Front edge at z = 0. */
export function standGeometry() {
  const people: BufferGeometry[] = [];
  const frame: BufferGeometry[] = [];
  let row = 0;
  for (const tier of TIERS) {
    for (let k = 0; k < tier.rows; k += 1) {
      const y = tier.y + k * tier.rise, z = tier.z - k * tier.deep;
      frame.push(box(L, tier.rise + 0.05, tier.deep, 0, y - tier.rise / 2, z - tier.deep / 2));
      for (const [from, to] of [[-L / 2 + 0.6, -0.8], [0.8, L / 2 - 0.6]]) {
        const card = new PlaneGeometry(to - from, 1.28);
        const uv = card.getAttribute("uv") as BufferAttribute;
        for (let i = 0; i < uv.count; i += 1) uv.setX(i, from + uv.getX(i) * (to - from));
        card.translate((from + to) / 2, y + 0.64, z - tier.deep * 0.55);
        card.setAttribute("aRow", new BufferAttribute(new Float32Array(uv.count).fill(row), 1));
        people.push(card);
      }
      row += 1;
    }
    // The front of the tier, and rails.
    frame.push(box(L, 1.0, 0.12, 0, tier.y + 0.05, tier.z + 0.1));
  }
  const back = -STAND_DEPTH + 0.6;
  frame.push(
    // From behind it is open: a windbreak at the top, two landings, and the
    // undersides of the seating held up on raking beams.
    box(L, 3.6, 0.16, 0, STAND_HEIGHT - 2.2, back),
    box(L, 0.4, STAND_DEPTH - 7.4, 0, 8.3, (back - 7.2) / 2),
    box(L, 0.3, 4.6, 0, 4.1, back + 2.3),
    // What is kept under there: stores, bars, lavatories.
    box(L * 0.62, 3.3, 0.2, -L * 0.12, 1.65, back + 3.4),
    box(L, 1.4, 0.3, 0, 0.7, -0.3),
    // Roof, higher at the front, on raking beams.
    box(L + 0.8, 0.22, STAND_DEPTH + 2.2, 0, STAND_HEIGHT, -STAND_DEPTH / 2 + 1.2, -0.07),
    box(L + 0.8, 0.7, 0.18, 0, STAND_HEIGHT + 0.42, 2.3),
  );
  for (const x of [-L / 2, -L / 6, L / 6, L / 2]) {
    frame.push(
      box(0.35, 0.55, STAND_DEPTH + 1, x, STAND_HEIGHT - 0.5, -STAND_DEPTH / 2 + 1, -0.07),
      box(0.4, STAND_HEIGHT, 0.5, x, STAND_HEIGHT / 2, back + 0.3),
      box(0.36, 0.75, 9.8, x, 3.1, -4.7, 0.55),
      box(0.36, 0.75, 8.4, x, 10.6, -11, 0.65),
      box(0.36, 8.2, 0.45, x, 4.1, -8.6),
    );
  }
  for (let k = 0; k < 6; k += 1) {
    const x = ((k + 0.5) / 6 - 0.5) * L;
    frame.push(box(0.22, 8.1, 0.22, x, 4.05, back + 0.1));
  }
  // Purlins under the roof.
  for (let k = 0; k < 6; k += 1) {
    const z = 1.6 - k * 2.9;
    frame.push(box(L + 0.6, 0.2, 0.14, 0, STAND_HEIGHT - 0.2 + (z + STAND_DEPTH / 2 - 1.2) * 0.07, z));
  }
  for (const y of [5.3, 4.75, 9.5, 8.95]) frame.push(box(L, 0.07, 0.07, 0, y, back - 0.05));
  for (const way of [-1, 1]) {
    const near = way * L * 0.18, far = way * L * 0.42;
    frame.push(
      ...flight(near, 0, far, 4.1, back - 1.0),
      ...flight(far, 4.1, near, 8.3, back - 2.6),
      box(2.4, 0.2, 3.4, far + way * 1.1, 4.1, back - 1.8),
      box(2.4, 0.2, 3.4, near - way * 1.1, 8.3, back - 1.8),
      box(0.2, 4.1, 0.2, far + way * 2.1, 2.05, back - 3.3),
      box(0.2, 8.3, 0.2, near - way * 2.1, 4.15, back - 3.3),
    );
  }
  const lights: BufferGeometry[] = [];
  for (let x = -L / 2 + 0.9; x < L / 2; x += 1.62) {
    lights.push(box(0.62, 0.09, 0.2, x, STAND_HEIGHT - 0.16, 2.0), box(0.62, 0.09, 0.2, x, STAND_HEIGHT - 0.52, -3.4));
  }
  return { people: mergeGeometries(people), frame: mergeGeometries(frame), lights: mergeGeometries(lights) };
}

/** The pit building: garages below, glass above, a deck on top. */
export function pitGeometry() {
  const pale: BufferGeometry[] = [];
  const glass: BufferGeometry[] = [];
  const lights: BufferGeometry[] = [];
  const bays = 6;
  const wide = L / bays;
  const front = -2;
  pale.push(
    box(L + 2.6, 0.7, 11, 0, 4.0, front - 5.0),
    box(L + 2.6, 0.45, 13, 0, 8.1, front - 4.4),
    box(L + 2.6, 0.4, 14.5, 0, 12.2, front - 4.2),
    box(L + 2.6, 12, 0.3, 0, 6, front - 10.8),
    // Walkways along the back, and what sits on the roof.
    box(L + 2.6, 0.3, 2.4, 0, 4.1, front - 12),
    box(L + 2.6, 0.3, 2.4, 0, 8.1, front - 12),
    box(7, 1.7, 4, -L * 0.28, 13.2, front - 6),
    box(4.4, 1.2, 3, L * 0.16, 13.0, front - 7.4),
  );
  for (const y of [5.25, 4.8, 9.25, 8.8, 13.3, 12.9]) pale.push(box(L + 2.6, 0.06, 0.06, 0, y, front - (y > 12 ? 11.2 : 13.1)));
  for (let k = 0; k <= bays * 3; k += 1) {
    const x = -L / 2 + (k * wide) / 3;
    pale.push(box(0.14, 2.7, 0.24, x, 6.1, front - 11.05), box(0.14, 2.7, 0.24, x, 10.1, front - 11.05));
    if (k % 3 === 0) pale.push(box(0.26, 12.2, 0.26, x, 6.1, front - 13.05));
  }
  for (let k = 0; k <= bays; k += 1) pale.push(box(0.55, 3.8, 9, -L / 2 + k * wide, 1.9, front - 5));
  for (let k = 0; k < bays; k += 1) {
    const x = -L / 2 + (k + 0.5) * wide;
    glass.push(box(wide - 0.12, 3.5, 0.1, x, 6.1, front - 1.0), box(wide - 0.12, 3.4, 0.1, x, 10.1, front - 1.6));
    // The paddock side: offices over roller doors.
    for (const y of [2.0, 6.1, 10.1]) glass.push(box(wide - (y < 3 ? 1.6 : 0.05), y < 3 ? 3.2 : 2.5, 0.1, x, y, front - 10.98));
    lights.push(box(wide - 1.6, 0.06, 0.5, x, 3.55, front - 1.6), box(wide - 1.6, 0.06, 0.5, x, 3.55, front - 5.2));
  }
  // Down into the bank it is built on, where the ground falls away behind.
  const base = box(L + 2.6, 7, 10, 0, -3.45, front - 5.4);
  // Inside the garages.
  const inside = box(L, 3.7, 0.1, 0, 1.85, front - 8.6);
  return { base, pale: mergeGeometries([...pale, inside]), glass: mergeGeometries(glass), lights: mergeGeometries(lights) };
}

export const MAST_HEIGHT = 14;
/** Where the lamps hang, in the mast's own space. */
export const MAST_HEAD: readonly [number, number, number] = [0, MAST_HEIGHT - 0.1, 2.5];

export function mastGeometry(): { pole: BufferGeometry; lamps: BufferGeometry } {
  const tip = new Matrix4().makeRotationX(0.5).setPosition(...MAST_HEAD);
  const pole = mergeGeometries([
    new CylinderGeometry(0.11, 0.24, MAST_HEIGHT, 8).translate(0, MAST_HEIGHT / 2, 0),
    box(0.14, 0.14, 2.7, 0, MAST_HEIGHT - 0.05, 1.25),
    box(2.7, 0.18, 1.0, 0, 0.12, 0).applyMatrix4(tip),
  ]);
  const cells: BufferGeometry[] = [];
  for (let i = 0; i < 4; i += 1) {
    for (let j = 0; j < 2; j += 1) {
      cells.push(box(0.5, 0.06, 0.34, (i - 1.5) * 0.64, 0, (j - 0.5) * 0.44).applyMatrix4(tip));
    }
  }
  return { pole, lamps: mergeGeometries(cells) };
}
