"use client";

import { useRef } from "react";
import { Minus, Plus } from "lucide-react";

import { formatGap, formatLap } from "@/lib/ghost/lap";
import type { Actor, GhostRuntime } from "../runtime";
import { PANEL, useEachFrame, useGhost, write } from "./shared";

export function everyone(runtime: GhostRuntime): Actor[] {
  return [runtime.guest, runtime.you, ...runtime.actors]
    .filter((actor): actor is Actor => actor !== null)
    .sort((a, b) => a.player.seconds - b.player.seconds);
}

/**
 * Who is on track and how far apart they are right now.
 *
 * Press a name to follow that car; the button beside it puts a car on track or
 * takes it off. Sorted by lap time, so the order does not jump about while you
 * are reaching for a row.
 */
export function Tower({ runtime, className = "" }: { runtime: GhostRuntime; className?: string }) {
  const state = useGhost(runtime);
  const gaps = useRef(new Map<string, HTMLSpanElement>());
  const wait = useRef(0);
  useEachFrame(runtime, (dt) => {
    // Ten updates a second. Faster than that and thousandths are a blur.
    wait.current -= dt;
    if (wait.current > 0 && runtime.state.playing) return;
    wait.current = 0.1;
    const started = runtime.t > 0.4;
    for (const actor of runtime.onTrack()) {
      const node = gaps.current.get(actor.id) ?? null;
      const hero = actor === runtime.hero;
      write(node, hero ? formatLap(Math.min(Math.max(0, runtime.t), actor.player.seconds)) : started ? formatGap(actor.gap) : "");
    }
  });

  return (
    <ol
      aria-label="Cars on track"
      className={`flex gap-1 overflow-x-auto rounded-tile p-1 [scrollbar-width:none] sm:w-[232px] sm:flex-col sm:overflow-x-hidden sm:bg-[#0a0908]/82 short:w-auto short:flex-row short:overflow-x-auto ${PANEL} ${className}`}
    >
      {everyone(runtime).map((actor) => {
        const hero = state.hero === actor.id;
        const on = hero || state.visible.includes(actor.id);
        return (
          <li
            key={actor.id}
            className={`flex flex-none items-center rounded-control transition-colors duration-150 ${hero ? "bg-white/14" : "hover:bg-white/8"}`}
          >
            <button
              type="button"
              aria-pressed={hero}
              aria-label={`Follow ${actor.name}, ${formatLap(actor.player.seconds)}`}
              onClick={() => runtime.focus(actor.id)}
              className={`flex min-h-10 flex-1 items-center gap-2 rounded-control pl-2 pr-1 text-left outline-none focus-visible:outline-2 focus-visible:outline-flame-light sm:min-h-[34px] ${on ? "" : "opacity-55"}`}
            >
              <span className="h-5 w-1 flex-none rounded-full" style={{ background: actor.color }} />
              <span className="w-9 text-[14px] font-bold text-warm-100">{actor.label}</span>
              <span
                ref={(node) => {
                  if (node) gaps.current.set(actor.id, node);
                  else gaps.current.delete(actor.id);
                }}
                className={`min-w-[58px] flex-1 text-right text-[13px] tabular-nums ${hero ? "font-semibold text-warm-100" : "text-warm-200"}`}
              >
                {on ? "" : formatLap(actor.player.seconds)}
              </span>
            </button>
            <button
              type="button"
              disabled={hero}
              aria-label={on ? `Take ${actor.name} off track` : `Put ${actor.name} on track`}
              onClick={() => runtime.toggleVisible(actor.id)}
              className="grid size-10 flex-none place-items-center rounded-control text-warm-300 outline-none hover:text-warm-100 focus-visible:outline-2 focus-visible:outline-flame-light disabled:invisible sm:size-[34px]"
            >
              {on ? <Minus size={15} /> : <Plus size={15} />}
            </button>
          </li>
        );
      })}
    </ol>
  );
}
