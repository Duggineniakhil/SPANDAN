import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { BleSensor, G_PER_COUNT, WindowAssembler, crc32, encodeWindow, type SensorEvents } from "./ble";
import { BASELINE_WINDOWS, Gateway, LEARN_PERIOD_S, MONITOR_PERIOD_S, inputText } from "./gateway";
import { generateWindow, makeRng } from "./signal";
import { MemoryReadingStore } from "./store";

afterEach(() => vi.restoreAllMocks());

const sample = () => generateWindow("none", 0, 2880, makeRng(7));
const assemble = (chunks: DataView[]) => {
  const a = new WindowAssembler(2880);
  return chunks.map((c) => a.push(c)).filter(Boolean);
};

describe("Bluetooth window protocol (doc 03 §4)", () => {
  it("crc32 matches the standard check value", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });

  it("puts a window back together from its chunks, in g", () => {
    const w = sample();
    const out = assemble(encodeWindow(42, w));
    expect(out).toHaveLength(1);
    const r = out[0]!;
    expect(r.kind).toBe("window");
    if (r.kind !== "window") return;
    expect(r.windowId).toBe(42);
    expect(r.window.y.length).toBe(w.y.length);
    for (let i = 0; i < w.y.length; i += 97) expect(Math.abs(r.window.y[i] - w.y[i])).toBeLessThanOrEqual(G_PER_COUNT / 2 + 1e-9);
  });

  it("discards a window with a missing chunk instead of guessing", () => {
    const chunks = encodeWindow(1, sample());
    chunks.splice(5, 1);
    expect(assemble(chunks)).toEqual([{ kind: "dropped", windowId: 1, reason: "missing chunk 5" }]);
  });

  it("discards a window whose checksum is wrong", () => {
    const chunks = encodeWindow(1, sample());
    chunks[3].setInt16(8, chunks[3].getInt16(8, true) + 1, true); // one sample corrupted
    expect(assemble(chunks)).toEqual([{ kind: "dropped", windowId: 1, reason: "checksum mismatch" }]);
  });

  it("discards a window that never ended and keeps the next one", () => {
    const first = encodeWindow(1, sample()).slice(0, -1);
    const out = assemble([...first, ...encodeWindow(2, sample())]);
    expect(out.map((r) => [r!.kind, r!.windowId])).toEqual([["dropped", 1], ["window", 2]]);
  });
});

describe("gateway with the real sensor", () => {
  it("learns the machine's normal from Bluetooth windows and stops simulating", async () => {
    vi.spyOn(api, "startBaseline").mockResolvedValue(undefined as never);
    vi.spyOn(api, "completeBaseline").mockResolvedValue(undefined as never);
    vi.spyOn(api, "uploadWindows").mockResolvedValue({ stored: 1, rediagnosed: false });
    vi.spyOn(api, "uploadBatch").mockImplementation(async (_m, _d, rows) => ({ accepted: rows.length, duplicates: 0, rejected: [] }));
    let events: SensorEvents | null = null;
    const setPeriod = vi.fn(async (_s: number) => {});
    vi.spyOn(BleSensor, "pair").mockImplementation(async (_rpm, ev) => {
      events = ev;
      return { name: "SPANDAN-1A2B", disconnect() {}, setPeriod } as unknown as BleSensor;
    });

    const gw = new Gateway("m-ble", 2880, 1000, new MemoryReadingStore());
    await gw.connectBluetooth();
    gw.pause();
    expect(gw.state).toMatchObject({ source: "bluetooth", sensorName: "SPANDAN-1A2B", phase: "baseline" });
    expect(setPeriod).toHaveBeenLastCalledWith(LEARN_PERIOD_S); // learns from a reading every 15 s

    // the timer no longer makes up readings
    await (gw as unknown as { tick(): Promise<void> }).tick();
    expect(gw.state.windowCount).toBe(0);

    const rng = makeRng(3);
    for (let i = 0; i < BASELINE_WINDOWS; i++) {
      const a = new WindowAssembler(2880);
      let got = null;
      for (const c of encodeWindow(i, generateWindow("none", 0, 2880, rng))) got = a.push(c) ?? got;
      if (got?.kind === "window") events!.onWindow(got.window, i);
      await new Promise((r) => setTimeout(r, 0));
    }
    await vi.waitFor(() => expect(gw.state.phase).toBe("monitoring"));
    expect(gw.state.windowCount).toBe(BASELINE_WINDOWS);
    expect(setPeriod).toHaveBeenLastCalledWith(MONITOR_PERIOD_S); // then back to one a minute
    gw.dispose();
  });

  it("names the input and how often it reads in the page header", () => {
    expect(inputText({ source: "simulated", phase: "monitoring" }).source).toBe("simulated sensor");
    expect(inputText({ source: "bluetooth", phase: "baseline" })).toEqual({ source: "Bluetooth sensor", cadence: "1 reading every 15 s while learning" });
    expect(inputText({ source: "bluetooth", phase: "monitoring" }).cadence).toBe("1 reading/minute");
    expect(inputText({ source: "microphone", phase: "baseline" }).source).toBe("phone microphone");
  });
});
