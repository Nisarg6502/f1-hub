"use client";

import { useEffect, useRef, useState } from "react";
import { Pause, RotateCcw } from "lucide-react";

import { forShow } from "@/lib/ghost/conditions";
import { formatGap, formatLap } from "@/lib/ghost/lap";
import { TOUCH_REACH, type DriveControls } from "../controls";
import type { GhostAudio } from "../audio";
import { lightsLit, type GhostRuntime, type SplitEvent } from "../runtime";
import { Instruments } from "./instruments";
import { Minimap } from "./minimap";
import { RoundButton, useEachFrame, useGhost, write } from "./shared";

const AHEAD = "#58e08a";
const BEHIND = "#ff8a7a";

/** Five reds, then nothing: the start, as F1 does it. */
function StartLights({ runtime, audio }: { runtime: GhostRuntime; audio: GhostAudio }) {
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef(-1);
  useEachFrame(runtime, () => {
    const counting = runtime.state.mode === "countdown";
    const lit = counting ? lightsLit(runtime.t) : 0;
    if (!box.current || lit === shown.current) return;
    if (lit > shown.current && lit > 0) audio.lamp();
    shown.current = lit;
    box.current.style.opacity = counting ? "1" : "0";
    Array.from(box.current.children).forEach((lamp, k) => {
      const on = k < lit;
      (lamp as HTMLElement).style.background = on ? "#ff2418" : "#1b1512";
      (lamp as HTMLElement).style.boxShadow = on ? "0 0 34px 6px rgba(255,36,24,.55)" : "inset 0 2px 6px rgba(0,0,0,.6)";
    });
  });
  return (
    <div ref={box} aria-hidden="true" className="flex justify-center gap-3 transition-opacity duration-500 sm:gap-4">
      {[0, 1, 2, 3, 4].map((k) => (
        <span key={k} className="size-9 rounded-full ring-1 ring-white/16 sm:size-14" style={{ background: "#1b1512" }} />
      ))}
    </div>
  );
}

function TouchPad({ controls }: { controls: DriveControls }) {
  const knob = useRef<HTMLDivElement>(null);
  const base = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; id: number } | null>(null);

  const steerTo = (event: React.PointerEvent) => {
    if (!start.current || start.current.id !== event.pointerId) return;
    const pull = Math.max(-1, Math.min(1, (event.clientX - start.current.x) / TOUCH_REACH));
    controls.steerBy(pull);
    if (knob.current) knob.current.style.transform = `translateX(${pull * TOUCH_REACH}px)`;
  };
  const release = (event: React.PointerEvent) => {
    if (start.current?.id !== event.pointerId) return;
    start.current = null;
    controls.steerBy(0);
    if (knob.current) knob.current.style.transform = "none";
    if (base.current) base.current.style.opacity = "0.4";
  };

  return (
    <>
      <div
        className="absolute bottom-0 left-0 h-[58%] w-[64%] touch-none select-none"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          start.current = { x: event.clientX, id: event.pointerId };
          if (base.current) {
            const rect = event.currentTarget.getBoundingClientRect();
            const x = Math.max(TOUCH_REACH + 30, Math.min(rect.width - 40, event.clientX - rect.left));
            const y = Math.min(rect.height - 60, event.clientY - rect.top);
            base.current.style.left = `${x}px`;
            base.current.style.top = `${y}px`;
            base.current.style.opacity = "1";
          }
        }}
        onPointerMove={steerTo}
        onPointerUp={release}
        onPointerCancel={release}
      >
        <div
          ref={base}
          className="pointer-events-none absolute left-[118px] top-[calc(100%-112px)] grid h-16 w-[196px] -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-white/10 opacity-40 ring-1 ring-white/20 transition-opacity duration-200"
        >
          <div ref={knob} className="size-14 rounded-full bg-warm-100/85" />
        </div>
      </div>
      <button
        type="button"
        aria-label="Brake"
        className="absolute bottom-[max(40px,env(safe-area-inset-bottom))] right-6 grid size-24 touch-none select-none place-items-center rounded-full bg-[#ff4a36]/28 font-bold text-warm-100 ring-1 ring-[#ff8a7a]/60 active:bg-[#ff4a36]/60"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          controls.brakeBy(true);
        }}
        onPointerUp={() => controls.brakeBy(false)}
        onPointerCancel={() => controls.brakeBy(false)}
        onContextMenu={(event) => event.preventDefault()}
      >
        Brake
      </button>
    </>
  );
}

