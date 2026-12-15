import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, type Health, type Machine } from "./api";
import { Gateway } from "./gateway";
import { generateWindow } from "./signal";
import { MemoryReadingStore } from "./store";

afterEach(() => vi.restoreAllMocks());

const flush = () => new Promise((r) => setTimeout(r, 0));

/** A monitoring gateway with a looseness fault on the simulated motor. */
async function faultyMachine(id: string) {
  vi.spyOn(api, "startBaseline").mockResolvedValue(undefined as never);
  vi.spyOn(api, "completeBaseline").mockResolvedValue(undefined as never);
  vi.spyOn(api, "uploadWindows").mockResolvedValue({ stored: 1, rediagnosed: false });
  vi.spyOn(api, "reportAnomaly").mockResolvedValue(undefined as never);
  vi.spyOn(api, "uploadBatch").mockImplementation(async (_m, _d, rows) => ({ accepted: rows.length, duplicates: 0, rejected: [] }));
  const gw = new Gateway(id, 2880, 1000, new MemoryReadingStore());
  await gw.startBaseline(false);
  gw.pause();
  for (let i = 0; i < 30; i++) await gw.ingest(generateWindow("none", 0, 2880));
  expect(gw.state.phase).toBe("monitoring");
  gw.injectFault("looseness", false);
  for (let i = 0; i < 5; i++) await gw.ingest(generateWindow("looseness", 0.7, 2880));
  expect(gw.state.alertActive).toBe(true);
  return gw;
}

const serverSays = (state: string) =>
  vi.spyOn(api, "machineHealth").mockResolvedValue({ state } as Health);

describe("repair by a mechanic", () => {
  it("the job card puts the server in 'baseline': the phone stops the fault and learns the repaired machine", async () => {
    const gw = await faultyMachine("m-repair");
    serverSays("baseline");
    await gw.sync();
    await flush();
    expect(gw.state).toMatchObject({ phase: "baseline", fault: "none", severity: 0, alertActive: false });
    gw.dispose();
  });

  it("keeps monitoring while the server still sees the alert", async () => {
    const gw = await faultyMachine("m-still-faulty");
    const health = serverSays("alert");
    await gw.sync();
    await flush();
    expect(health).toHaveBeenCalled();
    expect(gw.state).toMatchObject({ phase: "monitoring", fault: "looseness" });
    gw.dispose();
  });
});

describe("learning again while the server is already learning", () => {
  const start409 = () => vi.spyOn(api, "startBaseline").mockRejectedValue(new ApiError(409, "Cannot start baseline while machine is 'baseline'"));
  const errors = (gw: Gateway) => gw.state.log.filter((l) => l.kind === "error").map((l) => l.text);

  it("is not an error: the server is already where the phone wants it", async () => {
    start409();
    vi.spyOn(api, "getMachine").mockResolvedValue({ state: "baseline" } as Machine);
    const gw = new Gateway("m-relearn", 2880, 1000, new MemoryReadingStore());
    await gw.startBaseline();
    gw.pause();
    expect(gw.state.phase).toBe("baseline");
    expect(errors(gw)).toEqual([]);
    gw.dispose();
  });

  it("a refusal in the alert state keeps what was learned and tells the owner what to do", async () => {
    start409();
    vi.spyOn(api, "getMachine").mockResolvedValue({ state: "alert" } as Machine);
    vi.spyOn(api, "completeBaseline").mockResolvedValue(undefined as never);
    vi.spyOn(api, "uploadWindows").mockResolvedValue({ stored: 1, rediagnosed: false });
    vi.spyOn(api, "startBaseline").mockResolvedValueOnce(undefined as never).mockRejectedValue(new ApiError(409, "Cannot start baseline while machine is 'alert'"));
    const gw = new Gateway("m-refused", 2880, 1000, new MemoryReadingStore());
    await gw.startBaseline();
    gw.pause();
    for (let i = 0; i < 30; i++) await gw.ingest(generateWindow("none", 0, 2880));
    expect(gw.state.phase).toBe("monitoring");
    const baseline = gw.state.baseline;
    await gw.startBaseline();
    expect(gw.state.phase).toBe("monitoring");
    expect(gw.state.baseline).toBe(baseline);
    expect(gw.state.notice).toBe("Close the alert first (repair it or mark it a false alarm), then learn again.");
    expect(errors(gw)).toContain(gw.state.notice);
    gw.dispose();
  });
});
