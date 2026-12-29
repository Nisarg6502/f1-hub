/**
 * The road as a continuous surface.
 *
 * `build-ribbon.ts` answers "where is sample 412?". A car needs "where is
 * 1,648.37 metres past the line, 2.1 m right of centre, and which way is up?",
 * sixty times a second and without a step between samples, so this keeps a finer
 * copy of the centreline and interpolates it.
 *
 * World axes match the rest of the 3D code: x east, y up, z south.
 */

import type { GhostTrack } from "./types";

/** Target spacing. Under this, Monaco's 11 m-radius hairpin stops looking like a polygon. */
const FINE_SPACING_M = 1.6;

/** Circuits with a wall at the edge of the road rather than run-off. */
export const STREET_CIRCUITS = new Set([
  "monaco", "baku", "marina_bay", "vegas", "miami", "madring", "villeneuve", "albert_park",
]);
/** Metres from the road to the barrier, where the payload does not say. */
const usualWall = (circuitId: string) => (STREET_CIRCUITS.has(circuitId) ? 2.6 : 9);

/** What a barrier is made of. */
export const STEEL = 1;
export const CONCRETE = 2;

export interface RoadPose {
  x: number;
  y: number;
  z: number;
  /** Unit direction of travel along the centreline. */
  tx: number;
  ty: number;
  tz: number;
  /** Unit vector to the right, including banking. */
  rx: number;
  ry: number;
  rz: number;
  /** Unit surface normal. */
  nx: number;
  ny: number;
  nz: number;
}

/** Which samples are round a place, and their weights. */
interface Around { a: number; b: number; c: number; d: number; wa: number; wb: number; wc: number; wd: number }

export const emptyPose = (): RoadPose => ({
  x: 0, y: 0, z: 0, tx: 1, ty: 0, tz: 0, rx: 0, ry: 0, rz: 1, nx: 0, ny: 1, nz: 0,
});

function catmull(p0: number, p1: number, p2: number, p3: number, u: number): number {
  return (
    0.5 *
    (2 * p1 +
      (p2 - p0) * u +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u +
      (3 * p1 - p0 - 3 * p2 + p3) * u * u * u)
  );
}

/** Triangular moving average round the loop, in place, on one interleaved channel. */
function soften(values: Float32Array, stride: number, offset: number, reach: number) {
  const n = values.length / stride;
  const source = Float32Array.from({ length: n }, (_, i) => values[i * stride + offset]);
  for (let i = 0; i < n; i += 1) {
    let sum = 0;
    let weight = 0;
    for (let j = -reach; j <= reach; j += 1) {
      const w = reach + 1 - Math.abs(j);
      sum += source[(i + j + n) % n] * w;
      weight += w;
    }
    values[i * stride + offset] = sum / weight;
  }
}

export class Road {
  readonly length: number;
  readonly count: number;
  readonly spacing: number;
  readonly center: Float32Array;
  readonly tangent: Float32Array;
  readonly right: Float32Array;
  readonly normal: Float32Array;
  /** Signed curvature in 1/m, positive turning right. */
  readonly curvature: Float32Array;
  readonly halfLeft: Float32Array;
  readonly halfRight: Float32Array;
  /** Metres from the edge of the road out to the barrier. */
  readonly wallLeft: Float32Array;
  readonly wallRight: Float32Array;
  /** `STEEL` or `CONCRETE`. */
  readonly kindLeft: Uint8Array;
  readonly kindRight: Uint8Array;
  readonly min = { x: Infinity, y: Infinity, z: Infinity };
  readonly max = { x: -Infinity, y: -Infinity, z: -Infinity };
  readonly diagonal: number;

