import { afterEach, describe, expect, it, vi } from "vitest";
import { getStatus, stationApi } from "./stationApi";

afterEach(() => {
  vi.unstubAllGlobals();
});

function stubFetch(body, response = { ok: true }) {
  const fetchMock = vi.fn().mockResolvedValue({
    ...response,
    json: async () => body,
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function backendStation(overrides = {}) {
  return {
    station_id: "7535",
    name: "Ferenc tér",
    address: "Ferenc tér 1.",
    lat: 47.4857,
    lon: 19.0711,
    capacity: 20,
    num_bikes_available: 10,
    num_docks_available: 10,
    last_reported: "2026-12-08T21:00:00+00:00",
    feed_updated_at: "2026-12-08T21:00:30+00:00",
    ...overrides,
  };
}

describe("getStatus", () => {
  it.each([
    ["empty when there are no bikes", 0, 20, 20, "empty"],
    ["full when there are no free docks", 20, 0, 20, "full"],
    ["low when bikes are under 25% of capacity", 4, 16, 20, "low"],
    ["normal at exactly 25% of capacity", 5, 15, 20, "normal"],
    ["normal when bikes are well available", 12, 8, 20, "normal"],
  ])("is %s", (_, bikes, docks, capacity, expected) => {
    expect(getStatus(bikes, docks, capacity)).toBe(expected);
  });

  it("prefers empty over full when a station has neither bikes nor docks", () => {
    expect(getStatus(0, 0, 20)).toBe("empty");
  });

  it("is full rather than low when the docks are used up", () => {
    // 1 bike of 20 would be low, but no free dock is the more urgent state
    expect(getStatus(1, 0, 20)).toBe("full");
  });

  it.each([0, null, undefined])(
    "never reports low without a usable capacity (%s)",
    (capacity) => {
      expect(getStatus(1, 5, capacity)).toBe("normal");
    },
  );
});

describe("stationApi.getStations", () => {
  it("requests the station list and maps it to the UI shape", async () => {
    const fetchMock = stubFetch({ stations: [backendStation()] });

    const stations = await stationApi.getStations();

    expect(fetchMock).toHaveBeenCalledWith("/api/stations", undefined);
    expect(stations).toEqual([
      {
        id: 7535,
        name: "Ferenc tér",
        address: "Ferenc tér 1.",
        position: [47.4857, 19.0711],
        bikes: 10,
        docks: 10,
        capacity: 20,
        status: "normal",
        lastReported: "2026-12-08T21:00:00+00:00",
        feedUpdatedAt: "2026-12-08T21:00:30+00:00",
      },
    ]);
  });

  it("derives each station's status from its bike and dock counts", async () => {
    stubFetch({
      stations: [
        backendStation({
          station_id: "1",
          num_bikes_available: 0,
          num_docks_available: 20,
        }),
        backendStation({
          station_id: "2",
          num_bikes_available: 20,
          num_docks_available: 0,
        }),
        backendStation({
          station_id: "3",
          num_bikes_available: 3,
          num_docks_available: 17,
        }),
        backendStation({
          station_id: "4",
          num_bikes_available: 10,
          num_docks_available: 10,
        }),
      ],
    });

    const stations = await stationApi.getStations();

    expect(stations.map(({ id, status }) => [id, status])).toEqual([
      [1, "empty"],
      [2, "full"],
      [3, "low"],
      [4, "normal"],
    ]);
  });

  it("treats a station without any status snapshot as empty", async () => {
    stubFetch({
      stations: [
        backendStation({
          num_bikes_available: null,
          num_docks_available: null,
        }),
      ],
    });

    const [station] = await stationApi.getStations();

    expect(station).toMatchObject({ bikes: 0, docks: 0, status: "empty" });
  });

  it("falls back to bikes plus docks when the capacity is unknown", async () => {
    stubFetch({
      stations: [
        backendStation({
          capacity: null,
          num_bikes_available: 2,
          num_docks_available: 10,
        }),
      ],
    });

    const [station] = await stationApi.getStations();

    // 2 of 12 is under 25%
    expect(station).toMatchObject({ capacity: 12, status: "low" });
  });

  it("rejects unsuccessful requests with the HTTP status", async () => {
    stubFetch(null, {
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
    });

    await expect(stationApi.getStations()).rejects.toThrow(
      "API request failed: 500 Internal Server Error",
    );
  });
});

describe("stationApi.getStation", () => {
  it("requests a single station and computes its status", async () => {
    const fetchMock = stubFetch(
      backendStation({ num_bikes_available: 0, num_docks_available: 20 }),
    );

    const station = await stationApi.getStation(7535);

    expect(fetchMock).toHaveBeenCalledWith("/api/station/7535", undefined);
    expect(station).toMatchObject({ id: 7535, bikes: 0, status: "empty" });
  });

  it("rejects when the station does not exist", async () => {
    stubFetch(null, { ok: false, status: 404, statusText: "Not Found" });

    await expect(stationApi.getStation(1)).rejects.toThrow(
      "API request failed: 404 Not Found",
    );
  });
});
