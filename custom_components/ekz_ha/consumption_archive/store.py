"""SQLite archive of EKZ observations. Derived values live outside the archive."""

import json
import sqlite3
from contextlib import closing
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

ZURICH = ZoneInfo("Europe/Zurich")
SOURCES = {
    "profile": "VERB_15MIN",
    "edm": "VERB_TAG_EDM",
    "meter": "VERB_TAG_METER",
}
SERIES = {"series": "total", "seriesHt": "ht", "seriesNt": "nt"}
CHUNK_DAYS = 14

SCHEMA = """
CREATE TABLE IF NOT EXISTS fetch (
    id INTEGER PRIMARY KEY,
    installation TEXT NOT NULL,
    source TEXT NOT NULL,
    start_day TEXT NOT NULL,
    end_day TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    metadata TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS reading (
    installation TEXT NOT NULL,
    source TEXT NOT NULL,
    series TEXT NOT NULL,
    utc INTEGER NOT NULL,
    day TEXT NOT NULL,
    fetch_id INTEGER NOT NULL REFERENCES fetch(id),
    raw TEXT NOT NULL,
    PRIMARY KEY (installation, source, series, utc, fetch_id)
);
CREATE TABLE IF NOT EXISTS current (
    installation TEXT NOT NULL,
    source TEXT NOT NULL,
    series TEXT NOT NULL,
    utc INTEGER NOT NULL,
    fetch_id INTEGER NOT NULL,
    day TEXT NOT NULL,
    PRIMARY KEY (installation, source, series, utc),
    FOREIGN KEY (installation, source, series, utc, fetch_id)
        REFERENCES reading(installation, source, series, utc, fetch_id)
);
CREATE INDEX IF NOT EXISTS current_days ON current(installation, day);
CREATE TABLE IF NOT EXISTS progress (
    installation TEXT NOT NULL,
    source TEXT NOT NULL,
    start_day TEXT NOT NULL,
    next_day TEXT NOT NULL,
    recent_at TEXT,
    replay_day TEXT,
    replay_at TEXT,
    PRIMARY KEY (installation, source)
);
"""


def date_or_none(value):
    try:
        parsed = date.fromisoformat(value)
        return parsed if parsed > date.min else None
    except (TypeError, ValueError):
        return None


def availability(metadata):
    """Find EKZ availability records inside the installation metadata envelope."""
    found = {}
    if isinstance(metadata, list):
        for item in metadata:
            found.update(availability(item))
    elif isinstance(metadata, dict):
        if metadata.get("property") in SOURCES.values():
            found[metadata["property"]] = (
                date_or_none(metadata.get("ab")),
                date_or_none(metadata.get("bis")),
            )
        for item in metadata.values():
            if isinstance(item, (dict, list)):
                found.update(availability(item))
    return found


def decode_timestamp(value):
    raw = str(value)
    if len(raw) == 14 and raw.isascii() and raw.isdigit():
        ts = datetime.strptime(raw, "%Y%m%d%H%M%S")
    else:
        ts = datetime.fromisoformat(raw)
    return (ts if ts.tzinfo else ts.replace(tzinfo=UTC)).astimezone(UTC)


def encode(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)


