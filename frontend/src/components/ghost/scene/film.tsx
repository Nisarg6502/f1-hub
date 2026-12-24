"use client";

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { BlendFunction, Effect, EffectAttribute } from "postprocessing";
import { Matrix4, Uniform, Vector3, type Texture } from "three";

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
      uniforms.get("uAperture")!.value = view.close || runtime.mapView > 0 ? 0 : Math.max(0, Math.min(1, (34 - fov) / 22)) * 0.0052;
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
  uniform sampler2D uGrainMap;

  float fHash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  /** Slope of the beads on the lens: some sit, some are blown off. */
  vec3 beads(vec2 uv, float size, float share, float seed) {
    vec2 p = uv * vec2(aspect, 1.0) * size + seed;
    vec2 cell = floor(p);
    vec2 f = fract(p) - 0.5;
    float roll = fHash(cell);
    float life = uClock * (0.22 + 0.35 * roll) + roll * 17.0;
    float turn = floor(life), age = fract(life);
    float pick = fHash(cell + turn * 1.37 + 0.5);
    if (pick > share) return vec3(0.0);
    vec2 off = (vec2(fHash(cell + turn + 2.1), fHash(cell - turn + 5.3)) - 0.5) * 0.55;
    vec2 d = f - off;
    // Run downwards a little out of round, as drops on glass are.
    d *= vec2(1.0, 0.78 + 0.3 * roll);
    float r = (0.07 + 0.15 * fHash(cell + 9.1 + turn)) * smoothstep(0.0, 0.04, age) * smoothstep(1.0, 0.7, age);
    float k = length(d) / max(r, 1e-3);
    float body = smoothstep(1.0, 0.15, k);
    return vec3(d / max(r, 1e-3) * body, body);
  }
  vec3 glass(vec2 uv) {
    vec3 big = beads(uv, 12.0, 0.10 * uGlass, 0.0);
    vec3 small = beads(uv, 27.0, 0.22 * uGlass, 31.7);
    return big.z > small.z ? big : small * vec3(0.6, 0.6, 1.0);
  }

  void mainUv(inout vec2 uv) {
    if (uGlass > 0.0) uv = clamp(uv - glass(uv).xy * vec2(1.0 / aspect, 1.0) * 0.045, 0.001, 0.999);
  }

  void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
    vec3 col = max(inputColor.rgb, 0.0);
    vec2 centre = (uv - 0.5) * vec2(mix(1.0, aspect, 0.55), 1.0);
    col *= mix(1.0, 0.62, smoothstep(0.32, 0.98, length(centre)));
    col = AgXToneMapping(col);
    vec3 shown = pow(max(col, 1e-5), vec3(1.0 / 2.2));
    // AgX keeps every highlight and hands back a flat picture. Put the snap in.
    vec3 snapped = shown * shown * (3.0 - 2.0 * shown);
    shown = mix(shown, mix(snapped, snapped * snapped * (3.0 - 2.0 * snapped), max(uPunch - 1.0, 0.0)), min(uPunch, 1.0));
    float grey = dot(shown, vec3(0.2126, 0.7152, 0.0722));
    shown = max(mix(vec3(grey), shown, mix(1.20, 1.16, uSoak)), 0.0);
    // Cool in the shadows, warm in the lights; colder still in the wet.
    shown += (vec3(-0.010, 0.000, 0.016) * (1.0 - grey) + vec3(0.012, 0.005, -0.010) * grey) * mix(1.0, 1.5, uSoak);
    float speck = texture2D(uGrainMap, gl_FragCoord.xy / 128.0 + vec2(fract(uFlicker * 13.7), fract(uFlicker * 7.9))).r - 0.5;
    shown += speck * 0.034 * (1.0 - 0.6 * grey);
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
    useFrame(() => {
      const { uniforms } = live.current.effect;
      const weather = live.current.air;
      uniforms.get("uClock")!.value = still ? 0 : runtime.clock + 100;
      uniforms.get("uFlicker")!.value = still ? 0 : runtime.now % 997;
      uniforms.get("uSoak")!.value = weather.uWet.value;
      uniforms.get("uPunch")!.value = 0.6 + 0.26 * weather.uDay.value;
      uniforms.get("uGlass")!.value = still || runtime.mapView > 0 ? 0 : weather.uRain.value * runtime.view.glass;
    }, 0);
    return <primitive object={effect} dispose={null} />;
  },
);

