"use client";

import Link from "next/link";
import { useRef } from "react";
import { LiveTrace } from "@/components/ghost/season-wall";
import { useAmbientVideo, type WidgetProps } from "../widget-kit";

/**
 * The way in to Ghost laps: a clip of the 3D race behind, and in front of it the
 * newest pole lap going round its circuit in real time.
 *
 * The clip is recorded from the real thing by `scripts/record-ghost-lap.mjs`.
 * Which pole lap is shown is decided on the server, which skips any round the
 * visitor has hidden; with none left to show, the card still opens the page.
 */
export function GhostLapWidget({ data, size, preview }: WidgetProps) {
  const video = useRef<HTMLVideoElement>(null);
  useAmbientVideo(video, preview);
  const full = size === "full";
  const { ghost } = data;

  return (
    <section
      aria-label="Ghost laps"
      className={`relative isolate flex h-full flex-col justify-end overflow-hidden rounded-panel border border-white/10 bg-[#0a0908] ${
        full ? "min-h-[540px] md:min-h-[460px]" : "min-h-0"
      }`}
    >
      {preview ? (
        // eslint-disable-next-line @next/next/no-img-element -- a 1280px still in the gallery picture
        <img src="/showcase/ghost-lap.jpg" alt="" className="absolute inset-0 -z-20 size-full object-cover" />
      ) : (
        <video
          ref={video}
          className="absolute inset-0 -z-20 size-full object-cover"
          poster="/showcase/ghost-lap.jpg"
          muted
          loop
          playsInline
          preload="none"
          aria-hidden="true"
          tabIndex={-1}
        >
          <source src="/showcase/ghost-lap.mp4" type="video/mp4" />
        </video>
      )}
      <div
        aria-hidden="true"
        className={`absolute inset-0 -z-10 bg-gradient-to-t from-[#0a0908] via-[#0a0908]/72 to-transparent ${
          full ? "md:bg-gradient-to-r md:via-[#0a0908]/60 md:to-[#0a0908]/30" : ""
        }`}
      />

      <div className={full ? "p-6 md:flex md:items-center md:justify-between md:gap-10 md:p-10" : "p-5"}>
        <div className="max-w-[440px]">
          <h2
            className={`font-headline font-extrabold leading-[0.92] tracking-[-0.035em] text-warm-100 ${
              full ? "text-[44px] md:text-[60px]" : "text-[30px]"
            }`}
          >
            Race the <span className="apex-flame-text">ghosts</span>
          </h2>
          <p className={`mt-4 font-medium leading-relaxed text-warm-200 ${full ? "text-[15px] md:text-base" : "text-[13px]"}`}>
            Real qualifying laps, rebuilt in 3D from the cars&rsquo; own GPS and telemetry. Ride along, or take the wheel
            and see where you would have qualified.
          </p>
          {!preview && (
            <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-2">
              <Link
                href={ghost ? `/ghost/${ghost.season}/${ghost.entry.round}` : "/ghost"}
                prefetch={false}
                className="inline-flex min-h-11 items-center rounded-control bg-primary-container px-5 text-[15px] font-bold text-[#1a1210] transition-[background-color,transform] duration-150 hover:bg-flame-light active:scale-[0.98]"
              >
                {ghost ? `Take on ${ghost.entry.pole.family}` : "Choose a circuit"}
              </Link>
              {ghost && (
                <Link href="/ghost" className="inline-flex min-h-11 items-center text-[14px] font-semibold text-warm-200 hover:text-warm-100">
                  All {ghost.rounds} circuits
                </Link>
              )}
            </div>
          )}
        </div>
        {full && ghost && (
          <figure className="hidden shrink-0 md:block">
            <LiveTrace entry={ghost.entry} thick={14} clock className="w-[290px]" />
            <figcaption className="mt-1 text-[13px] font-medium text-warm-200">
              {ghost.entry.pole.family}&rsquo;s pole lap in {ghost.entry.locality}, in real time
            </figcaption>
          </figure>
        )}
      </div>
    </section>
  );
}
