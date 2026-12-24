/**
 * What the circuit is made of.
 *
 * Every surface is a standard lit material put in the weather by `dress`, so
 * tarmac under a low sun, floodlit tarmac and streaming wet tarmac are one
 * shader. Only the map view, where the road becomes the data, glows by itself.
 */

import { Color, DoubleSide, MeshDepthMaterial, MeshStandardMaterial, RGBADepthPacking, Vector2, type IUniform, type Matrix4, type Texture } from "three";

import { dress, type AirUniforms } from "./air";
import { STAND_DEPTH, STAND_HEIGHT } from "./build";
import { BOARD_COLUMNS, BOARD_ROWS, CROWD_ROWS, CROWD_SEATS, TREE_CELLS } from "./textures";

export type RoadPaint = "none" | "pedals" | "speed" | "guide";
const PAINT_INDEX: Record<RoadPaint, number> = { none: 0, pedals: 1, speed: 2, guide: 3 };

export interface WorldUniforms extends AirUniforms {
  /** Metres round the lap. */
  uHero: IUniform<number>;
  uLength: IUniform<number>;
  uAccent: IUniform<Color>;
  uPaint: IUniform<number>;
  /** m/s, for the braking guide. */
  uSpeed: IUniform<number>;
  uBrakeRate: IUniform<number>;
  /** Metres between light masts. */
  uPool: IUniform<number>;
  /** 0 at trackside, 1 from the map camera, where the road becomes the data. */
  uMap: IUniform<number>;
  /** Signs, stand lights and windows switched on, 0 to 1. */
  uLit: IUniform<number>;
  uGrit: IUniform<Texture | null>;
  /** What the wet road reflects, drawn from under it. */
  uMirrorMap: IUniform<Texture | null>;
  uMirrorMatrix: IUniform<Matrix4>;
  /** 0 when there is no such picture. */
  uMirrorOn: IUniform<number>;
  uMirrorTexel: IUniform<Vector2>;
}

export function createWorldUniforms(air: AirUniforms, length: number, accent: string, matrix: Matrix4): WorldUniforms {
  return {
    ...air,
    uHero: { value: 0 },
    uLength: { value: length },
    uAccent: { value: new Color(accent) },
    uPaint: { value: 0 },
    uSpeed: { value: 0 },
    uBrakeRate: { value: 30 },
    uPool: { value: 46 },
    uMap: { value: 0 },
    uLit: { value: 0 },
    uGrit: { value: null },
    uMirrorMap: { value: null },
    uMirrorMatrix: { value: matrix },
    uMirrorOn: { value: 0 },
    uMirrorTexel: { value: new Vector2(1, 1) },
  };
}

export function setPaint(uniforms: WorldUniforms, paint: RoadPaint) {
  uniforms.uPaint.value = PAINT_INDEX[paint];
}

/** Signed metres from the hero to a point on the lap, the short way round. */
const AHEAD = /* glsl */ `
  uniform float uHero;
  uniform float uLength;
  uniform vec3 uAccent;
  float aheadOf(float dist) {
    return mod(dist - uHero + uLength * 0.5, uLength) - uLength * 0.5;
  }
`;

const GRIT = /* glsl */ `
  uniform sampler2D uGrit;
  uniform float uMap;
  uniform float uLit;
  /** Two sizes of the same grit at odd angles, so the repeat cannot be seen. */
  vec4 grit(vec2 p, float size) {
    vec4 a = texture2D(uGrit, p / size);
    vec4 b = texture2D(uGrit, mat2(0.829, 0.559, -0.559, 0.829) * p / (size * 3.7));
    return vec4(mix(a.r, b.r, 0.35), a.g * 0.5 + b.g * 0.5, (a.ba - 0.502) * 2.0);
  }
  /** Tilt a surface that faces up by a slope given in world x and z. */
  vec3 tilt(vec3 n, vec2 slope) {
    return normalize(n + (viewMatrix * vec4(slope.x, 0.0, slope.y, 0.0)).xyz);
  }
  /** Light from all the floodlights too far off to count one by one. */
  vec3 distantLamps(vec3 at, float pool) {
    float near = 0.0;
    for (int i = 0; i < 3; i++) near = max(near, 1.0 - smoothstep(90.0, 190.0, distance(uLamps[i].xyz, at)));
    return LAMP_TINT * uLampsOn * (1.0 - near) * (0.5 + 1.5 * pool);
  }
`;
/** On the map the country is only there to set off the road. */
const DIM = "gl_FragColor.rgb *= 1.0 - 0.72 * uMap;";

/* ------------------------------------------------------------------ */

