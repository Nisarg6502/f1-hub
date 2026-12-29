"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowLeft, Clapperboard, Play, Volume2, VolumeX } from "lucide-react";

import { forShow, isRaining, otherWeather } from "@/lib/ghost/conditions";
import { formatLap } from "@/lib/ghost/lap";
import { outlinePath, speedPaths } from "@/lib/ghost/speed-color";
import type { GhostLap, GhostManifestEntry } from "@/lib/ghost/types";
import type { GhostRuntime } from "../runtime";
import { EnginePicker } from "./engine-picker";
import { MainButton, QuietButton, Toggle, useDismiss, useGhost } from "./shared";

/** The circuit drawing itself while the 3D world is built. */
export function Loading({ entry, status }: { entry: GhostManifestEntry; status: string }) {
  return (
    <div className="absolute inset-0 grid place-items-center bg-background px-6">
      <div className="w-full max-w-[460px] text-center">
        <svg viewBox="-20 -20 1040 1040" className="mx-auto w-[min(70vw,44vh)]" aria-hidden="true">
          <path d={outlinePath(entry.outline)} fill="none" stroke="#2a231d" strokeWidth={13} strokeLinejoin="round" />
          <path
            d={outlinePath(entry.outline)}
            pathLength={1}
            className="ghost-draw"
            fill="none"
            stroke="#ff7a3d"
            strokeWidth={13}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </svg>
        <p className="mt-6 font-headline text-3xl font-bold text-warm-100">{entry.circuitName}</p>
        <p className="mt-2 text-warm-300" role="status">{status}</p>
      </div>
    </div>
  );
}

/** When there is no 3D to show. Everything said here is still true without it. */
export function Unavailable({ entry, title, children, onRetry }: {
  entry: GhostManifestEntry; title: string; children: ReactNode; onRetry?: () => void;
}) {
  return (
    <div className="absolute inset-0 flex overflow-y-auto bg-background px-6 py-10">
      <div className="m-auto w-full max-w-[520px]">
        <svg viewBox="-20 -20 1040 1040" className="mx-auto w-[min(70vw,38vh)]" aria-hidden="true">
          {speedPaths(entry.outline).map((group) => (
            <path key={group.color} d={group.d} fill="none" stroke={group.color} strokeWidth={15} strokeLinecap="round" />
          ))}
        </svg>
        <h1 className="mt-6 font-headline text-3xl font-bold text-warm-100">{title}</h1>
        <p className="mt-3 text-warm-200">{children}</p>
        <p className="mt-3 text-warm-200">
          {entry.pole.given} {entry.pole.family} took pole here in {formatLap(entry.pole.seconds)}, reaching {entry.topSpeed} km/h.
        </p>
        <div className="mt-6 flex gap-3">
          {onRetry && <MainButton onClick={onRetry}>Try again</MainButton>}
          <Link href="/ghost" className="inline-flex min-h-12 items-center gap-2 rounded-control bg-white/10 px-5 font-semibold text-warm-100 ring-1 ring-white/12 hover:bg-white/18">
            <ArrowLeft size={18} />All ghost laps
          </Link>
        </div>
      </div>
    </div>
  );
}

/**
 * Where the cars' positions come from. Some laps have stretches F1's feed never
 * recorded, 29 seconds of pole at Suzuka among them, and those are not the car's own.
 */
function Provenance({ laps }: { laps: readonly GhostLap[] }) {
  const froze = laps
    .map((lap) => ({ family: lap.family, seconds: Math.round(lap.filled.reduce((sum, [from, to]) => sum + to - from, 0)) }))
    .filter((lap) => lap.seconds >= 1)
    .sort((a, b) => b.seconds - a.seconds);
  if (froze.length === 0) return <>Every car is where its own GPS and telemetry put it.</>;
  const [most, ...others] = froze;
  return (
    <>
      Cars are where their own GPS and telemetry put them, except where F1&rsquo;s feed froze:{" "}
      {most.seconds} {most.seconds === 1 ? "second" : "seconds"} of {most.family}&rsquo;s lap
      {others.length > 0 && <> and shorter stretches of {others.length === 1 ? `${others[0].family}\u2019s` : `${others.length} others`}</>}{" "}
      {most.seconds === 1 && others.length === 0 ? "is" : "are"} estimated from rivals at the same place.
    </>
  );
}

