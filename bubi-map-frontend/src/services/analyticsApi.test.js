import { afterEach, describe, expect, it, vi } from "vitest";
import { analyticsApi, clearAnalyticsCache } from "./analyticsApi";

afterEach(() => {
  vi.unstubAllGlobals();
  clearAnalyticsCache();
});

describe("analyticsApi.getStationHistory", () => {
  it("returns the history payload from the station endpoint", async () => {
    const history = [{ timestamp: 1, bikes: 2, docks: 3 }];
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ station_id: "42", history }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(analyticsApi.getStationHistory(42)).resolves.toEqual(history);

    expect(fetchMock).toHaveBeenCalledWith("/api/stations/42/history");
  });

  it("asks for a longer window when hours are given", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ station_id: "42", history: [] }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await analyticsApi.getStationHistory(42, 168);

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/stations/42/history?hours=168",
    );
  });

  it("rejects unsuccessful history requests with the HTTP status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        statusText: "Service Unavailable",
      }),
    );

    await expect(analyticsApi.getStationHistory(42)).rejects.toThrow(
      "API request failed: 503 Service Unavailable",
    );
  });
});

describe("response cache", () => {
  function stubJson(body) {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => body,
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("reuses a loaded response instead of fetching it again", async () => {
    const fetchMock = stubJson({ station_id: "42", history: [] });

    await analyticsApi.getStationHistory(42);
    await analyticsApi.getStationHistory(42);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("shares a request that is still in flight", async () => {
    const fetchMock = stubJson({ station_id: "42", history: [] });

    await Promise.all([
      analyticsApi.getStationHistory(42),
      analyticsApi.getStationHistory(42),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("fetches different requests separately", async () => {
    const fetchMock = stubJson({ station_id: "42", history: [] });

    await analyticsApi.getStationHistory(42);
    await analyticsApi.getStationHistory(42, 168);

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("retries a request that failed", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status: 503, statusText: "Down" })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ station_id: "42", history: [] }),
      });
    vi.stubGlobal("fetch", fetchMock);

    await expect(analyticsApi.getStationHistory(42)).rejects.toThrow();
    await expect(analyticsApi.getStationHistory(42)).resolves.toEqual([]);

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
