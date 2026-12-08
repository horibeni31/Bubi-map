import json
import logging
import math
import os

import psycopg2
from psycopg2.extras import execute_values

logger = logging.getLogger(__name__)

DATABASE_URL = os.environ.get("DATABASE_URL", "postgresql://myuser:password@postgres:5432/bubi_map")


def get_bike(bike_id: int):
    return {"bike_id": bike_id, "lat": 0.0, "lon": 0.0, "is_reserved": False, "is_disabled": False}

def get_bikes():
    return {"bikes": []}

_STATION_QUERY = """
    SELECT s.station_id, s.name, s.address, s.latitude, s.longitude, s.capacity, s.is_virtual_station,
           st.num_bikes_available, st.num_docks_available, st.is_installed, st.is_renting,
           st.is_returning, st.last_reported, st.feed_updated_at
    FROM stations s
    LEFT JOIN LATERAL (
        SELECT * FROM station_status
        WHERE station_status.station_id = s.station_id
        ORDER BY feed_updated_at DESC
        LIMIT 1
    ) st ON TRUE
"""


def _station_row_to_dict(row):
    (station_id, name, address, lat, lon, capacity, is_virtual, bikes, docks,
     is_installed, is_renting, is_returning, last_reported, feed_updated_at) = row
    return {
        "station_id": station_id,
        "name": name,
        "address": address,
        "lat": float(lat),
        "lon": float(lon),
        "capacity": capacity,
        "is_virtual_station": is_virtual,
        "num_bikes_available": bikes,
        "num_docks_available": docks,
        "is_installed": is_installed,
        "is_renting": is_renting,
        "is_returning": is_returning,
        "last_reported": last_reported.isoformat() if last_reported else None,
        "feed_updated_at": feed_updated_at.isoformat() if feed_updated_at else None,
    }


def get_stations():
    """All stations with their most recent status."""
    conn = connect_to_db()
    try:
        with conn.cursor() as cur:
            cur.execute(_STATION_QUERY + " ORDER BY s.name")
            return {"stations": [_station_row_to_dict(r) for r in cur.fetchall()]}
    finally:
        conn.close()


def get_station(station_id: str):
    """One station with its most recent status, or None if it does not exist."""
    conn = connect_to_db()
    try:
        with conn.cursor() as cur:
            cur.execute(_STATION_QUERY + " WHERE s.station_id = %s", (station_id,))
            row = cur.fetchone()
            return _station_row_to_dict(row) if row else None
    finally:
        conn.close()


# Snapshots further apart than this mean the poller was not running
HISTORY_GAP_SECONDS = 10 * 60


def compress_history(points, max_gap_seconds=HISTORY_GAP_SECONDS):
    """Drop snapshots that repeat the previous value, keeping the timeline exact.

    points are dicts with "timestamp" (ms), "bikes" and "docks", in time order. Kept:
    the first and last snapshot, every change and the snapshot right before it (so a
    change is drawn between two consecutive polls), and both edges of every polling gap.
    Each kept point gets "gap_before": True when the poller was silent for longer than
    max_gap_seconds before it, so clients need not guess gaps from the spacing.
    """
    max_gap_ms = max_gap_seconds * 1000
    last = len(points) - 1
    keep = set()
    for index, point in enumerate(points):
        previous = points[index - 1] if index > 0 else None
        following = points[index + 1] if index < last else None
        changed = previous is not None and (
            point["bikes"] != previous["bikes"] or point["docks"] != previous["docks"]
        )
        gap_before = previous is not None and point["timestamp"] - previous["timestamp"] > max_gap_ms
        gap_after = following is not None and following["timestamp"] - point["timestamp"] > max_gap_ms
        if index in (0, last) or changed or gap_before or gap_after:
            keep.add(index)
        if changed:
            keep.add(index - 1)

    result = []
    for index in sorted(keep):
        previous = points[index - 1] if index > 0 else None
        result.append({
            **points[index],
            "gap_before": previous is not None
            and points[index]["timestamp"] - previous["timestamp"] > max_gap_ms,
        })
    return result


