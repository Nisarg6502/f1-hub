/**
 * Paint, carbon, rubber and glass.
 *
 * One material draws the whole car: each vertex says what it is made of and the
 * shader does the rest. It is three's physical model with a clear coat, lit by
 * the sky the scene is under and by the floodlights as they go past, which is
 * what makes it read as a real object rather than a coloured one.
 */

import { Color, DoubleSide, MeshPhysicalMaterial, type IUniform, type Texture } from "three";

import { dress, type AirUniforms } from "./air";
import { PART } from "./car-model";
import { LIVERY_LOOKUP } from "./livery";

export interface CarUniforms {
  [key: string]: IUniform;
  uTeam: IUniform<Color>;
  uAccent2: IUniform<Color>;
  uHelmet: IUniform<Color>;
  uCompound: IUniform<Color>;
  uSheet: IUniform<Texture>;
  uBrake: IUniform<number>;
  /** 0 to 1: how lit the light on the back is. */
  uBeacon: IUniform<number>;
  /** How far the wheels turn while the shutter is open, 0 to 1. */
  uSpin: IUniform<number>;
  /** km/h. */
  /** How far the water on the paint has been blown back. */
  uRun: IUniform<number>;
}

const is = (part: number) => `(abs(vPart - ${part}.0) < 0.5)`;

