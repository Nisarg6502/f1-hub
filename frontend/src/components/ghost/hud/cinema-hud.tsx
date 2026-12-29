"use client";

import { useEffect, useRef, useState } from "react";
import { CloudRain, Download, Maximize, Pause, Play, RotateCcw, Sun, Volume2, VolumeX, X } from "lucide-react";

import { forShow, otherWeather, weatherWords } from "@/lib/ghost/conditions";
import { thanks } from "@/lib/ghost/engines";
import { formatGap, formatLap } from "@/lib/ghost/lap";
import type { GhostAudio } from "../audio";
import { BARS, canClip, CLIP_SECONDS, recordClip, SCOPE, type Clip } from "../clip";
import { RUN_IN, type GhostRuntime } from "../runtime";
import { EnginePicker } from "./engine-picker";
import { PANEL, RoundButton, useEachFrame, useGhost, write } from "./shared";
import { everyone } from "./tower";
import { changeWeather, toggleFullscreen } from "./watch-hud";

/** Seconds without the mouse moving before the controls go. */
const IDLE = 2600;
/** Half of what is left over on a screen taller than the picture, within reason on a phone. */
const BAR = { height: `clamp(0px, calc((100dvh - 100vw / ${SCOPE}) / 2), ${BARS}dvh)` };
/** Names in the corner, the car in focus always among them. */
const NAMES = 5;

/**
 * The lap as a film: wide, dark at the top and bottom, and almost nothing
 * written on it. Move the mouse, tap, or press a key and the controls come back.
 * `clean` takes the writing and the controls away for good, but goes on filming.
 */
