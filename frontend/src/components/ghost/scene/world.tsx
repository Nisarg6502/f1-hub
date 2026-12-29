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
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  SphereGeometry,
  Vector3,
  type DirectionalLight,
  type Material,
  type Object3D,
  type Scene,
  type WebGLRenderer,
} from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

import { lookFor, type WeatherChoice } from "@/lib/ghost/conditions";
import { emptyPose, STREET_CIRCUITS } from "@/lib/ghost/road";
import { lightsLit, type GhostRuntime } from "../runtime";
import type { GhostArt, GhostWorld } from "../scenery";
import { applyLook, backdropMaterial, createAirUniforms, disposeAll, Sky } from "./air";
import {
  buildBarriers,
  buildCushions,
  buildFences,
  buildKerbs,
  buildSlabSides,
  buildSurface,
  clearTrees,
  clearOf,
  fenceAlong,
  mulberry32,
  outlines,
  pitSide,
  placeBoards,
  placeLights,
  placePits,
  planShots,
  raiseBarriers,
  plantTrees,
  RoadField,
  seedOf,
  Skyline,
} from "./build";
import { buildCountry, buildSkirts, buildVerges, buildWater, Ground, LandMap } from "./ground";
import {
  createWorldUniforms,
  crowdMaterial,
  cushionMaterial,
  fenceMaterial,
  kerbMaterial,
  lampMaterial,
  plainMaterial,
  roadMaterial,
  setPaint,
  signMaterial,
  wallMaterial,
} from "./materials";
import { moorBoats, parkCars, placePanels, placeScreens, Scoreboard } from "./clutter";
import { buildCrossovers, findCrossovers, overAir } from "./crossover";
import { planFlight } from "./flight";
import { REFLECTED_MASK } from "./mirror";
import { moodFor } from "./moods";
import { buildBridges, buildRails, buildTunnels, buildWheels, coverAt, tunnelsOf } from "./overhead";
import { MAST_HEAD, mastGeometry, pitGeometry } from "./props";
import { createSkins, sheetOf } from "./skins";
import { buildStands, footprint, mappedStands, raiseStands, standBlocks } from "./stands";
import {
  bitMaterial, roofMaterial, screenMaterial, sphereMaterial, standMaterial, townMaterial, trimMaterial,
} from "./structures";
import { bankMaterial, countryMaterial, groundMaterial, landUniforms, poolMaterial, vergeMaterial, waterMaterial } from "./surfaces";
import { crowdTexture, distanceTexture, gantryTexture, gritTexture, hoardingTexture } from "./textures";
import { buildTown } from "./town";
import { cardFor, STATURE, treeMaterials } from "./trees";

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

/** Colours grandstand seats come in, two or three to a circuit. */
const SEATS = [["#1f3f8f", "#c9ccd2"], ["#b32026", "#c9ccd2"], ["#2a5fa8", "#d2a12b"], ["#4b5058", "#a2a7ad"], ["#0f6b63", "#d0d3d4"]] as const;