def get_station_history(station_id: str, hours: int = 24):
    """Return the station's status history over the last `hours` hours, compressed.

    None if the station does not exist. See compress_history for what is kept.
    """
    conn = connect_to_db()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                SELECT floor(extract(epoch FROM ss.feed_updated_at) * 1000)::bigint,
                       to_char(ss.feed_updated_at AT TIME ZONE 'Europe/Budapest', 'HH24:MI'),
                       ss.num_bikes_available, ss.num_docks_available
                FROM stations s
                LEFT JOIN station_status ss
                    ON ss.station_id = s.station_id
                    AND ss.feed_updated_at >= now() - make_interval(hours => %s)
                WHERE s.station_id = %s
                ORDER BY ss.feed_updated_at ASC
            """, (hours, station_id))
            rows = cur.fetchall()
            if not rows:
                return None

            points = [
                {"timestamp": timestamp, "time": time, "bikes": bikes, "docks": docks}
                for timestamp, time, bikes, docks in rows
                if time is not None
            ]
            return {
                "station_id": station_id,
                "hours": hours,
                "history": compress_history(points),
            }
    finally:
        conn.close()


def get_station_events(hours: int = 24):
    """Count empty/full events per station over the last `hours` hours.

    An event is a transition between consecutive snapshots of a station: becoming empty
    (num_bikes_available drops to 0) or full (num_docks_available drops to 0). Only
    stations with at least one event are returned.
    """
    conn = connect_to_db()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                WITH states AS (
                    SELECT station_id,
                           num_bikes_available = 0 AS is_empty,
                           num_docks_available = 0 AS is_full,
                           LAG(num_bikes_available = 0) OVER w AS was_empty,
                           LAG(num_docks_available = 0) OVER w AS was_full
                    FROM station_status
                    WHERE feed_updated_at >= now() - make_interval(hours => %s)
                      AND is_installed
                    WINDOW w AS (PARTITION BY station_id ORDER BY feed_updated_at)
                ),
                counts AS (
                    SELECT station_id,
                           count(*) FILTER (WHERE is_empty AND NOT was_empty) AS empty_events,
                           count(*) FILTER (WHERE is_full AND NOT was_full) AS full_events
                    FROM states
                    GROUP BY station_id
                )
                SELECT s.station_id, s.name, s.latitude, s.longitude, c.empty_events, c.full_events
                FROM counts c
                JOIN stations s ON s.station_id = c.station_id
                WHERE c.empty_events > 0 OR c.full_events > 0
                ORDER BY c.empty_events + c.full_events DESC
            """, (hours,))
            return {
                "hours": hours,
                "stations": [
                    {
                        "station_id": station_id,
                        "name": name,
                        "lat": float(lat),
                        "lon": float(lon),
                        "empty_events": empty_events,
                        "full_events": full_events,
                    }
                    for station_id, name, lat, lon, empty_events, full_events in cur.fetchall()
                ],
            }
    finally:
        conn.close()


# Consecutive snapshots further apart than this are treated as missing data
_MAX_SNAPSHOT_GAP_SECONDS = 10 * 60


def _station_exists(cur, station_id: str) -> bool:
    cur.execute("SELECT 1 FROM stations WHERE station_id = %s", (station_id,))
    return cur.fetchone() is not None


def get_station_flows(hours: int = 24):
    """Net bike flow per station over the last `hours` hours.

    Net flow is the station's bike count at its last snapshot in the window minus the
    count at its first one: positive means bikes accumulated there, negative means they
    drained away. Rebalancing trucks are included. Two primary-key lookups per station,
    so it stays fast however long the window is.
    """
    conn = connect_to_db()
    try:
        with conn.cursor() as cur:
            cur.execute("""
                SELECT s.station_id, s.name, s.latitude, s.longitude,
                       first.num_bikes_available, last.num_bikes_available,
                       first.feed_updated_at, last.feed_updated_at
                FROM stations s
                CROSS JOIN LATERAL (
                    SELECT feed_updated_at, num_bikes_available
                    FROM station_status
                    WHERE station_id = s.station_id
                      AND feed_updated_at >= now() - make_interval(hours => %(hours)s)
                    ORDER BY feed_updated_at ASC
                    LIMIT 1
                ) first
                CROSS JOIN LATERAL (
                    SELECT feed_updated_at, num_bikes_available
                    FROM station_status
                    WHERE station_id = s.station_id
                      AND feed_updated_at >= now() - make_interval(hours => %(hours)s)
                    ORDER BY feed_updated_at DESC
                    LIMIT 1
                ) last
                ORDER BY last.num_bikes_available - first.num_bikes_available DESC, s.name
            """, {"hours": hours})
            return {
                "hours": hours,
                "stations": [
                    {
                        "station_id": station_id,
                        "name": name,
                        "lat": float(lat),
                        "lon": float(lon),
                        "start_bikes": start_bikes,
                        "end_bikes": end_bikes,
                        "net_flow": end_bikes - start_bikes,
                        "start_at": start_at.isoformat(),
                        "end_at": end_at.isoformat(),
                    }
                    for station_id, name, lat, lon, start_bikes, end_bikes, start_at, end_at
                    in cur.fetchall()
                ],
            }
    finally:
        conn.close()


