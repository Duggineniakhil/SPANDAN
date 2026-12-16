/**
 * Real sensor input over Bluetooth Low Energy (doc 03 §4, PRD F1/F2): the ESP32 + ADXL345 node streams
 * each 10 s window in chunks; this file turns those chunks back into a Window for the gateway.
 *
 * DATA notification, little-endian (the ESP32's native order):
 *   [seq u16][window_id u32][n u16][int16 x,y,z × n]     samples; seq restarts at 0 for each window
 *   [seq u16][window_id u32][n=0 u16][count u32][crc u32] end of window: samples sent, CRC32 of all sample bytes
 * A window with a missing chunk, a wrong count or a bad CRC is dropped and counted, never guessed at.
 * Works in Chrome on Android and desktop (Web Bluetooth, https or localhost); not in iOS Safari.
 *
 * Box lock (firmware include/auth.h): a box with an owner key starts each connection locked. Its STATUS then holds
 * {auth:1, claimed:true, locked:true, nonce}; we write `AUTH <hex HMAC-SHA256(key, nonce)>` and read STATUS again.
 * An unclaimed box is claimed with `CLAIM <32 hex>` (the key is saved on the server first). Firmware without
 * `auth` in its STATUS is old: no lock, nothing to do.
 */
import { LOG_UUID, LogCollector, type RunLogRow, lastAcked, saveAcked, toRows } from "./runlog";
import { FS, type Window } from "./signal";

export const SERVICE_UUID = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";
export const CONTROL_UUID = "6e400002-b5a3-f393-e0a9-e50e24dcca9e";
export const DATA_UUID = "6e400003-b5a3-f393-e0a9-e50e24dcca9e";
export const STATUS_UUID = "6e400004-b5a3-f393-e0a9-e50e24dcca9e";
/** Firmware update: chunks written without response; the box answers READY / PROG / DONE / ERR by notification. */
export const OTA_UUID = "6e400006-b5a3-f393-e0a9-e50e24dcca9e";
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

// --- owner key: lock the box to this owner's phones ---
const hexOf = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const bytesOf = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (h) => parseInt(h, 16));

/** A new 16-byte owner key as 32 lowercase hex characters. */
export const randomKeyHex = () => hexOf(crypto.getRandomValues(new Uint8Array(16)));

/** The answer to the box's challenge: HMAC-SHA256(key, nonce) as hex (both given as hex). */
export async function hmacHex(keyHex: string, nonceHex: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", bytesOf(keyHex), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hexOf(new Uint8Array(await crypto.subtle.sign("HMAC", key, bytesOf(nonceHex))));
}

export const BOX_LOCKED_TEXT = "This sensor box is locked to a different key. Hold the BOOT button for 10 seconds to reset it, then reconnect the sensor box.";
/** The box refused our key (another owner's box, or its key was lost). Reconnecting will not help. */
export class BoxLockedError extends Error {
  constructor() { super(BOX_LOCKED_TEXT); this.name = "BoxLockedError"; }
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

// --- firmware update over Bluetooth ---
/** Bytes the box may be behind by (it reports progress every 4 KB): keeps its queue from overflowing. */
export const OTA_WINDOW = 8192;
const OTA_MAX_CHUNK = 244;

/** Notes from the box (READY 244 / PROG 4096 / DONE / ERR why), in order. */
export class NoteQueue {
  private items: string[] = [];
  private waiter: ((t: string) => void) | null = null;
  push(t: string) { if (this.waiter) { const w = this.waiter; this.waiter = null; w(t); } else this.items.push(t); }
  take(): string[] { const a = this.items; this.items = []; return a; }
  wait(ms: number): Promise<string> {
    const first = this.items.shift();
    if (first !== undefined) return Promise.resolve(first);
    return new Promise((ok, no) => {
      const t = setTimeout(() => { this.waiter = null; no(new Error("The sensor stopped answering during the update.")); }, ms);
      this.waiter = (x) => { clearTimeout(t); ok(x); };
    });
  }
}

type Bytes = Uint8Array<ArrayBuffer>;

export interface OtaIo {
  command(text: string): Promise<void>;
  chunk(bytes: Bytes): Promise<void>;
  notes: NoteQueue;
}

const otaFail = (note: string) => new Error(`The sensor refused the update (${note.slice(4)}). The old firmware is still running.`);

/** Sends `image` to the box: OTA_BEGIN <size> <sha256>, chunks paced by the box's progress notes, OTA_END. Resolves on
 *  DONE (the box then restarts). Throws on ERR or silence; the box keeps its running firmware in that case. */
export async function sendFirmware(io: OtaIo, image: Bytes, onProgress: (sent: number, total: number) => void): Promise<void> {
  const sha = hexOf(new Uint8Array(await crypto.subtle.digest("SHA-256", image)));
  await io.command(`OTA_BEGIN ${image.length} ${sha}`);
  const ready = await io.notes.wait(30_000); // the box erases its spare slot first
  if (ready.startsWith("ERR")) throw otaFail(ready);
  if (!ready.startsWith("READY")) throw new Error("The sensor did not accept the update.");
  const size = Number(ready.split(" ")[1]);
  const payload = Math.max(20, Math.min(OTA_MAX_CHUNK, Number.isFinite(size) ? size : 20));
  let sent = 0, acked = 0;
  const see = (note: string) => {
    if (note.startsWith("ERR")) throw otaFail(note);
    if (note.startsWith("PROG")) acked = Number(note.split(" ")[1]) || acked;
  };
  while (sent < image.length) {
    for (const n of io.notes.take()) see(n);
    if (sent - acked >= OTA_WINDOW) { see(await io.notes.wait(15_000)); continue; }
    const part = image.subarray(sent, sent + payload);
    await io.chunk(part);
    sent += part.length;
    onProgress(sent, image.length);
  }
  await io.command("OTA_END");
  for (;;) {
    const n = await io.notes.wait(30_000); // checking the SHA-256 and the flash end
    if (n === "DONE") return;
    see(n);
  }
}

// --- Web Bluetooth (only the parts used here; TypeScript's DOM types don't include it) ---
interface Characteristic extends EventTarget {
  value?: DataView;
  startNotifications(): Promise<Characteristic>;
  writeValue(data: BufferSource): Promise<void>;
  writeValueWithoutResponse?(data: BufferSource): Promise<void>;
  readValue(): Promise<DataView>;
}
/** The box's STATUS JSON (only the fields used here; a locked box sends just fw, auth, claimed, locked, nonce, err). */
interface Status {
  fw?: string; auth?: number; ota?: number; claimed?: boolean; locked?: boolean; nonce?: string; err?: string;
  sensor?: string; fault?: string; temp_c?: number | null;
}
const readStatus = (v: DataView): Status => JSON.parse(new TextDecoder().decode(v));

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
export type BoxState = "learning" | "ok" | "alert" | "hot" | "off"; // off = motor switched off (firmware 0.2.1+)

export const bluetoothSupported = () => !!bluetooth() && (globalThis.isSecureContext ?? false);

/** "0.2.10" >= "0.2.1"? Numbers compared part by part. An unknown version (null, junk) counts as too old. */
export function versionAtLeast(v: string | null, min: string): boolean {
  const num = (x: string) => x.split(".").map((p) => parseInt(p, 10));
  if (!v || !/^\d+(\.\d+)*/.test(v)) return false;
  const a = num(v), b = num(min);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] || 0) - (b[i] || 0);
    if (d) return d > 0;
  }
  return true;
}