export function CinemaHud({
  runtime, audio, clean, muted, onMute, onLeave,
}: { runtime: GhostRuntime; audio: GhostAudio; clean: boolean; muted: boolean; onMute: () => void; onLeave: () => void }) {
  const state = useGhost(runtime);
  const { payload } = runtime;
  const [awake, setAwake] = useState(true);
  const [clip, setClip] = useState<Clip | null>(null);
  const [note, setNote] = useState("");
  const [able] = useState(canClip);
  const curtain = useRef<HTMLDivElement>(null);
  const title = useRef<HTMLDivElement>(null);
  const clock = useRef<HTMLSpanElement>(null);
  const kmh = useRef<HTMLSpanElement>(null);
  const reel = useRef<HTMLSpanElement>(null);
  const gaps = useRef(new Map<string, HTMLSpanElement>());
  const wait = useRef(0);

  useEffect(() => {
    let timer = 0;
    const wake = () => {
      setAwake(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setAwake(false), IDLE);
    };
    wake();
    const events = ["pointermove", "pointerdown", "keydown"] as const;
    events.forEach((name) => window.addEventListener(name, wake));
    return () => {
      window.clearTimeout(timer);
      events.forEach((name) => window.removeEventListener(name, wake));
    };
  }, []);
  useEffect(() => () => clip?.drop(), [clip]);

  const showing = !clean && (awake || !state.playing || clip !== null);
  const asleep = useRef(false);
  useEffect(() => { asleep.current = !showing; }, [showing]);
  useEffect(() => {
    // The tap that brings the controls back must not also press the one that
    // happened to be under the finger.
    let woke = false;
    const down = () => { woke = asleep.current; };
    const click = (event: MouseEvent) => {
      // A key pressed on a button is a click with no presses counted.
      if (!woke || event.detail === 0) return;
      woke = false;
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("click", click, true);
    };
  }, []);

  useEachFrame(runtime, (dt) => {
    const { t, end, hero } = runtime;
    // Up out of black at the start, and back down into it at the end.
    const dark = Math.max(0, 1 - (t + RUN_IN) / 0.9, 1 - (end - t) / 0.7);
    if (curtain.current) curtain.current.style.opacity = String(Math.min(1, dark));
    const opening = t + RUN_IN;
    if (title.current) title.current.style.opacity = String(Math.max(0, Math.min(1, (opening - 0.5) / 0.6, (4.2 - opening) / 0.7)));
    wait.current -= dt;
    if (wait.current > 0 && runtime.state.playing) return;
    wait.current = 0.1;
    write(clock.current, formatLap(Math.min(Math.max(0, t), hero.player.seconds)));
    write(kmh.current, `${Math.round(hero.sample.speed)} km/h`);
    for (const actor of runtime.onTrack()) {
      write(gaps.current.get(actor.id) ?? null, actor === hero || t < 0.4 ? "" : formatGap(actor.gap));
    }
  });

  const { hero } = runtime;
  const running = everyone(runtime).filter((actor) => runtime.onTrack().includes(actor));
  const cars = running.indexOf(hero) < NAMES ? running.slice(0, NAMES) : [...running.slice(0, NAMES - 1), hero];
  const raining = otherWeather(runtime.conditions) === "rain";
  const WeatherIcon = raining ? CloudRain : Sun;

  const film = () => {
    if (clip) {
      clip.drop();
      return;
    }
    setNote("");
    runtime.set({ playing: true });
    const next = recordClip(runtime, {
      sound: audio.track(),
      credit: () => {
        const pretend = forShow(runtime.state.weather);
        return [
          `${hero.name}, ${payload.raceName}, ${formatLap(hero.player.seconds)}${pretend ? `, ${pretend.toLowerCase()}` : ""}   APEX ghost laps`,
          thanks(runtime.state.engine),
        ];
      },
      name: `${payload.season}-${hero.label}-${payload.circuitId}`.toLowerCase(),
      onProgress: (done) => { if (reel.current) reel.current.style.transform = `scaleX(${done})`; },
      onEnd: (saved) => {
        setClip(null);
        setNote(saved ? "Sent to your downloads" : "Not saved");
      },
    });
    if (next) setClip(next);
    else setNote("This browser can’t record video");
  };

  return (
    <div className={`absolute inset-0 ${showing ? "" : "cursor-none"}`}>
      <div ref={curtain} aria-hidden="true" className="absolute inset-0 bg-black opacity-0" />
      <div aria-hidden="true" className="absolute inset-x-0 top-0 bg-black" style={BAR} />
      <div aria-hidden="true" className="absolute inset-x-0 bottom-0 bg-black" style={BAR} />

      <div className={`pointer-events-none absolute inset-0 flex-col ${clean ? "hidden" : "flex"}`} style={{ paddingBlock: BAR.height }}>
        <ol
          aria-label="Gaps"
          className="ml-[max(20px,env(safe-area-inset-left))] mt-5 grid w-max grid-cols-[14px_auto_auto] gap-x-2.5 gap-y-1 text-[12px] font-semibold tabular-nums text-white/80 [text-shadow:0_1px_8px_rgba(0,0,0,.8)] sm:ml-10 sm:mt-8 sm:text-[13px]"
        >
          {cars.map((actor) => (
            <li key={actor.id} className="col-span-3 grid grid-cols-subgrid items-center">
              <span className="h-3 w-[3px] rounded-full" style={{ background: actor.color }} />
              <span>{actor.label}</span>
              <span
                ref={(node) => {
                  if (node) gaps.current.set(actor.id, node);
                  else gaps.current.delete(actor.id);
                }}
                className="text-white/60"
              />
            </li>
          ))}
        </ol>
        <span className="flex-1" />
        <div ref={title} className="mx-[max(20px,env(safe-area-inset-left))] mb-6 opacity-0 [text-shadow:0_2px_24px_rgba(0,0,0,.75)] sm:mx-10 sm:mb-9">
          <p className="font-headline text-[clamp(26px,4.4vw,60px)] font-extrabold leading-none tracking-[-0.03em] text-white">{hero.name}</p>
          <p className="mt-2 text-[15px] text-white/80 sm:text-lg">
            {payload.raceName}, {formatLap(hero.player.seconds)}
            {weatherWords(runtime.conditions, state.weather)}
          </p>
        </div>
      </div>

      <div
        inert={clean}
        className={`absolute inset-x-0 bottom-0 flex min-h-[64px] flex-wrap items-center gap-2 px-5 pb-[max(10px,env(safe-area-inset-bottom))] pt-2 transition-opacity duration-300 has-[:focus-visible]:opacity-100 sm:gap-3 sm:px-10 ${showing ? "opacity-100" : "pointer-events-none opacity-0"}`}
      >
        <RoundButton label={state.playing ? "Pause" : "Play"} onClick={() => runtime.togglePlay()}>
          {state.playing ? <Pause size={19} /> : <Play size={19} className="translate-x-px" />}
        </RoundButton>
        <RoundButton label="Back to the start of the film" onClick={() => runtime.watch()}><RotateCcw size={18} /></RoundButton>
        <RoundButton label={raining ? "Make it rain" : "Make it dry"} active={state.weather !== "real"} onClick={() => changeWeather(runtime)}>
          <WeatherIcon size={18} />
        </RoundButton>
        <RoundButton label={muted ? "Turn sound on" : "Turn sound off"} active={!muted} onClick={onMute}>
          {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
        </RoundButton>
        <EnginePicker runtime={runtime} />
        <RoundButton label="Full screen" className="hidden sm:grid" onClick={toggleFullscreen}><Maximize size={18} /></RoundButton>
        {able && (
          <button
            type="button"
            onClick={film}
            className={`relative inline-flex h-11 items-center gap-2 overflow-hidden rounded-full px-4 text-[14px] font-semibold text-warm-100 outline-none hover:bg-white/14 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-flame-light ${PANEL}`}
          >
            {clip && <span ref={reel} aria-hidden="true" className="absolute inset-0 origin-left bg-primary-container/45" style={{ transform: "scaleX(0)" }} />}
            <Download size={17} className="relative" />
            <span className="relative">{clip ? "Cancel" : `Save ${CLIP_SECONDS} seconds`}</span>
          </button>
        )}
        <span role="status" className="text-[13px] text-warm-200">{note}</span>
        <span className="flex-1" />
        <span className="hidden text-[14px] font-semibold tabular-nums text-warm-200 sm:inline">
          <span ref={kmh} className="mr-5 inline-block min-w-[74px] text-right" /><span ref={clock} />
        </span>
        <button
          type="button"
          onClick={onLeave}
          className={`inline-flex h-11 items-center gap-2 rounded-full px-4 text-[14px] font-semibold text-warm-100 outline-none hover:bg-white/14 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-flame-light ${PANEL}`}
        >
          <X size={17} />Leave the film
        </button>
      </div>
    </div>
  );
}
