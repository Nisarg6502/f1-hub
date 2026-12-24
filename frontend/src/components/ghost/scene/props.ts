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
    box(L, STAND_HEIGHT - 1, 0.25, 0, (STAND_HEIGHT - 1) / 2, back),
    box(L, 0.5, STAND_DEPTH - 7.4, 0, 8.3, (back - 7.2) / 2),
    box(L, 1.4, 0.3, 0, 0.7, -0.3),
    // Roof, higher at the front, on raking beams.
    box(L + 0.8, 0.22, STAND_DEPTH + 2.2, 0, STAND_HEIGHT, -STAND_DEPTH / 2 + 1.2, -0.07),
    box(L + 0.8, 0.7, 0.18, 0, STAND_HEIGHT + 0.42, 2.3),
  );
  for (const x of [-L / 2, -L / 6, L / 6, L / 2]) {
    frame.push(
      box(0.35, 0.55, STAND_DEPTH + 1, x, STAND_HEIGHT - 0.5, -STAND_DEPTH / 2 + 1, -0.07),
      box(0.4, STAND_HEIGHT, 0.5, x, STAND_HEIGHT / 2, back + 0.3),
    );
  }
  for (const x of [-L / 2, L / 2]) frame.push(box(0.2, 7, 7.6, x, 2.6, -4.2), box(0.2, 5.2, 6.6, x, 11, -11));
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
    box(L + 2.6, 12, 0.3, 0, 6, front - 11),
  );
  for (let k = 0; k <= bays; k += 1) pale.push(box(0.55, 3.8, 9, -L / 2 + k * wide, 1.9, front - 5));
  for (let k = 0; k < bays; k += 1) {
    const x = -L / 2 + (k + 0.5) * wide;
    glass.push(box(wide - 0.12, 3.5, 0.1, x, 6.1, front - 1.0), box(wide - 0.12, 3.4, 0.1, x, 10.1, front - 1.6));
    lights.push(box(wide - 1.6, 0.06, 0.5, x, 3.55, front - 1.6), box(wide - 1.6, 0.06, 0.5, x, 3.55, front - 5.2));
  }
  // Inside the garages.
  const inside = box(L, 3.7, 0.1, 0, 1.85, front - 8.6);
  return { pale: mergeGeometries([...pale, inside]), glass: mergeGeometries(glass), lights: mergeGeometries(lights) };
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
