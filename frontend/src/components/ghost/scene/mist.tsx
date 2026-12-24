"use client";

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { BlendFunction, Effect, EffectAttribute } from "postprocessing";
import {
  BufferAttribute,
  BufferGeometry,
  HalfFloatType,
  Matrix4,
  Mesh,
  Scene,
  ShaderMaterial,
  Uniform,
  Vector2,
  WebGLRenderTarget,
  type PerspectiveCamera,
  type Texture,
  type WebGLRenderer,
} from "three";

import type { GhostRuntime } from "../runtime";
import { AIR, LAMPS, MATHS, type AirUniforms } from "./air";
import { cloudTexture, createWakes, NODES, updateWakes, WAKES, type WakeUniforms } from "./wake";

/**
 * Lines shared by everything that asks where a point is in a car's wake:
 * how far behind it, how far to the side, how high, and how much water was
 * being thrown there.
 */
export const WAKE = /* glsl */ `
  uniform vec4 uNode[${WAKES * NODES}];
  uniform vec4 uSide[${WAKES * NODES}];
  uniform vec4 uTail[${WAKES}];
  uniform vec4 uGone[${WAKES}];
  uniform vec4 uLow[${WAKES}];
  uniform vec4 uHigh[${WAKES}];
  uniform int uWakes;
  uniform float uClock;
  uniform vec4 uClear;
`;

/*
 * Mist, worked out along each line of sight.
 *
 * Water torn up by the tyres is not a flat picture facing the camera: it has a
 * front and a back, it is dark inside and bright where a floodlight shines
 * through its edge, and cars drive into it. So for every pixel this walks into
 * the scene, adds up how much water is in the way and how much light it sends
 * back, and stops at whatever solid thing it meets. It is drawn small, because
 * mist has no edges to lose, and laid over the full picture afterwards.
 */
