"use client";

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { BlendFunction, BloomEffect, Effect, EffectAttribute } from "postprocessing";
import { Matrix4, Uniform, Vector3, Vector4 } from "three";

import type { GhostRuntime } from "../runtime";
import { LAMPS, type AirUniforms } from "./air";

/*
 * Light you can see in the air.
 *
 * By day, the sun: walk from each pixel towards it across the picture, and count
 * how much of the way is open sky. What is left over is a shaft between trees or
 * under the roof of a stand. After dark, the floodlights: the light a lamp sends
 * towards you off the haze between has an exact answer, two arctangents each, so
 * every one of them gets its halo and stops at whatever stands in front of it.
 */
const BEAMS = /* glsl */ `
  uniform mat4 uToWorld;
  uniform vec3 uEye;
  /** Where the sun is on the screen, and how much of its light to show. */
  uniform vec3 uSunAt;
  uniform vec3 uSunTint;
  uniform vec4 uLamps[${LAMPS}];
  uniform int uLampCount;
  uniform float uLampsOn;
  uniform float uMurk;

  void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
    vec3 col = inputColor.rgb;
    float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    if (uSunAt.z > 0.0) {
      vec2 to = uSunAt.xy - uv;
      float away = length(to * vec2(aspect, 1.0));
      float near = exp(-away * 1.9);
      if (near > 0.02) {
        to *= min(1.0, 0.62 / max(away, 1e-4));
        float open = 0.0, total = 0.0, weight = 1.0;
        for (int i = 0; i < STEPS; i++) {
          vec2 at = uv + to * (float(i) + grain) / float(STEPS);
          vec2 inside = step(vec2(0.0), at) * step(at, vec2(1.0));
          // Off the edge of the picture nobody knows. Say it is much like the edge.
          float seen = step(0.99999, textureLod(depthBuffer, clamp(at, 0.002, 0.998), 0.0).r);
          open += seen * mix(0.6, 1.0, inside.x * inside.y) * weight;
          total += weight;
          weight *= 0.96;
        }
        open /= total;
        col += uSunTint * uSunAt.z * near * open * open;
      }
    }
    if (uLampsOn > 0.0) {
      vec4 world = uToWorld * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
      vec3 ray = world.xyz / world.w - uEye;
      float far = min(length(ray), 900.0);
      vec3 dir = normalize(ray);
      float sum = 0.0;
      for (int i = 0; i < ${LAMPS}; i++) {
        if (i >= uLampCount) break;
        vec3 l = uLamps[i].xyz - uEye;
        float b = dot(l, dir);
        float h2 = max(dot(l, l) - b * b, 0.0);
        float h = sqrt(h2 + 0.35);
        float lit = (atan((far - b) / h) + atan(b / h)) / h;
        // They point down at the road, so there is little above them.
        float under = uLamps[i].y - (uEye.y + dir.y * clamp(b, 0.0, far));
        sum += uLamps[i].w * max(lit, 0.0) * mix(0.22, 1.0, smoothstep(-1.5, 2.5, under));
      }
      col += vec3(1.0, 0.955, 0.87) * sum * uLampsOn * uMurk;
    }
    outputColor = vec4(col, inputColor.a);
  }
`;

class BeamsEffect extends Effect {
  constructor(steps: number) {
    super("Beams", BEAMS, {
      attributes: EffectAttribute.DEPTH,
      blendFunction: BlendFunction.NORMAL,
      defines: new Map([["STEPS", String(steps)]]),
      uniforms: new Map<string, Uniform>([
        ["uToWorld", new Uniform(new Matrix4())],
        ["uEye", new Uniform(new Vector3())],
        ["uSunAt", new Uniform(new Vector3())],
        ["uSunTint", new Uniform(new Vector3())],
        ["uLamps", new Uniform(Array.from({ length: LAMPS }, () => new Vector4()))],
        ["uLampCount", new Uniform(0)],
        ["uLampsOn", new Uniform(0)],
        ["uMurk", new Uniform(0)],
      ]),
    });
  }
}

