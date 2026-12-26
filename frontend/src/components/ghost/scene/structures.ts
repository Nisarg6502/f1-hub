/** What people have built: stands, buildings, roofs, bridges and fences. */

import { DoubleSide, MeshStandardMaterial, type IUniform, type Texture } from "three";

import art from "@/lib/ghost/art.json";
import { dress } from "./air";
import { DIM, GRIT, type WorldUniforms } from "./materials";
import { BIT } from "./overhead";
import { SKIN, skin } from "./skins";
import { PART } from "./stands";
import { TOP, WALL } from "./town";
import { BOARD_COLUMNS, BOARD_ROWS } from "./textures";

const is = (part: number) => `(gPart > ${(part - 0.5).toFixed(1)} && gPart < ${(part + 0.5).toFixed(1)})`;
const PARTS = "attribute vec2 aPart; attribute vec3 aTint; flat varying vec2 vPart; flat varying vec3 vTint; varying vec2 vFace; varying vec3 vOut;";
const PARTS_MAIN = "vPart = aPart; vTint = aTint; vFace = uv; vOut = normal;";
const PARTS_HEAD = "flat varying vec2 vPart; flat varying vec3 vTint; varying vec2 vFace; varying vec3 vOut; vec2 gSlope; float gRough; float gMetal;";
/** Tilt a wall by a slope along it and down it. */
const LEAN = /* glsl */ `
  {
    vec3 out_ = normalize(vOut + 1e-5);
    vec3 along = normalize(cross(abs(out_.y) > 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0), out_));
    vec3 down = cross(along, out_);
    normal = normalize(normal + (viewMatrix * vec4(along * gSlope.x + down * gSlope.y, 0.0)).xyz * (gl_FrontFacing ? 1.0 : -1.0));
  }
`;

export function standMaterial(uniforms: WorldUniforms, seats: readonly string[]): MeshStandardMaterial {
  const colours = seats.map((c) => `vec3(${[1, 3, 5].map((k) => ((parseInt(c.slice(k, k + 2), 16) / 255) ** 2.2).toFixed(4)).join(", ")})`);
  return dress(new MeshStandardMaterial({ side: DoubleSide }), uniforms, {
    key: `stand-${seats.join("")}`,
    glint: 0.3,
    vertexHead: PARTS,
    vertexMain: PARTS_MAIN,
    head: `${GRIT}\n${SKIN}\n${PARTS_HEAD}\nconst vec3 SEATS[${colours.length}] = vec3[](${colours.join(", ")});`,
    colour: /* glsl */ `
      {
        float gPart = vPart.x;
        vec2 p = vec2(vFace.x, -vFace.y), dx = dFdx(p), dy = dFdy(p);
        float slow = texture2D(uGrit, vec2(vFace.x / 9.0, vFace.y / 40.0) + vPart.y).g;
        gMetal = 0.0;
        if (${is(PART.seat)}) {
          // Plastic tip-ups with a gap between them, in blocks of a colour.
          float block = floor(vFace.x / 13.0);
          float at = fract(vFace.x / 0.52);
          float px = fwidth(vFace.x) / 0.52;
          float seat = mix(smoothstep(0.06, 0.12, at) * (1.0 - smoothstep(0.88, 0.94, at)), 0.8, clamp(px * 1.5, 0.0, 1.0));
          int which = int(floor(fract(vPart.y * 7.3 + step(0.7, gHash(vec2(block, vPart.y * 9.0))) * 0.4) * ${colours.length}.0));
          diffuseColor.rgb = SEATS[which] * (0.55 + 0.6 * seat) * (0.82 + 0.3 * slow);
          gSlope = vec2(0.0); gRough = 0.42;
        } else if (${is(PART.cladding)} || ${is(PART.roof)}) {
          Skin s = ${skin("sheet", "p", "dx", "dy", { flat: true, scale: 1.3 })};
          vec3 paint = mix(vec3(0.42, 0.43, 0.44), vec3(0.62, 0.62, 0.60), fract(vPart.y * 5.7));
          diffuseColor.rgb = s.tint * paint * (0.72 + 0.5 * slow);
          gSlope = s.slope; gRough = 0.48; gMetal = 0.25;
        } else if (${is(PART.steel)}) {
          diffuseColor.rgb = vec3(0.30, 0.31, 0.32) * (0.7 + 0.5 * slow);
          gSlope = vec2(0.0); gRough = 0.46; gMetal = 0.55;
        } else {
          Skin s = ${skin("concrete", "p", "dx", "dy", { flat: true })};
          diffuseColor.rgb = s.tint * vec3(0.33, 0.322, 0.305) * (0.66 + 0.55 * slow) * (${is(PART.tread)} ? 0.62 : 1.0);
          gSlope = s.slope; gRough = s.rough;
        }
        // From below or inside it is the dark underneath of something.
        if (!gl_FrontFacing && !${is(PART.steel)} && !${is(PART.roof)}) diffuseColor.rgb *= 0.35;
      }`,
    rough: "roughnessFactor = mix(gRough, gRough * 0.5, uWet * step(0.5, vOut.y)); metalnessFactor = gMetal;",
    normal: LEAN,
    shade: "reflectedLight.indirectDiffuse += diffuseColor.rgb * LAMP_TINT * uLit * 0.30 * RECIPROCAL_PI;",
    out: DIM,
  });
}

