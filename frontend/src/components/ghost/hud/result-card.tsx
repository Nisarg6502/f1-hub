"use client";

import { useMemo, useState } from "react";
import { Check, Eye, RotateCcw, Send } from "lucide-react";

import { track } from "@/lib/analytics";
import { loadInitials, saveInitials } from "@/lib/ghost/bests";
import { forShow } from "@/lib/ghost/conditions";
import { formatGap, formatLap } from "@/lib/ghost/lap";
import { ordinal } from "@/lib/ghost/result";
import { cleanInitials, DEFAULT_INITIALS, encodeGhost } from "@/lib/ghost/share";
import { getTeamColor } from "@/lib/team-colors";
import { LapPlayer } from "@/lib/ghost/lap";
import { GUEST_ID, YOU_COLOR, type DriveResult, type GhostRuntime } from "../runtime";
import { MainButton, QuietButton, useGhost } from "./shared";

interface Row { pos: number | null; label: string; seconds: number; color: string; you?: boolean }

/** Pole, then whoever is either side of you. */
function ladder(runtime: GhostRuntime, result: DriveResult): Row[] {
  const timed = runtime.payload.grid.filter((slot) => slot.seconds !== null).sort((a, b) => a.seconds! - b.seconds!);
  const at = result.grid.position - 1;
  const near = new Set([0, at - 2, at - 1, at, at + 1].filter((k) => k >= 0 && k < timed.length));
  const rows: Row[] = [...near].sort((a, b) => a - b).map((k) => ({
    pos: k < at ? k + 1 : k + 2,
    label: timed[k].family,
    seconds: timed[k].seconds!,
    color: getTeamColor(timed[k].team).hex,
  }));
  rows.push({ pos: at + 1, label: "You", seconds: result.seconds, color: YOU_COLOR, you: true });
  return rows.sort((a, b) => a.pos! - b.pos!);
}

function verdict(result: DriveResult): string {
  const { grid } = result;
  if (grid.toPole <= 0) return "Pole. Quicker than everyone who was really there.";
  if (!grid.beat) return `${grid.toPole.toFixed(3)} s off pole. Slower than the whole field, for now.`;
  return `${grid.toPole.toFixed(3)} s off pole, and quicker than ${grid.beat.family}.`;
}

