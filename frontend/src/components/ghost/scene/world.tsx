"use client";

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Color,
  CylinderGeometry,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  MeshBasicMaterial,
  PlaneGeometry,
  SphereGeometry,
  Vector3,
  type DirectionalLight,
  type Material,
  type Mesh,
  type Object3D,
  type Scene,
  type WebGLRenderer,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

import { lookFor, type WeatherChoice } from "@/lib/ghost/conditions";
import { STREET_CIRCUITS } from "@/lib/ghost/physics";
import { emptyPose } from "@/lib/ghost/road";
import type { TrackSceneryPayload } from "@/lib/track-scenery";
import { lightsLit, type GhostRuntime } from "../runtime";
import { applyLook, backdropMaterial, createAirUniforms, disposeAll, Sky } from "./air";
import {
  buildBarriers,
  buildCity,
  buildFences,
  buildKerbs,
  buildSlabSides,
  buildSurface,
  buildVerges,
  clearTrees,
  Ground,
  clearOf,
  placeBoards,
  placeLights,
  placeStands,
  planShots,
  raiseBarriers,
  FENCE_HEIGHT,
  plantTrees,
  RoadField,
  seedOf,
  Skyline,
} from "./build";
import {
  cityMaterial,
  createWorldUniforms,
  crowdMaterial,
  fenceMaterial,
  groundMaterial,
  kerbMaterial,
  lampMaterial,
  plainMaterial,
  standMaterial,
  roadMaterial,
  setPaint,
  signMaterial,
  treeMaterial,
  vergeMaterial,
  wallMaterial,
} from "./materials";
import { REFLECTED_MASK } from "./mirror";
import { moodFor } from "./moods";
import { MAST_HEAD, mastGeometry, pitGeometry, standGeometry } from "./props";
import { crowdTexture, distanceTexture, gantryTexture, gritTexture, hoardingTexture, TREE, treeTexture } from "./textures";

export type Quality = "high" | "low";

function instanced(geometry: BufferGeometry, material: Material, matrices: readonly Matrix4[]): InstancedMesh {
  const mesh = new InstancedMesh(geometry, material, Math.max(1, matrices.length));
  mesh.count = matrices.length;
  matrices.forEach((matrix, i) => mesh.setMatrixAt(i, matrix));
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  return mesh;
}

/** Throws a shadow, catches one, shows up in a wet road. */
function placed<T extends Object3D>(object: T, how: { cast?: boolean; catch?: boolean; mirror?: boolean }): T {
  object.castShadow = how.cast ?? false;
  object.receiveShadow = how.catch ?? false;
  if (how.mirror) object.layers.mask = REFLECTED_MASK;
  return object;
}

