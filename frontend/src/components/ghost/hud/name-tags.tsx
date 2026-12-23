"use client";

import { useRef } from "react";

import { formatGap } from "@/lib/ghost/lap";
import type { GhostRuntime } from "../runtime";
import { useEachFrame, useGhost, write } from "./shared";

/** A name over each car that is not the one you are following. */
export function NameTags({ runtime }: { runtime: GhostRuntime }) {
  const state = useGhost(runtime);
  const layer = useRef<HTMLDivElement>(null);
  const nodes = useRef(new Map<string, HTMLDivElement>());
  const wait = useRef(0);
  const ids = state.visible.filter((id) => id !== state.hero);

  useEachFrame(runtime, (dt) => {
    const box = layer.current;
    if (!box) return;
    const { matrix: m, x: ex, y: ey, z: ez } = runtime.view;
    const width = box.clientWidth;
    const height = box.clientHeight;
    // Thousandths changing on every frame could not be read.
    wait.current -= dt;
    const count = wait.current <= 0;
    if (count) wait.current = 0.1;
    const placed: { x: number; y: number }[] = [];
    for (const actor of runtime.onTrack()) {
      const node = nodes.current.get(actor.id);
      if (!node) continue;
      const { x, z } = actor.frame;
      const y = actor.frame.y + 1.7;
      const w = m[3] * x + m[7] * y + m[11] * z + m[15];
      const px = ((m[0] * x + m[4] * y + m[8] * z + m[12]) / w * 0.5 + 0.5) * width;
      let py = (0.5 - ((m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * 0.5) * height;
      const far = Math.hypot(x - ex, y - ey, z - ez);
      const map = runtime.mapView > 0.5;
      const seen = w > 1 && px > -40 && px < width + 40 && py > 0 && py < height && (map || (far > 9 && far < 420));
      if (!seen) {
        node.style.opacity = "0";
        continue;
      }
      // Two cars nose to tail would print their names on top of each other.
      for (const other of placed) if (Math.abs(other.x - px) < 96 && Math.abs(other.y - py) < 24) py = other.y - 25;
      placed.push({ x: px, y: py });
      node.style.opacity = map ? "1" : String(Math.min(1, (far - 9) / 5, (420 - far) / 120).toFixed(2));
      node.style.transform = `translate(${px.toFixed(1)}px, ${py.toFixed(1)}px) translate(-50%, -100%)`;
      if (count) write(node.lastElementChild as HTMLElement, runtime.t > 0.4 ? formatGap(actor.gap) : "");
    }
  });

  return (
    <div ref={layer} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      {ids.map((id) => {
        const actor = runtime.find(id);
        if (!actor) return null;
        return (
          <div
            key={id}
            ref={(node) => {
              if (node) nodes.current.set(id, node);
              else nodes.current.delete(id);
            }}
            className="absolute left-0 top-0 flex items-center gap-1.5 whitespace-nowrap rounded-chip bg-[#0a0908]/78 px-1.5 py-0.5 text-[12px] font-bold text-warm-100"
            style={{ opacity: 0 }}
          >
            <span className="h-3 w-1 rounded-full" style={{ background: actor.color }} />
            <span>{actor.label}</span>
            <span className="font-medium tabular-nums text-warm-200" />
          </div>
        );
      })}
    </div>
  );
}
