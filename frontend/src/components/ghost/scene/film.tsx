"use client";

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { BlendFunction, Effect, EffectAttribute } from "postprocessing";
import { Matrix4, Uniform, Vector2, Vector3, type Texture } from "three";

import { lookFor } from "@/lib/ghost/conditions";
import type { GhostRuntime } from "../runtime";
import type { AirUniforms } from "./air";

const CARS = 5;

/*
 * What a camera does to a picture of something fast.
 *
 * The shutter is open for a hundredth of a second, as it is on a broadcast
 * camera. For every pixel this works out where that bit of the world was when
 * the shutter opened, and smears along the line between. Cars carry their own
 * motion, so the one the camera is following stays sharp while the background
 * goes to streaks. A long lens also throws what is not at the car out of focus.
 */
const SHUTTER = /* glsl */ `
  uniform mat4 uToWorld;
  uniform mat4 uBefore;
  uniform mat4 uCarIn[${CARS}];
  uniform mat4 uCarBefore[${CARS}];
  uniform int uCars;
  uniform float uOpen;
  uniform float uFocus;
  uniform float uAperture;

  float metres(float depth) { return -getViewZ(depth); }
  /** Nothing a lens sees is so bright that it should wipe out what is beside it. */
  vec3 sane(vec3 c) { return min(c, vec3(16.0)); }

  void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
    vec4 world = uToWorld * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
    world /= world.w;
    vec4 was = uBefore * world;
    for (int i = 0; i < ${CARS}; i++) {
      if (i >= uCars) break;
      vec3 q = abs((uCarIn[i] * world).xyz - vec3(0.0, 0.58, 0.03));
      if (q.x < 1.06 && q.y < 0.555 && q.z < 2.75) was = uCarBefore[i] * world;
    }
    vec2 move = (uv - (was.xy / max(was.w, 1e-4) * 0.5 + 0.5)) * uOpen;
    float far = length(move * vec2(aspect, 1.0));
    move *= min(1.0, 0.11 / max(far, 1e-5));

    float here = metres(depth);
    float soft = uAperture * clamp(abs(1.0 - uFocus / max(here, 0.1)) - 0.12, 0.0, 1.0);
    vec2 px = move * resolution;
    if (dot(px, px) < 1.0 && soft * resolution.y < 0.7) { outputColor = vec4(sane(inputColor.rgb), inputColor.a); return; }

    float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    vec3 sum = sane(inputColor.rgb);
    float total = 1.0;
    for (int i = 0; i < TAPS; i++) {
      float t = (float(i) + grain) / float(TAPS) - 0.5;
      float a = (float(i) + grain) * 2.39996;
      vec2 at = uv + move * t + vec2(cos(a) / aspect, sin(a)) * soft * sqrt((float(i) + 0.5) / float(TAPS));
      at = clamp(at, texelSize, 1.0 - texelSize);
      // What is nearer than this pixel is in front of it, and does not belong in its smear.
      float there = metres(textureLod(depthBuffer, at, 0.0).r);
      float w = step(here * 0.82 - 0.6, there);
      sum += sane(textureLod(inputBuffer, at, 0.0).rgb) * w;
      total += w;
    }
    outputColor = vec4(sum / total, inputColor.a);
  }
`;

class ShutterEffect extends Effect {
  constructor(taps: number) {
    super("Shutter", SHUTTER, {
      attributes: EffectAttribute.DEPTH | EffectAttribute.CONVOLUTION,
      blendFunction: BlendFunction.NORMAL,
      defines: new Map([["TAPS", String(taps)]]),
      uniforms: new Map<string, Uniform>([
        ["uToWorld", new Uniform(new Matrix4())],
        ["uBefore", new Uniform(new Matrix4())],
        ["uCarIn", new Uniform(Array.from({ length: CARS }, () => new Matrix4()))],
        ["uCarBefore", new Uniform(Array.from({ length: CARS }, () => new Matrix4()))],
        ["uCars", new Uniform(0)],
        ["uOpen", new Uniform(0)],
        ["uFocus", new Uniform(10)],
        ["uAperture", new Uniform(0)],
      ]),
    });
  }
}

/** Seconds the shutter is open. */
const OPEN = 0.0105;

