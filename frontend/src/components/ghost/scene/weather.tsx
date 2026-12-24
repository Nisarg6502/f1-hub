"use client";

import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { BlendFunction, Effect, EffectAttribute } from "postprocessing";
import {
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  DynamicDrawUsage,
  HalfFloatType,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  Scene,
  ShaderMaterial,
  Uniform,
  Vector2,
  Vector3,
  WebGLRenderTarget,
  type Camera,
  type PerspectiveCamera,
  type Texture,
  type WebGLRenderer,
} from "three";

import { emptyPose } from "@/lib/ghost/road";
import type { Actor, GhostRuntime } from "../runtime";
import { AIR, LAMPS, MATHS, type AirUniforms } from "./air";
import { WAKE } from "./mist";
import { NODES, WAKES, type WakeUniforms } from "./wake";

/** A repeatable random number, so the same moment always looks the same. */
export function hash(n: number): number {
  const v = Math.sin(n * 127.1 + 3.3) * 43758.5453;
  return v - Math.floor(v);
}

const cardGeometry = (count: number, corners: number[]) => {
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(corners), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.instanceCount = count;
  return geometry;
};
const SQUARE = [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0];

/**
 * Water coming off the tyres as water: thousands of short bright streaks, out
 * sideways along the road from all four contact patches and up in an arc behind
 * the back pair. The mist they turn into is drawn separately.
 *
 * Nothing is stored. Where each streak is follows from the lap clock and the
 * path the car took, all of it on the graphics card.
 */
