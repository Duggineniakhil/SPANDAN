import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "./api";
import { BleSensor } from "./ble";
import { BASELINE_WINDOWS, Gateway } from "./gateway";
import { generateWindow } from "./signal";
import { MemoryReadingStore } from "./store";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

/** A phone's localStorage that survives "reloads" inside one test. */
function storage() {
  const mem = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k),
  });
  return mem;
}

function mockApi() {
  return {
    start: vi.spyOn(api, "startBaseline").mockResolvedValue(undefined as never),
    complete: vi.spyOn(api, "completeBaseline").mockResolvedValue(undefined as never),
    report: vi.spyOn(api, "reportAnomaly").mockResolvedValue({ status: "open" } as never),
    windows: vi.spyOn(api, "uploadWindows").mockResolvedValue({ stored: 1, rediagnosed: false }),
    batch: vi.spyOn(api, "uploadBatch").mockImplementation(async (_m, _d, rows) => ({ accepted: rows.length, duplicates: 0, rejected: [] })),
  };
}
const make = (id: string, main = true) => new Gateway(id, 2880, 1000, new MemoryReadingStore(), main);
/** Feed a full set of healthy readings (the timer is paused first so nothing else is made up). */
async function learn(gw: Gateway) {
  gw.pause();
  for (let i = 0; i < BASELINE_WINDOWS; i++) await gw.ingest(generateWindow("none", 0, 2880));
}

describe("no sensor until the user picks one", () => {
  it("starts with no source and makes up no readings", async () => {
    storage(); const a = mockApi();
    const gw = make("m-none");
    await gw.init("monitoring");
    gw.start();
    await (gw as unknown as { tick(): Promise<void> }).tick();
    expect(gw.state).toMatchObject({ source: "none", phase: "idle", windowCount: 0 });
    expect(a.start).not.toHaveBeenCalled();
    gw.dispose();
  });

  it("the demo runs only after it is chosen, and is remembered", async () => {
    const mem = storage(); mockApi();
    const gw = make("m-demo");
    await gw.useSimulator();
    expect(gw.state.source).toBe("simulated");
    expect(mem.get("spandan.source.m-demo")).toBe("simulated");
    await learn(gw);
    gw.dispose();
  });

  it("after a reload the demo carries on with its saved normal and does not learn again", async () => {
    storage(); const a = mockApi();
    const first = make("m-demo2");
    await first.useSimulator();
    await learn(first);
    expect(first.state.phase).toBe("monitoring");
    first.dispose();
    a.start.mockClear();

    const again = make("m-demo2");
    await again.init("monitoring");
    again.pause();
    expect(again.state).toMatchObject({ source: "simulated", phase: "monitoring" });
    expect(again.state.baseline).not.toBeNull();
    expect(a.start).not.toHaveBeenCalled();
    again.dispose();
  });

  it("reset forgets the learned normal and unsent readings but keeps the sensor connected", async () => {
    const mem = storage(); mockApi();
    let gone = false;
    const box = { name: "SPANDAN-1A2B", id: "dev-1", testBoard: false, disconnect() { gone = true; }, setPeriod: async () => {}, sendState: async () => {}, temperatureC: null };
    vi.spyOn(BleSensor, "pair").mockResolvedValue(box as unknown as BleSensor);
    const gw = make("m-reset");
    await gw.connectBluetooth();
    await gw.startBaseline();
    await learn(gw);
    expect(mem.has("spandan.baseline.bluetooth.m-reset")).toBe(true);
    await gw.resetLocal();
    expect(gw.state).toMatchObject({ phase: "idle", baseline: null, health: null, queued: 0, source: "bluetooth" });
    expect(mem.get("spandan.baseline.bluetooth.m-reset") ?? null).toBeNull();
    expect(gone).toBe(false); // the box is not let go
    gw.dispose();
  });

  it("the learned normal is sent to the server and a phone without it gets it back instead of learning", async () => {
    const mem = storage(); const a = mockApi();
    const box = { name: "SPANDAN-1A2B", id: "dev-1", testBoard: false, disconnect() {}, setPeriod: async () => {}, sendState: async () => {}, temperatureC: null };
    vi.spyOn(BleSensor, "pair").mockResolvedValue(box as unknown as BleSensor);
    const first = make("m-srv");
    await first.connectBluetooth();
    await first.startBaseline();
    await learn(first);
    await vi.waitFor(() => expect(a.complete).toHaveBeenCalled());
    const saved = a.complete.mock.calls[0][3]!;
    expect(saved.source).toBe("bluetooth");
    first.dispose();

    mem.clear(); // Chrome data cleared, or a new phone
    vi.spyOn(api, "machineBaseline").mockResolvedValue({ baseline_model: saved, anomaly_threshold: 1, baseline_done_at: null });
    a.start.mockClear();
    const fresh = make("m-srv");
    await fresh.connectBluetooth();
    fresh.pause();
    expect(fresh.state.phase).toBe("monitoring"); // watching at once with the server's copy
    expect(a.start).not.toHaveBeenCalled();
    fresh.dispose();
  });

  it("a remembered Bluetooth box is reconnected by itself; otherwise a Reconnect button is needed", async () => {
    storage(); const a = mockApi();
    const box = { name: "SPANDAN-1A2B", id: "dev-1", testBoard: false, disconnect() {}, setPeriod: async () => {}, sendState: async () => {}, temperatureC: null };
    vi.spyOn(BleSensor, "pair").mockResolvedValue(box as unknown as BleSensor);
    const first = make("m-ble-re");
    await first.connectBluetooth();
    await first.startBaseline();
    await learn(first);
    first.dispose();
    a.start.mockClear();

    const restore = vi.spyOn(BleSensor, "restore").mockResolvedValue(box as unknown as BleSensor);
    const back = make("m-ble-re");
    await back.init("monitoring");
    back.pause();
    expect(restore).toHaveBeenCalledWith(2880, expect.anything(), "dev-1");
    expect(back.state).toMatchObject({ source: "bluetooth", phase: "monitoring", sensorName: "SPANDAN-1A2B", needsReconnect: false });
    expect(a.start).not.toHaveBeenCalled(); // a reload never relearns
    back.dispose();

    restore.mockResolvedValue(null); // browser has no getDevices
    const tap = make("m-ble-re");
    await tap.init("monitoring");
    tap.pause();
    expect(tap.state).toMatchObject({ phase: "monitoring", needsReconnect: true });
    expect(a.start).not.toHaveBeenCalled();
    tap.dispose();
  });

  it("a repaired machine (server asks for a new baseline) is learned again by the main phone", async () => {
    storage(); const a = mockApi();
    const box = { name: "SPANDAN-1A2B", id: "dev-1", testBoard: false, disconnect() {}, setPeriod: async () => {}, sendState: async () => {} };
    vi.spyOn(BleSensor, "pair").mockResolvedValue(box as unknown as BleSensor);
    const first = make("m-fixed");
    await first.connectBluetooth();
    await learn(first);
    first.dispose();
    vi.spyOn(BleSensor, "restore").mockResolvedValue(box as unknown as BleSensor);
    const back = make("m-fixed");
    await back.init("baseline");
    back.pause();
    expect(back.state).toMatchObject({ phase: "baseline", baseline: null });
    expect(a.start).toHaveBeenCalled();
    back.dispose();
  });
});

