/**
 * Shaders for the Ghost Lap world.
 *
 * Every material shares one set of uniforms, which is how the world reacts to
 * the car: `uHero` is how far round the lap it is, and light strips, road edges
 * and the crowd all brighten around that point. Patching MeshStandardMaterial
 * keeps three's lights and fog; only genuinely unlit things are ShaderMaterials.
 */

import {
  AdditiveBlending,
  BackSide,
  Color,
  DoubleSide,
  MeshStandardMaterial,
  ShaderMaterial,
  type IUniform,
} from "three";

export type RoadPaint = "none" | "pedals" | "speed" | "guide";
const PAINT_INDEX: Record<RoadPaint, number> = { none: 0, pedals: 1, speed: 2, guide: 3 };

export interface WorldUniforms {
  [key: string]: IUniform;
  uTime: IUniform<number>;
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
}

export function createWorldUniforms(length: number, accent: string): WorldUniforms {
  return {
    uTime: { value: 0 },
    uHero: { value: 0 },
    uLength: { value: length },
    uAccent: { value: new Color(accent) },
    uPaint: { value: 0 },
    uSpeed: { value: 0 },
    uBrakeRate: { value: 30 },
    uPool: { value: 46 },
    uMap: { value: 0 },
  };
}

export function setPaint(uniforms: WorldUniforms, paint: RoadPaint) {
  uniforms.uPaint.value = PAINT_INDEX[paint];
}

/*
 * `gPow` everywhere, never `pow`. GLSL leaves pow() undefined below zero and
 * drivers return NaN, and one NaN pixel goes through the bloom chain and turns
 * the whole frame black.
 */
const POW = /* glsl */ `
  float gPow(float x, float e) { return pow(max(x, 1e-6), e); }
`;

const NOISE = /* glsl */ `
  float gHash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float gNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(gHash(i), gHash(i + vec2(1.0, 0.0)), f.x),
      mix(gHash(i + vec2(0.0, 1.0)), gHash(i + vec2(1.0, 1.0)), f.x),
      f.y
    );
  }
`;

/** Signed metres from the hero to a point on the lap, the short way round. */
const AHEAD = /* glsl */ `
  uniform float uTime;
  uniform float uHero;
  uniform float uLength;
  uniform vec3 uAccent;
  float aheadOf(float dist) {
    return mod(dist - uHero + uLength * 0.5, uLength) - uLength * 0.5;
  }
  float nearHero(float dist, float reach) {
    float d = aheadOf(dist);
    return exp(-abs(d) / (d > 0.0 ? reach * 1.7 : reach));
  }
`;

type Patch = Parameters<MeshStandardMaterial["onBeforeCompile"]>[0];

function inject(
  shader: Patch,
  uniforms: WorldUniforms,
  parts: { vertexHead: string; vertexMain: string; fragmentHead: string; color?: string; emissive?: string; rough?: string },
) {
  Object.assign(shader.uniforms, uniforms);
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", `#include <common>\n${parts.vertexHead}`)
    .replace("#include <begin_vertex>", `#include <begin_vertex>\n${parts.vertexMain}`);
  shader.fragmentShader = shader.fragmentShader.replace(
    "#include <common>",
    `#include <common>\n${POW}\n${NOISE}\n${AHEAD}\n${parts.fragmentHead}`,
  );
  if (parts.color) {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <color_fragment>",
      `#include <color_fragment>\n${parts.color}`,
    );
  }
  if (parts.rough) {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <roughnessmap_fragment>",
      `#include <roughnessmap_fragment>\n${parts.rough}`,
    );
  }
  if (parts.emissive) {
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <emissivemap_fragment>",
      `#include <emissivemap_fragment>\n${parts.emissive}`,
    );
  }
}

/* ------------------------------------------------------------------ */