/** What the box says about itself in STATUS (shown in the demo drawer; the setup card reads chipFault). */
export interface BoxInfo { fw: string | null; chipFault: boolean; canUpdate: boolean }

export interface SensorEvents {
  onWindow(w: Window, windowId: number): void;
  onDropped(windowId: number, reason: string): void;
  onConnection(connected: boolean): void;
  /** Minute records the sensor logged while we were away (run log). Resolve with the highest seq the server kept. */
  onRunLog?(rows: RunLogRow[]): Promise<number | null>;
  /** The key that locks this machine's box (from the server), or null when the server has none yet. Throws if unreachable. */
  getKey?(): Promise<string | null>;
  /** Saves a new key on the server; false = refused or unreachable (the box is then left unclaimed). */
  saveKey?(key: string): Promise<boolean>;
  /** Firmware version, chip fault and update support, when first read and whenever one changes. */
  onStatus?(info: BoxInfo): void;
  /** The link will not come back by itself (e.g. the box is locked to another owner). */
  onProblem?(text: string): void;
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
  private key: string | null = null; // the owner key, kept in memory only
  private ota: Characteristic | null = null;
  private info: BoxInfo = { fw: null, chipFault: false, canUpdate: false };
  private constructor(private device: Device, rpm: number, private ev: SensorEvents) {
    this.assembler = new WindowAssembler(rpm);
    device.addEventListener("gattserverdisconnected", () => { ev.onConnection(false); void this.reconnect(); });
  }

  get name() { return this.device.name ?? NAME_PREFIX; }
  get id() { return this.device.id; }
  /** Firmware version, chip fault and whether the box can take a firmware update over Bluetooth. */
  get boxInfo(): BoxInfo { return this.info; }

