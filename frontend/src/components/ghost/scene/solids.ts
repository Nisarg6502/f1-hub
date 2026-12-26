/** Geometry put together face by face, for things too many or too odd for boxes. */

import { BufferAttribute, BufferGeometry, Vector3 } from "three";

export type Point = readonly [number, number, number];

const NO_COLOUR: Point = [0, 0, 0];

/** A colour as it is written down, as light. */
export const linear = (hex: number): Point => [hex >> 16, (hex >> 8) & 255, hex & 255].map((v) => Math.max(0.002, (v / 255) ** 2.2)) as unknown as Point;

/**
 * Collects flat faces with a material number each. One buffer, one draw: a
 * circuit has a hundred stands and a thousand buildings.
 */
export class Solid {
  private readonly position: number[] = [];
  private readonly normal: number[] = [];
  private readonly uv: number[] = [];
  /** What it is made of, and a number to vary it by. */
  private readonly part: number[] = [];
  private readonly tint: number[] = [];
  private readonly index: number[] = [];
  /** Colour of what is added next, linear, or null to leave it to the material. */
  colour: Point | null = null;
  private readonly a = new Vector3();
  private readonly b = new Vector3();

  get empty() {
    return this.index.length === 0;
  }

  /** Corners in order round the face. `uv` is in metres; by default, along the first edge and up. */
  quad(p: Point, q: Point, r: Point, s: Point, part: number, seed = 0, uv?: readonly number[], normal?: Point) {
    const v = this.position.length / 3;
    this.position.push(...p, ...q, ...r, ...s);
    this.a.set(r[0] - p[0], r[1] - p[1], r[2] - p[2]);
    this.b.set(s[0] - q[0], s[1] - q[1], s[2] - q[2]);
    this.a.cross(this.b).normalize();
    // Lit as a back face if it is wound against its own normal.
    const against = normal !== undefined && this.a.x * normal[0] + this.a.y * normal[1] + this.a.z * normal[2] < 0;
    normal ??= [this.a.x, this.a.y, this.a.z];
    for (let k = 0; k < 4; k += 1) {
      this.normal.push(...normal);
      this.part.push(part, seed);
      this.tint.push(...(this.colour ?? NO_COLOUR));
    }
    if (uv) this.uv.push(...uv);
    else {
      const along = Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]), up = Math.hypot(s[0] - p[0], s[1] - p[1], s[2] - p[2]);
      this.uv.push(0, 0, along, 0, along, up, 0, up);
    }
    if (against) this.index.push(v, v + 2, v + 1, v, v + 3, v + 2);
    else this.index.push(v, v + 1, v + 2, v, v + 2, v + 3);
  }

  /** A flat face of any outline, already cut into triangles. */
  fan(points: readonly Point[], faces: readonly (readonly number[])[], part: number, seed: number, normal: Point) {
    const v = this.position.length / 3;
    for (const point of points) {
      this.position.push(...point);
      this.normal.push(...normal);
      this.uv.push(point[0], point[2]);
      this.part.push(part, seed);
      this.tint.push(...(this.colour ?? NO_COLOUR));
    }
    for (const [i, j, k] of faces) {
      const [p, q, r] = [points[i], points[j], points[k]];
      this.a.set(q[0] - p[0], q[1] - p[1], q[2] - p[2]);
      this.b.set(r[0] - p[0], r[1] - p[1], r[2] - p[2]);
      this.a.cross(this.b);
      if (this.a.x * normal[0] + this.a.y * normal[1] + this.a.z * normal[2] < 0) this.index.push(v + i, v + k, v + j);
      else this.index.push(v + i, v + j, v + k);
    }
  }

  /** A box standing on its middle, `turn` radians about the vertical. */
  box(x: number, y: number, z: number, w: number, h: number, d: number, turn: number, part: number, seed = 0) {
    const c = Math.cos(turn), s = Math.sin(turn);
    const at = (a: number, up: number, b: number): Point => [x + c * a * w * 0.5 + s * b * d * 0.5, y + up * h, z - s * a * w * 0.5 + c * b * d * 0.5];
    const ring = [[-1, 1], [1, 1], [1, -1], [-1, -1]] as const;
    ring.forEach(([a, b], k) => {
      const [e, f] = ring[(k + 1) % 4];
      this.quad(at(a, 0, b), at(e, 0, f), at(e, 1, f), at(a, 1, b), part, seed);
    });
    this.quad(at(-1, 1, 1), at(1, 1, 1), at(1, 1, -1), at(-1, 1, -1), part, seed);
    this.quad(at(-1, 0, -1), at(1, 0, -1), at(1, 0, 1), at(-1, 0, 1), part, seed);
  }

  /** A beam between two points, square in section. */
  beam(p: Point, q: Point, thick: number, part: number, seed = 0) {
    this.a.set(q[0] - p[0], q[1] - p[1], q[2] - p[2]).normalize();
    const side = Math.abs(this.a.y) > 0.95 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0).cross(this.a).normalize();
    const up = this.a.clone().cross(side).normalize();
    const h = thick / 2;
    const at = (o: Point, a: number, b: number): Point => [
      o[0] + (side.x * a + up.x * b) * h, o[1] + (side.y * a + up.y * b) * h, o[2] + (side.z * a + up.z * b) * h,
    ];
    const ring = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;
    ring.forEach(([a, b], k) => {
      const [e, f] = ring[(k + 1) % 4];
      this.quad(at(p, a, b), at(q, a, b), at(q, e, f), at(p, e, f), part, seed);
    });
  }

  build(): BufferGeometry {
    const geometry = new BufferGeometry();
    geometry.setAttribute("position", new BufferAttribute(new Float32Array(this.position), 3));
    geometry.setAttribute("normal", new BufferAttribute(new Float32Array(this.normal), 3));
    geometry.setAttribute("uv", new BufferAttribute(new Float32Array(this.uv), 2));
    geometry.setAttribute("aPart", new BufferAttribute(new Float32Array(this.part), 2));
    geometry.setAttribute("aTint", new BufferAttribute(new Float32Array(this.tint), 3));
    geometry.setIndex(this.index);
    geometry.computeBoundingSphere();
    return geometry;
  }
}