def get_station_utilization(station_id: str, hours: int = 24):
    """Average fill level of a station over the last `hours` hours, in percent.

    Fill level is num_bikes_available / (num_bikes_available + num_docks_available),
    i.e. the share of working docks holding a bike. The average is time-weighted:
    each snapshot's value counts for the time until the next snapshot, and gaps
    longer than _MAX_SNAPSHOT_GAP_SECONDS are left out. value is None when there
    is no usable data. Returns None if the station does not exist.
    """
    conn = connect_to_db()
    try:
        with conn.cursor() as cur:
            if not _station_exists(cur, station_id):
                return None
            cur.execute("""
                WITH snapshots AS (
                    SELECT num_bikes_available::float
                               / NULLIF(num_bikes_available + COALESCE(num_docks_available, 0), 0) AS fill,
                           extract(epoch FROM LEAD(feed_updated_at) OVER w - feed_updated_at) AS seconds
                    FROM station_status
                    WHERE station_id = %(station_id)s
                      AND feed_updated_at >= now() - make_interval(hours => %(hours)s)
                      AND is_installed
                    WINDOW w AS (ORDER BY feed_updated_at)
                )
                SELECT sum(fill * seconds) / NULLIF(sum(seconds), 0), sum(seconds) / 3600.0
                FROM snapshots
                WHERE fill IS NOT NULL AND seconds <= %(max_gap)s
            """, {"station_id": station_id, "hours": hours, "max_gap": _MAX_SNAPSHOT_GAP_SECONDS})
            fill, hours_covered = cur.fetchone()
            return {
                "station_id": station_id,
                "hours": hours,
                "value": round(fill * 100) if fill is not None else None,
                "hours_covered": round(float(hours_covered or 0), 1),
            }
    finally:
        conn.close()


# Time spent empty/full and empty/full events per station and 3-hour slot, see
# get_rebalancing_report. {stations} is empty or a filter on a list of station ids.
_REBALANCING_QUERY = """
    WITH states AS (
        SELECT station_id,
               floor(extract(hour FROM feed_updated_at AT TIME ZONE 'Europe/Budapest') / 3)::int AS bucket,
               num_bikes_available = 0 AS is_empty,
               num_docks_available = 0 AS is_full,
               num_docks_available > 0 AS has_docks,
               LAG(num_bikes_available = 0) OVER w AS was_empty,
               LAG(num_docks_available = 0) OVER w AS was_full,
               extract(epoch FROM LEAD(feed_updated_at) OVER w - feed_updated_at) AS seconds
        FROM station_status
        WHERE feed_updated_at >= now() - make_interval(days => %(days)s)
          AND is_installed {stations}
        WINDOW w AS (PARTITION BY station_id ORDER BY feed_updated_at)
    )
    SELECT station_id, bucket,
           coalesce(sum(seconds) FILTER (WHERE seconds <= %(max_gap)s), 0),
           coalesce(sum(seconds) FILTER (WHERE seconds <= %(max_gap)s AND is_empty), 0),
           coalesce(sum(seconds) FILTER (WHERE seconds <= %(max_gap)s AND is_full), 0),
           count(*) FILTER (WHERE is_empty AND NOT was_empty),
           count(*) FILTER (WHERE is_full AND NOT was_full),
           bool_or(has_docks)
    FROM states
    GROUP BY station_id, bucket
"""

# With a limit, stations are read this many times `limit` at a time. The cost is per
# station read, so small batches that stop soon are cheaper than large ones.
_REBALANCING_BATCH_FACTOR = 2


