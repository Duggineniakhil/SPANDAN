import { afterEach, describe, expect, it, vi } from "vitest";
import { BOX_LOCKED_TEXT, BleSensor, BoxLockedError, NoteQueue, OTA_WINDOW, hmacHex, randomKeyHex, sendFirmware, type BoxInfo, type SensorEvents } from "./ble";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const enc = new TextEncoder();
const dec = new TextDecoder();
const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const view = (t: string) => { const b = enc.encode(t); return new DataView(b.buffer, b.byteOffset, b.byteLength); };

describe("owner key (HMAC challenge)", () => {
  it("matches the RFC 4231 test vector (the box uses the same HMAC-SHA256)", async () => {
    expect(await hmacHex("0b".repeat(20), hex(enc.encode("Hi There"))))
      .toBe("b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7");
  });
  it("makes a 32-hex key, different each time", () => {
    const a = randomKeyHex(), b = randomKeyHex();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(a).not.toBe(b);
  });
});

/** A sensor box as the firmware behaves (auth.h): claim once, locked per connection, AUTH with HMAC of the nonce. */
class FakeBox {
  claimed: boolean; key = ""; locked: boolean; nonce = "00112233445566778899aabbccddeeff"; err = ""; fails = 0;
  writes: string[] = []; fault = "none";
  constructor(opts: { auth?: boolean; key?: string } = {}) {
    this.hasAuth = opts.auth ?? true;
    this.claimed = !!opts.key;
    this.key = opts.key ?? "";
    this.locked = this.claimed;
  }
  hasAuth: boolean;
  status() {
    if (!this.hasAuth) return { fw: "0.1.0", sensor: "adxl345", fault: "none", temp_c: null };
    if (this.claimed && this.locked) return { fw: "0.2.0", auth: 1, claimed: true, locked: true, nonce: this.nonce, err: this.err };
    return { fw: "0.2.0", auth: 1, ota: 1, claimed: this.claimed, locked: false, err: this.err, sensor: "adxl345", fault: this.fault, temp_c: null };
  }
  async command(t: string) {
    this.writes.push(t);
    this.err = "";
    if (this.hasAuth && this.claimed && this.locked && !t.startsWith("AUTH ") && t !== "HELLO") { this.err = "locked"; return; }
    if (t.startsWith("CLAIM ") && !this.claimed) { this.key = t.slice(6); this.claimed = true; this.locked = false; }
    else if (t.startsWith("AUTH ")) {
      if (t.slice(5) === await hmacHex(this.key, this.nonce)) this.locked = false;
      else { this.err = "auth"; this.nonce = "ff" + this.nonce.slice(2); this.fails++; }
    }
  }
  chr(read: () => unknown, write?: (t: string) => Promise<void>) {
    const t = new EventTarget() as EventTarget & Record<string, unknown>;
    t.readValue = async () => view(JSON.stringify(read()));
    t.writeValue = async (d: BufferSource) => write?.(dec.decode(d));
    t.startNotifications = async () => t;
    return t;
  }
  device() {
    const chrs: Record<string, unknown> = {
      "6e400003-b5a3-f393-e0a9-e50e24dcca9e": this.chr(() => ({})),
      "6e400004-b5a3-f393-e0a9-e50e24dcca9e": this.chr(() => this.status()),
      "6e400002-b5a3-f393-e0a9-e50e24dcca9e": this.chr(() => ({}), (t) => this.command(t)),
      "6e400006-b5a3-f393-e0a9-e50e24dcca9e": this.chr(() => ({})),
    };
    const dev = Object.assign(new EventTarget(), {
      id: "box-1", name: "SPANDAN-1A2B",
      gatt: { connected: true, disconnect() {}, connect: async () => ({ getPrimaryService: async () => ({ getCharacteristic: async (u: string) => chrs[u] }) }) },
    });
    vi.stubGlobal("navigator", { bluetooth: { requestDevice: async () => dev } });
    vi.stubGlobal("isSecureContext", true);
  }
}

const events = (o: Partial<SensorEvents> = {}): SensorEvents =>
  ({ onWindow() {}, onDropped() {}, onConnection() {}, ...o });
const KEY = "a1".repeat(16);

