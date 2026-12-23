"use client";

import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  Group,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  ShaderMaterial,
  Vector3,
  type Material,
} from "three";

import { emptyPose } from "@/lib/ghost/road";
import type { Actor, GhostRuntime } from "../runtime";
import { buildCarBody, buildWheel, WHEEL_RADIUS, WHEELS } from "./car-model";
import { carMaterial, hologramMaterial, trailMaterial } from "./materials";

interface Parts {
  body: BufferGeometry;
  tyre: BufferGeometry;
  rim: BufferGeometry;
  band: BufferGeometry;
}

/** Every car that could be on track, sharing one set of geometry. */
export default function Cars({ runtime, ids }: { runtime: GhostRuntime; ids: readonly string[] }) {
  const parts = useMemo<Parts>(() => {
    const wheel = buildWheel();
    // The hologram shader reads the same attributes from every piece.
    for (const geometry of [wheel.tyre, wheel.rim, wheel.band]) {
      const count = geometry.getAttribute("position").count;
      geometry.setAttribute("aPart", new BufferAttribute(new Float32Array(count), 1));
    }
    return { body: buildCarBody(), ...wheel };
  }, []);
  useEffect(
    () => () => Object.values(parts).forEach((geometry: BufferGeometry) => geometry.dispose()),
    [parts],
  );
  return (
    <>
      {ids.map((id) => (
        <Car key={id} runtime={runtime} id={id} parts={parts} />
      ))}
      <Sparks runtime={runtime} />
    </>
  );
}

function Car({ runtime, id, parts }: { runtime: GhostRuntime; id: string; parts: Parts }) {
  const root = useRef<Group>(null);
  const solidRef = useRef<Mesh>(null);
  const ghostRef = useRef<Mesh>(null);
  const wheels = useRef<(Group | null)[]>([]);
  const color = runtime.find(id)?.color ?? "#ffffff";

  const materials = useMemo(() => {
    const solid = carMaterial(color);
    const ghost = hologramMaterial(color);
    return {
      solid,
      ghost,
      tyre: new MeshStandardMaterial({ color: "#100f0f", roughness: 0.85 }),
      rim: new MeshStandardMaterial({ color: "#3a3531", roughness: 0.35, metalness: 0.7 }),
      band: new MeshStandardMaterial({
        color: "#e01a22", emissive: "#e01a22", emissiveIntensity: 0.5, side: 2,
      }),
    };
  }, [color]);
  useEffect(
    () => () => {
      materials.solid.material.dispose();
      materials.ghost.material.dispose();
      materials.tyre.dispose();
      materials.rim.dispose();
      materials.band.dispose();
    },
    [materials],
  );
  const live = useRef(materials);
  useEffect(() => {
    live.current = materials;
  }, [materials]);

  const basis = useRef({
    matrix: new Matrix4(), x: new Vector3(), y: new Vector3(), z: new Vector3(),
  });

  useFrame(() => {
    const group = root.current;
    const actor = runtime.find(id);
    if (!group || !actor) return;
    const { frame, sample } = actor;
    const { matrix, x, y, z } = basis.current;
    z.set(frame.fx, frame.fy, frame.fz);
    y.set(frame.ux, frame.uy, frame.uz);
    x.crossVectors(y, z).normalize();
    y.crossVectors(z, x).normalize();
    matrix.makeBasis(x, y, z);
    group.quaternion.setFromRotationMatrix(matrix);
    // On the map the cars are drawn as big as counters on a board.
    const size = 1 + runtime.mapView * (runtime.road.diagonal / 150);
    group.scale.setScalar(size);
    group.position.set(frame.x, frame.y + 0.01, frame.z);
    // Local +X is the car's left, so a roll to the outside of a right-hander
    // (weight to the left) is a positive turn about +Z.
    group.rotateX(-frame.pitch);
    group.rotateZ(frame.roll);

    const solid = runtime.hero === actor;
    const { solid: paint, ghost } = live.current;
    paint.uniforms.uBrake.value += ((sample.braking ? 1 : 0) - paint.uniforms.uBrake.value) * 0.35;
    ghost.uniforms.uBrake.value = sample.braking ? 1 : 0;
    ghost.uniforms.uTime.value = runtime.now;
    // A ghost sharing the same bit of road would sit inside the car you are
    // watching. Let it thin out until there is a gap to see.
    const lead = runtime.hero.frame;
    const apart = Math.hypot(frame.x - lead.x, frame.z - lead.z);
    ghost.uniforms.uOpacity.value = 0.16 + 0.84 * Math.min(1, Math.max(0, (apart / size - 1.2) / 5));
    if (solidRef.current) solidRef.current.visible = solid;
    if (ghostRef.current) ghostRef.current.visible = !solid;
    wheels.current.forEach((wheel, i) => {
      if (!wheel) return;
      wheel.rotation.set(0, WHEELS[i].steers ? -frame.steer : 0, 0);
      const [hub] = wheel.children;
      hub.rotation.x = (frame.rolled / WHEEL_RADIUS) % (Math.PI * 2);
      hub.children.forEach((child) => {
        const mesh = child as Mesh & { userData: { solid: Material } };
        mesh.material = solid ? mesh.userData.solid : ghost.material;
      });
    });
  }, -1);

  return (
    <>
      <group ref={root}>
        <mesh ref={solidRef} geometry={parts.body} material={materials.solid.material} />
        <mesh ref={ghostRef} geometry={parts.body} material={materials.ghost.material} renderOrder={5} />
        {WHEELS.map((spot, i) => (
          <group
            key={i}
            position={[spot.x, spot.y, spot.z]}
            ref={(node) => {
              wheels.current[i] = node;
            }}
          >
            <group scale={[spot.width, 1, 1]}>
              <mesh geometry={parts.tyre} material={materials.tyre} userData={{ solid: materials.tyre }} />
              <mesh geometry={parts.rim} material={materials.rim} userData={{ solid: materials.rim }} />
              <mesh geometry={parts.band} material={materials.band} userData={{ solid: materials.band }} />
            </group>
          </group>
        ))}
      </group>
      <Trail runtime={runtime} id={id} color={color} />
    </>
  );
}

