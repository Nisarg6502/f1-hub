"""Bake Ghost Lap: a season's qualifying laps as small static files.

    python scripts/build_ghost_laps.py --year 2026
    python scripts/build_ghost_laps.py --year 2026 --only 10,6 --report
    python scripts/build_ghost_laps.py --year 2026 --conditions

Reads our own qualifying classification and OpenF1's telemetry, and writes one
file per round to `frontend/public/ghost/<year>/<round>.json`, plus the index
the pages read, `frontend/src/lib/ghost/manifest.json`.

Runs on a laptop, not in the cloud. A finished qualifying session never changes,
so there is nothing to keep in sync and no reason for a visitor's page load to
touch OpenF1 at all. See `scripts/README.md` for the details.
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime
from pathlib import Path

import numpy as np
from scipy.ndimage import median_filter

sys.path.insert(0, str(Path(__file__).resolve().parent))

from ghostlap import align, conditions, fetch, motion, repair, road  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "frontend" / "public" / "ghost"
MANIFEST = ROOT / "frontend" / "src" / "lib" / "ghost" / "manifest.json"
ASSETS = "https://storage.googleapis.com/f1-scratch-assets/tracks"
TRACK_DIRS = (
    ROOT / "frontend" / "public" / "tracks",
    ROOT / ".cache" / "ghostlap" / "tracks",
)
FORMAT_VERSION = 1
#: A sector-line estimate this inconsistent between drivers means the timing or
#: the alignment is wrong for the round, so it is not shipped.
MAX_LINE_SPREAD_M = 12.0


class RoundRejected(RuntimeError):
    """The round's data did not pass a check. Nothing is written for it."""


def load_track(circuit_id: str) -> dict | None:
    for folder in TRACK_DIRS:
        path = folder / f"{circuit_id}.json"
        if path.exists():
            return json.loads(path.read_text(encoding="utf-8"))
    # A 404 comes back empty and means "no payload, use the GPS road". Any other
    # failure is raised: falling back quietly would swap a surveyed circuit for a
    # reconstructed one because the network blinked.
    return fetch.get_json(f"{ASSETS}/{circuit_id}.json", throttle=False) or None


def raw_lap(entry: dict) -> motion.RawLap:
    start = datetime.fromisoformat(entry["lap"]["date_start"])

    def feed(rows: list[dict], *names: str):
        rows = sorted(rows, key=lambda r: r["date"])
        t = np.array([(datetime.fromisoformat(r["date"]) - start).total_seconds() for r in rows])
        keep = np.concatenate([[True], np.diff(t) > 1e-3]) if len(t) else np.array([], bool)
        cols = [np.array([float(r[n] or 0) for r in rows])[keep] for n in names]
        return t[keep], cols

    t_loc, (x, y, z) = feed(entry["location"], "x", "y", "z")
    t_car, (speed, throttle, brake, gear, rpm) = feed(
        entry["car_data"], "speed", "throttle", "brake", "n_gear", "rpm"
    )
    sectors = tuple(entry["lap"].get(f"duration_sector_{k}") for k in (1, 2, 3))
    whole = all(sectors) and abs(sum(sectors) - entry["seconds"]) < 0.02
    row = entry["row"]
    return motion.RawLap(
        code=row["Driver"].get("code") or row["number"],
        seconds=entry["seconds"],
        sectors=sectors if whole else None,
        t_loc=t_loc,
        xyz=np.stack([x, y, z], axis=1),
        t_car=t_car,
        speed=speed,
        throttle=np.clip(throttle, 0, 100),
        brake=brake,
        gear=gear,
        rpm=rpm,
        meta={"row": row, "segment": entry["segment"]},
    )


def usable(raw: motion.RawLap) -> bool:
    """Enough telemetry, with no hole long enough to have to invent a corner."""
    for t in (raw.t_loc, raw.t_car):
        inside = t[(t > -1) & (t < raw.seconds + 1)]
        if len(inside) < raw.seconds * 2 or np.diff(inside).max() > 2.6:
            return False
        if inside[0] > 0.6 or inside[-1] < raw.seconds - 0.6:
            return False
    # OpenF1 reports a parked or untracked car as exactly 0, 0, 0.
    return not np.any(np.all(raw.xyz == 0, axis=1))