export function Droplets({ air, wakes, each }: { air: AirUniforms; wakes: WakeUniforms; each: number }) {
  const geometry = useMemo(() => {
    const total = each * WAKES;
    const out = cardGeometry(total, SQUARE);
    const seeds = new Float32Array(total * 4);
    const who = new Float32Array(total);
    for (let i = 0; i < total; i += 1) {
      seeds.set([hash(i + 0.3), hash(i + 5.7), hash(i + 13.9), hash(i + 27.1)], i * 4);
      who[i] = Math.floor(i / each);
    }
    out.setAttribute("aSeed", new InstancedBufferAttribute(seeds, 4));
    out.setAttribute("aWho", new InstancedBufferAttribute(who, 1));
    return out;
  }, [each]);
  const material = useMemo(
    () => new ShaderMaterial({
      transparent: true, depthWrite: false, blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
      uniforms: { ...air, ...wakes },
      vertexShader: /* glsl */ `
        attribute vec4 aSeed;
        attribute float aWho;
        ${MATHS}
        ${AIR}
        ${WAKE}
        varying float vAlpha;
        varying vec2 vCorner;
        varying vec3 vLight;
        float roll(float n) { return fract(sin(n * 127.1 + 3.3) * 43758.5453); }
        void main() {
          vAlpha = 0.0;
          vCorner = position.xy * 2.0;
          vLight = vec3(0.0);
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          int c = int(aWho + 0.5);
          if (c >= uWakes) return;
          float life = mix(0.13, 0.62, aSeed.w * aSeed.w);
          float turn = uClock / life + aSeed.x;
          float cycle = floor(turn);
          float age = (turn - cycle) * life;
          float id = aSeed.y * 91.0 + cycle * 0.73 + aWho * 7.1;
          float r1 = roll(id), r2 = roll(id + 1.7), r3 = roll(id + 3.1), r4 = roll(id + 5.9);
          int from = c * ${NODES};
          int i = 0;
          for (int k = 1; k < ${NODES} - 1; k++) if (uSide[from + k].w <= age) i = k;
          vec4 s0 = uSide[from + i], s1 = uSide[from + i + 1];
          float u = clamp((age - s0.w) / (s1.w - s0.w), 0.0, 1.0);
          vec3 at = mix(uNode[from + i].xyz, uNode[from + i + 1].xyz, u);
          vec2 right = normalize(mix(s0.xy, s1.xy, u) + 1e-5);
          vec2 ahead = vec2(right.y, -right.x);
          float thrown = mix(s0.z, s1.z, u);
          float speed = uGone[c].y * 27.8;

          bool front = r4 < 0.34;
          bool arc = !front && r3 > 0.52;
          float way = r1 < 0.5 ? -1.0 : 1.0;
          float drag = arc ? 3.4 : 5.0;
          float gone = (1.0 - exp(-drag * age)) / drag;
          float left = exp(-drag * age);
          float carry = speed * (arc ? mix(0.30, 0.62, r2) : mix(0.42, 0.90, r2));
          float out_ = arc ? mix(0.6, 3.6, r2 * r2) : mix(1.5, front ? 8.0 : 11.0, r2 * r2) * thrown;
          float up = arc ? mix(3.0, 15.5, r3 * r2) * thrown : mix(0.15, 3.0, aSeed.z * aSeed.z) * thrown;
          float across = way * (0.80 + (aSeed.z - 0.4) * 0.32 + out_ * gone);
          float along = (front ? 1.55 : -1.86) + carry * gone;
          float high = 0.05 + up * gone - 2.4 * age * age;
          at.xz += ahead * along + right * across;
          at.y += max(high, 0.02);
          vec3 going = vec3(ahead * carry * left + right * way * out_ * left, up * left - 4.8 * age).xzy;

          vec3 streak = going * min(0.0115, distance(at, cameraPosition) * 0.10 / max(length(going), 1.0));
          vec3 a = (viewMatrix * vec4(at, 1.0)).xyz;
          vec3 b = (viewMatrix * vec4(at + streak, 1.0)).xyz;
          if (a.z > -0.4 || b.z > -0.4) return;
          vec2 along2 = normalize(a.xy / min(a.z, -0.1) - b.xy / min(b.z, -0.1) + vec2(1e-5, 0.0));
          float fat = mix(0.008, 0.030, r2 * aSeed.z) * (1.0 + age * 2.5);
          vec3 mv = mix(a, b, position.x * 1.3 + 0.5);
          float far = -mv.z;
          // As a share of the picture's height, so none is a slab across the lens.
          float tall = far / projectionMatrix[1][1];
          float wide = clamp(fat, tall * 0.0012, tall * 0.0042);
          mv.xy += vec2(-along2.y, along2.x) * position.y * wide * 2.0;
          vAlpha = thrown * min(1.0, age * 45.0) * gPow(1.0 - age / life, 1.2) * min(fat / wide, 1.0)
            * mix(0.16, 0.55, aSeed.z) * smoothstep(0.8, 5.0, far) * (1.0 - smoothstep(50.0, 120.0, far));
          vec3 light = mix(uHorizon, uZenith, 0.4) * 1.15 + uSunLight * 0.10 * (1.0 - 0.8 * uCloud) + lampScatter(at) * 0.20;
          vec3 off = at - uTail[c].xyz;
          light += vec3(1.0, 0.04, 0.02) * uTail[c].w * 0.30 / (0.12 + dot(off, off));
          vLight = light;
          gl_Position = projectionMatrix * vec4(mv, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        varying vec2 vCorner;
        varying vec3 vLight;
        void main() {
          float a = vAlpha * (1.0 - vCorner.y * vCorner.y) * (1.0 - vCorner.x * vCorner.x);
          gl_FragColor = vec4(vLight * a, a * 0.8);
        }`,
    }),
    [air, wakes],
  );
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  return <mesh geometry={geometry} material={material} frustumCulled={false} renderOrder={8} />;
}

/** The rain laid over the picture. */
const FALLING = /* glsl */ `
  uniform sampler2D uDrops;
  uniform float uOn;
  void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
    outputColor = inputColor;
    if (uOn < 0.5) return;
    vec4 drops = textureLod(uDrops, uv, 0.0);
    outputColor.rgb = inputColor.rgb * (1.0 - drops.a) + drops.rgb;
  }
`;

/**
 * Falling rain, drawn apart from the scene.
 *
 * Each drop is already a streak as long as the shutter was open. Drawn with
 * everything else it would be smeared a second time, by whatever was moving
 * behind it, into the long scratches that look like nothing but a filter.
 */
class RainEffect extends Effect {
  private readonly target = new WebGLRenderTarget(4, 4, { type: HalfFloatType, depthBuffer: false });
  private readonly scene = new Scene();
  readonly asides = [this.scene];
  camera: Camera | null = null;
  on = false;