/** Building fronts: photographs, or plaster with shutters and balconies, or sheds. */
export function townMaterial(
  uniforms: WorldUniforms, sky: Texture, boards: Texture, look: { southern: boolean; neon: number; fronts?: readonly string[] },
): MeshStandardMaterial {
  const { southern, neon } = look;
  const riviera = Boolean(look.fronts);
  const sizes = art.fronts.map(({ across, up }) => `vec2(${across.toFixed(1)}, ${up.toFixed(1)})`).join(", ");
  return dress(new MeshStandardMaterial({ side: DoubleSide }), { ...uniforms, uSky: { value: sky } as IUniform<Texture>, uNeon: { value: neon }, uBoards: { value: boards } }, {
    key: `town-${southern}-${riviera}`,
    glint: 0.4,
    vertexHead: PARTS,
    vertexMain: PARTS_MAIN,
    // flat: an interpolated seed differs in its last bits from pixel to pixel, and
    // hashing it turns every window into static.
    head: /* glsl */ `
      ${GRIT}
      ${SKIN}
      ${PARTS_HEAD}
      uniform sampler2DArray uFrontC;
      uniform sampler2DArray uFrontN;
      uniform sampler2D uSky;
      uniform float uNeon;
      uniform sampler2D uBoards;
      vec3 hue(float h) { return clamp(abs(fract(h + vec3(0.0, 0.667, 0.333)) * 6.0 - 3.0) - 1.0, 0.0, 1.0); }
      const vec2 FRONT_SIZE[${art.fronts.length}] = vec2[](${sizes});
      float gPane;
      vec3 gInside;
      float boxOf(vec2 p, vec2 lo, vec2 hi, vec2 px) {
        vec2 a = smoothstep(lo - px, lo + px, p) * (1.0 - smoothstep(hi - px, hi + px, p));
        return a.x * a.y;
      }`,
    colour: /* glsl */ `
      {
        float gPart = vPart.x, seed = fract(vPart.y), height = floor(vPart.y);
        vec2 p = vec2(vFace.x, -vFace.y), dx = dFdx(p), dy = dFdy(p);
        float slow = texture2D(uGrit, vFace / 19.0 + seed).g;
        float runs = texture2D(uGrit, vec2(vFace.x / 4.1, vFace.y / 53.0) + seed).r;
        gPane = 0.0; gInside = vec3(0.0); gMetal = 0.0; gSlope = vec2(0.0); gRough = 0.85;
        vec2 room = vec2(1.0); vec2 cell = vec2(0.0);
        float detail = 1.0;
        vec3 col;
        if (gPart > 0.5 && gPart < 5.5) {
          int which = int(gPart + 0.5) - 1;
          vec2 size = FRONT_SIZE[which];
          vec3 at = vec3(vFace.x / size.x + floor(seed * 7.0) / 7.0, -vFace.y / size.y, float(which));
          vec4 photo = textureGrad(uFrontC, at, dFdx(at.xy), dFdy(at.xy));
          vec3 more = textureGrad(uFrontN, at, dFdx(at.xy), dFdy(at.xy)).rgb;
          col = photo.rgb * mix(vec3(0.85), vec3(1.15, 1.1, 1.02), fract(seed * 31.0)) * (0.75 + 0.4 * slow);
          gSlope = vec2(more.x - 0.502, 0.502 - more.y) * 1.6;
          gRough = clamp(photo.a, 0.12, 1.0);
          gPane = more.b;
          cell = floor(vec2(at.x, -at.y) * (which == 3 ? vec2(14.0, 8.0) : which == 4 ? vec2(14.0, 10.0) : vec2(6.0, 6.0)));
          detail = 1.0 - smoothstep(0.25, 1.2, length(fwidth(vFace)));
        } else if (${is(WALL.sheet)} || ${is(WALL.pit)}) {
          Skin s = ${skin("sheet", "p", "dx", "dy", { flat: true, scale: 1.2 })};
          float tone = fract(seed * 17.0);
          vec3 paint = tone < 0.4 ? vec3(0.52, 0.53, 0.53) : tone < 0.62 ? vec3(0.30, 0.34, 0.37) : tone < 0.90 ? vec3(0.60, 0.58, 0.53) : vec3(0.20, 0.27, 0.34);
          col = s.tint * paint * (0.68 + 0.4 * slow + 0.2 * runs);
          gSlope = s.slope * 0.9; gRough = 0.5; gMetal = 0.2;
          vec2 px = max(fwidth(vFace), 1e-4);
          if (${is(WALL.pit)}) {
            // Garages below, a band of glass on every floor above.
            col = vec3(0.62, 0.62, 0.61) * (0.8 + 0.3 * slow); gSlope = vec2(0.0); gMetal = 0.0; gRough = 0.4;
            vec2 bay = vec2(mod(vFace.x, 6.0), vFace.y);
            float door = boxOf(bay, vec2(0.35, 0.0), vec2(5.65, 3.7), px);
            col = mix(col, vec3(0.035, 0.036, 0.040), door);
            float floor_ = mod(vFace.y - 4.6, 3.9);
            float glass = step(4.6, vFace.y) * boxOf(vec2(mod(vFace.x, 3.0), floor_), vec2(0.06, 0.5), vec2(2.94, 3.3), px);
            gPane = glass; room = vec2(3.0, 3.9); cell = floor(vec2(vFace.x / 3.0, (vFace.y - 4.6) / 3.9));
            col = mix(col, vec3(0.03, 0.04, 0.045), glass); gRough = mix(gRough, 0.1, glass);
            gInside = vec3(1.0, 0.95, 0.86) * door * 0.5 * smoothstep(2.0, 3.6, vFace.y);
          } else {
            // Roller doors along a long side, and a coloured band under the eaves.
            float bay = mod(vFace.x + seed * 11.0, 11.0);
            float door = boxOf(vec2(bay, vFace.y), vec2(3.0, 0.0), vec2(7.2, 4.0), px) * step(0.45, gHash(vec2(floor((vFace.x + seed * 11.0) / 11.0), seed)));
            col = mix(col, vec3(0.24, 0.25, 0.26) * (0.7 + 0.3 * step(0.5, fract(vFace.y * 3.2))), door);
          }
        } else if (${is(WALL.canvas)}) {
          col = vec3(0.70, 0.70, 0.68) * (0.8 + 0.3 * slow); gRough = 0.7;
        } else if (${is(WALL.rail)}) {
          // The front of a balcony: iron bars, a white parapet, or glass.
          float sort = fract(seed * 47.0);
          float px = max(fwidth(vFace.x), 1e-4), far_ = smoothstep(0.03, 0.09, px);
          if (sort < 0.5) {
            float bar = max(1.0 - smoothstep(0.012, 0.012 + px, abs(fract(vFace.x / 0.13) - 0.5) * 0.13), step(0.93, vFace.y));
            if (mix(bar, gHash(floor(gl_FragCoord.xy)) * 0.9, far_) < 0.5) discard;
            col = sort < 0.25 ? vec3(0.03) : vec3(0.60); gRough = 0.5; gMetal = 0.3;
          } else if (sort < 0.82) {
            col = max(vTint, vec3(0.5)) * vec3(0.96, 0.93, 0.88) * (0.82 + 0.25 * slow); gRough = 0.85;
            col *= 1.0 - 0.35 * step(0.18, vFace.y) * step(vFace.y, 0.8) * step(0.35, fract(vFace.x / 0.32)) * step(0.66, sort) * (1.0 - far_);
          } else {
            col = mix(vec3(0.10, 0.13, 0.14), vec3(0.6), step(0.95, vFace.y)); gRough = 0.08; gPane = 0.8;
          }
        } else if (${is(WALL.plain)} || ${is(WALL.slab)}) {
          Skin s = ${skin("plaster", "p", "dx", "dy")};
          col = s.tint * (vTint.r > 0.0 ? vTint : vec3(0.5, 0.48, 0.44)) * (0.74 + 0.36 * slow) * (0.86 + 0.24 * runs);
          gSlope = s.slope * 0.5; gRough = 0.88;
        } else {
          // Rendered walls with real windows in them: a reveal, a sill, shutters
          // where the sun is hot, and a balcony on some of the floors.
          bool block = ${is(WALL.block)};
          Skin s = ${skin("plaster", "p", "dx", "dy")};
          float tone = fract(seed * 13.7);
          vec3 render = ${southern
            ? "tone < 0.30 ? vec3(0.62, 0.50, 0.34) : tone < 0.52 ? vec3(0.66, 0.60, 0.50) : tone < 0.70 ? vec3(0.60, 0.40, 0.28) : tone < 0.86 ? vec3(0.68, 0.66, 0.62) : vec3(0.58, 0.46, 0.40)"
            : "tone < 0.40 ? vec3(0.56, 0.54, 0.50) : tone < 0.66 ? vec3(0.62, 0.58, 0.48) : tone < 0.86 ? vec3(0.42, 0.41, 0.40) : vec3(0.50, 0.40, 0.33)"};
          if (block) render = mix(render, vec3(0.40, 0.385, 0.36), 0.6);
          if (vTint.r > 0.0) render = vTint;
          bool belle = ${is(WALL.belle)}, decks = ${is(WALL.decks)};
          col = s.tint * render * (0.70 + 0.38 * slow) * (0.82 + 0.3 * runs);
          gSlope = s.slope * 0.8; gRough = 0.9;
          vec2 size = belle ? vec2(3.5, 4.0) : decks ? vec2(1.7, 3.15) : vec2(2.7 + 1.3 * fract(seed * 5.1), 3.15);
          room = size;
          vec2 g = vec2(vFace.x, vFace.y - 0.4);
          cell = floor(g / size);
          vec2 f = g - cell * size;
          vec2 px = max(fwidth(g), 1e-4);
          detail = 1.0 - smoothstep(0.18, 0.9, max(px.x, px.y));
          float shop = step(cell.y, 0.5) * step(0.5, fract(seed * 3.3)) * (belle || decks ? 0.0 : 1.0);
          vec2 lo = mix(vec2(size.x * 0.5 - 0.62, 0.75), vec2(0.3, 0.1), shop), hi = mix(vec2(size.x * 0.5 + 0.62, 2.55), vec2(size.x - 0.3, 2.7), shop);
          ${riviera ? "if (!block && shop < 0.5) lo.y = 0.10;" : ""}
          float arch = 0.0;
          if (belle) {
            // An arcade at the bottom, tall windows with a moulding above.
            bool low_ = cell.y < 0.5;
            lo = low_ ? vec2(0.62, 0.05) : vec2(1.08, 0.62); hi = low_ ? vec2(2.88, 3.25) : vec2(2.42, 3.25);
            float r = (hi.x - lo.x) * 0.5;
            vec2 round_ = vec2(f.x - 1.75, max(f.y - (hi.y - r), 0.0));
            arch = low_ || cell.y > 1.5 && fract(seed * 13.0) > 0.5 ? step(r, length(round_)) * step(hi.y - r, f.y) : 0.0;
          } else if (decks) { lo = vec2(0.05, 0.12); hi = vec2(1.65, 2.62); }
          bool balcony = !block && !belle && !decks && fract(seed * 23.0) > 0.35 && shop < 0.5 && gHash(vec2(cell.x, seed * 40.0)) > 0.35;
          if (balcony) lo.y = 0.12;
          float upright = 1.0 - step(0.5, abs(vOut.y));
          float inside = step(0.0, cell.y) * upright;
          float pane = boxOf(f, lo, hi, px) * inside * (1.0 - arch);
          float frame = boxOf(f, lo - 0.10, hi + 0.10, px) * inside - pane;
          col = mix(col, vec3(0.62, 0.61, 0.58), frame * 0.7 * detail);
          if (belle) {
            vec3 stone = render * 1.12 * (0.86 + 0.22 * slow);
            // Pilasters, a cornice at every floor, a ledge over each window, balusters under it.
            float edge = min(f.x, size.x - f.x);
            float relief = max(max((1.0 - smoothstep(0.24, 0.24 + px.x, edge)), smoothstep(3.72, 3.72 + px.y, f.y)), boxOf(f, vec2(0.86, 3.34), vec2(2.64, 3.56), px)) * upright;
            col = mix(col, stone, relief * (1.0 - pane));
            float below = max(boxOf(f, vec2(0.86, 3.20), vec2(2.64, 3.34), px), smoothstep(3.60, 3.62, f.y) * (1.0 - smoothstep(3.70, 3.72, f.y))) * upright;
            col *= 1.0 - 0.45 * below * detail;
            float bal = boxOf(f, vec2(0.86, 0.06), vec2(2.64, 0.58), px) * step(0.5, cell.y) * upright;
            col = mix(col, stone * mix(0.55 + 0.6 * step(0.42, abs(fract(f.x * 5.0) - 0.5) * 2.0), 0.9, 1.0 - detail), bal * 0.9);
            // Cut stone at street level.
            col *= 1.0 - 0.30 * detail * step(cell.y, 0.5) * step(0.0, cell.y) * (1.0 - pane) * (1.0 - smoothstep(0.03, 0.05 + px.y, fract(f.y / 0.52) * 0.52));
          }
          // The top of the opening is in its own shadow.
          float shade = smoothstep(hi.y - 0.45, hi.y - 0.05, f.y) * pane;
          ${southern ? /* glsl */ `
          float shut = max(boxOf(f, vec2(lo.x - 0.62, lo.y), vec2(lo.x - 0.08, hi.y), px), boxOf(f, vec2(hi.x + 0.08, lo.y), vec2(hi.x + 0.62, hi.y), px)) * inside * (1.0 - shop) * step(0.35, fract(seed * 41.0)) * (belle || decks ? 0.0 : 1.0);
          vec3 shutter = fract(seed * 19.0) < 0.5 ? vec3(0.10, 0.20, 0.17) : fract(seed * 19.0) < 0.8 ? vec3(0.30, 0.34, 0.36) : vec3(0.26, 0.14, 0.09);
          col = mix(col, shutter * (0.75 + 0.35 * step(0.5, fract(f.y * 9.0))), shut * mix(0.8, 1.0, detail));` : ""}
          vec3 glass = mix(vec3(0.020, 0.025, 0.030), vec3(0.30, 0.28, 0.25), step(0.66, gHash(cell + seed * 29.0)) * 0.6) * (1.0 - 0.7 * shade);
          glass = mix(glass, vec3(0.55), (1.0 - smoothstep(0.02, 0.05, abs(f.x - size.x * 0.5))) * detail * 0.5);
          col = mix(col, glass, pane);
          gPane = pane * (1.0 - 0.6 * shade); gRough = mix(gRough, 0.12, pane);
          if (balcony) {
            // Slab, rail, and the shadow they throw on the wall below.
            ${riviera ? "float painted = 1.0 - detail;" : "const float painted = 1.0;"}
            float slab = painted * boxOf(f, vec2(size.x * 0.5 - 1.15, -0.05), vec2(size.x * 0.5 + 1.15, 0.14), px) * inside;
            float rail = painted * boxOf(f, vec2(size.x * 0.5 - 1.15, 0.14), vec2(size.x * 0.5 + 1.15, 1.10), px) * inside;
            float bars = mix(step(0.55, fract(f.x * 8.0)), 0.45, 1.0 - detail);
            col = mix(col, vec3(0.045), rail * bars * 0.85);
            gPane *= 1.0 - rail * bars * 0.85;
            col = mix(col, vec3(0.60, 0.58, 0.54), slab);
            float under = painted * boxOf(f, vec2(size.x * 0.5 - 1.15, size.y - 0.75), vec2(size.x * 0.5 + 1.15, size.y - 0.02), px) * inside;
            col *= 1.0 - 0.42 * under * uDay;
          }
          // A string course at each floor, and dirt where the street splashes up.
          col *= 1.0 - 0.18 * detail * (1.0 - smoothstep(0.03, 0.06 + px.y, f.y)) * (1.0 - pane);
          if (shop > 0.5) gInside = vec3(1.0, 0.86, 0.66) * pane * 0.9;
        }
        col *= mix(0.62, 1.0, smoothstep(0.0, 2.6, vFace.y));
        diffuseColor.rgb = col;

        // After dark some rooms are lit, most are not, and no two alike.
        float roll = gHash(cell + seed * vec2(917.0, 373.0));
        float share = mix(0.16, 0.50, fract(seed * 7.3)) + 0.12 * uNeon;
        float level = 0.12 + 0.88 * gPow(gHash(cell * 1.7 + seed * 51.0), 2.0);
        vec3 warm = mix(vec3(1.0, 0.62, 0.30), vec3(1.0, 0.86, 0.68), gHash(cell + 4.0));
        warm = mix(warm, vec3(0.74, 0.87, 1.0), step(0.72, fract(seed * 99.0)));
        float on = mix(share * 0.55, step(1.0 - share, roll) * level, detail);
        gInside = (gInside + warm * gPane * on * 1.35) * (1.0 - uDay * 0.96);
        if (uNeon > 0.0 && uLit > 0.0 && abs(vOut.y) < 0.5) {
          // Towers wear their lights on the outside: a crown, lines up the corners
          // of the floors, and here and there a wall that is one big screen.
          vec3 tint = mix(hue(fract(seed * 5.9)), vec3(1.0, 0.86, 0.66), step(0.5, fract(seed * 43.0)));
          float px = max(fwidth(vFace.y), 0.01);
          float crown = smoothstep(height - 1.5 - px, height - 1.5, vFace.y) * step(0.30, fract(seed * 61.0)) * step(9.0, height);
          float ribs = smoothstep(0.86, 0.94, cos(vFace.x * 0.7854)) * step(14.0, height) * step(0.62, fract(seed * 83.0));
          // Lamps in the ground, throwing colour up the wall in fans.
          float fan = abs(fract(vFace.x / 7.0) - 0.5) * 7.0;
          float wash = exp(-vFace.y / 9.0) * exp(-gPow(fan / (0.35 + vFace.y * 0.32), 2.0)) * step(0.45, fract(seed * 37.0)) * 0.42 * step(0.0, vFace.y);
          vec3 out_ = tint * (crown * 2.6 + ribs * 0.75 + wash) ;
          float wide = 26.0;
          float panel = step(16.0, height) * step(0.70, gHash(vec2(floor(vFace.x / wide), seed * 90.0))) * boxOf(vec2(mod(vFace.x, wide), vFace.y / height), vec2(3.0, 0.30), vec2(23.0, 0.82), vec2(px, px / height));
          if (panel > 0.0) {
            // Half of them are running words, the rest slow washes of two colours.
            vec3 one = hue(seed * 3.0), two = hue(seed * 3.0 + 0.18 + 0.2 * fract(seed * 11.0));
            float drift = texture2D(uGrit, vFace / 130.0 + seed * 9.0 + uTime * vec2(0.004, 0.006)).g;
            float sweep = 0.5 + 0.5 * sin(vFace.y * 0.16 + vFace.x * 0.07 - uTime * 0.8 + drift * 7.0);
            vec3 show = mix(one, two, sweep) * (0.35 + 0.75 * smoothstep(0.35, 0.65, drift));
            float line_ = floor(vFace.y / 3.4);
            vec2 run = vec2(vFace.x / 27.0 + uTime * (0.03 + 0.03 * gHash(vec2(line_, seed))) * (mod(line_, 2.0) * 2.0 - 1.0), fract(vFace.y / 3.4));
            float pick = floor(gHash(vec2(line_, seed * 7.0)) * ${(BOARD_COLUMNS * BOARD_ROWS).toFixed(1)});
            vec2 sign_ = vec2((mod(pick, ${BOARD_COLUMNS}.0) + fract(run.x)) / ${BOARD_COLUMNS}.0, 1.0 - (floor(pick / ${BOARD_COLUMNS}.0) + 1.0 - run.y) / ${BOARD_ROWS}.0);
            vec2 far_ = vec2(px / 27.0 / ${BOARD_COLUMNS}.0, px / 3.4 / ${BOARD_ROWS}.0);
            vec3 words = textureGrad(uBoards, sign_, vec2(far_.x, 0.0), vec2(0.0, far_.y)).rgb;
            show = mix(show, words * 1.15, step(0.5, fract(seed * 53.0)));
            float bars = 1.0;
            float dots = mix(step(0.2, fract(vFace.x * 4.0)) * step(0.2, fract(vFace.y * 4.0)), 0.64, smoothstep(0.05, 0.25, px));
            out_ = mix(out_, show * bars * dots * 2.3, panel);
            gPane *= 1.0 - panel;
            gInside *= 1.0 - panel;
          }
          gInside += out_ * uNeon * uLit;
        }
      }`,
    rough: "roughnessFactor = mix(clamp(gRough, 0.08, 1.0), gRough * 0.7, uWet); metalnessFactor = gMetal;",
    normal: LEAN,
    emissive: "totalEmissiveRadiance += gInside;",
    shade: /* glsl */ `
      {
        // Glass gives back the sky it faces, a little wavy.
        vec3 view = normalize(vWorld - cameraPosition);
        vec3 out_ = normalize(vOut + 1e-5);
        out_ *= sign(-dot(view, out_) + 1e-5);
        vec3 away = reflect(view, normalize(out_ + (gHash(floor(vFace / 2.4)) - 0.5) * 0.02));
        away.y = abs(away.y);
        vec2 uv = vec2(atan(away.z, away.x) * 0.15915494 + 0.5, asin(clamp(away.y, -1.0, 1.0)) * 0.31830989 + 0.5);
        float glint = 0.08 + 0.80 * gPow(1.0 - abs(dot(view, out_)), 3.0);
        reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, textureLod(uSky, uv, 3.0).rgb * glint, gPane);
        // The street lights the bottom of a wall, and less sky reaches it.
        reflectedLight.indirectDiffuse *= mix(0.55, 1.0, smoothstep(0.0, 9.0, vFace.y));
        reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(1.0, 0.72, 0.45) * (1.0 - uDay) * 0.16 * exp(-max(vFace.y, 0.0) / 9.0);
      }`,
    out: DIM,
    lamps: false,
  });
}

