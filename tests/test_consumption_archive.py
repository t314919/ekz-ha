"""Regression tests for raw EKZ archive and read models."""

import asyncio
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from custom_components.ekz_ha.api.session import EkzRateLimited
from custom_components.ekz_ha.consumption_archive import (
    archive_for,
    query,
    register_queries,
    revisions,
    run_archive,
)
from custom_components.ekz_ha.consumption_archive.analysis import bounds, build_view
from custom_components.ekz_ha.consumption_archive.store import Archive, availability

DAY = date(2026, 12, 2)
INSTALLATION = "123456"
TIMESTAMP = 20261201230000
UTC_START = int(datetime(2026, 12, 1, 23, tzinfo=UTC).timestamp())


def response(value, status="VALID", level="QUARTER_HOUR"):
    return {
        "seriesHt": {
            "level": level,
            "ab": DAY.isoformat(),
            "sourceType": "fixture",
            "values": [
                {
                    "timestamp": TIMESTAMP,
                    "value": value,
                    "status": status,
                    "date": DAY.isoformat(),
                    "time": "00:00:00",
                }
            ],
        },
        "seriesNt": None,
    }


def test_archive_separates_sources_and_preserves_each_changed_version(tmp_path):
    path = tmp_path / "archive.sqlite3"
    archive = Archive(path)
    archive.initialize()
    window = ("recent", DAY, DAY)
    for value, status in [(0.4, "VALID"), (0.4, "VALID"), (0, "MISSING"), (0.4, "VALID")]:
        archive.record(INSTALLATION, "profile", DAY, DAY, window, response(value, status))
    archive.record(INSTALLATION, "edm", DAY, DAY, window, response(11, level="DAY"))
    archive.record(INSTALLATION, "meter", DAY, DAY, window, response(20, level="DAY"))
    archive.record(INSTALLATION, "profile", DAY, DAY, window, [])
    restarted = Archive(path)
    rows = restarted.latest(INSTALLATION, DAY, DAY)
    assert {r["source"]: r["raw"]["value"] for r in rows} == {
        "profile": 0.4,
        "edm": 11,
        "meter": 20,
    }
    versions = restarted.revisions(INSTALLATION, "profile", "ht", UTC_START, 2**63 - 1)
    assert [v["raw"]["status"] for v in versions] == ["VALID", "MISSING", "VALID"]
    assert [v["raw"]["timestamp"] for v in versions] == [TIMESTAMP] * 3
    assert versions[0]["metadata"]["seriesHt"]["sourceType"] == "fixture"
    assert versions[0]["start_day"] == DAY.isoformat()
    assert (
        restarted.revisions(INSTALLATION, "profile", "ht", UTC_START, versions[1]["fetch_id"])
        == versions[2:]
    )


def test_metadata_starts_and_retry_cursor(tmp_path):
    metadata = {
        "mappedProperties": [
            {"property": "VERB_15MIN", "ab": "2023-08-16", "bis": DAY.isoformat()},
            {"property": "VERB_TAG_METER", "ab": "2023-08-15", "bis": DAY.isoformat()},
            {"property": "VERBRAUCH_PK", "ab": "0001-01-01"},
        ]
    }
    starts = availability(metadata)
    first, last = starts["VERB_15MIN"]
    assert first == date(2023, 8, 16) and last == DAY
    assert starts["VERB_TAG_METER"][0] == date(2023, 8, 15)

    archive = Archive(tmp_path / "archive.sqlite3")
    archive.initialize()
    recent = archive.next_window(INSTALLATION, "profile", first, last, DAY)
    assert recent == ("recent", DAY - timedelta(days=13), DAY)
    archive.record(INSTALLATION, "profile", first, DAY, recent, response(1))
    window = archive.next_window(INSTALLATION, "profile", first, last, DAY)
    assert window == ("backfill", first, first + timedelta(days=13))
    with pytest.raises(ValueError):
        archive.record(INSTALLATION, "profile", first, DAY, window, {"error": "invalid"})
    assert archive.next_window(INSTALLATION, "profile", first, last, DAY) == window
    archive.record(INSTALLATION, "profile", first, DAY, window, {})
    assert archive.next_window(INSTALLATION, "profile", first, last, DAY)[1] == first + timedelta(
        days=14
    )
    assert archive.next_window(INSTALLATION, "edm", first, last, DAY)[0] == "recent"


