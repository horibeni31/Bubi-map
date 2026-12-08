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
