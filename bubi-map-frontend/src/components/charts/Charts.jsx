import { useEffect, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { analyticsApi } from "../../services/analyticsApi";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const RANGE_MS = {
  "3h": 3 * HOUR_MS,
  "6h": 6 * HOUR_MS,
  "24h": DAY_MS,
  "7d": 7 * DAY_MS,
};
// Upper bound on the evenly spaced samples drawn between changes
const MAX_SAMPLES = 300;
// Beyond this span the change dots would only clutter the line
const MAX_DOT_SPAN_MS = 2 * DAY_MS;
// The poller stores a snapshot every minute; a longer silence means missing data,
// which must not be drawn as if the last value had held.
const GAP_MS = 10 * MINUTE_MS;

function toHourlyTimeline(data, range) {
  const snapshots = data
    .filter(
      (point) =>
        Number.isFinite(Number(point.timestamp)) &&
        Number.isFinite(Number(point.bikes)) &&
        Number.isFinite(Number(point.docks)),
    )
    .map((point) => ({ ...point, timestamp: Number(point.timestamp) }))
    .sort((a, b) => a.timestamp - b.timestamp);

  const latestTimestamp = snapshots.length
    ? snapshots[snapshots.length - 1].timestamp
    : Date.now();
  const firstTimestamp = snapshots.length
    ? snapshots[0].timestamp
    : latestTimestamp;
  let start =
    range === "available"
      ? firstTimestamp
      : latestTimestamp - (RANGE_MS[range] || RANGE_MS["24h"]);
  let end = latestTimestamp;
  if (range === "available" && start === end) {
    start -= HOUR_MS / 2;
    end += HOUR_MS / 2;
  }

  // Periods without snapshots, clipped to the visible range. The backend drops
  // repeated values and marks real polling gaps with gap_before; without that flag
  // a gap is inferred from the spacing.
  const gaps = [];
  for (let index = 1; index < snapshots.length; index += 1) {
    const x1 = snapshots[index - 1].timestamp;
    const x2 = snapshots[index].timestamp;
    const flag = snapshots[index].gap_before;
    const isGap = typeof flag === "boolean" ? flag : x2 - x1 > GAP_MS;
    if (isGap && x2 > start && x1 < end) {
      gaps.push({ x1, x2 });
    }
  }
  const isInGap = (timestamp) =>
    gaps.some((gap) => timestamp > gap.x1 && timestamp < gap.x2);
  // Last snapshot at or before `timestamp` (binary search: long ranges have many)
  const snapshotAt = (timestamp) => {
    let low = 0;
    let high = snapshots.length - 1;
    let found = null;
    while (low <= high) {
      const middle = (low + high) >> 1;
      if (snapshots[middle].timestamp <= timestamp) {
        found = snapshots[middle];
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return found;
  };

  const points = new Map();
  const addPoint = (snapshot, timestamp, changedFields = []) => {
    const existing = points.get(timestamp);
    points.set(timestamp, {
      ...snapshot,
      timestamp,
      changedFields: [
        ...new Set([...(existing?.changedFields || []), ...changedFields]),
      ],
    });
  };

  // Value at the left edge: carried in from the last snapshot before the range
  const initial = isInGap(start) ? null : snapshotAt(start);
  if (initial) {
    addPoint(initial, start);
  } else {
    const firstVisible = snapshots.find(
      (point) => point.timestamp >= start && point.timestamp <= end,
    );
    if (firstVisible) addPoint(firstVisible, firstVisible.timestamp);
  }

  // Value at the right edge, so the line reaches the end of the data
  const dataEnd = Math.min(end, latestTimestamp);
  const final = isInGap(dataEnd) ? null : snapshotAt(dataEnd);
  if (final) addPoint(final, dataEnd);

  // Evenly spaced samples (hourly, coarser for long ranges) so the tooltip has
  // something to show between changes
  const sampleStep =
    Math.max(1, Math.ceil((end - start) / MAX_SAMPLES / HOUR_MS)) * HOUR_MS;
  for (
    let timestamp = Math.ceil(start / sampleStep) * sampleStep;
    timestamp <= end;
    timestamp += sampleStep
  ) {
    const snapshot = isInGap(timestamp) ? null : snapshotAt(timestamp);
    if (snapshot) addPoint(snapshot, timestamp);
  }

  // Every change, marked with a dot on the line that changed
  for (let index = 1; index < snapshots.length; index += 1) {
    const previous = snapshots[index - 1];
    const current = snapshots[index];
    const changedFields = [];
    if (current.bikes !== previous.bikes) changedFields.push("bikes");
    if (current.docks !== previous.docks) changedFields.push("docks");
    if (
      current.timestamp >= start &&
      current.timestamp <= end &&
      changedFields.length
    ) {
      // Anchor the old value at the previous snapshot, so the curve bends only
      // between the two polls instead of sloping since the last hourly sample
      if (previous.timestamp >= start && !points.has(previous.timestamp)) {
        addPoint(previous, previous.timestamp);
      }
      addPoint(current, current.timestamp, changedFields);
    }
  }

  // Break the line across each gap: keep the last value up to the gap start,
  // then a null point, then resume at the first snapshot after the gap
  for (const gap of gaps) {
    if (gap.x1 >= start) addPoint(snapshotAt(gap.x1), gap.x1);
    points.set(gap.x1 + 1, {
      timestamp: gap.x1 + 1,
      bikes: null,
      docks: null,
      changedFields: [],
    });
    if (gap.x2 <= end) addPoint(snapshotAt(gap.x2), gap.x2);
  }

  const hourlyData = [...points.values()]
    .filter((point) => point.timestamp >= start && point.timestamp <= end)
    .sort((a, b) => a.timestamp - b.timestamp);

  const eventAreas = [];
  for (let index = 0; index < hourlyData.length; index += 1) {
    const point = hourlyData[index];
    if (point.bikes === null) continue;
    const nextTimestamp = hourlyData[index + 1]
      ? hourlyData[index + 1].timestamp
      : dataEnd;
    if (nextTimestamp <= point.timestamp) continue;
    if (Number(point.bikes) === 0) {
      eventAreas.push({
        x1: point.timestamp,
        x2: nextTimestamp,
        type: "empty",
      });
    }
    if (Number(point.docks) === 0) {
      eventAreas.push({ x1: point.timestamp, x2: nextTimestamp, type: "full" });
    }
  }

  return {
    hourlyData,
    start,
    end,
    firstTimestamp: snapshots.length ? firstTimestamp : null,
    missingUntil: snapshots.length ? Math.min(end, firstTimestamp) : end,
    gaps: gaps.map((gap) => ({
      x1: Math.max(gap.x1, start),
      x2: Math.min(gap.x2, end),
    })),
    eventAreas,
  };
}

function tickStepFor(span) {
  if (span <= 6 * HOUR_MS) return HOUR_MS;
  if (span <= 12 * HOUR_MS) return 2 * HOUR_MS;
  if (span <= DAY_MS) return 3 * HOUR_MS;
  if (span <= 3 * DAY_MS) return 12 * HOUR_MS;
  if (span <= 10 * DAY_MS) return DAY_MS;
  if (span <= 31 * DAY_MS) return 3 * DAY_MS;
  return 7 * DAY_MS;
}

// First tick at or after `start`, aligned to local time (midnight for day steps)
function firstTick(start, step) {
  const offset = -new Date(start).getTimezoneOffset() * MINUTE_MS;
  return Math.ceil((start + offset) / step) * step - offset;
}

function formatTick(value) {
  const date = new Date(Number(value));
  const pad = (number) => String(number).padStart(2, "0");
  return `${pad(date.getDate())}.${pad(date.getMonth() + 1)} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function TimelineChart({
  data = [],
  height = 220,
  range = "available",
  capacity,
}) {
  const {
    hourlyData,
    start,
    end,
    firstTimestamp,
    missingUntil,
    gaps,
    eventAreas,
  } = toHourlyTimeline(data, range);
  const tickStep = tickStepFor(end - start);
  const showDots = end - start <= MAX_DOT_SPAN_MS;
  const ticks = [start];
  for (let tick = firstTick(start, tickStep); tick < end; tick += tickStep) {
    // Skip ticks too close to the edge labels so they do not overlap
    if (tick - start > tickStep / 3 && end - tick > tickStep / 3) {
      ticks.push(tick);
    }
  }
  if (end > start) ticks.push(end);
  const firstPoint = hourlyData.find((point) => point.bikes !== null);
  const chartCapacity =
    capacity ??
    (firstPoint ? Number(firstPoint.bikes) + Number(firstPoint.docks) : null);

  if (!hourlyData.length) {
    return (
      <div className="timeline-chart-empty">Nincs elérhető idősoradat</div>
    );
  }

  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart
        data={hourlyData}
        margin={{ top: 8, right: 12, left: -20, bottom: 0 }}
      >
        {firstTimestamp > start && (
          <ReferenceArea
            x1={start}
            x2={missingUntil}
            fill="#94a3b8"
            fillOpacity={0.12}
            strokeOpacity={0}
            label={{
              value: "Nincs korábbi adat",
              position: "insideTopLeft",
              fill: "#64748b",
              fontSize: 11,
            }}
          />
        )}
        {gaps.map((gap) => (
          <ReferenceArea
            key={`gap-${gap.x1}`}
            x1={gap.x1}
            x2={gap.x2}
            fill="#94a3b8"
            fillOpacity={0.12}
            strokeOpacity={0}
            label={{
              value: "Nincs adat",
              position: "insideTop",
              fill: "#64748b",
              fontSize: 11,
            }}
          />
        ))}
        {eventAreas.map((area) => (
          <ReferenceArea
            key={`${area.type}-${area.x1}`}
            x1={area.x1}
            x2={area.x2}
            fill={area.type === "empty" ? "#ef4444" : "#f59e0b"}
            fillOpacity={0.09}
            strokeOpacity={0}
          />
        ))}
        <CartesianGrid className="chart-grid" vertical={false} />
        {chartCapacity > 0 && (
          <ReferenceLine
            y={chartCapacity}
            stroke="#94a3b8"
            strokeDasharray="5 4"
            label={{
              value: `Kapacitás: ${chartCapacity}`,
              position: "insideTopRight",
              fill: "#64748b",
              fontSize: 10,
            }}
          />
        )}
        <XAxis
          dataKey="timestamp"
          type="number"
          domain={[start, end]}
          ticks={ticks}
          interval="preserveStartEnd"
          tickFormatter={formatTick}
          tickMargin={8}
          tick={{ className: "chart-axis-tick" }}
        />
        <YAxis
          domain={[0, (dataMax) => Math.max(dataMax, chartCapacity || 0)]}
          tick={{ className: "chart-axis-tick" }}
        />
        <Tooltip content={<TimelineTooltip capacity={chartCapacity} />} />
        <Line
          type="monotone"
          dataKey="bikes"
          name="Kerékpárok"
          stroke="var(--green)"
          className="chart-line chart-line--bikes"
          dot={showDots && <ChangeDot field="bikes" fill="var(--green)" />}
        />
        <Line
          type="monotone"
          dataKey="docks"
          name="Szabad dokkolók"
          stroke="var(--blue)"
          className="chart-line chart-line--docks"
          dot={showDots && <ChangeDot field="docks" fill="var(--blue)" />}
        />
        <Legend />
      </LineChart>
    </ResponsiveContainer>
  );
}

function TimelineTooltip({ active, payload, label, capacity }) {
  if (!active || !payload?.length) return null;
  const point = payload[0].payload;
  if (point.bikes === null) return null;
  const totalCapacity = capacity ?? Number(point.bikes) + Number(point.docks);
  const occupancy = totalCapacity
    ? Math.round((Number(point.bikes) / totalCapacity) * 100)
    : 0;
  const overflow =
    totalCapacity > 0 && Number(point.bikes) > totalCapacity
      ? Number(point.bikes) - totalCapacity
      : 0;
  const isEmpty = Number(point.bikes) === 0;
  const isFull = Number(point.docks) === 0;

  return (
    <div className="timeline-tooltip">
      <strong className="timeline-tooltip-time">
        {new Date(Number(label)).toLocaleString("hu-HU")}
      </strong>
      <div>
        Kerékpárok: <b>{point.bikes}</b>
      </div>
      <div>
        Szabad dokkolók: <b>{point.docks}</b>
      </div>
      {overflow > 0 ? (
        <div>
          Kapacitástúllépés: <b>+{overflow} kerékpár</b>
        </div>
      ) : (
        <div>
          Telítettség: <b>{occupancy}%</b>
        </div>
      )}
      {(isEmpty || isFull) && (
        <div className="timeline-tooltip-statuses">
          {isEmpty && (
            <span className="timeline-status timeline-status--empty">Üres</span>
          )}
          {isFull && (
            <span className="timeline-status timeline-status--full">Tele</span>
          )}
        </div>
      )}
    </div>
  );
}

function ChangeDot({ cx, cy, payload, fill, field }) {
  if (!payload?.changedFields?.includes(field)) return null;
  return (
    <circle cx={cx} cy={cy} r={4} fill={fill} stroke="white" strokeWidth={2} />
  );
}

// Buckets with less data than this are drawn faded: their average is unreliable
const LOW_COVERAGE_HOURS = 1;

const NETWORK_OPTION = "network";

export function UsageCharts({
  stations = [],
  selectedStation,
  onSelect,
  days = 28,
}) {
  const [showNetwork, setShowNetwork] = useState(false);
  const [usage, setUsage] = useState(null);
  const [error, setError] = useState(null);
  const station = showNetwork ? null : selectedStation;
  const stationId = station?.id ?? null;

  useEffect(() => {
    let isCurrentRequest = true;
    setUsage(null);
    setError(null);
    analyticsApi
      .getUsage(days, stationId)
      .then((loadedUsage) => {
        if (isCurrentRequest) setUsage(loadedUsage);
      })
      .catch((requestError) => {
        if (isCurrentRequest) setError(requestError);
      });
    return () => {
      isCurrentRequest = false;
    };
  }, [days, stationId]);

  const selector = (
    <label className="station-selector station-selector--inline usage-station-selector">
      <span>Állomás</span>
      <select
        value={station ? station.id : NETWORK_OPTION}
        onChange={(event) => {
          if (event.target.value === NETWORK_OPTION) {
            setShowNetwork(true);
            return;
          }
          const nextStation = stations.find(
            (item) => item.id === Number(event.target.value),
          );
          if (nextStation) {
            setShowNetwork(false);
            onSelect?.(nextStation);
          }
        }}
      >
        <option value={NETWORK_OPTION}>Teljes hálózat</option>
        {stations.map((item) => (
          <option key={item.id} value={item.id}>
            {item.name}
          </option>
        ))}
      </select>
    </label>
  );

  if (error) {
    return (
      <div className="usage-charts-wrap">
        {selector}
        <p className="chart-state chart-state--error">
          Nem sikerült betölteni a kihasználtságot: {error.message}
        </p>
      </div>
    );
  }
  if (!usage) {
    return (
      <div className="usage-charts-wrap">
        {selector}
        <p className="chart-state">Kihasználtság betöltése…</p>
      </div>
    );
  }

  return (
    <div className="usage-charts-wrap">
      {selector}
      <div className="usage-charts">
        <UsageBarChart
          title="Kihasználtság napszak szerint"
          data={usage.hourly}
          variant="hourly"
        />
        <UsageBarChart
          title="Kihasználtság hét napja szerint"
          data={usage.weekly}
          variant="weekly"
        />
      </div>
      <p className="usage-note">
        Átlagos kölcsönzés (dokkolóból elvitt kerékpár) óránként{" "}
        {station ? <b>{station.name}</b> : "a teljes hálózaton"}
        {station ? " állomáson" : ""}, az utolsó {usage.days} nap adataiból. A
        halvány oszlopok kevesebb mint {LOW_COVERAGE_HOURS} óra adatán
        alapulnak.
      </p>
    </div>
  );
}

function UsageBarChart({ title, data, variant }) {
  return (
    <div>
      <h3>{title}</h3>
      <ResponsiveContainer width="100%" height={190}>
        <BarChart data={data}>
          <CartesianGrid className="chart-grid" vertical={false} />
          <XAxis
            dataKey="name"
            tick={{ className: "chart-axis-tick chart-axis-tick--small" }}
          />
          <YAxis
            tick={{ className: "chart-axis-tick chart-axis-tick--small" }}
          />
          <Tooltip content={<UsageTooltip />} cursor={{ fillOpacity: 0.3 }} />
          <Bar className={`chart-bar chart-bar--${variant}`} dataKey="value">
            {data.map((point) => (
              <Cell
                key={point.name}
                fillOpacity={point.hoursCovered < LOW_COVERAGE_HOURS ? 0.35 : 1}
              />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function UsageTooltip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const point = payload[0].payload;
  return (
    <div className="timeline-tooltip">
      <strong className="timeline-tooltip-time">{point.name}</strong>
      {point.value === null ? (
        <div>Nincs adat</div>
      ) : (
        <div>
          Kölcsönzés: <b>{point.value}</b> / óra
        </div>
      )}
      <div>
        Adatlefedettség: <b>{point.hoursCovered}</b> óra
      </div>
    </div>
  );
}

export function Gauge({ value = 0, caption = "Átlagos kihasználtság" }) {
  return (
    <div className="gauge-wrap">
      <ResponsiveContainer width={128} height={128}>
        <PieChart>
          <Pie
            data={[{ value }, { value: 100 - value }]}
            innerRadius={43}
            outerRadius={55}
            startAngle={90}
            endAngle={-270}
            dataKey="value"
            className="gauge-chart"
          >
            <Cell className="gauge-segment gauge-segment--value" />
            <Cell className="gauge-segment gauge-segment--remaining" />
          </Pie>
        </PieChart>
      </ResponsiveContainer>
      <strong>{value}%</strong>
      <span>{caption}</span>
    </div>
  );
}

// events: one cell per (row, column), row-major; columnLabels and rowLabels
// are drawn along the top and left edges.
export function EventHeatmap({
  events = [],
  columnLabels = [],
  rowLabels = [],
}) {
  const columns = columnLabels.length;
  return (
    <div className="heatmap">
      <div
        className="heatmap-grid"
        style={{ gridTemplateColumns: `auto repeat(${columns}, 1fr)` }}
      >
        <b />
        {columnLabels.map((label) => (
          <b key={label} className="heatmap-label">
            {label}
          </b>
        ))}
        {rowLabels.map((rowLabel, row) => [
          <b key={`row-${rowLabel}`} className="heatmap-label">
            {rowLabel}
          </b>,
          ...events
            .slice(row * columns, (row + 1) * columns)
            .map((event, column) => (
              <span
                key={`${row}-${column}`}
                className={`heat-${event.intensity}`}
                title={`${columnLabels[column]} ${rowLabel}: ${event.emptyEvents} üres, ${event.fullEvents} teli`}
              />
            )),
        ])}
      </div>
      <div className="heat-legend">
        <b>Magas</b>
        <i />
        <span>Alacsony</span>
      </div>
    </div>
  );
}