  constructor(readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>) {
    super("Falling", FALLING, {
      attributes: EffectAttribute.DEPTH,
      blendFunction: BlendFunction.NORMAL,
      uniforms: new Map<string, Uniform>([["uDrops", new Uniform(null)], ["uOn", new Uniform(0)]]),
    });
    this.uniforms.get("uDrops")!.value = this.target.texture;
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  setDepthTexture(depth: Texture) {
    this.mesh.material.uniforms.uDepth.value = depth;
  }

  setSize(width: number, height: number) {
    this.target.setSize(width, height);
    this.mesh.material.uniforms.uPixels.value.set(width, height);
  }

  update(renderer: WebGLRenderer) {
    this.uniforms.get("uOn")!.value = this.on && this.camera ? 1 : 0;
    if (!this.on || !this.camera) return;
    const before = renderer.getRenderTarget();
    const alpha = renderer.getClearAlpha();
    renderer.setRenderTarget(this.target);
    renderer.setClearAlpha(0);
    renderer.clear(true, false, false);
    renderer.render(this.scene, this.camera);
    renderer.setClearAlpha(alpha);
    renderer.setRenderTarget(before);
  }

  dispose() {
    this.target.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    super.dispose();
  }
}

function rainMaterial(air: AirUniforms): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: false,
    blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
    uniforms: {
      ...air, uCam: { value: new Vector3() }, uMove: { value: new Vector3() }, uClock: { value: 0 },
      uDepth: { value: null }, uPixels: { value: new Vector2(4, 4) }, uRange: { value: new Vector2(0.25, 9000) },
    },
    vertexShader: /* glsl */ `
      attribute vec4 aSeed;
      uniform vec3 uCam;
      uniform vec3 uMove;
      uniform float uClock;
      uniform vec2 uPixels;
      ${MATHS}
      ${AIR}
      varying float vAlpha;
      varying float vFar;
      varying vec2 vCorner;
      varying vec3 vLight;
      void main() {
        vec3 size = vec3(30.0, 15.0, 30.0);
        vec3 fall = vec3(1.4, -8.6 - 2.2 * aSeed.w, 0.8);
        // A long lens looks past the rain around the camera, at the rain further on.
        float zoom = clamp(projectionMatrix[1][1] / 1.9, 1.0, 7.0);
        vec3 ahead = -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
        vec3 middle = uCam + ahead * (6.0 + 15.0 * (zoom - 1.0));
        vec3 local = mod(aSeed.xyz * size + fall * uClock - middle, size) - size * 0.5;
        vec3 at = middle + local;
        // A drop is a streak because the shutter is open while it falls past.
        vec3 streak = (fall - uMove) * 0.0105;
        vec3 a = (viewMatrix * vec4(at, 1.0)).xyz;
        vec3 b = (viewMatrix * vec4(at + streak, 1.0)).xyz;
        vAlpha = 0.0; vFar = 0.0; vCorner = position.xy * 2.0; vLight = vec3(0.0);
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        if (a.z > -0.5 || b.z > -0.5) return;
        vec4 ca = projectionMatrix * vec4(a, 1.0), cb = projectionMatrix * vec4(b, 1.0);
        vec2 pa = ca.xy / ca.w * uPixels * 0.5, pb = cb.xy / cb.w * uPixels * 0.5;
        vec2 run = pb - pa;
        float length_ = max(length(run), 0.5);
        run /= length_;
        // The eye catches a fleck, not a line across the picture.
        float most = uPixels.y * mix(0.010, 0.034, aSeed.w * aSeed.w);
        float shown = min(length_, most);
        float px = uPixels.y / 900.0;
        // A drop is about three millimetres. Most are less than a pixel wide.
        float real = 0.0032 * projectionMatrix[1][1] * uPixels.y * 0.5 / -a.z;
        float wide = clamp(real, 1.15 * px, 2.6 * px);
        vec2 middle2 = (pa + pb) * 0.5 + run * position.x * (shown + wide) + vec2(-run.y, run.x) * position.y * wide * 2.0;
        gl_Position = vec4(middle2 / (uPixels * 0.5), 0.0, 1.0);
        vFar = -a.z;
        float edge = max(max(abs(local.x), abs(local.z)) / 15.0, abs(local.y) / 7.5);
        // Spread over its streak, a drop gets fainter the faster it goes past.
        vAlpha = uRain * (1.0 - smoothstep(0.72, 1.0, edge)) * smoothstep(0.5, 2.2, vFar)
          * clamp(real / wide, 0.12, 1.0) * mix(0.10, 0.85, aSeed.w * aSeed.w * aSeed.w) * clamp(most / length_ * 1.6, 0.30, 1.0);
        vec3 ray = normalize(at - uCam);
        float lamps = 0.0;
        for (int l = 0; l < ${LAMPS}; l++) {
          if (l >= uLampCount) break;
          vec3 to = uLamps[l].xyz - at;
          float d2 = dot(to, to);
          float toward = max(dot(ray, to) / sqrt(d2 + 0.01), 0.0);
          lamps += uLamps[l].w / (14.0 + d2) * (0.35 + 2.6 * gPow(toward, 10.0));
        }
        vLight = mix(uHorizon, uZenith, 0.3) * (0.85 + 0.75 * uDay) + uSunLight * 0.06
          + LAMP_TINT * lamps * LAMP_POWER * uLampsOn * 0.24;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uDepth;
      uniform vec2 uPixels;
      uniform vec2 uRange;
      varying float vAlpha;
      varying float vFar;
      varying vec2 vCorner;
      varying vec3 vLight;
      void main() {
        float d = texture2D(uDepth, gl_FragCoord.xy / uPixels).r;
        float solid = uRange.x * uRange.y / (uRange.y - d * (uRange.y - uRange.x));
        if (solid < vFar) discard;
        float a = vAlpha * (1.0 - vCorner.y * vCorner.y) * (1.0 - vCorner.x * vCorner.x * vCorner.x * vCorner.x) * 0.62;
        gl_FragColor = vec4(vLight * a, a * 0.55);
      }`,
  });
}

