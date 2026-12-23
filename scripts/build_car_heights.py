#!/usr/bin/env python
"""Collect the road heights measured by the cars, for the 3D circuit models.

    python scripts/build_car_heights.py

Reads the baked ghost laps (`frontend/public/ghost/<year>/`), whose roads carry
the heights ten cars reported, and writes `scripts/trackgeo/car_heights.json`.
The circuit build applies that file by itself. Then, to correct payloads that
already exist without resampling anything:

    python scripts/build_car_heights.py --apply frontend/public/tracks
"""

from __future__ import annotations

import argparse
import json
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))

from trackgeo import car_heights, curated, emit  # noqa: E402

GHOSTS = pathlib.Path(__file__).resolve().parents[1] / "frontend" / "public" / "ghost"


def collect() -> dict:
    out = {}
    # Later seasons are read last, so the newest road at a circuit wins.
    for path in sorted(GHOSTS.glob("[0-9]*/*.json")):
        track = json.loads(path.read_text(encoding="utf-8"))["track"]
        if not track["origin"]:
            continue  # rebuilt from GPS alone, so it is not on the map
        out[track["id"]] = {
            "origin": track["origin"],
            **{key: track[key][::2] for key in ("e_dm", "n_dm", "u_dm")},
        }
    return dict(sorted(out.items()))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--apply", type=pathlib.Path, help="folder of payloads to correct in place")
    args = parser.parse_args()
    if not args.apply:
        car_heights.PATH.write_text(
            json.dumps(collect(), separators=(",", ":")) + "\n", encoding="utf-8", newline="\n"
        )
        return 0
    for path in sorted(args.apply.glob("*.json")):
        before = json.loads(path.read_text(encoding="utf-8"))
        after = car_heights.apply(before, curated.BY_KEY[before["id"]])
        if after is before:
            print(f"{before['id']:<14} no measured heights, left alone")
            continue
        emit.write_payload(after, args.apply)
        old, new = before["elevation"], after["elevation"]
        print(
            f"{before['id']:<14} {old['total_change_m']:6.1f} -> {new['total_change_m']:6.1f} m"
            f"   climb {old['max_gradient_pct']:5.1f} -> {new['max_gradient_pct']:5.1f}%"
            f"   {[(h['name'], h['delta_z_m'], h.get('within_expectation')) for h in after['highlights']]}"
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
