import { describe, expect, it } from "vitest";
import fixture from "./fixtures/esp32-runlog.hex?raw";
import { LogCollector, RECORD_BYTES, toRows, type LogRecord } from "./runlog";

const rec = (r: Partial<LogRecord> & { seq: number }): LogRecord =>
  ({ boot: 7, uptime_s: 0, epoch: 0, rms_mg: 0, peak_mg: 0, running: false, boot_start: false, ...r });

/** Same layout as firmware/include/runlog.h. */
function chunk(records: LogRecord[]): DataView {
  const v = new DataView(new ArrayBuffer(2 + records.length * RECORD_BYTES));
  v.setUint8(0, 1); v.setUint8(1, records.length);
  records.forEach((r, i) => {
    const o = 2 + i * RECORD_BYTES;
    v.setUint32(o, r.seq, true); v.setUint16(o + 4, r.boot, true); v.setUint32(o + 6, r.uptime_s, true);
    v.setUint32(o + 10, r.epoch, true); v.setUint16(o + 14, r.rms_mg, true); v.setUint16(o + 16, r.peak_mg, true);
    v.setUint8(o + 18, (r.running ? 1 : 0) | (r.boot_start ? 2 : 0));
  });
  return v;
}
function end(next: number, oldest: number): DataView {
  const v = new DataView(new ArrayBuffer(10));
  v.setUint8(0, 2); v.setUint32(2, next, true); v.setUint32(6, oldest, true);
  return v;
}

describe("run log", () => {
  it("collects chunks until the end chunk", () => {
    const c = new LogCollector();
    const a = [rec({ seq: 0, boot_start: true }), rec({ seq: 1, uptime_s: 60, rms_mg: 41, peak_mg: 180, running: true })];
    expect(c.push(chunk(a))).toBeNull();
    expect(c.push(chunk([rec({ seq: 2, uptime_s: 120 })]))).toBeNull();
    const done = c.push(end(3, 0))!;
    expect(done.records.map((r) => r.seq)).toEqual([0, 1, 2]);
    expect(done.records[1]).toMatchObject({ running: true, rms_mg: 41, peak_mg: 180, boot_start: false });
    expect(done).toMatchObject({ nextSeq: 3, oldestSeq: 0 });
    expect(c.push(end(3, 0))!.records).toEqual([]); // starts empty again
  });

  it("skips a truncated chunk instead of guessing", () => {
    const c = new LogCollector();
    const v = chunk([rec({ seq: 5 })]);
    expect(c.push(new DataView(v.buffer, 0, 10))).toBeNull();
    expect(c.push(end(6, 0))!.records).toEqual([]);
  });

  it("dates only what it can: the sensor's own epoch, or this boot from TIME", () => {
    const rows = toRows([
      rec({ seq: 0, boot: 6, uptime_s: 300 }),                       // earlier boot, never dated
      rec({ seq: 1, boot: 6, uptime_s: 360, epoch: 1_765_620_000 }), // dated by the sensor
      rec({ seq: 2, boot: 7, uptime_s: 0, boot_start: true }),       // this boot, before TIME
    ], { boot: 7, boot_epoch: 1_765_620_600 });
    expect(rows.map((r) => r.ts)).toEqual([
      null, new Date(1_765_620_000_000).toISOString(), new Date(1_765_620_600_000).toISOString()]);
    expect(rows[2].boot_start).toBe(true);
  });

  // Written by firmware/test/host/runlog_test.cpp: proves the firmware and the app agree on the bytes.
  it("decodes the firmware's own fixture", () => {
    const c = new LogCollector();
    let done = null;
    for (const line of fixture.split(/\r?\n/).filter(Boolean)) {
      const bytes = Uint8Array.from(line.trim().match(/../g)!, (h) => parseInt(h, 16));
      done = c.push(new DataView(bytes.buffer)) ?? done;
    }
    expect(done).not.toBeNull();
    expect(done!.records.map((r) => [r.seq, r.boot, r.uptime_s, r.epoch, r.rms_mg, r.peak_mg, r.running, r.boot_start]))
      .toEqual([[0, 7, 0, 0, 0, 0, false, true], [1, 7, 60, 0, 41, 180, true, false], [2, 7, 120, 1765620120, 3, 9, false, false]]);
    expect(done).toMatchObject({ nextSeq: 3, oldestSeq: 0 });
  });
});