describe("member phones never start or finish learning", () => {
  it("with no baseline they just watch", async () => {
    storage(); const a = mockApi();
    const gw = make("m-member", false);
    await gw.useSimulator();
    gw.pause();
    expect(gw.state).toMatchObject({ phase: "idle", baseline: null, main: false });
    await gw.startBaseline();
    expect(gw.state.phase).toBe("idle");
    expect(a.start).not.toHaveBeenCalled();
    expect(a.complete).not.toHaveBeenCalled();
    gw.dispose();
  });

  it("when the server goes back to 'baseline' (a repair) they do not relearn", async () => {
    storage(); const a = mockApi();
    vi.spyOn(api, "machineHealth").mockResolvedValue({ state: "baseline" } as never);
    const gw = make("m-member2", false);
    // a member with a normal of its own: make one as main, then reopen as member
    const main = make("m-member2");
    await main.useSimulator();
    await learn(main);
    main.dispose();
    a.start.mockClear();
    await gw.init("monitoring");
    gw.pause();
    expect(gw.state.phase).toBe("monitoring");
    await gw.sync();
    await gw.sync();
    (gw as unknown as { lastStateCheck: number }).lastStateCheck = 0;
    await (gw as unknown as { checkRepaired(): Promise<void> }).checkRepaired();
    expect(gw.state.phase).toBe("idle");
    expect(a.start).not.toHaveBeenCalled();
    gw.dispose();
  });
});

describe("finishing the baseline", () => {
  it("is kept and retried until the server accepts it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const mem = storage(); const a = mockApi();
    a.complete.mockRejectedValueOnce(new ApiError(0, "Server not reachable")).mockResolvedValue(undefined as never);
    const gw = make("m-retry");
    await gw.useSimulator();
    await learn(gw);
    expect(a.complete).toHaveBeenCalledTimes(1);
    expect(mem.has("spandan.pendingBaseline.m-retry")).toBe(true); // survives a reload too
    await vi.advanceTimersByTimeAsync(5_000);
    expect(a.complete).toHaveBeenCalledTimes(2);
    expect(mem.has("spandan.pendingBaseline.m-retry")).toBe(false);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(a.complete).toHaveBeenCalledTimes(2); // done: no more tries
    gw.dispose();
  });

  it("is retried when the network comes back, and after a reload", async () => {
    const mem = storage(); const a = mockApi();
    a.complete.mockRejectedValue(new ApiError(0, "Server not reachable"));
    const gw = make("m-retry2");
    await gw.useSimulator();
    await learn(gw);
    gw.dispose();
    expect(mem.has("spandan.pendingBaseline.m-retry2")).toBe(true);

    a.complete.mockReset().mockResolvedValue(undefined as never);
    a.start.mockClear();
    const again = make("m-retry2");
    await again.init("baseline");
    await vi.waitFor(() => expect(a.complete).toHaveBeenCalledTimes(1));
    expect(again.state.phase).toBe("monitoring"); // not relearned: the finished baseline is just sent
    expect(a.start).not.toHaveBeenCalled();
    again.dispose();
  });
});

