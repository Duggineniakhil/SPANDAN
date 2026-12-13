/**
 * Run log from the sensor (firmware/include/runlog.h): one 20-byte record a minute, kept on the ESP32 while the
 * phone is away and through power cuts. On connect the app sends TIME, asks LOG <next>, decodes the chunks here,
 * dates what it can and uploads to the server, which turns them into run-hours and power cuts.
 */
export const LOG_UUID = "6e400005-b5a3-f393-e0a9-e50e24dcca9e";
export const RECORD_BYTES = 20;
const RUNNING = 1, BOOT = 2;

export interface LogRecord {
  seq: number; boot: number; uptime_s: number; epoch: number; // epoch 0 = time not known on the sensor
  rms_mg: number; peak_mg: number; running: boolean; boot_start: boolean;
}

/** What the server takes (contract: POST /machines/{id}/run-log). */
export interface RunLogRow {
  seq: number; boot: number; uptime_s: number; ts: string | null;
  rms_mg: number; peak_mg: number; running: boolean; boot_start: boolean;
}

export function decodeRecord(v: DataView, at: number): LogRecord {
  const flags = v.getUint8(at + 18);
  return {
    seq: v.getUint32(at, true), boot: v.getUint16(at + 4, true), uptime_s: v.getUint32(at + 6, true),
    epoch: v.getUint32(at + 10, true), rms_mg: v.getUint16(at + 14, true), peak_mg: v.getUint16(at + 16, true),
    running: (flags & RUNNING) !== 0, boot_start: (flags & BOOT) !== 0,
  };
}

export type LogDone = { records: LogRecord[]; nextSeq: number; oldestSeq: number };

/** Collects LOG notifications: type 1 = n records, type 2 = end (next_seq, oldest_seq). */
export class LogCollector {
  private records: LogRecord[] = [];

  /** Returns the whole batch on the end chunk, otherwise null. Bad chunks are skipped (the next LOG asks again). */
  push(v: DataView): LogDone | null {
    if (v.byteLength < 2) return null;
    const type = v.getUint8(0), n = v.getUint8(1);
    if (type === 1) {
      if (v.byteLength < 2 + n * RECORD_BYTES) return null;
      for (let i = 0; i < n; i++) this.records.push(decodeRecord(v, 2 + i * RECORD_BYTES));
      return null;
    }
    if (type === 2 && v.byteLength >= 10) {
      const done = { records: this.records, nextSeq: v.getUint32(2, true), oldestSeq: v.getUint32(6, true) };
      this.records = [];
      return done;
    }
    return null;
  }
}

/**
 * Dates the records. The sensor has no clock: records it could not date (epoch 0) get one only if they belong to the
 * boot the sensor is in now, whose start (boot_epoch) it learnt from our TIME command. Older undated ones stay null.
 */
export function toRows(records: LogRecord[], status: { boot?: number; boot_epoch?: number }): RunLogRow[] {
  return records.map((r) => {
    let epoch = r.epoch;
    if (!epoch && status.boot_epoch && r.boot === status.boot) epoch = status.boot_epoch + r.uptime_s;
    return {
      seq: r.seq, boot: r.boot, uptime_s: r.uptime_s, ts: epoch ? new Date(epoch * 1000).toISOString() : null,
      rms_mg: r.rms_mg, peak_mg: r.peak_mg, running: r.running, boot_start: r.boot_start,
    };
  });
}

const ackKey = (sensor: string) => `spandan.runlog.${sensor}`;

/** Highest seq the server has stored for this sensor, so the next LOG asks only for newer records. */
export function lastAcked(sensor: string): number {
  try { return Number(localStorage.getItem(ackKey(sensor)) ?? -1); } catch { return -1; }
}

export function saveAcked(sensor: string, seq: number) {
  try { localStorage.setItem(ackKey(sensor), String(seq)); } catch { /* private mode: we just ask again next time */ }
}
