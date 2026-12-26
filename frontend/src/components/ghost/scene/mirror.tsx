"use client";

import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
  HalfFloatType, LinearFilter, LinearMipmapLinearFilter, Matrix4, PerspectiveCamera, Plane, Vector3, Vector4, WebGLRenderTarget,
  type Camera, type Scene, type WebGLRenderer,
} from "three";

import type { GhostRuntime } from "../runtime";
import type { WorldUniforms } from "./materials";

/** Things that show up in a wet road are on this layer as well as their own. */
export const REFLECTED = 1;
export const REFLECTED_MASK = 0b11;

/** Draw the scene somewhere else, with the shadows it already has. */
function drawInto(gl: WebGLRenderer, target: WebGLRenderTarget, scene: Scene, camera: Camera) {
  const before = gl.getRenderTarget();
  const shadows = gl.shadowMap.autoUpdate;
  gl.shadowMap.autoUpdate = false;
  gl.setRenderTarget(target);
  gl.clear();
  gl.render(scene, camera);
  gl.setRenderTarget(before);
  gl.shadowMap.autoUpdate = shadows;
}

/**
 * The picture a wet road gives back.
 *
 * The scene is drawn a second time, small, from where the camera would be if it
 * were under the road looking up. The road is not flat, so the mirror lies in
 * the plane of the tarmac under the car being watched, which is where you look.
 */
export function Mirror({ runtime, uniforms, size, on }: {
  runtime: GhostRuntime; uniforms: WorldUniforms; size: number; on: boolean;
}) {
  const { gl, scene } = useThree();
  const kit = useMemo(() => {
    const target = new WebGLRenderTarget(512, 288, {
      type: HalfFloatType, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter,
    });
    const camera = new PerspectiveCamera();
    camera.layers.set(REFLECTED);
    camera.matrixAutoUpdate = false;
    return {
      target, camera, plane: new Plane(), clip: new Vector4(), corner: new Vector4(), normal: new Vector3(),
      point: new Vector3(), eye: new Vector3(), aim: new Vector3(), up: new Vector3(), turn: new Matrix4(),
    };
  }, []);
  useEffect(() => () => kit.target.dispose(), [kit]);
  const live = useRef({ kit, uniforms });
  useEffect(() => { live.current = { kit, uniforms }; }, [kit, uniforms]);

  useFrame(({ camera: main, size: view }) => {
    const { kit: k, uniforms: out } = live.current;
    const { frame } = runtime.hero;
    k.normal.set(frame.ux, frame.uy, frame.uz).normalize();
    k.point.set(frame.x, frame.y, frame.z);
    k.eye.setFromMatrixPosition(main.matrixWorld);
    const above = k.eye.clone().sub(k.point).dot(k.normal);
    const wanted = on && (out.uWet.value > 0 || out.uSheen.value > 0) && runtime.mapView === 0 && above > 0.05;
    out.uMirrorOn.value = wanted ? 1 : 0;
    if (!wanted) return;

    const wide = Math.round(Math.min(view.width, 1920) * size), tall = Math.round((wide * view.height) / view.width);
    if (k.target.width !== wide || k.target.height !== tall) k.target.setSize(wide, tall);

    const flip = (v: Vector3) => v.addScaledVector(k.normal, -2 * v.dot(k.normal));
    const { camera } = k;
    const eye = flip(k.eye.clone().sub(k.point)).add(k.point);
    const ahead = flip(main.getWorldDirection(k.aim)).add(eye);
    const up = flip(k.up.setFromMatrixColumn(main.matrixWorld, 1));
    camera.position.copy(eye);
    k.turn.lookAt(eye, ahead, up);
    camera.quaternion.setFromRotationMatrix(k.turn);
    camera.updateMatrix();
    camera.updateMatrixWorld(true);
    camera.projectionMatrix.copy(main.projectionMatrix);

    out.uMirrorMatrix.value
      .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(camera.projectionMatrix)
      .multiply(camera.matrixWorldInverse);

    // Tip the near plane until it lies along the road, so nothing below it shows.
    k.plane.setFromNormalAndCoplanarPoint(k.normal, k.point).applyMatrix4(camera.matrixWorldInverse);
    k.clip.set(k.plane.normal.x, k.plane.normal.y, k.plane.normal.z, k.plane.constant - 0.02);
    const e = camera.projectionMatrix.elements;
    k.corner.set((Math.sign(k.clip.x) + e[8]) / e[0], (Math.sign(k.clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    k.clip.multiplyScalar(2 / k.clip.dot(k.corner));
    e[2] = k.clip.x; e[6] = k.clip.y; e[10] = k.clip.z + 1; e[14] = k.clip.w;
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();

    // A picture cannot be drawn from while it is being drawn.
    out.uMirrorMap.value = null;
    out.uMirrorOn.value = 0;
    drawInto(gl, k.target, scene, camera);
    out.uMirrorMap.value = k.target.texture;
    out.uMirrorOn.value = 1;
  }, 0);
  return null;
}
