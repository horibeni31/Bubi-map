import unittest
from datetime import datetime, timezone
from decimal import Decimal
from unittest.mock import MagicMock, patch

from app import database_manager


class StationDataTests(unittest.TestCase):
    def setUp(self):
        self.last_reported = datetime(2026, 12, 8, 10, 0, tzinfo=timezone.utc)
        self.feed_updated_at = datetime(2026, 12, 8, 10, 1, tzinfo=timezone.utc)

    def station_row(self, **overrides):
        row = {
            "station_id": "101",
            "name": "Állomás 101",
            "address": "Fő utca 1.",
            "lat": Decimal("47.5"),
            "lon": Decimal("19.05"),
            "capacity": 10,
            "is_virtual_station": True,
            "bikes": 3,
            "docks": 7,
            "is_installed": True,
            "is_renting": True,
            "is_returning": False,
            "last_reported": self.last_reported,
            "feed_updated_at": self.feed_updated_at,
        }
        row.update(overrides)
        return tuple(row.values())

    def expected_station(self):
        return {
            "station_id": "101",
            "name": "Állomás 101",
            "address": "Fő utca 1.",
            "lat": 47.5,
            "lon": 19.05,
            "capacity": 10,
            "is_virtual_station": True,
            "num_bikes_available": 3,
            "num_docks_available": 7,
            "is_installed": True,
            "is_renting": True,
            "is_returning": False,
            "last_reported": "2026-12-08T10:00:00+00:00",
            "feed_updated_at": "2026-12-08T10:01:00+00:00",
        }

    def mock_database(self, cursor):
        connection = MagicMock()
        connection.cursor.return_value.__enter__.return_value = cursor
        return connection

    def test_station_row_converts_coordinates_and_timestamps(self):
        result = database_manager._station_row_to_dict(self.station_row())

        self.assertEqual(result, self.expected_station())

    def test_station_row_keeps_missing_timestamps_as_none(self):
        result = database_manager._station_row_to_dict(
            self.station_row(last_reported=None, feed_updated_at=None)
        )

        self.assertIsNone(result["last_reported"])
        self.assertIsNone(result["feed_updated_at"])

    @patch("app.database_manager.connect_to_db")
    def test_get_stations_maps_all_rows_and_closes_connection(self, connect):
        cursor = MagicMock()
        cursor.fetchall.return_value = [self.station_row()]
        connection = self.mock_database(cursor)
        connect.return_value = connection

        result = database_manager.get_stations()

        self.assertEqual(result, {"stations": [self.expected_station()]})
        cursor.execute.assert_called_once_with(
            database_manager._STATION_QUERY + " ORDER BY s.name"
        )
        connection.close.assert_called_once_with()

    @patch("app.database_manager.connect_to_db")
    def test_get_station_uses_id_and_returns_none_when_missing(self, connect):
        cursor = MagicMock()
        cursor.fetchone.return_value = None
        connection = self.mock_database(cursor)
        connect.return_value = connection

        result = database_manager.get_station("missing")

        self.assertIsNone(result)
        cursor.execute.assert_called_once_with(
            database_manager._STATION_QUERY + " WHERE s.station_id = %s",
            ("missing",),
        )
        connection.close.assert_called_once_with()

    @patch("app.database_manager.connect_to_db")
    def test_get_station_maps_the_requested_row(self, connect):
        cursor = MagicMock()
        cursor.fetchone.return_value = self.station_row()
        connection = self.mock_database(cursor)
        connect.return_value = connection

        result = database_manager.get_station("101")

        self.assertEqual(result, self.expected_station())
        cursor.execute.assert_called_once_with(
            database_manager._STATION_QUERY + " WHERE s.station_id = %s",
            ("101",),
        )
        connection.close.assert_called_once_with()


if __name__ == "__main__":
    unittest.main()
