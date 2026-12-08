import unittest
from unittest.mock import MagicMock, patch

from app import database_manager
from app.database_manager import compress_history

MINUTE_MS = 60 * 1000


def snapshots(*values, start=0, step_ms=MINUTE_MS):
    """Consecutive one-minute snapshots from (bikes, docks) pairs."""
    return [
        {"timestamp": start + index * step_ms, "bikes": bikes, "docks": docks}
        for index, (bikes, docks) in enumerate(values)
    ]


def kept_timestamps(points):
    return [point["timestamp"] // MINUTE_MS for point in points]


class CompressHistoryTests(unittest.TestCase):
    def test_empty_history_stays_empty(self):
        self.assertEqual(compress_history([]), [])

    def test_single_snapshot_is_kept(self):
        result = compress_history(snapshots((3, 7)))

        self.assertEqual(result, [{"timestamp": 0, "bikes": 3, "docks": 7, "gap_before": False}])

    def test_unchanged_run_keeps_only_first_and_last(self):
        result = compress_history(snapshots(*[(5, 5)] * 10))

        self.assertEqual(kept_timestamps(result), [0, 9])

    def test_change_keeps_the_snapshot_before_it(self):
        # 5 bikes until minute 5, then 4: the curve must bend between minutes 5 and 6
        values = [(5, 5)] * 6 + [(4, 6)] * 4
        result = compress_history(snapshots(*values))

        self.assertEqual(kept_timestamps(result), [0, 5, 6, 9])
        self.assertEqual([p["bikes"] for p in result], [5, 5, 4, 4])

    def test_dock_only_change_counts_as_a_change(self):
        values = [(5, 5)] * 3 + [(5, 4)] * 3
        result = compress_history(snapshots(*values))

        self.assertEqual(kept_timestamps(result), [0, 2, 3, 5])

    def test_polling_gap_keeps_both_edges_and_flags_the_resume(self):
        before = snapshots(*[(5, 5)] * 3)                       # minutes 0-2
        after = snapshots(*[(5, 5)] * 3, start=60 * MINUTE_MS)  # minutes 60-62
        result = compress_history(before + after)

        self.assertEqual(kept_timestamps(result), [0, 2, 60, 62])
        self.assertEqual([p["gap_before"] for p in result], [False, False, True, False])

    def test_short_pause_is_not_a_gap(self):
        # 10 minutes apart is still within the polling tolerance
        points = snapshots((5, 5), (5, 5), step_ms=10 * MINUTE_MS)

        self.assertEqual([p["gap_before"] for p in compress_history(points)], [False, False])

    def test_values_between_kept_points_are_unchanged(self):
        # Every dropped snapshot equals the last kept one before it
        values = [(5, 5)] * 4 + [(3, 7)] * 5 + [(3, 7), (8, 2)] + [(8, 2)] * 4
        points = snapshots(*values)
        kept = compress_history(points)
        kept_by_time = {p["timestamp"]: p for p in kept}

        last_kept = None
        for point in points:
            last_kept = kept_by_time.get(point["timestamp"], last_kept)
            self.assertEqual((point["bikes"], point["docks"]), (last_kept["bikes"], last_kept["docks"]))


class GetStationHistoryTests(unittest.TestCase):
    def mock_connection(self, rows):
        cursor = MagicMock()
        cursor.fetchall.return_value = rows
        connection = MagicMock()
        connection.cursor.return_value.__enter__.return_value = cursor
        return connection, cursor

    def test_passes_the_window_and_compresses_rows(self):
        rows = [(i * MINUTE_MS, "10:00", 5, 5) for i in range(5)]
        connection, cursor = self.mock_connection(rows)

        with patch.object(database_manager, "connect_to_db", return_value=connection):
            result = database_manager.get_station_history("7535", hours=168)

        self.assertEqual(cursor.execute.call_args.args[1], (168, "7535"))
        self.assertEqual(result["hours"], 168)
        self.assertEqual(kept_timestamps(result["history"]), [0, 4])
        connection.close.assert_called_once()

    def test_returns_none_for_unknown_station(self):
        connection, _ = self.mock_connection([])

        with patch.object(database_manager, "connect_to_db", return_value=connection):
            self.assertIsNone(database_manager.get_station_history("missing"))

    def test_station_without_snapshots_has_empty_history(self):
        # The LEFT JOIN yields one row of NULLs for a station with no data in the window
        connection, _ = self.mock_connection([(None, None, None, None)])

        with patch.object(database_manager, "connect_to_db", return_value=connection):
            result = database_manager.get_station_history("7535")

        self.assertEqual(result["history"], [])


if __name__ == "__main__":
    unittest.main()
