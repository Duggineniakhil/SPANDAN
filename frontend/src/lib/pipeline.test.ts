import { describe, expect, it } from "vitest";
import { AlertRule, fitAutoencoder, fitBaseline, healthIndex, score } from "./detector";
import { extractFeatures, moment, rms } from "./features";
import { fft } from "./fft";
import { FS, WINDOW_SAMPLES, generateWindow, makeRng, withFault, type FaultType } from "./signal";

describe("fft", () => {
  it("puts a pure tone in the right bin", () => {
    const n = 1024;
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    for (let i = 0; i < n; i++) re[i] = Math.sin((2 * Math.PI * 50 * i) / n);
    fft(re, im);
    const mags = Array.from(re.slice(0, n / 2), (r, k) => Math.hypot(r, im[k]));
    expect(mags.indexOf(Math.max(...mags))).toBe(50);
  });
});

describe("statistics", () => {
  it("rms of a sine is amplitude / √2", () => {
    const a = Float64Array.from({ length: FS }, (_, i) => Math.sin((2 * Math.PI * 10 * i) / FS));
    expect(rms(a)).toBeCloseTo(Math.SQRT1_2, 3);
  });

  it("gaussian noise has kurtosis ≈ 3", () => {
    const w = generateWindow("none", 0, 2880, makeRng(1));
    expect(moment(w.z, 4)).toBeGreaterThan(2.5);
    expect(moment(w.z, 4)).toBeLessThan(3.6);
  });
});

describe("features", () => {
  it("estimates shaft speed from the 1× peak", () => {
    const { rpmEstimate } = extractFeatures(generateWindow("none", 0, 2880, makeRng(2)));
    expect(Math.abs(rpmEstimate - 2880)).toBeLessThan(60);
  });

  it("bearing wear raises kurtosis and the BPFO envelope line", () => {
    const healthy = extractFeatures(generateWindow("none", 0, 2880, makeRng(3))).features;
    const worn = extractFeatures(generateWindow("bearing_outer", 0.7, 2880, makeRng(3))).features;
    expect(worn.kurtosis_y).toBeGreaterThan(healthy.kurtosis_y + 1);
    expect(worn.env_bpfo_y).toBeGreaterThan(3 * healthy.env_bpfo_y);
  });

  it("imbalance raises the 1× amplitude", () => {
    const healthy = extractFeatures(generateWindow("none", 0, 2880, makeRng(4))).features;
    const imb = extractFeatures(generateWindow("imbalance", 0.6, 2880, makeRng(4))).features;
    expect(imb.amp_1x_y).toBeGreaterThan(3 * healthy.amp_1x_y);
  });
});

describe.each([
  ["z-score v0", fitBaseline],
  ["autoencoder v1", fitAutoencoder],
] as const)("detector %s", (_, fit) => {
  const rng = makeRng(42);
  const baseline = fit(
    Array.from({ length: 30 }, () => extractFeatures(generateWindow("none", 0, 2880, rng)).features),
  );

  it("rarely flags healthy windows", () => {
    const scores = Array.from({ length: 60 }, () =>
      score(baseline, extractFeatures(generateWindow("none", 0, 2880, rng)).features),
    );
    const falseAlarms = scores.filter((s) => s > baseline.threshold).length;
    expect(falseAlarms).toBeLessThanOrEqual(1);
    expect(healthIndex(baseline, scores[0])).toBeGreaterThan(70);
  });

  it.each<FaultType>(["bearing_outer", "imbalance", "looseness"])("detects %s at moderate severity", (fault) => {
    const rule = new AlertRule(3);
    let raised = false;
    for (let i = 0; i < 5; i++) {
      const s = score(baseline, extractFeatures(generateWindow(fault, 0.5, 2880, rng)).features);
      raised = rule.update(s, baseline.threshold) === "raised" || raised;
    }
    expect(raised).toBe(true);
  });

  it("does not flag very early wear as a failure", () => {
    const s = score(baseline, extractFeatures(generateWindow("bearing_outer", 0.02, 2880, rng)).features);
    expect(healthIndex(baseline, s)).toBeGreaterThan(40);
  });

  it("a severe fault on a running machine lowers health but never to 0 %", () => {
    const s = score(baseline, extractFeatures(generateWindow("looseness", 1, 2880, rng)).features);
    const h = healthIndex(baseline, s);
    expect(h).toBeGreaterThanOrEqual(10);
    expect(h).toBeLessThan(70);
    expect(healthIndex(baseline, baseline.threshold * 10)).toBeGreaterThan(healthIndex(baseline, baseline.threshold * 100));
    expect(healthIndex(baseline, baseline.threshold * 1e6)).toBe(10);
  });
});