export function roadMaterial(uniforms: WorldUniforms): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ side: DoubleSide }), uniforms, {
    key: "road",
    glint: 0.22,
    vertexHead: /* glsl */ `
      attribute float aDist;
      attribute float aLat;
      attribute vec4 aRoad;
      attribute vec3 aPole;
      varying float vDist;
      varying float vLat;
      varying vec4 vRoad;
      varying vec3 vPole;`,
    vertexMain: "vDist = aDist; vLat = aLat; vRoad = aRoad; vPole = aPole;",
    head: /* glsl */ `
      ${AHEAD}
      ${GRIT}
      uniform float uPaint;
      uniform float uSpeed;
      uniform float uBrakeRate;
      uniform float uPool;
      uniform sampler2D uMirrorMap;
      uniform mat4 uMirrorMatrix;
      uniform float uMirrorOn;
      uniform vec2 uMirrorTexel;
      varying float vDist;
      varying float vLat;
      varying vec4 vRoad;
      varying vec3 vPole;
      float gRough;
      float gFilm;
      vec2 gSlope;
      vec4 gPaint;

      vec3 speedRamp(float t) {
        vec3 slow = vec3(0.16, 0.10, 0.95);
        vec3 mid = vec3(1.0, 0.16, 0.10);
        vec3 fast = vec3(1.0, 0.86, 0.30);
        return t < 0.5 ? mix(slow, mid, smoothstep(0.0, 0.5, t))
                       : mix(mid, fast, smoothstep(0.5, 1.0, t));
      }
      /** 1 inside a painted line running between \`a\` and \`b\`. */
      float line(float d, float a, float b) {
        float px = max(fwidth(d), 0.002);
        return smoothstep(a - px, a + px * 0.2, d) * (1.0 - smoothstep(b - px * 0.2, b + px, d))
          * clamp((b - a) / px, 0.2, 1.0);
      }
      /** Rings where drops land. */
      vec2 drops(vec2 p, float when) {
        vec2 cell = floor(p), f = fract(p) - 0.5;
        float roll = gHash(cell);
        float t = fract(when + roll);
        vec2 off = vec2(gHash(cell + floor(when + roll) + 3.1), gHash(cell - floor(when + roll) + 7.7)) - 0.5;
        vec2 d = f - off * 0.5;
        float r = length(d);
        float ring = sin((r - t * 0.42) * 62.0) * exp(-abs(r - t * 0.42) * 22.0) * (1.0 - t);
        return d / max(r, 1e-3) * ring;
      }`,
    colour: /* glsl */ `
      {
        vec2 at = vWorld.xz;
        vec4 fine = grit(at, 1.7);
        vec4 broad = texture2D(uGrit, at / 61.0);
        float off = vLat - vRoad.z;

        // New tarmac, old tarmac, and the joints between the lanes it was laid in.
        vec3 tarmac = mix(vec3(0.038, 0.038, 0.040), vec3(0.092, 0.090, 0.087), smoothstep(0.25, 0.75, broad.g));
        tarmac *= 0.62 + 0.76 * fine.r;
        float lane = abs(fract((vLat + 40.0) / 4.6) - 0.5) * 4.6;
        tarmac *= 1.0 - 0.28 * line(lane, -0.03, 0.03);

        // Rubber goes down in two tracks, thickest where they brake.
        float track = exp(-gPow(abs(abs(off) - 0.80) / 0.42, 2.0));
        float groove = exp(-off * off / 5.0);
        float drag = texture2D(uGrit, vec2(vLat * 0.55, vDist / 90.0)).g;
        float streak = texture2D(uGrit, vec2(vLat * 1.9, vDist / 34.0)).r;
        float rubber = clamp(groove * 0.42 + track * (0.30 + 0.45 * vPole.z) * (0.45 + drag), 0.0, 0.92);
        tarmac = mix(tarmac, vec3(0.020, 0.020, 0.021) * (0.7 + 0.6 * fine.r), rubber);
        // Everything that rolls over it leaves a streak the way it was going.
        float combed = texture2D(uGrit, vec2(vLat * 2.7, vDist / 170.0)).r * 0.6 + texture2D(uGrit, vec2(vLat * 0.93 + 0.4, vDist / 260.0)).r * 0.4;
        tarmac *= 0.58 + 0.84 * smoothstep(0.30, 0.82, combed);
        // Skids, off the line, into the big stops.
        tarmac *= 1.0 - 0.55 * vPole.z * smoothstep(0.60, 0.72, streak) * exp(-off * off / 9.0);
        // Dust where nobody drives.
        tarmac = mix(tarmac, vec3(0.115, 0.107, 0.094), 0.35 * smoothstep(2.4, 5.5, abs(off)) * (0.4 + 0.6 * broad.g));

        float inside = min(vRoad.x + vLat, vRoad.y - vLat);
        float worn = 0.72 + 0.28 * smoothstep(0.25, 0.55, fine.r + broad.g * 0.4);
        float white = line(inside, 0.10, 0.28) * worn;

        // Grid slots, then the line itself.
        float before = uLength - vDist;
        if (before < 190.0 && before > 4.0) {
          float slot = floor((before - 5.0) / 8.0);
          float local = before - 5.0 - slot * 8.0;
          float middle = (mod(slot, 2.0) < 0.5 ? -1.0 : 1.0) * min(vRoad.x, vRoad.y) * 0.45;
          float beside = abs(vLat - middle);
          float box = line(local, 0.0, 0.16) * (1.0 - smoothstep(1.30, 1.34, beside))
            + line(beside, 1.20, 1.34) * (1.0 - smoothstep(1.4, 1.5, local));
          white = max(white, clamp(box, 0.0, 1.0) * worn * step(0.0, slot));
        }
        vec3 painted = mix(tarmac, vec3(0.62, 0.61, 0.58), white);
        float fromLine = min(vDist, uLength - vDist);
        float onLine = 1.0 - smoothstep(0.78, 0.82, fromLine);
        vec2 square = floor(vec2(vDist > uLength * 0.5 ? vDist - uLength : vDist, vLat) / 0.4);
        painted = mix(painted, vec3(mod(square.x + square.y, 2.0) * 0.6 + 0.02) * worn, onLine);

        gRough = mix(0.90, 0.62, rubber) - 0.12 * white;
        gSlope = fine.ba * (0.55 - 0.3 * rubber);

        // Water: it darkens the stone, fills the texture and lies in the dips.
        float pools = smoothstep(0.46, 0.66, broad.g * 0.75 + texture2D(uGrit, at / 17.0).g * 0.35 - 0.10 * groove);
        gFilm = uWet * mix(0.62, 1.0, pools);
        painted *= mix(1.0, 0.40, uWet);
        gRough = mix(gRough, mix(0.24, 0.05, pools), uWet);
        gSlope *= 1.0 - 0.86 * gFilm;
        if (uRain > 0.0) {
          float close = 1.0 - smoothstep(0.08, 0.35, max(length(dFdx(at)), length(dFdy(at))) * 4.7);
          if (close > 0.0) gSlope += (drops(at * 3.1, uTime * 1.9) + drops(at * 4.7 + 5.0, uTime * 2.3)) * 0.20 * close * uRain;
        }
        // Water runs across the road, and shivers.
        vec2 run = texture2D(uGrit, vec2(vLat * 0.21, vDist * 0.045) + vec2(uTime * 0.05, 0.0)).ba - 0.502;
        gSlope += run * 0.10 * uWet;

        // The line on the road.
        gPaint = vec4(0.0);
        if (uPaint > 0.5) {
          float fw = max(fwidth(vLat), 0.004);
          float w = uPaint > 2.5 ? 0.42 : 0.62;
          float band = 1.0 - smoothstep(w - fw, w + fw, abs(off));
          float chevron = fract((vDist + abs(off) * 1.4) / 3.2);
          float dash = smoothstep(0.0, 0.08, chevron) * (1.0 - smoothstep(0.62, 0.70, chevron));
          float blurOut = clamp(fwidth(vDist) / 1.6, 0.0, 1.0);
          dash = mix(dash, 0.66, blurOut);
          vec3 tint;
          float strength = 1.0;
          if (uPaint < 1.5) {
            vec3 go = vec3(0.10, 0.95, 0.42);
            vec3 lift = vec3(1.0, 0.62, 0.12);
            vec3 stop = vec3(1.0, 0.10, 0.06);
            tint = mix(lift, go, smoothstep(0.35, 0.95, vPole.y));
            tint = mix(tint, stop, step(0.5, vPole.z));
          } else if (uPaint < 2.5) {
            tint = speedRamp(clamp(vPole.x, 0.0, 1.0));
          } else {
            float d = aheadOf(vDist);
            float allowed = sqrt(vRoad.w * vRoad.w * 0.95 + 2.0 * uBrakeRate * max(d - uSpeed * 0.10, 0.0));
            float over = uSpeed / max(allowed, 1.0);
            vec3 fine2 = vec3(0.12, 0.92, 0.45);
            vec3 ease = vec3(1.0, 0.66, 0.10);
            vec3 brakeNow = vec3(1.0, 0.09, 0.05);
            tint = mix(fine2, ease, smoothstep(0.86, 0.97, over));
            tint = mix(tint, brakeNow, smoothstep(0.98, 1.05, over));
            strength = smoothstep(2.0, 9.0, d) * (1.0 - smoothstep(70.0, 90.0 + uSpeed * 2.2, d));
          }
          gPaint = vec4(tint, band * dash * strength);
        }
        diffuseColor.rgb = mix(painted, gPaint.rgb * 0.25, gPaint.a * 0.85);
        diffuseColor.rgb *= 1.0 - uMap * 0.8;
      }`,
    rough: "roughnessFactor = clamp(gRough, 0.05, 1.0); metalnessFactor = 0.0;",
    normal: "normal = tilt(normal, gSlope);",
    emissive: /* glsl */ `
      {
        float sunny = 0.75 + 1.6 * uDay;
        totalEmissiveRadiance += gPaint.rgb * gPaint.a * sunny * (1.0 - uMap * 0.4);
        totalEmissiveRadiance += speedRamp(clamp(vPole.x, 0.0, 1.0)) * uMap * (1.0 + 0.8 * uDay);
      }`,
    shade: /* glsl */ `
      {
        float pool = gPow(0.5 + 0.5 * cos(6.28318 * (vDist / uPool - 0.5)), 1.6);
        reflectedLight.indirectDiffuse += diffuseColor.rgb * distantLamps(vWorld, pool) * RECIPROCAL_PI;
        if (uMirrorOn > 0.0 && gFilm > 0.0) {
          // Rough water smears a reflection up and down far more than sideways.
          vec4 to = uMirrorMatrix * vec4(vWorld, 1.0);
          vec2 uv = to.xy / max(to.w, 1e-3) + gSlope * vec2(0.05, 0.09);
          float spread = (0.010 + 0.085 * gRough) * uMirrorOn;
          float jitter = gHash(gl_FragCoord.xy * 0.713) - 0.5;
          vec3 seen = vec3(0.0);
          float total = 0.0;
          for (int i = -4; i <= 4; i++) {
            float k = (float(i) + jitter) / 4.0;
            float w = exp(-k * k * 2.4);
            vec2 tap = uv + vec2(k * jitter * 0.004, k * spread * 1.7);
            seen += textureLod(uMirrorMap, tap, 1.0 + gRough * 7.0).rgb * w;
            total += w;
          }
          seen /= total;
          float grazing = 1.0 - saturate(dot(normalize(geometryNormal), geometryViewDir));
          float shine = 0.03 + 0.97 * gPow(grazing, 4.2);
          reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, seen * shine * gFilm, uMirrorOn);
        }
        reflectedLight.indirectSpecular *= mix(0.55, 1.0, uWet);
      }`,
  });
}

