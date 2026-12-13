// The ESP32 firmware and the app agree on the Bluetooth format, byte for byte: the fixture is written by the
// firmware's own framing code (firmware/include/frame.h, via firmware/test/host/frame_test.cpp) and decoded here
// with the app's decoder. Regenerate it after changing frame.h (see firmware/README.md).
import { describe, expect, it } from "vitest";
import { G_PER_COUNT, WindowAssembler } from "./ble";
import fixture from "./fixtures/esp32-window.hex?raw";

const chunks = fixture
  .split("\n").filter((l) => l && !l.startsWith("#"))
  .map((hex) => new DataView(Uint8Array.from(hex.match(/../g)!, (b) => parseInt(b, 16)).buffer));

// same as ty() in frame_test.cpp (std::lround rounds halves away from zero)
const ty = (i: number) => { const v = 1000 * Math.sin((2 * Math.PI * 48 * i) / 3200); return Math.sign(v) * Math.round(Math.abs(v)) + 0; }; // + 0: no -0

describe("firmware → app", () => {
  it("decodes a window framed by the ESP32 firmware", () => {
    const a = new WindowAssembler(2880);
    const out = chunks.map((c) => a.push(c)).filter(Boolean);
    expect(out).toHaveLength(1);
    const r = out[0]!;
    expect(r.kind).toBe("window");
    if (r.kind !== "window") return;
    expect(r.windowId).toBe(42);
    expect(r.window.y.length).toBe(640);
    for (let i = 0; i < 640; i++) {
      expect(Math.round(r.window.x[i] / G_PER_COUNT)).toBe(i);
      expect(Math.round(r.window.y[i] / G_PER_COUNT) + 0).toBe(ty(i));
      expect(Math.round(r.window.z[i] / G_PER_COUNT) + 0).toBe(-i + 0);
    }
  });

  it("drops the firmware's window if one chunk is lost on the radio", () => {
    const a = new WindowAssembler(2880);
    const out = chunks.filter((_, i) => i !== 10).map((c) => a.push(c)).filter(Boolean);
    expect(out[0]).toMatchObject({ kind: "dropped", windowId: 42 });
  });
});