def _rebalancing_stats(cur, days, station_ids=None):
    """Per-station time shares and events over the last `days` days.

    Without station_ids the whole window is scanned once; with them only those
    stations are read, through the station_status primary key.
    """
    params = {"days": days, "max_gap": _MAX_SNAPSHOT_GAP_SECONDS}
    stations = ""
    if station_ids is not None:
        stations = "AND station_id = ANY(%(station_ids)s)"
        params["station_ids"] = list(station_ids)
    cur.execute(_REBALANCING_QUERY.format(stations=stations), params)

    per_station = {}
    for station_id, bucket, total_s, empty_s, full_s, empty_ev, full_ev, has_docks in cur.fetchall():
        s = per_station.setdefault(station_id, {
            "total_s": 0.0, "empty_s": 0.0, "full_s": 0.0,
            "empty_events": 0, "full_events": 0, "has_docks": False, "buckets": {},
        })
        s["total_s"] += float(total_s)
        s["empty_s"] += float(empty_s)
        s["full_s"] += float(full_s)
        s["empty_events"] += empty_ev
        s["full_events"] += full_ev
        s["has_docks"] = s["has_docks"] or bool(has_docks)
        s["buckets"][bucket] = (float(total_s), float(empty_s), float(full_s))
    return per_station


def _move_to_half(station):
    """Bikes to bring (+) or take away (-) to fill half of the working docks.

    Rounded away from zero, so a station with a single working dock still gets one.
    """
    bikes = station["num_bikes_available"] or 0
    docks = station["num_docks_available"] or 0
    diff = (bikes + docks) / 2 - bikes
    return math.ceil(diff) if diff > 0 else -math.ceil(-diff)


def _peak_bucket(buckets, index):
    # None when no slot stands out, e.g. a station that is empty all day
    shares = {b: v[index] / v[0] for b, v in buckets.items() if v[0] > 0}
    if not shares or max(shares.values()) - min(shares.values()) < 0.05:
        return None
    return max(sorted(shares), key=shares.get)  # the earliest slot on a tie


def _rebalancing_entry(station, s, min_share):
    """The report row of one station, or None if it is not often empty or full."""
    if s is None or s["total_s"] == 0:
        return None
    empty_share = s["empty_s"] / s["total_s"]
    full_share = s["full_s"] / s["total_s"] if s["has_docks"] else 0.0
    needs_bikes = empty_share >= min_share
    needs_docks = full_share >= min_share
    if not (needs_bikes or needs_docks):
        return None

    move = _move_to_half(station)
    if (move > 0 and not needs_bikes) or (move < 0 and not needs_docks):
        move = 0

    return {
        "station_id": station["station_id"],
        "name": station["name"],
        "lat": station["lat"],
        "lon": station["lon"],
        "capacity": station["capacity"],
        "num_bikes_available": station["num_bikes_available"],
        "num_docks_available": station["num_docks_available"],
        "action": "both" if needs_bikes and needs_docks else "supply" if needs_bikes else "remove",
        "empty_share": round(empty_share, 3),
        "full_share": round(full_share, 3),
        "empty_events": s["empty_events"],
        "full_events": s["full_events"],
        "peak_empty_bucket": _peak_bucket(s["buckets"], 1),
        "peak_full_bucket": _peak_bucket(s["buckets"], 2) if s["has_docks"] else None,
        "suggested_move": move,
        "hours_covered": round(s["total_s"] / 3600, 1),
    }


def _max_urgency(station, action):
    """Upper bound of a station's _urgency(), from its current fill level alone.

    The suggested move is either the move to half or 0, and only "supply" or "both"
    stations bring bikes, only "remove" or "both" ones take them away.
    """
    move = _move_to_half(station)
    if action == "supply":
        move = max(move, 0)
    elif action == "remove":
        move = min(move, 0)
    return abs(move), 1.0


def _urgency(entry):
    # Most bikes to move first, either way; ties by how often the station is empty/full
    return abs(entry["suggested_move"]), max(entry["empty_share"], entry["full_share"])