const MARCH = /* glsl */ `
  precision highp sampler3D;
  uniform sampler2D uDepth;
  uniform sampler3D uCloudMap;
  uniform mat4 uToWorld;
  uniform vec3 uAhead;
  uniform vec2 uRange;
  ${MATHS}
  ${AIR}
  ${WAKE}
  varying vec2 vUv;

  float metres(float depth) {
    return uRange.x * uRange.y / (uRange.y - depth * (uRange.y - uRange.x));
  }

  /** x: how much water. y: metres to the edge of the wake. z: how far up inside it. w: how old. */
  vec4 water(vec3 p, int c) {
    int from = c * ${NODES};
    int near = 0;
    float best = 1e12;
    for (int i = 0; i < ${NODES}; i++) {
      vec2 q = p.xz - uNode[from + i].xz;
      float d2 = dot(q, q);
      if (d2 < best) { best = d2; near = i; }
    }
    vec4 node = uNode[from + near];
    vec4 side = uSide[from + near];
    vec2 q = p.xz - node.xz;
    // Forward is right, turned a quarter.
    float ahead = q.x * side.y - q.y * side.x;
    float across = q.x * side.x + q.y * side.y;
    float behind = node.w - ahead;
    int next = ahead > 0.0 ? max(near - 1, 0) : min(near + 1, ${NODES - 1});
    vec4 other = uNode[from + next];
    vec4 last = uSide[from + next];
    float t = clamp(abs(ahead) / max(abs(other.w - node.w), 0.01), 0.0, 1.0);
    float ground = mix(node.y, other.y, t);
    float thrown = mix(side.z, last.z, t);
    float age = max(0.0, mix(side.w, last.w, t));
    float up = p.y - ground;
    float x = abs(across);

    // Behind the back wheels the water goes up in two arcs, one off each tyre,
    // fast at first and then hardly at all.
    float b = behind - 1.75;
    float after = max(b, 0.0);
    float rise = 1.0 - exp(-after * 0.24);
    float tall = 0.35 + (0.7 + 3.3 * thrown) * rise + 0.006 * after;
    float wide = 1.05 + 1.55 * (1.0 - exp(-after * 0.13)) + 0.012 * after;
    float out_ = max(max(x - wide, up - tall), max(-up - 0.1, -2.9 - b));
    if (out_ > 0.9) return vec4(0.0, out_ - 0.6, 0.0, age);

    float v = clamp(up / tall, 0.0, 1.0);
    float arcAt = 0.80 + 0.45 * rise + v * 0.30 * rise;
    float arcWide = 0.26 + 0.62 * rise + 0.02 * after;
    float arcs = exp(-gPow(abs(x - arcAt) / arcWide, 2.0));
    float middle = (1.0 - exp(-after * 0.10)) * exp(-gPow(x / (wide * 0.7), 2.0));
    float shape = max(arcs, middle * 0.85) * (1.0 - smoothstep(wide * 0.5, wide + 0.5, x));
    // Thick at the road, thinner going up, torn off at the top.
    shape *= gPow(1.0 - v, 0.55) * smoothstep(-0.3, 1.6, b);
    // And low sheets, out sideways from all four tyres.
    float hug = x - 0.92;
    float sheet = smoothstep(-0.12, 0.05, hug) * exp(-max(hug, 0.0) * 1.15)
      * (1.0 - smoothstep(0.0, 0.24 + 0.36 * max(hug, 0.0), up));
    sheet *= smoothstep(-3.5, -2.9, b) * exp(-max(b, 0.0) * 0.11) * (b < -0.6 ? 0.55 * exp(-(b + 3.0) * 0.4) + 0.12 : 1.0);

    // The cloud was left where it was thrown, carried on a little, and has been
    // spreading since. Close to the car it is drawn out into streaks.
    float kmh = uGone[c].y;
    float carried = kmh * 4.2 * (1.0 - exp(-age * 7.0));
    float along = uGone[c].x - behind - carried;
    // The scale of the cloud is never bent to do that: this far round a lap, the
    // smallest change of scale moves it by metres, and it turns to static.
    float young = exp(-after * 0.07);
    float seed = uGone[c].z * 0.37;
    vec3 at = vec3(along, across, up - age * 0.5);
    float billow = textureLod(uCloudMap, at * vec3(0.085, 0.11, 0.12) + seed, 0.0).r;
    vec2 streak = textureLod(uCloudMap, at * vec3(0.060, 0.42, 0.42) + seed * 1.7 + billow * 0.12, 0.0).rg;
    float torn = mix(billow * 0.62 + streak.r * 0.24, billow * 0.42 + streak.r * 0.38, young) + streak.g * 0.17;

    float thick = shape * 1.12 - (1.0 - torn) * (0.95 + 0.75 * v);
    float soft = clamp(thick * 1.7, 0.0, 1.0);
    float amount = soft * (0.25 + 0.75 * torn);
    amount *= 1.0 * exp(-after * 0.075) + 0.24 * exp(-age * 0.9);
    float spat = clamp(sheet * 1.5 - (1.0 - streak.g) * 0.85, 0.0, 1.0);
    amount += spat * 2.4;
    amount *= thrown * thrown * (1.0 - smoothstep(2.1, 3.0, age));
    return vec4(amount, max(out_ - 0.6, 0.0), v, tall);
  }

  /** Mist sends most light onwards, so it glows when the lamp is behind it. */
  float onwards(float c) {
    float g = 0.62;
    float hg = (1.0 - g * g) / gPow(1.0 + g * g - 2.0 * g * c, 1.5);
    return mix(0.75, hg, 0.55);
  }

  void main() {
    vec4 far = uToWorld * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
    vec3 ray = normalize(far.xyz / far.w - cameraPosition);
    float solid = metres(texture2D(uDepth, vUv).r) / max(dot(ray, uAhead), 0.05);

    bool hit[${WAKES}];
    float start = 1e6, stop_ = 0.0;
    for (int c = 0; c < ${WAKES}; c++) {
      hit[c] = false;
      if (c >= uWakes) break;
      vec3 a = (uLow[c].xyz - cameraPosition) / (ray + 1e-6);
      vec3 b = (uHigh[c].xyz - cameraPosition) / (ray + 1e-6);
      vec3 lo = min(a, b), hi = max(a, b);
      float in_ = max(max(lo.x, lo.y), max(lo.z, 0.0));
      float out_ = min(min(hi.x, hi.y), hi.z);
      if (out_ > in_) {
        hit[c] = true;
        start = min(start, in_);
        stop_ = max(stop_, out_);
      }
    }
    stop_ = min(stop_, min(solid, 420.0));
    gl_FragColor = vec4(0.0);
    if (start >= stop_) return;

    ivec2 cell = ivec2(gl_FragCoord.xy) % 3;
    float dither = (float((cell.x * 4 + cell.y * 7) % 9) + 0.5) / 9.0;
    float t = start + 0.05;
    float through = 1.0;
    vec3 light = vec3(0.0);
    float seen = 0.0, weight = 0.0;
    float sunward = onwards(dot(ray, uSunDir));
    vec3 toCar = uClear.xyz - cameraPosition;
    float carFar = length(toCar);
    toCar /= max(carFar, 0.01);

    bool begun = false;
    for (int i = 0; i < STEPS; i++) {
      if (t >= stop_ || through < 0.015) break;
      vec3 p = cameraPosition + ray * t;
      float base = 0.30 + t * 0.011;
      float edge = 1e3, amount = 0.0, high = 0.0, tall = 1.0;
      vec3 red = vec3(0.0);
      for (int c = 0; c < ${WAKES}; c++) {
        if (c >= uWakes) break;
        if (!hit[c]) continue;
        vec4 w = water(p, c);
        edge = min(edge, w.y);
        if (w.x > 0.0) {
          if (w.x > amount) { high = w.z; tall = w.w; }
          amount += w.x;
          vec3 off = p - uTail[c].xyz;
          float d2 = dot(off, off);
          red += vec3(1.0, 0.012, 0.008) * uTail[c].w * w.x * exp(-d2 * 0.45) / (0.12 + d2);
        }
      }
      if (edge > 0.0) { t += max(edge * 0.8, base * 0.8); continue; }
      if (!begun) { begun = true; t += dither * base; p = cameraPosition + ray * t; if (t >= stop_) break; }
      // Leave a way to see the car you are following.
      if (uClear.w > 0.0) {
        float down = clamp(dot(p - cameraPosition, toCar), 0.0, carFar + 1.0);
        float off = length(p - cameraPosition - toCar * down);
        amount *= 1.0 - uClear.w * (1.0 - smoothstep(0.7, 2.5, off)) * step(t, carFar + 1.0);
      }
      amount *= smoothstep(0.3, 1.6, t);
      if (amount > 0.002) {
        float lost = 1.0 - exp(-amount * base * 1.15);
        // Light has to get in from above, through whatever water is over it.
        float over = (1.0 - high) * tall * 0.40;
        float shade = exp(-over * min(amount, 1.6));
        vec3 glow = mix(uHorizon, uZenith, 0.45) * (0.34 + 1.05 * shade) + uBounce * 0.14;
        glow += uSunLight * 0.115 * sunward * shade * (1.0 - 0.8 * uCloud);
        float lamps = 0.0;
        for (int l = 0; l < ${LAMPS}; l++) {
          if (l >= uLampCount) break;
          vec3 to = uLamps[l].xyz - p;
          float d2 = dot(to, to);
          lamps += uLamps[l].w / (16.0 + d2) * onwards(dot(ray, to) / sqrt(d2 + 0.01));
        }
        glow += LAMP_TINT * lamps * LAMP_POWER * uLampsOn * 0.115 * (0.22 + 0.95 * shade);
        glow += red / max(amount, 0.05) * 0.75;
        light += through * lost * glow;
        seen += through * lost * t;
        weight += through * lost;
        through *= 1.0 - lost;
      }
      t += base;
    }
    if (weight <= 0.0) return;
    vec3 where = cameraPosition + ray * (seen / weight);
    light = throughAir(light / weight, where) * weight;
    gl_FragColor = vec4(light, 1.0 - through);
  }
`;

