/**
 * What the circuit is made of.
 *
 * Every surface is a standard lit material put in the weather by `dress`, so
 * tarmac under a low sun, floodlit tarmac and streaming wet tarmac are one
 * shader. Only the map view, where the road becomes the data, glows by itself.
 */

import { Color, DoubleSide, MeshStandardMaterial, Vector2, type DataArrayTexture, type IUniform, type Matrix4, type Texture } from "three";

import { dress, type AirUniforms } from "./air";
import { SKIN, skin, type Skins } from "./skins";
import { BOARD_COLUMNS, BOARD_ROWS, CROWD_ROWS, CROWD_SEATS } from "./textures";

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
  uTunnels: IUniform<Vector2[]>;
  /** How much a dry road gives back at a low angle: rubber and years of polish. */
  uSheen: IUniform<number>;
  /** 0 when there is no such picture. */
  uMirrorOn: IUniform<number>;
  uMirrorTexel: IUniform<Vector2>;
  /** Scanned surfaces and building fronts. */
  uSkinC: IUniform<DataArrayTexture>;
  uSkinN: IUniform<DataArrayTexture>;
  uFrontC: IUniform<DataArrayTexture>;
  uFrontN: IUniform<DataArrayTexture>;
}

export function createWorldUniforms(air: AirUniforms, skins: Skins, length: number, accent: string, matrix: Matrix4): WorldUniforms {
  return {
    ...air,
    ...skins.uniforms,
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
    uSheen: { value: 0 },
    uTunnels: { value: [new Vector2(-1e6, -1e6), new Vector2(-1e6, -1e6)] },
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

export const GRIT = /* glsl */ `
  uniform sampler2D uGrit;
  uniform float uMap;
  uniform float uLit;
  /** Two sizes of the same grit at odd angles, so the repeat cannot be seen. */
  vec4 grit(vec2 p, float size) {
    vec4 a = texture2D(uGrit, p / size);
    vec4 b = texture2D(uGrit, mat2(0.829, 0.559, -0.559, 0.829) * p / (size * 3.7));
    return vec4(mix(a.r, b.r, 0.35), a.g * 0.5 + b.g * 0.5, (a.ba - 0.502) * 2.0);
  }
  /** Stretches of the lap in a tunnel, metres from the line. */
  uniform vec2 uTunnels[2];
  /** 1 well inside one of them. */
  float coverAt(float dist) {
    float c = 0.0;
    for (int i = 0; i < 2; i++) c = max(c, smoothstep(uTunnels[i].x - 3.0, uTunnels[i].x + 16.0, dist) * (1.0 - smoothstep(uTunnels[i].y - 16.0, uTunnels[i].y + 3.0, dist)));
    return c;
  }
  /** Under cover: no sky and no sun, only the lamps along the ceiling. */
  void goUnder(inout ReflectedLight light, vec3 colour, float cover, float dist) {
    if (cover <= 0.0) return;
    float lamps = 0.72 + 0.28 * cos(6.28318 * dist / 6.4);
    light.directDiffuse *= 1.0 - cover;
    light.directSpecular *= 1.0 - cover;
    light.indirectDiffuse = mix(light.indirectDiffuse, colour * vec3(1.0, 0.78, 0.50) * 0.62 * lamps, cover);
    light.indirectSpecular = mix(light.indirectSpecular, vec3(1.0, 0.80, 0.55) * 0.012 * lamps, cover);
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
/** On the map the country is only there to set off the road: grey, and all much the same. */
export const DIM = /* glsl */ `
  if (uMap > 0.0) {
    float even = dot(gl_FragColor.rgb, vec3(0.3, 0.6, 0.1));
    gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.030, 0.028, 0.025) + vec3(1.0, 0.96, 0.88) * min(even, 0.6) * 0.10, uMap);
  }`;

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
      ${SKIN}
      uniform float uPaint;
      uniform float uSpeed;
      uniform float uBrakeRate;
      uniform float uPool;
      uniform sampler2D uMirrorMap;
      uniform mat4 uMirrorMatrix;
      uniform float uMirrorOn;
      uniform vec2 uMirrorTexel;
      uniform float uSheen;
      varying float vDist;
      varying float vLat;
      varying vec4 vRoad;
      varying vec3 vPole;
      float broadOf(vec2 p) { return texture2D(uGrit, p / 61.0).g; }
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
        vec2 dx = dFdx(at), dy = dFdy(at);
        Skin stone = ${skin("tarmac", "at", "dx", "dy")};
        vec4 fine = grit(at, 1.7);
        vec4 broad = texture2D(uGrit, at / 61.0);
        float off = vLat - vRoad.z;

        // New tarmac, old tarmac, and the joints between the lanes it was laid in.
        // Every few hundred metres somebody has laid a new length of it.
        float laid = gHash(vec2(floor(vDist / 173.0 + 0.31 * sin(vDist / 700.0)), 7.0));
        vec3 tarmac = mix(vec3(0.092, 0.091, 0.092), vec3(0.158, 0.154, 0.147), smoothstep(0.25, 0.75, broad.g * 0.75 + laid * 0.25));
        tarmac *= dot(stone.tint, vec3(0.33)) * (0.86 + 0.28 * fine.r);
        float lane = abs(fract((vLat + 40.0) / 4.6) - 0.5) * 4.6;
        tarmac *= 1.0 - 0.16 * line(lane, -0.025, 0.025) * smoothstep(0.35, 0.6, fine.g + 0.2);
        // Cracks sealed with tar, wandering.
        float seam = abs(vLat - vRoad.z * 0.3 + 1.7 * sin(vDist / 21.0 + 2.0 * broad.g) + 6.0 * (gHash(vec2(floor(vDist / 97.0), 3.0)) - 0.5));
        tarmac *= 1.0 - 0.30 * line(seam, -0.015, 0.012 + 0.03 * fine.g) * step(0.78, gHash(vec2(floor(vDist / 97.0), 11.0)));

        // Rubber goes down in two tracks, thickest where they brake.
        float track = exp(-gPow(abs(abs(off) - 0.80) / 0.42, 2.0));
        float groove = exp(-off * off / 5.0);
        float drag = texture2D(uGrit, vec2(vLat * 0.55, vDist / 90.0)).g;
        float streak = texture2D(uGrit, vec2(vLat * 1.9, vDist / 34.0)).r;
        float rubber = clamp(groove * 0.36 + track * (0.26 + 0.42 * vPole.z) * (0.45 + drag), 0.0, 0.86);
        tarmac = mix(tarmac, vec3(0.030, 0.030, 0.031) * (0.6 + 0.5 * stone.tint.g), rubber);
        // Everything that rolls over it leaves a streak the way it was going.
        float combed = texture2D(uGrit, vec2(vLat * 2.7, vDist / 170.0)).r * 0.6 + texture2D(uGrit, vec2(vLat * 0.93 + 0.4, vDist / 260.0)).r * 0.4;
        tarmac *= mix(1.0, 0.66 + 0.68 * smoothstep(0.30, 0.82, combed), 0.35 + 0.5 * groove);
        // Skids, off the line, into the big stops.
        tarmac *= 1.0 - 0.55 * vPole.z * smoothstep(0.60, 0.72, streak) * exp(-off * off / 9.0);
        // Dust and marbles where nobody drives.
        float dusty = smoothstep(2.4, 5.5, abs(off)) * (0.4 + 0.6 * broad.g);
        tarmac = mix(tarmac, vec3(0.185, 0.174, 0.155) * stone.tint, 0.30 * dusty);
        tarmac = mix(tarmac, vec3(0.022), smoothstep(0.80, 0.86, texture2D(uGrit, at / 1.1).r) * dusty * 0.55 * (1.0 - smoothstep(0.004, 0.03, length(dx))));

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

        gRough = mix(clamp(stone.rough * 1.02, 0.70, 0.96), 0.56, rubber) - 0.12 * white;
        gSlope = stone.slope * mix(0.75, 0.34, rubber) * (1.0 - 0.5 * white) + fine.ba * 0.10;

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
        float sheen = max(gFilm, uSheen * (1.0 - 0.55 * smoothstep(0.55, 0.95, gRough)));
        if (uMirrorOn > 0.0 && sheen > 0.0) {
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
          reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, seen * shine * sheen, uMirrorOn);
        }
        reflectedLight.indirectSpecular *= mix(0.55, 1.0, uWet);
        // Hot tarmac a long way off: the air bends the sky down onto it.
        float skim = 1.0 - saturate(dot(normalize(geometryNormal), geometryViewDir));
        float haze = smoothstep(0.984, 0.998, skim) * uDay * (1.0 - uWet) * (1.0 - smoothstep(0.6, 0.9, uCloud));
        if (haze > 0.0) {
          float shimmer = 0.55 + 0.45 * sin(vDist * 0.9 + uTime * 7.0 + 3.0 * broadOf(vWorld.xz));
          reflectedLight.indirectSpecular += mix(uHorizon, uZenith, 0.25) * haze * shimmer * 0.55;
        }
        goUnder(reflectedLight, diffuseColor.rgb, coverAt(vDist), vDist);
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
      ${SKIN}
      uniform vec3 uKerbA;
      uniform vec3 uKerbB;
      uniform float uPool;
      varying float vDist;
      varying float vEdge;
      vec4 gFine;
      vec2 gStone;`,
    colour: /* glsl */ `
      {
        gFine = grit(vWorld.xz, 1.3);
        float phase = fract(vDist / 2.4);
        float fw = max(fwidth(vDist / 2.4), 0.001);
        float band = smoothstep(0.5 - fw, 0.5 + fw, phase) * (1.0 - smoothstep(1.0 - fw, 1.0, phase));
        band = mix(band, 0.5, clamp(fw * 1.6 - 0.3, 0.0, 1.0));
        vec3 col = mix(uKerbA, uKerbB, band);
        vec2 at = vWorld.xz;
        Skin stone = ${skin("concrete", "at", "dFdx(at)", "dFdy(at)", { scale: 0.7 })};
        // Paint on concrete: thin on the ridges, gone where it has been hit hardest.
        float worn = smoothstep(0.50, 0.72, gFine.r * 0.55 + gFine.g * 0.5 + 0.16 * (1.0 - vEdge));
        col = mix(col * (0.72 + 0.34 * stone.tint.g), vec3(0.30, 0.285, 0.265) * stone.tint, worn * 0.62);
        gStone = stone.slope;
        // Tyres drag rubber over the near edge and knock the paint off the ridges.
        float black = (1.0 - smoothstep(0.1, 0.75, vEdge)) * (0.30 + 0.5 * texture2D(uGrit, vec2(vEdge, vDist / 40.0)).g);
        col = mix(col, vec3(0.040), clamp(black * 1.25, 0.0, 0.72));
        col *= 0.62 + 0.5 * gFine.r;
        diffuseColor.rgb = col * mix(1.0, 0.62, uWet) * (1.0 - uMap * 0.6);
      }`,
    rough: "roughnessFactor = mix(0.66, 0.16, uWet);",
    normal: /* glsl */ `
      {
        // Ridged across, as the rulebook has it.
        float ridge = cos(vDist * 25.0) * (1.0 - smoothstep(0.03, 0.10, fwidth(vDist)));
        normal = tilt(normal, (gFine.ba * 0.2 + gStone * 0.7) * (1.0 - 0.7 * uWet) + vec2(ridge * 0.20));
      }`,
    shade: `reflectedLight.indirectDiffuse += diffuseColor.rgb * distantLamps(vWorld, gPow(0.5 + 0.5 * cos(6.28318 * (vDist / uPool - 0.5)), 1.6)) * RECIPROCAL_PI;
      goUnder(reflectedLight, diffuseColor.rgb, coverAt(vDist), vDist);`,
  });
}

