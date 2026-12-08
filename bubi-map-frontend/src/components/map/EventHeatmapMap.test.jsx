import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import L from "leaflet";
import { analyticsApi } from "../../services/analyticsApi";
import { EventHeatmapMap } from "./EventHeatmapMap";

const mapMocks = vi.hoisted(() => ({
  heatLayer: vi.fn(),
  addTo: vi.fn(),
  map: { removeLayer: vi.fn() },
}));

vi.mock("leaflet", () => ({
  default: { heatLayer: mapMocks.heatLayer },
}));

vi.mock("leaflet.heat", () => ({}));

vi.mock("react-leaflet", () => ({
  MapContainer: ({ children }) => (
    <div data-testid="leaflet-map">{children}</div>
  ),
  TileLayer: () => null,
  useMap: () => mapMocks.map,
}));

const stations = [
  { station_id: "1", lat: 47.5, lon: 19.05, empty_events: 2, full_events: 3 },
  { station_id: "2", lat: 47.51, lon: 19.06, empty_events: 1, full_events: 0 },
  { station_id: "3", lat: 47.52, lon: 19.07, empty_events: 0, full_events: 4 },
];

beforeEach(() => {
  vi.clearAllMocks();
  mapMocks.heatLayer.mockReturnValue({ addTo: mapMocks.addTo });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("EventHeatmapMap", () => {
  it("normalizes station event counts into heat points and displays totals", async () => {
    vi.spyOn(analyticsApi, "getEventHeatmap").mockResolvedValue({ stations });

    render(<EventHeatmapMap />);

    expect(await screen.findByText(/10 esemény 3 állomáson/)).toBeTruthy();
    expect(screen.getByText("Magas (5)")).toBeTruthy();
    await waitFor(() => {
      expect(L.heatLayer).toHaveBeenLastCalledWith(
        [
          [47.5, 19.05, 1],
          [47.51, 19.06, 0.2],
          [47.52, 19.07, 0.8],
        ],
        expect.objectContaining({ max: 1, minOpacity: 0.35 }),
      );
    });
  });

  it("filters heat points and totals by event type", async () => {
    vi.spyOn(analyticsApi, "getEventHeatmap").mockResolvedValue({ stations });

    render(<EventHeatmapMap />);
    await screen.findByText(/10 esemény 3 állomáson/);

    fireEvent.change(screen.getByRole("combobox", { name: "Esemény" }), {
      target: { value: "empty" },
    });

    expect(await screen.findByText(/3 esemény 2 állomáson/)).toBeTruthy();
    await waitFor(() => {
      expect(L.heatLayer).toHaveBeenLastCalledWith(
        [
          [47.5, 19.05, 1],
          [47.51, 19.06, 0.5],
        ],
        expect.any(Object),
      );
    });
  });

  it("requests data again when the time window changes", async () => {
    const getEventHeatmap = vi
      .spyOn(analyticsApi, "getEventHeatmap")
      .mockResolvedValue({ stations: [] });

    render(<EventHeatmapMap />);
    await screen.findByText("Nincs esemény a kiválasztott időszakban.");

    fireEvent.change(screen.getByRole("combobox", { name: "Időszak" }), {
      target: { value: "168" },
    });

    await waitFor(() => {
      expect(getEventHeatmap).toHaveBeenLastCalledWith(168);
    });
    expect(
      await screen.findByText("Nincs esemény a kiválasztott időszakban."),
    ).toBeTruthy();
  });

  it("shows an empty state when no stations have events", async () => {
    vi.spyOn(analyticsApi, "getEventHeatmap").mockResolvedValue({
      stations: [
        {
          station_id: "1",
          lat: 47.5,
          lon: 19.05,
          empty_events: 0,
          full_events: 0,
        },
      ],
    });

    render(<EventHeatmapMap />);

    expect(
      await screen.findByText("Nincs esemény a kiválasztott időszakban."),
    ).toBeTruthy();
    expect(screen.getByText(/0 esemény 0 állomáson/)).toBeTruthy();
  });

  it("displays API errors", async () => {
    vi.spyOn(analyticsApi, "getEventHeatmap").mockRejectedValue(
      new Error("offline"),
    );

    render(<EventHeatmapMap />);

    expect(
      await screen.findByText("Nem sikerült betölteni az eseményeket: offline"),
    ).toBeTruthy();
  });
});