def in_lap(raw: motion.RawLap) -> np.ndarray:
    return (raw.t_loc >= 0) & (raw.t_loc <= raw.seconds)


def unwrapped(raw: motion.RawLap, points: np.ndarray, centre: np.ndarray, length: float):
    """Distance round the lap and lateral offset, continuous across the line."""
    s, _ = align.project(points, centre)
    # Check every point against how far the speed trace says the car had gone. A
    # running median shrugs off the odd point that landed on the wrong road.
    driven = motion.integrate_speed(raw, raw.t_loc)
    offset = np.unwrap(s - driven, period=length)
    expect = driven + median_filter(offset, size=9, mode="nearest")
    s, lateral = align.project(points, centre, expect)
    return np.unwrap(s, period=length), lateral


def dm(values) -> list[int]:
    return [int(round(v * 10)) for v in np.asarray(values, float)]


def track_section(source: dict | None, laid: dict, length: float, s0: float) -> dict:
    """The road in the shape `build-ribbon.ts` already knows how to draw."""
    count = len(laid["centre"])
    spacing = length / count
    up = laid["up"] - laid["up"].min() if source is None else laid["up"]
    grade = (np.roll(up, -1) - np.roll(up, 1)) / (2 * spacing)
    kappa = road.curvature(laid["centre"], spacing)
    out = {
        "id": source["id"] if source else "gps",
        "length_m": round(length, 1),
        "sample_spacing_m": round(spacing, 5),
        "e_dm": dm(laid["centre"][:, 0]),
        "n_dm": dm(laid["centre"][:, 1]),
        "u_dm": dm(up),
        "grade_e4": [int(round(g * 1e4)) for g in grade],
        "curv_e4": [int(round(k * 1e4)) for k in kappa],
        "half_width_dm_const": 60,
        "half_width_dm_l": dm(laid["left"]),
        "half_width_dm_r": dm(laid["right"]),
        "bank_ddeg": dm(laid["bank"]) if np.any(laid["bank"]) else None,
        "terrain": (
            road.settle_terrain(source["terrain"], laid["centre"], up)
            if source and source.get("terrain")
            else None
        ),
        "origin": source.get("origin") if source else None,
        "z_ref_m": source.get("z_ref_m", 0) if source else 0,
        "corners": [],
    }
    if source:
        old_length = source["length_m"]
        out["corners"] = sorted(
            (
                {
                    "name": c["name"],
                    "s_m": round(((c["s_m"] - s0) % old_length) * length / old_length, 1),
                    "direction": c["direction"],
                    "radius_m": c["radius_m"],
                }
                for c in source.get("corners", [])
            ),
            key=lambda c: c["s_m"],
        )
    return out


def lap_section(raw: motion.RawLap, m: motion.Motion, filled: list) -> dict:
    grid = np.append(np.arange(0.0, raw.seconds, motion.OUT_DT), raw.seconds)
    row = raw.meta["row"]
    clock = raw.t_car - m.time_shift
    return {
        "code": raw.code,
        "driverId": row["Driver"]["driverId"],
        "given": row["Driver"]["givenName"],
        "family": row["Driver"]["familyName"],
        "number": int(row["number"]),
        "team": row["Constructor"]["name"],
        "pos": int(row["position"]),
        "seconds": raw.seconds,
        "segment": raw.meta["segment"],
        "sectors": list(raw.sectors) if raw.sectors else None,
        "s_dm": dm(np.interp(grid, m.t, m.s)),
        "lat_cm": [int(round(v * 100)) for v in np.interp(grid, m.t, m.lateral)],
        "v": [int(round(v)) for v in np.interp(grid, clock, raw.speed)],
        "th": [int(round(v)) for v in np.interp(grid, clock, raw.throttle)],
        # Brake is on or off in this feed, never a pressure. Nearest sample, so a
        # half-way value is never invented.
        "br": [
            int(raw.brake[int(np.argmin(np.abs(clock - t)))] > 0) for t in grid
        ],
        "gears": motion.gear_events(raw, m.time_shift),
        # Stretches where F1's feed froze and another car's data stands in.
        "filled": [
            [round(max(0.0, a - m.time_shift), 1), round(min(raw.seconds, b - m.time_shift), 1)]
            for a, b, _ in filled
            if b - m.time_shift > 0 and a - m.time_shift < raw.seconds
        ],
    }