/** Everything that does not move, built once per circuit. */
function buildWorld(gl: WebGLRenderer, runtime: GhostRuntime, scenery: TrackSceneryPayload | null, quality: Quality) {
  const { road, ideal, gap, payload } = runtime;
  const id = payload.circuitId;
  const street = STREET_CIRCUITS.has(id);
  const mood = moodFor(id);
  const seed = seedOf(id);
  const high = quality === "high";
  // Only a track that was lit for qualifying has lights to switch on.
  const floodlit = runtime.conditions.sun.elevation < 2;

  const air = createAirUniforms();
  air.uLampCount.value = !floodlit ? 0 : high ? 10 : 5;
  const uniforms = createWorldUniforms(air, road.length, runtime.pole.color, new Matrix4());
  uniforms.uBrakeRate.value = 30 * Math.sqrt(runtime.spec.grip);
  const sky = new Sky(gl, air, seed, high ? 4096 : 2048);

  const textures = {
    grit: gritTexture(512),
    boards: hoardingTexture(
      ["Apex", "Ghost Laps", payload.raceName, "Apex", payload.locality, "Race the ghost", `Apex ${payload.season}`, payload.circuitName],
      "#ff7a2f",
    ),
    people: crowdTexture(),
    trees: treeTexture(high ? 1024 : 384),
    gantry: gantryTexture(payload.raceName, "#ff7a2f"),
    distance: distanceTexture(),
  };
  uniforms.uGrit.value = textures.grit;

  const field = new RoadField(road);
  const ground = new Ground(road, field, payload.track, gap);

  const surface = buildSurface(road, ideal, runtime.pole.player);
  const kerbs = buildKerbs(road);
  const verges = buildVerges(road, field, gap);
  const wallHeight = street ? 1.05 : 0.95;
  const walls = buildBarriers(road, field, gap, wallHeight);
  const slab = buildSlabSides(road);

  const masts = floodlit ? placeLights(road, field, ground, gap) : [];
  const stands = placeStands(road, field, ground, gap, runtime.pole.player);
  const fences = buildFences(road, field, gap, wallHeight, street ? null : stands.filter((stand) => !stand.pits));
  const city = buildCity(
    road, field, ground, gap, scenery,
    street ? { seed, tall: id === "vegas" || id === "marina_bay" ? 90 : 34 } : null,
  );
  const planted = plantTrees(road, field, ground, gap, scenery, {
    limit: Math.round((high ? 6500 : 1500) * Math.max(0.55, mood.wooded)),
    density: street ? Math.min(0.3, mood.wooded) : mood.wooded,
    seed,
  });

  // What a trackside camera could have in its way.
  const skyline = new Skyline(ground);
  city?.blocks.forEach((block) => skyline.addRing(block.ring, block.top));
  stands.forEach((stand) => skyline.addStand(stand.matrix));
  for (let i = 0; i < planted.length; i += 5) {
    skyline.addDisc(planted[i], planted[i + 2], planted[i + 3] * 1.2, planted[i + 1] + planted[i + 4]);
  }
  raiseBarriers(skyline, road, field, gap, wallHeight + (street ? FENCE_HEIGHT : 0));
  const shots = planShots(road, field, skyline, gap, runtime.pole.player, masts);
  const trees = clearTrees(planted, shots);
  const boards = clearOf(placeBoards(road, field, gap, runtime.pole.player), shots, 30);

  const wood = treeMaterial(uniforms, textures.trees);
  const materials = {
    dome: backdropMaterial(sky, uniforms.uMap),
    ground: groundMaterial(uniforms, mood.land, ground.high - ground.low, mood.wooded),
    road: roadMaterial(uniforms),
    kerb: kerbMaterial(uniforms, mood.kerbs),
    verge: vergeMaterial(uniforms, mood.land, street),
    wall: wallMaterial(uniforms, textures.boards, street),
    fence: fenceMaterial(uniforms),
    slab: plainMaterial(uniforms, "#6a6762", 0.92),
    steel: plainMaterial(uniforms, "#5c6167", 0.5, 0.5),
    stand: standMaterial(uniforms),
    white: plainMaterial(uniforms, "#c9c9c6", 0.55),
    glass: plainMaterial(uniforms, "#0d1114", 0.06, 0.4),
    roof: plainMaterial(uniforms, "#5d5a55", 0.95),
    lamp: lampMaterial(uniforms, 95, "uLampsOn"),
    standLight: lampMaterial(uniforms, 16, "uLit"),
    crowd: crowdMaterial(uniforms, textures.people),
    city: cityMaterial(uniforms, sky.backdrop.texture),
    board: signMaterial(uniforms, textures.distance, 0.25),
    gantrySign: signMaterial(uniforms, textures.gantry, 0.9),
    tree: wood.material,
    treeShadow: wood.shadow,
  };
  if (high) {
    materials.tree.alphaToCoverage = true;
    materials.crowd.alphaToCoverage = true;
  }

  const meshes: InstancedMesh[] = [];
  if (masts.length) {
    const mast = mastGeometry();
    const at = masts.map((m) => m.matrix);
    meshes.push(
      placed(instanced(mast.pole, materials.steel, at), { catch: true, mirror: true }),
      placed(instanced(mast.lamps, materials.lamp, at), { mirror: true }),
    );
  }

  const seated = stands.filter((stand) => !stand.pits);
  if (seated.length) {
    const stand = standGeometry();
    const at = seated.map((m) => m.matrix);
    stand.people.setAttribute("aS", new InstancedBufferAttribute(new Float32Array(seated.map((s) => s.s)), 1));
    meshes.push(
      placed(instanced(stand.people, materials.crowd, at), { catch: true, mirror: true }),
      placed(instanced(stand.frame, materials.stand, at), { cast: true, catch: true, mirror: true }),
      placed(instanced(stand.lights, materials.standLight, at), { mirror: true }),
    );
  }
  const garages = stands.filter((stand) => stand.pits).map((stand) => stand.matrix);
  if (garages.length) {
    const pit = pitGeometry();
    meshes.push(
      placed(instanced(pit.pale, materials.white, garages), { cast: true, catch: true, mirror: true }),
      placed(instanced(pit.base, materials.slab, garages), { catch: true }),
      placed(instanced(pit.glass, materials.glass, garages), { mirror: true }),
      placed(instanced(pit.lights, materials.standLight, garages), { mirror: true }),
    );
  }

  // Boards share one texture, so each distance is its own small mesh.
  [150, 100, 50].forEach((metres, i) => {
    const face = new BoxGeometry(0.95, 0.95, 0.06);
    const uv = face.getAttribute("uv") as BufferAttribute;
    for (let k = 0; k < uv.count; k += 1) uv.setX(k, (uv.getX(k) + i) / 3);
    face.translate(0, 1.5, 0);
    const at = boards.filter((b) => b.metres === metres).map((b) => b.matrix);
    meshes.push(placed(instanced(face, materials.board, at), { cast: true, catch: true, mirror: true }));
  });

  const treeCount = trees.length / 5;
  const card = new PlaneGeometry(1, 1).translate(0, 0.5, 0);
  const kinds: number[] = [];
  const matrices: Matrix4[] = [];
  const grow = (kind: number, tone: number, x: number, y: number, z: number, wide: number, tall: number) => {
    kinds.push(kind, tone);
    matrices.push(new Matrix4().makeScale(wide, tall, wide).setPosition(x, y, z));
  };
  for (let i = 0; i < treeCount; i += 1) {
    const [x, y, z, , h] = trees.subarray(i * 5, i * 5 + 5);
    const roll = (i * 0.61803) % 1;
    const tone = (i * 0.7548) % 1;
    const kind = mood.trees[Math.floor(roll * mood.trees.length)];
    const tall = h * (kind === TREE.spruce ? 1.5 : kind === TREE.palm ? 0.95 : 1.2);
    grow(kind, tone, x, y, z, tall * (0.9 + 0.3 * ((i * 0.5698) % 1)), tall);
    // Woods have an edge to them, not a row of bare trunks.
    if (kind === TREE.palm || tone > 0.62) continue;
    const turn = tone * 40;
    const bx = x + Math.cos(turn) * 3.2, bz = z + Math.sin(turn) * 3.2;
    grow(TREE.bush, roll, bx, ground.heightAt(bx, bz) - 0.3, bz, 5 + 4 * tone, 2 + 2.6 * roll);
  }
  card.setAttribute("aTree", new InstancedBufferAttribute(new Float32Array(kinds), 2));
  const forest = placed(instanced(card, materials.tree, matrices), { cast: high, mirror: true });
  forest.customDepthMaterial = materials.treeShadow;
  meshes.push(forest);

  const heads = masts.map((mast) => new Vector3(...MAST_HEAD).applyMatrix4(mast.matrix));

  return {
    air, uniforms, sky, ground, shots, surface, kerbs, verges, walls, fences, slab, city, materials, meshes, textures,
    heads, floodlit, high, haze: 0,
    dispose() {
      [surface, ...kerbs, ...verges, ...walls, ...fences, ...slab, ground.geometry].forEach((geometry) => geometry.dispose());
      city?.walls.dispose();
      city?.roofs.dispose();
      meshes.forEach((mesh) => {
        mesh.geometry.dispose();
        mesh.dispose();
      });
      Object.values(textures).forEach((texture) => texture.dispose());
      disposeAll(Object.values(materials));
      sky.dispose();
    },
  };
}

