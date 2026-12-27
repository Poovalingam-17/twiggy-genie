import { describe, expect, it } from "vitest";
import {
  estimateDeliveryEtaMinutes,
  getDefaultCoordsForCity,
  haversineDistanceKm,
  normalizeCityName,
} from "@/domain/geo";

describe("geo: distance, city lookup, and ETA", () => {
  it("normalizes known city names case-insensitively", () => {
    expect(normalizeCityName("  bengaluru ")).toBe("Bengaluru");
    expect(normalizeCityName("MUMBAI")).toBe("Mumbai");
    expect(normalizeCityName("Atlantis")).toBeNull();
  });

  it("throws UNKNOWN_CITY for unsupported cities", () => {
    expect(() => getDefaultCoordsForCity("Gotham")).toThrow(/Unsupported city/);
  });

  it("computes ~0 km for identical coordinates and realistic distance across Bengaluru", () => {
    expect(haversineDistanceKm({ lat: 12.97, lng: 77.59 }, { lat: 12.97, lng: 77.59 })).toBe(0);
    const dist = haversineDistanceKm({ lat: 12.9716, lng: 77.5946 }, { lat: 13.04221, lng: 77.61355 });
    expect(dist).toBeGreaterThan(7);
    expect(dist).toBeLessThan(9);
  });

  it("increases ETA with prep time and distance", () => {
    const near = estimateDeliveryEtaMinutes(
      10,
      { lat: 12.9716, lng: 77.5946 },
      { lat: 12.9716, lng: 77.5946 },
    );
    const far = estimateDeliveryEtaMinutes(
      20,
      { lat: 13.04221, lng: 77.61355 },
      { lat: 12.9716, lng: 77.5946 },
    );
    expect(near.eta_minutes).toBe(15); // 10 prep + 5 min minimum travel
    expect(far.eta_minutes).toBeGreaterThan(near.eta_minutes);
    expect(far.eta_minutes).toBe(20 + far.travel_minutes);
  });
});
