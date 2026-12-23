"use client";

import { useRef, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import { type Race, type CircuitDetail } from "@/lib/api";
import { getCountryFlagPath } from "@/lib/flags";
import { getCircuitImagePath } from "@/lib/circuit-images";
import { Stagger, revealItem } from "./motion-primitives";
import CircuitDetailsModal from "./circuit-details-modal";
import TrackMap from "./track-map";
import FlagImg from "./flag-img";
import { useDeviceTilt } from "@/hooks/use-device-tilt";

/**
 * Wraps one circuit card so the gyro tilt lands on a plain element instead of
 * the `motion.button` it contains. Framer Motion owns that button's own
 * `transform` (for `whileHover`/`whileTap`), and would fight over it with the
 * imperative writes `useDeviceTilt` makes every frame — a fresh, otherwise
 * inert wrapper avoids the conflict entirely, per the same "transform the
 * wrapper, not the interactive element" rule the click target already needs
 * for taps to stay reliable.
 */
function GyroTilt({ children }: { children: ReactNode }) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  useDeviceTilt(wrapRef, { maxTilt: 6 });
  return (
    <div ref={wrapRef} className="h-full">
      {children}
    </div>
  );
}

interface CircuitsGalleryProps {
  races: Race[];
  circuitDetails: CircuitDetail[];
  /** Ghost lap page by circuit id. */
  ghostLaps?: Record<string, string>;
}

// Rotating accent palette so the grid reads with variety.
const PALETTE = [
  "var(--color-primary-container)",
  "#00D7B6",
  "#E80020",
  "#FF8000",
  "#3671C6",
  "#FF87BC",
  "#6692FF",
  "#64C4FF",
  "#229971",
  "#52E252",
  "var(--color-primary)",
];

export default function CircuitsGallery({
  races,
  circuitDetails,
  ghostLaps = {},
}: CircuitsGalleryProps) {
  const [selected, setSelected] = useState<{
    detail: CircuitDetail;
    circuitImagePath: string | null;
    flagPath: string | null;
    // CircuitDetail is keyed by round and carries no Ergast circuitId, so it is
    // threaded through from the race the card was built from — the 3D viewer
    // route is keyed by circuitId.
    circuitId: string | null;
  } | null>(null);

  const reduce = useReducedMotion();

  return (
    <>
      <Stagger
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
        gap={0.04}
      >
        {races.map((race, idx) => {
          const color = PALETTE[idx % PALETTE.length];
          const location = race.Circuit?.Location;
          const flagPath = getCountryFlagPath(location?.country);
          const circuitImagePath = getCircuitImagePath(
            location?.country,
            location?.locality,
            race.Circuit?.circuitName
          );
          const detail = circuitDetails.find(
            (c) => c.round === Number(race.round)
          );

          return (
            <GyroTilt key={`${race.round}-${race.raceName}`}>
            <motion.button
              type="button"
              disabled={!detail}
              variants={revealItem}
              onClick={() =>
                detail &&
                setSelected({
                  detail,
                  circuitImagePath,
                  flagPath,
                  circuitId: race.Circuit?.circuitId ?? null,
                })
              }
              whileHover={detail && !reduce ? { y: -6 } : undefined}
              whileTap={detail && !reduce ? { scale: 0.97 } : undefined}
              transition={{ type: "spring", stiffness: 400, damping: 28 }}
              className={`w-full h-full text-left rounded-2xl overflow-hidden apex-glass-soft transition-[border-color] duration-200 ${
                detail
                  ? "cursor-pointer hover:border-flame-bright/40"
                  : "cursor-default"
              }`}
            >
              <div className="h-[3px]" style={{ background: color }} />
              <div className="p-[18px]">
                <div className="flex items-center justify-between mb-3">
                  <span className="font-semibold text-[10px] tracking-[0.1em] uppercase text-warm-400 truncate">
                    {location?.locality ?? `Round ${race.round}`}
                  </span>
                  <span className="w-[26px] h-[18px] rounded overflow-hidden flex items-center justify-center bg-veil/8 flex-none">
                    <FlagImg
                      src={flagPath}
                      alt={location?.country ?? ""}
                      width={26}
                      height={18}
                      className="object-cover w-full h-full"
                    />
                  </span>
                </div>
                <div className="font-[family-name:var(--font-headline)] font-bold text-base leading-[1.1] min-h-[44px]">
                  {race.Circuit?.circuitName ??
                    race.raceName.replace(" Grand Prix", "")}
                </div>
                <TrackMap
                  src={circuitImagePath}
                  alt={`${race.Circuit?.circuitName ?? "circuit"} layout`}
                  containerClassName="my-3.5 h-[120px] rounded-control"
                  imgClassName="object-contain p-3"
                  labelClassName="font-semibold text-[8px] tracking-[0.1em] text-warm-600"
                  sizes="(max-width: 640px) 45vw, 300px"
                />
                <div className="flex justify-between">
                  <div>
                    <div className="font-semibold text-[9px] tracking-[0.1em] uppercase text-warm-500">
                      Country
                    </div>
                    <div className="font-semibold text-xs mt-0.5">
                      {location?.country ?? "TBC"}
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-semibold text-[9px] tracking-[0.1em] uppercase text-warm-500">
                      Round
                    </div>
                    <div className="font-bold text-xs mt-0.5 tabular-nums">
                      {race.round}
                    </div>
                  </div>
                </div>
              </div>
            </motion.button>
            </GyroTilt>
          );
        })}
      </Stagger>

      {selected && (
        <CircuitDetailsModal
          isOpen
          onClose={() => setSelected(null)}
          circuit={selected.detail}
          circuitImagePath={selected.circuitImagePath}
          flagPath={selected.flagPath}
          circuitId={selected.circuitId}
          ghostHref={selected.circuitId ? ghostLaps[selected.circuitId] : null}
        />
      )}
    </>
  );
}