export type WorldData = ReturnType<typeof buildWorld>;

/** Put the scene in a weather: the light, the sky, and what everything reflects. */
function setWeather(gl: WebGLRenderer, scene: Scene, world: WorldData, runtime: GhostRuntime, choice: WeatherChoice, light: DirectionalLight | null) {
  const look = lookFor(runtime.conditions, choice);
  const lit = Math.max(look.lamps, 1 - look.day);
  if (!world.floodlit) look.lamps = 0;
  applyLook(world.air, look);
  world.haze = look.haze;
  const { uniforms } = world;
  uniforms.uLit.value = lit;
  scene.environment = world.sky.paint();
  gl.toneMappingExposure = look.exposure;
  // A camera set for the sunlight lets the shadows go.
  scene.environmentIntensity = 1 - 0.12 * look.day * (1 - look.wet);
  if (light) {
    light.color.setRGB(...look.sunLight);
    // Cloud lights from all round, so nothing throws an edge.
    light.shadow.intensity = look.day > 0.5 ? 1 - 0.88 * look.cloud ** 4 : 1;
  }
  // After dark the main light stands for all the lamps at once, which no
  // building could hide you from.
  world.meshes.forEach((mesh) => {
    if (mesh.customDepthMaterial) mesh.castShadow = world.high && look.day > 0.5;
  });
}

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
  const { gl, scene } = useThree();
  const world = useMemo(() => buildWorld(gl, runtime, scenery, quality), [gl, runtime, scenery, quality]);
  const { weather } = useSyncExternalStore(runtime.subscribe, runtime.get, runtime.get);
  const sun = useRef<DirectionalLight>(null);

  useEffect(() => {
    setWeather(gl, scene, world, runtime, weather, sun.current);
    // Phones take the graphics card away from pages in the background. The sky and
    // its reflections were painted there, so they have to be painted again.
    const again = () => setWeather(gl, scene, world, runtime, weather, sun.current);
    const canvas = gl.domElement;
    canvas.addEventListener("webglcontextrestored", again);
    return () => canvas.removeEventListener("webglcontextrestored", again);
  }, [gl, scene, world, runtime, weather]);
  useEffect(() => {
    onReady(world);
    return () => world.dispose();
  }, [world, onReady]);

  const sky = useMemo(() => new SphereGeometry(1, 48, 32), []);
  useEffect(() => () => sky.dispose(), [sky]);

  const accent = useRef(new Color());
  const live = useRef(world);
  useEffect(() => {
    live.current = world;
  }, [world]);

  useFrame(() => {
    const { uniforms } = live.current;
    const hero = runtime.hero;
    uniforms.uTime.value = runtime.clock + 100;
    uniforms.uHero.value = ((hero.sample.s % runtime.road.length) + runtime.road.length) % runtime.road.length;
    uniforms.uSpeed.value = hero.sample.speed / 3.6;
    accent.current.set(hero.color);
    uniforms.uAccent.value.lerp(accent.current, 0.08);
    setPaint(uniforms, runtime.state.camera === "cinema" ? "none" : runtime.state.paint);
    uniforms.uMap.value += (runtime.mapView - uniforms.uMap.value) * 0.12;
    // From the height the map is seen from there would be nothing but air.
    live.current.air.uHaze.value = live.current.haze * (1 - uniforms.uMap.value) ** 2;
  }, -1);

  const { materials } = world;
  const day = !world.floodlit;
  const strips: [BufferGeometry[], Material, { cast?: boolean; mirror?: boolean; order?: number }][] = [
    [[world.ground.geometry], materials.ground, {}],
    [world.verges, materials.verge, {}],
    [[world.surface], materials.road, {}],
    [world.slab, materials.slab, {}],
    [world.kerbs, materials.kerb, {}],
    [world.walls, materials.wall, { cast: true, mirror: true }],
    [world.fences, materials.fence, { order: 6 }],
  ];
  if (world.city) {
    strips.push(
      [[world.city.walls], materials.city, { cast: day && quality === "high", mirror: true }],
      [[world.city.roofs], materials.roof, {}],
    );
  }
  return (
    <>
      <mesh geometry={sky} material={materials.dome} renderOrder={-10} frustumCulled={false} layers-mask={REFLECTED_MASK} />
      <Sun runtime={runtime} world={world} high={quality === "high"} light={sun} />
      {strips.flatMap(([geometries, material, how], k) =>
        geometries.map((geometry, i) => (
          <mesh
            key={`${k}-${i}`}
            geometry={geometry}
            material={material}
            castShadow={how.cast ?? false}
            receiveShadow={material !== materials.fence}
            renderOrder={how.order ?? 0}
            layers-mask={how.mirror ? REFLECTED_MASK : 1}
          />
        )),
      )}
      {world.meshes.map((mesh) => (
        <primitive key={mesh.uuid} object={mesh} />
      ))}
      <Gantry runtime={runtime} world={world} />
    </>
  );
}

