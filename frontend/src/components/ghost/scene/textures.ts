/**
 * Pictures the scene is papered with, all drawn here rather than downloaded.
 *
 * Repeating patterns are textures and not shader noise on purpose: the graphics
 * card shrinks a texture properly as it gets further away, so tarmac at the end
 * of a straight is a smooth grey instead of a shimmer, and it costs one lookup.
 */

import {
  CanvasTexture,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RepeatWrapping,
  SRGBColorSpace,
} from "three";

import { mulberry32 } from "./build";

/** Value noise that repeats every `cells` cells. */
function tiled(random: () => number, cells: number) {
  const grid = Float32Array.from({ length: cells * cells }, random);
  const at = (x: number, y: number) => grid[(((y % cells) + cells) % cells) * cells + (((x % cells) + cells) % cells)];
  return (u: number, v: number) => {
    const x = u * cells, y = v * cells;
    const i = Math.floor(x), j = Math.floor(y);
    const fx = x - i, fy = y - j;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    return (at(i, j) * (1 - sx) + at(i + 1, j) * sx) * (1 - sy) + (at(i, j + 1) * (1 - sx) + at(i + 1, j + 1) * sx) * sy;
  };
}

/**
 * Grit. Red is fine speckle, green is slow blotches, blue and alpha are the
 * slope of the surface, for catching the light. Repeats seamlessly.
 */
export function gritTexture(size: number): DataTexture {
  const random = mulberry32(90210);
  const stones = tiled(random, size / 4);
  const pebbles = tiled(random, size / 8);
  const lumps = tiled(random, 24);
  const patches = [tiled(random, 5), tiled(random, 11), tiled(random, 29)];
  const height = new Float32Array(size * size);
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = x / size, v = y / size;
      height[y * size + x] = stones(u, v) * 0.5 + pebbles(u, v) * 0.32 + random() * 0.18 + lumps(u, v) * 0.12;
    }
  }
  const at = (x: number, y: number) => height[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = x / size, v = y / size;
      const k = (y * size + x) * 4;
      const slow = patches[0](u, v) * 0.5 + patches[1](u, v) * 0.3 + patches[2](u, v) * 0.2;
      data[k] = Math.min(255, at(x, y) * 235);
      data[k + 1] = slow * 255;
      data[k + 2] = Math.max(0, Math.min(255, 128 + (at(x - 1, y) - at(x + 1, y)) * 190));
      data[k + 3] = Math.max(0, Math.min(255, 128 + (at(x, y - 1) - at(x, y + 1)) * 190));
    }
  }
  const texture = new DataTexture(data, size, size);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 8;
  texture.needsUpdate = true;
  return texture;
}

function sheet(width: number, height: number, paint: (ctx: CanvasRenderingContext2D) => void): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  paint(canvas.getContext("2d")!);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  texture.minFilter = LinearMipmapLinearFilter;
  return texture;
}

export const BOARD_COLUMNS = 2;
export const BOARD_ROWS = 8;
const FACE = "'Arial Black', 'Helvetica Neue', Arial, system-ui, sans-serif";

/** Trackside hoardings. They advertise this page and the lap being watched. */
export function hoardingTexture(words: readonly string[], accent: string): CanvasTexture {
  const width = 1024, height = 128;
  const styles: [string, string][] = [
    ["#f3f3f0", "#111214"], ["#0f1012", "#f3f3f0"], [accent, "#0d0d0e"], ["#f3f3f0", "#b3131b"],
    ["#12233f", "#f3f3f0"], ["#b3131b", "#f6f6f4"], ["#e9e9e4", "#12233f"], ["#0f1012", accent],
  ];
  return sheet(width * BOARD_COLUMNS, height * BOARD_ROWS, (ctx) => {
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let k = 0; k < BOARD_COLUMNS * BOARD_ROWS; k += 1) {
      const x = (k % BOARD_COLUMNS) * width, y = Math.floor(k / BOARD_COLUMNS) * height;
      const [back, ink] = styles[(k * 3 + Math.floor(k / BOARD_COLUMNS)) % styles.length];
      ctx.fillStyle = back;
      ctx.fillRect(x, y, width, height);
      ctx.fillStyle = ink;
      const text = words[k % words.length].toUpperCase();
      let size = 88;
      ctx.font = `italic 900 ${size}px ${FACE}`;
      const wide = ctx.measureText(text).width;
      const copies = wide < width * 0.42 ? 2 : 1;
      size = Math.min(88, (size * width * (copies === 2 ? 0.44 : 0.92)) / wide);
      ctx.font = `italic 900 ${size}px ${FACE}`;
      for (let c = 0; c < copies; c += 1) ctx.fillText(text, x + (width * (c + 0.5)) / copies, y + height / 2 + 4);
      ctx.fillStyle = "rgba(0,0,0,.55)";
      ctx.fillRect(x, y, 4, height);
      ctx.fillRect(x + width - 4, y, 4, height);
    }
  });
}

