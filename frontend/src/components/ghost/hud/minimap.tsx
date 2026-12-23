"use client";

import { useMemo, useRef } from "react";

import { dominance } from "@/lib/ghost/lap";
import type { GhostRuntime } from "../runtime";
import { useEachFrame, useGhost } from "./shared";

const BOX = 100;
const SLICES = 72;

/**
 * The circuit from above, north up, with every car on it.
 *
 * The line takes the colour of whichever car on track was quickest through each
 * stretch, so it answers "where was the lap won?" at a glance.
 */
export function Minimap({ runtime, className = "" }: { runtime: GhostRuntime; className?: string }) {
  const state = useGhost(runtime);
  const { road } = runtime;
  const dots = useRef(new Map<string, SVGGElement>());
  const place = useMemo(() => {
    const width = road.max.x - road.min.x;
    const height = road.max.z - road.min.z;
    const scale = (BOX - 12) / Math.max(width, height);
    const x0 = (BOX - width * scale) / 2 - road.min.x * scale;
    const y0 = (BOX - height * scale) / 2 - road.min.z * scale;
    return (x: number, z: number): [number, number] => [x0 + x * scale, y0 + z * scale];
  }, [road]);

  const slices = useMemo(() => {
    const out: string[] = [];
    for (let k = 0; k < SLICES; k += 1) {
      const from = Math.floor((k * road.count) / SLICES);
      const to = Math.floor(((k + 1) * road.count) / SLICES);
      const jump = Math.max(1, Math.round(9 / road.spacing));
      const points: string[] = [];
      for (let i = from; i < to + jump; i += jump) {
        const at = (Math.min(i, to) % road.count) * 3;
        const [x, y] = place(road.center[at], road.center[at + 2]);
        points.push(`${x.toFixed(1)} ${y.toFixed(1)}`);
      }
      out.push(`M${points.join("L")}`);
    }
    return out;
  }, [road, place]);

  const cars = [runtime.guest, runtime.you, ...runtime.actors].filter(
    (actor) => actor && (actor.id === state.hero || state.visible.includes(actor.id)),
  ).filter((actor) => actor !== null);
  const driving = state.mode === "countdown" || state.mode === "drive";
  const winners = driving || cars.length < 2 ? null : dominance(cars.map((actor) => actor.player), SLICES);

  useEachFrame(runtime, () => {
    for (const actor of runtime.onTrack()) {
      const [x, y] = place(actor.frame.x, actor.frame.z);
      dots.current.get(actor.id)?.setAttribute("transform", `translate(${x.toFixed(2)} ${y.toFixed(2)})`);
    }
  });

  return (
    <svg
      viewBox={`0 0 ${BOX} ${BOX}`}
      className={className}
      role="img"
      aria-label={
        winners
          ? `Track map. Quickest through each part: ${cars
              .map((actor, k) => `${actor.name}, ${Math.round((winners.filter((w) => w === k).length / SLICES) * 100)}%`)
              .join("; ")}.`
          : "Track map"
      }
    >
      <path d={slices.join("")} fill="none" stroke="#0a0908" strokeOpacity={0.75} strokeWidth={5} strokeLinejoin="round" strokeLinecap="round" />
      {slices.map((d, k) => (
        <path
          key={k}
          d={d}
          fill="none"
          stroke={winners ? cars[winners[k]].color : "#c9c0b4"}
          strokeWidth={2.1}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      ))}
      {[...cars].reverse().map((actor) => (
        <g
          key={actor.id}
          ref={(node) => {
            if (node) dots.current.set(actor.id, node);
            else dots.current.delete(actor.id);
          }}
        >
          <circle r={actor.id === state.hero ? 3.4 : 2.5} fill={actor.color} stroke="#0a0908" strokeWidth={1} />
          {actor.id === state.hero && <circle r={5.4} fill="none" stroke="#f6f1ea" strokeWidth={0.8} />}
        </g>
      ))}
    </svg>
  );
}
