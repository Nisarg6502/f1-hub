/**
 * Fit the photo view's ground to a road whose height was measured.
 *
 * The elevation tiles are a surface model at most circuits: grandstands, towers
 * and woods are part of the "ground", so Singapore gets 40 m of hills where it
 * has 5. The same steps as `settle_terrain` in `scripts/ghostlap/road.py`:
 * take off whatever is narrower than a hill, move what is left by its error at
 * the road, then hold the ground to the road itself close by.
 */

/** Anything narrower than this standing up from the ground is not ground. */
const CLUTTER_M = 160;
/** Working grid. Hills are far wider than this, and it keeps the sums cheap. */
const CELL_M = 32;
/** Level with the road this far out, then easing to open ground. */
const LEVEL_M = 16;
const EASE_M = 90;
/** How far from where the circuit crosses itself the upper road is a bridge. */
const BRIDGE_M = 45;

export interface RoadPoint {
  /** Position in the height grid, in pixels. */
  px: number;
  py: number;
  /** Metres, on whatever datum the caller wants the ground to end up on. */
  height: number;
}

type Pick = (a: number, b: number) => number;

/** A square min or max filter, one axis at a time. */
function extreme(grid: Float32Array, nx: number, ny: number, half: number, pick: Pick): Float32Array {
  const pass = (from: Float32Array, step: number, along: number, across: number, stride: number) => {
    const out = new Float32Array(from.length);
    for (let j = 0; j < across; j += 1) {
      for (let i = 0; i < along; i += 1) {
        let value = from[j * stride + i * step];
        for (let k = Math.max(0, i - half); k <= Math.min(along - 1, i + half); k += 1) {
          value = pick(value, from[j * stride + k * step]);
        }
        out[j * stride + i * step] = value;
      }
    }
    return out;
  };
  return pass(pass(grid, 1, nx, ny, nx), nx, ny, nx, 1);
}

/** Where the lap passes over or under itself. */
function findCrossings(road: readonly RoadPoint[]): RoadPoint[] {
  const side = (a: RoadPoint, b: RoadPoint, p: RoadPoint) =>
    (b.px - a.px) * (p.py - a.py) - (b.py - a.py) * (p.px - a.px);
  const found: RoadPoint[] = [];
  const count = road.length;
  for (let i = 0; i < count; i += 1) {
    const a = road[i];
    const b = road[(i + 1) % count];
    for (let j = i + 2; j < count; j += 1) {
      const c = road[j];
      const d = road[(j + 1) % count];
      if (Math.abs(a.height - c.height) <= 3) continue;
      if (side(a, b, c) * side(a, b, d) <= 0 && side(c, d, a) * side(c, d, b) <= 0) found.push(a);
    }
  }
  return found;
}

/** Changes `heights` in place. */
export function settleDem(
  heights: Float32Array,
  width: number,
  height: number,
  metresPerPixel: number,
  road: readonly RoadPoint[],
): void {
  if (road.length === 0) return;
  const cell = Math.max(1, Math.round(CELL_M / metresPerPixel));
  const nx = Math.ceil(width / cell) + 1;
  const ny = Math.ceil(height / cell) + 1;

  let bare: Float32Array = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j += 1) {
    for (let i = 0; i < nx; i += 1) {
      const y = Math.min(height - 1, j * cell);
      const x = Math.min(width - 1, i * cell);
      bare[j * nx + i] = heights[y * width + x];
    }
  }
  const half = Math.max(1, Math.round(CLUTTER_M / (cell * metresPerPixel) / 2));
  bare = extreme(extreme(bare, nx, ny, half, Math.min), nx, ny, half, Math.max);
  // Two small means take the corners off what the filter leaves.
  for (let pass = 0; pass < 2; pass += 1) {
    const from = bare.slice();
    for (let j = 0; j < ny; j += 1) {
      for (let i = 0; i < nx; i += 1) {
        let sum = 0;
        for (let b = -1; b <= 1; b += 1) {
          for (let a = -1; a <= 1; a += 1) {
            sum += from[Math.min(ny - 1, Math.max(0, j + b)) * nx + Math.min(nx - 1, Math.max(0, i + a))];
          }
        }
        bare[j * nx + i] = sum / 9;
      }
    }
  }

  const at = (px: number, py: number): number => {
    const u = Math.min(nx - 1.001, Math.max(0, px / cell));
    const v = Math.min(ny - 1.001, Math.max(0, py / cell));
    const i = Math.floor(u);
    const j = Math.floor(v);
    const fu = u - i;
    const fv = v - j;
    const k = j * nx + i;
    return (
      (bare[k] * (1 - fu) + bare[k + 1] * fu) * (1 - fv) +
      (bare[k + nx] * (1 - fu) + bare[k + nx + 1] * fu) * fv
    );
  };

  // Typed arrays and a square root, not `** 1.5`: this is the hot loop, and it
  // runs on the main thread while the page is opening.
  const step = Math.max(1, Math.floor(road.length / 150));
  const posts = road.filter((_, k) => k % step === 0);
  const postX = Float64Array.from(posts, (p) => p.px);
  const postY = Float64Array.from(posts, (p) => p.py);
  const error = Float64Array.from(posts, (p) => p.height - at(p.px, p.py));
  const soften = (60 / metresPerPixel) ** 2;
  const moved = bare.slice();
  for (let j = 0; j < ny; j += 1) {
    for (let i = 0; i < nx; i += 1) {
      let sum = 0;
      let total = 0;
      for (let k = 0; k < error.length; k += 1) {
        const dx = postX[k] - i * cell;
        const dy = postY[k] - j * cell;
        const square = soften + dx * dx + dy * dy;
        const weight = 1 / (square * Math.sqrt(square));
        sum += error[k] * weight;
        total += weight;
      }
      moved[j * nx + i] += sum / total;
    }
  }
  bare = moved;

  // Nearest road to each pixel. Where the circuit crosses itself the lower road
  // keeps the ground and the upper one is the bridge. Two legs running side by
  // side at different heights, as at Monaco, are not a crossing: each keeps the
  // ground nearest to it.
  const crossings = findCrossings(road);
  const bridged = (x: number, y: number) =>
    crossings.some((p) => Math.hypot(p.px - x, p.py - y) < BRIDGE_M / metresPerPixel);
  const reach = EASE_M / metresPerPixel;
  const level = LEVEL_M / metresPerPixel;
  const near = new Float32Array(width * height).fill(Infinity);
  const target = new Float32Array(width * height);
  for (const post of road) {
    const x1 = Math.min(width - 1, Math.floor(post.px + reach));
    const y1 = Math.min(height - 1, Math.floor(post.py + reach));
    for (let y = Math.max(0, Math.ceil(post.py - reach)); y <= y1; y += 1) {
      for (let x = Math.max(0, Math.ceil(post.px - reach)); x <= x1; x += 1) {
        const distance = Math.hypot(x - post.px, y - post.py);
        const k = y * width + x;
        const bridge =
          distance < level &&
          near[k] < level &&
          Math.abs(post.height - target[k]) > 3 &&
          bridged(x, y);
        if (bridge ? post.height < target[k] : distance < near[k]) {
          near[k] = distance;
          target[k] = post.height;
        }
      }
    }
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const k = y * width + x;
      const away = Math.min(1, Math.max(0, (near[k] - level) / (reach - level)));
      const eased = away * away * (3 - 2 * away);
      heights[k] = at(x, y) * eased + (eased < 1 ? target[k] * (1 - eased) : 0);
    }
  }
}
