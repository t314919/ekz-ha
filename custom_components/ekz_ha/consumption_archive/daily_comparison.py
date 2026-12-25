"""Daily-only, read-only projection of the existing EKZ consumption archive."""
from collections import defaultdict
from contextlib import closing
from datetime import timedelta
from itertools import groupby
import json
import logging

from .analysis import bounds, combine, total
from .store import date_or_none

MAX_DAYS = 5500
_LOGGER = logging.getLogger(__name__)


def _day(day, records):
    profile = defaultdict(dict)
    meter = {}
    expected = defaultdict(set)
    for row in records:
        source, series = row["source"], row["series"]
        raw = json.loads(row["raw"])
        expected[source].add(series)
        if source == "profile":
            profile[row["utc"]][series] = raw
        elif source == "meter":
            meter[series] = raw
    first, stop = bounds(day, day)
    quarters = [
        combine(profile.get(utc, {}), expected["profile"])[0]
        for utc in range(int(first.timestamp()), int(stop.timestamp()), 900)
    ]
    measured = combine(meter, expected["meter"])[0]
    summed = total(quarters)
    return {
        "day": day.isoformat(),
        "meter": measured,
        "profile": summed,
        "gap": round(measured - summed, 9)
        if measured is not None and summed is not None else None,
        "slots": len(quarters),
        "observed_slots": sum(value is not None for value in quarters),
    }


def daily_projection(archive, installation, start, end):
    """Stream a single consistent SQLite snapshot; no writes or recorder access."""
    if not 0 <= (end - start).days < MAX_DAYS or end.year >= 9999:
        raise ValueError("Invalid date range")
    days = []
    day = start
    if archive.path.is_file():
        with closing(archive.connect(readonly=True)) as db:
            db.execute("PRAGMA query_only = ON")
            cursor = db.execute(
                "SELECT current.day AS day, source, series, utc, raw FROM current"
                " JOIN reading USING(installation,source,series,utc,fetch_id)"
                " WHERE installation=? AND current.day BETWEEN ? AND ?"
                " AND source IN ('profile','meter') ORDER BY current.day, utc",
                (installation, start.isoformat(), end.isoformat()),
            )
            for key, rows in groupby(cursor, key=lambda row: row["day"]):
                current = date_or_none(key)
                if current is None or not start <= current <= end:
                    raise ValueError("Invalid archive day")
                while day < current:
                    days.append(_day(day, ()))
                    day += timedelta(days=1)
                days.append(_day(day, rows))
                day += timedelta(days=1)
    while day <= end:
        days.append(_day(day, ()))
        day += timedelta(days=1)
    return {"version": 1, "installation": installation, "start": start.isoformat(),
            "end": end.isoformat(), "days": days}


def register_daily_query(hass, archive_for, get_coordinator):
    """Register through the existing integration's admin and installation guard."""
    import voluptuous as vol
    from homeassistant.components import websocket_api

    @websocket_api.websocket_command({
        vol.Required("type"): "ekz_ha/archive/daily_comparison",
        vol.Required("installation"): str,
        vol.Required("start"): str,
        vol.Required("end"): str,
    })
    @websocket_api.async_response
    async def daily_query(hass, connection, msg):
        coordinator = get_coordinator(hass, connection, msg)
        if coordinator is None:
            return
        start, end = date_or_none(msg["start"]), date_or_none(msg["end"])
        if not start or not end or not 0 <= (end-start).days < MAX_DAYS or end.year >= 9999:
            connection.send_error(msg["id"], "invalid_format", "Choose 1–5500 inclusive dates")
            return
        try:
            result = await hass.async_add_executor_job(
                daily_projection, archive_for(coordinator), msg["installation"], start, end
            )
        except Exception as err:
            _LOGGER.warning("EKZ daily archive query failed (%s)", type(err).__name__)
            connection.send_error(msg["id"], "archive_error", "Could not read EKZ archive")
            return
        connection.send_result(msg["id"], result)

    websocket_api.async_register_command(hass, daily_query)