/** Everything laid in the plane of the road that is not the road. */
export function kerbMaterial(uniforms: WorldUniforms, colours: readonly [string, string]): MeshStandardMaterial {
  const [a, b] = colours.map((c) => new Color(c));
  return dress(new MeshStandardMaterial({ side: DoubleSide }), { ...uniforms, uKerbA: { value: a }, uKerbB: { value: b } }, {
    key: "kerb",
    glint: 0.12,
    vertexHead: "attribute float aDist; attribute float aEdge; varying float vDist; varying float vEdge;",
    vertexMain: "vDist = aDist; vEdge = aEdge;",
    head: /* glsl */ `
      ${GRIT}
      uniform vec3 uKerbA;
      uniform vec3 uKerbB;
      uniform float uPool;
      varying float vDist;
      varying float vEdge;
      vec4 gFine;`,
    colour: /* glsl */ `
      {
        gFine = grit(vWorld.xz, 1.3);
        float phase = fract(vDist / 2.4);
        float fw = max(fwidth(vDist / 2.4), 0.001);
        float band = smoothstep(0.5 - fw, 0.5 + fw, phase) * (1.0 - smoothstep(1.0 - fw, 1.0, phase));
        band = mix(band, 0.5, clamp(fw * 1.6 - 0.3, 0.0, 1.0));
        vec3 col = mix(uKerbA, uKerbB, band);
        // Tyres drag rubber over the near edge and knock the paint off the ridges.
        float black = (1.0 - smoothstep(0.1, 0.75, vEdge)) * (0.30 + 0.5 * texture2D(uGrit, vec2(vEdge, vDist / 40.0)).g);
        col = mix(col, vec3(0.045), clamp(black, 0.0, 0.6));
        col *= 0.62 + 0.5 * gFine.r;
        diffuseColor.rgb = col * mix(1.0, 0.62, uWet) * (1.0 - uMap * 0.6);
      }`,
    rough: "roughnessFactor = mix(0.66, 0.16, uWet);",
    normal: /* glsl */ `
      {
        // Ridged across, as the rulebook has it.
        float ridge = cos(vDist * 25.0) * (1.0 - smoothstep(0.03, 0.10, fwidth(vDist)));
        normal = tilt(normal, gFine.ba * 0.3 * (1.0 - 0.7 * uWet) + vec2(ridge * 0.16));
      }`,
    shade: `reflectedLight.indirectDiffuse += diffuseColor.rgb * distantLamps(vWorld, gPow(0.5 + 0.5 * cos(6.28318 * (vDist / uPool - 0.5)), 1.6)) * RECIPROCAL_PI;`,
  });
}

