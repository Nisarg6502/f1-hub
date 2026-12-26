/** The land: near ground, run-off, water and the hills beyond. */

import { Color, DoubleSide, MeshStandardMaterial, Vector4, type IUniform, type Texture } from "three";

import type { GhostSurroundings } from "@/lib/ghost/surroundings";
import { dress } from "./air";
import { DIM, GRIT, type WorldUniforms } from "./materials";
import type { Land } from "./moods";
import { SKIN, skin } from "./skins";

export interface LandUniforms {
  [key: string]: IUniform;
  /** Where the pictures of the ground lie: west edge, north edge, one over width, one over height. */
  uLandBox: IUniform<Vector4>;
  uLandA: IUniform<Texture | null>;
  uLandB: IUniform<Texture | null>;
  uMapped: IUniform<number>;
}

export function landUniforms(land: Land, map: GhostSurroundings | null, a: Texture | null, b: Texture | null): LandUniforms {
  const box = map?.ground;
  return {
    uLandBox: { value: box ? new Vector4(box.e_min_m, -box.n_max_m, 1 / box.width_m, 1 / box.height_m) : new Vector4(0, 0, 1, 1) },
    uLandA: { value: a },
    uLandB: { value: b },
    uMapped: { value: map && a && b ? 1 : 0 },
    uLawn: { value: new Color(land.lawn) },
    uDry: { value: new Color(land.dry) },
    uMeadow: { value: new Color(land.meadow) },
    uStones: { value: new Color(land.gravel) },
    uSoil: { value: new Color(land.soil) },
    uUrban: { value: land.urban },
    uSandy: { value: land.sandy ? 1 : 0 },
    uTrees: { value: new Color(land.trees) },
  };
}

