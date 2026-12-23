"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import { PerformanceMonitor } from "@react-three/drei";
import { Bloom, EffectComposer, ToneMapping, Vignette } from "@react-three/postprocessing";
import { ToneMappingMode } from "postprocessing";

import type { TrackSceneryPayload } from "@/lib/track-scenery";
import type { GhostRuntime } from "../runtime";
import CameraRig from "./cameras";
import Cars from "./cars";
import World, { type Quality, type WorldData } from "./world";

/** Moves the clock before anything reads it. */
function Clock({ runtime }: { runtime: GhostRuntime }) {
  useFrame((_, delta) => runtime.tick(delta), -3);
  return null;
}

export default function GhostCanvas({
  runtime,
  scenery,
  quality: wanted,
  reducedMotion,
  onReady,
}: {
  runtime: GhostRuntime;
  scenery: TrackSceneryPayload | null;
  quality: Quality;
  reducedMotion: boolean;
  onReady: () => void;
}) {
  const [world, setWorld] = useState<WorldData | null>(null);
  const [strain, setStrain] = useState(0);
  const ready = useCallback(
    (built: WorldData) => {
      setWorld(built);
      onReady();
    },
    [onReady],
  );
  const state = useSyncExternalStore(runtime.subscribe, runtime.get, runtime.get);
  const ids = Array.from(new Set([state.hero, ...state.visible]));

  // Geometry is built for the device once. Under load only the cheap things to
  // change are changed: first resolution, then the glow.
  const dpr = wanted === "low" ? 1.25 : strain === 0 ? 1.75 : strain === 1 ? 1.25 : 1;
  const glow = strain < 3;

  useEffect(() => {
    const hide = () => {
      if (document.hidden && runtime.driving) runtime.set({ playing: false });
    };
    document.addEventListener("visibilitychange", hide);
    return () => document.removeEventListener("visibilitychange", hide);
  }, [runtime]);

  return (
    <Canvas
      dpr={[1, dpr]}
      camera={{ fov: 50, near: 0.25, far: 9000, position: [0, 200, 0] }}
      gl={{ antialias: false, powerPreference: "high-performance", stencil: false }}
      onCreated={({ gl }) => gl.setClearColor("#0a0908")}
      style={{ touchAction: "none" }}
    >
      <PerformanceMonitor
        onDecline={() => setStrain((value) => Math.min(3, value + 1))}
        flipflops={4}
      />
      <Clock runtime={runtime} />
      <World runtime={runtime} scenery={scenery} quality={wanted} onReady={ready} />
      <Cars runtime={runtime} ids={ids} />
      {world && <CameraRig runtime={runtime} shots={world.shots} reducedMotion={reducedMotion} />}
      <EffectComposer multisampling={wanted === "high" && strain < 2 ? 4 : 0}>
        {glow ? (
          <Bloom intensity={0.75} luminanceThreshold={0.62} luminanceSmoothing={0.3} mipmapBlur />
        ) : (
          <></>
        )}
        <Vignette offset={0.24} darkness={0.66} />
        <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
      </EffectComposer>
    </Canvas>
  );
}
