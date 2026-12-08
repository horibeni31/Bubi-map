import { useEffect, useState } from "react";
import { SectionTitle } from "../common/SectionTitle";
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
// Only the most urgent stations are computed, more on request
const PAGE_SIZE = 20;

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
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [report, setReport] = useState({ stations: [], complete: true });
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let isCurrentRequest = true;
    setIsLoading(true);
    setError(null);
    analyticsApi
      .getRebalancingReport(days, minShare, {
        limit,
        action: actionFilter === "all" ? undefined : actionFilter,
      })
      .then((result) => isCurrentRequest && setReport(result))
      .catch((loadError) => isCurrentRequest && setError(loadError))
      .finally(() => isCurrentRequest && setIsLoading(false));
    return () => {
      isCurrentRequest = false;
    };
  }, [days, minShare, actionFilter, limit]);

  const rows = report.stations;
  const hoursCovered = rows[0]?.hoursCovered;
  // Loading more keeps the current rows on screen
  const isLoadingMore = isLoading && limit > PAGE_SIZE && !error;

  const controls = (
    <div className="report-controls">
      <label>
        Időszak
        <select
          value={days}
          onChange={(event) => {
            setDays(Number(event.target.value));
            setLimit(PAGE_SIZE);
          }}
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
          onChange={(event) => {
            setMinShare(Number(event.target.value));
            setLimit(PAGE_SIZE);
          }}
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
            setLimit(PAGE_SIZE);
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
        üresek vagy tele voltak, a legsürgősebbek elöl (a legtöbb mozgatandó
        kerékpár). A „Javasolt most” oszlop azt mutatja, hány kerékpárt kell
        most odavinni (+) vagy elvinni (−), hogy az állomás a működő dokkolók
        felénél legyen.
        {minShare > 0.5 &&
          " 50% feletti küszöbnél egy állomás nem lehet egyszerre gyakran üres és gyakran tele."}
      </p>
      {isLoading && !isLoadingMore ? (
        <p className="chart-state">Jelentés készítése…</p>
      ) : error ? (
        <p className="chart-state chart-state--error">
          Nem sikerült betölteni a jelentést: {error.message}
        </p>
      ) : (
        <>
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
                  {rows.map((station) => (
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
              {!report.complete && rows.length >= limit && (
                <button
                  className="report-more"
                  disabled={isLoadingMore}
                  onClick={() => setLimit((count) => count + PAGE_SIZE)}
                >
                  {isLoadingMore
                    ? "Betöltés…"
                    : `További ${PAGE_SIZE} állomás betöltése`}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