/*
 * Neighbouring pixels start their walk at nine different depths. Averaging each
 * with its neighbours at the same distance gives every one of them all nine.
 */
const TIDY = /* glsl */ `
  uniform sampler2D uMist;
  uniform sampler2D uDepth;
  uniform vec2 uGrid;
  uniform vec2 uRange;
  float metres(vec2 at) {
    return uRange.x * uRange.y / (uRange.y - textureLod(uDepth, at, 0.0).r * (uRange.y - uRange.x));
  }
  void main() {
    vec2 uv = gl_FragCoord.xy / uGrid;
    float here = metres(uv);
    vec4 sum = vec4(0.0);
    float total = 0.0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 at = uv + vec2(float(x), float(y)) / uGrid;
        float w = abs(metres(at) - here) < 0.06 * here + 0.1 ? 1.0 : 0.02;
        sum += textureLod(uMist, at, 0.0) * w;
        total += w;
      }
    }
    gl_FragColor = sum / total;
  }
`;

/** Laid over the picture, taking care at the edges of things. */
const OVER = /* glsl */ `
  uniform sampler2D uMist;
  uniform vec2 uGrid;
  uniform float uOn;

  void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
    outputColor = inputColor;
    if (uOn < 0.5) return;
    float here = -getViewZ(depth);
    vec2 cell = uv * uGrid - 0.5;
    vec2 base = floor(cell);
    vec4 sum = vec4(0.0);
    float total = 0.0;
    // The four pixels of the small picture round this one, trusting those at the
    // same distance.
    vec2 part = fract(cell);
    for (int y = 0; y <= 1; y++) {
      for (int x = 0; x <= 1; x++) {
        vec2 step_ = vec2(float(x), float(y));
        vec2 at = (base + step_ + 0.5) / uGrid;
        vec2 near = mix(1.0 - part, part, step_);
        float there = -getViewZ(textureLod(depthBuffer, at, 0.0).r);
        float w = (near.x * near.y + 1e-3) / (0.02 + abs(there - here) / max(here, 0.1));
        sum += textureLod(uMist, at, 0.0) * w;
        total += w;
      }
    }
    sum /= total;
    outputColor.rgb = inputColor.rgb * (1.0 - sum.a) + sum.rgb;
  }
`;

