import { describe, expect, it } from "vitest";
import { readingStatus } from "./ReadingClock";

describe("reading status between Bluetooth readings", () => {
  const t0 = 1_000_000;
  it("waits for the first reading", () => {
    expect(readingStatus(t0, null, 15)).toBe("Waiting for the first reading…");
  });
  it("counts down, then says it is recording, then receiving", () => {
    expect(readingStatus(t0 + 2_000, t0, 15)).toBe("Next reading in 13 s");
    expect(readingStatus(t0 + 8_000, t0, 15)).toContain("recording 10 s");
    expect(readingStatus(t0 + 16_000, t0, 15)).toBe("Receiving the reading from the sensor…");
  });
});
