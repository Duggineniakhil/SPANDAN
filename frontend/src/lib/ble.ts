/**
 * Real sensor input over Bluetooth Low Energy (doc 03 §4, PRD F1/F2): the ESP32 + ADXL345 node streams
 * each 10 s window in chunks; this file turns those chunks back into a Window for the gateway.
 *
 * DATA notification, little-endian (the ESP32's native order):
 *   [seq u16][window_id u32][n u16][int16 x,y,z × n]     samples; seq restarts at 0 for each window
 *   [seq u16][window_id u32][n=0 u16][count u32][crc u32] end of window: samples sent, CRC32 of all sample bytes
 * A window with a missing chunk, a wrong count or a bad CRC is dropped and counted, never guessed at.
 * Works in Chrome on Android and desktop (Web Bluetooth, https or localhost); not in iOS Safari.
 */
import { LOG_UUID, LogCollector, type RunLogRow, lastAcked, saveAcked, toRows } from "./runlog";
import { FS, type Window } from "./signal";

export const SERVICE_UUID = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";
export const CONTROL_UUID = "6e400002-b5a3-f393-e0a9-e50e24dcca9e";
export const DATA_UUID = "6e400003-b5a3-f393-e0a9-e50e24dcca9e";
export const STATUS_UUID = "6e400004-b5a3-f393-e0a9-e50e24dcca9e";
export const NAME_PREFIX = "SPANDAN";
/** ADXL345, full resolution: 3.9 mg per count at any range. */
export const G_PER_COUNT = 0.0039;
const HEADER = 8;

let CRC_TABLE: Uint32Array | null = null;
export function crc32(bytes: Uint8Array, crc = 0): number {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[i] = c >>> 0;
    }
  }
  crc = ~crc >>> 0;
  for (const b of bytes) crc = CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return ~crc >>> 0;
}

export type Assembled = { kind: "window"; windowId: number; window: Window } | { kind: "dropped"; windowId: number; reason: string };

/** Puts chunks back together into windows. Feed it every DATA notification in order. */
export class WindowAssembler {
  private id: number | null = null;
  private nextSeq = 0;
  private parts: Uint8Array[] = [];
  private broken: string | null = null;

  constructor(private rpm: number, private fs = FS) {}

  push(view: DataView): Assembled | null {
    if (view.byteLength < HEADER) return null;
    const seq = view.getUint16(0, true), windowId = view.getUint32(2, true), n = view.getUint16(6, true);
    let out: Assembled | null = null;
    if (windowId !== this.id) {
      // a new window started before the previous one ended: the old one is incomplete
      if (this.id !== null && (this.parts.length || this.broken)) out = { kind: "dropped", windowId: this.id, reason: "window never ended" };
      this.id = windowId; this.nextSeq = 0; this.parts = []; this.broken = null;
    }
    if (seq !== this.nextSeq) this.broken ??= `missing chunk ${this.nextSeq}`;
    this.nextSeq = seq + 1;
    if (n > 0) {
      if (view.byteLength < HEADER + n * 6) this.broken ??= "short chunk";
      else this.parts.push(new Uint8Array(view.buffer, view.byteOffset + HEADER, n * 6).slice());
      return out;
    }
    // end of window
    const done = this.finish(view);
    this.id = null; this.parts = []; this.broken = null;
    return done ?? out;
  }

  private finish(end: DataView): Assembled {
    const id = this.id!;
    if (end.byteLength < HEADER + 8) return { kind: "dropped", windowId: id, reason: "short end marker" };
    if (this.broken) return { kind: "dropped", windowId: id, reason: this.broken };
    const count = end.getUint32(HEADER, true), crc = end.getUint32(HEADER + 4, true);
    const total = this.parts.reduce((s, p) => s + p.length, 0);
    const bytes = new Uint8Array(total);
    let o = 0;
    for (const p of this.parts) { bytes.set(p, o); o += p.length; }
    if (total / 6 !== count) return { kind: "dropped", windowId: id, reason: `got ${total / 6} of ${count} samples` };
    if (crc32(bytes) !== crc) return { kind: "dropped", windowId: id, reason: "checksum mismatch" };
    const v = new DataView(bytes.buffer);
    const x = new Float64Array(count), y = new Float64Array(count), z = new Float64Array(count);
    for (let i = 0; i < count; i++) {
      x[i] = v.getInt16(i * 6, true) * G_PER_COUNT;
      y[i] = v.getInt16(i * 6 + 2, true) * G_PER_COUNT;
      z[i] = v.getInt16(i * 6 + 4, true) * G_PER_COUNT;
    }
    return { kind: "window", windowId: id, window: { x, y, z, fs: this.fs, rpm: this.rpm } };
  }
}

