/**
 * Paint, carbon, rubber and glass.
 *
 * One material draws the whole car: each vertex says what it is made of and the
 * shader does the rest. It is three's physical model with a clear coat, lit by
 * the sky the scene is under and by the floodlights as they go past, which is
 * what makes it read as a real object rather than a coloured one.
 */

import { Color, DoubleSide, MeshPhysicalMaterial, Vector3, type IUniform, type Texture } from "three";

import { dress, type AirUniforms } from "./air";
import { PART } from "./car-model";
import { LIVERY_LOOKUP } from "./livery";

export interface CarUniforms {
  [key: string]: IUniform;
  /** 0 is high gloss, 1 is satin. */
  uSatin: IUniform<number>;
  uAccent2: IUniform<Color>;
  uHelmet: IUniform<Color>;
  uHelmet2: IUniform<Color>;
  uHelmet3: IUniform<Color>;
  /** Which pattern it has: a place in `HELMETS`. */
  uPattern: IUniform<number>;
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
  /** 1 if what the watched car sees is what this one sees too. */
  uSame: IUniform<number>;
  /** 1 in a tunnel, how far round the lap that is, and which way is sideways. */
  uUnder: IUniform<number>;
  uAlong: IUniform<number>;
  uAcross: IUniform<Vector3>;
}

/** Patterns a helmet can have, by the names the livery script uses. */
const HELMETS = ["stripes", "squiggle", "swirl", "plain", "cap", "shards", "lion"];

const is = (part: number) => `(abs(vPart - ${part}.0) < 0.5)`;

