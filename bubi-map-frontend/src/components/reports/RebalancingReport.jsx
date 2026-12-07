import { useEffect, useMemo, useState } from "react";
import { SectionTitle } from "../common/SectionTitle";
import { StatCard } from "../common/StatCard";
import { analyticsApi } from "../../services/analyticsApi";

const ACTIONS = {
  supply: {
    label: "Kerékpár kell",
    hint: "Gyakran üres, kerékpárt kell odaszállítani",
  },
  remove: {
    label: "Elszállítás",
    hint: "Gyakran tele, kerékpárt kell elvinni",
  },
  both: { label: "Mindkettő", hint: "Gyakran üres és gyakran tele is" },
};
const DAY_OPTIONS = [1, 7, 14, 30];
const SHARE_OPTIONS = [0.25, 0.5, 0.75];
const PAGE_SIZE = 50;

const percent = (share) => `${Math.round(share * 100)}%`;

function formatMove(move) {
  if (move > 0) return `+${move} kerékpár`;
  if (move < 0) return `${move} kerékpár`;
  return "–";
}

// Report of stations that are empty and/or full for a large share of the time,
// i.e. where bikes should be brought or taken away.
export function RebalancingReport({ onOpenStation }) {
  const [days, setDays] = useState(7);
  const [minShare, setMinShare] = useState(0.5);
  const [actionFilter, setActionFilter] = useState("all");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [report, setReport] = useState([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let isCurrentRequest = true;
    setIsLoading(true);
    setError(null);
    setVisibleCount(PAGE_SIZE);
    analyticsApi
      .getRebalancingReport(days, minShare)
      .then((stations) => isCurrentRequest && setReport(stations))
      .catch((loadError) => isCurrentRequest && setError(loadError))
      .finally(() => isCurrentRequest && setIsLoading(false));
    return () => {
      isCurrentRequest = false;
    };
  }, [days, minShare]);

  const counts = useMemo(
    () =>
      report.reduce(
        (result, station) => ({
          ...result,
          [station.action]: result[station.action] + 1,
        }),
        { supply: 0, remove: 0, both: 0 },
      ),
    [report],
  );
  const rows =
    actionFilter === "all"
      ? report
      : report.filter((station) => station.action === actionFilter);
  const hoursCovered = report[0]?.hoursCovered;

  const controls = (
    <div className="report-controls">
      <label>
        Időszak
        <select
          value={days}
          onChange={(event) => setDays(Number(event.target.value))}
        >
          {DAY_OPTIONS.map((option) => (
            <option key={option} value={option}>
              utolsó {option} nap
            </option>
          ))}
        </select>
      </label>
      <label>
        Küszöb
        <select
          value={minShare}
          onChange={(event) => setMinShare(Number(event.target.value))}
        >
          {SHARE_OPTIONS.map((option) => (
            <option key={option} value={option}>
              az idő ≥ {percent(option)}-ában
            </option>
          ))}
        </select>
      </label>
      <label>
        Javaslat
        <select
          value={actionFilter}
          onChange={(event) => {
            setActionFilter(event.target.value);
            setVisibleCount(PAGE_SIZE);
          }}
        >
          <option value="all">Mind</option>
          {Object.entries(ACTIONS).map(([id, { label }]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );

  return (
    <section className="card standalone rebalancing-report">
      <SectionTitle action={controls}>Áthelyezési javaslatok</SectionTitle>
      <p className="report-intro">
        Azok az állomások, amelyek az időszak legalább {percent(minShare)}-ában
        üresek vagy tele voltak. A „Javasolt most” oszlop azt mutatja, hány
        kerékpárt kell most odavinni (+) vagy elvinni (−), hogy az állomás a
        működő dokkolók felénél legyen.
        {minShare > 0.5 &&
          " 50% feletti küszöbnél egy állomás nem lehet egyszerre gyakran üres és gyakran tele."}
      </p>
      {isLoading ? (
        <p className="chart-state">Jelentés készítése…</p>
      ) : error ? (
        <p className="chart-state chart-state--error">
          Nem sikerült betölteni a jelentést: {error.message}
        </p>
      ) : (
        <>
          <div className="stats-row">
            <StatCard label="Érintett állomások" value={report.length} />
            {Object.entries(ACTIONS).map(([id, { label }]) => (
              <StatCard key={id} label={label} value={counts[id]} />
            ))}
          </div>
          {hoursCovered !== undefined && hoursCovered < days * 24 && (
            <p className="chart-note">
              Az időszakból {hoursCovered} óra mérési adat áll rendelkezésre.
            </p>
          )}
          {rows.length === 0 ? (
            <p className="chart-state">
              Nincs a feltételeknek megfelelő állomás.
            </p>
          ) : (
            <div className="report-table-wrap">
              <table className="report-table">
                <thead>
                  <tr>
                    <th>Állomás</th>
                    <th>Javaslat</th>
                    <th>Üres</th>
                    <th>Tele</th>
                    <th title="Hányszor lett üres / tele">Események</th>
                    <th title="Az idősáv, amelyben a legtöbbször üres / tele">
                      Kritikus idősáv
                    </th>
                    <th>Jelenleg</th>
                    <th>Javasolt most</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, visibleCount).map((station) => (
                    <tr
                      key={station.id}
                      onClick={() => onOpenStation?.(station.id)}
                      title="Állomás részleteinek megnyitása"
                    >
                      <td>{station.name}</td>
                      <td>
                        <span
                          className={`action-badge action-badge--${station.action}`}
                          title={ACTIONS[station.action].hint}
                        >
                          {ACTIONS[station.action].label}
                        </span>
                      </td>
                      <td>{percent(station.emptyShare)}</td>
                      <td>{percent(station.fullShare)}</td>
                      <td>
                        {station.emptyEvents} / {station.fullEvents}
                      </td>
                      <td>
                        {station.action !== "remove" &&
                          `üres: ${station.peakEmpty ?? "egész nap"}`}
                        {station.action === "both" && <br />}
                        {station.action !== "supply" &&
                          `tele: ${station.peakFull ?? "egész nap"}`}
                      </td>
                      <td>
                        {station.bikes ?? "?"} kerékpár, {station.docks ?? "?"}{" "}
                        dokkoló
                      </td>
                      <td className="report-move">
                        {formatMove(station.suggestedMove)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {rows.length > visibleCount && (
                <button
                  className="report-more"
                  onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}
                >
                  További {Math.min(PAGE_SIZE, rows.length - visibleCount)}{" "}
                  állomás ({rows.length - visibleCount} van még hátra)
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
