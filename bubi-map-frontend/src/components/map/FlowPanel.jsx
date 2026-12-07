import { useEffect, useMemo, useState } from "react";
import { CircleMarker, MapContainer, Popup, TileLayer } from "react-leaflet";
import { analyticsApi } from "../../services/analyticsApi";

const WINDOWS = [
  { hours: 24, label: "24 óra" },
  { hours: 24 * 7, label: "7 nap" },
];
const RANKING_SIZE = 5;

const GAIN_COLOR = "#159f83";
const LOSS_COLOR = "#ef3e3e";
const NEUTRAL_COLOR = "#94a3b8";

function formatFlow(value) {
  return value > 0 ? `+${value}` : value < 0 ? `−${Math.abs(value)}` : "0";
}

function markerStyle(netFlow, maxAbsFlow) {
  const color =
    netFlow > 0 ? GAIN_COLOR : netFlow < 0 ? LOSS_COLOR : NEUTRAL_COLOR;
  const strength = maxAbsFlow > 0 ? Math.abs(netFlow) / maxAbsFlow : 0;
  return {
    radius: 3 + Math.sqrt(strength) * 9,
    pathOptions: {
      color,
      fillColor: color,
      fillOpacity: netFlow === 0 ? 0.25 : 0.35 + strength * 0.45,
      weight: 1,
    },
  };
}

// Net bike flow per station: map coloured by gain/loss plus top gainers and losers.
export function FlowPanel({
  stations = [],
  selectedStation,
  onSelect,
  compact = false,
}) {
  const [hours, setHours] = useState(WINDOWS[0].hours);
  const [flows, setFlows] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let isCurrentRequest = true;
    setFlows(null);
    setError(null);
    analyticsApi
      .getFlows(hours)
      .then((data) => {
        if (isCurrentRequest) setFlows(data.stations);
      })
      .catch((requestError) => {
        if (isCurrentRequest) setError(requestError);
      });
    return () => {
      isCurrentRequest = false;
    };
  }, [hours]);

  const { gainers, losers, maxAbsFlow } = useMemo(() => {
    const list = flows || [];
    return {
      gainers: list.filter((flow) => flow.net_flow > 0).slice(0, RANKING_SIZE),
      losers: list
        .filter((flow) => flow.net_flow < 0)
        .slice(-RANKING_SIZE)
        .reverse(),
      maxAbsFlow: Math.max(0, ...list.map((flow) => Math.abs(flow.net_flow))),
    };
  }, [flows]);

  const selectStation = (stationId) => {
    const station = stations.find((item) => item.id === Number(stationId));
    if (station) onSelect?.(station);
  };

  const rankingItem = (flow) => (
    <li key={flow.station_id}>
      <button
        type="button"
        className="flow-ranking-station"
        onClick={() => selectStation(flow.station_id)}
      >
        {flow.name}
      </button>
      {flow.net_flow > 0 ? (
        <b>{formatFlow(flow.net_flow)}</b>
      ) : (
        <em>{formatFlow(flow.net_flow)}</em>
      )}
    </li>
  );

  return (
    <div className="flow-content">
      <div className="flow-map">
        <div className={`map-panel ${compact ? "map-panel-compact" : ""}`}>
          <MapContainer
            center={[47.495, 19.06]}
            zoom={13}
            scrollWheelZoom={false}
            zoomControl={!compact}
            className="leaflet-map"
          >
            <TileLayer
              attribution="&copy; OpenStreetMap contributors"
              url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
            />
            {(flows || []).map((flow) => {
              const style = markerStyle(flow.net_flow, maxAbsFlow);
              const isSelected =
                selectedStation?.id === Number(flow.station_id);
              return (
                <CircleMarker
                  key={flow.station_id}
                  center={[flow.lat, flow.lon]}
                  radius={style.radius + (isSelected ? 3 : 0)}
                  pathOptions={{
                    ...style.pathOptions,
                    weight: isSelected ? 3 : 1,
                  }}
                  eventHandlers={{
                    click: () => selectStation(flow.station_id),
                  }}
                >
                  <Popup>
                    <strong>{flow.name}</strong>
                    <br />
                    Nettó áramlás: <b>{formatFlow(flow.net_flow)}</b> kerékpár
                    <br />
                    {flow.start_bikes} → {flow.end_bikes} kerékpár
                  </Popup>
                </CircleMarker>
              );
            })}
          </MapContainer>
          {(!flows || error) && (
            <p
              className={`heatmap-status ${error ? "heatmap-status--error" : ""}`}
            >
              {error
                ? `Nem sikerült betölteni az áramlást: ${error.message}`
                : "Áramlás betöltése…"}
            </p>
          )}
        </div>
      </div>
      <div className="flow-side">
        <div
          className="timeline-range-switch flow-window-switch"
          role="group"
          aria-label="Időszak"
        >
          {WINDOWS.map((window) => (
            <button
              key={window.hours}
              type="button"
              aria-pressed={hours === window.hours}
              className={hours === window.hours ? "is-active" : ""}
              onClick={() => setHours(window.hours)}
            >
              {window.label}
            </button>
          ))}
        </div>
        <h4 className="flow-ranking-title">Legtöbb érkező</h4>
        <ol>
          {gainers.length ? (
            gainers.map(rankingItem)
          ) : (
            <li className="flow-ranking-empty">Nincs adat</li>
          )}
        </ol>
        <h4 className="flow-ranking-title">Legtöbb távozó</h4>
        <ol>
          {losers.length ? (
            losers.map(rankingItem)
          ) : (
            <li className="flow-ranking-empty">Nincs adat</li>
          )}
        </ol>
        {!compact && (
          <p className="usage-note">
            Nettó áramlás: az állomás kerékpárszámának változása az időszak első
            és utolsó mérése között. A szállítóautós áthelyezéseket is
            tartalmazza.
          </p>
        )}
      </div>
    </div>
  );
}
