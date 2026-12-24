"use client";

import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  DynamicDrawUsage,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  OneFactor,
  OneMinusSrcAlphaFactor,
  ShaderMaterial,
  Vector3,
  type Texture,
} from "three";

import { emptyPose } from "@/lib/ghost/road";
import type { Actor, GhostRuntime } from "../runtime";
import { AIR, MATHS, type AirUniforms } from "./air";
import { sprayTexture } from "./textures";

/** A repeatable random number, so the same moment always looks the same. */
export function hash(n: number): number {
  const v = Math.sin(n * 127.1 + 3.3) * 43758.5453;
  return v - Math.floor(v);
}

/** The clock effects run on: the lap's own, so they can be wound back. */
export const effectClock = (runtime: GhostRuntime) => (runtime.driving ? runtime.now : runtime.t);

const cardGeometry = (count: number, corners: number[]) => {
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(corners), 3));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.instanceCount = count;
  return geometry;
};
const SQUARE = [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0];

const MOST_CARS = 5;
/** Seconds each kind of water stays in the air. */
const JET_LIFE = 0.42;
const PLUME_LIFE = 2.5;

/**
 * Water off the tyres.
 *
 * Two sorts: jets, torn off each wheel and gone in under half a second, and the
 * plume they turn into, which hangs over the road for a couple of seconds. A
 * drop of it is never stored. Where every puff is follows from the clock and
 * the lap, so it runs backwards when the lap does and is right after a jump.
 */
