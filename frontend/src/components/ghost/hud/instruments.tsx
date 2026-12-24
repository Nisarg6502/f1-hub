"use client";

import { useMemo, useRef } from "react";

import type { GhostRuntime } from "../runtime";
import { useEachFrame, write } from "./shared";

const LAMPS = 15;

/** Speed, gear, revs and pedals for the car in focus. */
export function Instruments({ runtime, className = "" }: { runtime: GhostRuntime; className?: string }) {
  const speed = useRef<HTMLSpanElement>(null);
  const gear = useRef<HTMLSpanElement>(null);
  const lamps = useRef<HTMLDivElement>(null);
  const throttle = useRef<HTMLDivElement>(null);
  const brake = useRef<HTMLDivElement>(null);
  const lit = useRef(-1);
  const flat = useRef<HTMLSpanElement>(null);

  useEachFrame(runtime, () => {
    const { sample, frame } = runtime.hero;
    if (flat.current) flat.current.style.opacity = frame.front > 0.5 ? "1" : "0.28";
    write(speed.current, String(Math.round(sample.speed)));
    write(gear.current, String(sample.gear));
    if (throttle.current) throttle.current.style.transform = `scaleX(${(sample.throttle / 100).toFixed(3)})`;
    // The feed only says on or off, so that is all this bar ever shows.
    const pressed = runtime.car ? runtime.car.brake : sample.braking ? 1 : 0;
    if (brake.current) brake.current.style.transform = `scaleX(${pressed.toFixed(3)})`;
    const on = Math.round(Math.min(1, Math.max(0, (sample.rpm - 7400) / 4100)) * LAMPS);
    if (on !== lit.current && lamps.current) {
      lit.current = on;
      Array.from(lamps.current.children).forEach((lamp, k) => {
        (lamp as HTMLElement).style.opacity = k < on ? "1" : "0.16";
      });
    }
  });

  return (
    <div className={`w-[230px] select-none ${className}`} aria-hidden="true">
      <div ref={lamps} className="mb-2 flex gap-[3px]">
        {Array.from({ length: LAMPS }, (_, k) => (
          <span
            key={k}
            className="h-1.5 flex-1 rounded-full"
            style={{ opacity: 0.16, background: k < 6 ? "#58e08a" : k < 11 ? "#ff4a36" : "#7d6bff" }}
          />
        ))}
      </div>
      <div className="flex items-end justify-between">
        <div className="flex items-baseline gap-2">
          <span ref={speed} className="font-headline text-[64px] font-extrabold leading-[0.82] tabular-nums tracking-[-0.03em] text-warm-100">0</span>
          <span className="text-[13px] font-medium text-warm-200">km/h</span>
        </div>
        <div className="text-right">
          {runtime.hasWingZones && (
            <span ref={flat} className="mb-2 block whitespace-nowrap text-[11px] font-bold text-[#58e08a] transition-opacity duration-150" style={{ opacity: 0.28 }}>
              {runtime.payload.wings?.slippery ? "Front wing flat" : "Wings flat"}
            </span>
          )}
          <span ref={gear} className="block font-headline text-[40px] font-bold leading-[0.85] tabular-nums text-flame-light">1</span>
        </div>
      </div>
      <div className="mt-3 grid gap-1.5 text-[11px] font-medium text-warm-200">
        {([["Throttle", throttle, "#58e08a"], ["Brake", brake, "#ff4a36"]] as const).map(([label, ref, color]) => (
          <div key={label} className="flex items-center gap-2">
            <span className="w-12">{label}</span>
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/14">
              <div ref={ref} className="h-full origin-left rounded-full" style={{ background: color, transform: "scaleX(0)" }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** The corner the car is at, the way a broadcast names it. */
export function CornerName({ runtime, className = "" }: { runtime: GhostRuntime; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const name = useRef<HTMLSpanElement>(null);
  const speed = useRef<HTMLSpanElement>(null);
  const shown = useRef<number>(-1);
  const corners = useMemo(
    () => runtime.payload.track.corners.filter((corner) => corner.name).sort((a, b) => a.s_m - b.s_m),
    [runtime],
  );
  useEachFrame(runtime, () => {
    if (!box.current) return;
    const { sample, player } = runtime.hero;
    const { length } = runtime.road;
    const s = ((sample.s % length) + length) % length;
    const k = sample.s < 0 ? -1 : corners.findIndex((corner) => s > corner.s_m - 60 && s < corner.s_m + 90);
    if (k === shown.current) return;
    shown.current = k;
    box.current.style.opacity = k < 0 ? "0" : "1";
    box.current.style.transform = k < 0 ? "translateY(6px)" : "none";
    if (k < 0) return;
    write(name.current, corners[k].name);
    write(speed.current, runtime.car ? "" : `${Math.round(player.speedAtDistance(corners[k].s_m))} km/h`);
  });
  if (corners.length === 0) return null;
  return (
    <div
      ref={box}
      aria-hidden="true"
      className={`transition-[opacity,transform] duration-300 ease-out-apex ${className}`}
      style={{ opacity: 0, textShadow: "0 1px 14px rgba(0,0,0,.7)" }}
    >
      <span ref={name} className="block font-headline text-2xl font-bold leading-tight text-warm-100" />
      <span ref={speed} className="text-[13px] font-medium tabular-nums text-warm-200" />
    </div>
  );
}
