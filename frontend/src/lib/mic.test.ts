import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { extractFeatures } from "./features";
import { BASELINE_WINDOWS, Gateway } from "./gateway";
import { MicSensor, audioWindow, resample, type MicEvents } from "./mic";
import { generateWindow, makeRng } from "./signal";
import { MemoryReadingStore } from "./store";

afterEach(() => vi.restoreAllMocks());

const tone = (hz: number, fs: number, seconds = 1) =>
  Float32Array.from({ length: Math.round(fs * seconds) }, (_, i) => Math.sin((2 * Math.PI * hz * i) / fs));
const rms = (x: ArrayLike<number>, from = 200) => {
  let s = 0;
  for (let i = from; i < x.length - from; i++) s += x[i] * x[i];
  return Math.sqrt(s / (x.length - 2 * from));
};

describe("microphone audio → 3,200 Hz windows", () => {
  it("keeps a 48 Hz shaft tone (48 kHz phone audio)", () => {
    const y = resample(tone(48, 48000), 48000);
    expect(y.length).toBe(3200);
    expect(rms(y)).toBeCloseTo(Math.SQRT1_2, 1);
  });

  it("keeps a 172 Hz bearing tone at a non-integer rate (44.1 kHz)", () => {
    expect(rms(resample(tone(172, 44100), 44100))).toBeCloseTo(Math.SQRT1_2, 1);
  });

  it("removes sound above 1.6 kHz instead of folding it into the spectrum", () => {
    // without the low-pass, 2.5 kHz would alias to 700 Hz, right in the bearing band
    expect(rms(resample(tone(2500, 48000), 48000))).toBeLessThan(0.02);
  });

  it("gives defined features, so the detector can learn from sound", () => {
    const { features } = extractFeatures(audioWindow(tone(48, 48000, 2), 48000, 2880));
    expect(Object.values(features).every(Number.isFinite)).toBe(true);
  });
});

describe("gateway with the phone microphone", () => {
  it("learns, alerts and reports, but never uploads raw audio", async () => {
    vi.spyOn(api, "startBaseline").mockResolvedValue(undefined as never);
    vi.spyOn(api, "completeBaseline").mockResolvedValue(undefined as never);
    vi.spyOn(api, "uploadBatch").mockImplementation(async (_m, _d, rows) => ({ accepted: rows.length, duplicates: 0, rejected: [] }));
    const report = vi.spyOn(api, "reportAnomaly").mockResolvedValue({ status: "open" } as never);
    const raw = vi.spyOn(api, "uploadWindows").mockResolvedValue({ stored: 1, rediagnosed: false });
    let ev: MicEvents | null = null;
    vi.spyOn(MicSensor, "open").mockImplementation(async (_rpm, e) => { ev = e; return { stop() {} } as unknown as MicSensor; });

    const gw = new Gateway("m-mic", 2880, 1000, new MemoryReadingStore());
    await gw.connectMicrophone();
    await gw.startBaseline(); // a real input learns only on "Start learning"
    gw.pause();
    expect(gw.state).toMatchObject({ source: "microphone", phase: "baseline" });

    const rng = makeRng(11);
    for (let i = 0; i < BASELINE_WINDOWS; i++) { ev!.onWindow(generateWindow("none", 0, 2880, rng)); await Promise.resolve(); }
    await vi.waitFor(() => expect(gw.state.phase).toBe("monitoring"));
    for (let i = 0; i < 6; i++) { ev!.onWindow(generateWindow("bearing_outer", 0.8, 2880, rng)); await new Promise((r) => setTimeout(r, 0)); }

    await vi.waitFor(() => expect(report).toHaveBeenCalled());
    expect(gw.state.alertActive).toBe(true);
    expect(raw).not.toHaveBeenCalled(); // only features leave the phone
    gw.dispose();
  });
});
