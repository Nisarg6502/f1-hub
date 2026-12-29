"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { EffectComposer } from "@react-three/postprocessing";
import type { EffectComposer as Composer } from "postprocessing";
import { Source, WebGLRenderTarget, type Camera, type DepthTexture, type Group, type Material, type Scene } from "three";

import { costs, DETAIL, type Detail } from "@/lib/ghost/detail";
import { Pacer } from "@/lib/ghost/pacer";
import type { GhostRuntime } from "../runtime";
import type { GhostArt, GhostWorld } from "../scenery";
import { grainTexture } from "./air";
import { Beams, Glow } from "./beams";
import CameraRig from "./cameras";
import Cars from "./cars";
import { Film, Shutter } from "./film";
import { Mirror } from "./mirror";
import { Mist, useWakes, Wakes } from "./mist";
import { Probe } from "./probe";
import { Droplets, Rain, Sparks } from "./weather";
import World, { type Quality, type WorldData } from "./world";

/** Has a frame drawn in step with the screen, and timed by it, and as much in it as there is time for. */
function Beat({ settled, levels, onLevel }: { settled: boolean; levels: readonly Detail[]; onLevel: (level: number) => void }) {
  const advance = useThree((state) => state.advance);
  const clock = useThree((state) => state.clock);
  const judging = useRef(settled);
  useEffect(() => {
    judging.current = settled;
  }, [settled]);
  useEffect(() => {
    // Past the level before last it is only for want of anything else.
    const pacer = new Pacer(costs(levels, window.devicePixelRatio), levels.length - 2);
    // Starting again, time goes on from where it was: it must never run backwards.
    let request = 0, elapsed = clock.elapsedTime, level = 0;
    onLevel(0);
    if (process.env.NODE_ENV !== "production") (window as unknown as { __pacer?: Pacer }).__pacer = pacer;
    const beat = (now: number) => {
      request = requestAnimationFrame(beat);
      const dt = pacer.next(now, judging.current);
      if (dt === null) return;
      if (pacer.level !== level) onLevel(level = pacer.level);
      elapsed += dt;
      advance(elapsed);
    };
    request = requestAnimationFrame(beat);
    return () => cancelAnimationFrame(request);
  }, [advance, clock, levels, onLevel]);
  return null;
}

/** Moves the clock before anything reads it. */
function Clock({ runtime }: { runtime: GhostRuntime }) {
  useFrame((_, delta) => runtime.tick(delta), -3);
  return null;
}

/** Says when a frame is finished, for anything that wants a copy of it. */
function Drawn({ runtime }: { runtime: GhostRuntime }) {
  useFrame(({ gl }) => runtime.show(gl.domElement), 2);
  return null;
}

/**
 * The composer keeps three depth textures, made by cloning one. Clones share
 * their storage in this version of three (fixed upstream in mrdoob/three.js
 * 30540), so without multisampling the blur would read the very texture it was
 * drawing over, which WebGL refuses: the picture goes black. Give each its own.
 */
function OwnDepths({ composer }: { composer: RefObject<Composer | null> }) {
  useFrame(() => {
    const it = composer.current;
    const used = new Set<object>();
    // Missing from its type declarations, not from the class.
    const stable = (it as unknown as { stableDepthTexture?: DepthTexture | null } | null)?.stableDepthTexture;
    for (const depth of [it?.inputBuffer.depthTexture, it?.outputBuffer.depthTexture, stable]) {
      if (!depth) continue;
      if (used.has(depth.source)) depth.source = new Source({ ...depth.image });
      used.add(depth.source);
    }
  }, 0.5);
  return null;
}

/** The composer follows the canvas when its size changes, but not when its sharpness does. */
function Fit({ composer }: { composer: RefObject<Composer | null> }) {
  const dpr = useThree((state) => state.viewport.dpr);
  const size = useThree((state) => state.size);
  useEffect(() => {
    composer.current?.setSize(size.width, size.height);
  }, [composer, dpr, size]);
  return null;
}

/** Taking over the drawing, and drawing nothing: anything at priority 1 or up does. */
function Hold() {
  useFrame(() => undefined, 1);
  return null;
}

/** Tell the page once there is a finished picture to show. */
function Shown({ onReady }: { onReady: () => void }) {
  const frames = useRef(0);
  useFrame(() => {
    frames.current += 1;
    if (frames.current === 3) onReady();
  }, 2);
  return null;
}

/** Draw anyway after this long: a slow first frame is better than none. */
const PATIENCE_MS = 8000;

/**
 * Build every shader before the curtain goes up, not on the first corner.
 *
 * The browser compiles them on other threads if nothing is drawn meanwhile. The
 * first draw would sit and wait for all of them, with the page frozen.
 *
 * Not three's own compileAsync: that never settles if a material is thrown away
 * while it waits, and then there would never be a picture.
 */