/**
 * The sun, or at night the floodlights as one light, with a shadow map that
 * goes round with the car. It also keeps the ten nearest lamps up to date.
 */
function Sun({ runtime, world, high, light }: {
  runtime: GhostRuntime; world: WorldData; high: boolean; light: React.RefObject<DirectionalLight | null>;
}) {
  const { scene } = useThree();
  const reach = high ? 58 : 34;
  const pixels = high ? 2048 : 1024;
  useEffect(() => {
    const lamp = light.current;
    if (!lamp) return;
    // The target has to be in the scene for its place to count.
    scene.add(lamp.target);
    return () => {
      scene.remove(lamp.target);
    };
  }, [scene, light]);
  const kit = useRef({
    dir: new Vector3(), right: new Vector3(), up: new Vector3(), at: new Vector3(),
    order: [] as { i: number; d: number }[],
  });
  const live = useRef(world);
  useEffect(() => {
    live.current = world;
    if (process.env.NODE_ENV !== "production") (window as unknown as { __world: unknown }).__world = world;
  }, [world]);

  useFrame(({ camera }) => {
    const lamp = light.current;
    if (!lamp) return;
    const { air, heads } = live.current;
    const { dir, right, up, at } = kit.current;
    if (kit.current.order.length !== heads.length) kit.current.order = heads.map((_, i) => ({ i, d: 0 }));
    const { order } = kit.current;
    const { frame } = runtime.hero;
    dir.copy(air.uSunDir.value).normalize();
    right.set(0, 1, 0).cross(dir).normalize();
    up.crossVectors(dir, right);
    // Centred ahead of the car as the camera sees it: that is where the ground is.
    const dx = frame.x - camera.position.x, dz = frame.z - camera.position.z;
    const far = Math.hypot(dx, dz) || 1;
    const lead = reach * 0.45 * Math.min(1, 12 / far);
    at.set(frame.x + (dx / far) * lead, frame.y, frame.z + (dz / far) * lead);
    // In whole pixels, or every edge crawls as the car moves.
    const step = (reach * 2) / pixels;
    const a = Math.round(at.dot(right) / step) * step, b = Math.round(at.dot(up) / step) * step, c = at.dot(dir);
    at.set(0, 0, 0).addScaledVector(right, a).addScaledVector(up, b).addScaledVector(dir, c);
    lamp.target.position.copy(at);
    lamp.target.updateMatrixWorld();
    lamp.position.copy(at).addScaledVector(dir, 260);
    lamp.updateMatrixWorld();

    if (!heads.length) return;
    for (const entry of order) entry.d = (heads[entry.i].x - frame.x) ** 2 + (heads[entry.i].z - frame.z) ** 2;
    order.sort((one, two) => one.d - two.d);
    const count = air.uLampCount.value;
    const edge = Math.sqrt(order[Math.min(count, order.length) - 1].d);
    for (let k = 0; k < Math.min(count, order.length); k += 1) {
      const head = heads[order[k].i];
      // The farthest counts for nothing, so swapping it for another is not seen.
      const weight = Math.min(1, Math.max(0, (edge - Math.sqrt(order[k].d)) / (edge * 0.25 + 1)));
      air.uLamps.value[k].set(head.x, head.y, head.z, weight);
    }
  }, -0.5);

  return (
    <directionalLight
      ref={light}
      castShadow
      layers-mask={REFLECTED_MASK}
      intensity={1}
      shadow-mapSize={[pixels, pixels]}
      shadow-camera-left={-reach}
      shadow-camera-right={reach}
      shadow-camera-top={reach}
      shadow-camera-bottom={-reach}
      shadow-camera-near={1}
      shadow-camera-far={520}
      shadow-bias={-0.0004}
      shadow-normalBias={0.035}
      shadow-radius={2.2}
    />
  );
}