export function roadMaterial(uniforms: WorldUniforms): MeshStandardMaterial {
  const material = new MeshStandardMaterial({
    color: "#ffffff",
    roughness: 0.62,
    metalness: 0,
    side: DoubleSide,
  });
  material.onBeforeCompile = (shader) =>
    inject(shader, uniforms, {
      vertexHead: /* glsl */ `
        attribute float aDist;
        attribute float aLat;
        attribute vec4 aRoad;
        attribute vec3 aPole;
        varying float vDist;
        varying float vLat;
        varying vec4 vRoad;
        varying vec3 vPole;
        varying vec2 vGround;`,
      vertexMain: /* glsl */ `
        vDist = aDist; vLat = aLat; vRoad = aRoad; vPole = aPole; vGround = position.xz;`,
      fragmentHead: /* glsl */ `
        uniform float uPaint;
        uniform float uSpeed;
        uniform float uBrakeRate;
        uniform float uPool;
        uniform float uMap;
        varying float vDist;
        varying float vLat;
        varying vec4 vRoad;
        varying vec3 vPole;
        varying vec2 vGround;
        float gWhite;
        float gPool;
        vec4 gPaint;

        vec3 speedRamp(float t) {
          vec3 slow = vec3(0.16, 0.10, 0.95);
          vec3 mid = vec3(1.0, 0.16, 0.10);
          vec3 fast = vec3(1.0, 0.86, 0.30);
          return t < 0.5 ? mix(slow, mid, smoothstep(0.0, 0.5, t))
                         : mix(mid, fast, smoothstep(0.5, 1.0, t));
        }`,
      color: /* glsl */ `
        {
          float fine = gNoise(vGround * 7.0);
          float broad = gNoise(vGround * 0.16);
          float off = vLat - vRoad.z;
          float rubber = exp(-off * off / 3.4);
          vec3 tarmac = mix(vec3(0.060, 0.056, 0.054), vec3(0.090, 0.084, 0.080), broad);
          tarmac *= 0.82 + 0.36 * fine;
          tarmac *= 1.0 - 0.42 * rubber;

          float fw = max(fwidth(vLat), 0.004);
          float inside = min(vRoad.x + vLat, vRoad.y - vLat);
          gWhite = smoothstep(0.42 + fw, 0.42 - fw * 0.2, inside)
                 * smoothstep(0.16 - fw, 0.16 + fw * 0.2, inside);
          // Thinner than a pixel, the line should get dimmer, not shimmer.
          gWhite *= clamp(0.26 / fw, 0.25, 1.0);

          // Chequered line, one car length deep.
          float fromLine = min(vDist, uLength - vDist);
          float onLine = 1.0 - smoothstep(0.78, 0.82, fromLine);
          vec2 square = floor(vec2(vDist > uLength * 0.5 ? vDist - uLength : vDist, vLat) / 0.4);
          float check = mod(square.x + square.y, 2.0);
          vec3 painted = mix(tarmac, vec3(0.72, 0.69, 0.64), gWhite);
          painted = mix(painted, vec3(check * 0.8 + 0.02), onLine);

          float phase = 0.5 + 0.5 * cos(6.28318 * (vDist / uPool - 0.5));
          gPool = gPow(phase, 1.6);
          diffuseColor.rgb = painted * (0.85 + 0.75 * gPool);

          // The line on the road.
          gPaint = vec4(0.0);
          if (uPaint > 0.5) {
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
          diffuseColor.rgb = mix(diffuseColor.rgb, gPaint.rgb * 0.25, gPaint.a * 0.8);
        }`,
      rough: /* glsl */ `roughnessFactor = mix(roughnessFactor, 0.42, exp(-(vLat - vRoad.z) * (vLat - vRoad.z) / 3.4) * 0.8);`,
      emissive: /* glsl */ `
        {
          float close = nearHero(vDist, 42.0);
          totalEmissiveRadiance += vec3(0.95, 0.90, 0.82) * gWhite * (0.05 + 0.30 * gPool);
          totalEmissiveRadiance += uAccent * gWhite * close * 0.85;
          totalEmissiveRadiance += diffuseColor.rgb * (0.10 + gPool * 0.45);
          totalEmissiveRadiance += gPaint.rgb * gPaint.a * 1.15;
          totalEmissiveRadiance += speedRamp(clamp(vPole.x, 0.0, 1.0)) * uMap * 1.1;
        }`,
    });
  return material;
}

