"""Run against the original installed archive implementation (no HA startup)."""
import hashlib
import importlib.util
import json
import sys
import tempfile
import types
import unittest
from datetime import date, timedelta
from pathlib import Path

archive_dir = Path(__file__).resolve().parents[1] / "custom_components/ekz_ha/consumption_archive"
pkg = types.ModuleType("testarchive")
pkg.__path__ = [str(archive_dir)]
sys.modules[pkg.__name__] = pkg


def load(name, path):
    spec = importlib.util.spec_from_file_location("testarchive."+name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


store = load("store", archive_dir / "store.py")
analysis = load("analysis", archive_dir / "analysis.py")
extension = load("daily_comparison", archive_dir / "daily_comparison.py")


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.db = store.Archive(Path(self.tmp.name) / "archive.sqlite3")
        self.db.initialize()

    def record(self, day, source, series):
        self.db.record("42", source, day, day, ("recent", day, day), {
            key: {"level": "QUARTER_HOUR" if source == "profile" else "DAY",
                  "values": vals} for key, vals in series.items()
        })

    def make(self, day, missing=False, meter=60):
        first, stop = analysis.bounds(day, day)
        stamps = list(range(int(first.timestamp()), int(stop.timestamp()), 900))
        ht = []; nt = []
        for i, stamp in enumerate(stamps):
            if missing and i == 3:
                continue
            from datetime import datetime, UTC
            ts = datetime.fromtimestamp(stamp, UTC).isoformat()
            ht.append({"timestamp":ts,"value":0.25 if i%2==0 else 0,
                       "status":"VALID" if i%2==0 else "NOT_AVAILABLE"})
            nt.append({"timestamp":ts,"value":0.25 if i%2 else 0,
                       "status":"VALID" if i%2 else "NOT_AVAILABLE"})
        self.record(day,"profile",{"seriesHt":ht,"seriesNt":nt})
        if meter is not None:
            self.record(day,"meter",{"series":[{"timestamp":first.isoformat(),
                "date":day.isoformat(),"value":meter,"status":"VALID"}]})
        return len(stamps)

    def read(self,start,end=None):
        return extension.daily_projection(self.db,"42",start,end or start)["days"]

    def test_normal_day_and_legacy_equivalence(self):
        day=date(2026,12,3)
        self.assertEqual(self.make(day),96)
        row=self.read(day)[0]
        self.assertEqual(row,{"day":"2026-12-03","meter":60,"profile":24,
                             "gap":36,"slots":96,"observed_slots":96})
        legacy=analysis.build_view(self.db.latest("42",day,day),[],set(),day,day)["days"][0]
        for k in ("meter","profile","slots","observed_slots"):
            self.assertEqual(legacy[k],row[k])

    def test_dst(self):
        for day, expected in [(date(2026,3,29),92),(date(2026,10,25),100)]:
            self.assertEqual(self.make(day),expected)
            row=self.read(day)[0]
            self.assertEqual(row["slots"],expected)
            self.assertEqual(row["profile"],expected/4)

    def test_missing_and_no_meter(self):
        day=date(2026,12,3)
        self.make(day,missing=True)
        row=self.read(day)[0]
        self.assertIsNone(row["profile"])
        self.assertIsNone(row["gap"])
        self.assertEqual(row["meter"],60)
        self.assertEqual(row["observed_slots"],95)
        day+=timedelta(days=1)
        self.make(day,meter=None)
        row=self.read(day)[0]
        self.assertEqual(row["profile"],24)
        self.assertIsNone(row["meter"])
        self.assertIsNone(row["gap"])

    def test_history_no_data_and_readonly(self):
        day=date(2026,12,3)
        self.make(day)
        # Ensure all DB bytes, including WAL if present, remain the same.
        def hashes():
            return {p.name:hashlib.sha256(p.read_bytes()).hexdigest()
                    for p in self.db.path.parent.glob("*.sqlite3*")
                    if not p.name.endswith("-shm") and p.stat().st_size}
        before=hashes()
        rows=self.read(date(2011,12,4),day)
        self.assertEqual(len(rows),(day-date(2011,12,4)).days+1)
        self.assertIsNone(rows[0]["meter"])
        self.assertIsNone(rows[0]["profile"])
        self.assertEqual(rows[0]["observed_slots"],0)
        self.assertEqual(rows[-1]["gap"],36)
        self.assertEqual(before,hashes())

    def test_zero_is_valid_and_current_revision(self):
        day=date(2026,12,3)
        self.make(day,meter=0)
        self.assertEqual(self.read(day)[0]["meter"],0)
        first,_=analysis.bounds(day,day)
        self.record(day,"meter",{"series":[{"timestamp":first.isoformat(),
            "date":day.isoformat(),"value":80,"status":"VALID"}]})
        self.assertEqual(self.read(day)[0]["gap"],56)

    def test_reject_invalid_range(self):
        with self.assertRaises(ValueError):
            self.read(date(2000,1,1),date(2026,1,1))

    def test_isolation(self):
        day=date(2026,12,3)
        self.make(day)
        other=extension.daily_projection(self.db,"43",day,day)["days"][0]
        self.assertIsNone(other["meter"])
        self.assertIsNone(other["profile"])


if __name__ == "__main__":
    unittest.main()
