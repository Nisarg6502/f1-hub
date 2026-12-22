"""Raw inputs for a ghost lap, cached on disk.

Two sources:

- **our own backend** for who qualified where and with what time. It is the same
  classification the race page shows, so a ghost can never disagree with it.
- **OpenF1** for the lap list and the two telemetry feeds: `location` (x/y/z)
  and `car_data` (speed, throttle, brake, gear, rpm), both at roughly 4 Hz.

Everything OpenF1 returns is written to `.cache/ghostlap/` keyed by the exact
query, so the first run is slow and every later one is offline. That matters
because the alignment and motion code gets re-run constantly while it is being
tuned, and OpenF1 is a free service that answers 429 when leaned on. Requests
are strictly serial and spaced out for the same reason.
"""

from __future__ import annotations

import hashlib
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

OPENF1 = "https://api.openf1.org/v1"
BACKEND = "https://f1-backend-1076575666662.asia-south1.run.app/api"
CACHE_DIR = Path(__file__).resolve().parents[2] / ".cache" / "ghostlap"

#: The free tier allows about 30 requests a minute.
MIN_INTERVAL_S = 2.05
#: Seconds of telemetry fetched either side of the lap, so interpolation at the
#: line never runs off the end of the data.
PAD_S = 2.0

#: Set `GHOSTLAP_OFFLINE=1` to fail on a cold cache instead of reaching for the
#: network, so tuning the maths can never start a second client by accident.
OFFLINE = os.getenv("GHOSTLAP_OFFLINE") == "1"

_last_call = 0.0


class FetchError(RuntimeError):
    """An upstream request failed for good."""


def _cache_path(url: str) -> Path:
    digest = hashlib.sha256(url.encode()).hexdigest()[:24]
    return CACHE_DIR / f"{digest}.json"


def get_json(url: str, *, throttle: bool, retries: int = 7, changes: bool = False) -> Any:
    """Fetch, or read back what was fetched before.

    `changes` marks the lists that grow through a season. Those are fetched
    again each run, or next month's round would be looked up in this month's.
    """
    path = _cache_path(url)
    if path.exists() and (OFFLINE or not changes):
        return json.loads(path.read_text(encoding="utf-8"))
    if OFFLINE:
        raise FetchError(f"not cached: {url}")

    global _last_call
    for attempt in range(retries):
        if throttle:
            wait = MIN_INTERVAL_S - (time.monotonic() - _last_call)
            if wait > 0:
                time.sleep(wait)
            _last_call = time.monotonic()
        try:
            with urllib.request.urlopen(url, timeout=90) as response:
                data = json.load(response)
            CACHE_DIR.mkdir(parents=True, exist_ok=True)
            # Write-then-rename: a run killed mid-write must not leave half a
            # file that every later run then trusts.
            partial = path.with_suffix(".part")
            partial.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
            partial.replace(path)
            return data
        except urllib.error.HTTPError as error:
            # OpenF1 answers 404 for "no rows matched". That is an answer.
            if error.code == 404:
                return []
            if error.code in (429, 500, 502, 503, 504):
                time.sleep(4 * (attempt + 1))
                continue
            raise FetchError(f"{error.code} for {url}") from error
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
            time.sleep(3 * (attempt + 1))
    raise FetchError(f"gave up on {url}")


def season_races(year: int) -> list[dict]:
    data = get_json(f"{BACKEND}/races?year={year}", throttle=False, changes=True)
    return data["races"] if isinstance(data, dict) else data


def qualifying(year: int, round_no: int) -> list[dict]:
    data = get_json(
        f"{BACKEND}/qualifying_results?year={year}&round={round_no}", throttle=False, changes=True
    )
    return data.get("results") or []


def qualifying_sessions(year: int) -> list[dict]:
    rows = get_json(f"{OPENF1}/sessions?year={year}&session_type=Qualifying", throttle=True, changes=True)
    return [
        row
        for row in rows
        if row["session_name"] == "Qualifying" and not row.get("is_cancelled")
    ]