export function kerbMaterial(uniforms: WorldUniforms): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ roughness: 0.55, metalness: 0, side: DoubleSide });
  material.onBeforeCompile = (shader) =>
    inject(shader, uniforms, {
      vertexHead: "attribute float aDist; varying float vDist;",
      vertexMain: "vDist = aDist;",
      fragmentHead: "varying float vDist; float gBand;",
      color: /* glsl */ `
        {
          float phase = fract(vDist / 2.6);
          float fw = max(fwidth(vDist / 2.6), 0.001);
          gBand = smoothstep(0.5 - fw, 0.5 + fw, phase) * (1.0 - smoothstep(1.0 - fw, 1.0, phase));
          gBand = mix(gBand, 0.5, clamp(fw * 1.6 - 0.3, 0.0, 1.0));
          diffuseColor.rgb = mix(vec3(0.62, 0.030, 0.018), vec3(0.74, 0.70, 0.65), gBand);
        }`,
      emissive: "totalEmissiveRadiance += diffuseColor.rgb * (0.16 + 0.5 * nearHero(vDist, 30.0));",
    });
  return material;
}

export function wallMaterial(uniforms: WorldUniforms, street: boolean): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ roughness: 0.8, metalness: 0.1, side: DoubleSide });
  material.onBeforeCompile = (shader) =>
    inject(shader, uniforms, {
      vertexHead: "attribute float aDist; attribute float aEdge; varying float vDist; varying float vEdge;",
      vertexMain: "vDist = aDist; vEdge = aEdge;",
      fragmentHead: "varying float vDist; varying float vEdge; float gPanel;",
      color: /* glsl */ `
        {
          // Panels of slightly different grey, with a dark joint between them.
          float along = vDist / ${street ? "6.0" : "4.0"};
          float joint = smoothstep(0.0, 0.03, fract(along)) * (1.0 - smoothstep(0.97, 1.0, fract(along)));
          gPanel = gHash(vec2(floor(along), 3.0));
          vec3 base = mix(vec3(0.060, 0.056, 0.052), vec3(0.115, 0.108, 0.100), gPanel);
          diffuseColor.rgb = base * mix(0.55, 1.0, joint) * (0.45 + 0.55 * vEdge);
          // Some panels carry a slab of accent colour, like trackside hoardings.
          float hoarding = step(${street ? "0.80" : "0.74"}, gHash(vec2(floor(along / 3.0), 9.0)));
          diffuseColor.rgb = mix(diffuseColor.rgb, uAccent * 0.32, hoarding * 0.75 * step(0.45, vEdge));
        }`,
      emissive: "totalEmissiveRadiance += diffuseColor.rgb * (0.10 + 1.1 * nearHero(vDist, 26.0));",
    });
  return material;
}

