"""Where the 2026 cars may flatten their wings, read off the FIA's circuit maps.

DRS is gone. In 2026 every car may open its front and rear wing flaps in
"Straight Mode" zones, on every lap, and the FIA publishes a circuit map for
each event with those zones drawn on the road: red where they apply in normal
grip, blue where they apply in low grip. No timing feed says when a wing moved,
so this map and the car's own throttle and brake are what there is to go on.

The map is a vector drawing of the real circuit. This lays it over the road the
ghost laps are driven on (turn, scale and shift, nothing else), checks how well
it fits, and writes the zones into each round's payload as metres round the lap:

    "wings": {"normal": [[from, to], ...], "low": [[from, to], ...],
              "slippery": false, "fit_m": 1.1}

    pip install pymupdf numpy
    python scripts/build_ghost_wings.py --maps <folder of 01.pdf ... 23.pdf>

`slippery` is whether race control had declared low grip conditions when the
laps were set: the rear wing then stays up and only the front one opens
(sporting regulations B7.1.1 and B7.1.2). It is set in SLIPPERY below, by hand,
from the race control messages of that qualifying session.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np

SEASON = 2026
PAYLOADS = Path(__file__).resolve().parents[1] / "frontend" / "public" / "ghost" / str(SEASON)
#: Rounds whose laps were set after a LOW GRIP CONDITIONS message.
SLIPPERY = {20}
#: Circuits with no zones, whatever else is drawn in red on the map.
NONE = {"monaco"}
#: A map that sits further than this from the road is not used.
WORST_FIT_M = 9.0

ROAD, NORMAL, LOW = (0.89, 0.89, 0.89), (1.0, 0.0, 0.0), (0.0, 0.5, 1.0)


def shapes(page, fill, near=0.03):
    """Corner points of every shape filled with one colour."""
    out = []
    for drawing in page.get_drawings():
        colour = drawing.get("fill")
        if not colour or max(abs(a - b) for a, b in zip(colour, fill)) > near:
            continue
        points = []
        for item in drawing["items"]:
            if item[0] == "l":
                points += [(item[1].x, item[1].y), (item[2].x, item[2].y)]
            elif item[0] == "re":
                r = item[1]
                points += [(r.x0, r.y0), (r.x1, r.y0), (r.x1, r.y1), (r.x0, r.y1)]
            elif item[0] == "qu":
                points += [(p.x, p.y) for p in (item[1].ul, item[1].ur, item[1].lr, item[1].ll)]
            elif item[0] == "c":
                points += [(p.x, p.y) for p in item[1:]]
        if len(points) >= 2:
            out.append(np.array(points))
    return out


def along(points, step=1.2):
    """Points every so often along the edges of a shape."""
    out = [points]
    for a, b in zip(points, np.roll(points, -1, axis=0)):
        n = int(np.hypot(*(b - a)) / step)
        if n > 1:
            out.append(a + (b - a) * (np.arange(1, n) / n)[:, None])
    return np.vstack(out)


def umeyama(a, b):
    """The turn, scale and shift that best carry a onto b."""
    ca, cb = a.mean(0), b.mean(0)
    u, d, vt = np.linalg.svd((b - cb).T @ (a - ca) / len(a))
    s = np.diag([1.0, np.sign(np.linalg.det(u) * np.linalg.det(vt))])
    turn = u @ s @ vt
    scale = np.trace(np.diag(d) @ s) / ((a - ca) ** 2).sum(1).mean()
    return scale, turn, cb - scale * turn @ ca


def thin(points, cell):
    """One point per little square, so a crowd counts no more than a loner."""
    keys = np.unique(np.round(points / cell).astype(int), axis=0)
    return keys * cell


def nearest(points, cloud, k):
    """Mean of the k nearest points of a cloud, and how far off it is."""
    out, far = np.empty_like(points), np.empty(len(points))
    for i in range(0, len(points), 128):
        d = ((points[i:i + 128, None] - cloud[None]) ** 2).sum(2)
        pick = np.argpartition(d, k, axis=1)[:, :k]
        out[i:i + 128] = cloud[pick].mean(1)
        far[i:i + 128] = np.sqrt(np.take_along_axis(d, pick, 1).min(1))
    return out, far


def register(road_m, cloud):
    """Fit our road (metres, x east, y south) onto the map (points, y down)."""
    middle = road_m.mean(0)
    span = np.ptp(road_m, axis=0).max()
    lo, hi = np.percentile(cloud, 1, axis=0), np.percentile(cloud, 99, axis=0)
    best = None
    coarse, sketch = road_m[::14], thin(cloud, 4.0)
    for turn_deg in range(0, 360, 12):
        a = math.radians(turn_deg)
        turn = np.array([[math.cos(a), -math.sin(a)], [math.sin(a), math.cos(a)]])
        spun = (road_m - middle) @ turn.T
        size = np.ptp(spun, axis=0)
        scale = min((hi - lo) / size)
        shift = (lo + hi) / 2 - scale * (spun.max(0) + spun.min(0)) / 2 - scale * turn @ middle + scale * turn @ middle
        fit = (scale, turn, shift - scale * turn @ middle)
        for _ in range(16):
            here = fit[0] * coarse @ fit[1].T + fit[2]
            there, far = nearest(here, sketch, 3)
            keep = far <= np.quantile(far, 0.85)
            fit = umeyama(coarse[keep], there[keep])
        far = nearest(fit[0] * coarse @ fit[1].T + fit[2], sketch, 3)[1]
        score = far.mean() / fit[0]
        if fit[0] * span > 120 and (best is None or score < best[0]):
            best = (score, fit)
    fit = best[1]
    some = road_m[::3]
    for _ in range(14):
        here = fit[0] * some @ fit[1].T + fit[2]
        there, far = nearest(here, cloud, 10)
        keep = far <= np.quantile(far, 0.92)
        fit = umeyama(some[keep], there[keep])
    here = fit[0] * road_m @ fit[1].T + fit[2]
    there, _ = nearest(here, cloud, 10)
    return fit, np.hypot(*(there - here).T) / fit[0]


def zones(pieces, fit, road_m, length):
    """Stretches of road covered by one colour of line, in metres round the lap."""
    scale, turn, shift = fit
    covered = np.zeros(len(road_m), bool)
    spacing = length / len(road_m)
    for piece in pieces:
        points = (along(piece) - shift) @ turn / scale
        d = np.sqrt(((points[:, None] - road_m[None]) ** 2).sum(2))
        at, far = d.argmin(1), d.min(1)
        # Labels and the marks across the road stick out of it.
        if far.max() > 9:
            continue
        covered[at] = True
        reach = np.unwrap(at * 2 * math.pi / len(road_m)) * len(road_m) / (2 * math.pi)
        if np.ptp(reach) < len(road_m) / 4:
            covered[np.arange(int(reach.min()), int(reach.max()) + 1) % len(road_m)] = True
    out, i, n = [], 0, len(covered)
    if covered.all() or not covered.any():
        return out
    start = int(np.argmin(covered))
    ring = np.roll(covered, -start)
    while i < n:
        if not ring[i]:
            i += 1
            continue
        j = i
        while j < n and ring[j:j + 9].any():
            j += 1
        if (j - i) * spacing > 60:
            out.append([round(((start + i) % n) * spacing, 1), round(((start + j) % n) * spacing, 1)])
        i = j
    return sorted(out)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--maps", type=Path, required=True)
    parser.add_argument("--only", type=int, nargs="*")
    parser.add_argument("--write", action="store_true", help="without this it only reports")
    args = parser.parse_args()
    import fitz

    failed = False
    for path in sorted(PAYLOADS.glob("*.json"), key=lambda p: (len(p.stem), p.stem)):
        if not path.stem.isdigit() or (args.only and int(path.stem) not in args.only):
            continue
        round_ = int(path.stem)
        payload = json.loads(path.read_text(encoding="utf-8"))
        track = payload["track"]
        road = np.column_stack([np.array(track["e_dm"]) / 10, -np.array(track["n_dm"]) / 10])
        page = fitz.open(args.maps / f"{round_:02d}.pdf")[1]
        cloud = np.vstack([along(piece) for piece in shapes(page, ROAD)])
        cloud = thin(cloud[(cloud[:, 1] > 165) & (cloud[:, 1] < 740)], 1.2)
        fit, off = register(road, cloud)
        normal = zones(shapes(page, NORMAL), fit, road, track["length_m"])
        low = zones(shapes(page, LOW), fit, road, track["length_m"])
        if payload["circuitId"] in NONE:
            normal, low = [], []
        worst = float(np.quantile(off, 0.95))
        good = worst <= WORST_FIT_M
        failed |= not good
        print(f"R{round_:<2} {payload['circuitId']:15} fit {np.median(off):4.1f} m, 95% {worst:4.1f} m {'' if good else 'NOT USED, what was there is kept'}")
        print("    normal", normal)
        print("    low   ", low, flush=True)
        if args.write and good:
            payload["wings"] = {
                "normal": normal, "low": low, "slippery": round_ in SLIPPERY, "fit_m": round(float(np.median(off)), 1),
            }
            path.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8", newline="\n")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
