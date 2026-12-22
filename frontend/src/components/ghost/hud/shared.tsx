"use client";

import { useEffect, useRef, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";

import type { GhostRuntime, GhostState } from "../runtime";

export function useGhost(runtime: GhostRuntime): GhostState {
  return useSyncExternalStore(runtime.subscribe, runtime.get, runtime.get);
}

/** Run `draw` every frame, straight after the world has moved. No re-render. */
export function useEachFrame(runtime: GhostRuntime, draw: (dt: number) => void) {
  const latest = useRef(draw);
  useEffect(() => {
    latest.current = draw;
  });
  useEffect(() => runtime.onFrame((dt) => latest.current(dt)), [runtime]);
}

/** The way out of a dialog, wherever the focus happens to be. */
export function useDismiss(close: () => void, codes: readonly string[] = ["Escape"]) {
  const latest = useRef({ close, codes });
  useEffect(() => {
    latest.current = { close, codes };
  });
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      // Still held down from whatever opened it.
      if (event.repeat || !latest.current.codes.includes(event.code)) return;
      event.preventDefault();
      latest.current.close();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
}

/** Only touch the DOM when the text really changed. */
export function write(node: HTMLElement | null, text: string) {
  if (node && node.textContent !== text) node.textContent = text;
}

const FOCUS = "outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-flame-light";

/**
 * Flat, not glass: a backdrop blur over a live 3D canvas is recomputed every
 * frame, and it is the first thing a phone drops frames on.
 */
export const PANEL = "bg-[#0a0908]/72 ring-1 ring-white/10";

export function RoundButton({
  label, children, className = "", active, ...rest
}: ComponentProps<"button"> & { label: string; children: ReactNode; active?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={`grid size-11 flex-none place-items-center rounded-full ${PANEL} text-warm-100 transition-[background-color,transform] duration-150 hover:bg-white/14 active:scale-95 ${active ? "text-flame-light" : ""} ${FOCUS} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

export function MainButton({ children, className = "", ...rest }: ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={`inline-flex min-h-12 items-center justify-center gap-2.5 rounded-control bg-primary-container px-6 font-bold text-[#1a1210] transition-[background-color,transform] duration-150 hover:bg-flame-light active:scale-[0.98] ${FOCUS} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

export function QuietButton({ children, className = "", ...rest }: ComponentProps<"button">) {
  return (
    <button
      type="button"
      className={`inline-flex min-h-12 items-center justify-center gap-2.5 rounded-control bg-white/10 px-5 font-semibold text-warm-100 ring-1 ring-white/12 transition-[background-color,transform] duration-150 hover:bg-white/18 active:scale-[0.98] disabled:opacity-50 ${FOCUS} ${className}`}
      {...rest}
    >
      {children}
    </button>
  );
}

/** Pick one of a few. */
export function Segments<T extends string | number>({
  label, value, options, onChange, className = "",
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div role="group" aria-label={label} className={`flex rounded-control p-1 ${PANEL} ${className}`}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
          className={`min-h-9 flex-1 whitespace-nowrap rounded-chip px-3 text-[13px] font-semibold transition-colors duration-150 ${FOCUS} ${
            option.value === value ? "bg-warm-100 text-[#1a1210]" : "text-warm-200 hover:text-warm-100"
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({
  label, hint, checked, onChange,
}: { label: string; hint: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`flex w-full items-center gap-4 rounded-tile bg-white/6 px-4 py-3 text-left transition-colors duration-150 hover:bg-white/10 ${FOCUS}`}
    >
      <span className="flex-1">
        <span className="block font-semibold text-warm-100">{label}</span>
        <span className="block text-[13px] leading-snug text-warm-300">{hint}</span>
      </span>
      <span
        aria-hidden="true"
        className={`relative h-7 w-12 flex-none rounded-full transition-colors duration-200 ${checked ? "bg-primary-container" : "bg-white/18"}`}
      >
        <span
          className={`absolute left-1 top-1 size-5 rounded-full bg-warm-100 transition-transform duration-200 ease-out-apex ${checked ? "translate-x-5" : ""}`}
        />
      </span>
    </button>
  );
}