function Warm({ composer, onReady }: { composer: RefObject<Composer | null>; onReady: () => void }) {
  const { gl, scene, camera } = useThree();
  useEffect(() => {
    let timer = 0;
    // The scene is only ever drawn into a buffer, and shaders differ for that.
    const buffer = new WebGLRenderTarget(4, 4);
    const before = gl.getRenderTarget();
    gl.setRenderTarget(buffer);
    const waiting = new Set<Material>(gl.compile(scene, camera));
    const passes = (composer.current?.passes ?? []) as unknown as {
      scene: Scene | null; camera: Camera; renderToScreen: boolean; effects?: { asides?: Scene[] }[];
    }[];
    for (const pass of passes) {
      gl.setRenderTarget(pass.renderToScreen ? null : buffer);
      if (pass.scene) gl.compile(pass.scene, pass.camera).forEach((material) => waiting.add(material));
      // The mist and the rain are drawn to one side, by effects of their own.
      gl.setRenderTarget(buffer);
      for (const aside of (pass.effects ?? []).flatMap((effect) => effect.asides ?? [])) {
        gl.compile(aside, camera).forEach((material) => waiting.add(material));
      }
    }
    gl.setRenderTarget(before);
    const started = performance.now();
    const look = () => {
      for (const material of waiting) {
        const { currentProgram } = gl.properties.get(material) as { currentProgram?: { isReady(): boolean } };
        if (!currentProgram || currentProgram.isReady()) {
          waiting.delete(material);
          if (process.env.NODE_ENV !== "production") {
            // Which shaders keep people waiting, for whoever next makes one longer.
            const slow = ((window as unknown as { __warm?: string[] }).__warm ??= []);
            slow.push(`${Math.round(performance.now() - started)} ${material.customProgramCacheKey().slice(0, 24) || material.type}`);
          }
        }
      }
      if (waiting.size === 0 || performance.now() - started > PATIENCE_MS) onReady();
      else timer = window.setTimeout(look, 20);
    };
    look();
    return () => {
      window.clearTimeout(timer);
      buffer.dispose();
    };
  }, [gl, scene, camera, composer, onReady]);
  return null;
}

export default function GhostCanvas({
  runtime,
  around,
  art,
  quality,
  reducedMotion,
  onReady,
}: {
  runtime: GhostRuntime;
  around: GhostWorld | null;
  art: GhostArt | null;
  quality: Quality;
  reducedMotion: boolean;
  onReady: () => void;
}) {
  const [world, setWorld] = useState<WorldData | null>(null);
  const [warm, setWarm] = useState(false);
  const [shown, setShown] = useState(false);
  const [level, setLevel] = useState(0);
  const ready = useCallback((built: WorldData) => setWorld(built), []);
  const warmed = useCallback(() => setWarm(true), []);
  const show = useCallback(() => {
    setShown(true);
    onReady();
  }, [onReady]);
  const state = useSyncExternalStore(runtime.subscribe, runtime.get, runtime.get);
  const ids = Array.from(new Set([state.hero, ...state.visible]));
  const composer = useRef<Composer>(null);
  const movers = useRef<Group>(null);
  const wakes = useWakes();
  const grain = useMemo(() => grainTexture(128), []);
  useEffect(() => () => grain.dispose(), [grain]);

  // For good: a laptop folded into a tablet is the same machine, and everything
  // has been built for it.
  const [wanted] = useState(quality);
  const high = wanted === "high";
  const detail = DETAIL[wanted][level];

  // Kept as one element: given new children, the composer throws its passes and
  // buffers away and builds them again, and every button press would do that.
  const lens = useMemo(
    () => world && (
      <EffectComposer ref={composer} enabled={warm} multisampling={detail.samples}>
        <Mist air={world.air} wakes={wakes} steps={high ? 44 : 26} rows={detail.rows} />
        <Beams runtime={runtime} air={world.air} steps={detail.beams} />
        <Shutter runtime={runtime} taps={detail.taps} still={reducedMotion} />
        {detail.glow ? (
          <Glow air={world.air} />
        ) : (
          <></>
        )}
        <Rain runtime={runtime} air={world.air} count={high ? 4200 : 1300} still={reducedMotion} />
        <Film runtime={runtime} air={world.air} grain={grain} still={reducedMotion} />
      </EffectComposer>
    ),
    [world, warm, detail, high, runtime, reducedMotion, grain, wakes],
  );

  useEffect(() => {
    const hide = () => {
      if (document.hidden && runtime.driving) runtime.set({ playing: false });
    };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, [runtime]);

  return (
    <Canvas
      frameloop="never"
      shadows
      dpr={[detail.least, detail.most]}
      camera={{ fov: 50, near: 0.25, far: 20000, position: [0, 200, 0] }}
      gl={{ antialias: false, powerPreference: "high-performance", stencil: false }}
      onCreated={({ gl }) => gl.setClearColor("#0a0908")}
      style={{ touchAction: "none" }}
    >
      {!warm && <Hold />}
      {/* Loading is slow on any machine, and says nothing about how it will run. */}
      <Beat settled={shown} levels={DETAIL[wanted]} onLevel={setLevel} />
      <Clock runtime={runtime} />
      <Drawn runtime={runtime} />
      <World runtime={runtime} around={around} art={art} quality={wanted} onReady={ready} />
      {world && (
        <>
          <group ref={movers}>
            <Cars runtime={runtime} ids={ids} air={world.air} fine={high} tunnels={world.tunnels} />
            <Sparks runtime={runtime} air={world.air} />
          </group>
          <Probe runtime={runtime} uniforms={world.uniforms} air={world.air} movers={movers} on={warm && detail.probe} />
          <CameraRig runtime={runtime} shots={world.shots} flight={world.flight} reducedMotion={reducedMotion} />
          <Wakes runtime={runtime} air={world.air} wakes={wakes} most={detail.wakes} />
          <Droplets air={world.air} wakes={wakes} each={high ? 1500 : 420} />
          <Mirror runtime={runtime} uniforms={world.uniforms} size={detail.mirror || 0.36} on={warm && detail.mirror > 0} />
          {warm ? <Shown onReady={show} /> : <Warm composer={composer} onReady={warmed} />}
          <OwnDepths composer={composer} />
          {lens}
          <Fit composer={composer} />
        </>
      )}
    </Canvas>
  );
}
