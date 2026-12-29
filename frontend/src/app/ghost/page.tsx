import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Play } from "lucide-react";

import { LiveTrace, SeasonWall, SpeedKey, StoryLink, type WallEntry } from "@/components/ghost/season-wall";
import { SpoilerBanner } from "@/components/spoiler-shield";
import { RECORDINGS } from "@/lib/ghost/engines";
import { formatLap } from "@/lib/ghost/lap";
import { ghostRounds, GHOST_SEASONS } from "@/lib/ghost/manifest";
import { getGhostSpoilers } from "@/lib/ghost/spoilers";

export const metadata: Metadata = {
  title: "Ghost laps | APEX",
  description:
    "Every pole lap of the season rebuilt in 3D from real GPS and telemetry. Ride along, or drive against it and see where you would have qualified.",
};

// Which rounds are hidden depends on the visitor's spoiler setting.
export const dynamic = "force-dynamic";

export default async function GhostIndexPage() {
  const [season] = GHOST_SEASONS;
  if (!season) notFound();
  const rounds = ghostRounds(season);
  const spoilers = await getGhostSpoilers(season);
  const entries: WallEntry[] = rounds.map((entry) => ({
    round: entry.round,
    raceName: entry.raceName,
    locality: entry.locality,
    circuitName: entry.circuitName,
    outline: entry.outline,
    lengthM: entry.lengthM,
    pole: spoilers.round(entry.round) ? null : entry.pole,
  }));

  const open = rounds.filter((entry) => !spoilers.round(entry.round));
  const latest = open.at(-1);
  const closest = open.reduce<(typeof open)[number] | undefined>((a, b) => (!a || b.gap < a.gap ? b : a), undefined);
  const quickest = open.reduce<(typeof open)[number] | undefined>((a, b) => (!a || b.topSpeed > a.topSpeed ? b : a), undefined);
  const longest = open.reduce<(typeof open)[number] | undefined>((a, b) => (!a || b.lengthM > a.lengthM ? b : a), undefined);
  const wall = (entry: { round: number }) => entries.find((other) => other.round === entry.round)!;
  const href = (entry: { round: number }) => `/ghost/${season}/${entry.round}`;

  return (
    <div className="px-6 pb-20 pt-8 md:px-10">
      <section className="grid items-center gap-8 lg:min-h-[600px] lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-14">
        <div>
          <h1 className="font-headline text-[clamp(52px,8.6vw,124px)] font-extrabold leading-[0.86] tracking-[-0.045em] text-warm-100">
            Race the <span className="apex-flame-text">ghosts</span>
          </h1>
          <p className="mt-7 max-w-[46ch] text-lg leading-relaxed text-warm-200">
            Every pole lap of {season}, rebuilt in 3D from the cars&rsquo; own GPS and telemetry. Ride along with them, or take
            the wheel and find out where you would have qualified.
          </p>
          {latest && (
            <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3">
              <Link
                href={href(latest)}
                className="inline-flex min-h-[52px] items-center gap-2.5 rounded-control bg-primary-container px-6 text-[17px] font-bold text-[#1a1210] outline-none transition-[background-color,transform] duration-150 hover:bg-flame-light focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-flame-light active:scale-[0.98]"
              >
                <Play size={18} aria-hidden="true" />
                {latest.pole.family} at {latest.locality}
              </Link>
              <a href="#season" className="min-h-11 content-center font-semibold text-warm-200 underline decoration-white/25 underline-offset-4 hover:text-warm-100">
                All {rounds.length} circuits
              </a>
            </div>
          )}
        </div>
        {latest && (
          <Link href={href(latest)} aria-label={`Open ${latest.circuitName}`} className="block rounded-panel outline-none focus-visible:outline-2 focus-visible:outline-flame-light">
            <LiveTrace entry={wall(latest)} thick={11} clock className="mx-auto w-full max-w-[520px]" />
          </Link>
        )}
      </section>

      {spoilers.hidden.length > 0 && (
        <SpoilerBanner
          className="mt-8"
          raceKey={spoilers.hidden.map((round) => round.raceKey)}
          raceName={spoilers.hidden.map((round) => round.raceName)}
          description="Pole laps for these rounds stay covered until you reveal them."
        />
      )}

      {closest && quickest && longest && (
        <section aria-label="Laps worth starting with" className="mt-16 grid gap-10 border-t border-white/10 pt-10 md:grid-cols-3 md:gap-8 lg:mt-10">
          <div>
            <h2 className="font-headline text-[44px] font-extrabold leading-none tracking-[-0.03em] tabular-nums text-warm-100">{closest.gap.toFixed(3)} s</h2>
            <p className="mb-2 mt-3 text-warm-200">
              The closest pole of the season: {closest.pole.family} at {closest.locality}. Put second place on the road and look for it.
            </p>
            <StoryLink href={href(closest)}>Watch it</StoryLink>
          </div>
          <div>
            <h2 className="font-headline text-[44px] font-extrabold leading-none tracking-[-0.03em] tabular-nums text-warm-100">{quickest.topSpeed} km/h</h2>
            <p className="mb-2 mt-3 text-warm-200">
              The highest speed anyone reached on these laps, at {quickest.circuitName}. Best from the onboard camera.
            </p>
            <StoryLink href={href(quickest)}>Ride along</StoryLink>
          </div>
          <div>
            <h2 className="font-headline text-[44px] font-extrabold leading-none tracking-[-0.03em] tabular-nums text-warm-100">{formatLap(longest.pole.seconds)}</h2>
            <p className="mb-2 mt-3 text-warm-200">
              The longest lap, {(longest.lengthM / 1000).toFixed(1)} km of {longest.circuitName}. The most road to lose time on, if you are driving.
            </p>
            <StoryLink href={href(longest)}>Drive it</StoryLink>
          </div>
        </section>
      )}

      <section id="season" aria-labelledby="season-title" className="mt-20 scroll-mt-24">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <h2 id="season-title" className="font-headline text-4xl font-extrabold tracking-[-0.03em] text-warm-100 md:text-5xl">
            The whole season, on pole
          </h2>
          <SpeedKey />
        </div>
        <SeasonWall season={season} entries={entries} />
      </section>

      <section aria-labelledby="ghost-how" className="mt-24 max-w-[70ch] border-t border-white/10 pt-8 leading-relaxed text-warm-200">
        <h2 id="ghost-how" className="font-headline text-2xl font-bold text-warm-100">How real is it?</h2>
        <p className="mt-3">
          Positions, speed, throttle, brakes and gears come from F1&rsquo;s own timing feed through OpenF1, about four readings a
          second, matched to official lap and sector times. Movement between readings is filled in smoothly. The brake
          reading is only ever on or off, so that is all we show.
        </p>
        <p className="mt-3">
          Now and then the feed freezes, usually for a second or two, though at Suzuka it lost 29 seconds of the pole lap. Where
          it does, another car&rsquo;s data from the same stretch of road stands in, stretched to fit, and that round&rsquo;s
          opening screen says so. The hills are the heights the cars reported.
          The circuits use a surveyed layout, except Sepang, where the road itself is
          rebuilt from the cars that drove it and its width is an estimate.
        </p>
        <p className="mt-3">
          What stands beside the road is mapped by{" "}
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer" className="text-flame-light underline decoration-flame-light/40 underline-offset-4 hover:decoration-flame-light">
            OpenStreetMap contributors
          </a>
          : gravel, barriers, permanent grandstands, buildings, water, bridges and tunnels are where they have drawn them. Where
          nobody has, mostly on street circuits, the barrier is at a typical distance and the stands are ours. So are the
          adverts, the crowds, most of the trees, the parked cars and boats, the big screens, how each building looks
          and how tall it is where nobody has measured it, and the floodlights. Monaco&apos;s best-known buildings are
          corrected by hand, and its stands go roughly where the race puts them. All the teams share one body shape, with
          their own paint; the names on the side of the halo that the onboard camera sees are our guess.
          The hills on the horizon are real.
        </p>
        <p className="mt-3">
          The sun is where it stood when each pole lap began, the road is wet where it was wet, and nothing records the
          clouds, so those are made up. You can make it rain on any dry lap. That changes the picture, never the times or
          the grip.
        </p>
        <p className="mt-3">
          The engines are real Formula 1 cars, recorded beside the track, cut into single turns of the engine and played as
          each car&rsquo;s own revs and throttle go up and down, with gear changes put back to the moment the revs say they
          happened. We found no recording of a modern V6 that we could use, so the 2026 and 2014&ndash;25 engines start from a
          turbo V6 of 1988; their turbo and electric motor are ours. You can also hear a lap with a V8 or a V10, revving as
          high as those did; the lap itself stays the same.
        </p>
        <p id="recordings" className="mt-3 scroll-mt-24">
          Recordings:{" "}
          {Object.values(RECORDINGS).flat().map(({ cars, by, licence, terms, page }, i, all) => (
            <span key={page}>
              <a href={page} target="_blank" rel="noopener noreferrer" className="text-flame-light underline decoration-flame-light/40 underline-offset-4 hover:decoration-flame-light">
                {cars}
              </a>{" "}
              by {by} (
              <a href={terms} target="_blank" rel="noopener noreferrer" className="underline decoration-white/25 underline-offset-4 hover:text-warm-100">
                {licence}
              </a>
              ){i < all.length - 1 ? ", " : ". "}
            </span>
          ))}
          We cut them up, evened out their loudness and tone, and joined them. What we made from the CC BY-SA ones is under
          that same licence. A clip you save has the sound in it and the credit on it: if you share it, leave the credit there.
        </p>
        <p className="mt-3">
          The cars wear their teams&rsquo; 2026 colours and badges, copied from pictures of the real ones, so a sponsor may differ from
          race to race. Team and sponsor names and logos belong to their owners, who have nothing to do with this site.
        </p>
        <p className="mt-3">
          The car you drive is a simplified one, tuned at each circuit so that a perfect lap matches pole.{" "}
          <Link href="/data-sources" className="text-flame-light underline decoration-flame-light/40 underline-offset-4 hover:decoration-flame-light">
            Where all our data comes from
          </Link>
          .
        </p>
      </section>
    </div>
  );
}