/** Colours of open ground. */
export interface Land {
  grass: string;
  /** Further off, unmown. */
  wild: string;
  gravel: string;
}

const GROWTH = /* glsl */ `
  uniform vec3 uGrass;
  uniform vec3 uWild;
  uniform vec3 uGravel;
  vec4 gTurf;
  /** Grass at a point: blotchy, worn, and mown in stripes if anybody cares. */
  vec3 turf(vec2 p, float mown) {
    gTurf = grit(p, 2.3);
    float slow = texture2D(uGrit, p / 47.0).g;
    float slower = texture2D(uGrit, p / 210.0).g;
    vec3 col = mix(uGrass * vec3(0.62, 0.70, 0.62), uGrass * vec3(1.42, 1.28, 1.30), smoothstep(0.2, 0.8, slow));
    col = mix(col, uGravel * 0.62, 0.42 * smoothstep(0.52, 0.72, slower));
    col *= 0.45 + 1.1 * gTurf.r;
    return col * 0.66 * (1.0 + 0.07 * mown);
  }
`;
const landUniforms = (land: Land) => ({
  uGrass: { value: new Color(land.grass) },
  uWild: { value: new Color(land.wild) },
  uGravel: { value: new Color(land.gravel) },
});

export function groundMaterial(uniforms: WorldUniforms, land: Land, relief: number, wooded: number): MeshStandardMaterial {
  const interval = relief > 60 ? 10 : relief > 25 ? 5 : 2.5;
  return dress(new MeshStandardMaterial({ roughness: 1 }), {
    ...uniforms, ...landUniforms(land), uInterval: { value: interval }, uWooded: { value: wooded },
  }, {
    key: "ground",
    glint: 0.08,
    vertexHead: "attribute float aWild; varying float vWild;",
    vertexMain: "vWild = aWild;",
    head: `${GRIT}\n${GROWTH}\nuniform float uInterval; uniform float uWooded; varying float vWild; float gCanopy;`,
    colour: /* glsl */ `
      {
        vec3 near = turf(vWorld.xz, sin(vWorld.x * 0.55 + vWorld.z * 0.32));
        float slow = texture2D(uGrit, vWorld.xz / 130.0).g;
        vec3 far = uWild * (0.55 + 0.9 * slow) * (0.6 + 0.8 * gTurf.r);
        // Woods too far off to plant, as the tops of their trees.
        float where = texture2D(uGrit, vWorld.xz / 610.0).g * 0.65 + texture2D(uGrit, vWorld.zx / 171.0).g * 0.35;
        gCanopy = smoothstep(0.0, 0.03, where - mix(0.72, 0.34, uWooded)) * smoothstep(0.25, 0.6, vWild);
        vec4 crowns = texture2D(uGrit, vWorld.xz / 260.0);
        gTurf = mix(gTurf, vec4(crowns.r, crowns.g, (crowns.ba - 0.502) * 5.0), gCanopy);
        far = mix(far, uWild * vec3(0.40, 0.46, 0.36) * (0.25 + 1.5 * crowns.r * crowns.r), gCanopy);
        diffuseColor.rgb = mix(near, far, vWild) * mix(1.0, 0.62, uWet);
      }`,
    rough: "roughnessFactor = mix(1.0, 0.72, uWet);",
    normal: "normal = tilt(normal, gTurf.ba * 0.8);",
    emissive: /* glsl */ `
      if (uMap > 0.0) {
        // Contours, the same visual language as the circuit pages' 3D view.
        float bands = vWorld.y / uInterval;
        float d = max(fwidth(bands), 1e-5);
        float f = fract(bands);
        float line = 1.0 - smoothstep(0.0, d * 1.3, min(f, 1.0 - f));
        line *= (1.0 - smoothstep(0.22, 0.7, d)) * smoothstep(0.5, 1.0, vWild);
        totalEmissiveRadiance += vec3(1.0, 0.42, 0.16) * line * 0.9 * uMap;
      }`,
    shade: "reflectedLight.indirectDiffuse += diffuseColor.rgb * distantLamps(vWorld, 0.0) * 0.5 * (1.0 - vWild) * RECIPROCAL_PI;",
    out: DIM,
  });
}

/** Run-off: grass and gravel at a permanent circuit, painted tarmac in a city. */
export function vergeMaterial(uniforms: WorldUniforms, land: Land, street: boolean): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ side: DoubleSide }), { ...uniforms, ...landUniforms(land) }, {
    key: `verge-${street}`,
    vertexHead: "attribute float aDist; attribute float aEdge; attribute vec2 aSpan; varying float vDist; varying float vOut; varying vec2 vSpan;",
    vertexMain: "vDist = aDist; vSpan = aSpan; vOut = aEdge * aSpan.x;",
    head: /* glsl */ `
      ${GRIT}
      ${GROWTH}
      uniform float uPool;
      varying float vDist;
      varying float vOut;
      varying vec2 vSpan;
      float gRough;
      float gBump;`,
    colour: /* glsl */ `
      {
        vec2 at = vWorld.xz;
        vec4 fine = grit(at, 1.7);
        float slow = texture2D(uGrit, at / 61.0).g;
        vec3 tarmac = mix(vec3(0.078, 0.077, 0.076), vec3(0.128, 0.125, 0.118), slow) * (0.62 + 0.76 * fine.r);
        gRough = 0.92; gBump = 0.5; gTurf = fine;
        ${street ? /* glsl */ `
        // Grime against the wall.
        tarmac *= 1.0 - 0.45 * (1.0 - smoothstep(0.0, 0.8, vSpan.x - vOut));
        diffuseColor.rgb = tarmac;` : /* glsl */ `
        vec3 grass = turf(at, smoothstep(-0.25, 0.25, sin(vDist * 0.42)) * 2.0 - 1.0);
        vec4 stones = grit(at, 3.1);
        vec3 gravel = uGravel * (0.45 + 1.05 * stones.r) * (0.85 + 0.3 * slow);
        float ragged = (fine.g - 0.5) * 0.9 + (fine.r - 0.5) * 0.3;
        float bed = smoothstep(2.6, 2.75, vOut + ragged * 0.3) * smoothstep(0.35, 0.6, vSpan.y + ragged * 0.2);
        float apron = 1.0 - smoothstep(1.75, 1.95, vOut + ragged * 0.35);
        vec3 beyond = mix(grass, gravel, bed);
        diffuseColor.rgb = mix(beyond, tarmac, apron);
        gBump = mix(mix(0.8, 1.2, bed), 0.5, apron);`}
        diffuseColor.rgb *= mix(1.0, 0.50, uWet);
        gRough = mix(gRough, ${street ? "0.22" : "mix(0.62, 0.24, 1.0 - smoothstep(1.75, 1.95, vOut))"}, uWet);
      }`,
    rough: "roughnessFactor = gRough;",
    normal: "normal = tilt(normal, gTurf.ba * gBump * (1.0 - 0.6 * uWet));",
    shade: `reflectedLight.indirectDiffuse += diffuseColor.rgb * distantLamps(vWorld, gPow(0.5 + 0.5 * cos(6.28318 * (vDist / uPool - 0.5)), 1.6)) * RECIPROCAL_PI;`,
    out: DIM,
  });
}

