const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "/api";
// The station utilization gauge and event grid have no backend endpoints yet,
// so they stay on mock data unless explicitly turned off.
const USE_MOCK_DATA = import.meta.env.VITE_USE_MOCK_ANALYTICS !== "false";

export const isAnalyticsMock = USE_MOCK_DATA;
export const isStationHistoryMock = false;

const HOUR_BUCKET_LABELS = [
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
const WEEKDAY_LABELS = [
  null,
  "Hét",
  "Kedd",
  "Sze",
  "Csüt",
  "Pén",
  "Szom",
  "Vas",
];

async function request(path) {
  const response = await fetch(`${API_BASE_URL}${path}`);
  if (!response.ok) {
    throw new Error(
      `API request failed: ${response.status} ${response.statusText}`,
    );
  }
  return response.json();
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
  async getEventHeatmap(hours = 24) {
    return request(`/stations/events?hours=${hours}`);
  },
  async getStationHistory(stationId) {
    const response = await request(`/stations/${stationId}/history`);
    return response.history;
  },
  async getStationUtilization(stationId) {
    if (USE_MOCK_DATA) {
      return Math.min(92, 48 + ((stationId * 11) % 35));
    }
    const response = await request(`/stations/${stationId}/utilization`);
    return response.value;
  },
  async getStationEvents(stationId) {
    if (USE_MOCK_DATA) {
      return Array.from({ length: 35 }, (_, index) => ({
        intensity: (index * (stationId + 2) + stationId) % 5,
      }));
    }
    return request(`/stations/${stationId}/events`);
  },
};