export function Spray({ runtime, air, quality }: { runtime: GhostRuntime; air: AirUniforms; quality: "high" | "low" }) {
  const jets = quality === "high" ? 150 : 44;
  const plume = quality === "high" ? 92 : 34;
  const each = jets + plume;
  const texture = useMemo<Texture>(() => sprayTexture(quality === "high" ? 512 : 256), [quality]);
  const geometry = useMemo(() => {
    const total = each * MOST_CARS;
    const out = cardGeometry(total, SQUARE);
    for (const name of ["aPlace", "aState", "aFlow"]) {
      out.setAttribute(name, new InstancedBufferAttribute(new Float32Array(total * 4), 4).setUsage(DynamicDrawUsage));
    }
    return out;
  }, [each]);
  const material = useMemo(
    () => new ShaderMaterial({
      transparent: true, depthWrite: false, blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
      uniforms: { ...air, uPuffs: { value: texture }, uNear: { value: 1 } },
      vertexShader: /* glsl */ `
        attribute vec4 aPlace; // xyz, width
        attribute vec4 aState; // seed, strength, red, height of the road
        attribute vec4 aFlow;  // direction of travel, stretch
        uniform float uNear;
        ${MATHS}
        ${AIR}
        varying vec2 vUv;
        varying float vAlpha;
        varying float vHeight;
        varying float vSoft;
        varying vec3 vLight;
        varying vec3 vWorld;
        void main() {
          float seed = aState.x;
          vec3 at = aPlace.xyz;
          vec4 mv = viewMatrix * vec4(at, 1.0);
          vec3 flow = (viewMatrix * vec4(aFlow.xyz, 0.0)).xyz;
          float turn = seed * 6.2831853;
          vec2 corner = position.xy;
          vec2 off;
          if (aFlow.w > 0.0) {
            // Drawn out along the way it was thrown.
            vec2 along = flow.xy + vec2(1e-4, 0.0);
            float seen = length(along);
            along /= seen;
            off = along * corner.x * (1.0 + aFlow.w * min(1.0, seen)) + vec2(-along.y, along.x) * corner.y;
          } else {
            off = mat2(cos(turn), sin(turn), -sin(turn), cos(turn)) * corner;
          }
          mv.xy += off * aPlace.w;
          vec4 world = inverse(viewMatrix) * mv;
          vWorld = world.xyz;
          vHeight = world.y - aState.w;
          vSoft = 0.10 + aPlace.w * 0.16;
          float cellular = floor(seed * 4.0);
          vUv = (corner + 0.5 + vec2(mod(cellular, 2.0), floor(cellular * 0.5))) * 0.5;
          float far = length(mv.xyz);
          // Water straight off the tyres may come close; the cloud behind may not.
          float room = aFlow.w > 0.0 ? min(uNear, 4.6) : uNear;
          vAlpha = aState.y * smoothstep(room * 0.35, room, far);
          float towards = max(dot(normalize(at - cameraPosition), uSunDir), 0.0);
          vec3 light = mix(uHorizon, uZenith, 0.45) * 0.80 + uBounce * 0.2;
          light += uSunLight * (0.075 + 0.30 * gPow(towards, 6.0)) * (1.0 - 0.8 * uCloud);
          light += lampScatter(at) * 0.075;
          vLight = light + vec3(1.0, 0.055, 0.035) * aState.z;
          gl_Position = projectionMatrix * mv;
          if (vAlpha < 0.003) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uPuffs;
        ${MATHS}
        ${AIR}
        varying vec2 vUv;
        varying float vAlpha;
        varying float vHeight;
        varying float vSoft;
        varying vec3 vLight;
        varying vec3 vWorld;
        void main() {
          vec4 puff = texture2D(uPuffs, vUv);
          float a = puff.a * vAlpha * smoothstep(0.0, vSoft, vHeight);
          vec3 col = throughAir(vLight * (0.62 + 0.62 * puff.r), vWorld);
          gl_FragColor = vec4(col * a, a);
        }`,
    }),
    [air, texture],
  );
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => { material.dispose(); texture.dispose(); }, [material, texture]);
  const live = useRef({ geometry, material });
  useEffect(() => { live.current = { geometry, material }; }, [geometry, material]);
  const pose = useRef(emptyPose());

  useFrame(() => {
    const { geometry: shape, material: paint } = live.current;
    const wet = paint.uniforms.uWet.value as number;
    // From up on the map a plume is smaller than a pixel.
    if (wet <= 0 || runtime.mapView > 0) {
      shape.instanceCount = 0;
      return;
    }
    const place = shape.getAttribute("aPlace") as InstancedBufferAttribute;
    const state = shape.getAttribute("aState") as InstancedBufferAttribute;
    const flow = shape.getAttribute("aFlow") as InstancedBufferAttribute;
    const clock = effectClock(runtime);
    const p = pose.current;
    const cars = runtime.onTrack().slice(0, MOST_CARS);
    // Right behind the car you would see nothing but its water. Clear a window.
    paint.uniforms.uNear.value = runtime.view.close ? 13 : 3.5;
    let n = 0;
    cars.forEach((actor, c) => {
      const f = actor.frame;
      const tail = { x: f.x - f.fx * 2.6, y: f.y + 0.4, z: f.z - f.fz * 2.6 };
      const beacon = beaconAt(clock, c);
      for (let i = 0; i < each; i += 1) {
        const jet = i < jets;
        const life = jet ? JET_LIFE : PLUME_LIFE;
        const phase = jet ? i / jets : (i - jets) / plume;
        const turn = clock / life + phase;
        const cycle = Math.floor(turn);
        const age = (turn - cycle) * life;
        const id = i * 7.31 + cycle * 13.7 + c * 101.3;
        const speed = speedAt(runtime, actor, clock - age) / 3.6;
        const thrown = Math.min(1, Math.max(0, (speed - 12) / 58));
        runtime.trailAt(actor, age, p);
        const r1 = hash(id), r2 = hash(id + 1.7), r3 = hash(id + 3.1), r4 = hash(id + 5.9);
        const side = r1 < 0.5 ? -1 : 1;
        // Which way was forward: right-hand vector turned a quarter.
        const fx = p.rz, fz = -p.rx;
        let along: number, across: number, up: number, size: number, alpha: number, stretch: number;
        if (jet) {
          const front = r4 < 0.3;
          const pull = speed * (0.34 + 0.22 * r3);
          along = (front ? 1.45 : -1.95) + pull * age;
          across = side * (0.82 + age * (1.6 + 3.4 * r2) * (0.4 + thrown));
          up = 0.12 + (0.5 + 5.2 * r3 * thrown) * age - 3.2 * age * age;
          size = (front ? 0.2 : 0.3) + age * (3.0 + 3.6 * r2);
          alpha = (front ? 0.12 : 0.21) * thrown * Math.min(1, age * 40) * (1 - age / life) ** 1.3;
          stretch = 3.2;
        } else {
          const slow = 1 - Math.exp(-age * 1.9);
          along = -2.3 + speed * (0.16 + 0.12 * r3) * slow;
          across = side * (0.35 + 0.55 * r2) * (1 + age * 1.1) + (r4 - 0.5) * age * 1.6;
          up = 0.35 + (0.7 + 3.5 * r3) * thrown * (1 - Math.exp(-age * 1.7));
          size = 0.8 + (3.0 + 4.2 * r2) * (1 - Math.exp(-age * 1.35));
          alpha = 0.27 * thrown * Math.min(1, age * 9) * (1 - age / life) ** 1.25;
          stretch = 0;
        }
        const x = p.x + fx * along + p.rx * across;
        const y = p.y + Math.max(0.05, up);
        const z = p.z + fz * along + p.rz * across;
        const d2 = (x - tail.x) ** 2 + (y - tail.y) ** 2 + (z - tail.z) ** 2;
        place.setXYZW(n, x, y, z, size);
        state.setXYZW(n, r2, alpha * wet, (beacon * 0.22) / (0.5 + d2 * 0.6), p.y);
        flow.setXYZW(n, fx, 0.12, fz, stretch);
        n += 1;
      }
    });
    shape.instanceCount = n;
    for (const attribute of [place, state, flow]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, n * 4);
      attribute.needsUpdate = true;
    }
  }, -1);
  return <mesh geometry={geometry} material={material} frustumCulled={false} renderOrder={8} />;
}

/** The light on the back of a car in the wet: four flashes a second. */
export function beaconAt(clock: number, car: number): number {
  return (((clock * 3.6 + car * 0.31) % 1) + 1) % 1 < 0.55 ? 1 : 0.12;
}

function speedAt(runtime: GhostRuntime, actor: Actor, t: number): number {
  return runtime.driving && actor === runtime.you ? actor.sample.speed : actor.player.speedAt(t);
}

