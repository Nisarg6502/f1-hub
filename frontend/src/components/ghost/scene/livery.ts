/**
 * The paint on a car, as one flat sheet the car shader looks up.
 *
 * Teams have theirs baked by `scripts/build_ghost_liveries.py`: the colours,
 * the badges and the sponsors of the real 2026 cars. The visitor's own car and
 * a friend's are painted here, in this site's colours, into the same layout.
 *
 * The layout: both sides, then the body from above (clear where it is just
 * paint), and along the bottom the front wing, the rear flap from behind and
 * from ahead, and the colour blocks again without any lettering, for surfaces
 * that face neither way. Down the right are the wheel face and the tyre wall.
 */

import { CanvasTexture, LinearMipmapLinearFilter, SRGBColorSpace } from "three";
import { kitFor } from "@/lib/ghost/kits";


const WIDTH = 3072;
const HEIGHT = 2048;
/** Pixels to a metre on the body. */
const SCALE = 512;
const FRONT = 2.7;
const BACK = -2.45;
const FLOOR = 0.02;
const ROOF = 1.06;
const TALL = Math.round((ROOF - FLOOR) * SCALE);
const LONG = Math.round((FRONT - BACK) * SCALE);
const TOP_AT = 1064;
const TOP_HALF = 0.68;
const LOW_AT = 1764;
const WING_SCALE = 400;
const WING_HALF = 0.95;
const FLAP_AT = 768;
const FLAP_SCALE = 880;
const FLAP_HALF = 0.52;
const FLAP_TALL = 0.16;
const BLOCKS_AT = 1690;
const BLOCKS_SCALE = 256;
const RIM_AT = 2644;
const RIM_SIZE = 426;
const SPUN_AT = 856;
const SWATCH_AT = 880;
/** The hoop over the driver, unrolled: half above each side's nose, in two strips. */
const HOOP_HALF = 860;
const HOOP_MARGIN = 4;
const HOOP_ROWS = [[6, 60], [74, 76]] as const;
const HOOP_LONG = 1.72;
const MIRROR_AT = [2648, 1090] as const;
const MIRROR_SIZE = [128, 38] as const;
const TYRE_AT = [2784, 880] as const;
const TYRE_OUT = 288;
const TYRE_ROUND = 850;

const f = (value: number) => (Number.isInteger(value) ? `${value}.0` : String(value));

