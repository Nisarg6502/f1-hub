"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";

import { usePrefersReducedMotion, useWebglSupported } from "@/components/track3d/use-track-geometry";
import { track } from "@/lib/analytics";
import { timeOfDay, weatherWords } from "@/lib/ghost/conditions";
import { loadBest, saveBest } from "@/lib/ghost/bests";
import { fetchKit } from "@/lib/ghost/kits";
import { LapPlayer } from "@/lib/ghost/lap";
import { decodeGhost, DEFAULT_INITIALS, encodeGhost, type GhostContext } from "@/lib/ghost/share";
import { ghostUrl, type GhostManifestEntry, type GhostPayload } from "@/lib/ghost/types";
import { GhostAudio } from "./audio";
import { DriveControls } from "./controls";
import { DriveBriefing, Loading, PauseCard, TitleCard, Unavailable } from "./hud/cards";
import { CinemaHud } from "./hud/cinema-hud";
import { DriveHud } from "./hud/drive-hud";
import { ResultCard } from "./hud/result-card";
import { useEachFrame, useGhost } from "./hud/shared";
import { changeWeather, nextCamera, WatchHud } from "./hud/watch-hud";
import { GhostRuntime } from "./runtime";
import { loadGhostArt, loadGhostWorld, type GhostArt, type GhostWorld } from "./scenery";

// three.js is most of a megabyte. The title appears without waiting for it.
const GhostCanvas = dynamic(() => import("./scene/ghost-canvas"), { ssr: false });

const COARSE = "(pointer: coarse)";
const onPointerChange = (listener: () => void) => {
  const query = window.matchMedia(COARSE);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};
const HOUR = { night: "at night", dusk: "at dusk", evening: "in the evening", day: "by day" } as const;

/** Fingers rather than a mouse. */
const useTouch = () => useSyncExternalStore(onPointerChange, () => window.matchMedia(COARSE).matches, () => false);

interface Loaded {
  runtime: GhostRuntime;
  around: GhostWorld | null;
  art: GhostArt | null;
}

function contextOf(runtime: GhostRuntime): GhostContext {
  const { payload } = runtime;
  return {
    season: payload.season, round: payload.round, pole: runtime.pole.player,
    dt: payload.dt, ratios: payload.gearRatios, sectorLines: payload.sectorLines,
  };
}

export default function GhostTheatre({ season, entry }: { season: number; entry: GhostManifestEntry }) {
  const { round } = entry;
  const webgl = useWebglSupported();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!webgl) return;
    const stop = new AbortController();
    (async () => {
      try {
        // Asked for before anything else: they are the same for every circuit.
        const small = window.matchMedia(COARSE).matches;
        const pictures = loadGhostArt(small ? 512 : 1024);
        const response = await fetch(ghostUrl(season, round), { signal: stop.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const payload = (await response.json()) as GhostPayload;
        // The cars should have their paint on by the time they are seen.
        for (const lap of payload.laps) void fetchKit(lap.team)?.catch(() => undefined);
        const [around, art] = await Promise.all([loadGhostWorld(payload, small), pictures]);
        if (stop.signal.aborted) return;
        const runtime = new GhostRuntime(payload);
        const context = contextOf(runtime);
        const stored = loadBest(season, round);
        const best = stored ? decodeGhost(stored, context) : null;
        if (best) runtime.setBest(best.lap, best.tag.assisted);
        const sent = new URLSearchParams(window.location.hash.slice(1)).get("g");
        const guest = sent ? decodeGhost(sent, context) : null;
        if (guest) runtime.setGuest(guest.lap, guest.tag.initials === DEFAULT_INITIALS ? "GST" : guest.tag.initials);
        if (process.env.NODE_ENV !== "production") (window as unknown as { __ghost: unknown }).__ghost = runtime;
        setLoaded({ runtime, around, art });
      } catch {
        if (!stop.signal.aborted) setFailed(true);
      }
    })();
    return () => stop.abort();
  }, [webgl, season, round, attempt]);

  // A friend's link opened over the same round changes nothing but the hash.
  useEffect(() => {
    const opened = () => {
      if (!new URLSearchParams(window.location.hash.slice(1)).has("g")) return;
      setLoaded(null);
      setFailed(false);
      setAttempt((n) => n + 1);
    };
    window.addEventListener("hashchange", opened);
    return () => window.removeEventListener("hashchange", opened);
  }, []);

  let content;
  if (webgl === false) {
    content = (
      <Unavailable entry={entry} title="This browser can’t draw 3D">
        Ghost laps need WebGL, which is switched off or missing here. Another browser, or turning on hardware
        acceleration, usually fixes it.
      </Unavailable>
    );
  } else if (failed) {
    content = (
      <Unavailable entry={entry} title="The lap didn’t load" onRetry={() => { setFailed(false); setAttempt((n) => n + 1); }}>
        The telemetry for this round could not be downloaded. Check the connection and try again.
      </Unavailable>
    );
  } else if (!loaded) {
    content = <Loading entry={entry} status="Fetching the telemetry" />;
  } else {
    content = <Stage key={`${season}-${round}`} entry={entry} {...loaded} />;
  }
  return <div className="fixed inset-0 overflow-hidden bg-background">{content}</div>;
}

