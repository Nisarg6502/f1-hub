"use client";

import { useEffect, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { PerspectiveCamera, Vector3 } from "three";

import { cutAt, editLap, keyAt, passing, RECIPES, type Cut } from "@/lib/ghost/cinema";
import { emptyPose } from "@/lib/ghost/road";
import { RUN_IN, type CameraId, type GhostRuntime } from "../runtime";
import type { TvShot } from "./build";
import { flightAt, isUnder, perchOffset, type Flight } from "./flight";

type Shot = "trackside" | "chase" | "onboard" | "heli" | "low";

const PATTERN: Shot[] = [
  "trackside", "chase", "trackside", "onboard", "trackside", "heli", "trackside", "low",
];

const damp = (rate: number, dt: number) => 1 - Math.exp(-rate * dt);

/** Which of the trackside cameras covers this part of the lap. */
function stationAt(shots: readonly TvShot[], s: number): number {
  const at = shots.findIndex((shot) => s >= shot.from && s < shot.to);
  return at < 0 ? shots.length - 1 : at;
}

/** The film of the car in focus, against whoever else is on track. */
function editFor(runtime: GhostRuntime, shots: readonly TvShot[]): Cut[] {
  const { road, hero } = runtime;
  const { player } = hero;
  const rivals = runtime.onTrack().filter((actor) => actor !== hero);
  const wrap = (s: number) => ((s % road.length) + road.length) % road.length;
  return editLap(-RUN_IN, runtime.end, player.seconds, (t) => {
    const s = player.distanceAt(t), lat = player.lateralAt(t);
    let behind = Infinity, ahead = Infinity;
    for (const { player: other } of rivals) {
      const away = other.distanceAt(t) - s;
      if (away >= 0) ahead = Math.min(ahead, away);
      else behind = Math.min(behind, -away);
    }
    // It has to be looking at the car for the whole shot, not half of it.
    const station = stationAt(shots, wrap(s));
    const steady = shots[station]?.camera && stationAt(shots, wrap(player.distanceAt(t + 1.4))) === station;
    return {
      speed: player.speedAt(t),
      bend: road.curvatureAt(s),
      left: road.edgeAt(s, -1) + road.wallAt(s, -1) + lat,
      right: road.edgeAt(s, 1) + road.wallAt(s, 1) - lat,
      behind, ahead,
      station: steady ? station : -1,
    };
  });
}

export default function CameraRig({
  runtime,
  shots,
  flight,
  reducedMotion,
}: {
  runtime: GhostRuntime;
  shots: TvShot[];
  flight: Flight;
  reducedMotion: boolean;
}) {
  const { gl, size } = useThree();
  const { road } = runtime;
  const look = useRef({ yaw: 0, pitch: 0, zoom: 1, dragging: false, x: 0, y: 0 });
  useEffect(() => {
    const el = gl.domElement;
    const state = look.current;
    const down = (event: PointerEvent) => {
      if (runtime.driving) return;
      state.dragging = true;
      state.x = event.clientX;
      state.y = event.clientY;
      el.setPointerCapture(event.pointerId);
    };
    const move = (event: PointerEvent) => {
      if (!state.dragging) return;
      state.yaw -= (event.clientX - state.x) * 0.006;
      state.pitch = Math.max(-0.5, Math.min(1.1, state.pitch + (event.clientY - state.y) * 0.004));
      state.x = event.clientX;
      state.y = event.clientY;
    };
    const up = () => {
      state.dragging = false;
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
  }, [gl, runtime]);

  const rig = useRef({
    eye: new Vector3(),
    target: new Vector3(),
    wantEye: new Vector3(),
    wantTarget: new Vector3(),
    forward: new Vector3(1, 0, 0),
    up: new Vector3(0, 1, 0),
    fov: 50,
    cut: -1,
    shot: "" as string,
    station: -1,
  });
  const film = useRef({ of: "", cuts: [] as Cut[], place: emptyPose() });
  const perch = useRef({ turn: 0, tilt: 0, sway: 0, offset: { x: 0, y: 0, z: 0 } });

  useFrame(({ camera }, delta) => {
    const cam = camera as PerspectiveCamera;
    const r = rig.current;
    const dt = Math.min(0.05, delta);
    const { hero } = runtime;
    const { frame, sample } = hero;
    const speed = sample.speed;
    const drag = look.current;
    if (!drag.dragging) {
      // Let go and the view eases back to where the director wants it.
      const back = damp(runtime.state.playing ? 1.6 : 0, dt);
      drag.yaw -= drag.yaw * back;
      drag.pitch -= drag.pitch * back;
    }

    let choice: CameraId | Shot = runtime.state.camera;
    const s = ((sample.s % road.length) + road.length) % road.length;
    let station = stationAt(shots, s);
    let clip: Cut | null = null;
    let take = -1;
    if (choice === "cinema") {
      const of = [hero.id, hero.player.seconds, ...runtime.state.visible].join();
      if (film.current.of !== of) film.current = { ...film.current, of, cuts: editFor(runtime, shots) };
      take = cutAt(film.current.cuts, runtime.clock);
      clip = film.current.cuts[take];
      // Hold one station for the length of the shot, even if the next is due.
      if (clip.shot === "long") station = stationAt(shots, ((hero.player.distanceAt(clip.from + 0.7) % road.length) + road.length) % road.length);
    }
    const tv = shots[station]?.camera ?? null;
    if (choice === "director") {
      if (runtime.state.mode === "intro" && reducedMotion) choice = "map";
      else choice = PATTERN[station % PATTERN.length];
    }
    // Winding through the lap, the TV cuts would strobe: follow from above.
    const rushing = runtime.rushing && (runtime.state.camera === "director" || choice === "cinema" || choice === "heli");
    if (rushing) {
      choice = "heli";
      clip = null;
    }
    const recipe = clip ? RECIPES[clip.shot] : null;
    if (clip?.shot === "long") choice = "trackside";
    // Where no trackside position has a clean view, go up and look down instead,
    // and where there is no seeing it from up there either, go with it.
    if (choice === "trackside" && !tv) choice = "heli";
    if (choice === "heli" && !rushing) {
      const lost = runtime.state.camera === "director" ? !shots[station].fromAbove : isUnder(flight.under, road, s);
      if (lost) choice = "chase";
    }
    const onRails = choice === "trackside";
    const shot = clip ? `film${take}` : onRails ? `tv${station}` : choice;
    const cut = r.shot !== shot || r.cut !== runtime.cut;
    r.shot = shot;
    r.cut = runtime.cut;

    // The car's heading, eased: the lag is what makes a corner feel like one.
    const f = r.forward;
    const ease = cut ? 1 : rushing ? 0 : damp(choice === "chase" || choice === "low" ? 6.5 : 14, dt);
    f.x += (frame.fx - f.x) * ease;
    f.y += (frame.fy - f.y) * ease * 0.6;
    f.z += (frame.fz - f.z) * ease;
    if (cut) f.set(frame.fx, frame.fy, frame.fz);
    f.normalize();

    const yaw = Math.atan2(f.z, f.x) + drag.yaw;
    const cx = Math.cos(yaw), cz = Math.sin(yaw);
    const { wantEye: eye, wantTarget: target } = r;
    let fov = 50;
    let roll = 0;
    const rush = Math.max(0, Math.min(1, (speed - 90) / 230));

    r.up.set(0, 1, 0);
    if (choice === "cinema" && clip && recipe) {
      const key = keyAt(clip, runtime.clock);
      const { place } = film.current;
      /** Somewhere on or beside the road, but never through the barrier. */
      const beside = (along: number, lat: number, up: number) => {
        const kept = Math.max(
          0.55 - road.edgeAt(along, -1) - road.wallAt(along, -1),
          Math.min(road.edgeAt(along, 1) + road.wallAt(along, 1) - 0.55, lat),
        );
        road.pose(along, kept, place);
        eye.set(place.x, place.y + up, place.z);
      };
      const [ahead, across, up] = key.eye;
      // The car's own axes: forward, and to its right.
      const px = frame.fy * frame.uz - frame.fz * frame.uy, py = frame.fz * frame.ux - frame.fx * frame.uz, pz = frame.fx * frame.uy - frame.fy * frame.ux;
      const out = across * clip.side;
      if (recipe.stands) {
        const at = hero.player.distanceAt(passing(clip));
        const edge = road.edgeAt(at, clip.side);
        const line = hero.player.lateralAt(passing(clip)) * clip.side;
        // On the edge of the road, or a little nearer if the car is a long way over.
        beside(at, clip.side * (Math.min(edge, line + 5.5) + across), up);
      } else if (recipe.onRoad) {
        beside(sample.s + ahead, sample.lat + out, up);
      } else {
        eye.set(
          frame.x + frame.fx * ahead + px * out + frame.ux * up,
          frame.y + frame.fy * ahead + py * out + frame.uy * up,
          frame.z + frame.fz * ahead + pz * out + frame.uz * up,
        );
      }
      const [to, over, high] = key.look;
      const beyond = over * clip.side;
      target.set(
        frame.x + frame.fx * to + px * beyond + frame.ux * high,
        frame.y + frame.fy * to + py * beyond + frame.uy * high,
        frame.z + frame.fz * to + pz * beyond + frame.uz * high,
      );
      if (clip.shot === "drone") {
        // Looking straight down, "up" is a compass bearing. Let it drift round.
        const turn = Math.atan2(frame.fz, frame.fx) + clip.side * (0.5 + 0.5 * (runtime.clock - clip.from) / (clip.to - clip.from));
        r.up.set(Math.cos(turn), 0, Math.sin(turn));
      }
      if (recipe.fixed) roll = frame.roll;
      if (!reducedMotion && clip.shot !== "drone") {
        // Somebody, or something, is holding it.
        const t = runtime.clock * 60, by = (recipe.fixed ? 0.010 : recipe.stands ? 0.004 : 0.007) * (0.3 + rush);
        target.x += Math.sin(t * 0.31) * by * 2;
        target.y += (Math.sin(t * 0.83) + Math.sin(t * 0.47 + 1)) * by * 2;
        target.z += Math.sin(t * 0.39 + 2) * by * 2;
      }
      fov = key.fov;
    } else if (choice === "chase") {
      const back = 6.4 + rush * 1.1;
      const height = 2.0 + drag.pitch * 7;
      eye.set(frame.x - cx * back, frame.y - f.y * back + height, frame.z - cz * back);
      target.set(frame.x + cx * 7, frame.y + f.y * 7 + 0.75, frame.z + cz * 7);
      fov = 52 + rush * 18;
      roll = -frame.steer * 0.05;
    } else if (choice === "low") {
      eye.set(frame.x + cx * 7.5 - cz * 2.4, frame.y + 0.55, frame.z + cz * 7.5 + cx * 2.4);
      target.set(frame.x, frame.y + 0.55, frame.z);
      fov = 46;
    } else if (choice === "onboard") {
      const shake = reducedMotion ? 0 : rush * 0.007;
      const t = runtime.clock * 60;
      const bx = frame.ux, by = frame.uy, bz = frame.uz;
      const h = 1.09 + Math.sin(t * 0.9) * shake;
      const back = 0.3;
      eye.set(
        frame.x + bx * h - frame.fx * back,
        frame.y + by * h - frame.fy * back + Math.sin(t * 1.7) * shake * 0.6,
        frame.z + bz * h - frame.fz * back,
      );
      const lookYaw = Math.atan2(frame.fz, frame.fx) + frame.steer * 0.35 + drag.yaw;
      target.set(
        eye.x + Math.cos(lookYaw) * 20,
        eye.y + frame.fy * 20 - 3.4 - drag.pitch * 12,
        eye.z + Math.sin(lookYaw) * 20,
      );
      fov = 66 + rush * 12;
      roll = frame.roll * 1.2;
    } else if (choice === "heli") {
      const { offset } = perch.current;
      // Its route goes with the heading: held while winding, or a whole lap of
      // working round buildings would go by in a second or two.
      flightAt(flight, road, s, perch.current, ease);
      perchOffset(yaw + perch.current.turn + Math.sin(runtime.now * 0.13) * perch.current.sway, perch.current.tilt, offset);
      eye.set(frame.x + offset.x, frame.y + offset.y + drag.pitch * 40, frame.z + offset.z);
      target.set(frame.x + cx * 9, frame.y, frame.z + cz * 9);
      fov = 42;
    } else if (choice === "map") {
      const midX = (road.min.x + road.max.x) / 2;
      const midZ = (road.min.z + road.max.z) / 2;
      const swing = 1.9 + drag.yaw + (reducedMotion ? 0 : runtime.now * 0.02);
      const tilt = Math.max(0.35, Math.min(1.5, 0.92 + drag.pitch));
      const reach = Math.max(road.max.x - road.min.x, road.max.z - road.min.z) * 0.98;
      eye.set(
        midX + Math.cos(swing) * Math.cos(tilt) * reach,
        road.max.y + Math.sin(tilt) * reach,
        midZ + Math.sin(swing) * Math.cos(tilt) * reach,
      );
      target.set(midX, (road.min.y + road.max.y) / 2, midZ);
      fov = 46;
    } else {
      if (tv) {
        eye.set(tv.x, tv.y, tv.z);
        // Aim a touch ahead, the way an operator leads the car.
        target.set(frame.x + frame.fx * 1.5, frame.y + 0.6, frame.z + frame.fz * 1.5);
        const distance = eye.distanceTo(target);
        // Hold the car at about the same size, up to the reach of the lens.
        fov = Math.max(7, Math.min(52, (2 * Math.atan(5.6 / distance) * 180) / Math.PI));
      }
    }

    // Portrait: vertical FOV has to open up or the sides of the shot vanish.
    const aspect = size.width / Math.max(1, size.height);
    if (aspect < 1.15) {
      const half = Math.tan((fov * Math.PI) / 360) * (1.15 / Math.max(aspect, 0.42)) ** 0.62;
      fov = Math.min(98, (Math.atan(half) * 360) / Math.PI);
    }

    const free = choice === "map";
    const locked = choice === "chase" || choice === "low" || choice === "onboard" || choice === "cinema";
    const keep = cut || rushing ? 1 : damp(free ? 4 : onRails ? 9 : 60, dt);
    if (cut || onRails) r.eye.copy(eye);
    else r.eye.lerp(eye, locked ? 1 : keep);
    r.target.lerp(target, cut || locked ? 1 : keep);
    r.fov += (fov - r.fov) * (cut || choice === "cinema" ? 1 : damp(onRails ? 7 : 4, dt));

    // Never through the floor, whatever the ground is doing.
    if (choice === "heli" || choice === "chase") r.eye.y = Math.max(r.eye.y, frame.y + 0.9);

    if (process.env.NODE_ENV !== "production") {
      // For looking a car over while its livery is being painted: set __walk to
      // where to stand and look, each as metres ahead, up and to its left.
      const walk = (window as unknown as { __walk?: number[] }).__walk;
      if (walk) {
        const [ahead, up, left, toAhead, toUp, toLeft, fov] = walk;
        const place = (out: Vector3, a: number, u: number, l: number) =>
          out.set(frame.x + frame.fx * a + frame.fz * l, frame.y + u + frame.fy * a, frame.z + frame.fz * a - frame.fx * l);
        place(r.eye, ahead, up, left);
        place(r.target, toAhead, toUp, toLeft);
        r.up.set(0, 1, 0);
        r.fov = fov;
      }
    }
    cam.position.copy(r.eye);
    cam.up.copy(r.up);
    cam.lookAt(r.target);
    if (roll) cam.rotateZ(roll);
    if (Math.abs(cam.fov - r.fov) > 0.01) {
      cam.fov = r.fov;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
    runtime.setView(cam, {
      close: choice === "chase" || choice === "onboard" || choice === "low" || Boolean(recipe && !recipe.stands && clip?.shot !== "long"),
      cut,
      map: choice === "map",
      // Only a lens out in the rain gets wet. The ones beside the road have hoods.
      glass: recipe ? recipe.glass : choice === "onboard" ? 1 : 0,
      soft: recipe && choice === "cinema" ? recipe.soft : null,
      // Right behind the car you would see nothing but its water.
      clear: recipe ? recipe.clear : choice === "chase" || choice === "onboard" ? 1 : 0,
      pace: recipe?.pace ?? 1,
    });
    if (process.env.NODE_ENV !== "production") {
      (window as unknown as { __cam: unknown }).__cam = { p: cam.position.toArray(), t: r.target.toArray(), fov: cam.fov, shot, station, n: shots.length, cuts: film.current.cuts };
    }
  }, -1);

  return null;
}