export function TitleCard({
  runtime, entry, muted, onMute, onWatch, onFilm, onDrive,
}: {
  runtime: GhostRuntime;
  entry: GhostManifestEntry;
  muted: boolean;
  onMute: () => void;
  onWatch: () => void;
  onFilm: () => void;
  onDrive: () => void;
}) {
  const state = useGhost(runtime);
  const { guest } = runtime;
  const { pole } = entry;
  const pretend = forShow(state.weather);
  return (
    <div className="absolute inset-0 flex items-end bg-gradient-to-t from-[#0a0908]/92 via-[#0a0908]/35 to-[#0a0908]/25">
      <Link
        href="/ghost"
        className="absolute left-4 top-[max(14px,env(safe-area-inset-top))] inline-flex h-11 items-center gap-2 rounded-full bg-[#0a0908]/72 pl-3 pr-4 font-semibold text-warm-100 ring-1 ring-white/10 outline-none hover:bg-white/14 focus-visible:outline-2 focus-visible:outline-flame-light sm:left-8 sm:top-8 short:top-3"
      >
        <ArrowLeft size={18} />All laps
      </Link>
      <div className="w-full max-w-[1120px] px-5 pb-[max(28px,env(safe-area-inset-bottom))] sm:px-10 sm:pb-12 short:pb-5">
        <h1 className="anim-rise max-w-[780px] font-headline text-[clamp(42px,7vw,96px)] font-extrabold leading-[0.9] tracking-[-0.035em] text-warm-100 [text-wrap:balance] short:text-[46px]">
          {entry.raceName}
        </h1>
        <p className="mt-5 max-w-[54ch] text-[17px] leading-relaxed text-warm-200 sm:text-lg short:mt-3 short:max-w-[76ch] short:text-base">
          {guest ? (
            <>
              <strong className="text-warm-100">{guest.label} sent you a lap: {formatLap(guest.player.seconds)}.</strong>{" "}
              It is out there now, on the same road as {pole.family}&rsquo;s pole. Go and beat it.
            </>
          ) : (
            <>
              {pole.given} {pole.family}&rsquo;s pole lap, <span className="tabular-nums text-warm-100">{formatLap(pole.seconds)}</span>,{" "}
              {isRaining(runtime.conditions, "real") && "set in the rain, "}
              with the rest of qualifying on the road beside it. <Provenance laps={runtime.payload.laps} />
              {runtime.hasWingZones && " No feed says when the wings move, so they open where the FIA\u2019s map allows it and the driver is flat out."}
            </>
          )}
          {pretend && ` ${pretend}: the times are real.`}
        </p>
        <div className="mt-7 flex flex-wrap items-center gap-3 short:mt-4">
          {guest ? (
            <>
              <MainButton onClick={onDrive}>Race {guest.label}</MainButton>
              <QuietButton onClick={onWatch}><Play size={18} />Watch the laps</QuietButton>
            </>
          ) : (
            <>
              <MainButton onClick={onWatch}><Play size={18} />Watch the lap</MainButton>
              <QuietButton onClick={onDrive}>Drive against it</QuietButton>
            </>
          )}
          <QuietButton onClick={onFilm}><Clapperboard size={18} />See it as a film</QuietButton>
          <button
            type="button"
            aria-pressed={!muted}
            onClick={onMute}
            className="inline-flex min-h-12 items-center gap-2 rounded-control px-3 text-[15px] text-warm-200 outline-none hover:text-warm-100 focus-visible:outline-2 focus-visible:outline-flame-light"
          >
            {muted ? <VolumeX size={18} /> : <Volume2 size={18} />}
            Sound {muted ? "off" : "on"}
          </button>
          {!muted && <EnginePicker plain runtime={runtime} />}
          {!muted && (
            <Link href="/ghost#recordings" className="inline-flex min-h-12 items-center px-1 text-[13px] text-warm-200 underline decoration-white/25 underline-offset-4 outline-none hover:text-warm-100 focus-visible:outline-2 focus-visible:outline-flame-light">
              Who recorded the engines
            </Link>
          )}
        </div>
        {state.best && (
          <p className="mt-5 text-[15px] text-warm-200">
            Your best here is <span className="font-semibold tabular-nums text-flame-light">{formatLap(state.best.seconds)}</span>.
          </p>
        )}
      </div>
    </div>
  );
}

function Key({ children }: { children: ReactNode }) {
  return <kbd className="inline-grid h-7 min-w-7 place-items-center rounded-chip bg-white/12 px-1.5 font-body text-[13px] font-semibold text-warm-100">{children}</kbd>;
}