/** The gantry over the line, with five lights that do what the real ones do. */
function Gantry({ runtime, world }: { runtime: GhostRuntime; world: WorldData }) {
  const lamps = useRef<InstancedMesh>(null);
  const parts = useMemo(() => {
    const { road } = runtime;
    const pose = road.pose(0, 0, emptyPose());
    const left = road.halfLeft[0] + 1.5;
    const right = road.halfRight[0] + 1.5;
    const height = 6.4;
    const wide = left + right;
    const mid = (right - left) / 2;
    const box = (w: number, h: number, d: number, x: number, y: number, z = 0) =>
      new BoxGeometry(w, h, d).translate(x, y, z);
    const lattice = Array.from({ length: Math.ceil(wide / 1.2) }, (_, i) =>
      new BoxGeometry(0.06, 1.55, 0.06).rotateZ(i % 2 ? 0.75 : -0.75).translate(-left + (i + 0.5) * (wide / Math.ceil(wide / 1.2)), height + 0.55, 0.42));
    const frame = mergeGeometries([
      box(0.4, height + 1.2, 0.8, -left, height / 2 + 0.6),
      box(0.4, height + 1.2, 0.8, right, height / 2 + 0.6),
      box(wide, 0.14, 0.14, mid, height + 1.1, 0.42), box(wide, 0.14, 0.14, mid, height, 0.42),
      box(wide, 0.14, 0.14, mid, height + 1.1, -0.42), box(wide, 0.14, 0.14, mid, height, -0.42),
      box(5.4, 1.5, 0.2, 0, height - 0.32, 0.52),
      ...lattice,
    ]);
    const sign = new PlaneGeometry(wide - 0.6, ((wide - 0.6) * 128) / 2048).translate(mid, height + 1.75, 0.5);
    // +X is to the right of travel, +Z back towards the cars coming at it.
    const matrix = new Matrix4().makeBasis(
      new Vector3(pose.rx, 0, pose.rz).normalize(),
      new Vector3(0, 1, 0),
      new Vector3(-pose.tx, 0, -pose.tz).normalize(),
    );
    matrix.setPosition(pose.x, pose.y, pose.z);
    return { frame, sign, matrix, height };
  }, [runtime]);
  const lamp = useMemo(() => new CylinderGeometry(0.27, 0.27, 0.16, 20).rotateX(Math.PI / 2), []);
  const glow = useMemo(() => new MeshBasicMaterial({ toneMapped: false }), []);
  useEffect(
    () => () => {
      parts.frame.dispose();
      parts.sign.dispose();
      lamp.dispose();
      glow.dispose();
    },
    [parts, lamp, glow],
  );
  useEffect(() => {
    const mesh: Mesh | null = lamps.current;
    if (!mesh || !lamps.current) return;
    const matrix = new Matrix4();
    for (let i = 0; i < 10; i += 1) {
      matrix.setPosition(((i % 5) - 2) * 0.95, parts.height + (i < 5 ? 0.02 : -0.62), 0.66);
      lamps.current.setMatrixAt(i, matrix);
    }
    lamps.current.instanceMatrix.needsUpdate = true;
  }, [parts]);
  const color = useRef(new Color());
  useFrame(() => {
    const mesh = lamps.current;
    if (!mesh) return;
    const lit = runtime.state.mode === "countdown" ? lightsLit(runtime.t) : 0;
    const go = runtime.state.mode === "drive" && runtime.t < 3;
    for (let i = 0; i < 10; i += 1) {
      const on = i % 5 < lit;
      if (go && i >= 5) color.current.setRGB(0.3, 14, 3);
      else if (on) color.current.setRGB(26, 0.5, 0.2);
      else color.current.setRGB(0.05, 0.008, 0.006);
      mesh.setColorAt(i, color.current);
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  });
  return (
    <group matrix={parts.matrix} matrixAutoUpdate={false}>
      <mesh geometry={parts.frame} material={world.materials.steel} castShadow receiveShadow layers-mask={REFLECTED_MASK} />
      <mesh geometry={parts.sign} material={world.materials.gantrySign} receiveShadow layers-mask={REFLECTED_MASK} />
      <instancedMesh ref={lamps} args={[lamp, glow, 10]} frustumCulled={false} layers-mask={REFLECTED_MASK} />
    </group>
  );
}
