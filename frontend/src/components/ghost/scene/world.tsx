"use client";

import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
  AdditiveBlending,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  ConeGeometry,
  CylinderGeometry,
  DoubleSide,
  DynamicDrawUsage,
  FogExp2,
  IcosahedronGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Quaternion,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  Vector3,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

import { STREET_CIRCUITS } from "@/lib/ghost/physics";
import { emptyPose } from "@/lib/ghost/road";
import type { TrackSceneryPayload } from "@/lib/track-scenery";
import type { GhostRuntime } from "../runtime";
import {
  buildBarriers,
  buildCity,
  buildKerbs,
  buildSlabSides,
  buildSurface,
  buildVerges,
  Ground,
  placeBoards,
  placeLights,
  placeStands,
  clearTrees,
  planShots,
  plantTrees,
  RoadField,
  seedOf,
  Skyline,
  STAND_LENGTH,
} from "./build";
import {
  cityMaterial,
  createWorldUniforms,
  crowdMaterial,
  groundMaterial,
  kerbMaterial,
  roadMaterial,
  setPaint,
  skyMaterial,
  stripMaterial,
  vergeMaterial,
  wallMaterial,
  type WorldUniforms,
} from "./materials";
import { moodFor } from "./moods";

export type Quality = "high" | "low";

function instanced(
  geometry: BufferGeometry,
  material: MeshStandardMaterial | MeshBasicMaterial | ShaderMaterial,
  matrices: Matrix4[],
): InstancedMesh {
  const mesh = new InstancedMesh(geometry, material, Math.max(1, matrices.length));
  mesh.count = matrices.length;
  matrices.forEach((matrix, i) => mesh.setMatrixAt(i, matrix));
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}

/** Give every vertex a 0..1 height so a flat material can shade itself. */
function mastGeometry(height: number): { pole: BufferGeometry; lamp: BufferGeometry; cone: BufferGeometry } {
  const pole = new CylinderGeometry(0.09, 0.16, height, 6);
  pole.translate(0, height / 2, 0);
  const arm = new BoxGeometry(0.1, 0.1, 2.6);
  arm.translate(0, height, 1.2);
  const lamp = new BoxGeometry(1.5, 0.12, 0.5);
  lamp.translate(0, height - 0.12, 2.3);
  const cone = new ConeGeometry(5.6, height, 20, 1, true);
  cone.translate(0, height / 2 - 0.15, 0);
  // Lean the beam out over the road.
  cone.applyMatrix4(new Matrix4().makeRotationX(-0.42));
  cone.translate(0, 0.9, 7.2);
  return { pole: mergeGeometries([pole, arm]), lamp, cone };
}

function beamMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    blending: AdditiveBlending,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying float vDepth;
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * mat3(instanceMatrix) * normal);
        vV = normalize(-mv.xyz);
        vDepth = -mv.z;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying float vDepth;
      varying vec3 vN;
      varying vec3 vV;
      void main() {
        float soft = pow(max(abs(dot(normalize(vN + 1e-5), normalize(vV))), 1e-5), 1.6);
        float a = pow(max(vUv.y, 1e-5), 2.2) * soft * 0.055 * smoothstep(6.0, 30.0, vDepth) * exp(-vDepth / 420.0);
        gl_FragColor = vec4(vec3(1.0, 0.80, 0.58) * a, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}

function crowdGeometry(): { seats: BufferGeometry; frame: BufferGeometry } {
  const w = STAND_LENGTH;
  const d = 11;
  const low = 1.3;
  const high = 8.2;
  const seats = new BufferGeometry();
  const slope = Math.hypot(d, high - low);
  seats.setAttribute(
    "position",
    new BufferAttribute(
      new Float32Array([-w / 2, low, 0, w / 2, low, 0, w / 2, high, -d, -w / 2, high, -d]), 3,
    ),
  );
  seats.setAttribute("uv", new BufferAttribute(new Float32Array([0, 0, w, 0, w, slope, 0, slope]), 2));
  seats.setIndex([0, 1, 2, 0, 2, 3]);
  seats.computeVertexNormals();
  const box = (bw: number, bh: number, bd: number, x: number, y: number, z: number, pitch = 0) => {
    const geometry = new BoxGeometry(bw, bh, bd);
    if (pitch) geometry.rotateX(pitch);
    geometry.translate(x, y, z);
    return geometry;
  };
  const frame = mergeGeometries([
    box(w, low, 0.3, 0, low / 2, 0),
    box(w, high, 0.3, 0, high / 2, -d - 0.1),
    ...[-w / 2, w / 2].map((x) => box(0.25, high, d, x, high / 2 - 1.6, -d / 2)),
    box(w + 0.6, 0.18, d + 2.2, 0, high + 3.6, -d / 2 + 0.6, -0.09),
    ...[-w / 2 + 1, -w / 6, w / 6, w / 2 - 1].map((x) => box(0.22, 5, 0.22, x, high + 1.2, -d)),
  ]);
  return { seats, frame };
}

function boardTexture(): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 384;
  canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  [150, 100, 50].forEach((metres, i) => {
    ctx.fillStyle = "#e9e2d6";
    ctx.fillRect(i * 128, 0, 128, 128);
    ctx.fillStyle = "#14100d";
    ctx.font = "800 62px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(metres), i * 128 + 64, 70);
  });
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

/** Everything that does not move, built once per circuit. */
const FOG = 0.00105;

function buildWorld(runtime: GhostRuntime, scenery: TrackSceneryPayload | null, quality: Quality) {
  const { road, ideal, gap, payload } = runtime;
  const id = payload.circuitId;
  const street = STREET_CIRCUITS.has(id);
  const mood = moodFor(id);
  const seed = seedOf(id);
  const uniforms = createWorldUniforms(road.length, runtime.pole.color);
  uniforms.uBrakeRate.value = 30 * Math.sqrt(runtime.spec.grip);
  const field = new RoadField(road);
  const ground = new Ground(road, field, payload.track, gap);
  const high = quality === "high";

  const surface = buildSurface(road, ideal, runtime.pole.player);
  const kerbs = buildKerbs(road);
  const verges = buildVerges(road, field, gap);
  const barriers = buildBarriers(road, field, gap, street ? 1.05 : 0.95);
  const slab = buildSlabSides(road);

  const masts = placeLights(road, field, ground, gap);
  const mast = mastGeometry(9.5);
  const stands = placeStands(road, field, ground, gap, runtime.pole.player);
  const crowd = crowdGeometry();
  crowd.seats.setAttribute(
    "aS",
    new InstancedBufferAttribute(new Float32Array(stands.map((stand) => stand.s)), 1),
  );
  const boards = placeBoards(road, field, gap, runtime.pole.player);
  const city = buildCity(
    road, field, ground, gap, scenery,
    street ? { seed, tall: id === "vegas" || id === "marina_bay" ? 90 : 34 } : null,
  );
  const wooded = mood.id === "forest" ? 0.95 : mood.id === "desert" ? 0.12 : street ? 0.2 : 0.6;
  const planted = plantTrees(road, field, ground, gap, scenery, {
    limit: Math.round((high ? 3200 : 900) * (mood.id === "forest" ? 1 : 0.6)),
    density: wooded,
    seed,
  });

  // What a trackside camera could have in its way.
  const skyline = new Skyline(ground);
  city?.blocks.forEach((block) => skyline.addRing(block.ring, block.top));
  stands.forEach((stand) => skyline.addStand(stand.matrix));
  for (let i = 0; i < planted.length; i += 5) {
    skyline.addDisc(planted[i], planted[i + 2], planted[i + 3] * 1.2, planted[i + 1] + planted[i + 4]);
  }

  const shots = planShots(road, field, skyline, gap, runtime.pole.player, masts);
  const trees = clearTrees(planted, shots);

  const materials = {
    sky: skyMaterial(uniforms, mood),
    ground: groundMaterial(uniforms, mood, ground.high - ground.low),
    road: roadMaterial(uniforms),
    kerb: kerbMaterial(uniforms),
    verge: vergeMaterial(uniforms, mood, street),
    wall: wallMaterial(uniforms, street),
    strip: stripMaterial(uniforms),
    slab: new MeshStandardMaterial({ color: "#1a1613", roughness: 0.9, side: DoubleSide }),
    pole: new MeshStandardMaterial({ color: "#2a2522", roughness: 0.6, metalness: 0.5 }),
    lamp: new MeshBasicMaterial({ color: new Color(3.4, 2.7, 2.0), toneMapped: false }),
    beam: beamMaterial(),
    frame: new MeshStandardMaterial({ color: "#1c1714", roughness: 0.8 }),
    crowd: crowdMaterial(uniforms),
    city: cityMaterial(uniforms),
    roof: new MeshStandardMaterial({ color: "#0c0a09", roughness: 1, side: DoubleSide }),
    tree: new MeshStandardMaterial({ color: "#ffffff", roughness: 1, flatShading: true }),
    board: new MeshBasicMaterial({ map: boardTexture(), side: DoubleSide }),
  };

  const meshes: InstancedMesh[] = [
    instanced(mast.pole, materials.pole, masts.map((m) => m.matrix)),
    instanced(mast.lamp, materials.lamp, masts.map((m) => m.matrix)),
    instanced(crowd.seats, materials.crowd, stands.map((m) => m.matrix)),
    instanced(crowd.frame, materials.frame, stands.map((m) => m.matrix)),
  ];
  if (high) {
    const beams = instanced(mast.cone, materials.beam, masts.map((m) => m.matrix));
    beams.renderOrder = 4;
    meshes.push(beams);
  }

  // Boards share one texture, so each distance is its own small mesh.
  [150, 100, 50].forEach((metres, i) => {
    const face = new BoxGeometry(1.1, 1.1, 0.06);
    const uv = face.getAttribute("uv") as BufferAttribute;
    for (let k = 0; k < uv.count; k += 1) uv.setX(k, (uv.getX(k) + i) / 3);
    face.translate(0, 1.5, 0);
    meshes.push(
      instanced(face, materials.board, boards.filter((b) => b.metres === metres).map((b) => b.matrix)),
    );
  });

  // Trees: a trunkless cone for conifers, a squashed blob for everything else.
  const conifer = mood.id === "forest";
  const crown = conifer ? new ConeGeometry(1, 1, 6, 1) : new IcosahedronGeometry(0.62, 1);
  crown.translate(0, conifer ? 0.5 : 0.62, 0);
  const treeCount = trees.length / 5;
  const forest = new InstancedMesh(crown, materials.tree, Math.max(1, treeCount));
  forest.count = treeCount;
  const matrix = new Matrix4();
  const spin = new Quaternion();
  const up = new Vector3(0, 1, 0);
  const tint = new Color();
  const base = new Color(mood.verge);
  for (let i = 0; i < treeCount; i += 1) {
    const [x, y, z, r, h] = trees.subarray(i * 5, i * 5 + 5);
    spin.setFromAxisAngle(up, (i * 2.39996) % (Math.PI * 2));
    const wide = conifer ? r : r * 1.7;
    matrix.compose(new Vector3(x, y, z), spin, new Vector3(wide, conifer ? h * 1.15 : h * 0.85, wide));
    forest.setMatrixAt(i, matrix);
    tint.copy(base).multiplyScalar(0.75 + ((i * 0.618) % 1) * 0.9);
    forest.setColorAt(i, tint);
  }
  forest.computeBoundingSphere();
  meshes.push(forest);

  return {
    uniforms, mood, ground, shots, surface, kerbs, verges, barriers, slab, city, materials, meshes,
    dispose() {
      [surface, ...kerbs, ...verges, ...barriers.walls, ...barriers.strips, ...slab, ground.geometry]
        .forEach((geometry) => geometry.dispose());
      city?.walls.dispose();
      city?.roofs.dispose();
      meshes.forEach((mesh) => {
        mesh.geometry.dispose();
        mesh.dispose();
      });
      materials.board.map?.dispose();
      Object.values(materials).forEach((material) => material.dispose());
    },
  };
}

export type WorldData = ReturnType<typeof buildWorld>;

export default function World({
  runtime,
  scenery,
  quality,
  onReady,
}: {
  runtime: GhostRuntime;
  scenery: TrackSceneryPayload | null;
  quality: Quality;
  onReady: (world: WorldData) => void;
}) {
  const world = useMemo(() => buildWorld(runtime, scenery, quality), [runtime, scenery, quality]);
  useEffect(() => {
    onReady(world);
    return () => world.dispose();
  }, [world, onReady]);

  const fog = useRef<FogExp2>(null);
  const sky = useMemo(() => new SphereGeometry(1, 48, 32), []);
  useEffect(() => () => sky.dispose(), [sky]);

  const accent = useRef(new Color());
  const uniformsRef = useRef<WorldUniforms>(world.uniforms);
  useEffect(() => {
    uniformsRef.current = world.uniforms;
  }, [world]);

  useFrame(() => {
    const uniforms = uniformsRef.current;
    const hero = runtime.hero;
    uniforms.uTime.value = runtime.now;
    uniforms.uHero.value = ((hero.sample.s % runtime.road.length) + runtime.road.length) % runtime.road.length;
    uniforms.uSpeed.value = hero.sample.speed / 3.6;
    accent.current.set(hero.color);
    uniforms.uAccent.value.lerp(accent.current, 0.08);
    setPaint(uniforms, runtime.state.paint);
    uniforms.uMap.value += (runtime.mapView - uniforms.uMap.value) * 0.12;
    // From two kilometres up, fog is all there would be to see.
    if (fog.current) fog.current.density = FOG * (1 - 0.93 * uniforms.uMap.value);
  }, -1);

  const { materials, mood } = world;
  return (
    <>
      <fogExp2 ref={fog} attach="fog" args={[mood.fog, FOG]} />
      <mesh geometry={sky} material={materials.sky} renderOrder={-10} frustumCulled={false} />
      <hemisphereLight args={["#5a6078", mood.ground, 1.5]} />
      <ambientLight intensity={0.35} color="#ffd9c0" />
      <directionalLight position={[-420, 520, 260]} intensity={mood.keyIntensity} color={mood.key} />
      <directionalLight position={[380, 160, -420]} intensity={0.5} color="#ff7a3d" />

      <mesh geometry={world.ground.geometry} material={materials.ground} />
      {world.verges.map((geometry, i) => (
        <mesh key={`v${i}`} geometry={geometry} material={materials.verge} />
      ))}
      <mesh geometry={world.surface} material={materials.road} />
      {world.slab.map((geometry, i) => (
        <mesh key={`s${i}`} geometry={geometry} material={materials.slab} />
      ))}
      {world.kerbs.map((geometry, i) => (
        <mesh key={`k${i}`} geometry={geometry} material={materials.kerb} />
      ))}
      {world.barriers.walls.map((geometry, i) => (
        <mesh key={`w${i}`} geometry={geometry} material={materials.wall} />
      ))}
      {world.barriers.strips.map((geometry, i) => (
        <mesh key={`l${i}`} geometry={geometry} material={materials.strip} renderOrder={3} />
      ))}
      {world.city && (
        <>
          <mesh geometry={world.city.walls} material={materials.city} />
          <mesh geometry={world.city.roofs} material={materials.roof} />
        </>
      )}
      {world.meshes.map((mesh) => (
        <primitive key={mesh.uuid} object={mesh} />
      ))}
      <Gantry runtime={runtime} />
      <Streaks runtime={runtime} count={quality === "high" ? 420 : 160} />
    </>
  );
}

/** The gantry over the line, with five lights that do what the real ones do. */
function Gantry({ runtime }: { runtime: GhostRuntime }) {
  const lamps = useRef<InstancedMesh>(null);
  const parts = useMemo(() => {
    const { road } = runtime;
    const pose = road.pose(0, 0, emptyPose());
    const left = road.halfLeft[0] + 1.5;
    const right = road.halfRight[0] + 1.5;
    const height = 6.4;
    const box = (w: number, h: number, d: number, x: number, y: number, z = 0) => {
      const geometry = new BoxGeometry(w, h, d);
      geometry.translate(x, y, z);
      return geometry;
    };
    const frame = mergeGeometries([
      box(0.35, height + 1, 0.5, -left, height / 2),
      box(0.35, height + 1, 0.5, right, height / 2),
      box(left + right, 1.0, 0.5, (right - left) / 2, height + 0.3),
    ]);
    // +X is to the right of travel, +Z back towards the cars coming at it.
    const matrix = new Matrix4().makeBasis(
      new Vector3(pose.rx, 0, pose.rz).normalize(),
      new Vector3(0, 1, 0),
      new Vector3(-pose.tx, 0, -pose.tz).normalize(),
    );
    matrix.setPosition(pose.x, pose.y, pose.z);
    return { frame, matrix, height };
  }, [runtime]);
  const lamp = useMemo(() => new CylinderGeometry(0.27, 0.27, 0.16, 20).rotateX(Math.PI / 2), []);
  const lampMaterial = useMemo(() => new MeshBasicMaterial({ toneMapped: false }), []);
  const frameMaterial = useMemo(
    () => new MeshStandardMaterial({ color: "#241d19", roughness: 0.5, metalness: 0.5 }), [],
  );
  useEffect(
    () => () => {
      parts.frame.dispose();
      lamp.dispose();
      lampMaterial.dispose();
      frameMaterial.dispose();
    },
    [parts, lamp, lampMaterial, frameMaterial],
  );
  useEffect(() => {
    const mesh = lamps.current;
    if (!mesh) return;
    const matrix = new Matrix4();
    for (let i = 0; i < 10; i += 1) {
      matrix.setPosition(((i % 5) - 2) * 0.95, parts.height + (i < 5 ? 0.55 : 0.02), 0.3);
      mesh.setMatrixAt(i, matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }, [parts]);
  const color = useRef(new Color());
  useFrame(() => {
    const mesh = lamps.current;
    if (!mesh) return;
    const lit = runtime.state.mode === "countdown" ? lightsLit(runtime.t) : 0;
    const go = runtime.state.mode === "drive" && runtime.t < 3;
    for (let i = 0; i < 10; i += 1) {
      const on = i % 5 < lit;
      if (go && i >= 5) color.current.setRGB(0.1, 3.0, 0.7);
      else if (on) color.current.setRGB(5.5, 0.12, 0.05);
      else color.current.setRGB(0.09, 0.018, 0.012);
      mesh.setColorAt(i, color.current);
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  });
  return (
    <group matrix={parts.matrix} matrixAutoUpdate={false}>
      <mesh geometry={parts.frame} material={frameMaterial} />
      <instancedMesh ref={lamps} args={[lamp, lampMaterial, 10]} frustumCulled={false} />
    </group>
  );
}

/** How many of the five reds are on, `t` seconds before (negative) the line. */
export function lightsLit(t: number): number {
  if (t >= 0) return 0;
  return Math.max(0, Math.min(5, Math.floor((t + 5) / 0.85) + 1));
}

/**
 * Dust in the floodlights. It hangs still, and it is the camera moving through
 * it that turns it into speed.
 */
function Streaks({ runtime, count }: { runtime: GhostRuntime; count: number }) {
  const { camera } = useThree();
  const geometry = useMemo(() => {
    const out = new BufferGeometry();
    const seeds = new Float32Array(count * 2 * 3);
    const ends = new Float32Array(count * 2);
    const hash = (n: number) => {
      const v = Math.sin(n * 127.1) * 43758.5453;
      return v - Math.floor(v);
    };
    for (let i = 0; i < count; i += 1) {
      for (let k = 0; k < 2; k += 1) {
        seeds.set([hash(i + 0.1), hash(i + 7.3), hash(i + 19.7)], (i * 2 + k) * 3);
        ends[i * 2 + k] = k;
      }
    }
    out.setAttribute("position", new BufferAttribute(seeds, 3));
    out.setAttribute("aEnd", new BufferAttribute(ends, 1).setUsage(DynamicDrawUsage));
    return out;
  }, [count]);
  const material = useMemo(
    () =>
      new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        uniforms: {
          uCam: { value: new Vector3() },
          uMove: { value: new Vector3() },
          uTime: { value: 0 },
          uFade: { value: 0 },
        },
        vertexShader: /* glsl */ `
          attribute float aEnd;
          uniform vec3 uCam;
          uniform vec3 uMove;
          uniform float uTime;
          varying float vA;
          void main() {
            vec3 size = vec3(56.0, 7.0, 56.0);
            vec3 drift = vec3(uTime * 0.5, uTime * 0.12, uTime * 0.3);
            vec3 local = mod(position * size + drift - uCam, size) - size * 0.5;
            vec3 world = uCam + local + vec3(0.0, 0.6, 0.0) - uMove * aEnd;
            float d = length(local);
            // Dust off the road, so nothing above eye level: against the sky the
            // same specks read as shooting stars.
            float low = smoothstep(0.1, -0.7, local.y);
            vA = smoothstep(27.0, 14.0, d) * smoothstep(1.5, 5.0, d) * low * (1.0 - aEnd * 0.8);
            gl_Position = projectionMatrix * viewMatrix * vec4(world, 1.0);
          }`,
        fragmentShader: /* glsl */ `
          uniform float uFade;
          varying float vA;
          void main() {
            gl_FragColor = vec4(vec3(1.0, 0.62, 0.36) * vA * uFade, 1.0);
            #include <colorspace_fragment>
          }`,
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
  const last = useRef(new Vector3());
  const move = useRef(new Vector3());
  const materialRef = useRef(material);
  useFrame((_, delta) => {
    const { uniforms } = materialRef.current;
    const dt = Math.max(delta, 1 / 240);
    move.current.copy(camera.position).sub(last.current).divideScalar(dt);
    last.current.copy(camera.position);
    const speed = move.current.length();
    // A cut is not a fast camera.
    if (speed > 140) move.current.setScalar(0);
    uniforms.uCam.value.copy(camera.position);
    uniforms.uMove.value.copy(move.current).multiplyScalar(-0.012);
    uniforms.uTime.value = runtime.now;
    uniforms.uFade.value = 0.1 + Math.min(0.24, speed / 300);
  });
  return <lineSegments geometry={geometry} material={material} frustumCulled={false} renderOrder={6} />;
}