/** What the ground is at a point, from the map's two pictures of it. */
const SOIL = /* glsl */ `
  uniform sampler2D uLandA;
  uniform sampler2D uLandB;
  uniform vec4 uLandBox;
  uniform float uMapped;
  uniform float uUrban;
  uniform float uSandy;
  uniform vec3 uLawn;
  uniform vec3 uDry;
  uniform vec3 uMeadow;
  uniform vec3 uStones;
  uniform vec3 uSoil;
  uniform vec3 uTrees;
  struct Soil { vec3 col; vec2 slope; float rough; float hard; float water; };
  float edgeOf(float v, float soft) { return smoothstep(0.5 - soft, 0.5 + soft, v); }
  void lay(inout Soil s, Skin with, vec3 colour, float bump, float hard, float share) {
    s.col = mix(s.col, with.tint * colour, share);
    s.slope = mix(s.slope, with.slope * bump, share);
    s.rough = mix(s.rough, with.rough, share);
    s.hard = mix(s.hard, hard, share);
  }
  /** \`wild\` is 0 beside the road and 1 in open country; \`mown\` a stripe, -1 to 1. */
  /** "kept" is 1 between the barriers, where whatever the map says, somebody mows. */
  Soil soilAt(vec2 p, float wild, float mown, float steep, float kept) {
    vec2 dx = dFdx(p), dy = dFdy(p);
    vec4 fine = textureGrad(uGrit, p / 5.3, dx / 5.3, dy / 5.3);
    float slow = textureGrad(uGrit, p / 61.0, dx / 61.0, dy / 61.0).g;
    float slower = textureGrad(uGrit, p / 233.0, dx / 233.0, dy / 233.0).g;
    vec2 uv = (p - uLandBox.xy) * uLandBox.zw;
    vec3 a = vec3(0.0), b = vec3(0.0);
    if (uMapped > 0.5 && uv.x > 0.0 && uv.y > 0.0 && uv.x < 1.0 && uv.y < 1.0) {
      a = textureGrad(uLandA, uv, dx * uLandBox.zw, dy * uLandBox.zw).rgb;
      b = textureGrad(uLandB, uv, dx * uLandBox.zw, dy * uLandBox.zw).rgb;
    }
    float ragged = (fine.r - 0.5) * 0.55 + (fine.g - 0.5) * 0.35;
    float gravel = edgeOf(a.r + ragged * 0.30, 0.10);
    float tarmac = edgeOf(a.g, 0.12);
    float wood = edgeOf(b.g + ragged * 0.5, 0.25) * (1.0 - kept);
    float grass = max(edgeOf(b.r + ragged * 0.3, 0.15), 1.0 - uUrban);
    float paving = edgeOf(b.b, 0.15);
    float covered = max(max(gravel, tarmac), 0.0);
    Soil s = Soil(vec3(0.0), vec2(0.0), 0.95, 0.0, a.b);

    if (covered < 0.99) {
      if (grass > 0.01 && wood < 0.99) {
        // Blotchy, worn, mown in stripes if anybody cares, and rank further off.
        float rank = clamp(wild * 0.9 + smoothstep(0.55, 0.75, slower) * 0.4, 0.0, 1.0);
        vec3 green = mix(uLawn, uMeadow, rank) * mix(0.74, 1.24, smoothstep(0.25, 0.75, slow));
        green = mix(green, uDry, 0.55 * smoothstep(0.50, 0.74, slower * 0.6 + slow * 0.4 + ragged * 0.12));
        green *= 1.0 + 0.085 * mown * (1.0 - rank);
        // Tufts and thin patches a stride across: what grass is from a helicopter.
        vec4 tuft = textureGrad(uGrit, p.yx / 11.7, dx.yx / 11.7, dy.yx / 11.7);
        green *= (0.70 + 0.62 * fine.r) * (0.78 + 0.46 * tuft.r);
        green = mix(green, uDry * 0.8, 0.45 * smoothstep(0.60, 0.80, tuft.g * 0.7 + fine.g * 0.4));
        if (rank < 0.99) lay(s, ${skin("lawn", "p", "dx", "dy")}, green, 1.1, 0.0, 1.0);
        if (rank > 0.01) lay(s, ${skin("meadow", "p", "dx", "dy")}, green, 1.3, 0.0, rank);
      }
      if (uSandy > 0.5) {
        // Desert, wherever nobody is watering it.
        float bare = 1.0 - edgeOf(b.r + ragged * 0.3, 0.15);
        if (bare > 0.01) lay(s, ${skin("sand", "p", "dx", "dy")}, uDry * mix(0.80, 1.16, slow) * (0.86 + 0.28 * fine.r), 1.0, 0.0, bare);
      }
      if (grass < 0.99) {
        // In a town, whatever nobody has mapped is pavement or yard.
        lay(s, ${skin("pavers", "p", "dx", "dy")}, mix(vec3(0.125, 0.120, 0.113), vec3(0.205, 0.198, 0.185), slow) * (0.82 + 0.36 * slower), 0.6, 0.8, 1.0 - grass);
        // Nobody paves a cliff. It is scrub, with the rock showing through.
        float cliff = smoothstep(0.045, 0.13, steep + (fine.g - 0.5) * 0.05) * (1.0 - grass) * (1.0 - paving);
        if (cliff > 0.01) {
          float bush = smoothstep(0.40, 0.58, slow * 0.55 + fine.g * 0.45);
          vec4 leaves = textureGrad(uGrit, p / 9.0, dx / 9.0, dy / 9.0);
          lay(s, ${skin("litter", "p", "dx", "dy")}, mix(vec3(0.235, 0.205, 0.165), uTrees * (0.5 + 1.5 * leaves.r), bush), 1.6, 0.0, cliff);
          s.slope = mix(s.slope, (leaves.ba - 0.502) * 4.0, cliff * bush);
        }
      }
      if (paving > 0.01) lay(s, ${skin("pavers", "p", "dx", "dy")}, vec3(0.200, 0.192, 0.178) * mix(0.78, 1.15, slow) * (0.85 + 0.3 * slower), 0.6, 0.8, paving);
      if (wood > 0.01) {
        // Woods too far off to plant, as the tops of their trees.
        float tops = smoothstep(0.75, 1.0, wild);
        if (tops < 0.99) lay(s, ${skin("litter", "p", "dx", "dy")}, uSoil * mix(0.7, 1.2, slow), 1.4, 0.0, wood);
        // Ferns and brambles come through the leaves.
        float ferns = smoothstep(0.40, 0.62, fine.g * 0.6 + slow * 0.45) * 0.75;
        s.col = mix(s.col, uMeadow * (0.35 + 0.75 * fine.r), wood * ferns);
        vec4 crowns = textureGrad(uGrit, p / 88.0, dx / 88.0, dy / 88.0);
        vec3 canopy = uTrees * (0.22 + 1.35 * crowns.r * crowns.r) * mix(0.8, 1.25, slow);
        s.col = mix(s.col, canopy, wood * tops);
        s.slope = mix(s.slope, (crowns.ba - 0.502) * 5.0, wood * tops);
      }
    }
    if (gravel > 0.01) {
      // Raked, and thrown about where somebody has been through it.
      Skin stones = ${skin("gravel", "p", "dx", "dy")};
      float raked = textureGrad(uGrit, vec2(p.x * 0.9 + p.y * 0.4, p.y * 0.05) / 1.6, vec2(dx.x * 0.9 + dx.y * 0.4, dx.y * 0.05) / 1.6, vec2(dy.x * 0.9 + dy.y * 0.4, dy.y * 0.05) / 1.6).r;
      lay(s, stones, uStones * mix(0.74, 1.06, slow) * (0.84 + 0.30 * raked) * (0.86 + 0.26 * fine.g), 1.5, 0.0, gravel);
    }
    if (tarmac > 0.01) {
      lay(s, ${skin("worn", "p", "dx", "dy")}, mix(vec3(0.088, 0.087, 0.085), vec3(0.150, 0.146, 0.138), slow * 0.7 + slower * 0.3), 0.6, 1.0, tarmac);
    }
    // Steeper than that and somebody has built a wall to hold it up: courses of
    // stone with a ledge every so often, and whatever grows out of the joints.
    float held = smoothstep(0.24, 0.36, steep) * uUrban * (1.0 - gravel);
    if (held > 0.01) {
      vec4 leaves = textureGrad(uGrit, p / 9.0, dx / 9.0, dy / 9.0);
      vec2 w = vec2(p.x + p.y * 0.62, vWorld.y), wx = dFdx(w), wy = dFdy(w);
      float far_ = smoothstep(0.06, 0.4, max(length(wx), length(wy)));
      float row = floor(w.y / 0.55);
      vec2 brick = vec2(w.x / 1.15 + 0.5 * mod(row, 2.0) + 0.3 * gHash(vec2(row, 3.0)), w.y / 0.55);
      vec2 in_ = abs(fract(brick) - 0.5);
      float joint = mix(smoothstep(0.40, 0.49, max(in_.x * 1.02, in_.y)), 0.12, far_);
      float each = mix(gHash(floor(brick)), 0.5, far_);
      float stain = textureGrad(uGrit, vec2(w.x / 5.0, w.y / 41.0), vec2(wx.x / 5.0, wx.y / 41.0), vec2(wy.x / 5.0, wy.y / 41.0)).r;
      vec3 stone = mix(vec3(0.36, 0.315, 0.245), vec3(0.47, 0.42, 0.335), each) * (0.62 + 0.62 * stain) * (1.0 - 0.45 * joint);
      float ledge = fract(w.y / 7.5);
      stone *= 1.0 - 0.5 * smoothstep(0.90, 0.97, ledge) + 0.25 * smoothstep(0.0, 0.03, 0.03 - ledge);
      float green = smoothstep(0.50, 0.66, slow * 0.5 + leaves.r * 0.35 + 0.30 * smoothstep(0.35, 0.0, ledge));
      stone = mix(stone, uTrees * (0.45 + 1.3 * leaves.g), green);
      s.col = mix(s.col, stone, held);
      s.slope = mix(s.slope, (leaves.ba - 0.502) * 2.5 * green, held);
      s.rough = mix(s.rough, 0.92, held);
      s.hard = mix(s.hard, 0.3, held);
    }
    // Too narrow to pour: a stream is dark, wet and shiny, and so is the edge of a lake.
    float damp = smoothstep(0.18, 0.34, a.b);
    s.col = mix(s.col, vec3(0.018, 0.024, 0.021), damp * 0.9);
    s.rough = mix(s.rough, 0.12, damp);
    s.slope *= 1.0 - 0.75 * damp;
    return s;
  }
`;