def get_rebalancing_report(days: int = 7, min_share: float = 0.5, limit: int | None = None,
                           action: str | None = None):
    """Stations that are empty and/or full for a large share of the time.

    For each station the time spent empty (no bikes) and full (no free docks) over the
    last `days` days is measured, time-weighted as in get_station_utilization. A station
    is reported when either share reaches min_share:
      - "supply": often empty, bikes should be brought there
      - "remove": often full, bikes should be taken away
      - "both": often empty and often full, needs attention in both directions
    Stations that never report a free dock have no usable dock data and are not
    checked for being full. peak_*_bucket is the 3-hour slot (0 = 00-03, ...,
    7 = 21-24, Europe/Budapest) in which the station is most often empty/full, or
    None if no slot stands out. With min_share above 0.5 no station can be "both".
    suggested_move is the number of bikes to bring (+) or take away (-) right now
    to bring the station to half of its working docks, in the reported direction only.

    Stations are ordered by urgency: the most bikes to move first, then by how often
    they are empty/full. `action` keeps only stations with that action. With `limit`
    only the first `limit` stations are returned, and only as many stations are read
    as needed to find them: a station can never need more bikes moved than its
    current fill level suggests (_max_urgency), so stations are evaluated in that
    order and the search stops once no unread station can rank higher. complete is False when
    unread stations remain, i.e. there may be more matching stations.
    """
    conn = connect_to_db()
    try:
        with conn.cursor() as cur:
            cur.execute(_STATION_QUERY)
            current = [_station_row_to_dict(row) for row in cur.fetchall()]

            def entries(stations, per_station):
                found = (_rebalancing_entry(st, per_station.get(st["station_id"]), min_share) for st in stations)
                return [e for e in found if e is not None and (action is None or e["action"] == action)]

            if action == "both" and min_share > 0.5:
                report, remaining = [], []  # a station cannot be empty and full most of the time
            elif limit is None:
                report = entries(current, _rebalancing_stats(cur, days))
                remaining = []
            else:
                # Upper bound of each station's urgency, highest first
                remaining = sorted(current, key=lambda st: _max_urgency(st, action), reverse=True)
                report = []
                batch = limit * _REBALANCING_BATCH_FACTOR
                while remaining:
                    if len(report) >= limit:
                        report.sort(key=_urgency, reverse=True)
                        if _urgency(report[limit - 1]) >= _max_urgency(remaining[0], action):
                            break
                    chunk, remaining = remaining[:batch], remaining[batch:]
                    report += entries(chunk, _rebalancing_stats(cur, days, [st["station_id"] for st in chunk]))
    finally:
        conn.close()

    report.sort(key=_urgency, reverse=True)
    if limit is not None:
        report = report[:limit]
    return {
        "days": days,
        "min_share": min_share,
        "action": action,
        "limit": limit,
        "complete": not remaining,
        "stations": report,
    }


def get_station_weekly_events(station_id: str, days: int = 28):
    """Empty/full events of one station by weekday and time of day (3-hour buckets).

    Events are defined as in get_station_events. Returns all 7 x 8 cells, ordered by
    bucket then weekday, with zero counts where nothing happened. Times are in
    Europe/Budapest. Returns None if the station does not exist.
    """
    conn = connect_to_db()
    try:
        with conn.cursor() as cur:
            if not _station_exists(cur, station_id):
                return None
            cur.execute("""
                WITH states AS (
                    SELECT feed_updated_at AT TIME ZONE 'Europe/Budapest' AS lt,
                           num_bikes_available = 0 AS is_empty,
                           num_docks_available = 0 AS is_full,
                           LAG(num_bikes_available = 0) OVER w AS was_empty,
                           LAG(num_docks_available = 0) OVER w AS was_full
                    FROM station_status
                    WHERE station_id = %s
                      AND feed_updated_at >= now() - make_interval(days => %s)
                      AND is_installed
                    WINDOW w AS (ORDER BY feed_updated_at)
                )
                SELECT extract(isodow FROM lt)::int, floor(extract(hour FROM lt) / 3)::int,
                       count(*) FILTER (WHERE is_empty AND NOT was_empty),
                       count(*) FILTER (WHERE is_full AND NOT was_full)
                FROM states
                GROUP BY 1, 2
            """, (station_id, days))
            counts = {(weekday, bucket): (empty, full) for weekday, bucket, empty, full in cur.fetchall()}
            return {
                "station_id": station_id,
                "days": days,
                "cells": [
                    {
                        "weekday": weekday,  # ISO weekday, 1 = Monday
                        "bucket": bucket,  # 0 = 00-03, ..., 7 = 21-24
                        "empty_events": counts.get((weekday, bucket), (0, 0))[0],
                        "full_events": counts.get((weekday, bucket), (0, 0))[1],
                    }
                    for bucket in range(8)
                    for weekday in range(1, 8)
                ],
            }
    finally:
        conn.close()

