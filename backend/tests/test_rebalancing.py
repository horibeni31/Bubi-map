import unittest
from unittest.mock import MagicMock, patch

from app import database_manager
from app.database_manager import _max_urgency, _move_to_half, _peak_bucket

HOUR = 3600.0


def station(station_id, bikes, docks):
    return {
        "station_id": station_id, "name": f"Station {station_id}", "lat": 47.5, "lon": 19.0,
        "capacity": bikes + docks, "num_bikes_available": bikes, "num_docks_available": docks,
    }


def stats(empty_share=0.0, full_share=0.0):
    """Station stats over 10 hours spent empty/full for the given shares."""
    total = 10 * HOUR
    return {
        "total_s": total, "empty_s": total * empty_share, "full_s": total * full_share,
        "empty_events": 1, "full_events": 1, "has_docks": True,
        "buckets": {0: (total, total * empty_share, total * full_share)},
    }


class ReportHarness:
    """Runs get_rebalancing_report against in-memory stations and stats."""

    def __init__(self, stations, per_station):
        self.stations = stations
        self.per_station = per_station
        self.batches = []

    def fake_stats(self, cur, days, station_ids=None):
        self.batches.append(None if station_ids is None else list(station_ids))
        ids = self.per_station if station_ids is None else station_ids
        return {i: self.per_station[i] for i in ids if i in self.per_station}

    def run(self, **kwargs):
        cursor = MagicMock()
        connection = MagicMock()
        connection.cursor.return_value.__enter__.return_value = cursor
        with patch.object(database_manager, "connect_to_db", return_value=connection), \
                patch.object(database_manager, "_station_row_to_dict", side_effect=lambda row: row), \
                patch.object(database_manager, "_rebalancing_stats", side_effect=self.fake_stats):
            cursor.fetchall.return_value = self.stations
            return database_manager.get_rebalancing_report(**kwargs)


class HelperTests(unittest.TestCase):
    def test_move_to_half_rounds_away_from_zero(self):
        self.assertEqual(_move_to_half(station("a", 0, 10)), 5)
        self.assertEqual(_move_to_half(station("a", 0, 1)), 1)
        self.assertEqual(_move_to_half(station("a", 1, 0)), -1)
        self.assertEqual(_move_to_half(station("a", 5, 5)), 0)

    def test_max_urgency_only_counts_moves_the_action_allows(self):
        empty = station("a", 0, 10)  # would need 5 bikes brought
        self.assertEqual(_max_urgency(empty, None), (5, 1.0))
        self.assertEqual(_max_urgency(empty, "supply"), (5, 1.0))
        self.assertEqual(_max_urgency(empty, "remove"), (0, 1.0))

    def test_peak_bucket_picks_the_earliest_slot_on_a_tie(self):
        buckets = {3: (HOUR, HOUR, 0), 1: (HOUR, HOUR, 0), 2: (HOUR, 0, 0)}
        self.assertEqual(_peak_bucket(buckets, 1), 1)


class LimitedReportTests(unittest.TestCase):
    def setUp(self):
        # Most urgent by current fill: e (move 10), d (8), c (6), b (4), a (2)
        self.stations = [station("a", 0, 4), station("b", 0, 8), station("c", 0, 12),
                         station("d", 0, 16), station("e", 0, 20)]

    def test_without_limit_reads_everything_at_once(self):
        harness = ReportHarness(self.stations, {i: stats(empty_share=0.9) for i in "abcde"})

        result = harness.run(days=7)

        self.assertEqual(harness.batches, [None])
        self.assertEqual([s["station_id"] for s in result["stations"]], list("edcba"))
        self.assertTrue(result["complete"])

    def test_stops_once_no_unread_station_can_rank_higher(self):
        harness = ReportHarness(self.stations, {i: stats(empty_share=0.9) for i in "abcde"})

        result = harness.run(days=7, limit=1)

        # first batch is 2 x limit, the most urgent candidates first
        self.assertEqual(harness.batches, [["e", "d"]])
        self.assertEqual([s["station_id"] for s in result["stations"]], ["e"])
        self.assertFalse(result["complete"])

    def test_keeps_reading_past_stations_that_do_not_qualify(self):
        # e and d are empty now but not often: they are skipped
        per_station = {"e": stats(0.1), "d": stats(0.1), "c": stats(0.9), "b": stats(0.9), "a": stats(0.9)}
        harness = ReportHarness(self.stations, per_station)

        result = harness.run(days=7, limit=2)

        self.assertEqual(harness.batches, [["e", "d", "c", "b"]])
        self.assertEqual([s["station_id"] for s in result["stations"]], ["c", "b"])

    def test_matches_the_full_report(self):
        per_station = {"e": stats(0.2), "d": stats(0.6), "c": stats(0.9), "b": stats(0.3), "a": stats(0.7)}
        full = ReportHarness(self.stations, per_station).run(days=7)["stations"]

        for limit in range(1, 6):
            limited = ReportHarness(self.stations, per_station).run(days=7, limit=limit)["stations"]
            self.assertEqual(limited, full[:limit])

    def test_action_filter(self):
        stations = self.stations + [station("f", 10, 0)]  # full now, should lose 5 bikes
        per_station = {i: stats(empty_share=0.9) for i in "abcde"} | {"f": stats(full_share=0.9)}
        harness = ReportHarness(stations, per_station)

        result = harness.run(days=7, limit=1, action="remove")

        # f is the only station that can need bikes taken away, so it is read first
        self.assertEqual(harness.batches[0][0], "f")
        self.assertEqual([(s["station_id"], s["suggested_move"]) for s in result["stations"]], [("f", -5)])

    def test_both_above_half_is_empty_without_reading(self):
        harness = ReportHarness(self.stations, {})

        result = harness.run(days=7, min_share=0.75, limit=5, action="both")

        self.assertEqual(result["stations"], [])
        self.assertEqual(harness.batches, [])


if __name__ == "__main__":
    unittest.main()