export function roofMaterial(uniforms: WorldUniforms): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ side: DoubleSide }), uniforms, {
    key: "roof",
    glint: 0.3,
    vertexHead: PARTS,
    vertexMain: PARTS_MAIN,
    head: `${GRIT}\n${SKIN}\n${PARTS_HEAD}`,
    colour: /* glsl */ `
      {
        float gPart = vPart.x, seed = fract(vPart.y);
        vec2 p = vec2(vFace.x, -vFace.y), dx = dFdx(p), dy = dFdy(p);
        float slow = texture2D(uGrit, vWorld.xz / 23.0 + seed).g;
        gMetal = 0.0;
        Skin s;
        if (${is(TOP.tiles)}) {
          s = ${skin("tiles", "p", "dx", "dy")};
          diffuseColor.rgb = s.tint * (vTint.r > 0.0 ? vTint * 1.1 : mix(vec3(0.30, 0.125, 0.060), vec3(0.40, 0.20, 0.11), fract(seed * 9.0))) * (0.72 + 0.45 * slow);
        } else if (${is(TOP.slate)}) {
          s = ${skin("tiles", "p", "dx", "dy", { scale: 0.8 })};
          diffuseColor.rgb = vec3(dot(s.tint, vec3(0.33))) * (vTint.r > 0.0 ? vTint : vec3(0.115, 0.118, 0.125)) * (0.72 + 0.45 * slow);
        } else if (${is(TOP.sheet)} || ${is(TOP.plant)}) {
          s = ${skin("sheet", "p", "dx", "dy", { flat: true, scale: 1.3 })};
          diffuseColor.rgb = s.tint * mix(vec3(0.30, 0.31, 0.32), vec3(0.50, 0.50, 0.48), fract(seed * 7.0)) * (0.65 + 0.55 * slow) * (${is(TOP.plant)} ? 0.62 : 1.0);
          gMetal = 0.2;
        } else if (${is(TOP.canvas)} || ${is(TOP.dome)}) {
          s = ${skin("plaster", "p", "dx", "dy")};
          diffuseColor.rgb = (vTint.r > 0.0 ? vTint : vec3(0.68, 0.68, 0.66)) * (0.78 + 0.3 * slow);
        } else {
          // Felt and gravel, with puddle stains.
          s = ${skin("gravel", "p", "dx", "dy", { scale: 1.4 })};
          vec3 felt = vTint.r > 0.0 ? vTint * mix(0.75, 1.15, fract(seed * 11.0)) : mix(vec3(0.20, 0.195, 0.185), vec3(0.36, 0.35, 0.33), fract(seed * 11.0));
          diffuseColor.rgb = mix(vec3(1.0), s.tint, 0.5) * felt * (0.62 + 0.62 * slow) * (1.0 - 0.25 * smoothstep(0.56, 0.66, texture2D(uGrit, vWorld.xz / 41.0).g));
        }
        gSlope = s.slope; gRough = max(s.rough, 0.5);
      }`,
    rough: "roughnessFactor = mix(gRough, 0.28, uWet); metalnessFactor = gMetal;",
    normal: "normal = abs(vOut.y) > 0.5 ? tilt(normal, gSlope * 0.8) : normal;",
    out: DIM,
    lamps: false,
  });
}

