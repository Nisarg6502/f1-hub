"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  DynamicDrawUsage,
  Group,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  PlaneGeometry,
  ShaderMaterial,
  Vector3,
  type Texture,
} from "three";

import { lookFor } from "@/lib/ghost/conditions";
import { fetchKit, kitFor } from "@/lib/ghost/kits";
import { PAINT_AFTER, thinOut, type Standing } from "@/lib/ghost/thin";
import { emptyPose } from "@/lib/ghost/road";
import type { Actor, GhostRuntime } from "../runtime";
import { AIR, MATHS, type AirUniforms } from "./air";
import { carMaterial } from "./car-material";
import { buildCarBody, buildFrontFlaps, buildRearFlap, buildWheel, FLAPS, WHEEL_RADIUS, WHEELS } from "./car-model";
import { houseSheet, kitSheet } from "./livery";
import { REFLECTED_MASK } from "./mirror";
import { coverAt, type Tunnel } from "./overhead";
import { beaconAt } from "./wake";

interface Parts {
  body: BufferGeometry;
  front: BufferGeometry;
  rear: BufferGeometry;
  wheel: BufferGeometry;
  shade: BufferGeometry;
}

/** Seconds the shutter is open, for how far a wheel turns in a picture. */
const SHUTTER = 0.0105;

/** Every car that could be on track, sharing one set of geometry. */
export default function Cars({ runtime, ids, air, fine, tunnels }: {
  runtime: GhostRuntime; ids: readonly string[]; air: AirUniforms; fine: boolean; tunnels: readonly Tunnel[];
}) {
  const parts = useMemo<Parts>(
    () => ({
      body: buildCarBody(),
      front: buildFrontFlaps(),
      rear: buildRearFlap(),
      wheel: buildWheel(),
      shade: new PlaneGeometry(3.4, 7.2).rotateX(-Math.PI / 2),
    }),
    [],
  );
  const shade = useMemo(() => contactMaterial(air), [air]);
  useEffect(
    () => () => {
      Object.values(parts).forEach((geometry: BufferGeometry) => geometry.dispose());
    },
    [parts],
  );
  useEffect(() => () => shade.dispose(), [shade]);

  const standings = useRef(new Map<string, Standing>());
  // Just before the cars themselves, who each look themselves up.
  useFrame(() => {
    const cars = runtime.onTrack();
    const found = thinOut(cars.map((car) => car.frame), runtime.view, sizeOnScreen(runtime));
    standings.current = new Map(cars.map((car, i) => [car.id, found[i]]));
  }, -1.5);
  return ids.map((id) => (
    <Car key={id} runtime={runtime} id={id} parts={parts} air={air} shade={shade} fine={fine} standings={standings} tunnels={tunnels} />
  ));
}

/** Words on the paint have to show up on it. */
function inkOn(paint: string): string {
  const c = new Color(paint);
  return c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722 > 0.36 ? "#111214" : "#f6f6f4";
}

/** The darkness under a car, where neither sun nor sky gets in. */
function contactMaterial(air: AirUniforms): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
    uniforms: { ...air },
    vertexShader: /* glsl */ `
      varying vec2 vAt;
      varying vec3 vWorld;
      void main() {
        vAt = position.xz;
        vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
        gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      ${MATHS}
      ${AIR}
      varying vec2 vAt;
      varying vec3 vWorld;
      /** 1 inside a box, running out over \`soft\` metres. */
      float box(vec2 p, vec2 half_, float soft) {
        vec2 d = smoothstep(half_ + soft, half_ - soft, abs(p));
        return d.x * d.y;
      }
      void main() {
        float under = box(vAt - vec2(0.0, -0.2), vec2(0.74, 1.95), 0.30) * 0.86;
        under = max(under, box(vAt - vec2(0.0, 2.35), vec2(0.88, 0.22), 0.26) * 0.6);
        for (int i = 0; i < 4; i++) {
          vec2 w = vec2(i < 2 ? -0.8 : 0.8, mod(float(i), 2.0) < 0.5 ? 1.74 : -1.66);
          under = max(under, box(vAt - w, vec2(0.17, 0.10), 0.14) * 0.92);
        }
        float far = distance(vWorld, cameraPosition);
        gl_FragColor = vec4(0.0, 0.0, 0.0, under * exp(-far * uHaze));
      }`,
  });
}