  constructor(readonly track: GhostTrack) {
    const n = track.e_dm.length;
    const factor = Math.max(1, Math.round(track.sample_spacing_m / FINE_SPACING_M));
    const count = n * factor;
    this.count = count;
    this.length = track.length_m;
    this.spacing = track.length_m / count;
    this.center = new Float32Array(count * 3);
    this.tangent = new Float32Array(count * 3);
    this.right = new Float32Array(count * 3);
    this.normal = new Float32Array(count * 3);
    this.curvature = new Float32Array(count);
    this.halfLeft = new Float32Array(count);
    this.halfRight = new Float32Array(count);
    this.wallLeft = new Float32Array(count);
    this.wallRight = new Float32Array(count);
    this.kindLeft = new Uint8Array(count);
    this.kindRight = new Uint8Array(count);

    const wrap = (i: number) => ((i % n) + n) % n;
    const spline = (values: number[], i: number, u: number) =>
      catmull(values[wrap(i - 1)], values[wrap(i)], values[wrap(i + 1)], values[wrap(i + 2)], u);
    const linear = (values: number[], i: number, u: number) =>
      values[wrap(i)] + (values[wrap(i + 1)] - values[wrap(i)]) * u;

    const left = track.half_width_dm_l;
    const rightWidth = track.half_width_dm_r;
    const usual = usualWall(track.id);
    const usualKind = STREET_CIRCUITS.has(track.id) ? CONCRETE : STEEL;
    for (let k = 0; k < count; k += 1) {
      const i = Math.floor(k / factor);
      const u = (k % factor) / factor;
      const x = spline(track.e_dm, i, u) / 10;
      const y = spline(track.u_dm, i, u) / 10;
      const z = -spline(track.n_dm, i, u) / 10;
      this.center[k * 3] = x;
      this.center[k * 3 + 1] = y;
      this.center[k * 3 + 2] = z;
      this.halfLeft[k] = (left ? linear(left, i, u) : track.half_width_dm_const) / 10;
      this.halfRight[k] = (rightWidth ? linear(rightWidth, i, u) : track.half_width_dm_const) / 10;
      this.wallLeft[k] = track.wall_dm_l ? linear(track.wall_dm_l, i, u) / 10 : usual;
      this.wallRight[k] = track.wall_dm_r ? linear(track.wall_dm_r, i, u) / 10 : usual;
      this.kindLeft[k] = Number(track.wall_kind_l?.[wrap(i)] ?? usualKind);
      this.kindRight[k] = Number(track.wall_kind_r?.[wrap(i)] ?? usualKind);
    }
    // The payload is stored in decimetres. A ten-centimetre step is nothing from
    // above, but down a long lens it is a visibly crooked white line, and a
    // height step is a bump the chase camera rides over. Smoothing is kept short
    // in plan, where it would cut corners, and longer in height and width.
    const metres = (m: number) => Math.max(1, Math.round(m / this.spacing));
    soften(this.center, 3, 0, metres(4));
    soften(this.center, 3, 2, metres(4));
    soften(this.center, 3, 1, metres(16));
    soften(this.halfLeft, 1, 0, metres(26));
    soften(this.halfRight, 1, 0, metres(26));
    soften(this.wallLeft, 1, 0, metres(5));
    soften(this.wallRight, 1, 0, metres(5));
    for (let k = 0; k < count; k += 1) {
      const [x, y, z] = this.center.subarray(k * 3, k * 3 + 3);
      this.min.x = Math.min(this.min.x, x);
      this.min.y = Math.min(this.min.y, y);
      this.min.z = Math.min(this.min.z, z);
      this.max.x = Math.max(this.max.x, x);
      this.max.y = Math.max(this.max.y, y);
      this.max.z = Math.max(this.max.z, z);
    }
    this.diagonal = Math.hypot(this.max.x - this.min.x, this.max.z - this.min.z);

    // Zandvoort goes from flat to 18 degrees in thirty metres, but not at a crease.
    const banking = Float32Array.from({ length: count }, (_, k) =>
      (track.bank_ddeg ? (linear(track.bank_ddeg, Math.floor(k / factor), (k % factor) / factor) / 10) * (Math.PI / 180) : 0));
    if (track.bank_ddeg) soften(banking, 1, 0, metres(12));
    for (let k = 0; k < count; k += 1) {
      const a = ((k - 1 + count) % count) * 3;
      const b = ((k + 1) % count) * 3;
      let tx = this.center[b] - this.center[a];
      let ty = this.center[b + 1] - this.center[a + 1];
      let tz = this.center[b + 2] - this.center[a + 2];
      const tl = Math.hypot(tx, ty, tz) || 1;
      tx /= tl; ty /= tl; tz /= tl;
      // right = tangent x up, then normal = right x tangent.
      const flat = Math.hypot(tx, tz) || 1;
      let rx = -tz / flat;
      let ry = 0;
      let rz = tx / flat;
      let nx = ry * tz - rz * ty;
      let ny = rz * tx - rx * tz;
      let nz = rx * ty - ry * tx;
      const bank = banking[k];
      if (bank !== 0) {
        const c = Math.cos(bank);
        const s = Math.sin(bank);
        // The same sense as applyAxisAngle(tangent, bank) in build-ribbon.ts:
        // tangent x right is -normal, and tangent x normal is right.
        const r = [rx * c - nx * s, ry * c - ny * s, rz * c - nz * s];
        const m = [nx * c + rx * s, ny * c + ry * s, nz * c + rz * s];
        [rx, ry, rz] = r;
        [nx, ny, nz] = m;
      }
      this.tangent.set([tx, ty, tz], k * 3);
      this.right.set([rx, ry, rz], k * 3);
      this.normal.set([nx, ny, nz], k * 3);
    }

    // Curvature from heading change over a few metres, then lightly smoothed.
    // From adjacent samples it would be dominated by decimetre quantisation.
    const reach = Math.max(1, Math.round(6 / this.spacing));
    const rough = new Float32Array(count);
    for (let k = 0; k < count; k += 1) {
      const a = ((k - reach + count) % count) * 3;
      const b = ((k + reach) % count) * 3;
      const h0 = Math.atan2(this.tangent[a + 2], this.tangent[a]);
      const h1 = Math.atan2(this.tangent[b + 2], this.tangent[b]);
      let turn = h1 - h0;
      if (turn > Math.PI) turn -= 2 * Math.PI;
      if (turn < -Math.PI) turn += 2 * Math.PI;
      rough[k] = turn / (2 * reach * this.spacing);
    }
    const soft = Math.max(1, Math.round(4 / this.spacing));
    for (let k = 0; k < count; k += 1) {
      let sum = 0;
      for (let j = -soft; j <= soft; j += 1) sum += rough[(k + j + count) % count];
      this.curvature[k] = sum / (2 * soft + 1);
    }
  }

