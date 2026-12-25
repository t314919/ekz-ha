"""Background ingestion and authenticated, read-only Home Assistant queries."""

import asyncio
import logging
from datetime import datetime
from pathlib import Path

import voluptuous as vol
from homeassistant.components import websocket_api
from homeassistant.components.recorder import get_instance as get_recorder_instance
from homeassistant.components.recorder.statistics import statistics_during_period

from ..api.client import EkzApiClient
from ..api.session import EkzAuthenticationError, EkzRateLimited
from ..const import DOMAIN
from ..statistics.recorder import _energy_statistic_id
from .analysis import bounds, build_view
from .daily_comparison import register_daily_query
from .store import SERIES, SOURCES, ZURICH, Archive, availability, date_or_none

_LOGGER = logging.getLogger(__name__)
_DATA_KEY = f"{DOMAIN}_archive_ws_registered"
MAX_QUERY_DAYS = 31
BETWEEN_REQUESTS = 5
BETWEEN_PASSES = 15 * 60
API_TIMEOUT = 90


def archive_for(coordinator):
    return Archive(
        Path(
            coordinator.hass.config.path(
                ".storage", f"ekz_ha_consumption_{coordinator.config.entry_id}.sqlite3"
            )
        )
    )


async def run_archive(coordinator, entry):
    """Use an isolated session and leave recorder work on its existing schedule."""
    hass = coordinator.hass
    archive = archive_for(coordinator)
    # Let the existing integration start its import before archive traffic begins.
    await asyncio.sleep(60)
    client = EkzApiClient(
        entry.data["user"],
        entry.data["password"],
        entry.data.get("totp_secret"),
        entry.data.get("device_name"),
        archive_requests=True,
    )
    metadata = {}
    try:
        while True:
            today = datetime.now(ZURICH).date()
            delay = BETWEEN_PASSES
            try:
                await hass.async_add_executor_job(archive.initialize)
                for installation, info in list(coordinator.installations.items()):
                    if not installation.isascii() or not installation.isdecimal():
                        continue
                    try:
                        if metadata.get(installation, (None,))[0] != today:
                            await asyncio.sleep(BETWEEN_REQUESTS)
                            async with asyncio.timeout(API_TIMEOUT):
                                data = await client.get_installation_metadata(installation)
                            metadata[installation] = today, availability(data.raw_data)
                    except (EkzRateLimited, EkzAuthenticationError):
                        raise
                    except Exception as err:
                        _LOGGER.warning(
                            "EKZ archive metadata refresh failed (%s)", type(err).__name__
                        )
                        if installation not in metadata:
                            continue
                    for source, property_name in SOURCES.items():
                        feeds = metadata[installation][1]
                        # A nonempty feed list explicitly identifies available sources.
                        if feeds and property_name not in feeds:
                            continue
                        first, last = feeds.get(property_name, (None, None))
                        first = first or date_or_none(info.get("contract_start"))
                        last = min(last or today, today)
                        if first is None or first > last:
                            continue
                        try:
                            window = await hass.async_add_executor_job(
                                archive.next_window, installation, source, first, last, today
                            )
                            if window is None:
                                continue
                            _, start, end = window
                            await asyncio.sleep(BETWEEN_REQUESTS)
                            async with asyncio.timeout(API_TIMEOUT):
                                raw = await client.session.get_consumption_data(
                                    installation,
                                    f"PK_{property_name}",
                                    start.isoformat(),
                                    end.isoformat(),
                                )
                            await hass.async_add_executor_job(
                                archive.record, installation, source, first, today, window, raw
                            )
                        except (EkzRateLimited, EkzAuthenticationError):
                            raise
                        except Exception as err:
                            _LOGGER.warning(
                                "EKZ archive %s window failed (%s)", source, type(err).__name__
                            )
            except EkzRateLimited as err:
                delay = max(delay, err.delay)
                _LOGGER.warning("EKZ paused archive requests for %.0f seconds", delay)
            except Exception as err:
                _LOGGER.warning("EKZ archive cycle failed (%s)", type(err).__name__)
            await asyncio.sleep(delay)
    finally:
        await client.close()


