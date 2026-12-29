"use client";

import { useRef } from "react";
import { AudioLines, ChevronDown } from "lucide-react";

import { ENGINE_CHOICES, ENGINES, engineOf, type EngineId } from "@/lib/ghost/engines";
import type { GhostRuntime } from "../runtime";
import { PANEL, useGhost } from "./shared";

/** What a list does something with. Everything else is for the page behind it. */
const LIST_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown", "Space", "Enter"]);

/**
 * Which generation's engine to hear the lap with.
 *
 * The browser's own list, laid unseen over a button: it works the same with a
 * thumb, a mouse or a keyboard, and there is nothing over the 3D view to draw.
 */
export function EnginePicker({ runtime, plain = false, className = "" }: {
  runtime: GhostRuntime; plain?: boolean; className?: string;
}) {
  const { engine } = useGhost(runtime);
  const real = engineOf(runtime.payload.season);
  const pointed = useRef(false);
  return (
    <span
      title="Choose which engine to hear"
      className={`relative inline-flex flex-none items-center gap-2 transition-colors duration-150 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-flame-light ${
        plain ? "min-h-12 rounded-control px-3 text-[15px] text-warm-200 hover:text-warm-100" : `h-11 rounded-full px-4 text-[14px] font-semibold text-warm-100 hover:bg-white/14 ${PANEL}`
      } ${engine === real || plain ? "" : "text-flame-light"} ${className}`}
    >
      <AudioLines size={18} aria-hidden="true" />
      <span aria-hidden="true">{plain ? `Engine: ${ENGINES[engine].name}` : ENGINES[engine].label}</span>
      <ChevronDown size={15} aria-hidden="true" className="-ml-0.5 opacity-70" />
      <select
        aria-label="Engine sound"
        value={engine}
        onPointerDown={() => { pointed.current = true; }}
        onChange={(event) => {
          runtime.set({ engine: event.target.value as EngineId });
          // Picked with a mouse or a thumb, it is done with, and the keys go back to the lap.
          if (pointed.current) event.target.blur();
          pointed.current = false;
        }}
        // The arrow keys choose from the list here. Elsewhere they wind the lap.
        onKeyDown={(event) => {
          pointed.current = false;
          if (LIST_KEYS.has(event.code)) event.stopPropagation();
        }}
        className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0"
      >
        {ENGINE_CHOICES.map(({ id, name }) => (
          <option key={id} value={id} className="bg-[#14110e] text-[#f4ece4]">
            {name}{id === real ? " (what these cars have)" : ""}
          </option>
        ))}
      </select>
    </span>
  );
}