export const Shutter = forwardRef<ShutterEffect, { runtime: GhostRuntime; taps: number; still: boolean }>(
  function Shutter({ runtime, taps, still }, ref) {
    const { camera } = useThree();
    const effect = useMemo(() => new ShutterEffect(taps), [taps]);
    useEffect(() => () => effect.dispose(), [effect]);
    useImperativeHandle(ref, () => effect, [effect]);
    const live = useRef(effect);
    useEffect(() => { live.current = effect; }, [effect]);
    const memory = useRef({
      view: new Matrix4(), cars: new Map<string, Matrix4>(), cuts: -1, clock: 0, known: false,
      now: new Matrix4(),
      x: new Vector3(), y: new Vector3(), z: new Vector3(),
    });
    // After the camera has settled, before anything is drawn.
    useFrame(() => {
      const { uniforms } = live.current;
      const m = memory.current;
      const { clock } = runtime;
      const dt = Math.abs(clock - m.clock);
      m.now.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      uniforms.get("uToWorld")!.value.copy(m.now).invert();
      const fresh = m.known && m.cuts === runtime.view.cuts && dt > 1e-5;
      // Wound along at thirty times the speed, everything would be a smear.
      const open = still || !fresh || runtime.mapView > 0 ? 0 : Math.min(1.6, OPEN / dt) / (runtime.rushing ? 3 : 1);
      uniforms.get("uOpen")!.value = open;
      uniforms.get("uBefore")!.value.copy(fresh ? m.view : m.now);
      const cars = runtime.nearest(CARS);
      const seen = new Map<string, Matrix4>();
      cars.forEach(({ actor }, i) => {
        const f = actor.frame;
        m.z.set(f.fx, f.fy, f.fz);
        m.y.set(f.ux, f.uy, f.uz);
        m.x.crossVectors(m.y, m.z).normalize();
        m.y.crossVectors(m.z, m.x).normalize();
        const place = new Matrix4().makeBasis(m.x, m.y, m.z).setPosition(f.x, f.y, f.z);
        const inside = (uniforms.get("uCarIn")!.value as Matrix4[])[i].copy(place).invert();
        const before = m.cars.get(actor.id) ?? place;
        (uniforms.get("uCarBefore")!.value as Matrix4[])[i]
          .copy(fresh ? m.view : m.now).multiply(fresh ? before : place).multiply(inside);
        seen.set(actor.id, place);
      });
      m.cars = seen;
      uniforms.get("uCars")!.value = cars.length;
      const { view, hero } = runtime;
      const away = Math.hypot(view.x - hero.frame.x, view.y - hero.frame.y, view.z - hero.frame.z);
      const fov = "fov" in camera ? (camera.fov as number) : 50;
      uniforms.get("uFocus")!.value = away;
      // The longer the lens, the shallower the focus.
      const soft = view.soft ?? (view.close ? 0 : Math.max(0, Math.min(1, (34 - fov) / 22)));
      uniforms.get("uAperture")!.value = runtime.mapView > 0 ? 0 : soft * 0.0052;
      m.view.copy(m.now);
      m.cuts = runtime.view.cuts;
      m.clock = clock;
      m.known = true;
    }, 0);
    return <primitive object={effect} dispose={null} />;
  },
);

/*
 * The film: exposure, a filmic response, a little grade, grain, and rain on the
 * glass in front of it.
 */