export function ResultCard({ runtime, result, onAgain }: { runtime: GhostRuntime; result: DriveResult; onAgain: () => void }) {
  const state = useGhost(runtime);
  const pretend = forShow(state.weather);
  const { payload } = runtime;
  const [initials, setInitials] = useState(() => loadInitials() ?? "");
  const [sent, setSent] = useState<"shared" | "copied" | null>(null);
  /** Shown to copy by hand when the browser will not do it. */
  const [link, setLink] = useState<string | null>(null);
  const official = runtime.pole.player.lap.sectors;
  const guest = state.target === GUEST_ID ? runtime.target : null;

  const codeFor = useMemo(() => {
    const player = new LapPlayer(result.lap, payload.dt, payload.track.length_m, payload.gearRatios);
    return (letters: string) =>
      encodeGhost(
        { season: payload.season, round: payload.round, seconds: result.seconds, assisted: result.assisted, initials: letters },
        player,
        runtime.pole.player,
      );
  }, [payload, result, runtime]);
  const sendable = useMemo(() => codeFor(DEFAULT_INITIALS) !== null, [codeFor]);

  const send = async () => {
    const letters = cleanInitials(initials) ?? DEFAULT_INITIALS;
    if (cleanInitials(initials)) saveInitials(letters);
    const code = codeFor(letters);
    if (code === null) return;
    const url = `${window.location.origin}/ghost/${payload.season}/${payload.round}#g=${code}`;
    const text = `I did ${formatLap(result.seconds)} at ${payload.circuitName}, ${ordinal(result.grid.position)} on the ${payload.season} grid. Race my ghost.`;
    track("ghost_share", { round: payload.round, position: result.grid.position });
    try {
      if (typeof navigator.share === "function" && window.matchMedia("(pointer: coarse)").matches) {
        await navigator.share({ title: `${payload.raceName} ghost lap`, text, url });
        setSent("shared");
        return;
      }
      await navigator.clipboard.writeText(`${text} ${url}`);
      setSent("copied");
    } catch (error) {
      // Closing the share sheet is a choice, not a failure.
      if (error instanceof DOMException && error.name === "AbortError") return;
      setLink(url);
    }
  };

  return (
    <section
      aria-labelledby="ghost-result"
      className="anim-rise max-h-full w-full max-w-[420px] overflow-y-auto rounded-panel bg-[#0a0908]/88 p-5 ring-1 ring-white/12 sm:p-7"
    >
      <h2 id="ghost-result" className="flex items-end justify-between gap-4" aria-live="polite">
        <span className="font-headline text-[64px] font-extrabold leading-[0.8] tracking-[-0.03em] text-warm-100 sm:text-[80px]">
          <span className="sr-only">You qualified </span>P{result.grid.position}
        </span>
        <span className="text-right font-headline text-[28px] font-bold leading-none tabular-nums text-flame-light">
          {formatLap(result.seconds)}
        </span>
      </h2>
      <p className="mt-4 text-warm-200">{verdict(result)}</p>
      {guest && (
        <p className="mt-1 font-semibold text-warm-100">
          {result.seconds < guest.player.seconds
            ? `You beat ${guest.label} by ${(guest.player.seconds - result.seconds).toFixed(3)} s.`
            : `${guest.label} is still ${(result.seconds - guest.player.seconds).toFixed(3)} s quicker.`}
        </p>
      )}

      <ol className="mt-5 grid gap-0.5">
        {ladder(runtime, result).map((row) => (
          <li
            key={`${row.pos}-${row.label}`}
            className={`flex h-9 items-center gap-3 rounded-chip px-2.5 text-[15px] ${row.you ? "bg-warm-100 font-bold text-[#1a1210]" : "text-warm-200"}`}
          >
            <span className="w-6 text-right tabular-nums">{row.pos}</span>
            <span className="h-4 w-1 rounded-full" style={{ background: row.color }} />
            <span className="flex-1 truncate">{row.label}</span>
            <span className="tabular-nums">{formatLap(row.seconds)}</span>
          </li>
        ))}
      </ol>

      {result.sectors && official && (
        <dl className="mt-5 grid grid-cols-3 gap-2 text-center">
          {result.sectors.map((seconds, k) => {
            const gap = seconds - official[k];
            return (
              <div key={k} className="rounded-control bg-white/6 px-2 py-2.5">
                <dt className="text-[12px] text-warm-300">Sector {k + 1}</dt>
                <dd className="font-semibold tabular-nums text-warm-100">{seconds.toFixed(3)}</dd>
                <dd className={`text-[13px] tabular-nums ${gap <= 0 ? "text-[#58e08a]" : "text-[#ff8a7a]"}`}>{formatGap(gap)}</dd>
              </div>
            );
          })}
        </dl>
      )}

      <p className="mt-4 text-[13px] leading-relaxed text-warm-300">
        {result.best
          ? result.previousBest !== null
            ? `Your best here, by ${(result.previousBest - result.seconds).toFixed(3)} s.`
            : "Your first lap here, so it is your best."
          : `Your best here is ${formatLap(state.best!.seconds)}.`}
        {result.assisted ? " Driven with help switched on." : " No help switched on."}
        {pretend && ` ${pretend}: the grip was the same.`}
        {result.limits > 0 && ` You ran off the road ${result.limits === 1 ? "once" : `${result.limits} times`}; a steward would have had that lap.`}
      </p>

      <div className="mt-5 grid grid-cols-2 gap-2.5">
        <MainButton className="col-span-2" onClick={onAgain}><RotateCcw size={18} />Drive again</MainButton>
        <QuietButton
          className="col-span-2"
          onClick={() => runtime.watch({ hero: "YOU", visible: Array.from(new Set([runtime.pole.id, state.target, "YOU"])) })}
        >
          <Eye size={18} />Watch it back
        </QuietButton>
        {sendable && (
          <div className="col-span-2 flex gap-2.5">
            <label className="flex min-h-12 w-[108px] items-center rounded-control bg-white/10 px-3 ring-1 ring-white/12 focus-within:ring-2 focus-within:ring-flame-light">
              <span className="sr-only">Your initials, three letters</span>
              <input
                value={initials}
                onChange={(event) => setInitials(event.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3))}
                placeholder="ABC"
                autoComplete="off"
                spellCheck={false}
                className="w-full bg-transparent text-center font-headline text-lg font-bold tracking-[0.14em] text-warm-100 outline-none placeholder:text-warm-500"
              />
            </label>
            <QuietButton className="flex-1" onClick={send}>
              {sent === "copied" || sent === "shared" ? <Check size={18} /> : <Send size={18} />}
              {sent === "copied" ? "Link copied" : sent === "shared" ? "Sent" : "Send your ghost"}
            </QuietButton>
          </div>
        )}
      </div>
      {link && (
        <input
          readOnly
          autoFocus
          value={link}
          aria-label="Link to your ghost"
          onFocus={(event) => event.currentTarget.select()}
          className="mt-3 min-h-11 w-full rounded-control bg-white/8 px-3 text-[14px] text-warm-100 outline-none focus-visible:outline-2 focus-visible:outline-flame-light"
        />
      )}
      <p className="mt-3 text-[13px] leading-relaxed text-warm-300" aria-live="polite">
        {link ? "Copy this link and send it. " : ""}
        {sendable
          ? "Whoever opens the link races this exact lap. It is stored in the link itself, not on our servers."
          : "This lap is too far off pole to save or send. You can still watch it back."}
      </p>
    </section>
  );
}