export const Beams = forwardRef<BeamsEffect, { runtime: GhostRuntime; air: AirUniforms; steps: number }>(
  function Beams({ runtime, air, steps }, ref) {
    const { camera } = useThree();
    const effect = useMemo(() => new BeamsEffect(steps), [steps]);
    useEffect(() => () => effect.dispose(), [effect]);
    useImperativeHandle(ref, () => effect, [effect]);
    const live = useRef({ effect, air });
    useEffect(() => { live.current = { effect, air }; }, [effect, air]);
    const kit = useRef({ sun: new Vector3(), ahead: new Vector3(), view: new Matrix4() });
    // After the camera has settled, before anything is drawn.
    useFrame(() => {
      const { effect: { uniforms }, air: weather } = live.current;
      const { sun, ahead, view } = kit.current;
      view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      uniforms.get("uToWorld")!.value.copy(view).invert();
      uniforms.get("uEye")!.value.setFromMatrixPosition(camera.matrixWorld);
      const flat = runtime.mapView > 0;

      const facing = camera.getWorldDirection(ahead).dot(weather.uSunDir.value);
      const cloud = weather.uCloud.value, day = weather.uDay.value;
      // Strongest looking into a low sun; nothing once it is behind you or behind cloud.
      const low = 1 - Math.min(1, Math.max(0, (weather.uSunDir.value.y - 0.12) / 0.75));
      const strength = flat || facing < 0.05 ? 0 : Math.min(1, (facing - 0.05) / 0.35) * day * Math.max(0, 1 - 1.25 * cloud ** 3) * (0.24 + 0.52 * low);
      sun.setFromMatrixPosition(camera.matrixWorld).addScaledVector(weather.uSunDir.value, 5000).project(camera);
      uniforms.get("uSunAt")!.value.set(sun.x * 0.5 + 0.5, sun.y * 0.5 + 0.5, strength);
      uniforms.get("uSunTint")!.value.copy(weather.uSunLight.value).multiplyScalar(0.085).add(ahead.copy(weather.uGlow.value).multiplyScalar(0.25));

      uniforms.get("uLampCount")!.value = weather.uLampCount.value;
      uniforms.get("uLampsOn")!.value = flat ? 0 : weather.uLampsOn.value * (1 - runtime.cover);
      // Clear nights still have some dust and damp in them; rain has a great deal.
      uniforms.get("uMurk")!.value = 0.030 + 0.10 * weather.uRain.value + 0.02 * weather.uWet.value;
      const lamps = uniforms.get("uLamps")!.value as Vector4[];
      weather.uLamps.value.forEach((lamp, i) => lamps[i].copy(lamp));
    }, 0);
    return <primitive object={effect} dispose={null} />;
  },
);

/**
 * Light spilling over from anything bright: lamps, windows, screens, brake
 * glow, sun on a wing. More of it once it is dark, and from dimmer things.
 */
export const Glow = forwardRef<BloomEffect, { air: AirUniforms }>(function Glow({ air }, ref) {
  const effect = useMemo(() => new BloomEffect({
    blendFunction: BlendFunction.ADD, intensity: 0.4, luminanceThreshold: 1.2, luminanceSmoothing: 0.45, mipmapBlur: true, radius: 0.78,
  }), []);
  useEffect(() => () => effect.dispose(), [effect]);
  useImperativeHandle(ref, () => effect, [effect]);
  const live = useRef({ effect, air });
  useEffect(() => { live.current = { effect, air }; }, [effect, air]);
  useFrame(() => {
    const { effect: bloom, air: weather } = live.current;
    const day = weather.uDay.value, wet = weather.uWet.value;
    bloom.intensity = 0.34 + 0.4 * (1 - day) + 0.14 * wet;
    bloom.luminanceMaterial.threshold = 1.35 - 0.55 * (1 - day);
  }, 0);
  return <primitive object={effect} dispose={null} />;
});