/** Look the sheet up from a point on the car. Matches the layout above. */
export const LIVERY_LOOKUP = /* glsl */ `
  uniform sampler2D uSheet;
  // How the point moves from one pixel to the next. Taken once, before any
  // branching, so the edges between lookups do not pick the wrong mip.
  vec3 gAcross;
  vec3 gDown;
  vec4 sheet(vec2 px, vec2 dx, vec2 dy) {
    const vec2 size = vec2(${f(WIDTH)}, -${f(HEIGHT)});
    return textureGrad(uSheet, vec2(px.x / size.x, 1.0 + px.y / size.y), dx / size, dy / size);
  }
  vec3 liverySide(vec3 p, float facing) {
    float way = facing > 0.0 ? -1.0 : 1.0;
    vec2 px = vec2(facing > 0.0 ? ${f(FRONT)} - p.z : p.z - ${f(BACK)}, ${f(ROOF)} - clamp(p.y, ${f(FLOOR + 0.004)}, ${f(ROOF - 0.004)})) * ${f(SCALE)};
    px.y += facing > 0.0 ? 0.0 : ${f(TALL)};
    vec2 k = vec2(way, -1.0) * ${f(SCALE)};
    return sheet(px, gAcross.zy * k, gDown.zy * k).rgb;
  }
  vec3 liveryBlocks(vec3 p) {
    vec2 px = vec2(${f(FRONT)} - p.z, ${f(ROOF)} - clamp(p.y, ${f(FLOOR + 0.01)}, ${f(ROOF - 0.01)})) * ${f(BLOCKS_SCALE)};
    return sheet(px + vec2(${f(BLOCKS_AT)}, ${f(LOW_AT)}), gAcross.zy * -${f(BLOCKS_SCALE)}, gDown.zy * -${f(BLOCKS_SCALE)}).rgb;
  }
  vec4 liveryTop(vec3 p) {
    vec2 k = vec2(-1.0, 1.0) * ${f(SCALE)};
    return abs(p.x) > ${f(TOP_HALF - 0.01)} ? vec4(0.0)
      : sheet(vec2(${f(FRONT)} - p.z, ${f(TOP_HALF)} + p.x) * ${f(SCALE)} + vec2(0.0, ${f(TOP_AT)}), gAcross.zx * k, gDown.zx * k);
  }
  vec3 liveryWing(vec3 p) {
    vec2 k = vec2(1.0, -1.0) * ${f(WING_SCALE)};
    vec2 px = vec2(clamp(p.x, -${f(WING_HALF - 0.01)}, ${f(WING_HALF - 0.01)}) + ${f(WING_HALF)}, ${f(FRONT)} - clamp(p.z, 2.01, 2.69)) * ${f(WING_SCALE)};
    return sheet(px + vec2(0.0, ${f(LOW_AT)}), gAcross.xz * k, gDown.xz * k).rgb;
  }
  /** \`up\` runs 0 to 1. \`ahead\` is 1 when the face looks forwards. */
  vec3 liveryFlap(vec3 p, float up, float ahead) {
    float way = ahead > 0.5 ? 1.0 : -1.0;
    vec2 px = vec2((clamp(p.x * way, -${f(FLAP_HALF - 0.01)}, ${f(FLAP_HALF - 0.01)}) + ${f(FLAP_HALF)}) * ${f(FLAP_SCALE)}, (1.0 - clamp(up, 0.03, 0.97)) * ${f(Math.round(FLAP_TALL * FLAP_SCALE))});
    px += vec2(${f(FLAP_AT)}, ${f(LOW_AT)} + ahead * ${f(Math.round(FLAP_TALL * FLAP_SCALE))});
    vec2 k = vec2(way, -1.0) * ${f(FLAP_SCALE)};
    return sheet(px, gAcross.xy * k, gDown.xy * k).rgb;
  }
  /** The front wing's upper flap: how far out it is, and how far back along the blade. */
  vec3 liveryBlade(vec2 at, vec2 dx, vec2 dy) {
    vec2 k = vec2(0.875, 0.155) * ${f(WING_SCALE)};
    vec2 px = vec2(clamp(at.x, -0.99, 0.99) * 0.875 + ${f(WING_HALF)}, ${f(FRONT)} - 2.40 + clamp(at.y, 0.02, 0.98) * 0.155) * ${f(WING_SCALE)};
    return sheet(px + vec2(0.0, ${f(LOW_AT)}), dx * k, dy * k).rgb;
  }
  /** The hoop over the driver. \`at\` is its own unrolling: see halo() in car-model.ts. */
  vec3 liveryHoop(vec2 at, vec2 dx, vec2 dy) {
    bool top = at.y > 1.0005;
    // The outside is read from outside, where the car's front is to the left on its left.
    float along = top ? at.x : 1.0 - at.x;
    float up = top ? 2.0 - at.y : at.y;
    vec2 row = top ? vec2(${f(HOOP_ROWS[1][0])}, ${f(HOOP_ROWS[1][1])}) : vec2(${f(HOOP_ROWS[0][0])}, ${f(HOOP_ROWS[0][1])});
    float half_ = step(0.5, along);
    vec2 px = vec2(clamp(along * 2.0 - half_, 0.001, 0.999) * ${f(HOOP_HALF)} + mix(${f(HOOP_MARGIN)}, ${f(LONG - HOOP_HALF - HOOP_MARGIN)}, half_),
      row.x + half_ * ${f(TALL)} + (1.0 - clamp(up, 0.02, 0.98)) * row.y);
    vec2 k = vec2(${f(HOOP_HALF * 2)}, row.y);
    return sheet(px, dx * k, dy * k).rgb;
  }
  vec3 liveryMirror(vec2 at, vec2 dx, vec2 dy) {
    const vec2 k = vec2(${f(MIRROR_SIZE[0])}, ${f(MIRROR_SIZE[1])});
    return sheet(vec2(${f(MIRROR_AT[0])}, ${f(MIRROR_AT[1])}) + vec2(at.x, 1.0 - at.y) * (k - 2.0) + 1.0, dx * k, dy * k).rgb;
  }
  /** A plain colour: 0 is the rear wing's main plane, 1 the mirrors, 2 the wheel nuts. */
  vec3 liverySwatch(float which) {
    return sheet(vec2(${f(RIM_AT + 64)}, ${f(SWATCH_AT + 32)} + which * 64.0), vec2(0.0), vec2(0.0)).rgb;
  }
  /** The wheel's face. \`at\` runs -1 to 1 across it. */
  vec3 liveryRim(vec2 at, vec2 dx, vec2 dy) {
    return sheet((at * 0.5 + 0.5) * ${f(RIM_SIZE)} + vec2(${f(RIM_AT)}, 0.0), dx * ${f(RIM_SIZE / 2)}, dy * ${f(RIM_SIZE / 2)}).rgb;
  }
  /** The same face, and the tyre's lettering, smeared round by the wheel turning. */
  vec3 liverySpun(float out_, float row) {
    return sheet(vec2(${f(RIM_AT)} + clamp(out_, 0.01, 0.99) * mix(${f(RIM_SIZE)}, ${f(TYRE_OUT)}, row), ${f(SPUN_AT + 5)} + row * 12.0), vec2(0.0), vec2(0.0)).rgb;
  }
  float liveryTyre(float round_, float out_, vec2 dx, vec2 dy) {
    vec2 k = vec2(${f(TYRE_OUT)}, ${f(TYRE_ROUND)});
    return sheet(vec2(clamp(out_, 0.01, 0.99), fract(round_)) * k + vec2(${f(TYRE_AT[0])}, ${f(TYRE_AT[1])}), dx * k, dy * k).r;
  }
`;