/** The barrier: concrete blocks or three rails of steel, with hoardings on some of it. */
export function wallMaterial(uniforms: WorldUniforms, boards: Texture, street: boolean): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ side: DoubleSide }), { ...uniforms, uBoards: { value: boards } }, {
    key: `wall-${street}`,
    vertexHead: "attribute float aDist; attribute float aEdge; attribute vec2 aSpan; varying float vDist; varying float vUp; varying vec2 vSpan;",
    vertexMain: "vDist = aDist; vSpan = aSpan; vUp = aEdge * aSpan.x - 1.2;",
    head: /* glsl */ `
      ${GRIT}
      ${SKIN}
      uniform sampler2D uBoards;
      varying float vDist;
      varying float vUp;
      /** How tall it is, and which side with what it is made of: 1 steel, 2 concrete. */
      varying vec2 vSpan;
      float gRough;
      float gMetal;
      float gBoard;
      float gRib;
      vec2 gLean;`,
    colour: /* glsl */ `
      {
        vec2 p = vec2(vDist, -vUp), dx = dFdx(p), dy = dFdy(p);
        vec4 fine = texture2D(uGrit, p / 2.4);
        float slow = texture2D(uGrit, vec2(vDist / 23.0, vUp / 9.0)).g;
        float tall = vSpan.x - 1.2;
        float block = fract(vDist / 4.0) * 4.0;
        float px = max(fwidth(vDist), 0.004);
        float joint = 1.0 - (1.0 - smoothstep(0.012, 0.012 + px, min(block, 4.0 - block))) * clamp(0.024 / px, 0.0, 1.0);
        gMetal = 0.0; gRib = 0.0; gLean = vec2(0.0);
        vec3 col;
        if (abs(vSpan.y) > 1.5) {
          Skin s = ${skin("concrete", "p", "dx", "dy")};
          col = s.tint * mix(vec3(0.34, 0.33, 0.312), vec3(0.47, 0.46, 0.435), gHash(vec2(floor(vDist / 4.0), 2.0)) * 0.6 + slow * 0.4);
          // Rain streaks down it, tyre marks along it.
          col *= 1.0 - 0.36 * smoothstep(0.45, 0.8, texture2D(uGrit, vec2(vDist * 0.45, vUp * 0.04)).r) * smoothstep(0.0, tall, vUp);
          col *= 1.0 - 0.55 * smoothstep(0.62, 0.72, texture2D(uGrit, vec2(vDist / 30.0, vUp * 0.8)).r) * step(vUp, 0.6);
          gLean = s.slope; gRough = s.rough;
        } else {
          // Two waves to a rail, three rails to a barrier, bolted to a post every two metres.
          float rail = vUp / 0.31;
          gRib = cos(fract(rail) * 12.566) * 0.8;
          float gap = 1.0 - smoothstep(0.0, 0.05, min(fract(rail), 1.0 - fract(rail)));
          col = vec3(0.50, 0.51, 0.52) * (0.70 + 0.38 * slow) * (0.84 + 0.24 * fine.r) * (1.0 - 0.82 * gap);
          float post = abs(fract(vDist / 2.0) - 0.5) * 2.0;
          float bolt = 1.0 - smoothstep(0.022, 0.030 + px, length(vec2(post, (fract(rail) - 0.5) * 0.31)));
          col *= 1.0 - 0.6 * bolt;
          // Rust runs from the bolts.
          col = mix(col, vec3(0.20, 0.115, 0.065), 0.4 * smoothstep(0.62, 0.8, texture2D(uGrit, vec2(vDist * 0.8, vUp * 0.12)).r));
          gRough = 0.38; gMetal = 0.75;
        }
        col *= joint;
        // Hoardings hang in runs, not one here and one there.
        float each = 8.0;
        float at = vDist / each;
        float side = sign(vSpan.y);
        float run = step(${street ? "0.40" : "0.58"}, gHash(vec2(floor(at / 5.0), 9.0 + side)));
        float up = (vUp - 0.08) / max(tall - 0.14, 0.1);
        // Printed on the side you race past. Behind, it is a barrier like any other.
        gBoard = run * step(0.0, up) * step(up, 1.0) * (gl_FrontFacing == (side < 0.0) ? 1.0 : 0.0);
        if (gBoard > 0.0) {
          float pick = floor(gHash(vec2(floor(at), 3.0 + side)) * ${(BOARD_COLUMNS * BOARD_ROWS).toFixed(1)});
          float along = side > 0.0 ? 1.0 - fract(at) : fract(at);
          vec2 cell = vec2(mod(pick, ${BOARD_COLUMNS}.0), floor(pick / ${BOARD_COLUMNS}.0));
          vec2 uv = vec2((cell.x + along) / ${BOARD_COLUMNS}.0, 1.0 - (cell.y + 1.0 - up) / ${BOARD_ROWS}.0);
          // Asked for by hand, or the jump from panel to panel picks the smallest copy.
          vec2 step_ = vec2(1.0 / ${BOARD_COLUMNS}.0 / each, 1.0 / ${BOARD_ROWS}.0 / max(tall - 0.14, 0.1));
          vec3 print = textureGrad(uBoards, uv, dFdx(vec2(vDist, vUp)) * step_, dFdy(vec2(vDist, vUp)) * step_).rgb;
          // Vinyl on a frame: it sags between its fixings and has been rained on.
          col = print * 0.80 * (0.80 + 0.26 * slow) * (0.92 + 0.12 * fine.r) * mix(1.0, joint, 0.5);
          gRough = 0.40; gMetal = 0.0; gRib = 0.0;
          gLean = vec2(0.06 * cos(vDist * 3.14), 0.05 * sin(up * 6.28 + vDist));
        }
        // Dirt thrown up along the bottom.
        col *= 1.0 - 0.50 * (1.0 - smoothstep(0.0, 0.35, vUp)) * (0.5 + slow);
        diffuseColor.rgb = col;
      }`,
    rough: "roughnessFactor = mix(gRough, gRough * 0.45, uWet); metalnessFactor = gMetal;",
    normal: "normal = normalize(normal + (viewMatrix * vec4(gLean.x, gRib - gLean.y, gLean.x, 0.0)).xyz);",
    emissive: "totalEmissiveRadiance += diffuseColor.rgb * gBoard * uLit * 0.55;",
    shade: "goUnder(reflectedLight, diffuseColor.rgb, coverAt(vDist), vDist);",
    out: DIM,
  });
}

