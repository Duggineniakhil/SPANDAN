import { afterEach, describe, expect, it, vi } from "vitest";
import { api, type Health } from "./api";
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