@pytest.mark.parametrize(
    ("day", "slots"), [(date(2026, 3, 29), 92), (date(2026, 10, 25), 100), (DAY, 96)]
)
def test_dst_complete_hours_daily_and_night(day, slots):
    start, stop = bounds(day, day)
    first = int(start.timestamp())
    rows = [
        {
            "day": day.isoformat(),
            "source": "profile",
            "utc": utc,
            "series": series,
            "raw": {"value": value, "status": status},
        }
        for utc in range(first, int(stop.timestamp()), 900)
        for series, value, status in [("ht", 0, "NOT_AVAILABLE"), ("nt", 0.25, "VALID")]
    ]
    recorder = [{"start": first + index * 3600, "state": 2} for index in range(slots // 4)]
    view = build_view(rows, recorder, set(), day, day)
    assert len(view["quarters"]) == slots
    assert len(view["hours"]) == slots // 4
    assert {h["difference"] for h in view["hours"]} == {1}
    assert view["days"][0]["profile"] == slots / 4
    assert view["days"][0]["recorded"] == slots / 2
    assert view["days"][0]["night_kw"] == 1
    assert view["days"][0]["peak_kw"] == 1
    assert len({q["local"] for q in view["quarters"]}) == slots

    incomplete = build_view(rows[1:], [{"start": first, "state": 45}], {day.isoformat()}, day, day)
    assert incomplete["quarters"][0]["kwh"] is None
    assert incomplete["hours"][0]["calculated"] is None
    assert incomplete["hours"][0]["recorded"] is None
    assert incomplete["days"][0]["recorded"] == 45
    assert incomplete["days"][0]["profile"] is None


async def test_readonly_websocket_queries(hass, tmp_path, monkeypatch):
    hass.config.config_dir = str(tmp_path)
    install = {INSTALLATION: {"contract_start": "2023-08-16"}}
    coordinator = SimpleNamespace(
        hass=hass,
        config=SimpleNamespace(entry_id="entry"),
        installations=install,
        _daily_statistics={},
    )
    hass.data["ekz_ha"] = {"coordinator": coordinator}
    register_queries(hass)
    register_queries(hass)
    assert "ekz_ha/archive/query" in hass.data["websocket_api"]
    archive = archive_for(coordinator)
    await hass.async_add_executor_job(archive.initialize)
    await hass.async_add_executor_job(
        archive.record, INSTALLATION, "profile", DAY, DAY, ("recent", DAY, DAY), response(0.25)
    )
    recorder = Mock(
        async_add_executor_job=AsyncMock(
            return_value={
                f"ekz_ha:electricity_consumption_{INSTALLATION}": [
                    {"start": UTC_START, "state": 1}
                ],
            }
        )
    )
    monkeypatch.setattr(
        "custom_components.ekz_ha.consumption_archive.get_recorder_instance", lambda _hass: recorder
    )
    connection = Mock(user=SimpleNamespace(is_admin=False))
    msg = {
        "id": 1,
        "installation": INSTALLATION,
        "start": DAY.isoformat(),
        "end": DAY.isoformat(),
        "include_raw": True,
    }
    await query.__wrapped__(hass, connection, msg)
    connection.send_error.assert_called_once_with(
        1, "unauthorized", "Administrator access required"
    )
    recorder.async_add_executor_job.assert_not_called()

    connection.user.is_admin = True
    await query.__wrapped__(hass, connection, msg)
    result = connection.send_result.call_args.args[1]
    assert result["quarters"][0]["kwh"] == 0.25
    assert result["hours"][0]["recorded"] == 1
    assert result["raw"][0]["raw"]["timestamp"] == TIMESTAMP
    await revisions.__wrapped__(
        hass,
        connection,
        dict(
            msg,
            source="profile",
            series="ht",
            utc=UTC_START,
            before=2**63 - 1,
        ),
    )
    assert connection.send_result.call_args.args[1][0]["raw"]["value"] == 0.25


async def test_worker_uses_metadata_bounds_and_pauses_after_throttle(hass, tmp_path, monkeypatch):
    module = "custom_components.ekz_ha.consumption_archive"
    hass.config.config_dir = str(tmp_path)
    coordinator = SimpleNamespace(
        hass=hass,
        config=SimpleNamespace(entry_id="entry"),
        installations={INSTALLATION: {"contract_start": "2007-01-01"}},
    )
    entry = SimpleNamespace(data={"user": "test", "password": "test"})
    client = Mock(
        close=AsyncMock(),
        get_installation_metadata=AsyncMock(
            return_value=SimpleNamespace(
                raw_data={
                    "mappedProperties": [
                        {"property": "VERB_15MIN", "ab": "2023-08-16", "bis": DAY.isoformat()},
                        {"property": "VERB_TAG_EDM", "ab": "2023-08-16", "bis": DAY.isoformat()},
                        {"property": "VERB_TAG_METER", "ab": "2023-08-15", "bis": DAY.isoformat()},
                    ],
                }
            )
        ),
        session=SimpleNamespace(
            get_consumption_data=AsyncMock(
                side_effect=[
                    response(0.25),
                    EkzRateLimited("1200"),
                ]
            )
        ),
    )
    delays = []

    async def sleep(seconds):
        delays.append(seconds)
        if seconds >= 900:
            raise asyncio.CancelledError

    monkeypatch.setattr(module + ".asyncio", SimpleNamespace(sleep=sleep, timeout=asyncio.timeout))
    monkeypatch.setattr(module + ".EkzApiClient", Mock(return_value=client))
    current_time = Mock(now=Mock(return_value=datetime(2026, 12, 5, 12, tzinfo=UTC)))
    monkeypatch.setattr(module + ".datetime", current_time)
    with pytest.raises(asyncio.CancelledError):
        await run_archive(coordinator, entry)

    assert delays == [60, 5, 5, 5, 1200]
    assert client.session.get_consumption_data.await_args_list[0].args == (
        INSTALLATION,
        "PK_VERB_15MIN",
        "2026-11-19",
        "2026-12-02",
    )
    assert client.session.get_consumption_data.await_args_list[1].args[1] == "PK_VERB_TAG_EDM"
    archive = archive_for(coordinator)
    backfill = await hass.async_add_executor_job(
        archive.next_window, INSTALLATION, "profile", date(2023, 8, 16), DAY, date(2026, 12, 5)
    )
    assert backfill == ("backfill", date(2023, 8, 16), date(2023, 8, 29))
    not_advanced = await hass.async_add_executor_job(
        archive.next_window, INSTALLATION, "edm", date(2023, 8, 16), DAY, date(2026, 12, 5)
    )
    assert not_advanced[0] == "recent"
    client.close.assert_awaited_once()


async def test_integration_serves_packaged_explorer_module():
    from pathlib import Path

    from custom_components.ekz_ha import async_setup

    http = Mock(async_register_static_paths=AsyncMock())
    assert await async_setup(SimpleNamespace(http=http), {})
    [route] = http.async_register_static_paths.await_args.args[0]
    assert route.url_path == "/ekz_ha/ekz-consumption-explorer.js"
    assert Path(route.path).is_file()