const WET_SOIL = /* glsl */ `
  gSoil.col *= mix(1.0, mix(0.62, 0.45, gSoil.hard), uWet);
  gSoil.rough = mix(gSoil.rough, mix(0.72, 0.24, gSoil.hard), uWet);
  gSoil.slope *= 1.0 - uWet * mix(0.25, 0.7, gSoil.hard);
`;

export function groundMaterial(uniforms: WorldUniforms, land: LandUniforms, relief: number): MeshStandardMaterial {
  const interval = relief > 60 ? 10 : relief > 25 ? 5 : 2.5;
  return dress(new MeshStandardMaterial({ roughness: 1 }), { ...uniforms, ...land, uInterval: { value: interval } }, {
    key: "ground",
    glint: 0.10,
    vertexHead: "attribute float aWild; varying float vWild; varying vec3 vUpward;",
    vertexMain: "vWild = aWild; vUpward = normal;",
    head: `${GRIT}\n${SKIN}\n${SOIL}\nuniform float uInterval; varying float vWild; varying vec3 vUpward; Soil gSoil;`,
    colour: /* glsl */ `
      {
        gSoil = soilAt(vWorld.xz, vWild, sin(vWorld.x * 0.55 + vWorld.z * 0.32), 1.0 - normalize(vUpward).y, 0.0);
        // The lake is drawn lower down, with a bank to it.
        if (gSoil.water > 0.62) discard;
        ${WET_SOIL}
        diffuseColor.rgb = gSoil.col;
      }`,
    rough: "roughnessFactor = clamp(gSoil.rough, 0.2, 1.0); metalnessFactor = 0.0;",
    normal: "normal = tilt(normal, gSoil.slope);",
    shade: "reflectedLight.indirectDiffuse += diffuseColor.rgb * distantLamps(vWorld, 0.0) * 0.5 * (1.0 - vWild) * RECIPROCAL_PI;",
    out: /* glsl */ `
      ${DIM}
      if (uMap > 0.0) {
        // Contours, the same visual language as the circuit pages' 3D view.
        float bands = vWorld.y / uInterval;
        float d = max(fwidth(bands), 1e-5);
        float f = fract(bands);
        float line = 1.0 - smoothstep(0.0, d * 1.3, min(f, 1.0 - f));
        line *= (1.0 - smoothstep(0.22, 0.7, d)) * smoothstep(0.5, 1.0, vWild);
        gl_FragColor.rgb += vec3(1.0, 0.42, 0.16) * line * 0.10 * uMap;
      }`,
  });
}