/** Bridges, tunnels, far fences, big wheels: whatever is not a stand or a building. */
export function bitMaterial(uniforms: WorldUniforms, boards: Texture, tunnel: boolean): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ side: DoubleSide, alphaTest: 0.3 }), { ...uniforms, uBoards: { value: boards } }, {
    key: `bit-${tunnel}`,
    glint: 0.4,
    vertexHead: PARTS,
    vertexMain: PARTS_MAIN,
    head: /* glsl */ `
      ${GRIT}
      ${SKIN}
      ${PARTS_HEAD}
      uniform sampler2D uBoards;
      float gGlow;
      float gFlag;
      float strands(float d, float every, float w) {
        float px = max(fwidth(d), 1e-5);
        float near = abs(fract(d / every + 0.5) - 0.5) * every;
        return mix((1.0 - smoothstep(w * 0.5, w * 0.5 + px, near)) * min(1.0, w / px), w / every, smoothstep(every * 0.3, every * 0.9, px));
      }`,
    colour: /* glsl */ `
      {
        float gPart = vPart.x, seed = vPart.y;
        vec2 p = vec2(vFace.x, -vFace.y), dx = dFdx(p), dy = dFdy(p);
        float slow = texture2D(uGrit, vec2(vFace.x / 11.0, vFace.y / 30.0) + seed).g;
        gSlope = vec2(0.0); gMetal = 0.0; gRough = 0.8; gGlow = 0.0; gFlag = 0.0;
        if (${is(BIT.concrete)}) {
          Skin s = ${skin("concrete", "p", "dx", "dy")};
          diffuseColor.rgb = s.tint * vec3(0.36, 0.35, 0.33) * (0.62 + 0.62 * slow);
          gSlope = s.slope; gRough = s.rough;
          ${tunnel ? /* glsl */ `
          // White tiles to shoulder height, soot above.
          float tiled = step(vFace.y, 2.6) * step(-0.2, vFace.y) * step(0.45, seed) * step(seed, 0.55);
          vec2 t = fract(vFace / vec2(0.6, 0.3));
          float grout = mix(smoothstep(0.02, 0.06, min(t.x, t.y)), 0.94, smoothstep(0.1, 0.4, fwidth(vFace.x)));
          diffuseColor.rgb = mix(diffuseColor.rgb * 0.75, vec3(0.62, 0.61, 0.57) * grout * (0.75 + 0.35 * slow), tiled);
          gRough = mix(gRough, 0.22, tiled);` : ""}
        } else if (${is(BIT.banner)}) {
          float each = 8.0, at = vFace.x / each;
          float pick = floor(gHash(vec2(floor(at), seed + 5.0)) * ${(BOARD_COLUMNS * BOARD_ROWS).toFixed(1)});
          vec2 cell = vec2(mod(pick, ${BOARD_COLUMNS}.0), floor(pick / ${BOARD_COLUMNS}.0));
          vec2 uv = vec2((cell.x + fract(at)) / ${BOARD_COLUMNS}.0, 1.0 - (cell.y + 1.0 - vFace.y) / ${BOARD_ROWS}.0);
          vec2 step_ = vec2(1.0 / ${BOARD_COLUMNS}.0 / each, 1.0 / ${BOARD_ROWS}.0);
          diffuseColor.rgb = textureGrad(uBoards, uv, dFdx(vFace) * step_, dFdy(vFace) * step_).rgb * 0.85;
          gRough = 0.5; gGlow = 0.5;
        } else if (${is(BIT.lamp)}) {
          diffuseColor.rgb = vec3(0.75);
          gGlow = ${tunnel ? "22.0" : "7.0"};
        } else if (${is(BIT.fence)}) {
          float post = strands(vFace.x, 3.0, 0.07);
          float mesh = max(strands(vFace.x + vFace.y, 0.09, 0.007), strands(vFace.x - vFace.y, 0.09, 0.007));
          diffuseColor = vec4(vec3(0.22, 0.24, 0.23), max(post, max(mesh, strands(vFace.y - 2.18, 40.0, 0.05))) * 1.6);
          gMetal = 0.4; gRough = 0.5;
        } else if (${is(BIT.hedge)}) {
          Skin s = ${skin("lawn", "p", "dx", "dy", { scale: 1.6 })};
          float clump = texture2D(uGrit, vFace / 2.1 + seed).g;
          diffuseColor.rgb = s.tint * vec3(0.060, 0.092, 0.030) * (0.35 + 1.3 * clump);
          gSlope = s.slope * 2.0; gRough = 0.95;
        } else if (${is(BIT.rail)}) {
          float rib = cos(fract(vFace.y / 0.3) * 12.566);
          diffuseColor.rgb = vec3(0.42, 0.43, 0.44) * (0.7 + 0.4 * slow);
          gSlope = vec2(0.0, rib * 0.6); gMetal = 0.6; gRough = 0.42;
        } else if (${is(BIT.flag)}) {
          // A marshal's light panel: a grid of green lamps, for a clear track.
          vec2 dot_ = fract(vFace * 14.0) - 0.5;
          float seen = 1.0 - smoothstep(0.2, 0.7, fwidth(vFace.x) * 14.0);
          diffuseColor.rgb = vec3(0.02);
          gGlow = 0.02;
          gFlag = mix(0.42, 1.0 - smoothstep(0.22, 0.42, length(dot_)), seen);
        } else if (${is(BIT.white)}) {
          diffuseColor.rgb = vec3(0.66, 0.66, 0.65); gRough = 0.4; gMetal = 0.1;
        } else {
          diffuseColor.rgb = vec3(0.32, 0.33, 0.34) * (0.75 + 0.4 * slow); gMetal = 0.5; gRough = 0.45;
        }
      }`,
    rough: "roughnessFactor = mix(gRough, gRough * 0.6, uWet); metalnessFactor = gMetal;",
    normal: LEAN,
    emissive: tunnel
      ? "totalEmissiveRadiance += vec3(1.0, 0.80, 0.52) * gGlow;"
      : "totalEmissiveRadiance += (gGlow > 1.0 ? 0.55 + 0.45 * cos(6.28318 * (vec3(0.0, 0.33, 0.67) + vPart.y + uTime * 0.05)) : diffuseColor.rgb) * gGlow * uLit + vec3(0.02, 1.0, 0.16) * gFlag * mix(2.2, 5.0, uDay);",
    shade: tunnel ? `
      {
        // The inside of it. The outside has the weather it always had.
        float inside = step(0.45, vPart.y);
        goUnder(reflectedLight, diffuseColor.rgb, inside, vFace.x);
        // Lamps wash the wall just under them.
        reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(1.0, 0.76, 0.46) * inside * 0.9 * exp(-max(4.9 - vFace.y, 0.0) * 1.1) * step(abs(vOut.y), 0.5);
      }` : undefined,
    out: DIM,
  });
}

