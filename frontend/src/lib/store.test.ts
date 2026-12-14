import { afterEach, describe, expect, it, vi } from "vitest";
import { api, type TelemetryRow } from "./api";
import { Gateway } from "./gateway";
import { MemoryReadingStore, RETENTION_DAYS } from "./store";

const row = (id: string, ts = new Date().toISOString()): TelemetryRow => ({ row_id: id, ts, features: { rms: 0.2 } });
const DAY = 24 * 60 * 60 * 1000;

afterEach(() => vi.restoreAllMocks());

describe("on-device reading store", () => {
  it("keeps unsent rows until they are marked sent", async () => {
    const s = new MemoryReadingStore();
    await s.add("m1", row("a")); await s.add("m1", row("b")); await s.add("m2", row("c"));
    await s.markSent(["a"]);
    expect((await s.unsent("m1")).map((r) => r.row_id)).toEqual(["b"]);
    expect(await s.count("m1")).toBe(2); // sent rows stay on the device too
  });

  it(`drops rows older than ${RETENTION_DAYS} days`, async () => {
    const s = new MemoryReadingStore();
    await s.add("m1", row("old", new Date(Date.now() - (RETENTION_DAYS + 1) * DAY).toISOString()));
    await s.add("m1", row("new"));
    expect(await s.prune()).toBe(1);
    expect((await s.unsent("m1")).map((r) => r.row_id)).toEqual(["new"]);
  });
});

describe("offline readings survive a reload", () => {
  it("sends readings taken offline by an earlier session", async () => {
    const upload = vi.spyOn(api, "uploadBatch").mockImplementation(async (_m, _d, rows) => ({ accepted: rows.length, duplicates: 0, rejected: [] }));
    vi.spyOn(api, "startBaseline").mockResolvedValue(undefined as never);
    const store = new MemoryReadingStore();

    const before = new Gateway("m1", 2880, 1000, store);
    await before.ready;
    before.setOnline(false);
    await before.useSimulator(); // nothing is simulated until the demo is chosen
    before.pause();
    const tick = (before as unknown as { tick(): Promise<void> }).tick.bind(before);
    await tick(); await tick(); await tick();
    expect(before.state.queued).toBe(3);
    await before.flush();
    before.dispose(); // tab closed while offline
    expect(upload).not.toHaveBeenCalled();

    const after = new Gateway("m1", 2880, 1000, store); // page opened again, online
    await after.ready;
    await vi.waitFor(() => expect(after.state.queued).toBe(0));
    expect(upload).toHaveBeenCalledTimes(1);
    expect(upload.mock.calls[0][2]).toHaveLength(3);
    expect(await store.unsent("m1")).toEqual([]);
    expect(after.state.stored).toBe(3);
  });
});
