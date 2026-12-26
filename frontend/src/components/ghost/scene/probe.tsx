"use client";

import { useEffect, useMemo, useRef, type RefObject } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
  CubeCamera, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Vector3, WebGLCoordinateSystem, WebGLCubeRenderTarget,
  type Group, type PerspectiveCamera, type Scene, type WebGLRenderer,
} from "three";

import type { GhostRuntime } from "../runtime";
import type { AirUniforms } from "./air";
import type { WorldUniforms } from "./materials";

/** Pixels along each side of the box of pictures. */
const SIDE = 160;
/** Which of the six to draw together. What is beside the car goes past fastest. */
const TURNS = [[0, 1], [4, 5], [0, 1], [3, 2]] as const;
/** Moved further than this since the last frame, and it is somewhere else. */
const JUMP_M = 25;

/** Draw some of the six, without the cars and with the shadows there already are. */
function drawFaces(gl: WebGLRenderer, scene: Scene, target: WebGLCubeRenderTarget, faces: readonly PerspectiveCamera[], which: readonly number[], cars: Group | null) {
  const before = gl.getRenderTarget(), shadows = gl.shadowMap.autoUpdate;
  // Nobody sees themselves in their own door.
  if (cars) cars.visible = false;
  gl.shadowMap.autoUpdate = false;
  for (const face of which) {
    gl.setRenderTarget(target, face);
    gl.clear();
    gl.render(scene, faces[face]);
  }
  gl.setRenderTarget(before);
  gl.shadowMap.autoUpdate = shadows;
  if (cars) cars.visible = true;
}

/**
 * What is round the car, for its paint to reflect.
 *
 * The circuit is drawn from where the car is, in all six directions, very small.
 * The same six pictures, blurred, are the light that reaches it: walls close by
 * take the sky away from one side of it, and a tunnel takes all of it. Two are
 * drawn each frame and the rest are a few hundredths of a second old.
 */
export function Probe({ runtime, uniforms, air, movers, on }: {
  runtime: GhostRuntime; uniforms: WorldUniforms; air: AirUniforms; movers: RefObject<Group | null>; on: boolean;
}) {
  const { gl, scene } = useThree();
  const kit = useMemo(() => {
    const target = new WebGLCubeRenderTarget(SIDE, {
      type: HalfFloatType, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter,
    });
    const camera = new CubeCamera(0.3, 9000, target);
    camera.coordinateSystem = WebGLCoordinateSystem;
    camera.updateCoordinateSystem();
    return { target, camera, faces: camera.children as PerspectiveCamera[], last: new Vector3(Infinity, 0, 0), cuts: -1, turn: 0 };
  }, []);
  useEffect(() => () => kit.target.dispose(), [kit]);
  const live = useRef({ kit, uniforms, air });
  useEffect(() => { live.current = { kit, uniforms, air }; }, [kit, uniforms, air]);
  // The sky and the light change with the weather, wherever the car is.
  useEffect(() => runtime.subscribe(() => { live.current.kit.last.x = Infinity; }), [runtime]);

  useFrame(() => {
    const { kit: k, uniforms: world, air: out } = live.current;
    const { frame } = runtime.hero;
    if (!on || runtime.mapView > 0) {
      out.uProbeOn.value = 0;
      return;
    }
    const { camera, faces, last } = k;
    camera.position.set(frame.x + frame.ux * 0.75, frame.y + 0.75, frame.z + frame.uz * 0.75);
    const lost = !(camera.position.distanceTo(last) < JUMP_M) || k.cuts !== runtime.view.cuts;
    last.copy(camera.position);
    k.cuts = runtime.view.cuts;
    camera.updateMatrixWorld(true);

    const mirror = world.uMirrorOn.value, picture = world.uMirrorMap.value;
    // Nothing can be drawn from while it is being drawn.
    out.uProbe.value = null;
    out.uProbeOn.value = 0;
    world.uMirrorOn.value = 0;
    world.uMirrorMap.value = null;
    drawFaces(gl, scene, k.target, faces, lost ? [0, 1, 2, 3, 4, 5] : TURNS[k.turn], movers.current);
    k.turn = (k.turn + 1) % TURNS.length;
    world.uMirrorOn.value = mirror;
    world.uMirrorMap.value = picture;
    out.uProbe.value = k.target.texture;
    out.uProbeOn.value = 1;
  }, -0.2);
  return null;
}