/** Run-off, as the map has it, with a strip of tarmac along the edge of the road. */
export function vergeMaterial(uniforms: WorldUniforms, land: LandUniforms, look: { street: boolean; paint: readonly [string, string] | null }): MeshStandardMaterial {
  const { street, paint } = look;
  const own: Record<string, IUniform> = paint ? { uPaintA: { value: new Color(paint[0]) }, uPaintB: { value: new Color(paint[1]) } } : {};
  return dress(new MeshStandardMaterial({ side: DoubleSide }), { ...uniforms, ...land, ...own }, {
    key: `verge-${street}-${Boolean(paint)}`,
    glint: 0.16,
    vertexHead: "attribute float aDist; attribute float aOut; varying float vDist; varying float vOut;",
    vertexMain: "vDist = aDist; vOut = aOut;",
    head: /* glsl */ `
      ${GRIT}
      ${SKIN}
      ${SOIL}
      uniform float uPool;
      ${paint ? "uniform vec3 uPaintA; uniform vec3 uPaintB;" : ""}
      varying float vDist;
      varying float vOut;
      Soil gSoil;`,
    colour: /* glsl */ `
      {
        vec2 p = vWorld.xz;
        gSoil = soilAt(p, 0.0, smoothstep(-0.25, 0.25, sin(vDist * 0.42)) * 2.0 - 1.0, 0.0, 1.0);
        vec2 dx = dFdx(p), dy = dFdy(p);
        vec4 fine = textureGrad(uGrit, p / 5.3, dx / 5.3, dy / 5.3);
        float slow = textureGrad(uGrit, p / 61.0, dx / 61.0, dy / 61.0).g;
        float ragged = (fine.g - 0.5) * 0.9 + (fine.r - 0.5) * 0.5;
        float apron = ${street ? "1.0" : "1.0 - smoothstep(1.55, 1.75, vOut + ragged * 0.28)"};
        if (apron > 0.01) {
          vec3 grey = mix(vec3(0.090, 0.089, 0.088), vec3(0.150, 0.147, 0.140), slow);
          lay(gSoil, ${skin("worn", "p", "dx", "dy")}, grey, 0.6, 1.0, apron);
        }
        ${paint ? /* glsl */ `
        // Painted run-off, scuffed where cars have used it.
        float hard = gSoil.hard * smoothstep(2.0, 2.2, vOut);
        float stripe = smoothstep(0.48, 0.52, abs(fract((vDist + vOut * 0.9) / 14.0) - 0.5) * 2.0);
        vec3 coat = mix(uPaintA, uPaintB, stripe) * (0.75 + 0.4 * fine.r);
        gSoil.col = mix(gSoil.col, coat, hard * (0.86 - 0.5 * smoothstep(0.55, 0.8, slow)));` : ""}
        // Dirt swept off the road ends up along its edge.
        gSoil.col *= 1.0 - 0.22 * gSoil.hard * (1.0 - smoothstep(0.0, 0.7, vOut)) * fine.g;
        ${WET_SOIL}
        diffuseColor.rgb = gSoil.col;
      }`,
    rough: "roughnessFactor = clamp(gSoil.rough, 0.2, 1.0); metalnessFactor = 0.0;",
    normal: "normal = tilt(normal, gSoil.slope);",
    shade: `reflectedLight.indirectDiffuse += diffuseColor.rgb * distantLamps(vWorld, gPow(0.5 + 0.5 * cos(6.28318 * (vDist / uPool - 0.5)), 1.6)) * RECIPROCAL_PI;
      goUnder(reflectedLight, diffuseColor.rgb, coverAt(vDist), vDist);`,
    out: DIM,
  });
}