/** The board across the start gantry. */
export function gantryTexture(title: string, accent: string): CanvasTexture {
  return sheet(2048, 128, (ctx) => {
    ctx.fillStyle = "#0d0e10";
    ctx.fillRect(0, 0, 2048, 128);
    ctx.fillStyle = accent;
    ctx.fillRect(0, 0, 2048, 9);
    ctx.fillRect(0, 119, 2048, 9);
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    ctx.fillStyle = "#f4f4f1";
    ctx.font = `italic 900 74px ${FACE}`;
    ctx.fillText("APEX", 210, 68);
    ctx.fillText("APEX", 1838, 68);
    const text = title.toUpperCase();
    ctx.font = `900 62px ${FACE}`;
    const fit = Math.min(1, 1180 / ctx.measureText(text).width);
    ctx.font = `900 ${62 * fit}px ${FACE}`;
    ctx.fillText(text, 1024, 68);
  });
}

/** Distance boards before a corner: 150, 100 and 50 side by side. */
export function distanceTexture(): CanvasTexture {
  return sheet(384, 128, (ctx) => {
    [150, 100, 50].forEach((metres, i) => {
      ctx.fillStyle = "#ecebe6";
      ctx.fillRect(i * 128, 0, 128, 128);
      ctx.fillStyle = "#111112";
      ctx.font = `800 58px ${FACE}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(metres), i * 128 + 64, 68);
    });
  });
}

export const CROWD_ROWS = 4;
/** People across one repeat of the picture. */
export const CROWD_SEATS = 18;

/** Rows of people, cut out, from the waist up. */
export function crowdTexture(): CanvasTexture {
  const random = mulberry32(5150);
  const seat = 56, tall = 128;
  const shirts = [
    "#d8d6d0", "#c9c7c1", "#26282c", "#1b1d22", "#8f1d22", "#c4342b", "#d9691e", "#27406e", "#31689f",
    "#3d3f45", "#75777b", "#e7e2d4", "#1f5c4c", "#d9b53a", "#4d3a34", "#a7adb5",
  ];
  const skins = ["#e2b796", "#c98f68", "#9d6846", "#6f452e", "#eac6a8", "#b87d58"];
  const hats = ["#1d1e22", "#b2202a", "#e8e6df", "#e07a1f", "#2a4a86"];
  const pick = (list: readonly string[]) => list[Math.floor(random() * list.length)];
  const texture = sheet(seat * CROWD_SEATS, tall * CROWD_ROWS, (ctx) => {
    for (let row = 0; row < CROWD_ROWS; row += 1) {
      for (let i = 0; i < CROWD_SEATS; i += 1) {
        if (random() < 0.07) continue;
        const x = (i + 0.5) * seat + (random() - 0.5) * 14;
        const base = (row + 1) * tall;
        const head = 11 + random() * 2.5;
        const up = 34 + random() * 26;
        const shirt = pick(shirts);
        ctx.fillStyle = shirt;
        ctx.beginPath();
        ctx.moveTo(x - 25, base);
        ctx.quadraticCurveTo(x - 27, base - up + 6, x - 9, base - up);
        ctx.lineTo(x + 9, base - up);
        ctx.quadraticCurveTo(x + 27, base - up + 6, x + 25, base);
        ctx.fill();
        // Shade one side, so a crowd is lit and not printed.
        ctx.fillStyle = "rgba(0,0,0,.28)";
        ctx.beginPath();
        ctx.moveTo(x + 6, base);
        ctx.lineTo(x + 5, base - up);
        ctx.quadraticCurveTo(x + 27, base - up + 6, x + 25, base);
        ctx.fill();
        const skin = pick(skins);
        if (random() < 0.14) {
          // Arms up.
          ctx.strokeStyle = skin;
          ctx.lineWidth = 7;
          ctx.beginPath();
          ctx.moveTo(x - 20, base - up + 12);
          ctx.lineTo(x - 22, base - up - 32);
          ctx.moveTo(x + 20, base - up + 12);
          ctx.lineTo(x + 23, base - up - 30);
          ctx.stroke();
        }
        ctx.fillStyle = skin;
        ctx.beginPath();
        ctx.ellipse(x, base - up - head * 0.9, head * 0.82, head, 0, 0, 7);
        ctx.fill();
        ctx.fillStyle = random() < 0.45 ? pick(hats) : pick(["#1b1512", "#3a2517", "#6d4a28", "#14110f"]);
        ctx.beginPath();
        ctx.ellipse(x, base - up - head * 1.25, head * 0.9, head * 0.72, 0, Math.PI, 0);
        ctx.fill();
      }
    }
  });
  texture.wrapS = RepeatWrapping;
  return texture;
}

export const TREE_CELLS = 5;
/** Columns of the sheet below. */
export const TREE = { oak: 0, ash: 1, spruce: 2, palm: 3, bush: 4 } as const;

/** Trees and a bush, cut out, leaf by leaf. */
export function treeTexture(size: number): CanvasTexture {
  const random = mulberry32(777);
  return sheet(size * TREE_CELLS, size, (ctx) => {
    const S = size;
    type Green = readonly [hue: number, saturation: number, light: number];
    const leaf = (x: number, y: number, r: number, tone: number, [h, s, l]: Green) => {
      ctx.fillStyle = `hsl(${h + (random() - 0.5) * 18} ${s}% ${Math.min(46, Math.max(2.5, l * tone))}%)`;
      ctx.beginPath();
      ctx.ellipse(x, y, r, r * (0.45 + random() * 0.3), random() * 3.14, 0, 7);
      ctx.fill();
    };
    const branch = (x: number, y: number, x1: number, y1: number, w: number) => {
      ctx.strokeStyle = `hsl(28 14% ${8 + random() * 6}%)`;
      ctx.lineCap = "round";
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo((x + x1) / 2 + (random() - 0.5) * S * 0.05, (y + y1) / 2, x1, y1);
      ctx.stroke();
    };
    /** Leaves in clumps, each clump lit from above and dark beneath. */
    const foliage = (
      balls: { x: number; y: number; r: number }[], top: number, bottom: number, green: Green, leaves: number,
    ) => {
      balls.sort((a, b) => a.y - b.y);
      for (const pass of [0, 1]) {
        for (const ball of balls) {
          const count = pass ? leaves : leaves * 0.45;
          for (let i = 0; i < count; i += 1) {
            const a = random() * 6.283;
            const d = random() ** 0.62 * ball.r * (pass ? 1 : 1.1);
            const x = ball.x + Math.cos(a) * d * 1.12, y = ball.y + Math.sin(a) * d * 0.86;
            const above = Math.max(0, 1 - (y - (ball.y - ball.r)) / (ball.r * 1.9));
            const high = 1 - (y - top) / (bottom - top);
            const tone = pass ? 0.40 + 0.62 * above ** 1.6 + 0.3 * high : 0.26 + 0.12 * high;
            leaf(x, y, S * (0.0040 + random() * 0.0062), tone * (0.5 + random() ** 1.5 * 1.15), green);
          }
        }
      }
    };
    const crown = (cell: number, clumps: number, wide: number, top: number, bottom: number, green: Green) => {
      const cx = (cell + 0.5) * S;
      const mid = (top + bottom) / 2, tall = (bottom - top) / 2;
      const balls = Array.from({ length: clumps }, () => {
        const a = random() * 6.283, reach = random() ** 0.55;
        const r = S * (0.05 + random() * 0.075) * (1.25 - reach * 0.45);
        // Fuller low down than at the top, and never the same twice.
        const y = mid * S + Math.sin(a) * reach * (tall * S - r * 0.8);
        const spread = wide * (0.72 + 0.4 * ((y / S - top) / (bottom - top)));
        return { x: cx + Math.cos(a) * reach * (spread * S - r * 0.6), y, r };
      });
      branch(cx, S, cx + S * 0.01, S * mid, S * 0.034);
      balls.forEach((ball) => branch(cx, S * (bottom - 0.03), ball.x, ball.y, S * 0.007));
      foliage(balls, top * S, bottom * S, green, size > 400 ? 400 : 220);
    };
    crown(TREE.oak, 40, 0.37, 0.05, 0.86, [84, 30, 27]);
    crown(TREE.ash, 30, 0.27, 0.03, 0.8, [74, 27, 29]);

    // A spruce, from the skirts up, so each tier hangs over the one below.
    const px = (TREE.spruce + 0.5) * S;
    branch(px, S, px, S * 0.04, S * 0.016);
    ctx.fillStyle = "hsl(128 24% 5%)";
    ctx.beginPath();
    ctx.moveTo(px, S * 0.05);
    ctx.lineTo(px + S * 0.13, S * 0.93);
    ctx.lineTo(px - S * 0.13, S * 0.93);
    ctx.fill();
    const boughs = size > 400 ? 11000 : 6000;
    for (let i = 0; i < boughs; i += 1) {
      const v = 1 - i / boughs;
      const tiers = 15;
      const inTier = (v * tiers) % 1;
      const y = S * (0.025 + v * 0.93);
      const wide = S * 0.215 * v ** 0.86 * (0.5 + 0.5 * inTier) * (0.86 + 0.28 * hashOf(Math.floor(v * tiers) * 3.1));
      const u = (random() * 2 - 1) * (0.55 + 0.45 * random());
      const out = Math.abs(u);
      const light = (5 + 15 * out * (0.35 + 0.65 * inTier) + 5 * random()) * (0.72 + 0.4 * (1 - v));
      ctx.strokeStyle = `hsl(${112 + random() * 30} ${20 + random() * 10}% ${light}%)`;
      ctx.lineWidth = S * (0.0018 + random() * 0.0022);
      const x = px + u * wide;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + u * S * 0.026, y + S * (0.006 + 0.020 * random()));
      ctx.stroke();
    }

    // A palm.
    const qx = (TREE.palm + 0.5) * S;
    branch(qx, S, qx + S * 0.015, S * 0.27, S * 0.024);
    for (let k = 0; k < 30; k += 1) {
      const a = (k / 30) * Math.PI * 2 + random() * 0.2;
      const reach = S * (0.24 + random() * 0.09);
      const ex = qx + Math.cos(a) * reach, ey = S * 0.25 + Math.sin(a) * reach * 0.42 + reach * 0.34;
      for (let i = 0; i <= 60; i += 1) {
        const t = i / 60;
        const x = qx + (ex - qx) * t, y = S * 0.25 + (ey - S * 0.25) * t * t - Math.sin(t * 3.14) * S * 0.05;
        const long = S * 0.055 * Math.sin(Math.min(1, t * 1.15 + 0.1) * 3.0);
        for (const side of [-1, 1]) {
          ctx.strokeStyle = `hsl(${76 + random() * 18} 26% ${9 + 17 * random() * (1.2 - t * 0.5)}%)`;
          ctx.lineWidth = S * 0.0034;
          ctx.beginPath();
          ctx.moveTo(x, y);
          ctx.lineTo(x + side * long * 0.45 + (ex > qx ? 1 : -1) * long * 0.35, y + long * 0.8);
          ctx.stroke();
        }
      }
    }

    // Undergrowth: a long low heap.
    const heap = Array.from({ length: 30 }, () => {
      const u = random() * 2 - 1;
      const up = (1 - u * u) * random();
      return { x: (TREE.bush + 0.5 + u * 0.38) * S, y: S * (0.93 - up * 0.62), r: S * (0.06 + random() * 0.07) };
    });
    foliage(heap, S * 0.25, S, [80, 27, 25], size > 400 ? 330 : 180);
  });
}

const hashOf = (n: number) => {
  const v = Math.sin(n * 127.1 + 3.3) * 43758.5453;
  return v - Math.floor(v);
};

/** Soft, torn puffs of water, four to a sheet. White, with the shape in alpha. */
export function sprayTexture(size: number): DataTexture {
  const random = mulberry32(31337);
  const octaves = [4, 8, 16, 32].map((cells) => tiled(random, cells));
  const data = new Uint8Array(size * size * 4);
  const half = size / 2;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = (x % half) / half - 0.5, v = (y % half) / half - 0.5;
      const r = Math.hypot(u, v) * 2;
      const at = (k: number) => octaves[k](x / size, y / size);
      const cloud = at(0) * 0.42 + at(1) * 0.3 + at(2) * 0.18 + at(3) * 0.1;
      const edge = Math.max(0, 1 - r);
      const body = edge * edge * (3 - 2 * edge);
      const torn = Math.max(0, Math.min(1, body * 1.5 - (1 - cloud) * 0.78 + 0.12)) * Math.min(1, edge * 5);
      const k = (y * size + x) * 4;
      data[k] = data[k + 1] = data[k + 2] = Math.min(255, 150 + cloud * 150);
      data[k + 3] = torn * 255;
    }
  }
  const texture = new DataTexture(data, size, size);
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}