describe("alert reports", () => {
  it("a queued report is dropped when learning starts again (repair)", async () => {
    storage(); mockApi();
    const gw = make("m-stale");
    (gw as unknown as { pendingReport: unknown }).pendingReport = { startedAt: "t", peak: 9, windows: [] };
    await gw.startBaseline();
    expect((gw as unknown as { pendingReport: unknown }).pendingReport).toBeNull();
    gw.dispose();
  });

  it("is never sent twice at the same time", async () => {
    storage(); const a = mockApi();
    let release = () => {};
    a.report.mockImplementation(() => new Promise((r) => { release = () => r({ status: "open" } as never); }));
    const gw = make("m-once");
    (gw as unknown as { pendingReport: unknown }).pendingReport = { startedAt: "t", peak: 9, windows: [] };
    const send = () => (gw as unknown as { reportAlert(): Promise<void> }).reportAlert();
    const one = send();
    const two = send();
    await vi.waitFor(() => expect(a.report).toHaveBeenCalled());
    release();
    await Promise.all([one, two]);
    expect(a.report).toHaveBeenCalledTimes(1);
    gw.dispose();
  });

  it("is retried after a failure", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    storage(); const a = mockApi();
    a.report.mockRejectedValueOnce(new ApiError(0, "down")).mockResolvedValue({ status: "open" } as never);
    const gw = make("m-retry-report");
    (gw as unknown as { pendingReport: unknown }).pendingReport = { startedAt: "t", peak: 9, windows: [] };
    await (gw as unknown as { reportAlert(): Promise<void> }).reportAlert();
    expect(a.report).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(a.report).toHaveBeenCalledTimes(2);
    gw.dispose();
  });
});

describe("one tab, and the screen stays on", () => {
  it("a second tab of the same machine does not run the gateway", async () => {
    storage(); const a = mockApi();
    const held = new Set<string>();
    vi.stubGlobal("navigator", {
      onLine: true,
      locks: { request: async (name: string, _o: unknown, cb: (l: unknown) => unknown) => {
        if (held.has(name)) return cb(null);
        held.add(name);
        return cb({ name });
      } },
    });
    const one = make("m-tab");
    await one.init("monitoring");
    const two = make("m-tab");
    await two.init("monitoring");
    expect(one.state.otherTab).toBe(false);
    expect(two.state.otherTab).toBe(true);
    await two.useSimulator();
    expect(two.state.source).toBe("none");
    expect(a.start).not.toHaveBeenCalled();
    one.dispose(); two.dispose();
  });

  it("holds a screen wake lock while a real sensor runs, and lets go on pause", async () => {
    storage(); mockApi();
    const release = vi.fn(async () => {});
    const request = vi.fn(async () => ({ release, addEventListener() {} }));
    vi.stubGlobal("navigator", { onLine: true, wakeLock: { request } });
    vi.spyOn(BleSensor, "pair").mockResolvedValue({ name: "SPANDAN-1A2B", id: "d", testBoard: false, disconnect() {}, setPeriod: async () => {}, setSending: async () => {}, sendState: async () => {} } as unknown as BleSensor);
    const gw = make("m-wake");
    await gw.connectBluetooth();
    await vi.waitFor(() => expect(request).toHaveBeenCalledWith("screen"));
    gw.stopReadings();
    await vi.waitFor(() => expect(release).toHaveBeenCalled());
    gw.dispose();
  });
});

describe("Pause survives a Bluetooth reconnect", () => {
  it("a paused box is not started again when the link comes back", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const writes: string[] = [];
    const chr = {
      value: undefined, addEventListener() {}, startNotifications: async () => chr,
      writeValue: async (d: BufferSource) => { writes.push(new TextDecoder().decode(d)); },
      readValue: async () => new DataView(new TextEncoder().encode('{"sensor":"real"}').buffer),
    };
    const server = { getPrimaryService: async () => ({ getCharacteristic: async () => chr }) };
    const device = Object.assign(new EventTarget(), { name: "SPANDAN-1", id: "d1", gatt: { connected: true, connect: async () => server, disconnect() {} } });
    vi.stubGlobal("navigator", { bluetooth: { requestDevice: async () => device } });

    const s = await BleSensor.pair(2880, { onWindow() {}, onDropped() {}, onConnection() {} });
    expect(writes[0]).toBe("START");
    await s.setSending(false);
    writes.length = 0;
    device.dispatchEvent(new Event("gattserverdisconnected"));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(writes).toContain("STOP");
    expect(writes).not.toContain("START");

    await s.setSending(true);
    writes.length = 0;
    device.dispatchEvent(new Event("gattserverdisconnected"));
    await vi.advanceTimersByTimeAsync(4_000);
    expect(writes[0]).toBe("START");
    s.disconnect();
  });
});
