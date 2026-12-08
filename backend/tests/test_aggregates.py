import unittest
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

from app import database_manager
from app.database_manager import _refresh_aggregate_chunk


def at(day, hour=0):
    return datetime(2026, 12, day, hour, tzinfo=timezone.utc)


class FakeCursor:
    """Answers fetchone() from a script and records every executed statement."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.executed = []

    def execute(self, sql, params=None):
        self.executed.append((sql, params))

    def fetchone(self):
        return self.answers.pop(0)

    def statements(self, text):
        return [params for sql, params in self.executed if text in sql]


class RefreshAggregateChunkTests(unittest.TestCase):
    def test_stops_when_another_backend_holds_the_lock(self):
        cur = FakeCursor((False,))

        self.assertFalse(_refresh_aggregate_chunk(cur))
        self.assertEqual(len(cur.executed), 1)

    def test_stops_when_there_is_no_new_feed(self):
        cur = FakeCursor((True,), (at(5),), (None,))

        self.assertFalse(_refresh_aggregate_chunk(cur))
        self.assertEqual(cur.statements("INSERT INTO"), [])

    def test_continues_after_the_watermark(self):
        # processed until the 5th, next feed on the 6th, the chunk ends on the 7th
        cur = FakeCursor((True,), (at(5),), (at(6),), (at(7),))

        self.assertTrue(_refresh_aggregate_chunk(cur))

        network, hourly = cur.statements("WITH feeds AS")
        self.assertEqual(network["since"], at(5))
        self.assertEqual(network["until"], at(7))
        self.assertEqual(hourly, network)
        self.assertEqual(cur.statements("INSERT INTO aggregate_progress"), [(at(7),)])

    def test_first_run_starts_at_the_oldest_feed(self):
        cur = FakeCursor((True,), None, (at(1),), (at(2),))

        self.assertTrue(_refresh_aggregate_chunk(cur))

        self.assertIn("SELECT min(feed_updated_at) FROM station_status", cur.executed[2][0])
        self.assertIsNone(cur.executed[2][1])
        self.assertEqual(cur.statements("WITH feeds AS")[0]["since"], at(1))

    def test_a_chunk_spans_at_most_one_day_after_the_next_feed(self):
        cur = FakeCursor((True,), (at(5),), (at(6, 12),), (at(7),))

        _refresh_aggregate_chunk(cur)

        sql, params = cur.executed[3]
        self.assertIn("feed_updated_at <= %s::timestamptz + %s::interval", sql)
        self.assertEqual(params, (at(6, 12), "1 day"))


class RefreshAggregatesTests(unittest.TestCase):
    def test_processes_chunks_until_caught_up(self):
        connection = MagicMock()
        with patch.object(database_manager, "connect_to_db", return_value=connection), \
                patch.object(database_manager, "_refresh_aggregate_chunk", side_effect=[True, True, False]) as chunk:
            database_manager.refresh_aggregates()

        self.assertEqual(chunk.call_count, 3)
        connection.close.assert_called_once()

    def test_a_failure_is_logged_and_does_not_escape(self):
        connection = MagicMock()
        with patch.object(database_manager, "connect_to_db", return_value=connection), \
                patch.object(database_manager, "_refresh_aggregate_chunk", side_effect=RuntimeError("db down")), \
                self.assertLogs(database_manager.logger, level="ERROR"):
            database_manager.refresh_aggregates()

        connection.close.assert_called_once()


if __name__ == "__main__":
    unittest.main()