/** The light strip on top of the barrier. Runs with the car. */
export function stripMaterial(uniforms: WorldUniforms): ShaderMaterial {
  return new ShaderMaterial({
    side: DoubleSide,
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aDist;
      varying float vDist;
      varying float vDepth;
      void main() {
        vDist = aDist;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      ${AHEAD}
      uniform float uMap;
      varying float vDist;
      varying float vDepth;
      void main() {
        float run = nearHero(vDist, 55.0) * (1.0 - uMap);
        float idle = 0.10 + 0.05 * sin(vDist * 0.05 - uTime * 1.6);
        vec3 col = mix(vec3(1.0, 0.45, 0.16), uAccent, clamp(run * 1.4, 0.0, 1.0));
        float fade = exp(-vDepth / 1500.0);
        gl_FragColor = vec4(col * (idle + run * 2.4) * fade, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

export interface Mood {
  id: string;
  zenith: string;
  horizon: string;
  glow: string;
  ground: string;
  fog: string;
  key: string;
  keyIntensity: number;
  ambient: number;
  stars: number;
  /** Colour of open country. */
  land: string;
  verge: string;
}

export function groundMaterial(uniforms: WorldUniforms, mood: Mood, relief: number): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ roughness: 1, metalness: 0 });
  const land = new Color(mood.land);
  const verge = new Color(mood.verge);
  const interval = relief > 60 ? 10 : relief > 25 ? 5 : 2.5;
  material.onBeforeCompile = (shader) => {
    inject(shader, uniforms, {
      vertexHead: "attribute float aWild; varying float vWild; varying vec3 vLand;",
      vertexMain: "vWild = aWild; vLand = position;",
      fragmentHead: /* glsl */ `
        uniform vec3 uLand;
        uniform vec3 uVerge;
        uniform float uMap;
        varying float vWild;
        varying vec3 vLand;`,
      color: /* glsl */ `
        {
          float n = gNoise(vLand.xz * 0.05) * 0.6 + gNoise(vLand.xz * 0.6) * 0.4;
          float mown = 0.5 + 0.5 * sin(vLand.x * 0.55 + vLand.z * 0.32);
          vec3 near = uVerge * (0.72 + 0.4 * n + 0.10 * smoothstep(0.35, 0.65, mown));
          diffuseColor.rgb = mix(near, uLand * (0.6 + 0.8 * n), vWild);
        }`,
      emissive: /* glsl */ `
        {
          // Contours, the same visual language as the circuit pages' 3D view.
          float bands = vLand.y / ${interval.toFixed(1)};
          float d = fwidth(bands);
          float f = fract(bands);
          float line = 1.0 - smoothstep(0.0, d * 1.3, min(f, 1.0 - f));
          line *= (1.0 - smoothstep(0.22, 0.7, d)) * smoothstep(0.5, 1.0, vWild);
          totalEmissiveRadiance += vec3(1.0, 0.36, 0.10) * line * (0.12 + 0.30 * uMap);
          totalEmissiveRadiance += diffuseColor.rgb * 0.5;
        }`,
    });
    shader.uniforms.uLand = { value: land };
    shader.uniforms.uVerge = { value: verge };
  };
  return material;
}

/** Run-off: grass at a permanent circuit, painted tarmac between walls in a city. */
export function vergeMaterial(uniforms: WorldUniforms, mood: Mood, street: boolean): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ roughness: 1, metalness: 0, side: DoubleSide });
  const verge = new Color(mood.verge);
  material.onBeforeCompile = (shader) => {
    inject(shader, uniforms, {
      vertexHead:
        "attribute float aDist; attribute float aEdge; varying float vDist; varying float vEdge; varying vec2 vLand;",
      vertexMain: "vDist = aDist; vEdge = aEdge; vLand = position.xz;",
      fragmentHead:
        "uniform vec3 uVerge; uniform float uPool; varying float vDist; varying float vEdge; varying vec2 vLand; float gPool;",
      color: street
        ? /* glsl */ `
        {
          float n = gNoise(vLand * 0.9);
          vec3 tarmac = vec3(0.060, 0.057, 0.055) * (0.75 + 0.4 * n);
          float stripe = step(0.5, fract((vDist + vEdge * 2.6) / 3.0));
          diffuseColor.rgb = mix(tarmac, uAccent * 0.16 + 0.02, stripe * 0.30);
        }`
        : /* glsl */ `
        {
          float n = gNoise(vLand * 0.35) * 0.6 + gNoise(vLand * 3.0) * 0.4;
          float mown = 0.5 + 0.5 * sin(vDist * 0.35);
          diffuseColor.rgb = uVerge * (0.75 + 0.45 * n + 0.16 * smoothstep(0.35, 0.65, mown));
          // A strip of tarmac before the grass starts.
          float apron = 1.0 - smoothstep(0.16, 0.18, vEdge);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.070, 0.066, 0.062), apron);
        }`,
      emissive: /* glsl */ `
        {
          gPool = gPow(0.5 + 0.5 * cos(6.28318 * (vDist / uPool - 0.5)), 1.6);
          totalEmissiveRadiance += diffuseColor.rgb * (0.45 + 0.95 * gPool + 0.55 * nearHero(vDist, 24.0));
        }`,
    });
    shader.uniforms.uVerge = { value: verge };
  };
  return material;
}