/** The barrier: concrete with hoardings on it, or three rails of steel. */
export function wallMaterial(uniforms: WorldUniforms, boards: Texture, street: boolean): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ side: DoubleSide }), { ...uniforms, uBoards: { value: boards } }, {
    key: `wall-${street}`,
    vertexHead: "attribute float aDist; attribute float aEdge; attribute vec2 aSpan; varying float vDist; varying float vUp; varying vec2 vSpan;",
    vertexMain: "vDist = aDist; vSpan = aSpan; vUp = aEdge * aSpan.x - 1.2;",
    head: /* glsl */ `
      ${GRIT}
      uniform sampler2D uBoards;
      varying float vDist;
      varying float vUp;
      varying vec2 vSpan;
      float gRough;
      float gMetal;
      float gBoard;
      float gRib;`,
    colour: /* glsl */ `
      {
        vec4 fine = texture2D(uGrit, vec2(vDist, vUp) / 2.4);
        float slow = texture2D(uGrit, vec2(vDist / 23.0, vUp / 9.0)).g;
        float tall = vSpan.x - 1.2;
        float block = fract(vDist / 4.0) * 4.0;
        float px = max(fwidth(vDist), 0.004);
        float joint = 1.0 - (1.0 - smoothstep(0.012, 0.012 + px, min(block, 4.0 - block))) * clamp(0.024 / px, 0.0, 1.0);
        gMetal = 0.0; gRib = 0.0;
        ${street ? /* glsl */ `
        vec3 col = mix(vec3(0.27, 0.262, 0.25), vec3(0.40, 0.39, 0.37), slow) * (0.72 + 0.5 * fine.r);
        // Rain streaks down it, tyre marks along it.
        col *= 1.0 - 0.32 * smoothstep(0.45, 0.8, texture2D(uGrit, vec2(vDist * 0.45, vUp * 0.04)).r) * smoothstep(0.0, tall, vUp);
        col *= 1.0 - 0.5 * smoothstep(0.62, 0.72, texture2D(uGrit, vec2(vDist / 30.0, vUp * 0.8)).r) * step(vUp, 0.55);
        gRough = 0.86;` : /* glsl */ `
        // Two waves to a rail, three rails to a barrier.
        float rail = vUp / 0.31;
        gRib = cos(fract(rail) * 12.566) * 0.8;
        float gap = 1.0 - smoothstep(0.0, 0.05, min(fract(rail), 1.0 - fract(rail)));
        vec3 col = vec3(0.42, 0.43, 0.44) * (0.75 + 0.35 * slow) * (0.86 + 0.2 * fine.r) * (1.0 - 0.8 * gap);
        gRough = 0.42; gMetal = 0.72;`}
        col *= joint;
        // Hoardings hang in runs, not one here and one there.
        float each = 8.0;
        float at = vDist / each;
        float run = step(${street ? "0.46" : "0.62"}, gHash(vec2(floor(at / 5.0), 9.0 + vSpan.y)));
        float up = (vUp - 0.08) / (tall - 0.14);
        gBoard = run * step(0.0, up) * step(up, 1.0);
        if (gBoard > 0.0) {
          float pick = floor(gHash(vec2(floor(at), 3.0 + vSpan.y)) * ${(BOARD_COLUMNS * BOARD_ROWS).toFixed(1)});
          float along = vSpan.y > 0.0 ? 1.0 - fract(at) : fract(at);
          vec2 cell = vec2(mod(pick, ${BOARD_COLUMNS}.0), floor(pick / ${BOARD_COLUMNS}.0));
          vec2 uv = vec2((cell.x + along) / ${BOARD_COLUMNS}.0, 1.0 - (cell.y + 1.0 - up) / ${BOARD_ROWS}.0);
          // Asked for by hand, or the jump from panel to panel picks the smallest copy.
          vec2 step_ = vec2(1.0 / ${BOARD_COLUMNS}.0 / each, 1.0 / ${BOARD_ROWS}.0 / (tall - 0.14));
          vec3 print = textureGrad(uBoards, uv, dFdx(vec2(vDist, vUp)) * step_, dFdy(vec2(vDist, vUp)) * step_).rgb;
          col = print * 0.82 * (0.86 + 0.2 * fine.r) * mix(1.0, joint, 0.5);
          gRough = 0.36; gMetal = 0.0; gRib = 0.0;
        }
        // Dirt thrown up along the bottom.
        col *= 1.0 - 0.45 * (1.0 - smoothstep(0.0, 0.35, vUp)) * (0.5 + slow);
        diffuseColor.rgb = col;
      }`,
    rough: "roughnessFactor = mix(gRough, gRough * 0.45, uWet); metalnessFactor = gMetal;",
    normal: "normal = normalize(normal + (viewMatrix * vec4(0.0, gRib, 0.0, 0.0)).xyz);",
    emissive: "totalEmissiveRadiance += diffuseColor.rgb * gBoard * uLit * 0.55;",
    out: DIM,
  });
}