/** Rain falling through the space around the camera. */
export function Rain({ runtime, air, count, still }: { runtime: GhostRuntime; air: AirUniforms; count: number; still: boolean }) {
  const { camera } = useThree();
  const geometry = useMemo(() => {
    const out = cardGeometry(count, SQUARE);
    const seeds = new Float32Array(count * 4);
    for (let i = 0; i < count; i += 1) seeds.set([hash(i + 0.1), hash(i + 7.3), hash(i + 19.7), hash(i + 31.1)], i * 4);
    out.setAttribute("aSeed", new InstancedBufferAttribute(seeds, 4));
    return out;
  }, [count]);
  const material = useMemo(
    () => new ShaderMaterial({
      transparent: true, depthWrite: false, blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor,
      uniforms: { ...air, uCam: { value: new Vector3() }, uMove: { value: new Vector3() }, uClock: { value: 0 } },
      vertexShader: /* glsl */ `
        attribute vec4 aSeed;
        uniform vec3 uCam;
        uniform vec3 uMove;
        uniform float uClock;
        ${MATHS}
        ${AIR}
        varying float vAlpha;
        varying vec2 vCorner;
        varying vec3 vLight;
        void main() {
          vec3 size = vec3(34.0, 18.0, 34.0);
          vec3 fall = vec3(1.6, -9.5 - 2.0 * aSeed.w, 0.9);
          // A long lens looks past the rain around the camera, at the rain further on.
          float zoom = clamp(projectionMatrix[1][1] / 1.9, 1.0, 6.0);
          vec3 ahead = -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);
          vec3 middle = uCam + ahead * 15.0 * (zoom - 1.0);
          vec3 local = mod(aSeed.xyz * size + fall * uClock - middle, size) - size * 0.5;
          vec3 at = middle + local;
          // A drop is a streak because the shutter is open while it falls past.
          vec3 streak = (fall - uMove) * 0.018;
          vec3 a = (viewMatrix * vec4(at, 1.0)).xyz;
          vec3 b = (viewMatrix * vec4(at + streak, 1.0)).xyz;
          // On screen, from a to b. The other way round, every card shows its back
          // and is never drawn. (Ahead of the camera is negative z.)
          vec2 along = normalize(a.xy / min(a.z, -0.1) - b.xy / min(b.z, -0.1) + vec2(1e-5, 0.0));
          vec3 mv = mix(a, b, position.x + 0.5);
          float far = -mv.z;
          float wide = max(0.004, far * 0.0011 / zoom);
          mv.xy += vec2(-along.y, along.x) * position.y * wide * 2.0;
          float d = length(local);
          vAlpha = uRain * smoothstep(17.0, 9.0, d) * smoothstep(0.5, 1.8, far) * (0.004 / wide) * (0.35 + 0.65 * aSeed.w) * (1.0 + 1.1 * uDay);
          // Through a long lens the nearest drops would be bars across the picture.
          vAlpha *= 1.0 - smoothstep(0.0045, 0.010, wide * projectionMatrix[1][1] / far);
          vCorner = position.xy * 2.0;
          vec3 light = mix(uHorizon, uZenith, 0.3) * (1.35 + 0.55 * uDay) + uSunLight * 0.1 + lampScatter(at) * 0.16;
          vLight = light;
          gl_Position = projectionMatrix * vec4(mv, 1.0);
          if (a.z > -0.3 || b.z > -0.3) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        varying float vAlpha;
        varying vec2 vCorner;
        varying vec3 vLight;
        void main() {
          float a = vAlpha * (1.0 - vCorner.y * vCorner.y) * (1.0 - vCorner.x * vCorner.x) * 0.75;
          gl_FragColor = vec4(vLight * a, a * 0.7);
        }`,
    }),
    [air],
  );
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  const live = useRef(material);
  useEffect(() => { live.current = material; }, [material]);
  const last = useRef({ at: new Vector3(), clock: 0 });
  useFrame(() => {
    const { uniforms } = live.current;
    const clock = effectClock(runtime);
    const { at, clock: before } = last.current;
    const dt = Math.abs(clock - before);
    const move = uniforms.uMove.value as Vector3;
    if (dt > 1e-4 && !still) {
      move.copy(camera.position).sub(at).divideScalar(dt);
      // A cut is not a fast camera.
      if (move.length() > 130) move.setScalar(0);
    } else if (still) move.setScalar(0);
    at.copy(camera.position);
    last.current.clock = clock;
    uniforms.uCam.value.copy(camera.position);
    uniforms.uClock.value = 500 + clock;
  });
  return <mesh geometry={geometry} material={material} frustumCulled={false} renderOrder={9} />;
}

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
    const clock = effectClock(runtime);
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
    return hero.sample.speed > 285 && hash(Math.floor((runtime.now - age) * 2.2)) > 0.55 ? 0.9 : 0;
  }
  const speed = hero.player.speedAt(born);
  if (speed < 262) return 0;
  // The car bottoms out in bursts, over the same bumps every time round.
  return hash(Math.floor(hero.player.distanceAt(born) / 38)) > 0.52 ? 0.92 : 0.04;
}