  /** Nearest stored sample for a distance, wrapped into the lap. */
  indexAt(s: number): number {
    const wrapped = ((s % this.length) + this.length) % this.length;
    return Math.min(this.count - 1, Math.floor(wrapped / this.spacing));
  }

  private mix(values: Float32Array, s: number): number {
    const wrapped = (((s % this.length) + this.length) % this.length) / this.spacing;
    const i = Math.floor(wrapped) % this.count;
    const u = wrapped - Math.floor(wrapped);
    return values[i] + (values[(i + 1) % this.count] - values[i]) * u;
  }

  curvatureAt(s: number): number {
    return this.mix(this.curvature, s);
  }

  /** Road edge on one side, metres from the centreline. */
  edgeAt(s: number, side: -1 | 1): number {
    return this.mix(side === -1 ? this.halfLeft : this.halfRight, s);
  }

  /** The barrier on one side, metres beyond the edge of the road. */
  wallAt(s: number, side: -1 | 1): number {
    return this.mix(side === -1 ? this.wallLeft : this.wallRight, s);
  }

  /**
   * How far the ground `lat` metres across from sample `i` is above its centre.
   *
   * The banking carries on a little way past the white line and then lies down:
   * twenty metres of gravel at Zandvoort's angle would be a cliff.
   */
  rise(i: number, lat: number): number {
    const half = lat > 0 ? this.halfRight[i] : this.halfLeft[i];
    const beyond = Math.abs(lat) - half;
    const reach = beyond <= 1 ? Math.abs(lat) : half + 1 + 5 * (1 - Math.exp((1 - beyond) / 5));
    return this.right[i * 3 + 1] * (lat > 0 ? reach : -reach);
  }

  /**
   * The four samples round a place, and how much of each.
   *
   * A cubic B-spline: its direction and even its bend are continuous. Joining
   * the samples with straight lines put a corner in the road every metre and a
   * half, and a car a few metres to one side of the middle flicked its nose out
   * and back at each of them.
   */
  private around(s: number): Around {
    const wrapped = (((s % this.length) + this.length) % this.length) / this.spacing;
    const i = Math.floor(wrapped), u = wrapped - i, v = 1 - u, n = this.count;
    const near = this.near;
    near.a = (i + n - 1) % n; near.b = i % n; near.c = (i + 1) % n; near.d = (i + 2) % n;
    near.wa = (v * v * v) / 6;
    near.wb = (3 * u * u * u - 6 * u * u + 4) / 6;
    near.wc = (3 * v * v * v - 6 * v * v + 4) / 6;
    near.wd = (u * u * u) / 6;
    return near;
  }
  private readonly near: Around = { a: 0, b: 0, c: 0, d: 0, wa: 0, wb: 1, wc: 0, wd: 0 };

