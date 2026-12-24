"""What it was like out there: where the sun was, the weather, and the tyres.

The pages light each circuit from this, so nothing here is art direction: the
sun is where it stood when the pole lap started, and it rains only if it rained.
"""

from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone

from . import fetch

#: How long a shower keeps the road wet after the gauge stops counting it.
WET_FOR = timedelta(minutes=25)
SLICKS = {"SOFT", "MEDIUM", "HARD"}


def sun_position(when: datetime, lat: float, lon: float) -> tuple[float, float]:
    """Azimuth (clockwise from north) and elevation, in degrees.

    NOAA's low-accuracy formulae: good to about 0.1 degrees, which is a fifth of
    the sun's own width.
    """
    when = when.astimezone(timezone.utc)
    days = (when - datetime(2000, 1, 1, 12, tzinfo=timezone.utc)).total_seconds() / 86400
    mean_long = math.radians((280.460 + 0.9856474 * days) % 360)
    anomaly = math.radians((357.528 + 0.9856003 * days) % 360)
    ecliptic = mean_long + math.radians(1.915 * math.sin(anomaly) + 0.020 * math.sin(2 * anomaly))
    tilt = math.radians(23.439 - 0.0000004 * days)
    right_ascension = math.atan2(math.cos(tilt) * math.sin(ecliptic), math.cos(ecliptic))
    declination = math.asin(math.sin(tilt) * math.sin(ecliptic))
    sidereal = math.radians((280.46061837 + 360.98564736629 * days + lon) % 360)
    hour = sidereal - right_ascension
    phi = math.radians(lat)
    elevation = math.asin(
        math.sin(phi) * math.sin(declination) + math.cos(phi) * math.cos(declination) * math.cos(hour)
    )
    azimuth = math.atan2(
        -math.sin(hour), math.tan(declination) * math.cos(phi) - math.sin(phi) * math.cos(hour)
    )
    return math.degrees(azimuth) % 360, math.degrees(elevation)


def _at(rows: list[dict], when: datetime) -> dict | None:
    rows = [r for r in rows if r.get("date")]
    return min(rows, key=lambda r: abs(datetime.fromisoformat(r["date"]) - when), default=None)


def is_wet(rows: list[dict], when: datetime, compound: str | None) -> bool:
    """Whether the road was wet. The tyres know better than the rain gauge."""
    if compound in ("INTERMEDIATE", "WET"):
        return True
    if compound in SLICKS:
        return False
    return any(
        r.get("rainfall")
        and r.get("date")
        and timedelta(0) <= when - datetime.fromisoformat(r["date"]) <= WET_FOR
        for r in rows
    )


def _covers(stint: dict, lap: int) -> bool:
    """Whether a stint includes a lap. OpenF1 leaves an end out now and then."""
    first, last = stint.get("lap_start"), stint.get("lap_end")
    return (first is None or first <= lap) and (last is None or lap <= last)


def _reading(row: dict | None, key: str, digits: int | None = None) -> float | int | None:
    value = (row or {}).get(key)
    return None if value is None else round(value, digits)


def for_session(session_key: int, pole: dict, lat: float, lon: float) -> dict:
    """Conditions at the start of the pole lap. `pole` is OpenF1's lap row."""
    when = datetime.fromisoformat(pole["date_start"])
    weather = fetch.get_json(f"{fetch.OPENF1}/weather?session_key={session_key}", throttle=True)
    stints = fetch.get_json(f"{fetch.OPENF1}/stints?session_key={session_key}", throttle=True)
    compound = next(
        (
            s.get("compound")
            for s in stints
            if s.get("driver_number") == pole["driver_number"] and _covers(s, pole["lap_number"])
        ),
        None,
    )
    now = _at(weather, when)
    azimuth, elevation = sun_position(when, lat, lon)
    return {
        "start": when.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "sun": {"azimuth": round(azimuth, 1), "elevation": round(elevation, 1)},
        "compound": compound,
        "wet": is_wet(weather, when, compound),
        "rain": bool(now and now.get("rainfall")),
        "air_c": _reading(now, "air_temperature", 1),
        "track_c": _reading(now, "track_temperature", 1),
        "humidity": _reading(now, "humidity"),
        "wind_ms": _reading(now, "wind_speed", 1),
        "wind_from": _reading(now, "wind_direction"),
    }
