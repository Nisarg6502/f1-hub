"""Paint the cars for `/ghost`: one sheet per team, from side views of the real ones.

    python scripts/build_ghost_liveries.py --pictures <folder>
    python scripts/build_ghost_liveries.py --pictures <folder> --only McLaren

`<folder>` holds `<Team>-left.webp`: the pictures the teams page uses, from the
site's own `f1-scratch-assets` bucket (`cars/`).
Writes `frontend/public/ghost/liveries/<Team>.webp`, and where each driver's
numbers go in `frontend/src/lib/ghost/liveries.json`. With `--out`, both go in
that folder instead and the site is left alone.
"""

from __future__ import annotations

import argparse
import json
import sys
from concurrent.futures import ProcessPoolExecutor
from functools import partial
from pathlib import Path

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parent))

from ghostlivery.sheet import Livery, tyre_letters  # noqa: E402
from ghostlivery.teams import TEAMS  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "frontend/public/ghost/liveries"
LIST = ROOT / "frontend/src/lib/ghost/liveries.json"
#: What the lap files call each team.
NAMES = {
    "Alpine": "Alpine F1 Team", "Aston_Martin": "Aston Martin", "Haas": "Haas F1 Team",
    "Racing_Bulls": "RB F1 Team", "Red_Bull": "Red Bull",
}


def paint(pictures: Path, out: Path, team: str) -> dict:
    tyre = tyre_letters(Image.open(pictures / "McLaren-left.webp").convert("RGBA"))
    car = Livery(pictures, team)
    TEAMS[team](car)
    path = out / f"{team}.webp"
    car.sheet(tyre).save(path, quality=90, method=5, exact=True)
    print(f"{team:14s} {path.stat().st_size // 1024} KB", flush=True)
    return {"file": f"/ghost/liveries/{team}.webp", "satin": car.satin, "drivers": car.drivers}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--pictures", type=Path, required=True)
    parser.add_argument("--only", nargs="*")
    parser.add_argument("--out", type=Path, default=OUT)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    listing = LIST if args.out == OUT else args.out / LIST.name
    known = json.loads(listing.read_text(encoding="utf-8")) if listing.exists() else {}
    teams = args.only or list(TEAMS)
    with ProcessPoolExecutor(3) as pool:
        for team, entry in zip(teams, pool.map(partial(paint, args.pictures, args.out), teams)):
            known[NAMES.get(team, team)] = entry
    listing.write_text(json.dumps(dict(sorted(known.items())), separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