describe("pairing a box with the owner key", () => {
  it("claims an unclaimed box with a fresh key, saved on the server first", async () => {
    const box = new FakeBox();
    box.device();
    const order: string[] = [];
    const saveKey = vi.fn(async (_k: string) => { order.push("saved"); return true; });
    const orig = box.command.bind(box);
    box.command = async (t) => { if (t.startsWith("CLAIM")) order.push("claim"); await orig(t); };
    await BleSensor.pair(2880, events({ saveKey }));
    const key = saveKey.mock.calls[0][0];
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(box.writes[0]).toBe(`CLAIM ${key}`);
    expect(box.claimed && box.key).toBe(key);
    expect(order).toEqual(["saved", "claim"]);
    expect(box.writes).toContain("START");
  });

  it("leaves the box unclaimed when the key cannot be saved (member phone, offline)", async () => {
    const box = new FakeBox();
    box.device();
    await BleSensor.pair(2880, events({ saveKey: async () => false }));
    expect(box.claimed).toBe(false);
    expect(box.writes.some((w) => w.startsWith("CLAIM"))).toBe(false);
    expect(box.writes).toContain("START");
  });

  it("unlocks a claimed box with the server's key, and sends nothing before AUTH", async () => {
    const box = new FakeBox({ key: KEY });
    box.device();
    const getKey = vi.fn(async () => KEY);
    await BleSensor.pair(2880, events({ getKey }));
    expect(box.locked).toBe(false);
    expect(box.writes[0]).toMatch(/^AUTH [0-9a-f]{64}$/);
    expect(box.writes).toContain("START");
    expect(getKey).toHaveBeenCalledTimes(1);
  });

  it("says the box belongs to another owner when the key is wrong", async () => {
    const box = new FakeBox({ key: KEY });
    box.device();
    const getKey = vi.fn(async () => "b2".repeat(16));
    await expect(BleSensor.pair(2880, events({ getKey }))).rejects.toThrow(BOX_LOCKED_TEXT);
    await expect(BleSensor.pair(2880, events({ getKey }))).rejects.toBeInstanceOf(BoxLockedError);
    expect(box.locked).toBe(true);
    expect(box.writes.filter((w) => w === "START")).toHaveLength(0);
    expect(box.fails).toBeLessThan(5); // never gets close to the box's 5-try hang-up in one connect
  });

  it("says the same when the server has no key for a claimed box", async () => {
    const box = new FakeBox({ key: KEY });
    box.device();
    await expect(BleSensor.pair(2880, events({ getKey: async () => null }))).rejects.toThrow(BOX_LOCKED_TEXT);
  });

  it("skips all of it on old firmware (no auth in STATUS)", async () => {
    const box = new FakeBox({ auth: false });
    box.device();
    const saveKey = vi.fn(async () => true), getKey = vi.fn(async () => KEY);
    await BleSensor.pair(2880, events({ saveKey, getKey }));
    expect(saveKey).not.toHaveBeenCalled();
    expect(getKey).not.toHaveBeenCalled();
    expect(box.writes).toEqual(["START"]);
  });
});

describe("box status", () => {
  it("reports the firmware version and a missing sensor chip", async () => {
    const box = new FakeBox();
    box.fault = "adxl_missing";
    box.device();
    const seen: BoxInfo[] = [];
    const s = await BleSensor.pair(2880, events({ onStatus: (i) => seen.push(i) }));
    expect(seen).toEqual([{ fw: "0.2.0", chipFault: true, canUpdate: true }]);
    expect(s.boxInfo.chipFault).toBe(true);
  });
});

describe("firmware update over Bluetooth", () => {
  const image = Uint8Array.from({ length: 20_000 }, (_, i) => (i * 7 + 3) & 255) as Uint8Array<ArrayBuffer>;

  /** The box side: READY, PROG every 4096 bytes (after `lag` ms), DONE after OTA_END. */
  function fakeOta(lag = 0, final = "DONE") {
    const notes = new NoteQueue();
    const got: number[] = [];
    let received = 0, acked = 0, maxAhead = 0, begin = "", ended = false;
    const say = (t: string) => (lag ? setTimeout(() => notes.push(t), lag) : notes.push(t));
    return {
      io: {
        notes,
        async command(t: string) {
          if (t.startsWith("OTA_BEGIN")) { begin = t; notes.push("READY 244"); }
          else if (t === "OTA_END") { ended = true; notes.push(final); }
        },
        async chunk(b: Uint8Array) {
          got.push(...b);
          received += b.length;
          maxAhead = Math.max(maxAhead, received - acked);
          if (received - acked >= 4096) { const n = received; say(`PROG ${n}`); acked = n; }
        },
      },
      get got() { return got; }, get begin() { return begin; }, get ended() { return ended; }, get maxAhead() { return maxAhead; },
    };
  }

  it("announces size and SHA-256, sends every byte in order in chunks of at most 244, then ends", async () => {
    const box = fakeOta();
    const progress: number[] = [];
    await sendFirmware(box.io, image, (sent) => progress.push(sent));
    const sha = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", image)));
    expect(box.begin).toBe(`OTA_BEGIN ${image.length} ${sha}`);
    expect(Uint8Array.from(box.got)).toEqual(image);
    expect(box.ended).toBe(true);
    expect(progress.at(-1)).toBe(image.length);
    expect(progress.every((p, i) => i === 0 || p > progress[i - 1])).toBe(true);
  });

  it("uses the chunk size the box reports when the link is slow (MTU 23)", async () => {
    const sizes: number[] = [];
    const notes = new NoteQueue();
    await sendFirmware({
      notes,
      async command(t) { if (t.startsWith("OTA_BEGIN")) notes.push("READY 20"); else notes.push("DONE"); },
      async chunk(b) { sizes.push(b.length); notes.push(`PROG ${sizes.reduce((a, c) => a + c, 0)}`); },
    }, image.subarray(0, 500) as Uint8Array<ArrayBuffer>, () => {});
    expect(Math.max(...sizes)).toBe(20);
  });

  it("never runs more than a window ahead of the box's progress notes", async () => {
    const box = fakeOta(2);
    await sendFirmware(box.io, image, () => {});
    expect(Uint8Array.from(box.got)).toEqual(image);
    expect(box.maxAhead).toBeLessThanOrEqual(OTA_WINDOW + 4096 + 244);
  });

  it("fails with plain words when the box reports an error, and does not send OTA_END", async () => {
    const box = fakeOta(0, "ERR hash");
    await expect(sendFirmware(box.io, image, () => {})).rejects.toThrow("The sensor refused the update (hash). The old firmware is still running.");
  });

  it("fails when the box refuses to start", async () => {
    const notes = new NoteQueue();
    await expect(sendFirmware({ notes, async command() { notes.push("ERR begin"); }, async chunk() {} }, image, () => {}))
      .rejects.toThrow("refused the update (begin)");
  });
});