/** Stands in on a material until its car has its paint. */
const NOTHING: Texture = new DataTexture(new Uint8Array([20, 21, 23, 255]), 1, 1);
NOTHING.needsUpdate = true;

/** Who the page is following. */
function useHero(runtime: GhostRuntime): string {
  return useSyncExternalStore(runtime.subscribe, () => runtime.state.hero, () => runtime.state.hero);
}

/**
 * A car's paint: its team's own, with the driver's numbers on it, or this
 * site's for anyone who has none.
 */
function useSheet({ team, number, code, paint, second, size }: {
  team: string; number: string; code: string; paint: string; second: boolean; size: number;
}): Texture {
  const [kit, setKit] = useState<Texture | null>(null);
  const [lost, setLost] = useState(false);
  useEffect(() => {
    const picture = fetchKit(team);
    if (!picture) return;
    let gone = false;
    picture
      .then((image) => {
        if (!gone) setKit(kitSheet(image, team, number, size));
      })
      .catch(() => {
        if (!gone) setLost(true);
      });
    return () => {
      gone = true;
    };
  }, [team, number, size]);
  // Each sheet stays until the next one has taken its place.
  useEffect(() => () => kit?.dispose(), [kit]);

  const plain = !kitFor(team) || (lost && !kit);
  const house = useMemo(
    () => (plain ? houseSheet({ paint, accent: second ? "#d8ef1c" : "#f2f2ef", ink: inkOn(paint), number, code }, size) : null),
    [plain, paint, second, number, code, size],
  );
  useEffect(() => () => house?.dispose(), [house]);
  return kit ?? house ?? NOTHING;
}

const ALONE: Standing = { solid: 1, order: 4.5 };

const sizeOnScreen = (runtime: GhostRuntime) => 1 + runtime.mapView * (runtime.road.diagonal / 150);

