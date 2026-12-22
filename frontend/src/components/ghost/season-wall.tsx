"use client";

import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import Link from "next/link";
import { ArrowRight, EyeOff } from "lucide-react";

import { usePrefersReducedMotion } from "@/components/track3d/use-track-geometry";
import { listBests } from "@/lib/ghost/bests";
import { formatLap } from "@/lib/ghost/lap";
import type { GhostTag } from "@/lib/ghost/share";
import { outlinePath, speedColor, speedPaths } from "@/lib/ghost/speed-color";
import type { GhostManifestEntry } from "@/lib/ghost/types";
import { getTeamColor } from "@/lib/team-colors";

/** A round with its result, or without one if the visitor asked not to know. */
export type WallEntry = Pick<GhostManifestEntry, "round" | "raceName" | "locality" | "circuitName" | "outline" | "lengthM"> & {
  pole: GhostManifestEntry["pole"] | null;
};

const FOCUS = "outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-flame-light";
/** Seconds a dot rests on the line before going round again. */
const REST = 2;

/** When the pole car reached each point of the outline, from its own speeds. */
function schedule(outline: number[], seconds: number): Float32Array {
  const count = outline.length / 3;
  const times = new Float32Array(count + 1);
  for (let k = 0; k < count; k += 1) {
    const next = ((k + 1) % count) * 3;
    times[k + 1] = times[k] + 2 / Math.max(20, outline[k * 3 + 2] + outline[next + 2]);
  }
  const scale = seconds / times[count];
  return times.map((t) => t * scale);
}

/** One clock for the whole page, so every lap really does start together. */
const runners = new Set<(t: number) => void>();
let frame = 0;
let began = 0;
function run(runner: (t: number) => void): () => void {
  runners.add(runner);
  if (!frame) {
    const loop = (now: number) => {
      if (!began) began = now;
      runners.forEach((each) => each((now - began) / 1000));
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
  }
  return () => {
    runners.delete(runner);
    if (runners.size === 0) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
  };
}

/** The circuit coloured by speed, with the pole car going round it in real time. */
export function LiveTrace({ entry, thick = 17, clock = false, className = "" }: {
  entry: WallEntry; thick?: number; clock?: boolean; className?: string;
}) {
  const { outline, pole } = entry;
  const seconds = pole?.seconds ?? null;
  const reduced = usePrefersReducedMotion();
  const paths = useMemo(() => speedPaths(outline), [outline]);
  const whole = useMemo(() => outlinePath(outline), [outline]);
  const box = useRef<SVGSVGElement>(null);
  const dot = useRef<SVGGElement>(null);
  const time = useRef<HTMLSpanElement>(null);
  const speed = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (reduced || seconds === null || !box.current) return;
    const times = schedule(outline, seconds);
    const count = outline.length / 3;
    let k = 0;
    const move = (now: number) => {
      const t = Math.min(seconds, now % (seconds + REST));
      if (times[k] > t) k = 0;
      while (k < count - 1 && times[k + 1] <= t) k += 1;
      const u = Math.min(1, (t - times[k]) / Math.max(1e-4, times[k + 1] - times[k]));
      const a = k * 3;
      const b = ((k + 1) % count) * 3;
      const at = (i: number) => outline[a + i] + (outline[b + i] - outline[a + i]) * u;
      dot.current?.setAttribute("transform", `translate(${at(0).toFixed(1)} ${at(1).toFixed(1)})`);
      if (time.current) time.current.textContent = formatLap(t);
      if (speed.current) speed.current.textContent = String(Math.round(at(2)));
    };
    let stop: (() => void) | null = null;
    const watcher = new IntersectionObserver(([seen]) => {
      if (seen.isIntersecting && !stop) stop = run(move);
      else if (!seen.isIntersecting && stop) {
        stop();
        stop = null;
      }
    });
    watcher.observe(box.current);
    return () => {
      watcher.disconnect();
      stop?.();
    };
  }, [outline, seconds, reduced]);

  const color = getTeamColor(pole?.team).hex;
  return (
    <div className={className}>
      <svg ref={box} viewBox="-30 -30 1060 1060" className="block aspect-square w-full" aria-hidden="true">
        <path d={whole} fill="none" stroke="#0a0908" strokeWidth={thick * 2.1} strokeLinejoin="round" />
        {paths.map((group) => (
          <path key={group.color} d={group.d} fill="none" stroke={group.color} strokeWidth={thick} strokeLinecap="round" strokeLinejoin="round" />
        ))}
        {pole && (
          <g ref={dot} transform={`translate(${outline[0]} ${outline[1]})`}>
            <circle r={thick * 2} fill={color} fillOpacity={0.28} />
            <circle r={thick * 1.15} fill={color} stroke="#0a0908" strokeWidth={thick * 0.35} />
          </g>
        )}
      </svg>
      {clock && pole && !reduced && (
        <div aria-hidden="true" className="mt-3 flex items-baseline gap-4 font-headline tabular-nums">
          <span ref={time} className="text-4xl font-extrabold tracking-[-0.02em] text-warm-100">0.000</span>
          <span className="text-lg font-semibold text-warm-300"><span ref={speed}>0</span> km/h</span>
        </div>
      )}
    </div>
  );
}