export const Rain = forwardRef<RainEffect, { runtime: GhostRuntime; air: AirUniforms; count: number; still: boolean }>(
  function Rain({ runtime, air, count, still }, ref) {
    const camera = useThree((state) => state.camera) as PerspectiveCamera;
    const effect = useMemo(() => {
      const geometry = cardGeometry(count, SQUARE);
      const seeds = new Float32Array(count * 4);
      for (let i = 0; i < count; i += 1) seeds.set([hash(i + 0.1), hash(i + 7.3), hash(i + 19.7), hash(i + 31.1)], i * 4);
      geometry.setAttribute("aSeed", new InstancedBufferAttribute(seeds, 4));
      return new RainEffect(new Mesh(geometry, rainMaterial(air)));
    }, [air, count]);
    useEffect(() => () => effect.dispose(), [effect]);
    useImperativeHandle(ref, () => effect, [effect]);
    const live = useRef(effect);
    useEffect(() => { live.current = effect; }, [effect]);
    const last = useRef({ at: new Vector3(), clock: 0, cuts: -1 });
    useFrame(() => {
      const rain = live.current;
      const { uniforms } = rain.mesh.material;
      const { clock, view } = runtime;
      const { at, clock: before, cuts } = last.current;
      const dt = Math.abs(clock - before);
      const move = uniforms.uMove.value as Vector3;
      if (still) move.setScalar(0);
      // A cut is not a fast camera.
      else if (cuts !== view.cuts) move.setScalar(0);
      else if (dt > 1e-4) move.copy(camera.position).sub(at).divideScalar(dt).clampLength(0, 110);
      at.copy(camera.position);
      last.current.clock = clock;
      last.current.cuts = view.cuts;
      uniforms.uCam.value.copy(camera.position);
      uniforms.uClock.value = 500 + clock;
      uniforms.uRange.value.set(camera.near, camera.far);
      rain.camera = camera;
      rain.on = (uniforms.uRain.value as number) > 0 && runtime.mapView === 0;
    }, 0);
    return <primitive object={effect} dispose={null} />;
  },
);

const SPARKS = 110;

