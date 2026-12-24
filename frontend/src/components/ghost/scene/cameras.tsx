"use client";

import { useEffect, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { PerspectiveCamera, Vector3 } from "three";

import type { CameraId, GhostRuntime } from "../runtime";
import type { TvShot } from "./build";

type Shot = "trackside" | "chase" | "onboard" | "heli" | "low";

const PATTERN: Shot[] = [
  "trackside", "chase", "trackside", "onboard", "trackside", "heli", "trackside", "low",
];

const damp = (rate: number, dt: number) => 1 - Math.exp(-rate * dt);

export default function CameraRig({
  runtime,
  shots,
  reducedMotion,
}: {
  runtime: GhostRuntime;
  shots: TvShot[];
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
    let station = shots.findIndex((shot) => s >= shot.from && s < shot.to);
    if (station < 0) station = shots.length - 1;
    const tv = shots[station]?.camera ?? null;
    if (choice === "director") {
      if (runtime.state.mode === "intro" && reducedMotion) choice = "map";
      else choice = PATTERN[station % PATTERN.length];
    }
    // Winding through the lap, the TV cuts would strobe: follow from above.
    const rushing = runtime.rushing && (runtime.state.camera === "director" || choice === "heli");
    if (rushing) choice = "heli";
    // Where no trackside position has a clean view, go up and look down instead.
    if (choice === "trackside" && !tv) choice = "heli";
    const onRails = choice === "trackside";
    const shot = onRails ? `tv${station}` : choice;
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

    if (choice === "chase") {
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
      const swing = yaw + 0.7 + Math.sin(runtime.now * 0.13) * 0.5;
      const reach = 34;
      const height = 26 + drag.pitch * 40;
      eye.set(frame.x - Math.cos(swing) * reach, frame.y + height, frame.z - Math.sin(swing) * reach);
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
    const keep = cut || rushing ? 1 : damp(free ? 4 : onRails ? 9 : 60, dt);
    if (cut || onRails) r.eye.copy(eye);
    else r.eye.lerp(eye, choice === "chase" || choice === "low" || choice === "onboard" ? 1 : keep);
    r.target.lerp(target, cut ? 1 : choice === "chase" || choice === "low" || choice === "onboard" ? 1 : keep);
    r.fov += (fov - r.fov) * (cut ? 1 : damp(onRails ? 7 : 4, dt));

    // Never through the floor, whatever the ground is doing.
    if (choice === "heli" || choice === "chase") r.eye.y = Math.max(r.eye.y, frame.y + 0.9);

    cam.position.copy(r.eye);
    r.up.set(0, 1, 0);
    cam.up.copy(r.up);
    cam.lookAt(r.target);
    if (roll) cam.rotateZ(roll);
    if (Math.abs(cam.fov - r.fov) > 0.01) {
      cam.fov = r.fov;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
    runtime.setView(cam, {
      close: choice === "chase" || choice === "onboard" || choice === "low",
      cut,
      map: choice === "map",
      glass: choice === "onboard" ? 1 : choice === "chase" ? 0.45 : choice === "heli" ? 0.25 : 0.8,
    });
    if (process.env.NODE_ENV !== "production") {
      (window as unknown as { __cam: unknown }).__cam = { p: cam.position.toArray(), t: r.target.toArray(), fov: cam.fov, shot, station, n: shots.length };
    }
  }, -1);

  return null;
}
