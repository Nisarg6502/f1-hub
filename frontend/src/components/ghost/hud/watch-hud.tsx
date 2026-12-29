"use client";

import { useRef } from "react";
import Link from "next/link";
import {
  ArrowLeft, Clapperboard, CloudRain, Map as MapIcon, Maximize, Pause, Play, RotateCcw, Sun, Tv, Video, Volume2, VolumeX,
} from "lucide-react";

import { forShow, otherWeather } from "@/lib/ghost/conditions";
import type { CameraId, GhostRuntime } from "../runtime";
import type { RoadPaint } from "../scene/materials";
import { CornerName, Instruments } from "./instruments";
import { EnginePicker } from "./engine-picker";
import { Minimap } from "./minimap";
import { NameTags } from "./name-tags";
import { MainButton, RoundButton, Segments, useGhost } from "./shared";
import { Timeline } from "./timeline";
import { Tower } from "./tower";

export const CAMERAS: { value: CameraId; label: string }[] = [
  { value: "director", label: "TV" },
  { value: "cinema", label: "Film" },
  { value: "chase", label: "Chase" },
  { value: "onboard", label: "Onboard" },
  { value: "heli", label: "Heli" },
  { value: "map", label: "Map" },
];
const PAINTS: { value: RoadPaint; label: string }[] = [
  { value: "none", label: "Road" },
  { value: "speed", label: "Speed" },
  { value: "pedals", label: "Pedals" },
];
const RATES = [
  { value: 1, label: "1×" },
  { value: 0.5, label: "½×" },
  { value: 0.25, label: "¼×" },
];

/** The film is not one of the round: it has no camera button to go on from. */
export function nextCamera(runtime: GhostRuntime) {
  if (runtime.state.camera === "cinema") {
    runtime.film(false);
    return;
  }
  const list = CAMERAS.filter(({ value }) => (runtime.driving ? value === "chase" || value === "onboard" : value !== "cinema"));
  const at = list.findIndex((camera) => camera.value === runtime.state.camera);
  runtime.set({ camera: list[(at + 1) % list.length].value });
}

export function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen?.().catch(() => undefined);
}

/** Rain on a lap that had none, or the other way round. */
export function changeWeather(runtime: GhostRuntime) {
  runtime.set({ weather: runtime.state.weather === "real" ? otherWeather(runtime.conditions) : "real" });
}