function Stage({ entry, runtime, around, art }: Loaded & { entry: GhostManifestEntry }) {
  const state = useGhost(runtime);
  const reducedMotion = usePrefersReducedMotion();
  const touch = useTouch();
  const [ready, setReady] = useState(false);
  const [muted, setMuted] = useState(false);
  const [briefing, setBriefing] = useState(false);
  const [clean, setClean] = useState(false);
  const audio = useMemo(() => new GhostAudio(), []);
  const controls = useMemo(() => new DriveControls(touch), [touch]);
  const saved = useRef(state.best);

  const onReady = useCallback(() => setReady(true), []);
  // Once the frame is drawn, and the camera is where the car is: before that, a
  // car it follows would seem to be getting away, and its note would bend.
  const unheard = useRef(0);
  useEachFrame(runtime, (dt) => { unheard.current += dt; });
  useEffect(() => runtime.onDrawn(() => {
    audio.update(runtime, unheard.current);
    unheard.current = 0;
  }), [audio, runtime]);

  useEffect(() => {
    if (process.env.NODE_ENV !== "production") (window as unknown as { __audio: unknown }).__audio = audio;
  }, [audio]);

  useEffect(() => {
    const visibility = () => (document.hidden ? audio.suspend() : audio.resume());
    document.addEventListener("visibilitychange", visibility);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      audio.dispose();
    };
  }, [audio]);

  // Keep the lap the moment it is a best, so closing the tab does not lose it.
  useEffect(() => {
    const { best, bestAssisted } = state;
    if (!best || best === saved.current) return;
    saved.current = best;
    const { payload } = runtime;
    const player = new LapPlayer(best, payload.dt, payload.track.length_m, payload.gearRatios);
    const code = encodeGhost(
      { season: payload.season, round: payload.round, seconds: best.seconds, assisted: bestAssisted, initials: DEFAULT_INITIALS },
      player,
      runtime.pole.player,
    );
    if (code !== null) saveBest(payload.season, payload.round, code);
  }, [state, runtime]);

  useEffect(() => {
    if (state.result) track("ghost_drive", { round: entry.round, position: state.result.grid.position });
  }, [state.result, entry.round]);

  const mute = useCallback(() => {
    audio.start();
    audio.setMuted(!muted);
    setMuted(!muted);
  }, [audio, muted]);

  const watch = () => {
    audio.start();
    track("ghost_watch", { round: entry.round });
    runtime.watch();
  };
  const drive = useCallback(() => {
    audio.start();
    setBriefing(false);
    // A focused button would swallow the space bar, which is the brake.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    runtime.startDrive();
  }, [audio, runtime]);
  const film = useCallback(() => runtime.film(), [runtime]);
  const pause = useCallback(() => runtime.set({ playing: false }), [runtime]);
  const leave = useCallback(() => {
    runtime.watch({
      hero: runtime.pole.id,
      visible: Array.from(new Set([...runtime.actors.slice(0, 3).map((actor) => actor.id), ...(runtime.guest ? [runtime.guest.id] : [])])),
    });
    runtime.set({ camera: "director", paint: "none" });
  }, [runtime]);

  const driving = state.mode === "countdown" || state.mode === "drive";
  // Every frame, not every step of the car: a pad has to be able to unpause.
  useEachFrame(runtime, () => {
    if (driving) controls.poll();
  });

  // Behind a dialog nothing can be reached; once it closes, the keyboard goes
  // back where it was, or to the controls if that button has gone.
  const stage = useRef<HTMLDivElement>(null);
  const opener = useRef<Element | null>(null);
  const filming = state.mode === "watch" && state.camera === "cinema";
  const covered = briefing || (driving && !state.playing);
  const brief = () => {
    opener.current = document.activeElement;
    setBriefing(true);
  };
  useEffect(() => {
    if (covered || driving || document.activeElement !== document.body) return;
    const back = opener.current;
    opener.current = null;
    if (back instanceof HTMLElement && back !== document.body && back.isConnected) back.focus({ preventScroll: true });
    else if (state.mode !== "intro") stage.current?.focus({ preventScroll: true });
  }, [covered, driving, state.mode, filming]);

  useEffect(() => {
    if (!driving) return;
    const letGo = runtime.takeWheel(controls.read);
    const detach = controls.attach((action) => {
      if (action === "recover") runtime.recover();
      else if (action === "camera") nextCamera(runtime);
      else if (action === "restart") drive();
      else runtime.set({ playing: !runtime.state.playing });
    });
    return () => {
      detach();
      letGo();
    };
  }, [driving, controls, runtime, drive]);

  useEffect(() => {
    if (state.mode !== "watch" || briefing) return;
    const keys = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      // Held down, only winding goes on: the sky must not flash wet and dry.
      const held = event.repeat;
      const on = event.target instanceof HTMLElement ? event.target.closest("button, a, input") : null;
      if (event.code === "Space" && !on) { if (!held) runtime.togglePlay(); }
      else if (event.code === "ArrowLeft") runtime.windBy(-1);
      else if (event.code === "ArrowRight") runtime.windBy(1);
      else if (event.code === "KeyC") { if (!held) nextCamera(runtime); }
      else if (event.code === "KeyR") { if (!held) changeWeather(runtime); }
      else if (event.code === "KeyM") { if (!held) mute(); }
      else if (event.code === "KeyF") { if (!held) film(); }
      else if (event.code === "Escape" && filming) { if (!held) film(); }
      else if (event.code === "KeyH") { if (!held) setClean((value) => !value); }
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, [state.mode, briefing, runtime, mute, film, filming]);

  return (
    <>
      <div ref={stage} tabIndex={-1} inert={covered} className="absolute inset-0 outline-none">
        <div
          className={`absolute inset-0 transition-opacity duration-1000 ${ready ? "opacity-100" : "opacity-0"}`}
          role="img"
          aria-label={`3D view of ${entry.circuitName} ${HOUR[timeOfDay(runtime.conditions)]}${weatherWords(runtime.conditions, state.weather)}, with qualifying laps being replayed`}
        >
          <GhostCanvas
            runtime={runtime}
            around={around}
            art={art}
            quality={touch ? "low" : "high"}
            reducedMotion={reducedMotion}
            onReady={onReady}
          />
        </div>
        {!ready && <Loading entry={entry} status="Building the circuit" />}
        {ready && state.mode === "intro" && (
          <TitleCard runtime={runtime} entry={entry} muted={muted} onMute={() => setMuted(!muted)} onWatch={() => { audio.setMuted(muted); watch(); }} onFilm={() => { audio.setMuted(muted); watch(); film(); }} onDrive={() => { audio.setMuted(muted); brief(); }} />
        )}
        {filming && (
          <CinemaHud runtime={runtime} audio={audio} clean={clean} muted={muted} onMute={mute} onLeave={film} />
        )}
        {state.mode === "watch" && !filming && !clean && (
          <WatchHud runtime={runtime} muted={muted} onMute={mute} onDrive={() => { runtime.set({ playing: false }); brief(); }} />
        )}
        {driving && (
          <DriveHud runtime={runtime} controls={controls} audio={audio} touch={touch} onPause={pause} />
        )}
      </div>
      {driving && !state.playing && (
        <PauseCard runtime={runtime} onResume={() => runtime.set({ playing: true })} onRestart={drive} onLeave={leave} />
      )}
      {state.mode === "result" && state.result && (
        <div className="absolute inset-0 flex items-end justify-center bg-gradient-to-t from-[#0a0908]/60 to-transparent p-3 pb-[max(12px,env(safe-area-inset-bottom))] sm:items-center sm:justify-end sm:bg-none sm:p-8">
          <ResultCard runtime={runtime} result={state.result} onAgain={drive} />
        </div>
      )}
      {briefing && (
        <DriveBriefing
          runtime={runtime}
          touch={touch}
          onStart={drive}
          onBack={() => {
            setBriefing(false);
            if (state.mode === "watch") runtime.set({ playing: true });
          }}
        />
      )}
    </>
  );
}