export function cityMaterial(uniforms: WorldUniforms): MeshStandardMaterial {
  const material = new MeshStandardMaterial({ roughness: 0.85, metalness: 0.05, side: DoubleSide });
  material.onBeforeCompile = (shader) =>
    inject(shader, uniforms, {
      vertexHead: "attribute float aSeed; flat varying float vSeed; varying vec2 vFace;",
      vertexMain: "vSeed = aSeed; vFace = uv;",
      // flat: an interpolated seed differs in its last bits from pixel to pixel, and
      // hashing it turns every window into static.
      fragmentHead: "flat varying float vSeed; varying vec2 vFace;",
      color: /* glsl */ `diffuseColor.rgb = mix(vec3(0.030, 0.027, 0.026), vec3(0.075, 0.066, 0.060), vSeed);`,
      emissive: /* glsl */ `
        {
          vec2 cell = vFace / vec2(2.7 + vSeed * 1.6, 3.3);
          vec2 id = floor(cell);
          vec2 f = fract(cell);
          float pane = smoothstep(0.16, 0.22, f.x) * (1.0 - smoothstep(0.78, 0.84, f.x))
                     * smoothstep(0.26, 0.32, f.y) * (1.0 - smoothstep(0.78, 0.84, f.y));
          float roll = gHash(id + vSeed * vec2(917.0, 373.0));
          float share = mix(0.14, 0.48, fract(vSeed * 7.3));
          float lit = step(1.0 - share, roll);
          float level = 0.35 + 0.65 * gHash(id * 1.7 + vSeed * 51.0);
          // Past the point where a window is a pixel, show the average instead
          // of a crawling field of dots.
          float detail = 1.0 - clamp(max(fwidth(cell.x), fwidth(cell.y)) * 1.5 - 0.25, 0.0, 1.0);
          float glow = mix(share * 0.22, pane * lit * level, detail);
          vec3 warm = mix(vec3(1.0, 0.58, 0.26), vec3(1.0, 0.83, 0.60), gHash(id + 4.0));
          vec3 tint = mix(warm, vec3(0.55, 0.78, 1.0), step(0.86, gHash(vec2(vSeed * 99.0, 2.0))));
          float ground = smoothstep(0.0, 3.0, vFace.y);
          totalEmissiveRadiance += tint * glow * ground * 1.05;
          // Street light washing up the lowest floors.
          totalEmissiveRadiance += vec3(1.0, 0.46, 0.18) * 0.030 * exp(-vFace.y / 7.0);
        }`,
    });
  return material;
}