  /** How high the ground is at a place on (or beside) the road. */
  heightAt(s: number, lat: number): number {
    const { a, b, c, d, wa, wb, wc, wd } = this.around(s);
    const at = (i: number) => this.center[i * 3 + 1] + this.rise(i, lat);
    return at(a) * wa + at(b) * wb + at(c) * wc + at(d) * wd;
  }

  /** Position and orientation at a place on (or beside) the road. */
  pose(s: number, lat: number, out: RoadPose): RoadPose {
    const { a, b, c, d, wa, wb, wc, wd } = this.around(s);
    const at = (values: Float32Array, axis: number) =>
      values[a * 3 + axis] * wa + values[b * 3 + axis] * wb + values[c * 3 + axis] * wc + values[d * 3 + axis] * wd;

    let tx = at(this.tangent, 0), ty = at(this.tangent, 1), tz = at(this.tangent, 2);
    let rx = at(this.right, 0), ry = at(this.right, 1), rz = at(this.right, 2);
    const tl = Math.hypot(tx, ty, tz) || 1;
    tx /= tl; ty /= tl; tz /= tl;
    const rl = Math.hypot(rx, ry, rz) || 1;
    rx /= rl; ry /= rl; rz /= rl;
    out.tx = tx; out.ty = ty; out.tz = tz;
    out.rx = rx; out.ry = ry; out.rz = rz;
    out.nx = ry * tz - rz * ty;
    out.ny = rz * tx - rx * tz;
    out.nz = rx * ty - ry * tx;
    out.x = at(this.center, 0) + rx * lat;
    out.y = this.heightAt(s, lat);
    out.z = at(this.center, 2) + rz * lat;
    // Out where the banking has laid itself down, so does whatever is standing there.
    const beyond = Math.abs(lat) - this.edgeAt(s, lat > 0 ? 1 : -1);
    if (beyond > 1 && ry !== 0) {
      const level = Math.hypot(rx, rz), left = ry * Math.exp((1 - beyond) / 5);
      const flat = Math.sqrt(Math.max(0, 1 - left * left)) / (level || 1);
      rx *= flat; rz *= flat; ry = left;
      out.rx = rx; out.ry = ry; out.rz = rz;
      out.nx = ry * tz - rz * ty;
      out.ny = rz * tx - rx * tz;
      out.nz = rx * ty - ry * tx;
    }
    return out;
  }

  /**
   * Where a world position is on the lap, searching outward from a known index.
   *
   * Local on purpose. Suzuka crosses over itself and most circuits have two
   * straights a few metres apart; a global nearest-point search would let a car
   * hop between them.
   */
  locate(x: number, z: number, hint: number, window = 24): { index: number; s: number; lat: number } {
    let best = hint;
    let bestD = Infinity;
    for (let k = -window; k <= window; k += 1) {
      const i = (hint + k + this.count) % this.count;
      const dx = this.center[i * 3] - x;
      const dz = this.center[i * 3 + 2] - z;
      const d = dx * dx + dz * dz;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    // Then the place on the curve itself that is square to it. The nearest sample
    // alone puts a car on the inside of a hairpin half a metre too far back, then
    // half a metre too far on, and its height and its lap time with it.
    let s = best * this.spacing;
    let lat = 0;
    const reach = this.spacing * 1.5;
    for (let k = 0; k < 3; k += 1) {
      const { a, b, c, d, wa, wb, wc, wd } = this.around(s);
      const at = (values: Float32Array, axis: number) =>
        values[a * 3 + axis] * wa + values[b * 3 + axis] * wb + values[c * 3 + axis] * wc + values[d * 3 + axis] * wd;
      const tx = at(this.tangent, 0), tz = at(this.tangent, 2), flat = Math.hypot(tx, tz) || 1;
      const dx = x - at(this.center, 0), dz = z - at(this.center, 2);
      lat = (dx * -tz + dz * tx) / flat;
      const along = (dx * tx + dz * tz) / flat;
      s += along / Math.max(0.35, 1 - this.curvature[best] * lat);
      s = Math.max(best * this.spacing - reach, Math.min(best * this.spacing + reach, s));
    }
    return { index: best, s: ((s % this.length) + this.length) % this.length, lat };
  }
}