def conditions_section(inputs: dict) -> dict | None:
    """The light and weather when the pole lap began, or nothing if unrecorded."""
    if not inputs["entries"]:
        return None
    pole = inputs["entries"][0]["lap"]
    place = inputs["race"]["Circuit"]["Location"]
    return conditions.for_session(
        inputs["session"]["session_key"], pole, float(place["lat"]), float(place["long"])
    )


def bake_round(year: int, round_no: int) -> tuple[dict, dict]:
    """One round's payload and its report. Raises RoundRejected on bad data."""
    inputs = fetch.round_inputs(year, round_no)
    race = inputs["race"]
    circuit = race["Circuit"]
    raws = []
    dropped = list(inputs["skipped"])
    for entry in inputs["entries"]:
        raw = raw_lap(entry)
        if usable(raw):
            repair.drop_frozen_positions(raw)
            raws.append(raw)
        else:
            dropped.append(raw.code)
    if len(raws) < 2:
        raise RoundRejected(f"only {len(raws)} usable laps")

    source = load_track(circuit["circuitId"])
    fit = None
    if source is not None:
        laid = road.from_payload(source)
        pooled = np.vstack([r.xyz[in_lap(r)][:, :2] for r in raws[:1]])
        fit = align.fit_to_centreline(pooled, laid["centre"])
        if not fit.credible:
            raise RoundRejected(
                f"GPS does not fit the circuit: scale {fit.scale:.4f}, p95 {fit.p95:.1f} m"
            )
        if fit.reverse:
            raise RoundRejected("circuit payload runs against the direction of racing")
        place = lambda r: fit.apply(r.xyz[:, :2])  # noqa: E731
    else:
        place = lambda r: r.xyz[:, :2] * align.EXPECTED_SCALE  # noqa: E731
    driven = road.from_gps(
        [
            np.column_stack([place(r)[in_lap(r)], r.xyz[in_lap(r)][:, 2] * align.EXPECTED_SCALE])
            for r in raws
        ]
    )
    if source is None:
        laid = driven

    # Pass 1: where do ten cars say the tarmac is? Pass 2: measure on that road.
    def drive_over(laid: dict) -> list:
        length = road.ring_length(laid["centre"])
        out = []
        for r in raws:
            inside = in_lap(r)
            s, lateral = unwrapped(r, place(r), laid["centre"], length)
            out.append((s[inside] % length, lateral[inside]))
        return out

    passes = drive_over(laid)
    redrawn = 0.0
    if source is not None:
        laid, redrawn = road.redraw_where_wrong(laid, passes, driven)
        if redrawn:
            passes = drive_over(laid)
    laid = road.nudge_to_cars(laid, passes)
    moved = laid["moved_max"]

    length = road.ring_length(laid["centre"])
    crossings = []
    for r in raws:
        s, _ = unwrapped(r, place(r), laid["centre"], length)
        crossings.append(np.interp(0.0, r.t_loc, s) % length)
    # Circular median: the line may sit either side of the seam.
    ref = crossings[0]
    offsets = [((c - ref + length / 2) % length) - length / 2 for c in crossings]
    s0 = float((ref + np.median(offsets)) % length)

    laid = road.start_at(laid, s0)
    length = road.ring_length(laid["centre"])

    placed = [unwrapped(r, place(r), laid["centre"], length) for r in raws]
    heights = road.heights_from_cars(
        [(s[in_lap(r)], r.xyz[in_lap(r)][:, 2] * align.EXPECTED_SCALE) for r, (s, _) in zip(raws, placed)],
        len(laid["centre"]),
        length,
    )
    # The feed's zero is its own; keep the survey's, which the ground is drawn to.
    laid["up"] = heights + (np.median(laid["up"] - heights) if source else 0.0)
    laid["up"] = road.level_crossover(laid["centre"], laid["up"], length)
    try:
        filled = repair.thaw(raws, [s for s, _ in placed], length)
    except repair.CannotRepair as error:
        raise RoundRejected(str(error)) from error
    motions = [
        motion.build_motion(r, s, lateral, 0.0, length) for r, (s, lateral) in zip(raws, placed)
    ]
    lines, spread = motion.pin_to_sectors(motions, raws, length)
    if spread is not None and spread.max() > MAX_LINE_SPREAD_M:
        raise RoundRejected(f"sector lines disagree by {spread.max():.1f} m")

    ratios = motion.gear_ratios(raws)
    grid = []
    for row in inputs["classification"]:
        seconds, segment = fetch.classification_time(row)
        grid.append(
            {
                "pos": int(row["position"]),
                "code": row["Driver"].get("code") or row["number"],
                "family": row["Driver"]["familyName"],
                "team": row["Constructor"]["name"],
                "seconds": seconds,
                "segment": segment,
            }
        )

    payload = {
        "version": FORMAT_VERSION,
        "season": year,
        "round": round_no,
        "raceName": race["raceName"],
        "circuitId": circuit["circuitId"],
        "circuitName": circuit["circuitName"],
        "locality": circuit["Location"]["locality"],
        "country": circuit["Location"]["country"],
        "date": (race.get("Qualifying") or {}).get("date"),
        "roadSource": "surveyed" if source else "gps",
        "dt": motion.OUT_DT,
        "sectorLines": [round(float(v), 1) for v in lines] if lines is not None else None,
        "conditions": conditions_section(inputs),
        "gearRatios": {str(g): round(r, 2) for g, r in ratios.items()},
        "track": track_section(source, laid, length, s0),
        "laps": [lap_section(r, m, filled.get(r.code, [])) for r, m in zip(raws, motions)],
        "grid": grid,
    }

    on_road = []
    for r, m in zip(raws, motions):
        i = np.minimum((m.s / length * len(laid["centre"])).astype(int), len(laid["centre"]) - 1)
        on_road.append(np.mean((m.lateral < laid["right"][i]) & (m.lateral > -laid["left"][i])))
    report = {
        "round": round_no,
        "circuit": circuit["circuitId"],
        "road": payload["roadSource"],
        "laps": len(raws),
        "dropped": dropped,
        "filled": {
            code: [f"{a:.1f}-{b:.1f}s from {donor}" for a, b, donor in runs]
            for code, runs in filled.items()
        },
        "scale": fit.scale if fit else None,
        "p95": fit.p95 if fit else None,
        "moved": moved,
        "redrawn": redrawn,
        "climb": float(np.ptp(laid["up"])),
        "steepest": max(abs(g) for g in payload["track"]["grade_e4"]) / 1e4,
        "spread": spread.tolist() if spread is not None else None,
        "on_road": float(min(on_road)),
        "shift": [round(m.time_shift, 2) for m in motions],
    }
    return payload, report