/** Foam blocks strapped together in front of the wall, in the colours they come in. */
export function cushionMaterial(uniforms: WorldUniforms): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ side: DoubleSide }), uniforms, {
    key: "cushion",
    glint: 0.4,
    vertexHead: "attribute float aDist; attribute float aEdge; attribute vec2 aSpan; varying float vDist; varying float vUp; varying vec2 vSpan;",
    vertexMain: "vDist = aDist; vSpan = aSpan; vUp = aEdge * aSpan.x;",
    head: `${GRIT}
varying float vDist; varying float vUp; varying vec2 vSpan;`,
    colour: /* glsl */ `
      {
        float at = fract(vDist / 1.5), id = floor(vDist / 1.5);
        float px = max(fwidth(vDist / 1.5), 1e-4);
        float top = step(1.5, abs(vSpan.y));
        vec3 red = vec3(0.30, 0.026, 0.024), white = vec3(0.47, 0.47, 0.45), blue = vec3(0.040, 0.075, 0.19);
        // Whatever order they came off the lorry in.
        float roll = gHash(vec2(id, 6.0));
        vec3 col = roll < 0.34 ? red : roll < 0.62 ? white : roll < 0.86 ? blue : vec3(0.10, 0.105, 0.11);
        col *= 0.82 + 0.3 * gHash(vec2(id, 9.0));
        float edge = min(at, 1.0 - at) * 1.5;
        col *= mix(0.30, 1.0, smoothstep(0.0, 0.05 + px, edge));
        // Straps, scuffs, and the dirt it stands in.
        float strap = (1.0 - top) * max(1.0 - smoothstep(0.03, 0.04, abs(vUp - 0.75)), 1.0 - smoothstep(0.03, 0.04, abs(vUp - 1.15)));
        col = mix(col, vec3(0.03), strap * 0.85);
        vec4 fine = texture2D(uGrit, vec2(vDist, vUp) / 3.1);
        col *= (0.70 + 0.42 * fine.g) * (0.86 + 0.24 * fine.r) * mix(mix(0.55, 1.0, smoothstep(0.3, 0.8, vUp)), 1.0, top);
        diffuseColor.rgb = col;
      }`,
    rough: "roughnessFactor = mix(0.55, 0.25, uWet);",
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

/** People, in rows of cut-outs, with the odd camera going off after dark. */
export function crowdMaterial(uniforms: WorldUniforms, people: Texture): MeshStandardMaterial {
  return dress(new MeshStandardMaterial({ side: DoubleSide, roughness: 0.95, alphaTest: 0.4 }), { ...uniforms, uPeople: { value: people } }, {
    key: "crowd",
    vertexHead: "attribute vec2 aPart; varying vec2 vSeat; flat varying float vS; flat varying float vRow;",
    vertexMain: "vSeat = uv; vS = aPart.y; vRow = aPart.x;",
    head: /* glsl */ `
      ${AHEAD}
      ${GRIT}
      uniform sampler2D uPeople;
      varying vec2 vSeat;
      flat varying float vS;
      flat varying float vRow;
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
        // Some seats are empty, and there are stairs between the blocks.
        float seat = floor(vSeat.x / 0.56);
        float full = mix(0.86, 0.985, gHash(vec2(floor(vS), 3.0)));
        float gone = step(full, gHash(vec2(seat, row * 1.7 + 0.5)));
        float aisle = 1.0 - smoothstep(0.55, 0.60, abs(fract(vSeat.x / 13.0) - 0.5) * 13.0);
        diffuseColor.a *= 1.0 - max(gone * (1.0 - smoothstep(0.25, 0.9, px)), aisle);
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