/** A few thousand people, as coloured cells on a slope, with camera flashes. */
export function crowdMaterial(uniforms: WorldUniforms): ShaderMaterial {
  return new ShaderMaterial({
    side: DoubleSide,
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aS;
      varying vec2 vSeat;
      varying float vS;
      varying float vDepth;
      void main() {
        vSeat = uv;
        vS = aS;
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      ${NOISE}
      ${AHEAD}
      varying vec2 vSeat;
      varying float vS;
      varying float vDepth;
      void main() {
        vec2 cell = vSeat / vec2(0.55, 0.85);
        vec2 id = floor(cell) + floor(vS);
        vec2 f = fract(cell) - 0.5;
        float excited = nearHero(vS, 70.0);
        float sway = 0.10 * excited * sin(uTime * 9.0 + gHash(id) * 6.28);
        float body = 1.0 - smoothstep(0.30, 0.42, length(vec2(f.x, f.y * 0.8 + sway)));
        float pick = gHash(id + 7.0);
        vec3 shirt = pick < 0.34 ? uAccent * 0.8
                   : pick < 0.52 ? vec3(0.75, 0.70, 0.64)
                   : pick < 0.68 ? vec3(0.55, 0.05, 0.04)
                   : pick < 0.80 ? vec3(0.75, 0.30, 0.03)
                   : vec3(0.05, 0.06, 0.12);
        float detail = 1.0 - clamp(fwidth(cell.x) * 1.4 - 0.3, 0.0, 1.0);
        vec3 col = mix(vec3(0.10, 0.075, 0.065), shirt * body * 0.42 + 0.012, detail);
        col *= 0.55 + 0.9 * excited;
        float tick = floor(uTime * 7.0 + gHash(id * 3.1) * 40.0);
        float flash = step(1.0 - (0.0012 + 0.010 * excited), gHash(id + tick * 0.137));
        col += vec3(0.95, 0.97, 1.0) * flash * 3.2;
        col *= exp(-vDepth / 1400.0);
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

export function skyMaterial(uniforms: WorldUniforms, mood: Mood): ShaderMaterial {
  return new ShaderMaterial({
    side: BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      ...uniforms,
      uZenith: { value: new Color(mood.zenith) },
      uHorizon: { value: new Color(mood.horizon) },
      uGlow: { value: new Color(mood.glow) },
      uGround: { value: new Color(mood.ground) },
      uStars: { value: mood.stars },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        // Centred on the camera: the sky has no parallax.
        vec4 p = projectionMatrix * mat4(mat3(modelViewMatrix)) * vec4(position, 1.0);
        gl_Position = p.xyww;
      }`,
    fragmentShader: /* glsl */ `
      ${NOISE}
      uniform float uTime;
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform vec3 uGlow;
      uniform vec3 uGround;
      uniform float uStars;
      varying vec3 vDir;
      void main() {
        vec3 dir = normalize(vDir);
        float h = dir.y;
        vec3 col = mix(uHorizon, uZenith, smoothstep(0.0, 0.62, h));
        float west = 0.5 + 0.5 * dot(normalize(dir.xz + 1e-5), normalize(vec2(-0.8, 0.55)));
        col += uGlow * exp(-max(h, 0.0) * 7.5) * (0.25 + 0.95 * west * west * west);
        float cloud = gNoise(vec2(atan(dir.z, dir.x) * 3.2, h * 11.0) + uTime * 0.004)
                    * gNoise(vec2(atan(dir.z, dir.x) * 9.0, h * 26.0));
        col += uGlow * cloud * 0.30 * exp(-abs(h - 0.12) * 9.0);
        if (uStars > 0.0 && h > 0.02) {
          vec2 sky = vec2(atan(dir.z, dir.x) * 90.0, asin(h) * 95.0);
          vec2 id = floor(sky);
          vec2 f = fract(sky) - 0.5;
          float star = step(0.972, gHash(id));
          float size = 0.05 + 0.10 * gHash(id + 3.0);
          float twinkle = 0.6 + 0.4 * sin(uTime * (1.0 + 3.0 * gHash(id + 8.0)) + gHash(id) * 40.0);
          col += vec3(0.95, 0.93, 1.0) * star * smoothstep(size, 0.0, length(f)) * twinkle
               * uStars * smoothstep(0.02, 0.25, h);
        }
        col = mix(uGround, col, smoothstep(-0.05, 0.004, h));
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

/* ------------------------------------------------------------------ */
/* Cars                                                                */
/* ------------------------------------------------------------------ */

/** The focus car: solid paint, carbon, and brake lights that work. */
export function carMaterial(team: string) {
  const uniforms = {
    uTeam: { value: new Color(team) },
    uBrake: { value: 0 },
    uGlow: { value: 1 },
  };
  const material = new MeshStandardMaterial({
    color: "#ffffff", roughness: 0.32, metalness: 0.25, side: DoubleSide,
  });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aPart; varying float vPart; varying vec3 vBody;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvPart = aPart; vBody = position;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nuniform vec3 uTeam; uniform float uBrake; uniform float uGlow; varying float vPart; varying vec3 vBody;",
      )
      .replace(
        "#include <color_fragment>",
        /* glsl */ `#include <color_fragment>
        vec3 carbon = vec3(0.022, 0.021, 0.021);
        if (vPart < 0.5) diffuseColor.rgb = carbon;
        else if (vPart < 1.5) {
          // Livery: team colour, falling to carbon along the bottom edge.
          float fade = smoothstep(0.16, 0.34, vBody.y);
          diffuseColor.rgb = mix(carbon, uTeam, fade);
        }
        else if (vPart < 2.5) diffuseColor.rgb = mix(uTeam, vec3(0.92), 0.82);
        else if (vPart < 3.5) diffuseColor.rgb = vec3(0.95, 0.75, 0.05);
        else diffuseColor.rgb = vec3(0.12, 0.0, 0.0);`,
      )
      .replace(
        "#include <emissivemap_fragment>",
        /* glsl */ `#include <emissivemap_fragment>
        // The scene is lit for night; a floor of self-light keeps the paint its
        // own colour instead of whatever the nearest floodlight is.
        if (vPart > 0.5 && vPart < 3.5) totalEmissiveRadiance += diffuseColor.rgb * 0.34 * uGlow;
        if (vPart > 3.5) totalEmissiveRadiance += vec3(1.0, 0.04, 0.02) * (0.5 + uBrake * 5.0);`,
      );
  };
  return { material, uniforms };
}

/** A rival: the same car drawn as light. */
export function hologramMaterial(team: string) {
  const uniforms = {
    uTeam: { value: new Color(team) },
    uTime: { value: 0 },
    uBrake: { value: 0 },
    uOpacity: { value: 1 },
  };
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: AdditiveBlending,
    uniforms,
    vertexShader: /* glsl */ `
      attribute float aPart;
      varying vec3 vNormalV;
      varying vec3 vView;
      varying vec3 vBody;
      varying float vPart;
      varying float vNear;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        // A ghost between the lens and the car you follow gets out of the way.
        vNear = smoothstep(3.0, 7.5, length(mv.xyz));
        vNormalV = normalize(normalMatrix * normal);
        vView = normalize(-mv.xyz);
        vBody = position;
        vPart = aPart;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      ${POW}
      uniform vec3 uTeam;
      uniform float uTime;
      uniform float uBrake;
      uniform float uOpacity;
      varying vec3 vNormalV;
      varying vec3 vView;
      varying vec3 vBody;
      varying float vPart;
      varying float vNear;
      void main() {
        float facing = abs(dot(normalize(vNormalV + 1e-5), normalize(vView)));
        float rim = gPow(1.0 - facing, 1.7);
        float scan = 0.78 + 0.22 * sin(vBody.y * 95.0 - uTime * 7.0);
        vec3 col = uTeam * (0.13 + rim * 1.25) * scan;
        if (vPart > 3.5) col += vec3(1.0, 0.05, 0.03) * (0.4 + uBrake * 3.0);
        gl_FragColor = vec4(col * uOpacity * vNear, 1.0);
        #include <colorspace_fragment>
      }`,
  });
  return { material, uniforms };
}

export function trailMaterial(team: string, strength: number) {
  const uniforms = { uTeam: { value: new Color(team) }, uStrength: { value: strength } };
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: AdditiveBlending,
    uniforms,
    vertexShader: /* glsl */ `
      attribute vec2 aTrail;
      varying vec2 vTrail;
      varying float vNear;
      void main() {
        vTrail = aTrail;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNear = smoothstep(1.5, 8.0, length(mv.xyz));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      ${POW}
      uniform vec3 uTeam;
      uniform float uStrength;
      varying vec2 vTrail;
      varying float vNear;
      void main() {
        // x: 0 at the car, 1 at the end. y: 0..1 across.
        float edge = abs(vTrail.y - 0.5) * 2.0;
        float rails = smoothstep(0.62, 0.92, edge) * (1.0 - smoothstep(0.96, 1.0, edge));
        float fade = gPow(1.0 - vTrail.x, 1.8);
        float a = (0.13 + rails * 0.95) * fade * uStrength * vNear;
        gl_FragColor = vec4(uTeam * a, 1.0);
        #include <colorspace_fragment>
      }`,
  });
  return { material, uniforms };
}