const TRAIL_POINTS = 44;
const TRAIL_SECONDS = 1.15;

/** Two rails of light behind each car, recomputed from the lap every frame. */
function Trail({ runtime, id, color }: { runtime: GhostRuntime; id: string; color: string }) {
  const geometry = useMemo(() => {
    const out = new BufferGeometry();
    const position = new BufferAttribute(new Float32Array(TRAIL_POINTS * 2 * 3), 3);
    position.setUsage(DynamicDrawUsage);
    out.setAttribute("position", position);
    const along = new Float32Array(TRAIL_POINTS * 2 * 2);
    const index: number[] = [];
    for (let i = 0; i < TRAIL_POINTS; i += 1) {
      along.set([i / (TRAIL_POINTS - 1), 0, i / (TRAIL_POINTS - 1), 1], i * 4);
      if (i < TRAIL_POINTS - 1) {
        const a = i * 2;
        index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }
    out.setAttribute("aTrail", new BufferAttribute(along, 2));
    out.setIndex(index);
    return out;
  }, []);
  const trail = useMemo(() => trailMaterial(color, 1), [color]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => trail.material.dispose(), [trail]);
  const live = useRef({ geometry, trail });
  useEffect(() => {
    live.current = { geometry, trail };
  }, [geometry, trail]);
  const pose = useRef(emptyPose());

  useFrame(() => {
    const actor = runtime.find(id);
    if (!actor) return;
    const solid = runtime.hero === actor;
    const { geometry: shape, trail: paint } = live.current;
    paint.uniforms.uStrength.value =
      (solid ? 0.75 : 0.95) * Math.min(1, Math.max(0.15, (actor.sample.speed - 40) / 200));
    const position = shape.getAttribute("position") as BufferAttribute;
    const half = 0.62 * (1 + runtime.mapView * (runtime.road.diagonal / 150));
    for (let i = 0; i < TRAIL_POINTS; i += 1) {
      const p = runtime.trailAt(actor, 0.02 + (i / (TRAIL_POINTS - 1)) * TRAIL_SECONDS, pose.current);
      // Rises a little as it goes, so it reads as light and not as paint.
      const lift = 0.13 + (i / TRAIL_POINTS) * 0.1;
      position.setXYZ(i * 2, p.x - p.rx * half, p.y - p.ry * half + lift, p.z - p.rz * half);
      position.setXYZ(i * 2 + 1, p.x + p.rx * half, p.y + p.ry * half + lift, p.z + p.rz * half);
    }
    position.needsUpdate = true;
  }, -1);
  return <mesh geometry={geometry} material={trail.material} frustumCulled={false} renderOrder={4} />;
}

const SPARKS = 90;

/**
 * Titanium sparks off the plank, at speed and under heavy braking.
 *
 * Each spark's whole life is a function of the clock, so they run backwards
 * when you scrub backwards and there is nothing to reset.
 */
function Sparks({ runtime }: { runtime: GhostRuntime }) {
  const geometry = useMemo(() => {
    const out = new BufferGeometry();
    for (const name of ["position", "aColor"]) {
      const attribute = new BufferAttribute(new Float32Array(SPARKS * 2 * 3), 3);
      attribute.setUsage(DynamicDrawUsage);
      out.setAttribute(name, attribute);
    }
    return out;
  }, []);
  const material = useMemo(
    () =>
      new ShaderMaterial({
        transparent: true, depthWrite: false, blending: AdditiveBlending,
        vertexShader:
          "attribute vec3 aColor; varying vec3 vC; void main() { vC = aColor; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        fragmentShader:
          "varying vec3 vC; void main() { gl_FragColor = vec4(vC, 1.0);\n#include <colorspace_fragment>\n}",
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
  const live = useRef(geometry);
  const pose = useRef(emptyPose());
  useFrame(() => {
    const shape = live.current;
    const position = shape.getAttribute("position") as BufferAttribute;
    const color = shape.getAttribute("aColor") as BufferAttribute;
    const { hero } = runtime;
    const life = 0.42;
    const clock = runtime.driving ? runtime.now : runtime.t;
    for (let i = 0; i < SPARKS; i += 1) {
      const seed = hash(i);
      const cycle = Math.floor(clock / life + seed);
      const age = (clock / life + seed - cycle) * life;
      const roll = hash(i * 3.7 + cycle * 11.3);
      const born = clock - age;
      const striking = sparking(runtime, hero, born, age);
      const on = roll < striking;
      if (!on) {
        for (let k = 0; k < 2; k += 1) color.setXYZ(i * 2 + k, 0, 0, 0);
        continue;
      }
      const p = runtime.trailAt(hero, age, pose.current);
      const side = hash(i * 9.1 + cycle) - 0.5;
      // Backwards relative to the car, but still carried forward by it.
      const carry = (hero.sample.speed / 3.6) * (0.35 + 0.3 * hash(i * 5.3 + cycle));
      const lift = 1.2 + 3.4 * hash(i * 2.9 + cycle * 1.7);
      const fx = p.rz, fz = -p.rx;
      for (let k = 0; k < 2; k += 1) {
        const a = Math.max(0, age - k * 0.022);
        position.setXYZ(
          i * 2 + k,
          p.x + fx * (carry * a - 1.2) + p.rx * side * (0.5 + a * 9),
          p.y + 0.05 + Math.max(0, lift * a - 6 * a * a),
          p.z + fz * (carry * a - 1.2) + p.rz * side * (0.5 + a * 9),
        );
        const heat = (1 - age / life) ** 1.5 * (k ? 0.35 : 1) * 2.6;
        color.setXYZ(i * 2 + k, heat, heat * 0.52, heat * 0.16);
      }
    }
    position.needsUpdate = true;
    color.needsUpdate = true;
  }, -1);
  return <lineSegments geometry={geometry} material={material} frustumCulled={false} renderOrder={6} />;
}

function hash(n: number): number {
  const v = Math.sin(n * 127.1 + 3.3) * 43758.5453;
  return v - Math.floor(v);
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