_NETWORK_ACTIVITY_DDL = """
    CREATE TABLE IF NOT EXISTS network_activity (
        feed_updated_at TIMESTAMPTZ PRIMARY KEY,
        departures INT NOT NULL,
        interval_seconds INT NOT NULL
    )
"""

# Departures between each snapshot (feeds.t) and the one before it (feeds.prev_t):
# the sum of drops in num_bikes_available over all stations. Rebalancing trucks are
# included, they cannot be told apart from rentals.
_NETWORK_ACTIVITY_INSERT = """
    INSERT INTO network_activity (feed_updated_at, departures, interval_seconds)
    SELECT feeds.t,
           sum(GREATEST(prev.num_bikes_available - cur.num_bikes_available, 0)),
           extract(epoch FROM feeds.t - feeds.prev_t)::int
    FROM feeds
    JOIN station_status cur ON cur.feed_updated_at = feeds.t
    JOIN station_status prev
        ON prev.station_id = cur.station_id AND prev.feed_updated_at = feeds.prev_t
    GROUP BY feeds.t, feeds.prev_t
    ON CONFLICT (feed_updated_at) DO NOTHING
"""


def ensure_network_activity():
    """Create network_activity on databases that predate it and backfill it once."""
    conn = connect_to_db()
    try:
        with conn, conn.cursor() as cur:
            cur.execute(_NETWORK_ACTIVITY_DDL)
            cur.execute("SELECT EXISTS (SELECT 1 FROM network_activity)")
            if cur.fetchone()[0]:
                return
            cur.execute("""
                WITH feeds AS (
                    SELECT t, LAG(t) OVER (ORDER BY t) AS prev_t
                    FROM (SELECT DISTINCT feed_updated_at AS t FROM station_status) f
                )
            """ + _NETWORK_ACTIVITY_INSERT)
            logger.info("Backfilled network_activity with %d snapshots", cur.rowcount)
    finally:
        conn.close()


# Per-station departures, computed from that station's consecutive snapshots.
# Uses the station_status primary key, so it stays fast without precomputation.
_STATION_ACTIVITY = """
    SELECT feed_updated_at,
           GREATEST(LAG(num_bikes_available) OVER w - num_bikes_available, 0) AS departures,
           extract(epoch FROM feed_updated_at - LAG(feed_updated_at) OVER w) AS interval_seconds
    FROM station_status
    WHERE station_id = %(station_id)s
      AND feed_updated_at >= now() - make_interval(days => %(days)s)
    WINDOW w AS (ORDER BY feed_updated_at)
"""


def get_usage(days: int = 28, station_id: str | None = None):
    """Average bike departures per hour, by time of day (3-hour buckets) and weekday.

    For the whole network, or for one station when station_id is given (None if that
    station does not exist). Totals are divided by the hours of data actually collected
    in each bucket, so gaps in polling do not skew the result. Times are in
    Europe/Budapest.
    """
    source = "network_activity" if station_id is None else f"({_STATION_ACTIVITY}) station_activity"
    conn = connect_to_db()
    try:
        with conn.cursor() as cur:
            if station_id is not None and not _station_exists(cur, station_id):
                return None
            cur.execute(f"""
                WITH activity AS (
                    SELECT feed_updated_at AT TIME ZONE 'Europe/Budapest' AS lt,
                           departures, interval_seconds
                    FROM {source}
                    WHERE feed_updated_at >= now() - make_interval(days => %(days)s)
                      AND interval_seconds <= %(max_gap)s
                )
                SELECT 'hourly', floor(extract(hour FROM lt) / 3)::int,
                       sum(interval_seconds) / 3600.0, sum(departures)
                FROM activity GROUP BY 2
                UNION ALL
                SELECT 'weekly', extract(isodow FROM lt)::int,
                       sum(interval_seconds) / 3600.0, sum(departures)
                FROM activity GROUP BY 2
            """, {"days": days, "station_id": station_id, "max_gap": _MAX_SNAPSHOT_GAP_SECONDS})
            rows = {(kind, bucket): (hours, departures) for kind, bucket, hours, departures in cur.fetchall()}

        def series(kind, buckets):
            result = []
            for bucket in buckets:
                hours, departures = rows.get((kind, bucket), (0, 0))
                hours = float(hours)
                result.append({
                    "bucket": bucket,
                    "departures_per_hour": round(float(departures) / hours, 2) if hours > 0 else None,
                    "hours_covered": round(hours, 1),
                })
            return result

        return {
            "days": days,
            "station_id": station_id,
            "hourly": series("hourly", range(8)),  # 0 = 00-03, ..., 7 = 21-24
            "weekly": series("weekly", range(1, 8)),  # ISO weekday, 1 = Monday
        }
    finally:
        conn.close()