class Archive:
    def __init__(self, path: Path):
        self.path = path

    def connect(self, *, readonly=False):
        db = sqlite3.connect(
            f"{self.path.as_uri()}?mode=ro" if readonly else self.path, uri=readonly, timeout=10
        )
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        return db

    def initialize(self):
        self.path.parent.mkdir(exist_ok=True)
        self.path.touch(mode=0o600, exist_ok=True)
        with closing(self.connect()) as db, db:
            db.execute("PRAGMA journal_mode = WAL")
            db.executescript(SCHEMA)

    def next_window(self, installation, source, first, last, today):
        """Pick a recent refresh, initial backfill, or one historical recheck."""
        with closing(self.connect(readonly=True)) as db:
            state = db.execute(
                "SELECT * FROM progress WHERE installation=? AND source=?",
                (installation, source),
            ).fetchone()
        cursor = first
        if state and state["start_day"] == first.isoformat():
            cursor = date.fromisoformat(state["next_day"])
        recent_start = max(first, last - timedelta(days=13))
        if not state or state["recent_at"] != today.isoformat():
            return "recent", recent_start, last
        if cursor < recent_start:
            return (
                "backfill",
                cursor,
                min(recent_start - timedelta(days=1), cursor + timedelta(days=CHUNK_DAYS - 1)),
            )
        if first < recent_start and state["replay_at"] != today.isoformat():
            replay = date_or_none(state["replay_day"]) or first
            if not first <= replay < recent_start:
                replay = first
            return (
                "replay",
                replay,
                min(recent_start - timedelta(days=1), replay + timedelta(days=CHUNK_DAYS - 1)),
            )
        return None

    def record(self, installation, source, first, today, window, raw):
        """Commit observations and their checkpoint in the same transaction."""
        kind, start, end = window
        if not 0 <= (end - start).days < CHUNK_DAYS:
            raise ValueError("Unexpected EKZ archive window")
        if raw == []:
            raw = {}
        if not isinstance(raw, dict) or (raw and not SERIES.keys() & raw.keys()):
            raise ValueError("Unexpected EKZ consumption response")
        metadata = {k: v for k, v in raw.items() if k not in SERIES}
        records = {}
        for key, name in SERIES.items():
            series = raw.get(key)
            if series is None:
                continue
            if not isinstance(series, dict) or not isinstance(series.get("values"), list):
                raise ValueError("Unexpected EKZ consumption series")
            metadata[key] = {k: v for k, v in series.items() if k != "values"}
            level = metadata[key].get("level") or raw.get("level")
            if level and level != ("QUARTER_HOUR" if source == "profile" else "DAY"):
                raise ValueError("Unexpected EKZ series resolution")
            for item in series["values"]:
                instant = decode_timestamp(item["timestamp"])
                local_day = instant.astimezone(ZURICH).date()
                day = (
                    local_day
                    if source == "profile"
                    else date_or_none(item.get("date")) or local_day
                )
                if not start <= day <= end:
                    continue
                identity = (name, int(instant.timestamp()))
                payload = encode(item)
                if identity in records and records[identity] != (day.isoformat(), payload):
                    raise ValueError("Conflicting EKZ observations for one timestamp")
                records[identity] = (day.isoformat(), payload)

        with closing(self.connect()) as db, db:
            batch = db.execute(
                "INSERT INTO fetch(installation,source,start_day,end_day,observed_at,metadata)"
                " VALUES(?,?,?,?,?,?)",
                (
                    installation,
                    source,
                    start.isoformat(),
                    end.isoformat(),
                    datetime.now(UTC).isoformat(),
                    encode(metadata),
                ),
            ).lastrowid
            for (series, utc), (day, payload) in records.items():
                key = installation, source, series, utc
                prior = db.execute(
                    "SELECT raw FROM current JOIN reading USING"
                    " (installation,source,series,utc,fetch_id)"
                    " WHERE installation=? AND source=? AND series=? AND utc=?",
                    key,
                ).fetchone()
                if prior and prior["raw"] == payload:
                    continue
                db.execute(
                    "INSERT INTO reading VALUES (?,?,?,?,?,?,?)", (*key, day, batch, payload)
                )
                db.execute(
                    "INSERT OR REPLACE INTO current VALUES (?,?,?,?,?,?)", (*key, batch, day)
                )
            db.execute(
                "INSERT INTO progress(installation,source,start_day,next_day) VALUES(?,?,?,?)"
                " ON CONFLICT(installation,source) DO UPDATE SET start_day=excluded.start_day,"
                " next_day=excluded.next_day,replay_day=NULL,replay_at=NULL"
                " WHERE progress.start_day<>excluded.start_day",
                (installation, source, first.isoformat(), first.isoformat()),
            )
            params = (installation, source)
            if kind == "recent":
                db.execute(
                    "UPDATE progress SET recent_at=? WHERE installation=? AND source=?",
                    (today.isoformat(), *params),
                )
            elif kind == "backfill":
                db.execute(
                    "UPDATE progress SET next_day=? WHERE installation=? AND source=?",
                    ((end + timedelta(days=1)).isoformat(), *params),
                )
            else:
                db.execute(
                    "UPDATE progress SET replay_at=?, replay_day=?"
                    " WHERE installation=? AND source=?",
                    (today.isoformat(), (end + timedelta(days=1)).isoformat(), *params),
                )

    def latest(self, installation, start, end):
        if not self.path.is_file():
            return []
        with closing(self.connect(readonly=True)) as db:
            rows = db.execute(
                "SELECT source,series,current.day,utc,raw,fetch_id FROM current"
                " JOIN reading USING(installation,source,series,utc,fetch_id)"
                " WHERE installation=? AND current.day BETWEEN ? AND ? ORDER BY utc",
                (installation, start.isoformat(), end.isoformat()),
            )
            return [{**dict(row), "raw": json.loads(row["raw"])} for row in rows]

    def revisions(self, installation, source, series, utc, before):
        if not self.path.is_file():
            return []
        with closing(self.connect(readonly=True)) as db:
            rows = db.execute(
                "SELECT raw,fetch_id,observed_at,start_day,end_day,metadata FROM reading"
                " JOIN fetch ON fetch.id=reading.fetch_id"
                " WHERE reading.installation=? AND reading.source=? AND series=? AND utc=?"
                " AND fetch_id < ? ORDER BY fetch_id DESC LIMIT 100",
                (installation, source, series, utc, before),
            )
            return [
                {
                    **dict(row),
                    "raw": json.loads(row["raw"]),
                    "metadata": json.loads(row["metadata"]),
                }
                for row in rows
            ]