export function carMaterial(
  air: AirUniforms,
  options: { team: string; accent: string; helmet: string; sheet: Texture },
): { material: MeshPhysicalMaterial; uniforms: CarUniforms } {
  const uniforms: CarUniforms = {
    uTeam: { value: new Color(options.team) },
    uAccent2: { value: new Color(options.accent) },
    uHelmet: { value: new Color(options.helmet) },
    uCompound: { value: new Color("#e3242b") },
    uSheet: { value: options.sheet },
    uBrake: { value: 0 },
    uBeacon: { value: 0 },
    uSpin: { value: 0 },
    uRun: { value: 0 },
  };
  const material = new MeshPhysicalMaterial({
    color: "#ffffff", roughness: 0.5, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.045, side: DoubleSide,
  });
  dress(material, { ...air, ...uniforms }, {
    key: "car",
    vertexHead: /* glsl */ `
      attribute float aPart;
      attribute float aShade;
      flat varying float vPart;
      varying float vShade;
      varying vec3 vBody;
      varying vec3 vFacing;
      varying vec2 vPolar;`,
    vertexMain: "vPart = aPart; vShade = aShade; vBody = position; vFacing = normal; vPolar = uv;",
    head: /* glsl */ `
      flat varying float vPart;
      varying float vShade;
      varying vec3 vBody;
      varying vec3 vFacing;
      varying vec2 vPolar;
      uniform vec3 uTeam;
      uniform vec3 uAccent2;
      uniform vec3 uHelmet;
      uniform vec3 uCompound;
      uniform float uBrake;
      uniform float uBeacon;
      uniform float uSpin;
      uniform float uRun;
      ${LIVERY_LOOKUP}
      float gRough;
      float gMetal;
      float gCoat;
      float gCoatRough;

      /** 1 on a line \`w\` wide, softened to a pixel. */
      float seam(float d, float w) {
        float px = fwidth(d);
        return (1.0 - smoothstep(w * 0.5, w * 0.5 + px, abs(d))) * clamp(w / max(px, 1e-5), 0.0, 1.0);
      }
      float above(float d) { float px = max(fwidth(d), 1e-5); return smoothstep(-px, px, d); }`,
    colour: /* glsl */ `
      {
        vec3 p = vBody;
        vec3 n = normalize(vFacing + 1e-5);
        float ax = abs(p.x);
        vec3 col = vec3(0.014, 0.014, 0.015);
        gRough = 0.5; gMetal = 0.0; gCoat = 0.22; gCoatRough = 0.2;

        if (${is(PART.carbon)} || ${is(PART.floor)}) {
          // Twill: only there when you are close enough to see it.
          vec2 w = (abs(n.y) > 0.6 ? p.xz : p.yz) * 260.0;
          float fade = 1.0 - smoothstep(0.15, 0.6, max(fwidth(w.x), fwidth(w.y)));
          float twill = step(0.5, fract((floor(w.x) + floor(w.y)) * 0.25));
          col *= 1.0 + (twill - 0.5) * 0.9 * fade;
        } else if (${is(PART.paint)} || ${is(PART.accent)}) {
          vec3 dark = vec3(0.013, 0.014, 0.016);
          bool frontWing = p.z > 1.98 && (p.y < 0.17 || ax > 0.2);
          bool rearWing = p.z < -1.98 && p.y > 0.42;
          col = uTeam;
          if (frontWing) {
            float outer = above(ax - 0.62 - (p.z - 2.3) * 0.5);
            col = ${is(PART.accent)} ? mix(uTeam, dark, outer) : mix(uTeam, dark, 1.0 - outer);
            col = mix(col, uAccent2, seam(ax - 0.62 - (p.z - 2.3) * 0.5, 0.018));
            if (abs(n.x) > 0.6 && ax > 0.72) {
              vec4 ink = liverySide(p, n.x);
              col = mix(uTeam, ink.rgb, ink.a);
            }
          } else if (rearWing) {
            col = dark;
            if (abs(n.x) > 0.7 && ax > 0.45) {
              float slash = above(p.y - 0.70 + (p.z + 2.3) * 0.7);
              col = mix(dark, uTeam, slash);
              vec4 ink = liverySide(p, n.x);
              col = mix(col, ink.rgb, ink.a);
            } else if (ax < 0.5) {
              col = ${is(PART.accent)} ? uTeam : dark;
              if (p.z < -2.40) {
                col = uTeam;
                vec4 ink = liveryWing(p.x, (p.y - 0.925) / 0.078, n.z > 0.0 ? 1.0 : -1.0);
                col = mix(col, ink.rgb, ink.a);
              }
            }
          } else if (${is(PART.accent)}) {
            // Halo and camera.
            col = p.y > 0.98 ? uAccent2 : dark;
          } else {
            // The colour runs back off the nose and breaks up over the tail.
            float tail = -(p.z + 0.62) - (p.y - 0.42) * 1.15;
            float belly = 0.205 + 0.10 * smoothstep(0.9, 0.3, p.z) * smoothstep(-1.5, -0.2, p.z) - p.y;
            col = mix(uTeam, dark, above(tail));
            float sweep = tail + 0.10;
            col = mix(col, uAccent2, above(sweep) * (1.0 - above(sweep - 0.055)));
            col = mix(col, uTeam, above(tail - 0.42) * (1.0 - above(tail - 0.52)));
            float chevron = p.z - 2.24 + ax * 1.6;
            col = mix(col, dark, above(chevron));
            col = mix(col, uAccent2, seam(chevron + 0.02, 0.028));
            // A blade of the second colour along the shoulder of the nose.
            float blade = ax - 0.052 - (2.4 - p.z) * 0.062;
            col = mix(col, dark, above(blade) * (1.0 - above(blade - 0.030)) * step(0.72, p.z) * step(0.4, n.y));
            col = mix(col, dark, above(belly));
            vec4 ink = vec4(0.0);
            bool pod = ax > 0.30 && p.z < 0.5;
            if (abs(n.x) > 0.55) {
              if (pod || p.z > 0.7 || (p.y > 0.55 && p.z < -0.75)) ink = liverySide(p, n.x);
            } else if (n.y > 0.25 && (pod || p.z > 0.9)) ink = liveryTop(p);
            col = mix(col, ink.rgb, ink.a * (1.0 - above(belly)));
            // Where the panels meet.
            float joins = max(seam(p.z - 0.98, 0.004), seam(p.z - 2.02, 0.004));
            joins = max(joins, seam(p.z + 0.30 + p.y * 0.4, 0.004) * step(p.z, 0.4));
            joins = max(joins, seam(p.y - 0.36, 0.003) * step(p.z, 0.3) * step(0.3, ax));
            col *= 1.0 - 0.75 * joins;
          }
          gRough = 0.36; gMetal = 0.12; gCoat = 1.0; gCoatRough = 0.035;
        } else if (${is(PART.helmet)}) {
          vec3 q = p - vec3(0.0, 0.725, 0.105);
          col = vec3(0.82);
          float crown = abs(q.x) - 0.018;
          col = mix(col, uHelmet, (1.0 - above(abs(abs(q.x) - 0.045) - 0.014)) * step(0.0, q.y));
          col = mix(col, vec3(0.02), (1.0 - above(crown)) * step(0.02, q.y));
          col = mix(col, uHelmet, 1.0 - above(q.y + 0.028 + q.z * 0.25));
          gRough = 0.3; gCoat = 1.0; gCoatRough = 0.03;
        } else if (${is(PART.visor)}) {
          col = vec3(0.16, 0.10, 0.045); gRough = 0.1; gMetal = 1.0; gCoat = 1.0; gCoatRough = 0.02;
        } else if (${is(PART.mirror)}) {
          col = vec3(0.86); gRough = 0.03; gMetal = 1.0; gCoat = 0.0;
        } else if (${is(PART.metal)}) {
          col = vec3(0.34, 0.33, 0.32); gRough = 0.34; gMetal = 1.0; gCoat = 0.0;
        } else if (${is(PART.rubber)}) {
          // Slicks are scuffed smooth. Wets have grooves cut to throw water.
          float round = vPolar.x * 6.28318;
          float across = vBody.x;
          float scuff = gNoise(vec2(round * 9.0, across * 30.0)) * (1.0 - uSpin);
          col = vec3(0.0165, 0.016, 0.016) * (0.85 + 0.4 * scuff);
          float cut = max(seam(abs(across) - 0.10, 0.035), seam(abs(across) - 0.27, 0.035));
          float blocks = seam(fract(vPolar.x * 26.0 + abs(across) * 1.4) - 0.5, 0.14);
          cut = max(cut, mix(blocks, 0.14, uSpin) * step(0.12, abs(across)));
          col *= 1.0 - 0.72 * cut * uWet;
          gRough = mix(0.86, 0.36, uWet); gCoat = 0.0;
        } else if (${is(PART.sidewall)}) {
          float out_ = vPolar.y;
          col = vec3(0.021, 0.020, 0.020);
          float ring = above(out_ - 0.845) * (1.0 - above(out_ - 0.895));
          float gaps = smoothstep(0.10, 0.12, abs(fract(vPolar.x * 2.0) - 0.5));
          col = mix(col, uCompound * 0.85, ring * mix(gaps, 0.8, uSpin));
          vec4 ink = liveryTyre(vPolar.x, (out_ - 0.715) / 0.115);
          col = mix(col, ink.rgb * 0.8, ink.a * (1.0 - uSpin) * step(0.715, out_) * step(out_, 0.83));
          gRough = mix(0.74, 0.4, uWet); gCoat = 0.0;
        } else if (${is(PART.rim)}) {
          float out_ = vPolar.y;
          col = vec3(0.030, 0.031, 0.033);
          float slot = seam(fract(vPolar.x * 5.0) - 0.5, 0.06) * step(0.24, out_) * step(out_, 0.52);
          col *= 1.0 - mix(slot, 0.06, uSpin) * 0.8;
          col = mix(col, uTeam, above(out_ - 0.555) * (1.0 - above(out_ - 0.578)));
          gRough = 0.34; gMetal = 0.55; gCoat = 0.6; gCoatRough = 0.12;
        } else if (${is(PART.nut)}) {
          col = vBody.x > 0.0 ? vec3(0.55, 0.03, 0.03) : vec3(0.03, 0.10, 0.55); gRough = 0.3; gMetal = 0.8; gCoat = 0.0;
        } else if (${is(PART.cloth)}) {
          col = vec3(0.035, 0.036, 0.040); gRough = 0.9; gCoat = 0.0;
        } else if (${is(PART.dark)}) {
          col = vec3(0.006); gRough = 0.9; gCoat = 0.0;
        } else if (${is(PART.screen)} || ${is(PART.light)}) {
          col = vec3(0.03, 0.004, 0.004); gRough = 0.3; gCoat = 0.5;
        }

        // Dust off the road collects low down; water takes the shine off rubber
        // and puts it on everything else.
        float grime = (1.0 - smoothstep(0.05, 0.42, vBody.y)) * (1.0 - uWet);
        if (vPart < 7.5) col = mix(col, vec3(0.075, 0.068, 0.060), grime * 0.16);
        gCoat = mix(gCoat, max(gCoat, 0.65), uWet * step(vPart, 11.5));
        diffuseColor.rgb = col;
      }`,
    rough: /* glsl */ `
      roughnessFactor = gRough;
      metalnessFactor = gMetal;`,
    normal: /* glsl */ `
      if (uWet > 0.0 && vPart < 7.5) {
        // Beads of water, pulled back along the car by the wind.
        vec2 w = vec2(vBody.z * 46.0, (abs(vFacing.y) > 0.6 ? vBody.x : vBody.y) * 190.0);
        float near = 1.0 - smoothstep(0.25, 0.9, max(fwidth(w.x), fwidth(w.y)));
        if (near > 0.0) {
          w.x += uRun;
          float a = gNoise(w), b = gNoise(w + vec2(0.35, 0.0)), c = gNoise(w + vec2(0.0, 0.35));
          normal = normalize(normal + vec3(a - b, a - c, 0.0) * 0.13 * near * uWet);
        }
      }`,
    material: /* glsl */ `
      material.clearcoat *= gCoat;
      material.clearcoatRoughness = max(gCoatRough, 0.03);`,
    emissive: /* glsl */ `
      if (${is(PART.light)}) {
        // Rows of small lights, not a glowing tile.
        vec2 led = fract(vBody.xy * 58.0) - 0.5;
        float lit = mix(smoothstep(0.42, 0.12, length(led)) * 2.4, 1.0, smoothstep(0.3, 0.9, fwidth(vBody.x) * 58.0));
        totalEmissiveRadiance += vec3(1.0, 0.006, 0.004) * lit * (0.05 + 1.9 * uBeacon + 1.1 * uBrake);
      } else if (${is(PART.screen)}) {
        totalEmissiveRadiance += vec3(0.10, 0.55, 0.75) * 0.35;
      }`,
    shade: /* glsl */ `
      {
        float open = vShade;
        // Wheels turn, so what shades them is worked out from where they are.
        reflectedLight.indirectDiffuse *= open;
        float dull = mix(open, 1.0, 0.25);
        reflectedLight.indirectSpecular *= dull * open;
        #ifdef USE_CLEARCOAT
          clearcoatSpecularIndirect *= dull * smoothstep(0.02, 0.5, open);
        #endif
        reflectedLight.directDiffuse *= mix(open, 1.0, 0.55);
      }`,
  });
  return { material, uniforms };
}