export function carMaterial(
  air: AirUniforms,
  options: { accent: string; helmet: readonly string[]; sheet: Texture; satin: number },
): { material: MeshPhysicalMaterial; uniforms: CarUniforms } {
  const uniforms: CarUniforms = {
    uSatin: { value: options.satin },
    uAccent2: { value: new Color(options.accent) },
    uHelmet: { value: new Color(options.helmet[1]) },
    uHelmet2: { value: new Color(options.helmet[2]) },
    uHelmet3: { value: new Color(options.helmet[3]) },
    uPattern: { value: Math.max(0, HELMETS.indexOf(options.helmet[0])) },
    uCompound: { value: new Color("#e3242b") },
    uSheet: { value: options.sheet },
    uBrake: { value: 0 },
    uBeacon: { value: 0 },
    uSpin: { value: 0 },
    uRun: { value: 0 },
    uSame: { value: 1 },
    uUnder: { value: 0 },
    uAlong: { value: 0 },
    uAcross: { value: new Vector3(1, 0, 0) },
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
      uniform float uSatin;
      uniform vec3 uAccent2;
      uniform vec3 uHelmet;
      uniform vec3 uHelmet2;
      uniform vec3 uHelmet3;
      uniform float uPattern;
      uniform vec3 uCompound;
      uniform float uBrake;
      uniform float uBeacon;
      uniform float uSpin;
      uniform float uRun;
      uniform float uUnder;
      uniform float uAlong;
      uniform vec3 uAcross;
      uniform samplerCube uProbe;
      uniform float uProbeOn;
      uniform float uSame;
      /** What the car sees that way. The blurrier the surface, the smaller the copy. */
      vec3 gSeen(vec3 way, float rough) { return min(textureLod(uProbe, way, rough * 6.0).rgb, vec3(7.0)); }
      ${LIVERY_LOOKUP}
      float gRough;
      float gMetal;
      float gCoat;
      float gCoatRough;
      float gGlint;

      /** 1 on a line \`w\` wide, softened to a pixel. */
      float seam(float d, float w) {
        float px = fwidth(d);
        return (1.0 - smoothstep(w * 0.5, w * 0.5 + px, abs(d))) * clamp(w / max(px, 1e-5), 0.0, 1.0);
      }
      float above(float d) { float px = max(fwidth(d), 1e-5); return smoothstep(-px, px, d); }

      /** Which part of the livery sheet covers a painted point. */
      vec3 gFlank(vec3 p, vec3 n, float ax) {
        bool board = p.z > 0.44 && p.z < 1.1 && p.y < 0.447;
        vec3 col;
        if (board && ax > 0.66) {
          col = liverySide(p, n.x);
        } else {
          col = liveryBlocks(p);
          float flank = smoothstep(0.34, 0.44, abs(n.x));
          // The tub behind a sidepod's mouth would repeat what is written on the pod.
          if (ax < 0.47 && p.y < 0.6 && p.z < 0.6 && p.z > -0.2) flank = 0.0;
          if (flank > 0.0 && !board && p.z < 1.95) col = mix(col, liverySide(p, n.x), flank);
          if (flank < 1.0 && n.y > 0.0) {
            vec4 top = liveryTop(p);
            col = mix(col, top.rgb, top.a * (1.0 - flank));
          }
          // Where the panels meet.
          float joins = max(seam(p.z - 0.98, 0.004), seam(p.z - 2.02, 0.004));
          joins = max(joins, seam(p.z + 0.30 + p.y * 0.4, 0.004) * step(p.z, 0.4));
          col *= 1.0 - 0.6 * joins;
        }
        return col;
      }
      vec3 gLivery(vec3 p, vec3 n, float ax, bool trim) {
        vec3 col;
        if (p.z > 1.95 && (p.y < 0.14 || ax > 0.2)) {
          col = ax > 0.6 && abs(n.x) > 0.6 ? liverySide(p, n.x) : liveryWing(p);
        } else if (p.z < -1.78 && p.y > 0.42) {
          col = ax > 0.495 ? liverySide(p, abs(n.x) > 0.5 ? n.x : p.x)
            : p.z < -2.17 ? liveryFlap(p, (p.y - 0.865) / 0.15, step(0.0, n.z)) : liverySwatch(0.0);
        } else if (trim) {
          col = p.y > 0.98 ? uAccent2 : ax > 0.45 ? liverySwatch(1.0) : liverySide(p, p.x);
        } else {
          col = gFlank(p, n, ax);
        }
        return col;
      }`,
    colour: /* glsl */ `
      {
        vec3 p = vBody;
        vec3 n = normalize(vFacing + 1e-5);
        gAcross = dFdx(p);
        gDown = dFdy(p);
        vec2 atX = dFdx(vPolar), atY = dFdy(vPolar);
        float ax = abs(p.x);
        vec3 col = vec3(0.014, 0.014, 0.015);
        gRough = 0.5; gMetal = 0.0; gCoat = 0.22; gCoatRough = 0.2; gGlint = 0.3;

        if (${is(PART.carbon)} || ${is(PART.floor)}) {
          // Twill: only there when you are close enough to see it.
          vec2 w = (abs(n.y) > 0.6 ? p.xz : p.yz) * 260.0;
          float fade = 1.0 - smoothstep(0.15, 0.6, max(fwidth(w.x), fwidth(w.y)));
          float twill = step(0.5, fract((floor(w.x) + floor(w.y)) * 0.25));
          col *= 1.0 + (twill - 0.5) * 0.9 * fade;
        } else if (${is(PART.paint)} || ${is(PART.accent)}) {
          col = gLivery(p, n, ax, ${is(PART.accent)});
          gGlint = 1.0;
          gRough = mix(0.36, 0.42, uSatin); gMetal = mix(0.12, 0.22, uSatin); gCoat = mix(1.0, 0.5, uSatin); gCoatRough = mix(0.035, 0.24, uSatin);
        } else if (${is(PART.halo)}) {
          col = vPolar.y > 2.0 ? vec3(0.014) : liveryHoop(vPolar, atX, atY);
          gGlint = 0.8;
          gRough = mix(0.36, 0.42, uSatin); gMetal = 0.1; gCoat = mix(1.0, 0.5, uSatin); gCoatRough = mix(0.05, 0.24, uSatin);
        } else if (${is(PART.flap)}) {
          // Paint on what faces the road ahead; bare carbon underneath.
          if (n.y > 0.0) col = liveryBlade(vPolar, atX, atY);
          gRough = 0.4; gCoat = 0.8; gCoatRough = 0.08;
        } else if (${is(PART.badge)}) {
          col = liveryMirror(vPolar, atX, atY);
          gRough = 0.4; gCoat = 0.8; gCoatRough = 0.08;
        } else if (${is(PART.helmet)}) {
          vec3 q = p - vec3(0.0, 0.725, 0.105);
          col = uHelmet;
          float turn = atan(abs(q.x), q.z), lift = q.y / 0.135;
          vec2 on = vec2(turn * 1.1, lift);
          if (uPattern < 0.5) {
            col = mix(col, uHelmet2, (1.0 - above(abs(abs(q.x) - 0.045) - 0.014)) * step(0.0, q.y));
            col = mix(col, vec3(0.02), (1.0 - above(abs(q.x) - 0.018)) * step(0.02, q.y));
            col = mix(col, uHelmet2, 1.0 - above(q.y + 0.028 + q.z * 0.25));
          } else if (uPattern < 1.5) {
            // Doodled over from edge to edge.
            float n = gNoise(vec2(q.x, q.z + q.y * 0.6) * 46.0) * 0.65 + gNoise(vec2(q.y - q.x * 0.4, q.z) * 58.0 + 7.0) * 0.35;
            float line_ = abs(fract(n * 4.2) - 0.5) - 0.13;
            col = mix(uHelmet2, uHelmet, above(line_));
          } else if (uPattern < 2.5) {
            // Two colours sweeping back round the sides.
            float sweep = on.y * 0.9 + sin(on.x * 1.7 + 0.5) * 0.55 - on.x * 0.32;
            col = mix(col, uHelmet2, above(sweep - 0.05) * (1.0 - above(sweep - 0.42)));
            col = mix(col, uHelmet3, above(sweep - 0.05) * (1.0 - above(sweep - 0.13)));
            col = mix(col, uHelmet2, 1.0 - above(sweep + 0.62));
          } else if (uPattern < 3.5) {
            // One colour, piped along the edges of the vents.
            col = mix(col, uHelmet2, 1.0 - above(abs(abs(q.x) - 0.052 + q.z * 0.12) - 0.0022));
            col = mix(col, uHelmet2, (1.0 - above(abs(lift - 0.30 + on.x * 0.08) - 0.014)));
            col = mix(col, uHelmet3, 1.0 - above(lift + 0.62));
          } else if (uPattern < 4.5) {
            // A cap over the top, a line round it, and the rest pale.
            float brim = lift - 0.36 - 0.10 * cos(on.x * 2.0);
            vec3 crown = mix(uHelmet, uHelmet2, 1.0 - above(abs(abs(q.x) - 0.030) - 0.0055));
            crown = mix(crown, uHelmet3, 1.0 - above(abs(q.x) - 0.007));
            col = mix(uHelmet2, crown, above(brim));
            col = mix(col, uHelmet3, 1.0 - above(abs(brim + 0.13) - 0.035));
            col = mix(col, uHelmet3, 1.0 - above(lift + 0.66));
          } else if (uPattern < 5.5) {
            vec2 tile = vec2(q.x, q.z + q.y * 0.35) * 26.0;
            vec2 cell = floor(tile), in_ = fract(tile);
            float pick = gHash(cell + step(in_.x + in_.y, 1.0) * 3.7);
            vec3 shard = pick < 0.40 ? uHelmet : pick < 0.72 ? uHelmet2 : uHelmet3;
            col = mix(uHelmet, shard, above(lift - 0.34));
            col = mix(col, uHelmet2, 1.0 - above(abs(lift - 0.26) - 0.03));
            col = mix(col, uHelmet3, 1.0 - above(lift + 0.55));
          } else {
            // Red mane on white, over blue.
            float mane = gNoise(vec2(q.x * 70.0, q.z * 22.0)) - 0.46;
            col = mix(uHelmet, uHelmet3, above(mane) * above(lift - 0.45));
            col = mix(uHelmet2, col, above(lift - 0.30));
            col = mix(col, vec3(0.86), 1.0 - above(abs(lift - 0.27) - 0.02));
          }
          // The strip across the top of the visor, where the biggest name goes.
          col = mix(col, vec3(0.03), (1.0 - above(abs(lift - 0.13) - 0.05)) * step(0.3, q.z / max(length(q.xz), 1e-4)));
          gRough = 0.3; gCoat = 1.0; gCoatRough = 0.03;
        } else if (${is(PART.visor)}) {
          col = vec3(0.16, 0.10, 0.045); gRough = 0.1; gMetal = 1.0; gCoat = 1.0; gCoatRough = 0.02;
        } else if (${is(PART.mirror)}) {
          col = vec3(0.86); gRough = 0.03; gMetal = 1.0; gCoat = 0.0;
        } else if (${is(PART.metal)}) {
          col = vec3(0.34, 0.33, 0.32); gGlint = 1.0; gRough = 0.34; gMetal = 1.0; gCoat = 0.0;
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
          // Lettered in the colour of the compound.
          float r2 = max(dot(p.yz, p.yz), 1e-4);
          vec2 turn = vec2(-p.z, p.y) / r2 * 0.159155;
          vec2 dx = vec2(dot(p.yz, gAcross.yz) / sqrt(r2) / 0.1296, dot(gAcross.yz, turn));
          vec2 dy = vec2(dot(p.yz, gDown.yz) / sqrt(r2) / 0.1296, dot(gDown.yz, turn));
          float reach = (out_ - 0.62) / 0.36;
          float ink = mix(liveryTyre(atan(p.y, -p.z) * 0.159155, reach, dx, dy), liverySpun(reach, 1.0).r, uSpin);
          col = mix(col, uCompound * 0.85, ink * step(0.0, reach) * step(reach, 1.0));
          gRough = mix(0.74, 0.4, uWet); gCoat = 0.0;
        } else if (${is(PART.rim)}) {
          float out_ = vPolar.y;
          vec2 at = vec2(-p.z, -p.y) / 0.216;
          vec3 still = liveryRim(at, vec2(-gAcross.z, -gAcross.y) / 0.216, vec2(-gDown.z, -gDown.y) / 0.216);
          col = mix(still, liverySpun(out_ / 0.6, 0.0), uSpin);
          gRough = 0.38; gMetal = 0.25; gCoat = 0.6; gCoatRough = 0.12;
        } else if (${is(PART.nut)}) {
          col = liverySwatch(2.0); gRough = 0.32; gMetal = 0.85; gCoat = 0.0;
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
        float lit = mix((1.0 - smoothstep(0.12, 0.42, length(led))) * 2.4, 1.0, smoothstep(0.3, 0.9, fwidth(vBody.x) * 58.0));
        totalEmissiveRadiance += vec3(1.0, 0.006, 0.004) * lit * (0.05 + 1.9 * uBeacon + 1.1 * uBrake);
      } else if (${is(PART.screen)}) {
        totalEmissiveRadiance += vec3(0.10, 0.55, 0.75) * 0.35;
      }`,
    around: /* glsl */ `
      if (uProbeOn * uSame > 0.5) {
        vec3 out_ = inverseTransformDirection(geometryNormal, viewMatrix);
        vec3 back = inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix);
        iblIrradiance = PI * envMapIntensity * mix(gSeen(out_, 0.84), gSeen(out_, 1.0), 0.4);
        radiance = gSeen(normalize(mix(back, out_, material.roughness * material.roughness)), material.roughness);
        #ifdef USE_CLEARCOAT
          clearcoatRadiance = gSeen(inverseTransformDirection(reflect(-geometryViewDir, geometryClearcoatNormal), viewMatrix), material.clearcoatRoughness);
        #endif
      }`,
    shade: /* glsl */ `
      {
        // Woven carbon and rubber scatter the sun; only paint throws it back whole.
        reflectedLight.directSpecular *= gGlint;
        float open = vShade;
        // Wheels turn, so what shades them is worked out from where they are.
        reflectedLight.indirectDiffuse *= open;
        float dull = mix(open, 1.0, 0.25);
        reflectedLight.indirectSpecular *= dull * open;
        #ifdef USE_CLEARCOAT
          clearcoatSpecularIndirect *= dull * smoothstep(0.02, 0.5, open);
        #endif
        reflectedLight.directDiffuse *= mix(open, 1.0, 0.55);
        if (uUnder > 0.0 && uProbeOn * uSame > 0.5) {
          // The lamps in a tunnel are in what the car sees. The sun is not.
          float dim = 1.0 - uUnder;
          reflectedLight.directDiffuse *= dim;
          reflectedLight.directSpecular *= dim;
          #ifdef USE_CLEARCOAT
            clearcoatSpecularDirect *= dim;
          #endif
        } else if (uUnder > 0.0) {
          // In a tunnel there is no sky to reflect. There are two rows of lamps, and
          // they run over the paint one after another.
          vec3 back = inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix);
          float up = max(back.y, 0.02), side = dot(back, uAcross);
          float onward = dot(back, cross(uAcross, vec3(0.0, 1.0, 0.0)));
          float row = exp(-gPow(abs(abs(side) / up - 1.15) * 2.1, 2.0)) * smoothstep(0.02, 0.25, back.y);
          float lamp = smoothstep(0.25, 0.40, abs(fract((uAlong + clamp(onward / up, -9.0, 9.0) * 4.0) / 6.4) - 0.5) * 2.0);
          float shine = 0.05 + 0.75 * gPow(1.0 - saturate(dot(geometryNormal, geometryViewDir)), 4.0);
          vec3 seen = vec3(1.0, 0.80, 0.52) * (0.03 + 3.4 * row * lamp) * shine * open * gCoat;
          float dim = 1.0 - uUnder;
          reflectedLight.directDiffuse *= dim;
          reflectedLight.directSpecular *= dim;
          reflectedLight.indirectDiffuse = mix(reflectedLight.indirectDiffuse, diffuseColor.rgb * vec3(1.0, 0.78, 0.50) * open * (0.16 + 0.42 * max(inverseTransformDirection(geometryNormal, viewMatrix).y, 0.0)), uUnder);
          reflectedLight.indirectSpecular = mix(reflectedLight.indirectSpecular, seen, uUnder);
          #ifdef USE_CLEARCOAT
            clearcoatSpecularIndirect *= dim;
            clearcoatSpecularDirect *= dim;
          #endif
        }
      }`,
  });
  return { material, uniforms };
}
