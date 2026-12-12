/**
 * On-device store for feature rows (PRD F2, doc 04: Room DB `feature_rows` + 30-day retention).
 * Every reading is written here before it is uploaded, so a reload, a closed tab or a dead battery
 * loses nothing: unsent rows are sent on the next start. Sent rows stay for RETENTION_DAYS, then go.
 * In the browser this is IndexedDB; where there is none (tests, very old browsers) it falls back to memory.
 */
import type { TelemetryRow } from "./api";

export const RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

interface Stored { row: TelemetryRow; machineId: string; sent: 0 | 1; at: number }

export interface ReadingStore {
  add(machineId: string, row: TelemetryRow): Promise<void>;
  /** Oldest first. */
  unsent(machineId: string): Promise<TelemetryRow[]>;
  markSent(rowIds: string[]): Promise<void>;
  /** Rows of this machine kept on the device (sent or not). */
  count(machineId: string): Promise<number>;
  /** Delete rows older than the retention window (sent or not: a month-old reading is no use). */
  prune(now?: number): Promise<number>;
}

export class MemoryReadingStore implements ReadingStore {
  private rows = new Map<string, Stored>();
  async add(machineId: string, row: TelemetryRow) {
    this.rows.set(row.row_id, { row, machineId, sent: 0, at: Date.parse(row.ts) });
  }
  async unsent(machineId: string) {
    return [...this.rows.values()].filter((s) => s.machineId === machineId && !s.sent).sort((a, b) => a.at - b.at).map((s) => s.row);
  }
  async markSent(rowIds: string[]) {
    for (const id of rowIds) { const s = this.rows.get(id); if (s) s.sent = 1; }
  }
  async count(machineId: string) {
    return [...this.rows.values()].filter((s) => s.machineId === machineId).length;
  }
  async prune(now = Date.now()) {
    let n = 0;
    for (const [id, s] of this.rows) if (s.at < now - RETENTION_DAYS * DAY_MS) { this.rows.delete(id); n++; }
    return n;
  }
}

const DB = "spandan";
const STORE = "readings";

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}

export class IdbReadingStore implements ReadingStore {
  private db: Promise<IDBDatabase>;
  constructor() {
    this.db = new Promise((res, rej) => {
      const open = indexedDB.open(DB, 1);
      open.onupgradeneeded = () => {
        const s = open.result.createObjectStore(STORE, { keyPath: "row.row_id" });
        s.createIndex("machine_sent_at", ["machineId", "sent", "at"]);
        s.createIndex("at", "at");
      };
      open.onsuccess = () => res(open.result);
      open.onerror = () => rej(open.error);
    });
  }
  private async tx(mode: IDBTransactionMode) {
    return (await this.db).transaction(STORE, mode).objectStore(STORE);
  }
  async add(machineId: string, row: TelemetryRow) {
    await req((await this.tx("readwrite")).put({ row, machineId, sent: 0, at: Date.parse(row.ts) } satisfies Stored));
  }
  async unsent(machineId: string) {
    const range = IDBKeyRange.bound([machineId, 0, -Infinity], [machineId, 0, Infinity]);
    const all = await req((await this.tx("readonly")).index("machine_sent_at").getAll(range)) as Stored[];
    return all.map((s) => s.row);
  }
  // Follow-up requests are issued from inside the callbacks, so the transaction stays open until they finish.
  private async write(fn: (s: IDBObjectStore) => void): Promise<void> {
    const t = (await this.db).transaction(STORE, "readwrite");
    fn(t.objectStore(STORE));
    await new Promise<void>((res, rej) => { t.oncomplete = () => res(); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error); });
  }
  async markSent(rowIds: string[]) {
    await this.write((s) => {
      for (const id of rowIds) {
        const g = s.get(id);
        g.onsuccess = () => { const v = g.result as Stored | undefined; if (v && !v.sent) s.put({ ...v, sent: 1 }); };
      }
    });
  }
  async count(machineId: string) {
    const range = IDBKeyRange.bound([machineId, 0, -Infinity], [machineId, 1, Infinity]);
    return req((await this.tx("readonly")).index("machine_sent_at").count(range));
  }
  async prune(now = Date.now()) {
    let n = 0;
    await this.write((s) => {
      const c = s.index("at").openCursor(IDBKeyRange.upperBound(now - RETENTION_DAYS * DAY_MS, true));
      c.onsuccess = () => { const cur = c.result; if (cur) { cur.delete(); n++; cur.continue(); } };
    });
    return n;
  }
}

let shared: ReadingStore | null = null;
/** One store per page: IndexedDB when the browser has it, memory otherwise. */
export function deviceStore(): ReadingStore {
  if (!shared) shared = typeof indexedDB !== "undefined" ? new IdbReadingStore() : new MemoryReadingStore();
  return shared;
}
