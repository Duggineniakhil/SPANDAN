import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { BleSensor, G_PER_COUNT, WindowAssembler, crc32, encodeWindow, type SensorEvents } from "./ble";
import { BASELINE_WINDOWS, Gateway, LEARN_PERIOD_S, MONITOR_PERIOD_S, inputText } from "./gateway";
import { generateWindow, makeRng } from "./signal";
import { MemoryReadingStore } from "./store";

afterEach(() => vi.restoreAllMocks());

/** Skip learning: tests that only care about monitoring. */
const monitoring = (gw: Gateway) => (gw as unknown as { set(p: { phase: "monitoring" }): void }).set({ phase: "monitoring" });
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
      return { name: "SPANDAN-1A2B", disconnect() {}, setPeriod, sendState: async () => {} } as unknown as BleSensor;
    });

    const gw = new Gateway("m-ble", 2880, 1000, new MemoryReadingStore());
    await gw.connectBluetooth();
    gw.pause();
    expect(gw.state.phase).toBe("idle"); // connecting never starts learning: the owner taps "Start learning"
    await gw.startBaseline();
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

  it("Pause stops the Bluetooth sensor and nothing is learned until Resume", async () => {
    vi.spyOn(api, "startBaseline").mockResolvedValue(undefined as never);
    const setSending = vi.fn(async (_on: boolean) => {});
    vi.spyOn(BleSensor, "pair").mockResolvedValue({ name: "SPANDAN-1A2B", disconnect() {}, setPeriod: async () => {}, setSending, sendState: async () => {} } as unknown as BleSensor);
    const gw = new Gateway("m-hold", 2880, 1000, new MemoryReadingStore());
    await gw.connectBluetooth();
    gw.stopReadings();
    expect(setSending).toHaveBeenLastCalledWith(false); // STOP sent to the node
    await gw.ingest(sample()); // a reading that was already on its way
    expect(gw.state.windowCount).toBe(0);
    expect(gw.state.running).toBe(false);
    gw.resumeReadings();
    expect(setSending).toHaveBeenLastCalledWith(true);
    gw.pause();
    await gw.ingest(sample());
    expect(gw.state.windowCount).toBe(1);
    gw.dispose();
  });

  it("the Readings counter starts again at 0 when a sensor is paired", async () => {
    vi.spyOn(api, "startBaseline").mockResolvedValue(undefined as never);
    vi.spyOn(BleSensor, "pair").mockResolvedValue({ name: "SPANDAN-1A2B", disconnect() {}, setPeriod: async () => {}, sendState: async () => {} } as unknown as BleSensor);
    const gw = new Gateway("m-count", 2880, 1000, new MemoryReadingStore());
    gw.pause();
    for (let i = 0; i < 5; i++) await gw.ingest(sample()); // simulator readings before pairing
    expect(gw.state.windowCount).toBe(5);
    await gw.connectBluetooth();
    gw.pause();
    expect(gw.state.windowCount).toBe(0);
    gw.dispose();
  });

  it("after a reload the simulator does not inherit the sensor's normal (no false alarm)", async () => {
    const mem = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) });
    vi.spyOn(api, "startBaseline").mockResolvedValue(undefined as never);
    vi.spyOn(api, "completeBaseline").mockResolvedValue(undefined as never);
    vi.spyOn(api, "uploadWindows").mockResolvedValue({ stored: 1, rediagnosed: false });
    vi.spyOn(api, "uploadBatch").mockImplementation(async (_m, _d, rows) => ({ accepted: rows.length, duplicates: 0, rejected: [] }));
    let events: SensorEvents | null = null;
    vi.spyOn(BleSensor, "pair").mockImplementation(async (_rpm, ev) => {
      events = ev;
      return { name: "SPANDAN-1A2B", testBoard: false, disconnect() {}, setPeriod: async () => {}, sendState: async () => {} } as unknown as BleSensor;
    });
    const gw = new Gateway("m-reload", 2880, 1000, new MemoryReadingStore());
    await gw.connectBluetooth();
    await gw.startBaseline();
    gw.pause();
    const rng = makeRng(5);
    for (let i = 0; i < BASELINE_WINDOWS; i++) {
      events!.onWindow(generateWindow("none", 0, 2880, rng), i);
      await new Promise((r) => setTimeout(r, 0));
    }
    await vi.waitFor(() => expect(gw.state.phase).toBe("monitoring"));
    gw.dispose();
    expect(mem.has("spandan.baseline.bluetooth.m-reload")).toBe(true);

    const reloaded = new Gateway("m-reload", 2880, 1000, new MemoryReadingStore()); // starts on the simulator
    expect(reloaded.state.baseline).toBeNull();
    reloaded.dispose();
    vi.unstubAllGlobals();
  });

  it("names the input and how often it reads in the page header", () => {
    const base = { testBoard: false, fault: "none" as const };
    expect(inputText({ ...base, source: "simulated", phase: "monitoring" }).source).toBe("simulated sensor");
    expect(inputText({ ...base, source: "bluetooth", phase: "baseline" })).toEqual({ source: "Bluetooth sensor", cadence: "1 reading every 15 s while learning" });
    expect(inputText({ ...base, source: "bluetooth", phase: "monitoring" }).cadence).toBe("1 reading/minute");
    expect(inputText({ source: "bluetooth", phase: "monitoring", testBoard: true, fault: "imbalance" }))
      .toEqual({ source: "Bluetooth test board", cadence: "1 reading every 15 s while a test fault is on" });
    expect(inputText({ ...base, source: "microphone", phase: "baseline" }).source).toBe("phone microphone");
  });

  it("sends injected faults to the test board; a real sensor keeps them in the app", async () => {
    vi.spyOn(api, "startBaseline").mockResolvedValue(undefined as never);
    const make = (testBoard: boolean) => {
      const board = { name: "SPANDAN-1A2B", testBoard, disconnect() {}, setPeriod: vi.fn(async () => {}), sendFault: vi.fn(async () => {}), sendState: vi.fn(async () => {}) };
      vi.spyOn(BleSensor, "pair").mockResolvedValueOnce(board as unknown as BleSensor);
      return board;
    };

    const test = make(true);
    const gw = new Gateway("m-ble-fault", 2880, 1000, new MemoryReadingStore());
    await gw.connectBluetooth();
    gw.pause();
    monitoring(gw);
    gw.injectFault("bearing_outer", true);
    expect(test.sendFault).toHaveBeenCalledWith("bearing_outer", 0.7);
    expect(test.setPeriod).toHaveBeenLastCalledWith(LEARN_PERIOD_S); // alert within a minute, not three
    expect(gw.state).toMatchObject({ testBoard: true, fault: "bearing_outer", progressive: false });
    gw.injectFault("none", false);
    expect(test.sendFault).toHaveBeenLastCalledWith("none", 0);
    expect(test.setPeriod).toHaveBeenLastCalledWith(MONITOR_PERIOD_S);
    gw.dispose();

    const real = make(false);
    const gw2 = new Gateway("m-ble-real", 2880, 1000, new MemoryReadingStore());
    await gw2.connectBluetooth();
    gw2.pause();
    monitoring(gw2);
    gw2.injectFault("imbalance", false);
    expect(real.sendFault).not.toHaveBeenCalled(); // a real box is never sent a fault: the app mixes it into its readings
    expect(gw2.state.fault).toBe("imbalance");
    gw2.injectFault("none", false);
    expect(gw2.state.fault).toBe("none");
    gw2.dispose();
  });
});