/* ------------------------------------------------------------------ */
/* The teams' own                                                      */
/* ------------------------------------------------------------------ */

function blank(size: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(WIDTH * size);
  canvas.height = Math.round(HEIGHT * size);
  const ctx = canvas.getContext("2d")!;
  ctx.scale(size, size);
  return { canvas, ctx };
}

function toTexture(canvas: HTMLCanvasElement): CanvasTexture {
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  texture.minFilter = LinearMipmapLinearFilter;
  return texture;
}

/** A team's sheet with one driver's numbers on it. */
export function kitSheet(picture: HTMLImageElement, team: string, number: string, size: number): CanvasTexture {
  const { canvas, ctx } = blank(size);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(picture, 0, 0, WIDTH, HEIGHT);
  for (const { from, to } of kitFor(team)?.drivers[number]?.patches ?? []) {
    const [x, y, w, h] = from;
    const [cx, cy, wide, tall, turn] = to;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(turn);
    ctx.drawImage(picture, x, y, w, h, -wide / 2, -tall / 2, wide, tall);
    ctx.restore();
  }
  return toTexture(canvas);
}

/* ------------------------------------------------------------------ */
/* This site's own                                                     */
/* ------------------------------------------------------------------ */

const FACE = "'Arial Black', 'Helvetica Neue', Arial, system-ui, sans-serif";
const DARK = "#17181a";

export interface House {
  paint: string;
  accent: string;
  /** Colour of words on the paint. */
  ink: string;
  number: string;
  code: string;
}