/** A swimming pool: tiles under a metre and a half of clean water. */
export function poolMaterial(uniforms: WorldUniforms): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ color: "#1fb4d2", roughness: 0.12 }), uniforms, {
    key: "pool",
    glint: 0.4,
    head: `${GRIT}\nvec2 gWave;`,
    colour: /* glsl */ `
      {
        vec2 p = vWorld.xz;
        gWave = (texture2D(uGrit, p / 5.1 + uTime * vec2(0.013, 0.009)).ba + texture2D(uGrit, p.yx / 2.9 - uTime * vec2(0.02, 0.013)).ba - 1.004) * 0.35;
        float lane = 1.0 - smoothstep(0.06, 0.12, abs(fract(dot(p, vec2(0.985, -0.17)) / 2.5) - 0.5) * 2.5);
        float light = smoothstep(0.48, 0.62, texture2D(uGrit, p / 2.3 + gWave * 0.2 + uTime * 0.01).g);
        diffuseColor.rgb *= (0.86 + 0.5 * light) * (1.0 - 0.55 * lane);
      }`,
    normal: "normal = tilt(normal, gWave);",
    // Lit from inside: the light goes in, off the white tiles, and out again.
    shade: "reflectedLight.indirectDiffuse += diffuseColor.rgb * uSunLight * max(uSunDir.y, 0.0) * 0.18; reflectedLight.indirectSpecular *= 0.45;",
    out: DIM,
  });
}

