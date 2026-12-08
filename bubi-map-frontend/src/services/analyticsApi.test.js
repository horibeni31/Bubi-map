import { afterEach, describe, expect, it, vi } from "vitest";
import { analyticsApi } from "./analyticsApi";

afterEach(() => {
  vi.unstubAllGlobals();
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

describe("analyticsApi.getRebalancingReport", () => {
  it("asks for only the most urgent stations of one action", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ stations: [], complete: false }),
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await analyticsApi.getRebalancingReport(30, 0.5, {
      limit: 20,
      action: "remove",
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/analytics/rebalancing?days=30&min_share=0.5&limit=20&action=remove",
    );
    expect(result).toEqual({ stations: [], complete: false });
  });

  it("treats a response without the complete flag as the full list", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ stations: [] }),
      }),
    );

    await expect(analyticsApi.getRebalancingReport()).resolves.toEqual({
      stations: [],
      complete: true,
    });
  });
});