const FILM = /* glsl */ `
  #include <tonemapping_pars_fragment>
  uniform float uClock;
  /** Never stops, for the grain. The other one is the lap's. */
  uniform float uFlicker;
  uniform float uGlass;
  uniform float uSoak;
  uniform float uPunch;
  /** 1 when it is being shown as a film. */
  uniform float uReel;
  /** The eye opening up in a tunnel. */
  uniform float uIris;
  uniform vec3 uGain;
  uniform vec3 uLift;
  uniform vec3 uGamma;
  uniform vec2 uColour;
  uniform sampler2D uGrainMap;

  float gCube(float x) { return x * x * x; }
  float fHash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  /**
   * Water on the lens: a few drops, too close to be in focus. Each is a small
   * lens itself, so the world is upside down in it. They land, sit, and are blown
   * off towards the edge. Gives where to look instead, and how much to believe it.
   */
  vec3 onLens(vec2 uv) {
    vec2 screen = vec2(aspect, 1.0);
    vec3 best = vec3(uv, 0.0);
    for (int i = 0; i < 14; i++) {
      float n = float(i);
      float life = uClock / (1.5 + 2.6 * fHash(vec2(n, 3.7))) + n * 0.37;
      float turn = floor(life), age = life - turn;
      vec2 who = vec2(n * 3.1 + turn * 0.71, turn * 1.93 + n);
      if (fHash(who + 5.0) > 0.62 * uGlass) continue;
      vec2 at = vec2(fHash(who), fHash(who + 1.3));
      vec2 out_ = at - vec2(0.5, 0.45);
      float blown = max(age - 0.62, 0.0) / 0.38;
      at += out_ * blown * blown * 0.75;
      float r = mix(0.005, 0.0165, gCube(fHash(who + 2.9))) * smoothstep(0.0, 0.03, age) * (1.0 - 0.5 * blown);
      vec2 d = (uv - at) * screen;
      // Never quite round, and drawn out as it goes.
      vec2 way = normalize(out_ + 1e-4);
      float down = dot(d, way);
      d = d - way * down * (1.0 - 1.0 / (1.0 + 2.2 * blown));
      d.x *= 0.85 + 0.35 * fHash(who + 4.4);
      float k = length(d) / max(r, 1e-4);
      if (k > 1.0) continue;
      float body = (1.0 - smoothstep(0.55, 1.0, k)) * (1.0 - blown * 0.6);
      if (body > best.z) best = vec3(at - d / screen * (9.0 + 14.0 * k * k), body);
    }
    return best;
  }

  void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
    vec3 col = max(inputColor.rgb, 0.0);
    {
      // The edge a broadcast camera puts on everything. Never on a highlight.
      vec3 round_ = textureLod(inputBuffer, uv + vec2(texelSize.x, 0.0), 0.0).rgb + textureLod(inputBuffer, uv - vec2(texelSize.x, 0.0), 0.0).rgb
        + textureLod(inputBuffer, uv + vec2(0.0, texelSize.y), 0.0).rgb + textureLod(inputBuffer, uv - vec2(0.0, texelSize.y), 0.0).rgb;
      vec3 crisp = col - round_ * 0.25;
      float bright = max(col.r, max(col.g, col.b));
      col = max(col + clamp(crisp, -0.05 * bright - 0.002, 0.05 * bright + 0.002) * 0.55 * (1.0 - smoothstep(1.5, 4.0, bright)), 0.0);
    }
    col *= uIris;
    if (uGlass > 0.0) {
      vec3 drop = onLens(uv);
      if (drop.z > 0.0) {
        vec2 at = clamp(drop.xy, 0.002, 0.998);
        vec2 soft = vec2(1.0 / aspect, 1.0) * 0.012;
        vec3 seen = min(textureLod(inputBuffer, at, 0.0).rgb, 4.0) + min(textureLod(inputBuffer, at + soft, 0.0).rgb, 4.0)
          + min(textureLod(inputBuffer, at - soft, 0.0).rgb, 4.0) + min(textureLod(inputBuffer, at + soft * vec2(-1.0, 1.0), 0.0).rgb, 4.0);
        col = mix(col, seen * 0.25 * mix(0.55, 0.95, drop.z), drop.z * 0.82);
      }
    }
    vec2 centre = (uv - 0.5) * vec2(mix(1.0, aspect, 0.55), 1.0);
    col *= mix(1.0, mix(0.62, 0.40, uReel), smoothstep(0.32, 0.98, length(centre)));
    col = AgXToneMapping(col);
    vec3 shown = pow(max(col, 1e-5), vec3(1.0 / 2.2));
    // AgX keeps every highlight and hands back a flat picture. Put the snap in.
    vec3 snapped = shown * shown * (3.0 - 2.0 * shown);
    shown = mix(shown, mix(snapped, snapped * snapped * (3.0 - 2.0 * snapped), max(uPunch - 1.0, 0.0)), min(uPunch, 1.0));
    // The grade: lift, gamma, gain, then how much colour, and how much of it green.
    shown = pow(max(shown * uGain + uLift * (1.0 - shown), 0.0), uGamma);
    float grey = dot(shown, vec3(0.2126, 0.7152, 0.0722));
    float leafy = clamp((shown.g - max(shown.r * 0.92, shown.b)) * 5.0, 0.0, 1.0);
    shown = max(mix(vec3(grey), shown, 1.09 * uColour.x * mix(1.0, uColour.y, leafy)), 0.0);
    if (uReel > 0.0) {
      // Less colour, deeper blacks, green-blue in the dark and warmth in the lights.
      float level = clamp(dot(shown, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
      vec3 graded = mix(vec3(level), shown, 0.86);
      graded = mix(graded, graded * graded * (3.0 - 2.0 * graded), 0.42) * 0.97;
      graded *= mix(vec3(0.88, 1.01, 1.03), vec3(1.035, 1.0, 0.945), smoothstep(0.05, 0.75, level));
      shown = mix(shown, max(graded, 0.0), uReel);
    }
    float speck = texture2D(uGrainMap, gl_FragCoord.xy / 128.0 + vec2(fract(uFlicker * 13.7), fract(uFlicker * 7.9))).r - 0.5;
    shown += speck * mix(0.034, 0.052, uReel) * (1.0 - 0.6 * grey);
    outputColor = vec4(pow(max(shown, 1e-5), vec3(2.2)), inputColor.a);
  }
`;