/** Open water: nearly black looking down, all sky looking across. */
export function waterMaterial(uniforms: WorldUniforms, colour: string): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ color: colour, roughness: 0.06, metalness: 0 }), uniforms, {
    key: "water",
    head: `${GRIT}\nvec2 gWave;`,
    colour: /* glsl */ `
      {
        vec2 p = vWorld.xz;
        float near = 1.0 - smoothstep(0.02, 0.5, length(fwidth(p)) / 7.0);
        vec2 slow = texture2D(uGrit, p / 31.0 + uTime * vec2(0.006, 0.004)).ba - 0.502;
        vec2 mid = texture2D(uGrit, mat2(0.8, 0.6, -0.6, 0.8) * p / 11.0 - uTime * vec2(0.013, 0.009)).ba - 0.502;
        vec2 quick = texture2D(uGrit, p / 3.7 + uTime * vec2(-0.03, 0.024)).ba - 0.502;
        gWave = slow * 0.55 + mid * 0.5 * (0.4 + 0.6 * near) + quick * (0.24 + 0.5 * uRain) * near;
        diffuseColor.rgb *= 0.8 + 0.5 * texture2D(uGrit, p / 97.0).g;
      }`,
    // Far off the waves are smaller than a pixel, and turn into gloss.
    rough: "roughnessFactor = mix(0.05, 0.20, smoothstep(0.05, 1.2, length(fwidth(vWorld.xz)) / 7.0));",
    normal: "normal = tilt(normal, gWave);",
    out: DIM,
  });
}

/** What holds up an edge: a quay, bare earth down to a lake, or a grass bank. */
export function bankMaterial(uniforms: WorldUniforms, kind: "stone" | "earth" | "grass", land: LandUniforms): MeshStandardMaterial {
  const surface = { stone: "concrete", earth: "litter", grass: "meadow" } as const;
  const colour = { stone: "vec3(0.30, 0.285, 0.26)", earth: "mix(uSoil, uMeadow, 0.45) * 0.8", grass: "uMeadow * mix(0.7, 1.15, slow)" };
  return dress(new MeshStandardMaterial({ side: DoubleSide }), { ...uniforms, uSoil: land.uSoil, uMeadow: land.uMeadow }, {
    key: `bank-${kind}`,
    glint: 0.1,
    head: `${GRIT}\n${SKIN}\nuniform vec3 uSoil; uniform vec3 uMeadow; Skin gSkin;`,
    colour: /* glsl */ `
      {
        vec2 p = vec2(vWorld.x + vWorld.z, -vWorld.y);
        float slow = texture2D(uGrit, p / 17.0).g;
        gSkin = ${skin(surface[kind], "p", "dFdx(p)", "dFdy(p)")};
        diffuseColor.rgb = gSkin.tint * ${colour[kind]};
        ${kind === "stone" ? /* glsl */ `
        {
          // Courses of cut stone.
          float px = max(length(dFdx(p)), length(dFdy(p))), row = floor(vWorld.y / 0.55);
          vec2 in_ = abs(fract(vec2(p.x / 1.15 + 0.5 * mod(row, 2.0), vWorld.y / 0.55)) - 0.5);
          float joint = mix(smoothstep(0.40, 0.49, max(in_.x * 1.02, in_.y)), 0.12, smoothstep(0.06, 0.4, px));
          diffuseColor.rgb = mix(vec3(0.33, 0.29, 0.23), vec3(0.45, 0.405, 0.325), texture2D(uGrit, vec2(p.x / 5.0, p.y / 41.0)).r) * (0.72 + 0.5 * slow) * (1.0 - 0.45 * joint);
        }` : ""}
      }`,
    rough: "roughnessFactor = mix(gSkin.rough, 0.4, uWet);",
    out: DIM,
  });
}

