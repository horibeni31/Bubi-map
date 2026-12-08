const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "/api";

export const isStationHistoryMock = false;

export const HOUR_BUCKET_LABELS = [
  "0-3",
  "3-6",
  "6-9",
  "9-12",
  "12-15",
  "15-18",
  "18-21",
  "21-24",
];
// Indexed by ISO weekday (1 = Monday)
export const WEEKDAY_LABELS = [
  null,
  "Hét",
  "Kedd",
  "Sze",
  "Csüt",
  "Pén",
  "Szom",
  "Vas",
];

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `API request failed: ${response.status} ${response.statusText}`,
    );
  }
  return response.json();
}

// Responses by URL, kept until the page is reloaded, so switching views shows the
// data already loaded instead of fetching it again. A request still in flight is
// shared too. Failed requests are dropped, so they are retried next time. The
// cached data is shared between callers and must not be modified.
const responseCache = new Map();

function request(path) {
  const url = `${API_BASE_URL}${path}`;
  if (!responseCache.has(url)) {
    responseCache.set(
      url,
      fetchJson(url).catch((error) => {
        responseCache.delete(url);
        throw error;
      }),
    );
  }
  return responseCache.get(url);
}

export function clearAnalyticsCache() {
  responseCache.clear();
}

export const analyticsApi = {
  // Whole network when stationId is null
  async getUsage(days = 28, stationId = null) {
    const params = new URLSearchParams({ days });
    if (stationId !== null) params.set("station_id", stationId);
    const response = await request(`/analytics/usage?${params}`);
    const toPoint = (labels) => (point) => ({
      name: labels[point.bucket],
      value: point.departures_per_hour,
      hoursCovered: point.hours_covered,
    });
    return {
      days: response.days,
      hourly: response.hourly.map(toPoint(HOUR_BUCKET_LABELS)),
      weekly: response.weekly.map(toPoint(WEEKDAY_LABELS)),
    };
  },
  async getFlows(hours = 24) {
    return request(`/stations/flows?hours=${hours}`);
  },
  async getEventHeatmap(hours = 24) {
    return request(`/stations/events?hours=${hours}`);
  },
  // Last `hours` hours of the station's history (the backend defaults to 24)
  async getStationHistory(stationId, hours) {
    const query = hours ? `?hours=${hours}` : "";
    const response = await request(`/stations/${stationId}/history${query}`);
    return response.history;
  },
  // Time-weighted average fill level (%) over the last `hours` hours;
  // value is null when there is no usable data
  async getStationUtilization(stationId, hours = 24) {
    const response = await request(
      `/stations/${stationId}/utilization?hours=${hours}`,
    );
    return {
      value: response.value,
      hours: response.hours,
      hoursCovered: response.hours_covered,
    };
  },
  // Empty/full events by weekday x 3-hour bucket, ordered bucket-major so they
  // fill a 7-column grid row by row. intensity is 0-4, relative to the busiest cell.
  async getStationEvents(stationId, days = 28) {
    const response = await request(
      `/stations/${stationId}/events?days=${days}`,
    );
    const totals = response.cells.map(
      (cell) => cell.empty_events + cell.full_events,
    );
    const max = Math.max(0, ...totals);
    return response.cells.map((cell, index) => ({
      weekday: cell.weekday,
      bucket: cell.bucket,
      emptyEvents: cell.empty_events,
      fullEvents: cell.full_events,
      intensity: totals[index] === 0 ? 0 : Math.ceil((totals[index] / max) * 4),
    }));
  },
  // Stations that are often empty and/or full, most bikes needed first
  async getRebalancingReport(days = 7, minShare = 0.5) {
    const params = new URLSearchParams({ days, min_share: minShare });
    const response = await request(`/analytics/rebalancing?${params}`);
    return response.stations.map((station) => ({
      id: Number(station.station_id),
      name: station.name,
      capacity: station.capacity,
      bikes: station.num_bikes_available,
      docks: station.num_docks_available,
      action: station.action,
      emptyShare: station.empty_share,
      fullShare: station.full_share,
      emptyEvents: station.empty_events,
      fullEvents: station.full_events,
      peakEmpty: HOUR_BUCKET_LABELS[station.peak_empty_bucket] ?? null,
      peakFull: HOUR_BUCKET_LABELS[station.peak_full_bucket] ?? null,
      suggestedMove: station.suggested_move,
      hoursCovered: station.hours_covered,
    }));
  },
};