/**
 * The Sphere in Las Vegas: a hundred metres of lamps, showing whatever it likes.
 * Here it shows an eye that wanders, and now and then this site's colours.
 */
export function sphereMaterial(uniforms: WorldUniforms): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ color: "#0b0b0d", roughness: 0.6 }), uniforms, {
    key: "sphere",
    vertexHead: "varying vec3 vBall;",
    vertexMain: "vBall = normal;",
    head: `${GRIT}\nvarying vec3 vBall;`,
    emissive: /* glsl */ `
      {
        vec3 n = normalize(vBall);
        float show = mod(uTime * 0.045, 1.0);
        float swirl = texture2D(uGrit, vec2(atan(n.z, n.x) * 0.95 + n.y * 0.5 + uTime * 0.02, n.y * 0.7 - uTime * 0.015)).g;
        float veins = texture2D(uGrit, vec2(atan(n.z, n.x) * 0.55 - uTime * 0.01, n.y * 1.3 + swirl)).g;
        vec3 fire = mix(vec3(0.55, 0.03, 0.01), vec3(1.0, 0.42, 0.06), smoothstep(0.42, 0.66, swirl));
        fire = mix(fire, vec3(1.0, 0.86, 0.5), smoothstep(0.62, 0.78, veins * 0.6 + swirl * 0.5));
        vec3 sea = mix(vec3(0.01, 0.06, 0.32), vec3(0.05, 0.55, 0.95), smoothstep(0.40, 0.66, swirl));
        sea = mix(sea, vec3(0.85, 0.35, 1.0), smoothstep(0.58, 0.72, veins));
        vec3 seen = mix(fire, sea, smoothstep(0.45, 0.55, abs(show - 0.5) * 2.0));
        // Up close it is a grid of pucks.
        vec2 puck = vec2(atan(n.z, n.x) * 120.0, asin(clamp(n.y, -1.0, 1.0)) * 120.0);
        float dots = mix((1.0 - smoothstep(0.30, 0.48, length(fract(puck) - 0.5))) * 1.9, 0.55, smoothstep(0.2, 0.6, length(fwidth(puck))));
        totalEmissiveRadiance += seen * dots * mix(2.6, 1.1, uDay) * (1.0 - 0.9 * uMap);
      }`,
    lamps: false,
    out: DIM,
  });
}