/** What the firmware sends for one window (used by tests and as the reference for the ESP32 code). */
export function encodeWindow(windowId: number, w: Pick<Window, "x" | "y" | "z">, perChunk = 39): DataView[] {
  const n = w.y.length;
  const toCount = (g: number) => Math.max(-32768, Math.min(32767, Math.round(g / G_PER_COUNT)));
  const samples = new DataView(new ArrayBuffer(n * 6));
  for (let i = 0; i < n; i++) {
    samples.setInt16(i * 6, toCount(w.x[i]), true);
    samples.setInt16(i * 6 + 2, toCount(w.y[i]), true);
    samples.setInt16(i * 6 + 4, toCount(w.z[i]), true);
  }
  const chunks: DataView[] = [];
  let seq = 0;
  for (let i = 0; i < n; i += perChunk) {
    const k = Math.min(perChunk, n - i);
    const c = new DataView(new ArrayBuffer(HEADER + k * 6));
    c.setUint16(0, seq++, true); c.setUint32(2, windowId, true); c.setUint16(6, k, true);
    new Uint8Array(c.buffer, HEADER).set(new Uint8Array(samples.buffer, i * 6, k * 6));
    chunks.push(c);
  }
  const end = new DataView(new ArrayBuffer(HEADER + 8));
  end.setUint16(0, seq, true); end.setUint32(2, windowId, true); end.setUint16(6, 0, true);
  end.setUint32(HEADER, n, true); end.setUint32(HEADER + 4, crc32(new Uint8Array(samples.buffer)), true);
  chunks.push(end);
  return chunks;
}

// --- Web Bluetooth (only the parts used here; TypeScript's DOM types don't include it) ---
interface Characteristic extends EventTarget {
  value?: DataView;
  startNotifications(): Promise<Characteristic>;
  writeValue(data: BufferSource): Promise<void>;
  readValue(): Promise<DataView>;
}
interface Device extends EventTarget {
  id?: string;
  name?: string;
  gatt?: { connected: boolean; connect(): Promise<Server>; disconnect(): void };
  watchAdvertisements?(o?: { signal?: AbortSignal }): Promise<void>;
}
interface Server { getPrimaryService(uuid: string): Promise<{ getCharacteristic(uuid: string): Promise<Characteristic> }> }
type Bluetooth = { requestDevice(o: unknown): Promise<Device>; getDevices?(): Promise<Device[]> };
const bluetooth = (): Bluetooth | undefined => (globalThis.navigator as unknown as { bluetooth?: Bluetooth } | undefined)?.bluetooth;

/** What the phone tells the sensor box to show (firmware include/panel.h). */
export type BoxState = "learning" | "ok" | "alert" | "hot";

export const bluetoothSupported = () => !!bluetooth() && (globalThis.isSecureContext ?? false);

export interface SensorEvents {
  onWindow(w: Window, windowId: number): void;
  onDropped(windowId: number, reason: string): void;
  onConnection(connected: boolean): void;
  /** Minute records the sensor logged while we were away (run log). Resolve with the highest seq the server kept. */
  onRunLog?(rows: RunLogRow[]): Promise<number | null>;
}

/** One paired SPANDAN sensor node. Reconnects by itself if the link drops (doc 03 §4 reliability). */
export class BleSensor {
  private stopped = false;
  private assembler: WindowAssembler;
  private control: Characteristic | null = null;
  private periodS: number | null = null; // asked for by the app; sent again after a reconnect
  /** A node built with no accelerometer (`-fake` firmware): it makes its own signal and takes FAULT commands. */
  testBoard = false;
  /** Motor temperature from the box's DS18B20 (°C, from its STATUS), or null with no probe / older firmware. */
  temperatureC: number | null = null;
  private boxState: string | null = null; // last STATE sent; sent again after a reconnect
  private sending = true; // false after Pause: a reconnect must not start the readings again
  private constructor(private device: Device, rpm: number, private ev: SensorEvents) {
    this.assembler = new WindowAssembler(rpm);
    device.addEventListener("gattserverdisconnected", () => { ev.onConnection(false); void this.reconnect(); });
  }

  get name() { return this.device.name ?? NAME_PREFIX; }
  get id() { return this.device.id; }

  /** Opens the browser's device picker (must be called from a tap). `onlyName` shows just the box paired before. */
  static async pair(rpm: number, ev: SensorEvents, onlyName?: string): Promise<BleSensor> {
    const bt = bluetooth();
    if (!bt) throw new Error("This browser has no Bluetooth. Use Chrome on Android or a laptop.");
    const device = await bt.requestDevice({ filters: [onlyName ? { name: onlyName } : { namePrefix: NAME_PREFIX }], optionalServices: [SERVICE_UUID] });
    const s = new BleSensor(device, rpm, ev);
    await s.open();
    return s;
  }

  /** After a page reload: connect a box the user already allowed, with no picker and no tap. Returns null when the
   *  browser cannot do that (no getDevices) or the box is not found; the page then asks for a tap. */
  static async restore(rpm: number, ev: SensorEvents, id: string): Promise<BleSensor | null> {
    const device = (await bluetooth()?.getDevices?.())?.find((d) => d.id === id);
    if (!device) return null;
    const s = new BleSensor(device, rpm, ev);
    try {
      await s.open();
    } catch (first) {
      if (!device.watchAdvertisements) { s.stopped = true; throw first; }
      // Not connectable right now (out of range?): wait up to 15 s for it to be heard, then try once more.
      const ctl = new AbortController();
      const heard = new Promise<void>((ok, no) => {
        device.addEventListener("advertisementreceived", () => ok(), { once: true });
        setTimeout(() => no(first), 15_000);
      });
      try {
        await device.watchAdvertisements({ signal: ctl.signal });
        await heard;
        ctl.abort();
        await s.open();
      } catch (e) { ctl.abort(); s.stopped = true; throw e; }
    }
    return s;
  }