class MistEffect extends Effect {
  private readonly rough = new WebGLRenderTarget(4, 4, { type: HalfFloatType, depthBuffer: false });
  private readonly target = new WebGLRenderTarget(4, 4, { type: HalfFloatType, depthBuffer: false });
  private readonly stage = new Scene();
  private readonly size = new Vector2(4, 4);
  private readonly tidyStage = new Scene();
  readonly march: ShaderMaterial;
  private readonly tidy: ShaderMaterial;
  camera: PerspectiveCamera | null = null;
  /** The most rows to work out. */
  rows = 540;

  constructor(uniforms: AirUniforms & WakeUniforms, cloud: Texture, steps: number) {
    super("Mist", OVER, {
      attributes: EffectAttribute.DEPTH,
      blendFunction: BlendFunction.NORMAL,
      uniforms: new Map<string, Uniform>([
        ["uMist", new Uniform(null)],
        ["uGrid", new Uniform(new Vector2(4, 4))],
        ["uOn", new Uniform(0)],
      ]),
    });
    this.uniforms.get("uMist")!.value = this.target.texture;
    this.march = new ShaderMaterial({
      depthTest: false, depthWrite: false,
      defines: { STEPS: steps },
      uniforms: {
        ...uniforms,
        uDepth: { value: null }, uCloudMap: { value: cloud }, uToWorld: { value: new Matrix4() },
        uAhead: { value: null }, uRange: { value: new Vector2() },
      },
      vertexShader: "varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: MARCH,
    });
    const { uDepth, uRange } = this.march.uniforms;
    this.tidy = new ShaderMaterial({
      depthTest: false, depthWrite: false,
      uniforms: { uMist: { value: this.rough.texture }, uGrid: this.uniforms.get("uGrid")!, uDepth, uRange },
      vertexShader: "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: TIDY,
    });
    const triangle = new BufferGeometry();
    triangle.setAttribute("position", new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    for (const [stage, material] of [[this.stage, this.march], [this.tidyStage, this.tidy]] as const) {
      const mesh = new Mesh(triangle, material);
      mesh.frustumCulled = false;
      stage.add(mesh);
    }
  }

  /** For building the shaders before they are needed. */
  get asides(): Scene[] {
    return [this.stage, this.tidyStage];
  }

  setDepthTexture(depth: Texture) {
    this.march.uniforms.uDepth.value = depth;
  }

  setSize(width: number, height: number) {
    this.size.set(width, height);
  }

  update(renderer: WebGLRenderer) {
    const { march, camera, target, rough } = this;
    const on = march.uniforms.uWakes.value > 0 && camera !== null;
    this.uniforms.get("uOn")!.value = on ? 1 : 0;
    if (!on || !camera) return;
    const scale = Math.min(0.5, this.rows / this.size.y);
    const w = Math.max(4, Math.round(this.size.x * scale)), h = Math.max(4, Math.round(this.size.y * scale));
    if (target.width !== w || target.height !== h) {
      target.setSize(w, h);
      rough.setSize(w, h);
    }
    this.uniforms.get("uGrid")!.value.set(w, h);
    march.uniforms.uToWorld.value.multiplyMatrices(camera.matrixWorld, camera.projectionMatrixInverse);
    march.uniforms.uAhead.value ??= camera.position.clone();
    camera.getWorldDirection(march.uniforms.uAhead.value);
    march.uniforms.uRange.value.set(camera.near, camera.far);
    const before = renderer.getRenderTarget();
    renderer.setRenderTarget(rough);
    renderer.render(this.stage, camera);
    renderer.setRenderTarget(target);
    renderer.render(this.tidyStage, camera);
    renderer.setRenderTarget(before);
  }

  dispose() {
    this.target.dispose();
    this.rough.dispose();
    this.march.dispose();
    this.tidy.dispose();
    (this.stage.children[0] as Mesh).geometry.dispose();
    super.dispose();
  }
}

/** One set of wakes for the scene, kept up to date once the camera has settled. */
export function useWakes(): WakeUniforms {
  return useMemo(() => createWakes(), []);
}

export function Wakes({ runtime, air, wakes, most }: { runtime: GhostRuntime; air: AirUniforms; wakes: WakeUniforms; most: number }) {
  const live = useRef({ air, wakes });
  useEffect(() => { live.current = { air, wakes }; }, [air, wakes]);
  useFrame(() => updateWakes(runtime, live.current.wakes, most, live.current.air.uWet.value), -0.5);
  return null;
}

export const Mist = forwardRef<MistEffect, { air: AirUniforms; wakes: WakeUniforms; steps: number; rows: number }>(
  function Mist({ air, wakes, steps, rows }, ref) {
    const camera = useThree((state) => state.camera) as PerspectiveCamera;
    const cloud = useMemo(() => cloudTexture(64), []);
    useEffect(() => () => cloud.dispose(), [cloud]);
    const effect = useMemo(() => new MistEffect({ ...air, ...wakes }, cloud, steps), [air, wakes, cloud, steps]);
    useEffect(() => () => effect.dispose(), [effect]);
    useImperativeHandle(ref, () => effect, [effect]);
    const live = useRef(effect);
    useEffect(() => { live.current = effect; }, [effect]);
    useFrame(() => {
      live.current.camera = camera;
      live.current.rows = rows;
    }, 0);
    return <primitive object={effect} dispose={null} />;
  },
);