  /** Opens the browser's device picker (must be called from a tap). `onlyName` shows just the box paired before. */
  static async pair(rpm: number, ev: SensorEvents, onlyName?: string): Promise<BleSensor> {
    const bt = bluetooth();
    if (!bt) throw new Error("This browser has no Bluetooth. Use Chrome on Android or a laptop.");
    const device = await bt.requestDevice({ filters: [onlyName ? { name: onlyName } : { namePrefix: NAME_PREFIX }], optionalServices: [SERVICE_UUID] });
    const s = new BleSensor(device, rpm, ev);
    try {
      await s.open();
    } catch (e) { s.disconnect(); throw e; } // e.g. locked to another owner: let go of the box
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
    let statusChr: Characteristic | null = null;
    let st: Status | null = null;
    try {
      statusChr = await service.getCharacteristic(STATUS_UUID);
      st = readStatus(await statusChr.readValue());
    } catch { /* older firmware or unreadable status: treat it as a real sensor */ }
    const control = await service.getCharacteristic(CONTROL_UUID);
    if (st?.auth && statusChr) st = await this.secure(statusChr, control, st); // locked or unclaimed box (newer firmware)
    if (st && statusChr) {
      this.ota = st.ota ? await service.getCharacteristic(OTA_UUID).catch(() => null) : null;
      this.apply(st);
      // the node sends its STATUS after every window: the temperature for that reading. A notification can be cut
      // short by the MTU, so the full text is read again.
      const chr = statusChr;
      chr.addEventListener("characteristicvaluechanged", () => { void chr.readValue().then((v) => this.apply(readStatus(v))).catch(() => undefined); });
      await chr.startNotifications().catch(() => undefined);
    }
    await control.writeValue(new TextEncoder().encode(this.sending ? "START" : "STOP")); // paused stays paused
    if (this.periodS !== null) await control.writeValue(new TextEncoder().encode(`SET_PERIOD ${this.periodS}`));
    if (this.boxState !== null) await control.writeValue(new TextEncoder().encode(this.boxState)).catch(() => undefined);
    this.control = control;
    this.ev.onConnection(true);
    await this.pullRunLog(service, control).catch(() => undefined); // older firmware has no run log: fine
  }

  /** Unlocks a claimed box, or claims an unclaimed one (the key is saved on the server before the box gets it, so a
   *  failed save never leaves a box locked with a key nobody has). Returns the box's fresh STATUS. */
  private async secure(statusChr: Characteristic, control: Characteristic, st: Status): Promise<Status> {
    const send = (t: string) => control.writeValue(new TextEncoder().encode(t));
    if (!st.claimed) {
      if (!this.ev.saveKey) return st;
      const key = randomKeyHex();
      if (!(await this.ev.saveKey(key))) return st; // member phone or offline: claim it on a later connect
      await send(`CLAIM ${key}`);
      this.key = key;
      return readStatus(await statusChr.readValue());
    }
    for (let fresh = false; ; fresh = true) {
      const key = fresh || !this.key ? await this.ev.getKey?.() ?? null : this.key; // second round: the cached key may be old
      if (!key || !st.nonce) throw new BoxLockedError();
      await send(`AUTH ${await hmacHex(key, st.nonce)}`);
      st = readStatus(await statusChr.readValue());
      if (!st.locked) { this.key = key; return st; }
      this.key = null;
      if (fresh || st.err !== "auth") throw new BoxLockedError();
    }
  }

  private apply(st: Status) {
    this.temperatureC = typeof st.temp_c === "number" ? st.temp_c : null;
    if (st.sensor !== undefined) this.testBoard = st.sensor === "simulated";
    const info: BoxInfo = { fw: typeof st.fw === "string" ? st.fw : null, chipFault: st.fault === "adxl_missing", canUpdate: !!st.ota && !!this.ota };
    const old = this.info;
    this.info = info;
    if (info.fw !== old.fw || info.chipFault !== old.chipFault || info.canUpdate !== old.canUpdate) this.ev.onStatus?.(info);
  }

  /** Puts new firmware on the box (a .bin from PlatformIO). Throws if the box refuses; its old firmware keeps running.
   *  The box restarts at the end; the link then comes back by itself. */
  async updateFirmware(image: Bytes, onProgress: (sent: number, total: number) => void) {
    const ota = this.ota, control = this.control;
    if (!ota || !control) throw new Error("This sensor's firmware is too old to update over Bluetooth. Flash it once with a cable.");
    const notes = new NoteQueue();
    const listen = () => { if (ota.value) notes.push(new TextDecoder().decode(ota.value)); };
    ota.addEventListener("characteristicvaluechanged", listen);
    try {
      await ota.startNotifications();
      const enc = new TextEncoder();
      await sendFirmware({
        command: (t) => control.writeValue(enc.encode(t)),
        chunk: (b) => (ota.writeValueWithoutResponse ? ota.writeValueWithoutResponse(b) : ota.writeValue(b)),
        notes,
      }, image, onProgress);
    } catch (e) {
      await control.writeValue(new TextEncoder().encode("OTA_ABORT")).catch(() => undefined);
      throw e;
    } finally {
      ota.removeEventListener("characteristicvaluechanged", listen);
    }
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

  /** The link dropped (box out of range, switched off, phone Bluetooth blip): keep trying until the user taps
   *  Disconnect. Waits grow to 30 s between tries, so a box away for hours comes back on its own. */
  private async reconnect() {
    for (let i = 0; !this.stopped; i++) {
      await new Promise((r) => setTimeout(r, Math.min(30_000, 2000 * 2 ** Math.min(i, 4))));
      if (this.stopped) return;
      try { await this.open(); return; } catch (e) {
        if (e instanceof BoxLockedError) { this.stopped = true; this.device.gatt?.disconnect(); this.ev.onProblem?.(e.message); return; }
        /* out of range or off: try again */
      }
    }
  }

  disconnect() {
    this.stopped = true;
    this.device.gatt?.disconnect();
  }
}