def session_laps(session_key: int) -> list[dict]:
    return get_json(f"{OPENF1}/laps?session_key={session_key}", throttle=True)


def telemetry(
    endpoint: str, session_key: int, number: int, start: datetime, seconds: float
) -> list[dict]:
    lo = urllib.parse.quote((start - timedelta(seconds=PAD_S)).isoformat())
    hi = urllib.parse.quote((start + timedelta(seconds=seconds + PAD_S)).isoformat())
    return get_json(
        f"{OPENF1}/{endpoint}?session_key={session_key}&driver_number={number}"
        f"&date%3E={lo}&date%3C={hi}",
        throttle=True,
    )


def parse_time(text: str | None) -> float | None:
    """`1:44.361` -> 104.361. None for blank or unparseable."""
    if not text:
        return None
    try:
        minutes, _, seconds = text.rpartition(":")
        return round((int(minutes) if minutes else 0) * 60 + float(seconds), 3)
    except ValueError:
        return None


def classification_time(row: dict) -> tuple[float | None, str | None]:
    """The time that set a driver's grid slot, and the segment it came from.

    Not simply their fastest lap: a driver who went quicker in Q2 than in Q3 is
    still classified on Q3.
    """
    for segment in ("Q3", "Q2", "Q1"):
        seconds = parse_time(row.get(segment))
        if seconds is not None:
            return seconds, segment
    return None, None


def match_lap(laps: list[dict], number: int, seconds: float) -> dict | None:
    """The lap in OpenF1's list that produced a classified time.

    Matched on the time itself, so a quicker lap that was later deleted for
    track limits can never be picked up by mistake.
    """
    best = None
    best_gap = 0.0025
    for lap in laps:
        if lap.get("driver_number") != number or not lap.get("lap_duration"):
            continue
        if not lap.get("date_start"):
            continue
        gap = abs(lap["lap_duration"] - seconds)
        if gap < best_gap:
            best, best_gap = lap, gap
    return best


def session_for_race(race: dict, sessions: list[dict]) -> dict | None:
    """OpenF1 session for a race, matched on the qualifying start time."""
    quali = race.get("Qualifying") or {}
    if not quali.get("date"):
        return None
    stamp = f"{quali['date']}T{(quali.get('time') or '12:00:00Z').replace('Z', '+00:00')}"
    target = datetime.fromisoformat(stamp)
    best = min(
        sessions,
        key=lambda s: abs(datetime.fromisoformat(s["date_start"]) - target),
        default=None,
    )
    if best is None:
        return None
    gap = abs(datetime.fromisoformat(best["date_start"]) - target)
    return best if gap <= timedelta(hours=18) else None


def round_inputs(year: int, round_no: int, top: int = 10) -> dict:
    """Everything needed to bake one round. Hits the network only on a cold cache."""
    race = next(r for r in season_races(year) if int(r["round"]) == round_no)
    session = session_for_race(race, qualifying_sessions(year))
    if session is None:
        raise FetchError(f"no OpenF1 qualifying session for round {round_no}")
    rows = qualifying(year, round_no)
    if not rows:
        raise FetchError(f"no qualifying classification for round {round_no}")
    laps = session_laps(session["session_key"])

    entries = []
    skipped = []
    for row in rows[:top]:
        seconds, segment = classification_time(row)
        number = int(row["number"])
        lap = match_lap(laps, number, seconds) if seconds else None
        if lap is None:
            skipped.append(row["Driver"].get("code") or str(number))
            continue
        start = datetime.fromisoformat(lap["date_start"])
        entries.append(
            {
                "row": row,
                "seconds": seconds,
                "segment": segment,
                "lap": lap,
                "location": telemetry(
                    "location", session["session_key"], number, start, seconds
                ),
                "car_data": telemetry(
                    "car_data", session["session_key"], number, start, seconds
                ),
            }
        )
    return {
        "race": race,
        "session": session,
        "classification": rows,
        "entries": entries,
        "skipped": skipped,
    }
