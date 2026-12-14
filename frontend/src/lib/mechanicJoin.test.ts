import { describe, expect, it } from "vitest";
import { DEFAULT_SHOP, EXAMPLE_MILLS, distanceKm, millsInRange } from "./mechanicJoin";

describe("mechanic sign-up preview: service radius", () => {
  it("measures distance in km", () => {
    expect(distanceKm(DEFAULT_SHOP, DEFAULT_SHOP)).toBe(0);
    // Mysuru to Bengaluru is about 128 km in a straight line
    expect(distanceKm(DEFAULT_SHOP, { lat: 12.9716, lng: 77.5946 })).toBeGreaterThan(120);
    expect(distanceKm(DEFAULT_SHOP, { lat: 12.9716, lng: 77.5946 })).toBeLessThan(136);
  });

  it("a bigger radius reaches more mills, nearest first", () => {
    const near = millsInRange(DEFAULT_SHOP, 10, EXAMPLE_MILLS);
    const far = millsInRange(DEFAULT_SHOP, 30, EXAMPLE_MILLS);
    expect(near.map((m) => m.name)).toEqual(["Mill 1", "Mill 2", "Mill 3", "Mill 4", "Mill 5"]);
    expect(far).toHaveLength(EXAMPLE_MILLS.length);
    expect(far.map((m) => m.km)).toEqual([...far.map((m) => m.km)].sort((a, b) => a - b));
    expect(millsInRange(DEFAULT_SHOP, 2, EXAMPLE_MILLS)).toEqual([]);
  });
});