/** Catch fencing: posts, cables and mesh, thinning to a haze with distance. */
export function fenceMaterial(uniforms: WorldUniforms): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({
    side: DoubleSide, transparent: true, depthWrite: false, roughness: 0.5, metalness: 0.5,
  }), uniforms, {
    key: "fence",
    vertexHead: "attribute float aDist; attribute float aEdge; attribute vec2 aSpan; varying float vDist; varying float vUp;",
    vertexMain: "vDist = aDist; vUp = aEdge * aSpan.x;",
    head: /* glsl */ `
      uniform float uMap;
      varying float vDist;
      varying float vUp;
      /** Share of a pixel covered by wires \`w\` thick, \`every\` apart. */
      float wires(float d, float every, float w) {
        float px = max(fwidth(d), 1e-5);
        float near = abs(fract(d / every + 0.5) - 0.5) * every;
        float sharp = 1.0 - smoothstep(w * 0.5, w * 0.5 + px, near);
        return mix(sharp * min(1.0, w / px), w / every, smoothstep(every * 0.3, every * 0.9, px));
      }`,
    colour: /* glsl */ `
      {
        float post = wires(vDist, 4.0, 0.11);
        float cable = wires(vUp, 0.56, 0.026);
        float mesh = max(wires(vDist + vUp, 0.085, 0.006), wires(vDist - vUp, 0.085, 0.006));
        float cover = 1.0 - (1.0 - post) * (1.0 - cable) * (1.0 - mesh * 0.8);
        diffuseColor.rgb = mix(vec3(0.24, 0.25, 0.26), vec3(0.12, 0.125, 0.13), post);
        diffuseColor.a = cover * (1.0 - 0.9 * uMap);
      }`,
    out: DIM,
    lamps: false,
    shade: "reflectedLight.indirectDiffuse += diffuseColor.rgb * uLampsOn * 0.5;",
  });
}

export function cityMaterial(uniforms: WorldUniforms, sky: Texture): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ side: DoubleSide }), { ...uniforms, uSky: { value: sky } }, {
    key: "city",
    vertexHead: "attribute float aSeed; flat varying float vSeed; varying vec2 vFace; varying vec3 vOut;",
    vertexMain: "vSeed = aSeed; vFace = uv; vOut = normal;",
    // flat: an interpolated seed differs in its last bits from pixel to pixel, and
    // hashing it turns every window into static.
    head: /* glsl */ `
      ${GRIT}
      uniform sampler2D uSky;
      flat varying float vSeed;
      varying vec2 vFace;
      varying vec3 vOut;
      float gPane;
      vec3 gInside;`,
    colour: /* glsl */ `
      {
        float kind = fract(vSeed * 13.7);
        bool tower = kind > 0.62;
        vec2 size = tower ? vec2(1.5, 3.6) : vec2(1.8 + vSeed * 1.1, 3.2);
        vec2 cell = vFace / size;
        vec2 id = floor(cell);
        vec2 f = fract(cell);
        vec2 px = max(fwidth(cell), 1e-4);
        vec4 rim = tower ? vec4(0.04, 0.96, 0.10, 0.94) : vec4(0.20, 0.80, 0.28, 0.80);
        float sharp = smoothstep(rim.x - px.x, rim.x + px.x, f.x) * (1.0 - smoothstep(rim.y - px.x, rim.y + px.x, f.x))
                    * smoothstep(rim.z - px.y, rim.z + px.y, f.y) * (1.0 - smoothstep(rim.w - px.y, rim.w + px.y, f.y));
        // Past the point where a window is a pixel, show the average instead of
        // a crawling field of dots.
        float detail = 1.0 - clamp(max(px.x, px.y) * 1.5 - 0.25, 0.0, 1.0);
        gPane = mix((rim.y - rim.x) * (rim.w - rim.z), sharp, detail);
        float grime = texture2D(uGrit, vFace / 19.0).g;
        vec3 render = kind < 0.22 ? vec3(0.42, 0.37, 0.30) : kind < 0.42 ? vec3(0.36, 0.35, 0.34)
                    : kind < 0.62 ? vec3(0.50, 0.48, 0.44) : vec3(0.16, 0.18, 0.20);
        render *= (0.42 + 0.62 * grime) * (0.7 + 0.45 * fract(vSeed * 71.0));
        // Rain has run down it for years; floors show as a line, the street end is darker.
        render *= 0.80 + 0.34 * texture2D(uGrit, vec2(vFace.x / 5.3, vFace.y / 47.0)).r;
        render *= 1.0 - 0.38 * detail * (1.0 - smoothstep(0.035, 0.035 + px.y, f.y));
        render *= mix(0.62, 1.0, smoothstep(0.0, 3.4, vFace.y));
        // From far off the windows run together. Wings and storeys do not.
        vec2 wing = floor(vFace / vec2(13.0, 9.6));
        float apart = 1.0 - clamp(fwidth(vFace.x) / 5.0, 0.0, 1.0);
        render *= mix(1.0, 0.68 + 0.6 * gHash(wing + vSeed * 13.0), 0.75 * apart * (1.0 - 0.6 * detail));
        // By day a window is a dark room, or a blind somebody has left down.
        float hung = gHash(id * 2.3 + vSeed * 29.0);
        float blind = step(1.0 - hung * 1.25, (f.y - rim.z) / (rim.w - rim.z)) * step(0.42, hung);
        vec3 pane = mix(vec3(0.014, 0.018, 0.022), vec3(0.20, 0.19, 0.17) * (0.5 + 0.8 * fract(hung * 57.0)), blind * detail);
        pane = mix(pane, vec3(0.05, 0.052, 0.052), 0.6 * (1.0 - detail));
        diffuseColor.rgb = mix(render, pane, gPane);

        float roll = gHash(id + vSeed * vec2(917.0, 373.0));
        float share = mix(0.07, 0.34, fract(vSeed * 7.3));
        float lit = step(1.0 - share, roll);
        // Some are bright, most are not. Lights hang from the ceiling, blinds
        // hang to different heights, and there is a frame down the middle.
        float level = 0.10 + 0.90 * gPow(gHash(id * 1.7 + vSeed * 51.0), 2.4);
        float drop = gHash(id * 3.1 + vSeed * 17.0);
        float room = mix(0.30, 1.35, smoothstep(rim.z, rim.w, f.y)) * (0.75 + 0.5 * texture2D(uGrit, vFace / 2.1 + vSeed).g);
        room *= mix(1.0, 0.42, step(1.0 - drop * 0.8, (f.y - rim.z) / (rim.w - rim.z)) * step(0.45, drop));
        room *= 1.0 - 0.8 * (1.0 - smoothstep(0.02, 0.035, abs(f.x - 0.5)));
        level *= mix(0.8, room, detail);
        float shown = mix(share * 0.45, sharp * lit * level, detail);
        vec3 warm = mix(vec3(1.0, 0.64, 0.33), vec3(1.0, 0.86, 0.68), gHash(id + 4.0));
        gInside = mix(warm, vec3(0.72, 0.86, 1.0), step(0.72, fract(vSeed * 99.0)))
          * shown * smoothstep(0.0, 3.0, vFace.y) * (1.0 - uDay * 0.94);
      }`,
    rough: "roughnessFactor = mix(0.88, 0.10, gPane); metalnessFactor = 0.0;",
    emissive: "totalEmissiveRadiance += gInside * 0.8;",
    shade: /* glsl */ `
      {
        // Glass gives back the sky it faces, a little wavy.
        vec3 view = normalize(vWorld - cameraPosition);
        vec3 out_ = normalize(vOut + 1e-5);
        out_ *= sign(-dot(view, out_));
        vec3 away = reflect(view, normalize(out_ + (gHash(floor(vFace / 2.4)) - 0.5) * 0.02));
        away.y = abs(away.y);
        vec2 uv = vec2(atan(away.z, away.x) * 0.15915494 + 0.5, asin(clamp(away.y, -1.0, 1.0)) * 0.31830989 + 0.5);
        float glint = 0.10 + 0.80 * gPow(1.0 - abs(dot(view, out_)), 3.0);
        reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, textureLod(uSky, uv, 3.0).rgb * glint, gPane);
        reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(1.0, 0.72, 0.45) * (1.0 - uDay) * 0.12 * exp(-vFace.y / 9.0);
      }`,
    out: DIM,
    lamps: false,
  });
}

