/**
 * Everything written on a car, drawn on a canvas.
 *
 * One sheet per car, laid out as it is looked at: the left side, the right
 * side, the top, and the wings from ahead and behind. The words are this site's
 * own, and the number and three-letter name are the driver's.
 */

import { CanvasTexture, LinearMipmapLinearFilter, SRGBColorSpace } from "three";

/** Pixels per metre on the body, at full size. */
const SCALE = 340;
const WIDTH = 2048;
const HEIGHT = 1536;
const FRONT = 2.8;
const LONG = 5.4;
const TALL = 1.1;
const HALF = 0.75;
const WING_SCALE = 1100;
const TOP_AT = TALL * SCALE * 2;
const WING_AT = TOP_AT + HALF * 2 * SCALE;
const TYRE_AT = WING_AT + 170;


/** Look the sheet up from a point on the body. Matches the layout above. */
export const LIVERY_LOOKUP = /* glsl */ `
  uniform sampler2D uSheet;
  vec4 sheet(vec2 px) { return texture2D(uSheet, vec2(px.x / ${WIDTH}.0, 1.0 - px.y / ${HEIGHT}.0)); }
  /** \`facing\` is which way the panel looks: its left and right sides differ. */
  vec4 liverySide(vec3 p, float facing) {
    float along = facing > 0.0 ? ${FRONT.toFixed(2)} - p.z : p.z + ${(LONG - FRONT).toFixed(2)};
    return sheet(vec2(along, (facing > 0.0 ? ${TALL.toFixed(2)} : ${(TALL * 2).toFixed(2)}) - p.y) * ${SCALE}.0);
  }
  vec4 liveryTop(vec3 p) {
    return abs(p.x) > ${HALF.toFixed(2)} ? vec4(0.0)
      : sheet(vec2(${FRONT.toFixed(2)} - p.z, ${(TALL * 2 + HALF).toFixed(2)} + p.x) * ${SCALE}.0);
  }
  /** \`ahead\` is 1 seen from in front, -1 from behind. \`up\` runs 0 to 1. */
  vec4 liveryWing(float x, float up, float ahead) {
    return sheet(vec2((x * ahead + 0.55) * ${WING_SCALE}.0, ${WING_AT.toFixed(1)} + (1.0 - clamp(up, 0.02, 0.98)) * 150.0));
  }
  vec4 liveryTyre(float round, float out_) {
    return sheet(vec2(fract(round) * ${WIDTH}.0, ${TYRE_AT.toFixed(1)} + (1.0 - clamp(out_, 0.03, 0.97)) * 72.0));
  }
`;

export interface Lettering {
  number: string;
  code: string;
  /** Colour of the words on the paint. */
  ink: string;
}

const FACE = "'Arial Black', 'Helvetica Neue', Arial, system-ui, sans-serif";

export function liverySheet({ number, code, ink }: Lettering, size: number): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(WIDTH * size);
  canvas.height = Math.round(HEIGHT * size);
  const ctx = canvas.getContext("2d")!;
  ctx.scale(size, size);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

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

  for (const side of [1, -1] as const) {
    const x = (z: number) => (side === 1 ? FRONT - z : z + (LONG - FRONT)) * SCALE;
    const y = (up: number) => ((side === 1 ? TALL : TALL * 2) - up) * SCALE;
    // Leaning the way the car is going.
    const slant = side === 1 ? -0.18 : 0.18;
    write(number, x(-1.18), y(0.705), 0.2 * SCALE, { slant, fill: "#f4f4f2" });
    write("APEX", x(-0.14), y(0.475), 0.19 * SCALE, { slant, wide: 0.86 * SCALE });
    write(code, x(1.42), y(0.42), 0.1 * SCALE, { slant, wide: 0.3 * SCALE });
    write("GHOST LAPS", x(0.98), y(0.3), 0.045 * SCALE, { slant, wide: 0.3 * SCALE });
    write("APEX", x(2.37), y(0.17), 0.088 * SCALE, { slant, wide: 0.34 * SCALE, fill: "#f4f4f2" });
    write(code, x(-2.33), y(0.86), 0.12 * SCALE, { slant, wide: 0.34 * SCALE, fill: "#f4f4f2" });
    write("APEX", x(-2.34), y(0.66), 0.06 * SCALE, { slant, wide: 0.24 * SCALE, fill: "#f4f4f2" });
  }
  const topX = (z: number) => (FRONT - z) * SCALE;
  const topY = (left: number) => (TALL * 2 + HALF + left) * SCALE;
  // Read from in front, looking back at the car.
  write(number, topX(2.02), topY(0), 0.17 * SCALE, { turn: Math.PI / 2, wide: 0.2 * SCALE });
  write("APEX", topX(1.36), topY(0), 0.085 * SCALE, { turn: Math.PI / 2, wide: 0.26 * SCALE });
  for (const left of [0.47, -0.47]) {
    write("APEX", topX(-0.02), topY(left), 0.1 * SCALE, { turn: Math.PI / 2, wide: 0.3 * SCALE });
  }
  write("APEX  GHOST LAPS", 0.55 * WING_SCALE, WING_AT + 80, 96, { wide: 0.96 * WING_SCALE, fill: "#f4f4f2" });

  for (let k = 0; k < 2; k += 1) {
    write("APEX", WIDTH * (0.25 + k * 0.5), TYRE_AT + 38, 62, { wide: 330, fill: "#d9d9d4" });
  }

  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 8;
  texture.minFilter = LinearMipmapLinearFilter;
  return texture;
}

