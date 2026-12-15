import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, type Machine } from "./api";
import { versionAtLeast } from "./ble";
import { BASELINE_WINDOWS, Gateway, OLD_FW_NOTICE } from "./gateway";
import { pickView } from "./machine";
import { generateWindow } from "./signal";
import { MemoryReadingStore } from "./store";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function storage() {
  const mem = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k),
  });
}
const quiet = () => {
  vi.spyOn(api, "startBaseline").mockResolvedValue(undefined as never);
  vi.spyOn(api, "completeBaseline").mockResolvedValue(undefined as never);
  vi.spyOn(api, "uploadWindows").mockResolvedValue({ stored: 1, rediagnosed: false });
};
const make = (id: string) => new Gateway(id, 2880, 1000, new MemoryReadingStore(), true);
const ingest = async (gw: Gateway, n: number) => { for (let i = 0; i < n; i++) await gw.ingest(generateWindow("none", 0, 2880)); };

describe("versionAtLeast", () => {
  it("compares part by part", () => {
    expect(versionAtLeast("0.2.1", "0.2.1")).toBe(true);
    expect(versionAtLeast("0.2.10", "0.2.1")).toBe(true);
    expect(versionAtLeast("0.3", "0.2.1")).toBe(true);
    expect(versionAtLeast("0.2.0", "0.2.1")).toBe(false);
    expect(versionAtLeast("0.1.9", "0.2.1")).toBe(false);
    expect(versionAtLeast(null, "0.2.1")).toBe(false);
  });
});

describe("pickView", () => {
  it("owners land on the owner view and remember their tab; support keeps technical", () => {
    expect(pickView("owner", null, false, null)).toBe("owner");
    expect(pickView("owner", null, false, "technical")).toBe("tech");
    expect(pickView("owner", "technical", false, null)).toBe("tech");
    expect(pickView("admin", null, false, null)).toBe("tech");
    expect(pickView("admin", "owner", false, null)).toBe("owner");
    expect(pickView("admin", null, true, null)).toBe("owner"); // the approve link
  });
});

describe("old sensor box firmware", () => {
  it("gets 'ok' instead of 'off' and the owner is told to update", () => {
    storage(); const gw = make("m-fw");
    const sendState = vi.fn(async (_s: string, _h: number | null) => {});
    const g = gw as unknown as { ble: unknown; set(p: object): void; tellBox(): void };
    g.ble = { sendState, disconnect() {} };
    g.set({ source: "bluetooth", motorOff: true, sensorFw: "0.2.0" });
    g.tellBox();
    expect(sendState.mock.calls[0][0]).toBe("ok");
    expect(gw.state.notice).toBe(OLD_FW_NOTICE);
    g.set({ sensorFw: "0.2.1" });
    g.tellBox();
    expect(sendState.mock.calls[1][0]).toBe("off");
    gw.dispose();
  });
});

describe("upload that the server refuses", () => {
  it("drops the batch on a 4xx and keeps it on a 5xx", async () => {
    storage();
    quiet();
    const gw = make("m-sync");
    await gw.startBaseline();
    gw.pause();
    await ingest(gw, 3);
    const up = vi.spyOn(api, "uploadBatch").mockRejectedValue(new ApiError(500, "down"));
    await gw.sync();
    expect(gw.state.queued).toBeGreaterThan(0);
    up.mockRejectedValue(new ApiError(409, "machine removed"));
    await gw.sync();
    expect(gw.state.queued).toBe(0);
    gw.dispose();
  });
});

describe("machine removed or reset on another phone", () => {
  it("removed: the gateway stops and says so", async () => {
    storage();
    const gw = make("m-gone");
    vi.spyOn(api, "getMachine").mockResolvedValue({ state: "monitoring", removed_at: "2026-01-01" } as Machine);
    await gw.checkMachine();
    expect(gw.state.removed).toBe(true);
    expect(gw.state.running).toBe(false);
    gw.dispose();
  });

  it("reset elsewhere: the local normal is dropped and the owner is told to learn again", async () => {
    storage(); quiet();
    const gw = make("m-elsewhere");
    await gw.startBaseline();
    gw.pause();
    await ingest(gw, BASELINE_WINDOWS);
    expect(gw.state.baseline).not.toBeNull();
    vi.spyOn(api, "getMachine").mockResolvedValue({ state: "setup" } as Machine);
    await gw.checkMachine();
    expect(gw.state.baseline).toBeNull();
    expect(gw.state.notice).toBe("This machine was reset on another phone. Tap Start learning.");
    gw.dispose();
  });
});

describe("this phone's own reset", () => {
  it("a check that sees 'setup' while our reset is in flight shows no other-phone notice", async () => {
    storage(); quiet();
    const gw = make("m-own");
    await gw.startBaseline();
    gw.pause();
    await ingest(gw, BASELINE_WINDOWS);
    let release!: () => void;
    vi.spyOn(api, "resetMachine").mockImplementation(() => new Promise((r) => { release = () => r({} as Machine); }));
    vi.spyOn(api, "getMachine").mockResolvedValue({ state: "setup" } as Machine);
    const reset = gw.resetMachineData();
    await gw.checkMachine(); // mid-reset: ignored
    release();
    await reset;
    expect(gw.state.notice).not.toBe("This machine was reset on another phone. Tap Start learning.");
    gw.dispose();
  });
  it("a check started before the reset finished is ignored", async () => {
    storage(); quiet();
    const gw = make("m-own2");
    await gw.startBaseline();
    gw.pause();
    await ingest(gw, BASELINE_WINDOWS);
    let answer!: (m: Machine) => void;
    vi.spyOn(api, "getMachine").mockImplementation(() => new Promise((r) => { answer = r; }));
    const check = gw.checkMachine();
    vi.spyOn(api, "resetMachine").mockResolvedValue({} as Machine);
    await gw.resetMachineData();
    answer({ state: "setup" } as Machine);
    await check;
    expect(gw.state.notice).not.toBe("This machine was reset on another phone. Tap Start learning.");
    gw.dispose();
  });
});

describe("reload during learning", () => {
  it("carries on from the saved readings while the server is still learning", async () => {
    storage(); quiet();
    const first = make("m-resume");
    await first.startBaseline();
    first.pause();
    await ingest(first, 12);
    first.dispose();
    const again = make("m-resume");
    await again.startBaseline(true, true);
    again.pause();
    expect(again.state.phase).toBe("baseline");
    expect(again.state.baselineProgress).toBeCloseTo(12 / BASELINE_WINDOWS);
    again.dispose();
  });

  it("starts from 0 when learning is started on purpose", async () => {
    storage(); quiet();
    const first = make("m-fresh");
    await first.startBaseline();
    first.pause();
    await ingest(first, 12);
    await first.startBaseline();
    first.pause();
    expect(first.state.baselineProgress).toBe(0);
    first.dispose();
  });
});