/** People, in rows of cut-outs, with the odd camera going off after dark. */
export function crowdMaterial(uniforms: WorldUniforms, people: Texture): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ side: DoubleSide, roughness: 0.95, alphaTest: 0.4 }), { ...uniforms, uPeople: { value: people } }, {
    key: "crowd",
    vertexHead: "attribute float aS; attribute float aRow; varying vec2 vSeat; varying float vS; varying float vRow;",
    vertexMain: "vSeat = uv; vS = aS; vRow = aRow + aS * 0.37;",
    head: /* glsl */ `
      ${AHEAD}
      ${GRIT}
      uniform sampler2D uPeople;
      varying vec2 vSeat;
      varying float vS;
      varying float vRow;
      float gFlash;`,
    colour: /* glsl */ `
      {
        float row = floor(vRow);
        float excited = exp(-abs(aheadOf(vS)) / 70.0);
        float shift = gHash(vec2(row, 2.0));
        float person = floor(vSeat.x / 0.56 + shift * 40.0);
        float bob = excited * 0.07 * abs(sin(uTime * 6.0 + gHash(vec2(person, row)) * 6.28));
        vec2 uv = vec2(vSeat.x / (0.56 * ${CROWD_SEATS}.0) + shift, (floor(gHash(vec2(row, 5.0)) * ${CROWD_ROWS}.0) + clamp(vSeat.y - bob, 0.01, 0.99)) / ${CROWD_ROWS}.0);
        vec4 who = texture2D(uPeople, uv);
        // Cut-outs thin away to nothing as they shrink; keep them their size.
        float px = max(fwidth(vSeat.x) * 1.9, 0.0);
        vec3 worn = mix(vec3(dot(who.rgb, vec3(0.3, 0.6, 0.1))), who.rgb, 0.62);
        diffuseColor = vec4(worn * 0.62, clamp(who.a * (1.0 + px * 3.0), 0.0, 1.0));
        float tick = floor(uTime * 7.0 + gHash(vec2(person, row * 3.1)) * 40.0);
        gFlash = step(1.0 - (0.0004 + 0.006 * excited), gHash(vec2(person * 0.71 + tick * 0.137, row))) * (1.0 - uDay);
        // A phone held up, not a person on fire.
        vec2 hand = vec2(fract(vSeat.x / 0.56 + shift * 40.0) - 0.5, (vSeat.y - 0.62) * 2.2);
        gFlash *= (1.0 - smoothstep(0.05, 0.16, length(hand)));
      }`,
    emissive: "totalEmissiveRadiance += vec3(0.95, 0.97, 1.0) * gFlash * 26.0;",
    // The roof lights shine down on them.
    shade: "reflectedLight.indirectDiffuse += diffuseColor.rgb * LAMP_TINT * uLit * 0.42 * RECIPROCAL_PI;",
    out: DIM,
  });
}

/** Steel and concrete that needs nothing said about it. */
export function plainMaterial(uniforms: WorldUniforms, colour: string, roughness: number, metalness = 0): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ color: colour, roughness, metalness, side: DoubleSide }), uniforms, {
    key: "plain",
    head: GRIT,
    colour: "diffuseColor.rgb *= 0.8 + 0.4 * texture2D(uGrit, (vWorld.xz + vWorld.y) / 5.3).g;",
    rough: "roughnessFactor *= mix(1.0, 0.5, uWet);",
    out: DIM,
  });
}

/**
 * What a grandstand is made of. Dark in under the seats, stained where the rain
 * runs down it, and clad in ribbed sheet along the top of its back.
 */