export function WatchHud({
  runtime, muted, onMute, onDrive,
}: { runtime: GhostRuntime; muted: boolean; onMute: () => void; onDrive: () => void }) {
  const state = useGhost(runtime);
  const { payload } = runtime;
  const root = useRef<HTMLDivElement>(null);
  const raining = otherWeather(runtime.conditions) === "rain";
  const pretend = forShow(state.weather);
  const WeatherIcon = raining ? CloudRain : Sun;
  const CameraIcon = state.camera === "map" ? MapIcon : state.camera === "director" ? Tv : Video;

  return (
    <div ref={root} className="pointer-events-none absolute inset-0 [&_a]:pointer-events-auto [&_button]:pointer-events-auto [&_[role=slider]]:pointer-events-auto">
      <div className="absolute inset-x-0 top-0 h-40 bg-gradient-to-b from-[#0a0908]/75 to-transparent" />
      <div className="absolute inset-x-0 bottom-0 h-[46%] bg-gradient-to-t from-[#0a0908]/92 via-[#0a0908]/62 to-transparent" />
      <NameTags runtime={runtime} />

      <header className="absolute inset-x-4 top-[max(14px,env(safe-area-inset-top))] flex items-center gap-3 sm:inset-x-6 sm:top-6 short:top-3">
        <Link
          href="/ghost"
          aria-label="All ghost laps"
          className="grid size-11 flex-none place-items-center rounded-full bg-[#0a0908]/72 text-warm-100 ring-1 ring-white/10 outline-none transition-colors hover:bg-white/14 focus-visible:outline-2 focus-visible:outline-flame-light"
        >
          <ArrowLeft size={19} />
        </Link>
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-headline text-lg font-bold leading-tight text-warm-100 sm:text-2xl">{payload.raceName}</h1>
          <p className="truncate text-[13px] text-warm-200">
            {pretend ?? `${payload.season} qualifying`}
            <span className="max-sm:hidden">{pretend ? ", times are real" : ", every lap at once"}</span>
          </p>
        </div>
        <RoundButton label={muted ? "Turn sound on" : "Turn sound off"} active={!muted} onClick={onMute}>
          {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
        </RoundButton>
        <EnginePicker runtime={runtime} className="max-sm:hidden" />
        <RoundButton label="See it as a film" className="sm:hidden" onClick={() => runtime.film(true)}><Clapperboard size={18} /></RoundButton>
        <div className="hidden items-center gap-3 sm:flex">
          <RoundButton label="Full screen" onClick={toggleFullscreen}><Maximize size={18} /></RoundButton>
          <MainButton onClick={onDrive}>Drive it</MainButton>
        </div>
      </header>

      <Tower
        runtime={runtime}
        className="pointer-events-auto absolute inset-x-4 top-[calc(max(14px,env(safe-area-inset-top))+58px)] sm:inset-x-auto sm:left-6 sm:top-[92px] sm:max-h-[calc(100dvh-392px)] sm:overflow-y-auto short:top-[66px] short:max-h-none short:max-w-[56vw]"
      />
      <Minimap
        runtime={runtime}
        className="absolute right-3 top-[calc(max(14px,env(safe-area-inset-top))+116px)] w-[104px] sm:right-6 sm:top-[92px] sm:w-[min(230px,30dvh)] short:top-[66px] short:w-[96px]"
      />

      <div className="absolute inset-x-4 bottom-[max(14px,env(safe-area-inset-bottom))] sm:inset-x-6 sm:bottom-6 short:bottom-3">
        <div className="mb-4 flex items-end justify-between gap-6 [text-shadow:0_1px_14px_rgba(0,0,0,.6)] sm:flex-row-reverse short:mb-1 short:flex-row">
          <Instruments runtime={runtime} />
          <CornerName runtime={runtime} className="hidden pb-1 sm:block short:hidden" />
        </div>
        <Timeline runtime={runtime} className="h-[74px] sm:h-[124px] short:h-[62px]" />
        <div className="mt-3 flex flex-wrap short:mt-1.5 items-center gap-1.5 min-[400px]:gap-2 sm:gap-3">
          <RoundButton label={state.playing ? "Pause" : "Play"} onClick={() => runtime.togglePlay()}>
            {state.playing ? <Pause size={19} /> : <Play size={19} className="translate-x-px" />}
          </RoundButton>
          <RoundButton label="Back to the start of the lap" className="max-[430px]:hidden" onClick={() => runtime.watch()}><RotateCcw size={18} /></RoundButton>
          <Segments label="Playback speed" value={state.rate} options={RATES} onChange={(rate) => runtime.set({ rate })} className="hidden sm:flex" />
          <button
            type="button"
            aria-label={`Camera: ${CAMERAS.find((camera) => camera.value === state.camera)?.label}. Change it`}
            onClick={() => nextCamera(runtime)}
            className="flex h-11 items-center gap-2 rounded-full bg-[#0a0908]/72 px-3.5 text-[14px] font-semibold text-warm-100 ring-1 ring-white/10 outline-none focus-visible:outline-2 focus-visible:outline-flame-light sm:hidden"
          >
            <CameraIcon size={17} />
            {CAMERAS.find((camera) => camera.value === state.camera)?.label}
          </button>
          <Segments label="Camera" value={state.camera} options={CAMERAS} onChange={(camera) => (camera === "cinema" ? runtime.film(true) : runtime.set({ camera }))} className="hidden sm:flex" />
          <button
            type="button"
            aria-pressed={pretend !== null}
            aria-label={raining ? "Make it rain" : "Make it dry"}
            title={raining ? "Make it rain (R)" : "Make it dry (R)"}
            onClick={() => changeWeather(runtime)}
            className={`flex h-11 min-w-11 items-center justify-center gap-2 rounded-full text-[13px] font-semibold ring-1 ring-white/10 outline-none transition-[background-color,transform] duration-150 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-flame-light sm:rounded-control lg:px-4 ${
              pretend ? "bg-warm-100 text-[#1a1210]" : "bg-[#0a0908]/72 text-warm-100 hover:bg-white/14"
            }`}
          >
            <WeatherIcon size={18} aria-hidden="true" />
            <span className="hidden lg:inline">{raining ? "Make it rain" : "Make it dry"}</span>
          </button>
          <span className="flex-1" />
          <Segments label="Colour on the road" value={state.paint} options={PAINTS} onChange={(paint) => runtime.set({ paint })} className="hidden lg:flex" />
          <div className="sm:hidden"><MainButton className="max-[430px]:px-4" onClick={onDrive}>Drive it</MainButton></div>
        </div>
      </div>
    </div>
  );
}