def outline(payload: dict, points: int = 150) -> list[int]:
    """The pole lap as a tiny speed-coloured trace: x, y, speed triples.

    Fitted to a 1000 x 1000 box with north up, so the hub can draw 23 circuits
    without downloading 23 circuits.
    """
    track, lap = payload["track"], payload["laps"][0]
    e, n = np.array(track["e_dm"], float), np.array(track["n_dm"], float)
    count = len(e)
    at = np.linspace(0, count, points, endpoint=False).astype(int)
    span = max(np.ptp(e), np.ptp(n))
    x = (e - e.min()) / span * 1000 + (1000 - np.ptp(e) / span * 1000) / 2
    y = 1000 - ((n - n.min()) / span * 1000 + (1000 - np.ptp(n) / span * 1000) / 2)
    s = np.array(lap["s_dm"]) / 10
    v = np.interp(at * track["sample_spacing_m"], s, lap["v"])
    return [int(round(c)) for k, i in enumerate(at) for c in (x[i], y[i], v[k])]


def manifest_entry(payload: dict) -> dict:
    pole = payload["laps"][0]
    return {
        "round": payload["round"],
        "raceName": payload["raceName"],
        "circuitId": payload["circuitId"],
        "circuitName": payload["circuitName"],
        "locality": payload["locality"],
        "country": payload["country"],
        "date": payload["date"],
        "roadSource": payload["roadSource"],
        "lengthM": payload["track"]["length_m"],
        "topSpeed": max(max(lap["v"]) for lap in payload["laps"]),
        "laps": len(payload["laps"]),
        "pole": {
            key: pole[key] for key in ("code", "given", "family", "team", "seconds", "pos")
        },
        "gap": round(payload["laps"][1]["seconds"] - pole["seconds"], 3),
        "outline": outline(payload),
    }