export function standMaterial(uniforms: WorldUniforms): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ color: "#8d8b86", roughness: 0.85, side: DoubleSide }), uniforms, {
    key: "stand",
    vertexHead: "varying vec3 vPart; varying vec3 vFacing;",
    vertexMain: "vPart = position; vFacing = normal;",
    head: `${GRIT}\nvarying vec3 vPart; varying vec3 vFacing;`,
    colour: /* glsl */ `
      {
        float runs = texture2D(uGrit, vec2((vPart.x + vPart.z) / 7.0, vPart.y / 60.0) + vWorld.xz * 0.0003).g;
        diffuseColor.rgb *= 0.74 + 0.5 * texture2D(uGrit, (vWorld.xz + vWorld.y) / 5.3).g * mix(1.0, runs * 1.5, 0.6);
        float clad = step(${(STAND_HEIGHT - 4.05).toFixed(2)}, vPart.y) * step(vPart.z, ${(0.72 - STAND_DEPTH).toFixed(2)}) * step(0.5, abs(vFacing.z)) * step(vPart.y, ${(STAND_HEIGHT - 0.38).toFixed(2)});
        float seen = 1.0 - smoothstep(0.1, 0.35, fwidth(vPart.x));
        float rib = 0.5 + 0.5 * sin(vPart.x * 18.0);
        float sheet = gHash(vec2(floor(vPart.x / 1.9), 3.0));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.30, 0.325, 0.34) * (0.86 + 0.2 * sheet) * mix(1.0, 0.72 + 0.4 * rib, seen) * (0.8 + 0.4 * runs), clad);
      }`,
    rough: "roughnessFactor *= mix(1.0, 0.5, uWet);",
    shade: /* glsl */ `
      {
        float seat = vPart.z > -7.9 ? 1.2 - (vPart.z + 0.5) * 0.61 : 8.6 - (vPart.z + 7.6) * 0.756;
        float under = smoothstep(0.0, 1.2, seat - vPart.y) * smoothstep(0.0, 5.0, vPart.z + ${(STAND_DEPTH - 0.6).toFixed(1)});
        reflectedLight.indirectDiffuse *= 1.0 - 0.78 * under;
        reflectedLight.indirectSpecular *= 1.0 - 0.9 * under;
      }`,
    out: DIM,
  });
}

/** A printed board. Lit from behind after dark if `glow` says so. */
export function signMaterial(uniforms: WorldUniforms, map: Texture, glow: number): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ map, roughness: 0.45, side: DoubleSide }), { ...uniforms, uGlowing: { value: glow } }, {
    key: "sign",
    head: "uniform float uMap; uniform float uLit; uniform float uGlowing;",
    emissive: "totalEmissiveRadiance += diffuseColor.rgb * uLit * uGlowing;",
    out: DIM,
  });
}

/** Lamps in their housings: glass by day, too bright to look at by night. */
export function lampMaterial(uniforms: WorldUniforms, strength: number, on: "uLampsOn" | "uLit"): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ color: "#8d9196", roughness: 0.2, metalness: 0.4 }), { ...uniforms, uStrength: { value: strength } }, {
    key: `lamp-${on}`,
    head: "uniform float uMap; uniform float uLit; uniform float uStrength;",
    emissive: `totalEmissiveRadiance += LAMP_TINT * ${on} * uStrength * (1.0 - 0.9 * uMap);`,
    lamps: false,
  });
}

/* ------------------------------------------------------------------ */

/** Turn a flat card to face whoever is looking, leaning back as they climb. */
const TURN = /* glsl */ `
  {
    vec3 root = instanceMatrix[3].xyz;
    vec3 to = FACING;
    vec3 side = normalize(vec3(to.z, 0.0, -to.x) + vec3(1e-4, 0.0, 0.0));
    vec3 back = normalize(vec3(-to.x, 0.0, -to.z) + vec3(1e-4, 0.0, 0.0));
    float lean = clamp(to.y / max(length(to), 1e-3), 0.0, 1.0) * 0.85;
    transformed = side * position.x + (vec3(0.0, 1.0, 0.0) * sqrt(1.0 - lean * lean) + back * lean) * position.y;
    transformed.y += lean * 0.12;
  }
`;

export function treeMaterial(uniforms: WorldUniforms, trees: Texture): { material: MeshStandardMaterial; shadow: MeshDepthMaterial } {
  const own = { ...uniforms, uTrees: { value: trees } };
  const material = dress(new MeshStandardMaterial({ roughness: 1, side: DoubleSide, alphaTest: 0.42 }), own, {
    key: "tree",
    vertexHead: "attribute vec2 aTree; varying vec2 vCard; varying float vTone;",
    vertexMain: /* glsl */ `
      ${TURN.replace("FACING", "cameraPosition - root")}
      vCard = vec2((aTree.x + uv.x) / ${TREE_CELLS}.0, uv.y);
      vTone = aTree.y;
      {
        // Lit like the rounded thing it stands for, not the card it is.
        vec3 to = normalize(cameraPosition - instanceMatrix[3].xyz);
        vec3 side = normalize(vec3(to.z, 0.0, -to.x) + vec3(1e-4, 0.0, 0.0));
        vNormal = normalize((viewMatrix * vec4(side * position.x * 1.1 + vec3(0.0, 0.35 + position.y * 0.6, 0.0) + to * 0.5, 0.0)).xyz);
      }`,
    head: "uniform sampler2D uTrees; uniform float uMap; varying vec2 vCard; varying float vTone;",
    colour: /* glsl */ `
      {
        vec4 leaf = texture2D(uTrees, vCard);
        // Held at the same cover however small it gets, or woods thin out with distance.
        float px = max(fwidth(vCard.x) * ${TREE_CELLS * 512}.0, 1.0);
        diffuseColor = vec4(mix(vec3(dot(leaf.rgb, vec3(0.3, 0.6, 0.1))), leaf.rgb, 0.74) * (0.46 + 0.42 * vTone), clamp(leaf.a * (1.0 + log2(px) * 0.28), 0.0, 1.0));
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.25, 1.03, 0.72), vTone * 0.3);
      }`,
    normal: "normal = normalize(vNormal);",
    shade: /* glsl */ `
      {
        // Light comes through leaves as well as off them.
        vec3 view = normalize(vWorld - cameraPosition);
        float through = gPow(max(dot(view, uSunDir), 0.0), 3.0);
        reflectedLight.directDiffuse += diffuseColor.rgb * uSunLight * through * 0.22;
        reflectedLight.indirectDiffuse *= 0.55 + 0.6 * vCard.y;
      }`,
    out: DIM,
  });
  const shadow = new MeshDepthMaterial({ depthPacking: RGBADepthPacking, alphaTest: 0.42, side: DoubleSide });
  shadow.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, own);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 aTree; varying vec2 vCard; uniform vec3 uSunDir;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>\n${TURN.replace("FACING", "uSunDir * vec3(1.0, 0.0, 1.0)")}\nvCard = vec2((aTree.x + uv.x) / ${TREE_CELLS}.0, uv.y);`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D uTrees; varying vec2 vCard;")
      .replace("#include <alphatest_fragment>", "diffuseColor.a = texture2D(uTrees, vCard).a;\n#include <alphatest_fragment>");
  };
  shadow.customProgramCacheKey = () => "ghost-tree-shadow";
  return { material, shadow };
}