def connect_to_db():
    return psycopg2.connect(DATABASE_URL)


def save_snapshot(vehicle_types: list, stations: list, station_status: dict, bikes: dict):
    """Store one poll of the GBFS feeds in a single transaction.

    station_status and bikes are the full feed payloads (with last_updated);
    vehicle_types and stations are the lists from their feeds' data section.
    """
    conn = connect_to_db()
    try:
        with conn, conn.cursor() as cur:
            execute_values(cur, """
                INSERT INTO vehicle_types (vehicle_type_id, name, form_factor, propulsion_type, max_range_meters, rider_capacity)
                VALUES %s
                ON CONFLICT (vehicle_type_id) DO UPDATE SET
                    name = EXCLUDED.name,
                    form_factor = EXCLUDED.form_factor,
                    propulsion_type = EXCLUDED.propulsion_type,
                    max_range_meters = EXCLUDED.max_range_meters,
                    rider_capacity = EXCLUDED.rider_capacity,
                    updated_at = now()
            """, [
                (v["vehicle_type_id"], v.get("name"), v["form_factor"], v["propulsion_type"],
                 v.get("max_range_meters"), v.get("rider_capacity"))
                for v in vehicle_types
            ])

            execute_values(cur, """
                INSERT INTO stations (station_id, name, address, latitude, longitude, capacity, is_virtual_station)
                VALUES %s
                ON CONFLICT (station_id) DO UPDATE SET
                    name = EXCLUDED.name,
                    address = EXCLUDED.address,
                    latitude = EXCLUDED.latitude,
                    longitude = EXCLUDED.longitude,
                    capacity = EXCLUDED.capacity,
                    is_virtual_station = EXCLUDED.is_virtual_station,
                    updated_at = now()
            """, [
                (s["station_id"], s["name"], s.get("address"), s["lat"], s["lon"],
                 s.get("capacity"), s.get("is_virtual_station", False))
                for s in stations
            ])

            # Duplicate feed timestamps (feed not refreshed since last poll) are skipped by the primary key
            execute_values(cur, """
                INSERT INTO station_status (station_id, feed_updated_at, last_reported, num_bikes_available,
                    num_docks_available, vehicle_types_available, is_installed, is_renting, is_returning)
                VALUES %s
                ON CONFLICT (station_id, feed_updated_at) DO NOTHING
            """, [
                (s["station_id"], station_status["last_updated"], s.get("last_reported"), s["num_bikes_available"],
                 s.get("num_docks_available"), json.dumps(s.get("vehicle_types_available")),
                 s["is_installed"], s["is_renting"], s["is_returning"])
                for s in station_status["data"]["stations"]
            ], template="(%s, to_timestamp(%s), to_timestamp(%s), %s, %s, %s, %s, %s, %s)")

            # Departures since the previous snapshot, for usage statistics
            cur.execute("""
                WITH feeds AS (
                    SELECT to_timestamp(%s) AS t,
                           (SELECT max(feed_updated_at) FROM station_status
                            WHERE feed_updated_at < to_timestamp(%s)) AS prev_t
                )
            """ + _NETWORK_ACTIVITY_INSERT, (station_status["last_updated"], station_status["last_updated"]))

            cur.execute(
                "SELECT 1 FROM bike_status WHERE feed_updated_at = to_timestamp(%s) LIMIT 1",
                (bikes["last_updated"],),
            )
            if cur.fetchone() is None:
                execute_values(cur, """
                    INSERT INTO bike_status (feed_updated_at, vehicle_type_id, latitude, longitude,
                        is_reserved, is_disabled, current_range_meters, last_reported)
                    VALUES %s
                """, [
                    (bikes["last_updated"], b.get("vehicle_type_id"), b["lat"], b["lon"],
                     b["is_reserved"], b["is_disabled"], b.get("current_range_meters"), b.get("last_reported"))
                    for b in bikes["data"]["bikes"]
                ], template="(to_timestamp(%s), %s, %s, %s, %s, %s, %s, to_timestamp(%s))")
    finally:
        conn.close()