/** The APEX car: the visitor's, a friend's, and anyone whose own is not here. */
export function houseSheet({ paint, accent, ink, number, code }: House, size: number): CanvasTexture {
  const { canvas, ctx } = blank(size);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = DARK;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.clearRect(0, TOP_AT, LONG, TOP_HALF * 2 * SCALE);

  const write = (text: string, x: number, y: number, tall: number, options: { turn?: number; wide?: number; fill?: string; slant?: number } = {}) => {
    ctx.save();
    ctx.translate(x, y);
    if (options.turn) ctx.rotate(options.turn);
    if (options.slant) ctx.transform(1, 0, -options.slant, 1, 0, 0);
    ctx.font = `900 ${tall}px ${FACE}`;
    const width = ctx.measureText(text).width;
    const fit = options.wide ? Math.min(1.25, options.wide / width) : 1;
    ctx.scale(fit, 1);
    ctx.fillStyle = options.fill ?? ink;
    ctx.fillText(text, 0, 0);
    ctx.restore();
  };

  /** Colour blocks, in metres ahead and up, for whichever view is being drawn. */
  const blocks = (x: (z: number) => number, y: (up: number) => number, boards: boolean) => {
    const shape = (colour: string, points: [number, number][]) => {
      ctx.fillStyle = colour;
      ctx.beginPath();
      points.forEach(([z, up], i) => (i ? ctx.lineTo(x(z), y(up)) : ctx.moveTo(x(z), y(up))));
      ctx.fill();
    };
    // The colour runs back off the nose and breaks up over the tail.
    shape(paint, [[2.32, 1.05], [2.32, 0.2], [1.2, 0.26], [0.5, 0.2], [-0.35, 0.2], [-1.35, 1.05]]);
    shape(accent, [[-0.42, 0.2], [-0.48, 0.2], [-1.48, 1.05], [-1.42, 1.05]]);
    shape(paint, [[-0.78, 0.2], [-0.9, 0.2], [-1.9, 1.05], [-1.78, 1.05]]);
    if (!boards) return;
    // Endplates and the boards beside the floor.
    shape(DARK, [[1.1, 0.45], [0.44, 0.45], [0.44, 0.08], [1.1, 0.08]]);
    shape(DARK, [[2.7, 0.42], [1.95, 0.42], [1.95, 0.02], [2.7, 0.02]]);
    shape(paint, [[2.42, 0.42], [1.95, 0.42], [1.95, 0.02], [2.2, 0.02]]);
    shape(DARK, [[-1.75, 1.05], [-2.44, 1.05], [-2.44, 0.3], [-1.75, 0.3]]);
    shape(paint, [[-1.75, 1.05], [-2.44, 1.05], [-2.44, 0.84], [-1.75, 0.62]]);
  };

  for (const side of [1, -1] as const) {
    const x = (z: number) => (side === 1 ? FRONT - z : z - BACK) * SCALE;
    const y = (up: number) => (ROOF - up) * SCALE + (side === 1 ? 0 : TALL);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, side === 1 ? 0 : TALL, LONG, TALL);
    ctx.clip();
    blocks(x, y, true);
    // Leaning the way the car is going.
    const slant = side === 1 ? -0.18 : 0.18;
    write(number, x(-1.25), y(0.76), 0.17 * SCALE, { slant, fill: "#f4f4f2" });
    write("APEX", x(-0.1), y(0.455), 0.17 * SCALE, { slant, wide: 0.8 * SCALE });
    write(code, x(-0.02), y(0.7), 0.1 * SCALE, { slant, wide: 0.3 * SCALE });
    write("GHOST LAPS", x(1), y(0.55), 0.052 * SCALE, { slant, wide: 0.36 * SCALE });
    write("APEX", x(0.74), y(0.27), 0.1 * SCALE, { slant, wide: 0.36 * SCALE, fill: "#f4f4f2" });
    write("APEX", x(2.22), y(0.2), 0.088 * SCALE, { slant, wide: 0.32 * SCALE });
    write(code, x(-2.12), y(0.87), 0.1 * SCALE, { slant, wide: 0.34 * SCALE });
    write("APEX", x(-2.14), y(0.6), 0.06 * SCALE, { slant, wide: 0.24 * SCALE, fill: "#f4f4f2" });
    ctx.restore();
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(BLOCKS_AT, LOW_AT, (FRONT - BACK) * BLOCKS_SCALE, (ROOF - FLOOR) * BLOCKS_SCALE);
  ctx.clip();
  blocks((z) => BLOCKS_AT + (FRONT - z) * BLOCKS_SCALE, (up) => LOW_AT + (ROOF - up) * BLOCKS_SCALE, false);
  ctx.restore();

  // The hoop over the driver: names on the outside, and on the side the camera behind them sees.
  const hoop = document.createElement("canvas");
  HOOP_ROWS.forEach(([at, tall], row) => {
    hoop.width = HOOP_HALF * 2;
    hoop.height = tall;
    const strip = hoop.getContext("2d")!;
    strip.fillStyle = DARK;
    strip.fillRect(0, 0, hoop.width, tall);
    strip.fillStyle = paint;
    for (const end of [0, 1]) strip.fillRect(end * (hoop.width - 285), 0, 285, tall);
    strip.fillStyle = "#f4f4f2";
    strip.textAlign = "center";
    strip.textBaseline = "middle";
    strip.font = `900 ${Math.round(tall * 0.62)}px ${FACE}`;
    const metre = hoop.width / HOOP_LONG;
    for (const [word, from] of row ? [["APEX", 0]] as const : [["GHOST LAPS", -0.32], ["GHOST LAPS", 0.32], [code, 0]] as const) {
      strip.fillText(word, hoop.width / 2 + from * metre, tall * 0.54);
    }
    ctx.drawImage(hoop, 0, 0, HOOP_HALF, tall, HOOP_MARGIN, at, HOOP_HALF, tall);
    ctx.drawImage(hoop, HOOP_HALF, 0, HOOP_HALF, tall, LONG - HOOP_HALF - HOOP_MARGIN, TALL + at, HOOP_HALF, tall);
  });
  ctx.fillStyle = paint;
  ctx.fillRect(RIM_AT, SWATCH_AT + 64, 128, 64);
  ctx.fillRect(...MIRROR_AT, ...MIRROR_SIZE);
  write("APEX", MIRROR_AT[0] + MIRROR_SIZE[0] / 2, MIRROR_AT[1] + MIRROR_SIZE[1] * 0.54, 26);
  ctx.fillStyle = "#9a7326";
  ctx.fillRect(RIM_AT, SWATCH_AT + 128, 128, 64);

  // Read from in front, looking back at the car.
  const topX = (z: number) => (FRONT - z) * SCALE;
  const topY = (left: number) => TOP_AT + (TOP_HALF + left) * SCALE;
  ctx.fillStyle = accent;
  ctx.fillRect(topX(2.34), topY(-0.2), 0.03 * SCALE, 0.4 * SCALE);
  write(number, topX(2.1), topY(0), 0.17 * SCALE, { turn: Math.PI / 2, wide: 0.2 * SCALE });
  write("APEX", topX(1.4), topY(0), 0.085 * SCALE, { turn: Math.PI / 2, wide: 0.26 * SCALE });
  for (const left of [0.47, -0.47]) {
    write("APEX", topX(0.1), topY(left), 0.1 * SCALE, { turn: Math.PI / 2, wide: 0.3 * SCALE });
  }

  for (const side of [1, -1]) {
    ctx.fillStyle = paint;
    ctx.beginPath();
    for (const [z, out] of [[2.48, 0.4], [2.48, 0.95], [2, 0.95], [2, 0.6]]) ctx.lineTo((WING_HALF + out * side) * WING_SCALE, LOW_AT + (FRONT - z) * WING_SCALE);
    ctx.fill();
  }
  const tall = Math.round(FLAP_TALL * FLAP_SCALE);
  for (let i = 0; i < 2; i += 1) {
    ctx.fillStyle = paint;
    ctx.fillRect(FLAP_AT, LOW_AT + i * tall, FLAP_HALF * 2 * FLAP_SCALE, tall);
    write("APEX  GHOST LAPS", FLAP_AT + FLAP_HALF * FLAP_SCALE, LOW_AT + (i + 0.52) * tall, 92, { wide: 0.9 * FLAP_SCALE });
  }

  // A dark wheel with a ring of the car's colour, still or turning.
  const middle = [RIM_AT + RIM_SIZE / 2, RIM_SIZE / 2] as const;
  ctx.fillStyle = "#1d1e20";
  ctx.fillRect(RIM_AT, 0, RIM_SIZE, RIM_SIZE);
  ctx.strokeStyle = "#08080a";
  ctx.lineWidth = 16;
  for (let k = 0; k < 5; k += 1) {
    const turn = (k / 5) * Math.PI * 2;
    ctx.beginPath();
    ctx.moveTo(middle[0] + Math.cos(turn) * 60, middle[1] + Math.sin(turn) * 60);
    ctx.lineTo(middle[0] + Math.cos(turn) * 165, middle[1] + Math.sin(turn) * 165);
    ctx.stroke();
  }
  ctx.strokeStyle = paint;
  ctx.lineWidth = 9;
  ctx.beginPath();
  ctx.arc(middle[0], middle[1], 192, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = "#1a1b1d";
  ctx.fillRect(RIM_AT, SPUN_AT, RIM_SIZE, 10);
  ctx.fillStyle = paint;
  ctx.fillRect(RIM_AT + (188 / 213) * RIM_SIZE, SPUN_AT, (9 / 213) * RIM_SIZE, 10);

  // Tyre wall: out from the rim runs across, round the tyre runs down.
  const [tx, ty] = TYRE_AT;
  ctx.fillStyle = "#000000";
  ctx.fillRect(tx, ty, TYRE_OUT, TYRE_ROUND);
  ctx.fillStyle = "#ffffff";
  for (let k = 0; k < 2; k += 1) {
    ctx.fillRect(tx + 215, ty + TYRE_ROUND * (0.04 + k * 0.5), 26, TYRE_ROUND * 0.18);
    ctx.save();
    ctx.translate(tx + 170, ty + TYRE_ROUND * (0.37 + k * 0.5));
    ctx.rotate(Math.PI / 2);
    write("APEX", 0, 0, 92, { wide: 190, fill: "#ffffff" });
    ctx.restore();
  }
  ctx.fillStyle = "#000000";
  ctx.fillRect(RIM_AT, SPUN_AT + 12, TYRE_OUT, 10);
  ctx.fillStyle = "#606060";
  ctx.fillRect(RIM_AT + 120, SPUN_AT + 12, 100, 10);
  return toTexture(canvas);
}
