/** Built things beside the track: the pit building and the lights. */

import { BoxGeometry, BufferGeometry, CylinderGeometry, Matrix4 } from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

import { STAND_LENGTH } from "./build";

const box = (w: number, h: number, d: number, x: number, y: number, z: number, pitch = 0) => {
  const geometry = new BoxGeometry(w, h, d);
  if (pitch) geometry.rotateX(pitch);
  return geometry.translate(x, y, z);
};
const L = STAND_LENGTH;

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