  private async open() {
    const server = await this.device.gatt!.connect();
    const service = await server.getPrimaryService(SERVICE_UUID);
    const data = await service.getCharacteristic(DATA_UUID);
    data.addEventListener("characteristicvaluechanged", () => {
      const r = data.value && this.assembler.push(data.value);
      if (r?.kind === "window") this.ev.onWindow(r.window, r.windowId);
      else if (r?.kind === "dropped") this.ev.onDropped(r.windowId, r.reason);
    });
    await data.startNotifications();
    try {
      const statusChr = await service.getCharacteristic(STATUS_UUID);
      const read = (v: DataView) => {
        const st = JSON.parse(new TextDecoder().decode(v));
        this.temperatureC = typeof st.temp_c === "number" ? st.temp_c : null;
        return st;
      };
      this.testBoard = read(await statusChr.readValue()).sensor === "simulated";
      // the node sends its STATUS after every window: the temperature for that reading
      statusChr.addEventListener("characteristicvaluechanged", () => { try { if (statusChr.value) read(statusChr.value); } catch { /* skip */ } });
      await statusChr.startNotifications().catch(() => undefined);
    } catch { /* older firmware or unreadable status: treat it as a real sensor */ }
    const control = await service.getCharacteristic(CONTROL_UUID);
    await control.writeValue(new TextEncoder().encode(this.sending ? "START" : "STOP")); // paused stays paused
    if (this.periodS !== null) await control.writeValue(new TextEncoder().encode(`SET_PERIOD ${this.periodS}`));
    if (this.boxState !== null) await control.writeValue(new TextEncoder().encode(this.boxState)).catch(() => undefined);
    this.control = control;
    this.ev.onConnection(true);
    await this.pullRunLog(service, control).catch(() => undefined); // older firmware has no run log: fine
  }

  /** Sets the sensor's clock from ours, then asks for the minute records we have not uploaded yet. */
  private async pullRunLog(service: { getCharacteristic(uuid: string): Promise<Characteristic> },
                           control: Characteristic) {
    if (!this.ev.onRunLog) return;
    const log = await service.getCharacteristic(LOG_UUID);
    const enc = (t: string) => new TextEncoder().encode(t);
    await control.writeValue(enc(`TIME ${Math.floor(Date.now() / 1000)}`));
    const status = JSON.parse(new TextDecoder().decode(await (await service.getCharacteristic(STATUS_UUID)).readValue()));
    const collector = new LogCollector();
    const name = this.name;
    let from = lastAcked(name) + 1;
    if (typeof status.log_next === "number" && status.log_next < from) from = 0; // sensor was reset: start over
    log.addEventListener("characteristicvaluechanged", () => {
      const done = log.value && collector.push(log.value);
      if (!done || !done.records.length) return;
      void this.ev.onRunLog!(toRows(done.records, status)).then((kept) => { if (kept !== null) saveAcked(name, kept); });
    });
    await log.startNotifications();
    await control.writeValue(enc(`LOG ${from}`));
  }

  /** Seconds between readings (the node accepts 15–3600). Kept and sent again if the link drops and comes back. */
  async setPeriod(seconds: number) {
    this.periodS = seconds;
    await this.control?.writeValue(new TextEncoder().encode(`SET_PERIOD ${seconds}`));
  }

  /** Pause / resume the node's readings (STOP / START). START also takes a reading straight away. */
  async setSending(on: boolean) {
    this.sending = on;
    await this.control?.writeValue(new TextEncoder().encode(on ? "START" : "STOP"));
  }

  /** What the sensor box's LEDs, buzzer and screen show (firmware panel.h). Older firmware ignores it. */
  async sendState(state: BoxState, health: number | null) {
    const cmd = `STATE ${state}${health === null ? "" : ` ${Math.round(health)}`}`;
    this.boxState = cmd;
    await this.control?.writeValue(new TextEncoder().encode(cmd));
  }

  /** Test board only: make its signal show a fault (same model as the simulator), then take a reading now. */
  async sendFault(fault: string, severity: number) {
    await this.control?.writeValue(new TextEncoder().encode(`FAULT ${fault} ${severity.toFixed(2)}`));
    await this.control?.writeValue(new TextEncoder().encode("NOW"));
  }

  private async reconnect() {
    for (let i = 0; !this.stopped && i < 30; i++) {
      await new Promise((r) => setTimeout(r, Math.min(30_000, 2000 * 2 ** Math.min(i, 4))));
      if (this.stopped) return;
      try { await this.open(); return; } catch { /* out of range or off: try again */ }
    }
  }

  disconnect() {
    this.stopped = true;
    this.device.gatt?.disconnect();
  }
}
