import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { analyticsApi } from "../../services/analyticsApi";
import { StationTimelinePanel } from "./StationTimelinePanel";

vi.mock("./Charts", () => ({
  TimelineChart: ({ data, range, capacity }) => (
    <div
      data-testid="timeline-chart"
      data-range={range}
      data-capacity={capacity}
      data-points={data.length}
      data-bike-values={data.map((point) => point.bikes).join(",")}
    />
  ),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function makeStation(id, bikes, docks, capacity, timestamp = Date.now()) {
  return {
    id,
    name: `Állomás ${id}`,
    bikes,
    docks,
    capacity,
    feedUpdatedAt: new Date(timestamp).toISOString(),
    lastReported: null,
  };
}

function renderPanel(
  selectedStation,
  stations = [selectedStation],
  onSelect = vi.fn(),
) {
  return render(
    <StationTimelinePanel
      stations={stations}
      selectedStation={selectedStation}
      onSelect={onSelect}
    />,
  );
}

describe("StationTimelinePanel", () => {
  it("loads station history and shows a capacity overrun instead of an invalid percentage", async () => {
    const now = Date.now();
    const station = makeStation(1, 12, 0, 10, now);
    vi.spyOn(analyticsApi, "getStationHistory").mockResolvedValue([
      { timestamp: now - 60_000, bikes: 8, docks: 2 },
    ]);

    renderPanel(station);

    await waitFor(() => {
      expect(
        screen.getByTestId("timeline-chart").getAttribute("data-points"),
      ).toBe("2");
    });

    expect(analyticsApi.getStationHistory).toHaveBeenCalledWith(
      station.id,
      24 * 365,
    );
    expect(
      screen.getByText("Elérhető kerékpárok").parentElement.textContent,
    ).toContain("12");
    expect(
      screen.getByText("Kapacitás és telítettség").parentElement.textContent,
    ).toContain("+2 kerékpár a kapacitáson felül");
    expect(
      screen.getByTestId("timeline-chart").getAttribute("data-capacity"),
    ).toBe("10");
  });

  it("updates the selected chart range when a range button is pressed", async () => {
    const station = makeStation(1, 6, 4, 10);
    vi.spyOn(analyticsApi, "getStationHistory").mockResolvedValue([]);

    renderPanel(station);
    await screen.findByTestId("timeline-chart");

    fireEvent.click(screen.getByRole("button", { name: "3 óra" }));

    await waitFor(() => {
      expect(
        screen
          .getByRole("button", { name: "3 óra" })
          .getAttribute("aria-pressed"),
      ).toBe("true");
      expect(
        screen.getByTestId("timeline-chart").getAttribute("data-range"),
      ).toBe("3h");
    });
  });

  it("requests only as much history as the selected range needs", async () => {
    const station = makeStation(1, 6, 4, 10);
    vi.spyOn(analyticsApi, "getStationHistory").mockResolvedValue([]);

    renderPanel(station);
    await screen.findByTestId("timeline-chart");

    fireEvent.click(screen.getByRole("button", { name: "24 óra" }));
    await waitFor(() =>
      expect(analyticsApi.getStationHistory).toHaveBeenLastCalledWith(
        station.id,
        24,
      ),
    );

    // The short ranges are all cut from the same 24-hour window
    fireEvent.click(screen.getByRole("button", { name: "3 óra" }));
    fireEvent.click(screen.getByRole("button", { name: "6 óra" }));
    expect(analyticsApi.getStationHistory).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole("button", { name: "7 nap" }));
    await waitFor(() =>
      expect(analyticsApi.getStationHistory).toHaveBeenLastCalledWith(
        station.id,
        24 * 7,
      ),
    );
  });

  it("passes the selected station to the selection callback", async () => {
    const station = makeStation(1, 6, 4, 10);
    const nextStation = makeStation(2, 3, 7, 10);
    const onSelect = vi.fn();
    vi.spyOn(analyticsApi, "getStationHistory").mockResolvedValue([]);

    renderPanel(station, [station, nextStation], onSelect);
    await screen.findByTestId("timeline-chart");

    fireEvent.change(screen.getByRole("combobox", { name: "Állomás" }), {
      target: { value: String(nextStation.id) },
    });

    expect(onSelect).toHaveBeenCalledWith(nextStation);
  });

  it("shows a clear error when station history cannot be loaded", async () => {
    const station = makeStation(1, 6, 4, 10);
    vi.spyOn(analyticsApi, "getStationHistory").mockRejectedValue(
      new Error("offline"),
    );

    renderPanel(station);

    expect(
      await screen.findByText(
        "Nem sikerült betölteni az idősoradatokat: offline",
      ),
    ).toBeTruthy();
  });

  it("ignores an older request after the selected station changes", async () => {
    const now = Date.now();
    const firstStation = makeStation(1, 5, 5, 10, now);
    const nextStation = makeStation(2, 8, 2, 10, now + 1);
    let resolveFirst;
    let resolveNext;
    vi.spyOn(analyticsApi, "getStationHistory")
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveNext = resolve;
          }),
      );

    const props = {
      stations: [firstStation, nextStation],
      onSelect: vi.fn(),
    };
    const view = render(
      <StationTimelinePanel {...props} selectedStation={firstStation} />,
    );
    view.rerender(
      <StationTimelinePanel {...props} selectedStation={nextStation} />,
    );

    await act(async () => {
      resolveNext([{ timestamp: now, bikes: 7, docks: 3 }]);
    });
    await waitFor(() => {
      expect(
        screen.getByTestId("timeline-chart").getAttribute("data-bike-values"),
      ).toContain("8");
    });

    await act(async () => {
      resolveFirst([{ timestamp: now - 1, bikes: 99, docks: 0 }]);
    });

    expect(
      screen.getByTestId("timeline-chart").getAttribute("data-bike-values"),
    ).not.toContain("99");
  });
});