function Car({ runtime, id, parts, air, shade, fine, standings, tunnels }: {
  runtime: GhostRuntime; id: string; parts: Parts; air: AirUniforms; shade: ShaderMaterial; fine: boolean;
  standings: RefObject<Map<string, Standing>>; tunnels: readonly Tunnel[];
}) {
  const root = useRef<Group>(null);
  const bodies = useRef<(Mesh | null)[]>([]);
  const flaps = useRef<(Group | null)[]>([]);
  const wheels = useRef<(Group | null)[]>([]);
  const actor = runtime.find(id);
  const paint = actor?.paint ?? "#c8c8c8";
  const second = actor?.second ?? false;
  const code = actor?.label ?? "";
  const number = actor?.team ? String(actor.player.lap.number) : code;

  const team = actor?.team ?? "";
  const hero = useHero(runtime) === id;
  const sheet = useSheet({ team, number, code, paint, second, size: (hero ? 1 : 0.5) * (fine ? 1 : 0.5) });

  const car = useMemo(() => {
    const kit = kitFor(team);
    // Team mates share a car. The second has the bright camera on top, which is
    // the rule in real life too.
    const accent = second ? "#d8ef1c" : kit ? "#0c0d0f" : "#f2f2ef";
    const made = carMaterial(air, {
      accent, sheet: NOTHING, satin: kit?.satin ?? 0,
      helmet: kit?.drivers[number]?.helmet ?? ["stripes", "#d2d2d0", second ? "#d8ef1c" : paint, "#101114"],
    });
    // Always see-through as far as the renderer knows, so thinning out does not
    // mean a new shader halfway round the lap.
    made.material.transparent = true;
    // Three would draw its back, then its front, for something truly see-through.
    made.material.forceSinglePass = true;
    return { ...made, solid: new MeshBasicMaterial({ colorWrite: false, transparent: true }) };
  }, [air, paint, second, team, number]);
  useEffect(
    () => () => {
      car.material.dispose();
      car.solid.dispose();
    },
    [car],
  );
  const painted = useRef(sheet);
  useEffect(() => {
    painted.current = sheet;
  }, [sheet]);
  const live = useRef(car);
  useEffect(() => {
    live.current = car;
  }, [car]);

  const basis = useRef({ matrix: new Matrix4(), x: new Vector3(), y: new Vector3(), z: new Vector3() });

  useFrame(() => {
    const group = root.current;
    const who = runtime.find(id);
    if (!group || !who) return;
    const { frame, sample } = who;
    const { matrix, x, y, z } = basis.current;
    z.set(frame.fx, frame.fy, frame.fz);
    y.set(frame.ux, frame.uy, frame.uz);
    x.crossVectors(y, z).normalize();
    y.crossVectors(z, x).normalize();
    matrix.makeBasis(x, y, z);
    group.quaternion.setFromRotationMatrix(matrix);
    // On the map the cars are drawn as big as counters on a board.
    const size = sizeOnScreen(runtime);
    group.scale.setScalar(size);
    group.position.set(frame.x, frame.y + 0.01, frame.z);
    // Local +X is the car's left, so a roll to the outside of a right-hander
    // (weight to the left) is a positive turn about +Z.
    group.rotateX(-frame.pitch);
    group.rotateZ(frame.roll);

    const { solid, order } = standings.current?.get(id) ?? ALONE;
    const { uniforms, material } = live.current;
    material.opacity = solid;
    uniforms.uSheet.value = painted.current;
    group.visible = solid > 0.01;
    uniforms.uBrake.value += ((sample.braking ? 1 : 0) - uniforms.uBrake.value) * 0.35;
    uniforms.uBeacon.value = air.uWet.value * beaconAt(runtime.clock, runtime.onTrack().indexOf(who));
    uniforms.uRun.value = frame.rolled * 0.18 + runtime.clock * 0.4;
    const at = ((sample.s % runtime.road.length) + runtime.road.length) % runtime.road.length;
    uniforms.uUnder.value = coverAt(tunnels, at);
    // One of them in the tunnel and the other out of it do not see the same things.
    const { frame: watched } = runtime.hero;
    const near = Math.hypot(watched.x - frame.x, watched.z - frame.z) < 90;
    uniforms.uSame.value = near && Math.abs(runtime.cover - uniforms.uUnder.value) < 0.5 ? 1 : 0;
    uniforms.uAlong.value = at;
    uniforms.uAcross.value.copy(x);
    uniforms.uSpin.value = Math.min(1, ((sample.speed / 3.6) * SHUTTER) / WHEEL_RADIUS / 1.1);
    // Each thin car is drawn unseen just before its paint, to hide its own far
    // side. Any earlier and it would cut a hole in whoever is behind it.
    const thin = solid < 0.99;
    const stack = (mesh: Object3D, unseen: boolean) => {
      mesh.renderOrder = unseen ? order : order + PAINT_AFTER;
      if (unseen) mesh.visible = thin;
      else mesh.castShadow = solid > 0.6;
    };
    bodies.current.forEach((mesh, i) => mesh && stack(mesh, i > 0));
    flaps.current.forEach((flap, i) => {
      if (!flap) return;
      flap.rotation.x = -FLAPS[i].swing * frame[FLAPS[i].wing];
      flap.children.forEach((child, k) => stack(child, k > 0));
    });
    wheels.current.forEach((wheel, i) => {
      if (!wheel) return;
      wheel.rotation.y = WHEELS[i].steers ? -frame.steer : 0;
      const turned = (frame.rolled / WHEEL_RADIUS) % (Math.PI * 2);
      wheel.children.forEach((child, k) => {
        child.rotation.x = turned;
        stack(child, k > 0);
      });
    });
  }, -1);

  useEffect(() => {
    live.current.uniforms.uCompound.value.set(lookFor(runtime.conditions, runtime.state.weather).compound);
    return runtime.subscribe(() => {
      live.current.uniforms.uCompound.value.set(lookFor(runtime.conditions, runtime.state.weather).compound);
    });
  }, [runtime, car]);

  return (
    <>
      <group ref={root}>
        <mesh geometry={parts.shade} material={shade} position={[0, 0.015, 0]} renderOrder={2} />
        {[car.material, car.solid].map((material, i) => (
          <mesh
            key={i}
            ref={(node) => {
              bodies.current[i] = node;
            }}
            geometry={parts.body}
            material={material}
            layers-mask={REFLECTED_MASK}
            receiveShadow
          />
        ))}
        {FLAPS.map(({ wing, y, z }, i) => (
          <group
            key={wing}
            position={[0, y, z]}
            ref={(node) => {
              flaps.current[i] = node;
            }}
          >
            {/* Kept in the car's own measurements, so its paint lines up with the rest. */}
            {[car.material, car.solid].map((material, k) => (
              <mesh key={k} geometry={parts[wing]} material={material} position={[0, -y, -z]} layers-mask={REFLECTED_MASK} receiveShadow />
            ))}
          </group>
        ))}
        {WHEELS.map((spot, i) => (
          <group
            key={i}
            position={[spot.x, spot.y, spot.z]}
            ref={(node) => {
              wheels.current[i] = node;
            }}
          >
            {[car.material, car.solid].map((material, k) => (
              <mesh
                key={k}
                geometry={parts.wheel}
                material={material}
                scale={[spot.width, 1, 1]}
                rotation={[0, spot.x > 0 ? 0 : Math.PI, 0]}
                layers-mask={REFLECTED_MASK}
                receiveShadow
              />
            ))}
          </group>
        ))}
      </group>
      <Trail runtime={runtime} id={id} color={actor?.color ?? "#ffffff"} />
    </>
  );
}