describe("silent sensor (M1-18)", () => {
  it("warns once after the gap, not before, and clears when readings come back", async () => {
    const { SilenceWatch } = await import("./gateway");
    const w = new SilenceWatch(5000, 0);
    expect(w.check(4999)).toBeNull();
    expect(w.check(5000)).toBe("silent");
    expect(w.check(9000)).toBeNull(); // warned once, not every tick
    expect(w.silent).toBe(true);
    expect(w.seen(9500)).toBe("back");
    expect(w.seen(9600)).toBeNull();
    expect(w.check(14000)).toBeNull(); // the gap restarts from the last reading
  });

  it("does not count a pause as silence", async () => {
    const { SilenceWatch } = await import("./gateway");
    const w = new SilenceWatch(5000, 0);
    w.restart(60_000); // resumed after a minute's pause
    expect(w.check(61_000)).toBeNull();
  });
});

describe("fault on a real reading (demo controls, real sensor box)", () => {
  it("keeps the reading's size and raises the fault's own feature", () => {
    const fs = 1600, n = fs * 10; // a real box window: 10 s at 1600 Hz
    const real = generateWindow("none", 0, 1550, makeRng(3), n, fs);
    expect(withFault(real, "none", 0, 1550)).toBe(real);
    const bad = withFault(real, "bearing_outer", 0.7, 1550);
    expect([bad.y.length, bad.fs]).toEqual([n, fs]);
    expect(extractFeatures(bad).features.env_bpfo_y).toBeGreaterThan(3 * extractFeatures(real).features.env_bpfo_y);
    const unbalanced = withFault(real, "imbalance", 0.7, 1550);
    expect(extractFeatures(unbalanced).features.amp_1x_y).toBeGreaterThan(3 * extractFeatures(real).features.amp_1x_y);
  });
});

describe("alert line while a demo fault is on a real box", () => {
  it("drops a spoiled line to 3x the normal score, only then", async () => {
    const { demoLine } = await import("./gateway");
    const baseline = { names: [], mean: [], std: [], p50: 2, threshold: 1120 };
    const real = { source: "bluetooth" as const, testBoard: false, baseline };
    expect(demoLine({ ...real, fault: "imbalance" }).threshold).toBe(6);
    expect(demoLine({ ...real, fault: "none" }).threshold).toBe(1120);
    expect(demoLine({ ...real, testBoard: true, fault: "imbalance" }).threshold).toBe(1120);
    expect(demoLine({ ...real, fault: "imbalance", baseline: { ...baseline, threshold: 4.2 } }).threshold).toBe(4.2);
  });
});

describe("speed shown", () => {
  it("is 0 for a still box, the shaft speed for a clean motor, the nameplate for a noisy running one", () => {
    const r = makeRng(9);
    const n = WINDOW_SAMPLES;
    const still = { x: new Float64Array(n), y: Float64Array.from({ length: n }, () => 0.05 * (r() - 0.5)), z: new Float64Array(n), fs: FS, rpm: 1550 };
    expect(extractFeatures(still).rpmEstimate).toBe(0);
    expect(Math.abs(extractFeatures(generateWindow("none", 0, 2880, makeRng(1))).rpmEstimate - 2880)).toBeLessThan(120);
    const rough = { ...still, y: Float64Array.from({ length: n }, () => 1.0 * (r() - 0.5)) }; // 0.29 g of noise
    expect(extractFeatures(rough).rpmEstimate).toBe(1550);
  });
});
