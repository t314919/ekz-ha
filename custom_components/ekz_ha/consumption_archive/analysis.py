"""Read models for the explorer. All grouping uses interval-start semantics."""

from collections import defaultdict
from datetime import UTC, datetime, time, timedelta
from math import isfinite

from .store import ZURICH


def bounds(start, end):
    return (
        datetime.combine(start, time.min, ZURICH).astimezone(UTC),
        datetime.combine(end + timedelta(days=1), time.min, ZURICH).astimezone(UTC),
    )


def number(value):
    return value if type(value) in (int, float) and isfinite(value) else None


def total(values):
    return round(sum(values), 9) if values and None not in values else None


def combine(records, expected):
    active = {}
    inactive = set()
    for series, raw in records.items():
        value = number(raw.get("value"))
        status = raw.get("status", "VALID")
        if value is not None and status not in ("MISSING", "NOT_AVAILABLE"):
            active[series] = value
        elif status == "NOT_AVAILABLE" and value == 0:
            inactive.add(series)
    # Prefer a supplied total for the same timestamp. Split tariffs are
    # usable only when all expected tariffs are covered and one is active.
    split = expected & {"ht", "nt"}
    value = active.get("total")
    if value is None and split <= (active.keys() | inactive) and split & active.keys():
        value = total([active.get(key, 0) for key in sorted(split)])
    return (
        value,
        active.get("ht", 0 if "ht" in inactive else None),
        active.get("nt", 0 if "nt" in inactive else None),
    )


def build_view(rows, recorded, fallback_days, start, end):
    profile = defaultdict(dict)
    daily = defaultdict(dict)
    expected = defaultdict(set)
    for row in rows:
        day, source, series = row["day"], row["source"], row["series"]
        expected[day, source].add(series)
        if source == "profile":
            profile[row["utc"]][series] = row["raw"]
        else:
            daily[day, source][series] = row["raw"]

    recorder = {}
    for row in recorded:
        raw_start = row["start"]
        ts = int(raw_start.timestamp()) if isinstance(raw_start, datetime) else int(raw_start)
        recorder[ts] = number(row.get("state"))

    first, stop = bounds(start, end)
    quarters, hours, days = [], [], []
    day_quarters, day_hours = [], []
    for utc in range(int(first.timestamp()), int(stop.timestamp()), 900):
        local = datetime.fromtimestamp(utc, ZURICH)
        day = local.date().isoformat()
        value, ht, nt = combine(profile[utc], expected[day, "profile"])
        quarter = {"utc": utc, "local": local.isoformat(), "kwh": value, "ht": ht, "nt": nt}
        quarters.append(quarter)
        day_quarters.append(quarter)
        if local.minute == 45:
            hour_start = utc - 2700
            calculated = total([slot["kwh"] for slot in day_quarters[-4:]])
            recorded_value = recorder.get(hour_start) if day not in fallback_days else None
            hour = {
                "utc": hour_start,
                "calculated": calculated,
                "recorded": recorded_value,
                "difference": (
                    round(recorded_value - calculated, 9)
                    if recorded_value is not None and calculated is not None
                    else None
                ),
            }
            hours.append(hour)
            day_hours.append(hour)
        if local.hour == 23 and local.minute == 45:
            night = [q["kwh"] for q in day_quarters if q["local"][11:16] < "06:00"]
            night_energy = total(night)
            available = [q for q in day_quarters if q["kwh"] is not None]
            peak = max(available, key=lambda q: q["kwh"], default=None)
            days.append(
                {
                    "day": day,
                    "profile": total([q["kwh"] for q in day_quarters]),
                    "edm": combine(daily[day, "edm"], expected[day, "edm"])[0],
                    "meter": combine(daily[day, "meter"], expected[day, "meter"])[0],
                    "recorded": (
                        recorder.get(day_quarters[0]["utc"])
                        if day in fallback_days
                        else total([h["recorded"] for h in day_hours])
                    ),
                    "recorded_daily_fallback": day in fallback_days,
                    "slots": len(day_quarters),
                    "observed_slots": len(available),
                    "peak_kw": round(peak["kwh"] * 4, 9) if peak else None,
                    "peak_local": peak["local"] if peak else None,
                    "night_kw": round(night_energy * 4 / len(night), 9)
                    if night_energy is not None
                    else None,
                }
            )
            day_quarters, day_hours = [], []
    return {"quarters": quarters, "hours": hours, "days": days}
