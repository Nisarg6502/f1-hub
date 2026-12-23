"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { formatGap, formatLap } from "@/lib/ghost/lap";
import type { Actor, GhostRuntime } from "../runtime";
import { useEachFrame, useGhost } from "./shared";

const TOP_SPEED = 360;
const INK = "rgba(201,192,180,";

interface Hover {
  x: number;
  s: number;
}

/**
 * The lap laid out flat: speed for every car on track, and the gap underneath.
 *
 * Distance runs along the bottom rather than time, so the same corner is at the
 * same place in every trace. Drag anywhere to go there.
 */
export function Timeline({ runtime, className = "" }: { runtime: GhostRuntime; className?: string }) {
  const state = useGhost(runtime);
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [hover, setHover] = useState<Hover | null>(null);
  const dragging = useRef(false);
  /** Whole seconds into the lap, for the slider's value. */
  const [second, setSecond] = useState(0);
  const shown = useRef(0);
  const { length } = runtime.road;

  const cars = useMemo(
    () =>
      [state.hero, ...state.visible.filter((id) => id !== state.hero)]
        .map((id) => runtime.find(id))
        .filter((actor): actor is Actor => actor !== null),
    [runtime, state.hero, state.visible],
  );

  useEffect(() => {
    const node = box.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSize({ width: Math.round(width), height: Math.round(height) });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const node = canvas.current;
    const { width, height } = size;
    if (!node || width < 10 || cars.length === 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    node.width = width * dpr;
    node.height = height * dpr;
    const draw = node.getContext("2d");
    if (!draw) return;
    draw.scale(dpr, dpr);
    draw.clearRect(0, 0, width, height);
    const font = getComputedStyle(node).fontFamily;
    const split = cars.length > 1 && height > 84;
    const speedBottom = split ? height * 0.66 : height - 2;
    const top = 16;
    const y = (kmh: number) => speedBottom - (kmh / TOP_SPEED) * (speedBottom - top);

    draw.font = `500 11px ${font}`;
    draw.textBaseline = "middle";
    for (const kmh of [100, 200, 300]) {
      draw.strokeStyle = `${INK}0.13)`;
      draw.lineWidth = 1;
      draw.beginPath();
      draw.moveTo(0, Math.round(y(kmh)) + 0.5);
      draw.lineTo(width, Math.round(y(kmh)) + 0.5);
      draw.stroke();
    }

    // Corner names, left out where they would run into each other.
    let clear = 34;
    draw.textBaseline = "alphabetic";
    for (const corner of [...runtime.payload.track.corners].sort((a, b) => a.s_m - b.s_m)) {
      if (!corner.name) continue;
      const x = (corner.s_m / length) * width;
      const wide = draw.measureText(corner.name).width;
      if (x - wide / 2 < clear || x + wide / 2 > width - 4) continue;
      clear = x + wide / 2 + 14;
      draw.fillStyle = `${INK}0.72)`;
      draw.fillText(corner.name, x - wide / 2, 10);
    }

    const count = Math.max(60, Math.round(width / 2));
    const times = cars.map((actor) =>
      Float64Array.from({ length: count + 1 }, (_, k) => actor.player.timeAt((length * k) / count)),
    );
    for (let c = cars.length - 1; c >= 0; c -= 1) {
      draw.beginPath();
      for (let k = 0; k <= count; k += 1) draw.lineTo((k / count) * width, y(cars[c].player.speedAt(times[c][k])));
      draw.strokeStyle = cars[c].color;
      draw.globalAlpha = c === 0 ? 1 : 0.62;
      draw.lineWidth = c === 0 ? 2.25 : 1.4;
      draw.lineJoin = "round";
      draw.stroke();
    }
    draw.globalAlpha = 1;
    draw.textBaseline = "middle";
    for (const kmh of [100, 200, 300]) {
      draw.fillStyle = "rgba(10,9,8,.72)";
      draw.fillRect(0, y(kmh) - 7, 24, 14);
      draw.fillStyle = `${INK}0.8)`;
      draw.fillText(String(kmh), 2, y(kmh) + 0.5);
    }

    if (split) {
      const low = speedBottom + 12;
      const high = height - 3;
      let reach = 0.1;
      for (let c = 1; c < cars.length; c += 1) {
        for (let k = 0; k <= count; k += 1) reach = Math.max(reach, Math.abs(times[c][k] - times[0][k]));
      }
      let least = 0;
      let most = 0;
      for (let c = 1; c < cars.length; c += 1) {
        for (let k = 0; k <= count; k += 1) {
          least = Math.min(least, times[c][k] - times[0][k]);
          most = Math.max(most, times[c][k] - times[0][k]);
        }
      }
      const range = Math.max(0.1, most - least);
      // Behind is down, as it is on the road.
      const gy = (gap: number) => low + ((gap - least) / range) * (high - low);
      draw.strokeStyle = cars[0].color;
      draw.globalAlpha = 0.9;
      draw.lineWidth = 1;
      draw.beginPath();
      draw.moveTo(0, gy(0));
      draw.lineTo(width, gy(0));
      draw.stroke();
      for (let c = cars.length - 1; c >= 1; c -= 1) {
        draw.beginPath();
        for (let k = 0; k <= count; k += 1) draw.lineTo((k / count) * width, gy(times[c][k] - times[0][k]));
        draw.strokeStyle = cars[c].color;
        draw.globalAlpha = 0.95;
        draw.lineWidth = 1.6;
        draw.stroke();
      }
      draw.globalAlpha = 1;
      const note = `Gap to ${cars[0].label}, up to ${reach.toFixed(2)} s`;
      const wide = draw.measureText(note).width;
      draw.fillStyle = "rgba(10,9,8,.72)";
      draw.fillRect(width - wide - 8, high - 13, wide + 8, 14);
      draw.fillStyle = `${INK}0.8)`;
      draw.fillText(note, width - wide - 4, high - 5.5);
    }
  }, [cars, size, length, runtime]);

  useEachFrame(runtime, () => {
    const now = Math.round(Math.min(runtime.hero.player.seconds, Math.max(0, runtime.t)));
    if (now !== shown.current) {
      shown.current = now;
      setSecond(now);
    }
    if (!cursor.current) return;
    const s = Math.min(length, Math.max(0, runtime.hero.sample.s));
    cursor.current.style.transform = `translateX(${((s / length) * size.width).toFixed(1)}px)`;
  });

  const at = (event: React.PointerEvent): Hover => {
    const rect = box.current!.getBoundingClientRect();
    const x = Math.min(rect.width, Math.max(0, event.clientX - rect.left));
    return { x, s: (x / Math.max(1, rect.width)) * length };
  };
  const { hero } = runtime;

  return (
    <div
      ref={box}
      role="slider"
      tabIndex={0}
      aria-label="Position in the lap"
      aria-valuemin={0}
      aria-valuemax={Math.round(hero.player.seconds)}
      aria-valuenow={second}
      aria-valuetext={`${second} of ${Math.round(hero.player.seconds)} seconds`}
      className={`relative cursor-ew-resize touch-none select-none rounded-chip outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-flame-light ${className}`}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 5 : 1;
        if (event.key === "ArrowLeft") runtime.windBy(-step);
        else if (event.key === "ArrowRight") runtime.windBy(step);
        else if (event.key === "Home") runtime.windTo(-1);
        else if (event.key === "End") runtime.windTo(hero.player.seconds);
        else return;
        event.preventDefault();
        event.stopPropagation();
      }}
      onPointerDown={(event) => {
        dragging.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        const spot = at(event);
        setHover(spot);
        runtime.windToPlace(spot.s);
      }}
      onPointerMove={(event) => {
        const spot = at(event);
        setHover(spot);
        // Stay with the pointer, unless this is only the click's own jitter.
        if (dragging.current && Math.abs(event.movementX) > 1) runtime.windToPlace(spot.s, 0.15);
      }}
      onPointerUp={(event) => {
        dragging.current = false;
        if (event.pointerType !== "mouse") setHover(null);
      }}
      onPointerCancel={() => {
        dragging.current = false;
        setHover(null);
      }}
      onPointerLeave={() => {
        if (!dragging.current) setHover(null);
      }}
    >
      <canvas ref={canvas} className="absolute inset-0 size-full" aria-hidden="true" />
      <div ref={cursor} className="pointer-events-none absolute inset-y-0 left-0" aria-hidden="true">
        <div className="absolute inset-y-0 -left-px w-0.5 rounded-full bg-warm-100" />
        <div className="absolute -left-[5px] top-[13px] size-2.5 rounded-full bg-warm-100 ring-2 ring-[#0a0908]" />
      </div>
      {hover && size.width > 0 && (
        <>
          <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 w-px bg-white/45" style={{ left: hover.x }} />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute bottom-full z-10 mb-2 min-w-[168px] rounded-control bg-[#14110e] px-3 py-2 text-[12px] text-warm-200 shadow-xl ring-1 ring-white/14"
            style={{ left: Math.min(size.width - 172, Math.max(0, hover.x - 84)) }}
          >
            <div className="mb-1 tabular-nums">{formatLap(hero.player.timeAt(hover.s))}</div>
            {cars.slice(0, 6).map((actor) => {
              const t = actor.player.timeAt(hover.s);
              return (
                <div key={actor.id} className="flex items-center gap-2 leading-5">
                  <span className="h-3 w-1 rounded-full" style={{ background: actor.color }} />
                  <span className="w-8 font-bold text-warm-100">{actor.label}</span>
                  <span className="flex-1 text-right tabular-nums">{Math.round(actor.player.speedAt(t))} km/h</span>
                  <span className="w-12 text-right tabular-nums">
                    {actor === hero ? "" : formatGap(t - hero.player.timeAt(hover.s))}
                  </span>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
