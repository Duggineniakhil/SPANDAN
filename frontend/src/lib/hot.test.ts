import { afterEach, describe, expect, it, vi } from "vitest";
import { ownerStatus } from "../components/OwnerView";
import { api } from "./api";
import { BleSensor } from "./ble";
import { HotRule, isHot, medianTemp } from "./detector";
import { Gateway, type GatewayState } from "./gateway";
import { generateWindow } from "./signal";
import { MemoryReadingStore } from "./store";

afterEach(() => vi.restoreAllMocks());

describe("motor running hot (DS18B20 on the sensor box)", () => {
  it("is 15 °C over the learned normal, or 80 °C whatever normal was", () => {
    expect(isHot(54, 40)).toBe(false);
    expect(isHot(55, 40)).toBe(true);
    expect(isHot(80, undefined)).toBe(true);
    expect(isHot(79, undefined)).toBe(false); // no learned normal: only the absolute limit
  });

  it("warns after 3 hot readings in a row and clears after 3 cool ones", () => {
    const r = new HotRule(3);
    expect([56, 57].map((t) => r.update(t, 40))).toEqual([null, null]);
    expect(r.update(58, 40)).toBe("raised");
    expect(r.update(52, 40)).toBe(null); // under the hot line but not 5 °C under: still hot
    expect([48, 47].map((t) => r.update(t, 40))).toEqual([null, null]);
    expect(r.update(46, 40)).toBe("cleared");
  });

  it("learns normal as the median of the learning readings, if there are enough", () => {
    expect(medianTemp([40, 41, 39, 60, 40])).toBe(40);
    expect(medianTemp([40, 41])).toBeUndefined();
  });

  it("tells the owner in plain words, after vibration problems", () => {
    const hot = { phase: "monitoring", baselineProgress: 1, alertActive: false, hot: true, temperatureC: 61.4, online: true } as GatewayState;
    expect(ownerStatus(hot, null)).toMatchObject({ tone: "warn", title: "Your motor is running hot" });
    expect(ownerStatus(hot, null).detail).toContain("61 °C");
    expect(ownerStatus({ ...hot, alertActive: true }, null).title).toBe("Unusual vibration");
  });
});

describe("gateway with temperature", () => {
  it("learns the normal temperature, sends it with each reading and warns when the bearing heats up", async () => {
    vi.spyOn(api, "startBaseline").mockResolvedValue(undefined as never);
    vi.spyOn(api, "completeBaseline").mockResolvedValue(undefined as never);
    vi.spyOn(api, "uploadWindows").mockResolvedValue({ stored: 1, rediagnosed: false });
    vi.spyOn(api, "reportAnomaly").mockResolvedValue(undefined as never);
    const sent: { temperature_c?: number }[] = [];
    vi.spyOn(api, "uploadBatch").mockImplementation(async (_m, _d, rows) => { sent.push(...rows); return { accepted: rows.length, duplicates: 0, rejected: [] }; });
    const gw = new Gateway("m-hot", 2880, 1000, new MemoryReadingStore());
    await gw.startBaseline(false);
    gw.pause();
    for (let i = 0; i < 30; i++) await gw.ingest(generateWindow("none", 0, 2880), { temperatureC: 40 + (i % 3) * 0.5 });
    expect(gw.state.baseline?.tempC).toBe(40.5);
    for (const t of [58, 59, 60]) await gw.ingest(generateWindow("none", 0, 2880), { temperatureC: t });
    expect(gw.state).toMatchObject({ hot: true, temperatureC: 60 });
    expect(gw.state.health).toBeGreaterThan(90); // the hot warning never changes the health %
    expect(gw.state.log.some((l) => l.kind === "alert" && l.text.startsWith("Motor running hot: 60.0 °C, 20 °C above normal"))).toBe(true);
    await vi.waitFor(async () => { await gw.sync(); expect(sent.some((r) => r.temperature_c === 60)).toBe(true); });
    gw.dispose();
  });

  it("tells the paired sensor box what to show", async () => {
    vi.spyOn(api, "startBaseline").mockResolvedValue(undefined as never);
    const sendState = vi.fn(async () => {});
    vi.spyOn(BleSensor, "pair").mockResolvedValue(
      { name: "SPANDAN-1A2B", disconnect() {}, setPeriod: async () => {}, sendState, temperatureC: 41 } as unknown as BleSensor);
    const gw = new Gateway("m-box", 2880, 1000, new MemoryReadingStore());
    await gw.connectBluetooth();
    await gw.startBaseline();
    gw.pause();
    await gw.ingest(generateWindow("none", 0, 2880), { temperatureC: 41 });
    expect(sendState).toHaveBeenLastCalledWith("learning", 3); // 1 of 30 readings learned: the box shows 3%
    gw.dispose();
  });

  it("a switched-off motor is not learned from or compared, and the box shows Motor off with the last health", async () => {
    vi.spyOn(api, "startBaseline").mockResolvedValue(undefined as never);
    vi.spyOn(api, "completeBaseline").mockResolvedValue(undefined as never);
    const sendState = vi.fn(async () => {});
    vi.spyOn(BleSensor, "pair").mockResolvedValue(
      { name: "SPANDAN-1A2B", disconnect() {}, setPeriod: async () => {}, sendState, temperatureC: null, boxInfo: { fw: "0.2.1", chipFault: false, canUpdate: false } } as unknown as BleSensor);
    const gw = new Gateway("m-off", 2880, 1000, new MemoryReadingStore());
    await gw.connectBluetooth();
    await gw.startBaseline();
    gw.pause();
    const n = 6400;
    const still = { x: new Float64Array(n), y: Float64Array.from({ length: n }, (_, i) => 0.01 * Math.sin(i * 7.1)), z: new Float64Array(n), fs: 3200, rpm: 2880 };
    await gw.ingest(still);
    expect(gw.state).toMatchObject({ phase: "baseline", motorOff: true, baselineProgress: 0 }); // not learned from
    for (let i = 0; i < 30; i++) await gw.ingest(generateWindow("none", 0, 2880));
    await vi.waitFor(() => expect(gw.state.phase).toBe("monitoring"));
    const health = gw.state.health;
    for (let i = 0; i < 4; i++) await gw.ingest(still);
    expect(gw.state).toMatchObject({ motorOff: true, alertActive: false, health }); // no false alarm, health holds
    expect(gw.state.offSince).not.toBeNull();
    expect(sendState).toHaveBeenLastCalledWith("off", health);
    await gw.ingest(generateWindow("none", 0, 2880));
    expect(gw.state.motorOff).toBe(false);
    gw.dispose();
  });
});
