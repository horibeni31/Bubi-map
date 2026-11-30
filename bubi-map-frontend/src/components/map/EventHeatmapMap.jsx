import { useEffect, useMemo, useState } from "react";
import L from "leaflet";
import { MapContainer, TileLayer, useMap } from "react-leaflet";
import "leaflet.heat";
import { analyticsApi } from "../../services/analyticsApi";

const WINDOWS = [
  { hours: 24, label: "Utolsó 24 óra" },
  { hours: 24 * 7, label: "Utolsó 7 nap" },
  { hours: 24 * 30, label: "Utolsó 30 nap" },
];

const EVENT_TYPES = {
  all: {
    label: "Üres és tele",
    count: (s) => s.empty_events + s.full_events,
  },
  empty: { label: "Csak üres", count: (s) => s.empty_events },
  full: { label: "Csak tele", count: (s) => s.full_events },
};

function HeatLayer({ points }) {
  const map = useMap();

  useEffect(() => {
    const heatLayer = L.heatLayer(points, {
      radius: 34,
      blur: 25,
      maxZoom: 15,
      max: 1,
      minOpacity: 0.35,
      gradient: {
        0.2: "#3b82f6",
        0.45: "#2dd4bf",
        0.65: "#facc15",
        0.82: "#fb923c",
        1: "#ef4444",
      },
    });

    heatLayer.addTo(map);
    return () => map.removeLayer(heatLayer);
  }, [map, points]);

  return null;
}

export function EventHeatmapMap() {
  const [hours, setHours] = useState(WINDOWS[0].hours);
  const [eventType, setEventType] = useState("all");
  const [stations, setStations] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let isCurrentRequest = true;

    setIsLoading(true);
    setError(null);
    analyticsApi
      .getEventHeatmap(hours)
      .then((data) => {
        if (isCurrentRequest) {
          setStations(data.stations);
        }
      })
      .catch((requestError) => {
        if (isCurrentRequest) {
          setError(requestError);
        }
      })
      .finally(() => {
        if (isCurrentRequest) {
          setIsLoading(false);
        }
      });

    return () => {
      isCurrentRequest = false;
    };
  }, [hours]);

  const { points, totalEvents, maxEvents } = useMemo(() => {
    const count = EVENT_TYPES[eventType].count;
    const withEvents = stations
      .map((station) => ({ station, events: count(station) }))
      .filter(({ events }) => events > 0);
    const max = Math.max(0, ...withEvents.map(({ events }) => events));

    return {
      // Intensity is relative to the busiest station in the selected window
      points: withEvents.map(({ station, events }) => [
        station.lat,
        station.lon,
        events / max,
      ]),
      totalEvents: withEvents.reduce((sum, { events }) => sum + events, 0),
      maxEvents: max,
    };
  }, [stations, eventType]);

  const statusMessage = isLoading
    ? "Események betöltése…"
    : error
      ? `Nem sikerült betölteni az eseményeket: ${error.message}`
      : points.length === 0
        ? "Nincs esemény a kiválasztott időszakban."
        : null;

  return (
    <div className="event-heatmap-map">
      <MapContainer
        center={[47.495, 19.06]}
        zoom={13}
        scrollWheelZoom={false}
        className="leaflet-map"
      >
        <TileLayer
          attribution="&copy; OpenStreetMap contributors"
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <HeatLayer points={points} />
      </MapContainer>
      {statusMessage && (
        <p className={`heatmap-status ${error ? "heatmap-status--error" : ""}`}>
          {statusMessage}
        </p>
      )}
      <div className="heatmap-overlay-legend">
        <strong>Események gyakorisága</strong>
        <label className="heatmap-control">
          <span>Időszak</span>
          <select
            value={hours}
            onChange={(event) => setHours(Number(event.target.value))}
          >
            {WINDOWS.map((window) => (
              <option key={window.hours} value={window.hours}>
                {window.label}
              </option>
            ))}
          </select>
        </label>
        <label className="heatmap-control">
          <span>Esemény</span>
          <select
            value={eventType}
            onChange={(event) => setEventType(event.target.value)}
          >
            {Object.entries(EVENT_TYPES).map(([key, type]) => (
              <option key={key} value={key}>
                {type.label}
              </option>
            ))}
          </select>
        </label>
        <span className="heatmap-gradient" />
        <div>
          <span>Alacsony</span>
          <span>Magas{maxEvents > 0 ? ` (${maxEvents})` : ""}</span>
        </div>
        <small>
          {totalEvents} esemény {points.length} állomáson. Esemény: az állomás
          kiürül vagy megtelik.
        </small>
      </div>
    </div>
  );
}