const EMPTY: Map<number, GhostTag> = new Map();
let cache: { season: number; bests: Map<number, GhostTag> } | null = null;
const onStorage = (listener: () => void) => {
  const changed = () => {
    cache = null;
    listener();
  };
  // Arriving back from a drive restores this page without any storage event.
  changed();
  window.addEventListener("storage", changed);
  window.addEventListener("pageshow", changed);
  return () => {
    window.removeEventListener("storage", changed);
    window.removeEventListener("pageshow", changed);
  };
};
function useBests(season: number): Map<number, GhostTag> {
  return useSyncExternalStore(
    onStorage,
    () => {
      if (cache?.season !== season) cache = { season, bests: listBests(season) };
      return cache.bests;
    },
    () => EMPTY,
  );
}

export function SeasonWall({ season, entries }: { season: number; entries: WallEntry[] }) {
  const bests = useBests(season);
  return (
    <>
      <p className="mt-2 max-w-[62ch] text-warm-200">
        Every dot is going round at the speed the real car did, in real time.
        {bests.size > 0 && ` You have set a time at ${bests.size === 1 ? "one circuit" : `${bests.size} circuits`}.`}
      </p>
      <ol className="mt-8 grid grid-cols-2 gap-x-4 gap-y-10 sm:grid-cols-3 sm:gap-x-8 lg:grid-cols-4 xl:grid-cols-5">
        {entries.map((entry) => {
          const { pole } = entry;
          const best = bests.get(entry.round);
          return (
            <li key={entry.round}>
              <Link href={`/ghost/${season}/${entry.round}`} prefetch={false} className={`group block rounded-card ${FOCUS}`}>
                <LiveTrace
                  entry={entry}
                  className="aspect-square transition-transform duration-300 ease-out-apex group-hover:scale-[1.04] motion-reduce:transform-none"
                />
                <span className="mt-3 block font-headline text-xl font-bold leading-tight text-warm-100 group-hover:text-flame-light">
                  {entry.locality}
                </span>
                {pole ? (
                  <span className="mt-1 flex items-center gap-2 text-[15px] text-warm-200">
                    <span className="h-4 w-1 rounded-full" style={{ background: getTeamColor(pole.team).hex }} aria-hidden="true" />
                    <span>{pole.family}</span>
                    <span className="tabular-nums text-warm-300">{formatLap(pole.seconds)}</span>
                  </span>
                ) : (
                  <span className="mt-1 flex items-center gap-2 text-[15px] text-warm-300">
                    <EyeOff size={15} aria-hidden="true" />Hidden for now
                  </span>
                )}
                {best && (
                  <span className="mt-0.5 block text-[15px] font-semibold tabular-nums text-flame-light">You {formatLap(best.seconds)}</span>
                )}
              </Link>
            </li>
          );
        })}
      </ol>
    </>
  );
}

export function SpeedKey() {
  const stops = [70, 130, 195, 260, 320].map(speedColor).join(", ");
  return (
    <div className="flex items-center gap-3 text-[13px] tabular-nums text-warm-300">
      <span>70 km/h</span>
      <span className="h-1.5 w-32 rounded-full" style={{ background: `linear-gradient(90deg, ${stops})` }} aria-hidden="true" />
      <span>320</span>
    </div>
  );
}

export function StoryLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} prefetch={false} className={`group inline-flex min-h-11 items-center gap-2 rounded-chip font-semibold text-flame-light ${FOCUS}`}>
      {children}
      <ArrowRight size={17} className="transition-transform duration-200 ease-out-apex group-hover:translate-x-1" aria-hidden="true" />
    </Link>
  );
}
