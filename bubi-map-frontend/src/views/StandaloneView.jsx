import { MockWatermark } from "../components/common/MockWatermark";
import { isStationDataMock } from "../services/stationApi";
import { SectionTitle } from "../components/common/SectionTitle";
import { UsageCharts } from "../components/charts/Charts";
import { StationMap } from "../components/map/StationMap";
import { FlowPanel } from "../components/map/FlowPanel";
import { EventHeatmapMap } from "../components/map/EventHeatmapMap";
import { StationTimelinePanel } from "../components/charts/StationTimelinePanel";

export function StandaloneView({ view, stations, selectedStation, onSelect }) {
  if (view === "map") {
    return (
      <section className="card full-map">
        <SectionTitle>Térkép</SectionTitle>
        <MockWatermark active={isStationDataMock}>
          <StationMap
            stations={stations}
            selectedStation={selectedStation}
            onSelect={onSelect}
          />
        </MockWatermark>
      </section>
    );
  }
  if (view === "events") {
    return (
      <section className="card full-map">
        <SectionTitle>Hőtérkép</SectionTitle>
        <EventHeatmapMap />
      </section>
    );
  }
  if (view === "timeline") {
    return (
      <StationTimelinePanel
        stations={stations}
        selectedStation={selectedStation}
        onSelect={onSelect}
        height={360}
      />
    );
  }
  if (view === "usage") {
    return (
      <section className="card standalone usage-view">
        <SectionTitle>Átlagos kihasználtság</SectionTitle>
        <UsageCharts
          stations={stations}
          selectedStation={selectedStation}
          onSelect={onSelect}
        />
      </section>
    );
  }
  if (view === "flows") {
    return (
      <section className="card standalone">
        <SectionTitle>Forgalom – nettó áramlás (béta)</SectionTitle>
        <FlowPanel
          stations={stations}
          selectedStation={selectedStation}
          onSelect={onSelect}
        />
      </section>
    );
  }
  return (
    <section className="card standalone">
      <SectionTitle>Jelentések</SectionTitle>
      <p className="empty-state">
        A jelentések nézet a backend-analitikára vár. A navigáció és a
        megjelenítési keret már elkészült.
      </p>
    </section>
  );
}