/**
 * Titanium sparks off the plank, at speed and under heavy braking.
 *
 * Each spark's whole life is a function of the clock, so they run backwards
 * when you scrub backwards and there is nothing to reset.
 */
export function Sparks({ runtime, air }: { runtime: GhostRuntime; air: AirUniforms }) {
  const geometry = useMemo(() => {
    const out = new BufferGeometry();
    for (const name of ["position", "aColor"]) {
      out.setAttribute(name, new BufferAttribute(new Float32Array(SPARKS * 2 * 3), 3).setUsage(DynamicDrawUsage));
    }
    return out;
  }, []);
  const material = useMemo(
    () => new ShaderMaterial({
      transparent: true, depthWrite: false, blending: CustomBlending, blendSrc: OneFactor, blendDst: OneFactor,
      vertexShader:
        "attribute vec3 aColor; varying vec3 vC; void main() { vec4 at = modelViewMatrix * vec4(position, 1.0); vC = aColor * smoothstep(3.5, 13.0, -at.z); gl_Position = projectionMatrix * at; }",
      fragmentShader: "varying vec3 vC; void main() { gl_FragColor = vec4(vC, 1.0); }",
    }),
    [],
  );
  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );
  const live = useRef({ geometry, air });
  useEffect(() => { live.current = { geometry, air }; }, [geometry, air]);
  const pose = useRef(emptyPose());
  useFrame(() => {
    const { geometry: shape, air: weather } = live.current;
    const position = shape.getAttribute("position") as BufferAttribute;
    const color = shape.getAttribute("aColor") as BufferAttribute;
    const { hero } = runtime;
    const life = 0.46;
    const clock = runtime.clock;
    // They have to outshine the day, and water puts most of them out.
    const bright = (2.8 + 5 * weather.uDay.value) * (1 - 0.8 * weather.uWet.value);
    for (let i = 0; i < SPARKS; i += 1) {
      const seed = hash(i);
      const cycle = Math.floor(clock / life + seed);
      const age = (clock / life + seed - cycle) * life;
      const roll = hash(i * 3.7 + cycle * 11.3);
      if (roll >= sparking(runtime, hero, clock - age, age)) {
        color.setXYZ(i * 2, 0, 0, 0);
        color.setXYZ(i * 2 + 1, 0, 0, 0);
        continue;
      }
      const p = runtime.trailAt(hero, age, pose.current);
      const side = hash(i * 9.1 + cycle) - 0.5;
      // Backwards relative to the car, but still carried forward by it.
      const carry = (hero.sample.speed / 3.6) * (0.35 + 0.3 * hash(i * 5.3 + cycle));
      const lift = 1.0 + 3.6 * hash(i * 2.9 + cycle * 1.7);
      const fx = p.rz, fz = -p.rx;
      for (let k = 0; k < 2; k += 1) {
        const a = Math.max(0, age - k * 0.018);
        position.setXYZ(
          i * 2 + k,
          p.x + fx * (carry * a - 1.2) + p.rx * side * (0.5 + a * 9),
          p.y + 0.05 + Math.max(0, lift * a - 6 * a * a),
          p.z + fz * (carry * a - 1.2) + p.rz * side * (0.5 + a * 9),
        );
        const heat = (1 - age / life) ** 1.5 * (k ? 0.35 : 1) * bright;
        color.setXYZ(i * 2 + k, heat, heat * 0.5, heat * 0.15);
      }
    }
    position.needsUpdate = true;
    color.needsUpdate = true;
  }, -1);
  return <lineSegments geometry={geometry} material={material} frustumCulled={false} renderOrder={6} />;
}

function sparking(runtime: GhostRuntime, hero: Actor, born: number, age: number): number {
  if (runtime.driving) {
    return hero.sample.speed > 285 && hash(Math.floor((runtime.clock - age) * 2.2)) > 0.55 ? 0.9 : 0;
  }
  const speed = hero.player.speedAt(born);
  if (speed < 262) return 0;
  // The car bottoms out in bursts, over the same bumps every time round.
  return hash(Math.floor(hero.player.distanceAt(born) / 38)) > 0.52 ? 0.92 : 0.04;
}