class FilmEffect extends Effect {
  constructor(grain: Texture) {
    super("Film", FILM, {
      blendFunction: BlendFunction.NORMAL,
      uniforms: new Map<string, Uniform>([
        ["uClock", new Uniform(0)],
        ["uFlicker", new Uniform(0)],
        ["uGlass", new Uniform(0)],
        ["uSoak", new Uniform(0)],
        ["uPunch", new Uniform(0.55)],
        ["uReel", new Uniform(0)],
        ["uIris", new Uniform(1)],
        ["uGain", new Uniform(new Vector3(1, 1, 1))],
        ["uLift", new Uniform(new Vector3())],
        ["uGamma", new Uniform(new Vector3(1, 1, 1))],
        ["uColour", new Uniform(new Vector2(1, 1))],
        ["uGrainMap", new Uniform(grain)],
      ]),
    });
  }
}

export const Film = forwardRef<FilmEffect, { runtime: GhostRuntime; air: AirUniforms; grain: Texture; still: boolean }>(
  function Film({ runtime, air, grain, still }, ref) {
    const effect = useMemo(() => new FilmEffect(grain), [grain]);
    useEffect(() => () => effect.dispose(), [effect]);
    useImperativeHandle(ref, () => effect, [effect]);
    const live = useRef({ effect, air });
    useEffect(() => { live.current = { effect, air }; }, [effect, air]);
    const iris = useRef(1);
    useFrame((_, delta) => {
      const { uniforms } = live.current.effect;
      const weather = live.current.air;
      const { grade } = lookFor(runtime.conditions, runtime.state.weather);
      // A map is a drawing. Nobody grades a drawing.
      const how = 1 - runtime.mapView;
      const towards = (values: readonly number[], rest: number) => values.map((value) => rest + (value - rest) * how) as [number, number, number];
      uniforms.get("uGain")!.value.set(...towards(grade.gain, 1));
      uniforms.get("uLift")!.value.set(...towards(grade.lift, 0));
      uniforms.get("uGamma")!.value.set(...towards(grade.gamma, 1));
      uniforms.get("uColour")!.value.set(...towards([grade.saturation, grade.green], 1).slice(0, 2));
      // It takes a moment to see in the dark, and a shorter one to come back out.
      const wanted = 1 + 1.1 * runtime.cover * weather.uDay.value;
      iris.current += (wanted - iris.current) * (runtime.view.cut || still ? 1 : 1 - Math.exp(-Math.min(0.1, delta) * (wanted > iris.current ? 2.4 : 4.5)));
      uniforms.get("uIris")!.value = iris.current;
      uniforms.get("uClock")!.value = still ? 0 : runtime.clock + 100;
      uniforms.get("uFlicker")!.value = still ? 0 : runtime.now % 997;
      uniforms.get("uSoak")!.value = weather.uWet.value;
      uniforms.get("uReel")!.value = runtime.state.camera === "cinema" ? 1 : 0;
      uniforms.get("uPunch")!.value = 0.6 + 0.26 * weather.uDay.value;
      // Drops that come and go are movement too.
      uniforms.get("uGlass")!.value = still || runtime.mapView > 0 ? 0 : weather.uRain.value * runtime.view.glass;
    }, 0);
    return <primitive object={effect} dispose={null} />;
  },
);