export function DriveHud({
  runtime, controls, audio, touch, onPause,
}: {
  runtime: GhostRuntime;
  controls: DriveControls;
  audio: GhostAudio;
  touch: boolean;
  onPause: () => void;
}) {
  const state = useGhost(runtime);
  const pretend = forShow(state.weather);
  const clock = useRef<HTMLSpanElement>(null);
  const delta = useRef<HTMLSpanElement>(null);
  const behind = useRef<HTMLDivElement>(null);
  const speed = useRef<HTMLSpanElement>(null);
  const warning = useRef<HTMLDivElement>(null);
  const hint = useRef<HTMLDivElement>(null);
  const [split, setSplit] = useState<SplitEvent | null>(null);
  const wait = useRef(0);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = runtime.onDriveEvents({
      split: (event) => {
        setSplit(event);
        if (event.delta !== null) audio.split(event.delta <= 0);
        clearTimeout(timer);
        timer = setTimeout(() => setSplit(null), 3600);
      },
      impact: (hit) => {
        audio.thud(hit);
        navigator.vibrate?.(Math.min(90, 20 + hit * 3));
      },
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [runtime, audio]);

  useEachFrame(runtime, (dt) => {
    write(clock.current, formatLap(Math.max(0, runtime.t)));
    if (speed.current) write(speed.current, String(Math.round(runtime.hero.sample.speed)));
    const car = runtime.car;
    if (warning.current) warning.current.style.opacity = car?.onGrass ? "1" : "0";
    if (hint.current) hint.current.style.opacity = runtime.t < 6 ? "1" : "0";
    wait.current -= dt;
    if (wait.current > 0 || !delta.current) return;
    wait.current = 0.1;
    if (behind.current) behind.current.style.opacity = runtime.t < 1.5 ? "0" : "1";
    if (runtime.t < 1.5) return;
    const gap = runtime.driveDelta();
    delta.current.style.color = gap <= 0 ? AHEAD : BEHIND;
    write(delta.current, formatGap(gap, 2));
  });

  return (
    <div className="absolute inset-0">
      <div className="pointer-events-none absolute inset-x-0 top-0 h-52 bg-gradient-to-b from-[#0a0908]/70 to-transparent" />
      {touch && <TouchPad controls={controls} />}

      <div className="pointer-events-none absolute inset-x-0 top-[max(16px,env(safe-area-inset-top))] flex flex-col items-center gap-1 text-center">
        <span ref={clock} className="font-headline text-[44px] font-extrabold leading-none tabular-nums tracking-[-0.02em] text-warm-100 sm:text-[58px]">0.000</span>
        <div ref={behind} className="flex h-8 items-baseline gap-2 text-[14px] text-warm-200 transition-opacity duration-300" style={{ opacity: 0 }}>
          <span ref={delta} className="text-[20px] font-bold tabular-nums sm:text-[24px]" />
          to {state.target === runtime.pole.id ? runtime.pole.player.lap.family : runtime.target.label}
        </div>
        {touch && (
          <span className="mt-1 text-[15px] font-semibold text-warm-100">
            <span ref={speed} className="tabular-nums">0</span> km/h
          </span>
        )}
        {pretend && <span className="text-[13px] text-warm-200">{pretend}, same grip</span>}
        {split && (
          <div
            key={`${split.sector}-${split.seconds}`}
            className="anim-rise mt-2 flex items-center gap-3 rounded-control bg-[#0a0908]/78 px-4 py-2 text-[15px] font-semibold text-warm-100 ring-1 ring-white/12"
          >
            <span>Sector {split.sector}</span>
            <span className="tabular-nums">{split.seconds.toFixed(3)}</span>
            {split.delta !== null && (
              <span className="tabular-nums" style={{ color: split.delta <= 0 ? AHEAD : BEHIND }}>{formatGap(split.delta)}</span>
            )}
          </div>
        )}
        <div className="mt-5">
          <StartLights runtime={runtime} audio={audio} />
        </div>
      </div>

      <Minimap runtime={runtime} className="pointer-events-none absolute left-4 top-[max(16px,env(safe-area-inset-top))] w-[92px] sm:left-6 sm:top-6 sm:w-[170px] short:w-[96px]" />
      <div className="absolute right-4 top-[max(16px,env(safe-area-inset-top))] flex gap-2 sm:right-6 sm:top-6">
        <RoundButton label="Put me back on the road" onClick={() => runtime.recover()}><RotateCcw size={18} /></RoundButton>
        <RoundButton label="Pause" onClick={onPause}><Pause size={18} /></RoundButton>
      </div>

      <div
        ref={warning}
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-[46%] -translate-x-1/2 rounded-control bg-[#0a0908]/78 px-4 py-2 font-semibold text-[#ffd27a] ring-1 ring-[#ffd27a]/40 transition-opacity duration-150"
        style={{ opacity: 0 }}
      >
        Off track
      </div>
      {!touch && (
        <>
          <Instruments runtime={runtime} className="pointer-events-none absolute bottom-8 left-1/2 -translate-x-1/2 [text-shadow:0_1px_14px_rgba(0,0,0,.6)]" />
          <div ref={hint} className="pointer-events-none absolute bottom-8 left-6 max-w-[230px] text-[13px] leading-relaxed text-warm-200 transition-opacity duration-700">
            Arrow keys or WASD to drive. C changes camera, R puts you back on the road, Esc pauses.
          </div>
        </>
      )}
      {touch && (
        <div ref={hint} className="pointer-events-none absolute bottom-[190px] left-6 max-w-[210px] short:bottom-[76px] short:left-[236px] short:max-w-[170px] text-[13px] leading-relaxed text-warm-100 transition-opacity duration-700">
          Drag left and right to steer. The throttle looks after itself.
        </div>
      )}
    </div>
  );
}