def keep_wings(payload: dict, path: Path) -> dict:
    """Carry the wing zones over a re-bake; `build_ghost_wings.py` puts them there."""
    if not path.exists():
        return payload
    old = json.loads(path.read_text(encoding="utf-8"))
    # They are in metres round the lap, so a road of another length has other zones.
    if not old.get("wings"):
        return payload
    if abs(old["track"]["length_m"] - payload["track"]["length_m"]) < 1:
        payload["wings"] = old["wings"]
    else:
        print(f"  {path.name}: the road is another length now, so its wing zones are gone. Run build_ghost_wings.py for it.")
    return payload


def refresh_conditions(year: int, round_no: int, write: bool = True) -> dict | None:
    """Rewrite only the conditions of a round that is already baked."""
    path = OUT_DIR / str(year) / f"{round_no}.json"
    old = json.loads(path.read_text(encoding="utf-8"))
    found = conditions_section(fetch.round_inputs(year, round_no))
    payload = {}
    for key, value in old.items():
        if key == "gearRatios":
            payload["conditions"] = found
        if key != "conditions":
            payload[key] = value
    if write:
        text = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)
        path.write_text(text, encoding="utf-8", newline="\n")
    return found


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--year", type=int, default=2026)
    parser.add_argument("--only", help="comma-separated round numbers")
    parser.add_argument("--report", action="store_true", help="print the checks per round")
    parser.add_argument("--no-write", action="store_true")
    parser.add_argument(
        "--conditions", action="store_true", help="only refresh the light and weather of baked rounds"
    )
    args = parser.parse_args()

    if args.only:
        rounds = [int(r) for r in args.only.split(",")]
    else:
        rounds = [int(r["round"]) for r in fetch.season_races(args.year)]

    if args.conditions:
        missed = 0
        for round_no in rounds:
            try:
                found = refresh_conditions(args.year, round_no, write=not args.no_write)
            except (RoundRejected, fetch.FetchError, FileNotFoundError) as error:
                missed += 1
                print(f"R{round_no:02d} REJECTED {error}")
                continue
            sun = found["sun"]["elevation"] if found else None
            print(f"R{round_no:02d} sun {sun} wet {found and found['wet']} {found and found['compound']}", flush=True)
        return 1 if missed else 0

    existing = json.loads(MANIFEST.read_text(encoding="utf-8")) if MANIFEST.exists() else {}
    seasons = existing.get("seasons", {})
    entries = {e["round"]: e for e in seasons.get(str(args.year), [])}
    failed = 0
    for round_no in rounds:
        try:
            payload, report = bake_round(args.year, round_no)
        except (RoundRejected, fetch.FetchError) as error:
            failed += 1
            print(f"R{round_no:02d} REJECTED {error}")
            continue
        path = OUT_DIR / str(args.year) / f"{round_no}.json"
        text = json.dumps(keep_wings(payload, path), separators=(",", ":"), ensure_ascii=False)
        if not args.no_write:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8", newline="\n")
            entries[round_no] = manifest_entry(payload)
        if args.report:
            spread = report["spread"]
            print(
                f"R{round_no:02d} {report['circuit']:<14} {report['road']:<8} laps {report['laps']:>2}"
                f" scale {report['scale'] or 0:.5f} p95 {report['p95'] or 0:4.1f} m"
                f" moved {report['moved']:4.1f} m"
                f" sector lines +-{spread[0]:.1f}/{spread[1]:.1f} m" if spread else
                f"R{round_no:02d} {report['circuit']:<14} {report['road']:<8} laps {report['laps']:>2} no sector lines",
                f" on road {report['on_road']:.1%} {len(text) / 1024:.0f} KB redrawn {report['redrawn']:.0f} m"
                f" height range {report['climb']:.1f} m steepest {report['steepest']:.1%} dropped {report['dropped']} filled {report['filled']}",
                flush=True,
            )
    if not args.no_write and entries:
        seasons[str(args.year)] = [entries[r] for r in sorted(entries)]
        MANIFEST.parent.mkdir(parents=True, exist_ok=True)
        MANIFEST.write_text(
            json.dumps({"version": FORMAT_VERSION, "seasons": seasons}, separators=(",", ":"), ensure_ascii=False)
            + "\n",
            encoding="utf-8",
            newline="\n",
        )
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