const TRAIL_POINTS = 44;
const TRAIL_SECONDS = 1.15;

/** A ribbon behind each car on the map, recomputed from the lap every frame. */
function Trail({ runtime, id, color }: { runtime: GhostRuntime; id: string; color: string }) {
  const geometry = useMemo(() => {
    const out = new BufferGeometry();
    const position = new BufferAttribute(new Float32Array(TRAIL_POINTS * 2 * 3), 3);
    position.setUsage(DynamicDrawUsage);
    out.setAttribute("position", position);
    const along = new Float32Array(TRAIL_POINTS * 2);
    const index: number[] = [];
    for (let i = 0; i < TRAIL_POINTS; i += 1) {
      along.fill(i / (TRAIL_POINTS - 1), i * 2, i * 2 + 2);
      if (i < TRAIL_POINTS - 1) {
        const a = i * 2;
        index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }
    out.setAttribute("aAlong", new BufferAttribute(along, 1));
    out.setIndex(index);
    return out;
  }, []);
  const material = useMemo(
    () => new ShaderMaterial({
      transparent: true, depthWrite: false, depthTest: false, side: 2, blending: AdditiveBlending,
      uniforms: { uColor: { value: new Color(color) } },
      vertexShader:
        "attribute float aAlong; varying float vAlong; void main() { vAlong = aAlong; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader:
        "uniform vec3 uColor; varying float vAlong; void main() { float a = (1.0 - vAlong) * (1.0 - vAlong); gl_FragColor = vec4(uColor * a * 1.6, 1.0); }",
    }),
    [color],
  );
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  const mesh = useRef<Mesh>(null);
  const live = useRef(geometry);
  const pose = useRef(emptyPose());

  useFrame(() => {
    const actor: Actor | null = runtime.find(id);
    if (!mesh.current || !actor) return;
    mesh.current.visible = runtime.mapView > 0;
    if (!mesh.current.visible) return;
    const position = live.current.getAttribute("position") as BufferAttribute;
    const half = 0.62 * (1 + runtime.road.diagonal / 150);
    for (let i = 0; i < TRAIL_POINTS; i += 1) {
      const p = runtime.trailAt(actor, 0.02 + (i / (TRAIL_POINTS - 1)) * TRAIL_SECONDS, pose.current);
      position.setXYZ(i * 2, p.x - p.rx * half, p.y + 1, p.z - p.rz * half);
      position.setXYZ(i * 2 + 1, p.x + p.rx * half, p.y + 1, p.z + p.rz * half);
    }
    position.needsUpdate = true;
  }, -1);
  return <mesh ref={mesh} geometry={geometry} material={material} frustumCulled={false} renderOrder={4} />;
}