/** Shown before the first drive: what the buttons do, and how much help you get. */
export function DriveBriefing({ runtime, touch, onStart, onBack }: {
  runtime: GhostRuntime; touch: boolean; onStart: () => void; onBack: () => void;
}) {
  const state = useGhost(runtime);
  useDismiss(onBack);
  const rain = otherWeather(runtime.conditions) === "rain";
  return (
    <div className="absolute inset-0 flex overflow-y-auto bg-[#0a0908]/60 p-4 short:p-2">
      <section role="dialog" aria-modal="true" aria-labelledby="ghost-briefing" className="anim-rise m-auto w-full max-w-[460px] rounded-panel bg-[#0f0d0b]/95 p-6 ring-1 ring-white/12 sm:p-8 short:max-w-[760px] short:p-5">
        <h2 id="ghost-briefing" className="font-headline text-3xl font-bold leading-tight text-warm-100 short:text-2xl">
          One flying lap against {state.target === runtime.pole.id ? runtime.pole.player.lap.family : runtime.target.label}
        </h2>
        <p className="mt-3 text-warm-200 short:mt-1.5 short:text-[15px]">
          You both cross the line together when the lights go out. Afterwards your time goes into the real qualifying order.
        </p>
        <div className="mt-5 text-[15px] leading-8 text-warm-200 short:mt-1">
          {touch ? (
            <>Drag anywhere on the left to steer. The throttle is automatic, and the brake is on the right.</>
          ) : (
            <><Key>←</Key> <Key>→</Key> steer, <Key>↑</Key> throttle, <Key>↓</Key> brake. <Key>R</Key> if you get lost. A gamepad works too.</>
          )}
        </div>
        <div className="mt-5 grid gap-2 short:mt-2 short:grid-cols-2">
          <Toggle
            label="Brake for me"
            hint="Slows in time for every corner. Braking later than it does is how you find time."
            checked={state.autoBrake}
            onChange={(autoBrake) => runtime.set({ autoBrake })}
          />
          <Toggle
            label="Help me steer"
            hint="Leans towards the racing line. Let go and it gets you round, just not quickly."
            checked={state.steerHelp}
            onChange={(steerHelp) => runtime.set({ steerHelp })}
          />
          <Toggle
            label={rain ? "Make it rain" : "Make it dry"}
            hint={rain ? "Only for show: the car grips as it did in the dry." : "Only for show: the car grips as it did in the wet."}
            checked={state.weather !== "real"}
            onChange={(on) => runtime.set({ weather: on ? otherWeather(runtime.conditions) : "real" })}
          />
        </div>
        <EnginePicker plain runtime={runtime} className="mt-2 -ml-3 short:mt-1" />
        <div className="mt-6 flex gap-3 short:mt-3">
          <MainButton autoFocus className="flex-1" onClick={onStart}>Start</MainButton>
          <QuietButton onClick={onBack}>Back</QuietButton>
        </div>
      </section>
    </div>
  );
}

/** Whatever pauses the drive also carries on with it. */
const PAUSE_KEYS = ["Escape", "KeyP"] as const;

export function PauseCard({ runtime, onResume, onRestart, onLeave }: {
  runtime: GhostRuntime; onResume: () => void; onRestart: () => void; onLeave: () => void;
}) {
  const state = useGhost(runtime);
  useDismiss(onResume, PAUSE_KEYS);
  return (
    <div className="absolute inset-0 flex overflow-y-auto bg-[#0a0908]/70 p-4 short:p-2">
      <section role="dialog" aria-modal="true" aria-labelledby="ghost-paused" className="m-auto w-full max-w-[400px] rounded-panel bg-[#0f0d0b]/95 p-6 ring-1 ring-white/12 sm:p-8 short:max-w-[720px] short:p-5">
        <h2 id="ghost-paused" className="font-headline text-3xl font-bold text-warm-100">Paused</h2>
        <div className="mt-5 grid gap-2 short:mt-3 short:grid-cols-2">
          <Toggle label="Brake for me" hint="Slows in time for every corner." checked={state.autoBrake} onChange={(autoBrake) => runtime.set({ autoBrake })} />
          <Toggle label="Help me steer" hint="Leans towards the racing line." checked={state.steerHelp} onChange={(steerHelp) => runtime.set({ steerHelp })} />
        </div>
        <div className="mt-5 grid gap-2.5 short:mt-3 short:grid-cols-3">
          <MainButton autoFocus onClick={onResume}>Carry on</MainButton>
          <QuietButton onClick={onRestart}>Start the lap again</QuietButton>
          <QuietButton onClick={onLeave}>Stop driving</QuietButton>
        </div>
      </section>
    </div>
  );
}