/** Everything that does not move, built once per circuit. */
function buildWorld(gl: WebGLRenderer, runtime: GhostRuntime, around: GhostWorld | null, art: GhostArt | null, quality: Quality) {
  const { road, ideal, payload } = runtime;
  const id = payload.circuitId;
  const street = STREET_CIRCUITS.has(id);
  const mood = moodFor(id);
  const seed = seedOf(id);
  const random = mulberry32(seed);
  const high = quality === "high";
  // Only a track that was lit for qualifying has lights to switch on.
  const floodlit = runtime.conditions.sun.elevation < 2;
  const map = around?.map ?? null;

  const air = createAirUniforms();
  air.uLampCount.value = !floodlit ? 0 : high ? 10 : 5;
  const skins = createSkins(gl, art);
  const uniforms = createWorldUniforms(air, skins, road.length, runtime.pole.color, new Matrix4());
  uniforms.uBrakeRate.value = 30 * Math.sqrt(runtime.spec.grip);
  const sky = new Sky(gl, air, seed, high ? 4096 : 2048, map === null);

  const textures = {
    grit: gritTexture(512),
    boards: hoardingTexture(
      ["Apex", "Ghost Laps", payload.raceName, "Apex", payload.locality, "Race the ghost", `Apex ${payload.season}`, payload.circuitName],
      "#ff7a2f",
    ),
    people: crowdTexture(),
    gantry: gantryTexture(payload.raceName, "#ff7a2f"),
    distance: distanceTexture(),
  };
  uniforms.uGrit.value = textures.grit;
  tunnelsOf(map).slice(0, 2).forEach(({ from, to }, i) => uniforms.uTunnels.value[i].set(from, to));
  const pictures = {
    landA: around && sheetOf(gl, around.land[0], false),
    landB: around && sheetOf(gl, around.land[1], false),
    trees: art && sheetOf(gl, art.trees.colour, true),
    leaves: art && sheetOf(gl, art.trees.slope, false),
  };
  const land = landUniforms(mood.land, map, pictures.landA, pictures.landB);

  const field = new RoadField(road);
  const ground = new Ground(road, field, map);
  const what = around && new LandMap(around);
  const tunnels = tunnelsOf(map);

  const town = map && buildTown(map, ground, {
    southern: mood.southern, downtown: mood.downtown, fronts: mood.fronts,
    away: high ? (x, z) => Math.max(0, field.near(x, z).beyond) : undefined,
  });
  const sphere = map?.marks.find((mark) => mark.kind === "sphere") ?? null;
  const houses = outlines(town?.blocks.map((block) => block.ring) ?? []);
  const pole = runtime.pole.player;

  const known = map ? mappedStands(map, field) : [];
  const stands = known.length >= 3 && (!street || map?.placed) ? known
    : [...known, ...raiseStands(road, field, pole, pitSide(road), what, houses).filter(({ front: [, , p] }) =>
      !p || known.every(({ front }) => front.every((q) => Math.hypot(q.x - p.x, q.z - p.z) > 45)))];
  const prints = stands.map((stand) => footprint(stand));
  // Nobody plants a tree in front of a grandstand.
  const inView = outlines(stands.map((stand) => footprint(stand, 45)));
  const seated = outlines(prints);
  const taken = (x: number, z: number) => houses(x, z) || seated(x, z);
  const hasPits = town?.blocks.some(({ style, ring }) => style === "pit" && field.near(ring[0], ring[1]).beyond < 60);
  const pits = hasPits ? [] : placePits(road, field, ground, taken);

  const surface = buildSurface(road, ideal, pole);
  const kerbs = buildKerbs(road, street);
  const verges = buildVerges(road);
  const crossovers = findCrossovers(road, field);
  const skirts = buildSkirts(road, ground, (i, side) => overAir(crossovers, road.count, i, side));
  const { faces: walls, tops } = buildBarriers(road, field);
  const cushions = buildCushions(road, field, pole);
  const slab = buildSlabSides(road);
  const fenced = fenceAlong(road, field, street ? null : stands);
  const fences = buildFences(road, field, fenced);
  const masts = floodlit ? placeLights(road, field, ground) : [];

  const planted = plantTrees(road, field, ground, what, map?.trees_dm ?? [], (x, z) => taken(x, z) || inView(x, z), {
    limit: Math.round((high ? 7000 : 1600) * Math.max(0.6, mood.wooded)),
    density: street ? Math.min(0.3, mood.wooded) : mood.wooded,
    seed,
  });

  // What a trackside camera could have in its way.
  const skyline = new Skyline(ground, road);
  town?.blocks.forEach(({ ring, top }) => skyline.addRing(ring, top));
  stands.forEach((stand) => standBlocks(stand, ground).forEach(({ ring, top }) => skyline.addRing(ring, top)));
  pits.forEach(({ matrix: { elements: at } }) => skyline.addDisc(at[12], at[14], 16, at[13] + 14));
  const flight = planFlight(road, skyline, pole, tunnels);
  for (let i = 0; i < planted.length; i += 5) {
    skyline.addDisc(planted[i], planted[i + 2], planted[i + 3] * 1.2, planted[i + 1] + planted[i + 4]);
  }
  raiseBarriers(skyline, road, field, fenced);
  const shots = planShots(road, field, skyline, pole, masts, tunnels, flight);
  const trees = clearTrees(planted, shots);
  const boards = clearOf(placeBoards(road, field, pole), shots, 30);

  const water = map && buildWater(map, ground);
  const country = map && buildCountry(map, ground);
  const crowd = buildStands(stands, ground, random);
  const bridges = map && buildBridges(map, road, ground, crossovers);
  const crossover = buildCrossovers(crossovers, road, ground);
  const rails = map && high && buildRails(map, ground);
  const wheels = map && buildWheels(map, ground);
  const covered = buildTunnels(tunnels, road);
  const panels = placePanels(road, field);
  const screens = placeScreens(road, field, ground, stands, taken);
  const board = new Scoreboard(runtime, screens.at);
  const parked = map && parkCars(map, ground, high ? 1500 : 250);
  const boats = map && moorBoats(map);

  const wood = pictures.trees && pictures.leaves ? treeMaterials(uniforms, pictures.trees, pictures.leaves) : null;
  const seats = SEATS[seed % SEATS.length];
  const materials = {
    dome: backdropMaterial(sky, uniforms.uMap),
    ground: groundMaterial(uniforms, land, ground.high - ground.low),
    road: roadMaterial(uniforms),
    kerb: kerbMaterial(uniforms, mood.kerbs),
    verge: vergeMaterial(uniforms, land, { street, paint: mood.paint }),
    wall: wallMaterial(uniforms, textures.boards, street),
    coping: plainMaterial(uniforms, "#a19d94", 0.9),
    cushion: cushionMaterial(uniforms),
    fence: fenceMaterial(uniforms),
    slab: plainMaterial(uniforms, "#8d8a83", 0.92),
    steel: plainMaterial(uniforms, "#767c82", 0.45, 0.6),
    stand: standMaterial(uniforms, seats),
    white: plainMaterial(uniforms, "#d5d5d2", 0.5),
    glass: plainMaterial(uniforms, "#0d1114", 0.06, 0.4),
    lamp: lampMaterial(uniforms, 95, "uLampsOn"),
    standLight: lampMaterial(uniforms, 16, "uLit"),
    crowd: crowdMaterial(uniforms, textures.people),
    town: townMaterial(uniforms, sky.backdrop.texture, textures.boards, mood),
    roof: roofMaterial(uniforms),
    bit: bitMaterial(uniforms, textures.boards, false),
    tunnel: bitMaterial(uniforms, textures.boards, true),
    parked: trimMaterial(uniforms, false),
    boats: trimMaterial(uniforms, true),
    screen: screenMaterial(uniforms, board.texture),
    water: waterMaterial(uniforms, mood.water),
    pool: poolMaterial(uniforms),
    bank: bankMaterial(uniforms, street ? "stone" : "earth", land),
    skirt: bankMaterial(uniforms, street ? "stone" : "grass", land),
    country: countryMaterial(uniforms, land, mood),
    board: signMaterial(uniforms, textures.distance, 0.25),
    gantrySign: signMaterial(uniforms, textures.gantry, 0.9),
    ...(sphere ? { sphere: sphereMaterial(uniforms) } : {}),
    ...(wood ? { tree: wood.material, treeShadow: wood.shadow } : {}),
  };
  if (high) {
    if (wood) wood.material.alphaToCoverage = true;
    materials.crowd.alphaToCoverage = true;
    materials.bit.alphaToCoverage = true;
  }

  /** Things that stand still and are drawn whole. */
  const still: Mesh[] = [];
  const add = (geometry: BufferGeometry | null | undefined, material: Material, how: Parameters<typeof placed>[1]) => {
    if (!geometry || !geometry.getAttribute("position").count) return;
    const mesh = new Mesh(geometry, material);
    mesh.matrixAutoUpdate = false;
    still.push(placed(mesh, how));
  };
  const day = !floodlit;
  add(town?.walls, materials.town, { cast: day && high, catch: true, mirror: true });
  add(town?.roofs, materials.roof, { cast: day && high, catch: true });
  add(crowd.frame, materials.stand, { cast: true, catch: true, mirror: true });
  add(crowd.people, materials.crowd, { catch: true, mirror: true });
  add(crowd.lights, materials.standLight, { mirror: true });
  add(water?.surface, materials.water, { catch: true });
  add(water?.pools, materials.pool, { catch: true });
  add(water?.banks, materials.bank, { catch: true });
  add(country, materials.country, {});
  if (!crossover.empty) add(crossover.build(), materials.bit, { cast: true, catch: true, mirror: true });
  if (bridges && !bridges.empty) add(bridges.build(), materials.bit, { cast: true, catch: true, mirror: true });
  if (rails && !rails.empty) add(rails.build(), materials.bit, { catch: true });
  if (wheels && !wheels.frame.empty) {
    add(wheels.frame.build(), materials.bit, { catch: false, mirror: true });
    add(wheels.lamps.build(), materials.bit, { mirror: true });
  }
  if (!covered.shell.empty) {
    add(covered.shell.build(), materials.tunnel, { cast: true, catch: true, mirror: true });
    add(covered.lamps.build(), materials.tunnel, { mirror: true });
  }
  add(panels.build(), materials.bit, { catch: true, mirror: true });
  if (!screens.faces.empty) {
    add(screens.frames.build(), materials.bit, { cast: true, catch: true, mirror: true });
    add(screens.faces.build(), materials.screen, { mirror: true });
  }
  if (sphere && materials.sphere) {
    const x = sphere.p[0] / 10, z = -sphere.p[1] / 10, radius = Math.max(40, sphere.size / 2);
    add(new SphereGeometry(radius, 72, 48).translate(x, ground.heightAt(x, z) + Math.max(sphere.h, radius * 1.4) - radius, z), materials.sphere, { mirror: true });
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
  if (pits.length) {
    const pit = pitGeometry();
    const garages = pits.map((stand) => stand.matrix);
    meshes.push(
      placed(instanced(pit.pale, materials.white, garages), { cast: true, catch: true, mirror: true }),
      placed(instanced(pit.base, materials.slab, garages), { catch: true }),
      placed(instanced(pit.glass, materials.glass, garages), { mirror: true }),
      placed(instanced(pit.lights, materials.standLight, garages), { mirror: true }),
    );
  }

  if (parked) meshes.push(placed(instanced(parked.geometry, materials.parked, parked.at), { catch: true }));
  if (boats) meshes.push(placed(instanced(boats.geometry, materials.boats, boats.at), { catch: true }));

  // Boards share one texture, so each distance is its own small mesh.
  [150, 100, 50].forEach((metres, i) => {
    const face = new BoxGeometry(0.95, 0.95, 0.06);
    const uv = face.getAttribute("uv") as BufferAttribute;
    for (let k = 0; k < uv.count; k += 1) uv.setX(k, (uv.getX(k) + i) / 3);
    face.translate(0, 1.5, 0);
    const at = boards.filter((b) => b.metres === metres).map((b) => b.matrix);
    meshes.push(placed(instanced(face, materials.board, at), { cast: true, catch: true, mirror: true }));
  });

  if (wood) {
    const kinds: number[] = [];
    const matrices: Matrix4[] = [];
    for (let i = 0; i < trees.length / 5; i += 1) {
      const [x, y, z, , h] = trees.subarray(i * 5, i * 5 + 5);
      const roll = (i * 0.61803) % 1, tone = (i * 0.7548) % 1, other = (i * 0.5698) % 1;
      const kind = mood.trees[Math.floor(roll * mood.trees.length)];
      const card = cardFor(kind, other, h * STATURE[kind]);
      kinds.push(card.cell, tone);
      matrices.push(new Matrix4().makeScale(card.wide, card.tall, card.wide).setPosition(x, y, z));
      // Woods have an edge to them, not a row of bare trunks.
      if (kind === "palm" || tone > 0.55) continue;
      const turn = tone * 40;
      const bx = x + Math.cos(turn) * 3.2, bz = z + Math.sin(turn) * 3.2;
      const bush = cardFor("bush", roll, 1.7 + 2.4 * roll);
      kinds.push(bush.cell, other);
      matrices.push(new Matrix4().makeScale(bush.wide, bush.tall, bush.wide).setPosition(bx, ground.heightAt(bx, bz) - 0.4, bz));
    }
    const card = new PlaneGeometry(1, 1).translate(0, 0.5, 0);
    card.setAttribute("aTree", new InstancedBufferAttribute(new Float32Array(kinds), 2));
    const forest = placed(instanced(card, wood.material, matrices), { cast: high, mirror: true });
    forest.customDepthMaterial = wood.shadow;
    meshes.push(forest);
  }

  const heads = masts.map((mast) => new Vector3(...MAST_HEAD).applyMatrix4(mast.matrix));

  return {
    air, uniforms, sky, ground, shots, flight, surface, kerbs, verges, skirts, walls, tops, cushions, fences, slab, materials, meshes, still, textures,
    heads, floodlit, high, tunnels, board, haze: 0,
    dispose() {
      [surface, ...kerbs, ...verges, ...skirts, ...walls, ...tops, ...cushions, ...fences, ...slab, ground.geometry].forEach((geometry) => geometry.dispose());
      still.forEach((mesh) => mesh.geometry.dispose());
      meshes.forEach((mesh) => {
        mesh.geometry.dispose();
        mesh.dispose();
      });
      Object.values(textures).forEach((texture) => texture.dispose());
      Object.values(pictures).forEach((texture) => texture?.dispose());
      board.texture.dispose();
      disposeAll(Object.values(materials));
      skins.dispose();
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
  // Floodlit rubber shines like a street after dark; low sun finds it too.
  uniforms.uSheen.value = look.wet ? 0 : world.floodlit ? 0.42 : 0;
  scene.environment = world.sky.paint();
  gl.toneMappingExposure = look.exposure;
  // On a clear day about a fifth of the light comes from the sky, not the sun:
  // what is in shadow is blue and dim, never black.
  scene.environmentIntensity = 1 + 0.85 * look.day * (1 - look.wet);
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
  around,
  art,
  quality,
  onReady,
}: {
  runtime: GhostRuntime;
  around: GhostWorld | null;
  art: GhostArt | null;
  quality: Quality;
  onReady: (world: WorldData) => void;
}) {
  const { gl, scene } = useThree();
  const world = useMemo(() => buildWorld(gl, runtime, around, art, quality), [gl, runtime, around, art, quality]);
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
    const at = ((hero.sample.s % runtime.road.length) + runtime.road.length) % runtime.road.length;
    runtime.goUnder(runtime.mapView > 0 ? 0 : coverAt(live.current.tunnels, at));
    uniforms.uTime.value = runtime.clock + 100;
    uniforms.uHero.value = at;
    uniforms.uSpeed.value = hero.sample.speed / 3.6;
    accent.current.set(hero.color);
    uniforms.uAccent.value.lerp(accent.current, 0.08);
    setPaint(uniforms, runtime.state.camera === "cinema" ? "none" : runtime.state.paint);
    uniforms.uMap.value += (runtime.mapView - uniforms.uMap.value) * 0.12;
    live.current.board.update();
    // From the height the map is seen from there would be nothing but air.
    live.current.air.uHaze.value = live.current.haze * (1 - uniforms.uMap.value) ** 2;
  }, -1);

  const { materials } = world;
  const strips: [BufferGeometry[], Material, { cast?: boolean; mirror?: boolean; order?: number }][] = [
    [[world.ground.geometry], materials.ground, {}],
    [world.verges, materials.verge, {}],
    [world.skirts, materials.skirt, {}],
    [[world.surface], materials.road, {}],
    [world.slab, materials.slab, {}],
    [world.kerbs, materials.kerb, {}],
    [world.walls, materials.wall, { cast: true, mirror: true }],
    [world.tops, materials.coping, {}],
    [world.cushions, materials.cushion, { cast: true, mirror: true }],
    [world.fences, materials.fence, { order: 6 }],
  ];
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
      {[...world.still, ...world.meshes].map((mesh) => (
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
    // One each way, or whoever looks back at it reads it backwards. Far enough
    // apart that from the end of the straight it is still clear which is in front.
    const board = () => new PlaneGeometry(wide - 0.6, ((wide - 0.6) * 128) / 2048);
    const sign = mergeGeometries([board().translate(mid, height + 1.75, 0.5), board().rotateY(Math.PI).translate(mid, height + 1.75, 0.2)]);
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