def register_queries(hass):
    if not hass.data.get(_DATA_KEY):
        for command in (installations, query, revisions):
            websocket_api.async_register_command(hass, command)
        register_daily_query(hass, archive_for, get_coordinator)
        hass.data[_DATA_KEY] = True


def get_coordinator(hass, connection, msg):
    # Restrict the private meter history to HA administrators.
    if not connection.user.is_admin:
        connection.send_error(msg["id"], "unauthorized", "Administrator access required")
        return None
    coordinator = hass.data.get(DOMAIN, {}).get("coordinator")
    if coordinator is None or (
        "installation" in msg and msg["installation"] not in coordinator.installations
    ):
        connection.send_error(msg["id"], "not_found", "EKZ installation unavailable")
        return None
    return coordinator


@websocket_api.websocket_command({vol.Required("type"): "ekz_ha/archive/installations"})
@websocket_api.async_response
async def installations(hass, connection, msg):
    coordinator = get_coordinator(hass, connection, msg)
    if coordinator is not None:
        connection.send_result(msg["id"], sorted(coordinator.installations))


@websocket_api.websocket_command(
    {
        vol.Required("type"): "ekz_ha/archive/query",
        vol.Required("installation"): str,
        vol.Required("start"): str,
        vol.Required("end"): str,
        vol.Optional("include_raw", default=False): bool,
    }
)
@websocket_api.async_response
async def query(hass, connection, msg):
    coordinator = get_coordinator(hass, connection, msg)
    if coordinator is None:
        return
    start, end = date_or_none(msg["start"]), date_or_none(msg["end"])
    if not start or not end or not 0 <= (end - start).days < MAX_QUERY_DAYS or end.year >= 9999:
        connection.send_error(msg["id"], "invalid_format", "Choose 1–31 inclusive dates")
        return
    archive = archive_for(coordinator)
    rows = await hass.async_add_executor_job(archive.latest, msg["installation"], start, end)
    statistic = _energy_statistic_id(hass, msg["installation"], "consumption")
    first, stop = bounds(start, end)
    recorder_available = True
    try:
        data = await get_recorder_instance(hass).async_add_executor_job(
            statistics_during_period, hass, first, stop, {statistic}, "hour", None, {"state"}
        )
        recorded = (data or {}).get(statistic, [])
    except Exception as err:
        _LOGGER.debug("EKZ archive recorder query failed (%s)", type(err).__name__)
        recorded = []
        recorder_available = False
    fallback_days = set(coordinator._daily_statistics.get(statistic, []))
    result = await hass.async_add_executor_job(
        build_view, rows, recorded, fallback_days, start, end
    )
    result["recorder_available"] = recorder_available
    if msg["include_raw"]:
        result["raw"] = rows
    connection.send_result(msg["id"], result)


@websocket_api.websocket_command(
    {
        vol.Required("type"): "ekz_ha/archive/revisions",
        vol.Required("installation"): str,
        vol.Required("source"): vol.In(tuple(SOURCES)),
        vol.Required("series"): vol.In(tuple(SERIES.values())),
        vol.Required("utc"): vol.All(int, vol.Range(min=-62135596800, max=253402300799)),
        vol.Optional("before", default=2**63 - 1): vol.All(int, vol.Range(min=1, max=2**63 - 1)),
    }
)
@websocket_api.async_response
async def revisions(hass, connection, msg):
    coordinator = get_coordinator(hass, connection, msg)
    if coordinator is not None:
        rows = await hass.async_add_executor_job(
            archive_for(coordinator).revisions,
            msg["installation"],
            msg["source"],
            msg["series"],
            msg["utc"],
            msg["before"],
        )
        connection.send_result(msg["id"], rows)