/** Parked cars and yachts: paint of their own colour, glass, rubber, teak. */
export function trimMaterial(uniforms: WorldUniforms, afloat: boolean): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ side: DoubleSide }), uniforms, {
    key: `trim-${afloat}`,
    glint: 0.8,
    vertexHead: "attribute vec2 aPart; attribute vec3 aTint; flat varying float vPiece; flat varying vec3 vTint; uniform float uTime;",
    vertexMain: `vPiece = aPart.x; vTint = aTint; ${afloat ? "transformed.y += 0.006 * sin(uTime * 0.9 + instanceMatrix[3].x) + position.z * 0.02 * sin(uTime * 0.7 + instanceMatrix[3].z);" : ""}`,
    head: `${GRIT}\nflat varying float vPiece; flat varying vec3 vTint;`,
    colour: /* glsl */ `
      {
        diffuseColor.rgb = vPiece < 0.5 ? vTint : vPiece < 1.5 ? vec3(0.012, 0.015, 0.018) : vPiece < 2.5 ? vec3(0.018) : vPiece < 3.5 ? vec3(0.34, 0.23, 0.13) : vec3(0.7);
        if (vPiece < 0.5) diffuseColor.rgb *= 0.86 + 0.2 * texture2D(uGrit, vWorld.xz / 7.0).g;
      }`,
    rough: "roughnessFactor = vPiece < 0.5 ? 0.24 : vPiece < 1.5 ? 0.06 : 0.75; metalnessFactor = 0.0;",
    emissive: afloat
      ? "totalEmissiveRadiance += vec3(1.0, 0.78, 0.5) * uLit * (vPiece > 0.5 && vPiece < 1.5 ? 0.55 : vPiece > 3.5 ? 2.0 : 0.0);"
      : undefined,
    out: DIM,
  });
}

/** A big screen: bright enough to read in the sun, and a grid of lamps up close. */
export function screenMaterial(uniforms: WorldUniforms, picture: Texture): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ color: "#050506", roughness: 0.5, side: DoubleSide }), { ...uniforms, uPicture: { value: picture } }, {
    key: "screen",
    vertexHead: "varying vec2 vAt;",
    vertexMain: "vAt = uv;",
    head: `${GRIT}\nuniform sampler2D uPicture; varying vec2 vAt;`,
    emissive: /* glsl */ `
      {
        vec2 lamp = fract(vAt * vec2(256.0, 145.0)) - 0.5;
        float dots = mix(1.6 * (1.0 - smoothstep(0.30, 0.50, length(lamp))), 1.0, smoothstep(0.15, 0.6, fwidth(vAt.x) * 256.0));
        totalEmissiveRadiance += texture2D(uPicture, vAt).rgb * dots * mix(1.15, 3.1, uDay);
      }`,
    lamps: false,
    out: DIM,
  });
}
