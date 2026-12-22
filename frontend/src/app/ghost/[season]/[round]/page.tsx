import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import GhostTheatre from "@/components/ghost/ghost-theatre";
import SpoilerShield from "@/components/spoiler-shield";
import { formatLap } from "@/lib/ghost/lap";
import { findRound } from "@/lib/ghost/manifest";
import { getSpoilerContext } from "@/lib/spoilers-server";

type Params = Promise<{ season: string; round: string }>;

// Whether this round is hidden depends on the visitor's spoiler setting.
export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { season, round } = await params;
  const entry = findRound(season, round);
  if (!entry) return {};
  const hidden = (await getSpoilerContext(Number(season))).round(round);
  return {
    title: `${entry.raceName} ghost lap | APEX`,
    description: hidden
      ? `Qualifying at ${entry.circuitName} in 3D from real telemetry.`
      : `Watch ${entry.pole.given} ${entry.pole.family}'s ${formatLap(entry.pole.seconds)} pole lap at ${entry.circuitName} in 3D from real telemetry, then drive against it.`,
  };
}

export default async function GhostRoundPage({ params }: { params: Params }) {
  const { season, round } = await params;
  const entry = findRound(season, round);
  if (!entry) notFound();

  const hidden = (await getSpoilerContext(Number(season))).round(round);
  if (hidden) {
    return (
      <div className="mx-auto max-w-[900px] px-6 py-10">
        <Link href="/ghost" className="font-semibold text-flame-light">All ghost laps</Link>
        <SpoilerShield
          hidden
          className="mt-6"
          raceKey={hidden.raceKey}
          raceName={hidden.raceName}
          description="This page is the pole lap itself, so it waits until you reveal the round."
          minHeight={460}
        />
      </div>
    );
  }
  return <GhostTheatre season={Number(season)} entry={entry} />;
}