/** Hills to the horizon. */
export function countryMaterial(uniforms: WorldUniforms, land: LandUniforms, look: { wooded: number; built: number; bare: number }): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ roughness: 1, side: DoubleSide }), {
    ...uniforms, ...land, uWooded: { value: look.wooded }, uBuilt: { value: look.built }, uBare: { value: look.bare },
  }, {
    key: "country",
    glint: 0.0,
    vertexHead: "attribute float aWet; varying float vWet; varying vec3 vUpward;",
    vertexMain: "vWet = aWet; vUpward = normal;",
    head: /* glsl */ `
      ${GRIT}
      uniform vec3 uMeadow; uniform vec3 uDry; uniform vec3 uSoil; uniform vec3 uTrees;
      uniform float uWooded; uniform float uBuilt; uniform float uBare;
      varying float vWet; varying vec3 vUpward;
      vec2 gHill; float gSea;`,
    colour: /* glsl */ `
      {
        vec2 p = vWorld.xz;
        float steep = 1.0 - abs(normalize(vUpward).y);
        vec4 wide = texture2D(uGrit, p / 1900.0), mid = texture2D(uGrit, p / 610.0), small = texture2D(uGrit, p / 170.0);
        // Fields: each a slightly different thing at a slightly different stage.
        vec2 q = mat2(0.94, 0.34, -0.34, 0.94) * p / 210.0 + (wide.ba - 0.5) * 1.4;
        float field = gHash(floor(q));
        vec3 crop = mix(uMeadow * mix(0.75, 1.25, field), uDry, 0.7 * step(0.62, field));
        // Woods lie on the slopes nobody can plough.
        float where = mid.g * 0.55 + wide.g * 0.45 + steep * 1.1;
        float woods = smoothstep(0.0, 0.035, where - mix(0.86, 0.36, uWooded));
        vec4 crowns = texture2D(uGrit, p / 74.0);
        vec3 canopy = uTrees * (0.35 + 1.2 * crowns.r * (0.5 + small.g));
        vec3 rock = uSoil * vec3(2.2, 2.0, 1.8) * (0.6 + 0.8 * small.g);
        vec3 col = mix(crop, canopy, woods * (1.0 - uBare * smoothstep(0.12, 0.35, steep)));
        col = mix(col, rock, uBare * smoothstep(0.10, 0.32, steep + (small.g - 0.5) * 0.2));
        // Towns, as roofs and walls catching the light.
        float town = uBuilt * smoothstep(0.42, 0.60, mid.g + 0.18 - steep * 0.25);
        if (town > 0.0) {
          vec2 house = p / 19.0;
          float pick = gHash(floor(house));
          vec2 f = abs(fract(house) - 0.5);
          float wall = step(0.38, pick) * step(max(f.x, f.y), 0.34);
          float seen = 1.0 - smoothstep(0.3, 1.4, length(fwidth(house)));
          vec3 paint = mix(vec3(0.40, 0.365, 0.31), vec3(0.34, 0.215, 0.15), step(0.76, pick)) * (0.75 + 0.45 * gHash(floor(house) + 7.0));
          col = mix(col, mix(vec3(0.24, 0.225, 0.19), mix(col * 0.85, paint, wall * 0.85), seen), town);
        }
        gHill = (crowns.ba - 0.502) * 2.4 * woods + (small.ba - 0.502) * 0.7;
        gSea = smoothstep(0.55, 0.95, vWet);
        col = mix(col, vec3(0.012, 0.030, 0.038), gSea);
        diffuseColor.rgb = col * mix(1.0, 0.7, uWet);
      }`,
    rough: "roughnessFactor = mix(1.0, 0.16, gSea);",
    normal: "normal = tilt(normal, gHill * (1.0 - gSea));",
    emissive: /* glsl */ `
      {
        // After dark, a scatter of lights where people live.
        vec2 lot = vWorld.xz / 46.0;
        vec2 off = fract(lot) - vec2(gHash(floor(lot) + 3.0), gHash(floor(lot) + 8.0));
        float size = max(0.045, length(fwidth(lot)) * 0.8);
        float lamp = (1.0 - smoothstep(size * 0.5, size, length(off))) * step(1.0 - 0.10 - 0.45 * uBuilt, gHash(floor(lot))) * min(1.0, 0.004 / (size * size));
        totalEmissiveRadiance += vec3(1.0, 0.72, 0.42) * lamp * 2.2 * (1.0 - uDay) * (1.0 - gSea);
      }`,
    lamps: false,
    out: DIM,
  });
}
