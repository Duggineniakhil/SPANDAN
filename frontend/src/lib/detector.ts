/**
 * Per-machine anomaly detector (doc 04 §5–6).
 *
 * v0: standardised-distance score (mean squared z-score of log features) learned during the baseline.
 * v1: a linear autoencoder learned from the same baseline (fewer false alarms on the NASA IMS bearings,
 * same warning time: ml/REPORT.md). Both: fit on normal windows → score → threshold → health index.
 * Mirrored in Python by backend/app/replay/phone.py.
 */
import type { Features } from "./features";

export const MODEL_VERSION = "ae-web-v1";

export interface Baseline {
  names: string[];
  mean: number[];
  std: number[];
  p50: number;
  threshold: number;
  /** Autoencoder only: k × d orthonormal rows (the main patterns of normal) and their spread. */
  components?: number[][];
  codeSd?: number[];
  /** Motor temperature while learning (median, °C), when the sensor box has a DS18B20. */
  tempC?: number;
}

// Magnitudes are compared on a log scale; signed features (which cross zero) stay linear.
const SIGNED = new Set(["skew_y"]);
const toVector = (f: Features, names: string[]) =>
  names.map((n) => (SIGNED.has(n) ? f[n] : Math.log(Math.abs(f[n]) + 1e-6)));

function percentile(values: number[], p: number): number {
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1));
  return s[idx];
}

export function fitBaseline(samples: Features[]): Baseline {
  if (samples.length < 5) throw new Error("Need at least 5 baseline windows");
  const names = Object.keys(samples[0]).sort();
  const vecs = samples.map((s) => toVector(s, names));
  const mean = names.map((_, j) => vecs.reduce((a, v) => a + v[j], 0) / vecs.length);
  const std = names.map((_, j) => {
    const v = vecs.reduce((a, x) => a + (x[j] - mean[j]) ** 2, 0) / (vecs.length - 1);
    return Math.max(Math.sqrt(v), 0.05); // floor so near-constant features don't explode
  });
  const partial: Baseline = { names, mean, std, p50: 0, threshold: 0 };
  const scores = samples.map((s) => score(partial, s));
  const p50 = percentile(scores, 50);
  // In-sample scores underestimate the spread of new healthy readings (the baseline is
  // only ~30 windows), so the threshold gets a wide margin. Faults score 10–100× higher.
  const threshold = Math.max(percentile(scores, 99.5) * 2, p50 * 6);
  return { ...partial, p50, threshold };
}

/** Per-feature deviation in standardised units: the z-score itself (v0) or the rebuild error (v1). */
function errors(b: Baseline, f: Features): number[] {
  const v = toVector(f, b.names);
  const z = v.map((x, j) => (x - b.mean[j]) / b.std[j]);
  if (!b.components || !b.codeSd) return z;
  // squeeze to k numbers, clip them to ±3σ of the baseline, rebuild: "normal pattern but far too strong"
  // can't be rebuilt either
  const code = b.components.map((c, i) => {
    const lim = 3 * b.codeSd![i];
    return Math.min(lim, Math.max(-lim, c.reduce((a, cj, j) => a + cj * z[j], 0)));
  });
  return z.map((zj, j) => zj - b.components!.reduce((a, c, i) => a + c[j] * code[i], 0));
}

export function score(b: Baseline, f: Features): number {
  return errors(b, f).reduce((a, e) => a + e * e, 0) / b.names.length;
}

/** Eigen-decomposition of a symmetric matrix (cyclic Jacobi), largest eigenvalue first. */
function eigenSym(a: number[][]): { values: number[]; vectors: number[][] } {
  const n = a.length;
  const m = a.map((r) => [...r]);
  const v: number[][] = m.map((_, i) => m.map((__, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += m[p][q] ** 2;
    if (off < 1e-20) break;
    for (let p = 0; p < n; p++)
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(m[p][q]) < 1e-30) continue;
        const theta = (m[q][q] - m[p][p]) / (2 * m[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const mkp = m[k][p], mkq = m[k][q];
          m[k][p] = c * mkp - s * mkq;
          m[k][q] = s * mkp + c * mkq;
        }
        for (let k = 0; k < n; k++) {
          const mpk = m[p][k], mqk = m[q][k];
          m[p][k] = c * mpk - s * mqk;
          m[q][k] = s * mpk + c * mqk;
        }
        for (let k = 0; k < n; k++) {
          const vkp = v[k][p], vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
  }
  const order = m.map((_, i) => i).sort((i, j) => m[j][j] - m[i][i]);
  return { values: order.map((i) => m[i][i]), vectors: order.map((i) => v.map((row) => row[i])) };
}

function fitAe(names: string[], vecs: number[][], variance = 0.9): Baseline {
  const d = names.length;
  const mean = names.map((_, j) => vecs.reduce((a, v) => a + v[j], 0) / vecs.length);
  const std = names.map((_, j) =>
    Math.max(Math.sqrt(vecs.reduce((a, v) => a + (v[j] - mean[j]) ** 2, 0) / (vecs.length - 1)), 0.05),
  );
  const z = vecs.map((v) => v.map((x, j) => (x - mean[j]) / std[j]));
  const cov = names.map((_, i) => names.map((__, j) => z.reduce((a, r) => a + r[i] * r[j], 0)));
  const { values, vectors } = eigenSym(cov);
  const total = Math.max(values.reduce((a, x) => a + Math.max(x, 0), 0), 1e-12);
  let k = 0;
  for (let acc = 0; k < d && acc / total < variance; k++) acc += Math.max(values[k], 0);
  // enough patterns for 90 % of normal variation, never more than a third of the features
  k = Math.max(1, Math.min(k, Math.max(1, Math.floor(d / 3)), vecs.length - 1));
  const components = vectors.slice(0, k);
  const codeSd = components.map((c) => {
    const codes = z.map((r) => c.reduce((a, cj, j) => a + cj * r[j], 0));
    const m = codes.reduce((a, x) => a + x, 0) / codes.length;
    return Math.max(Math.sqrt(codes.reduce((a, x) => a + (x - m) ** 2, 0) / (codes.length - 1)), 1e-6);
  });
  return { names, mean, std, p50: 0, threshold: 0, components, codeSd };
}

/** Autoencoder v1. Threshold from leave-one-out scores: in-sample rebuilds of 30 readings are too good. */
export function fitAutoencoder(samples: Features[]): Baseline {
  if (samples.length < 5) throw new Error("Need at least 5 baseline windows");
  const names = Object.keys(samples[0]).sort();
  const vecs = samples.map((s) => toVector(s, names));
  const ae = fitAe(names, vecs);
  const loo = samples.map((s, i) => score(fitAe(names, vecs.filter((_, j) => j !== i)), s));
  const p50 = percentile(loo, 50);
  return { ...ae, p50, threshold: Math.max(percentile(loo, 99.5) * 2, p50 * 6) };
}

export const HEALTH_AT_THRESHOLD = 70;
/** Lowest health while readings still come in: the machine is running, so never 0 %. */
export const HEALTH_FLOOR = 10;

/** 100 = like baseline, 70 at the alert threshold, then falls on a log scale with how far past the threshold
 *  the score is (10× → 50, 100× → 30, ~1000× → floor 10). A faulty but running machine never reads 0 % (doc 04 §5). */
export function healthIndex(b: Baseline, s: number): number {
  if (s <= b.p50) return 100;
  if (s <= b.threshold) return 100 - (100 - HEALTH_AT_THRESHOLD) * (s - b.p50) / (b.threshold - b.p50);
  const past = Math.log10(s / b.threshold) / 3; // decades past the threshold, out of 3
  return Math.max(HEALTH_FLOOR, HEALTH_AT_THRESHOLD - (HEALTH_AT_THRESHOLD - HEALTH_FLOOR) * past);
}

/** Top contributing features, for explaining an alert. */
export function topContributors(b: Baseline, f: Features, n = 3): { name: string; z: number }[] {
  const e = errors(b, f);
  return b.names
    .map((name, j) => ({ name, z: e[j] }))
    .sort((a, c) => Math.abs(c.z) - Math.abs(a.z))
    .slice(0, n);
}

/** Raise after `need` consecutive windows over threshold; clear after `need` below 0.8 × threshold. */
export class AlertRule {
  private over = 0;
  private under = 0;
  active = false;

  constructor(private readonly need = 3) {}

  update(scoreValue: number, threshold: number): "raised" | "cleared" | null {
    if (scoreValue > threshold) {
      this.over++;
      this.under = 0;
    } else {
      this.under = scoreValue < 0.8 * threshold ? this.under + 1 : 0;
      this.over = 0;
    }
    if (!this.active && this.over >= this.need) {
      this.active = true;
      return "raised";
    }
    if (this.active && this.under >= this.need) {
      this.active = false;
      return "cleared";
    }
    return null;
  }
}

export function ema(prev: number | null, value: number, alpha = 0.3): number {
  return prev === null ? value : prev + alpha * (value - prev);
}

/** Motor running hot: 15 °C over the temperature learned as normal, or 80 °C whatever normal was (same rule as the
 *  cloud, backend/app/analytics/temperature.py). A separate warning: it never changes the health %. */
export const HOT_RISE_C = 15;
export const HOT_ABS_C = 80;

export function isHot(tempC: number, normalC: number | undefined): boolean {
  return tempC >= HOT_ABS_C || (normalC !== undefined && tempC >= normalC + HOT_RISE_C);
}

/** Raise after `need` hot readings in a row; clear after `need` readings 5 °C under the hot line. */
export class HotRule {
  private over = 0;
  private under = 0;
  active = false;

  constructor(private readonly need = 3) {}

  update(tempC: number, normalC: number | undefined): "raised" | "cleared" | null {
    const coolLine = Math.min(HOT_ABS_C, normalC !== undefined ? normalC + HOT_RISE_C : HOT_ABS_C) - 5;
    if (isHot(tempC, normalC)) { this.over++; this.under = 0; }
    else { this.under = tempC < coolLine ? this.under + 1 : 0; this.over = 0; }
    if (!this.active && this.over >= this.need) { this.active = true; return "raised"; }
    if (this.active && this.under >= this.need) { this.active = false; return "cleared"; }
    return null;
  }
}

/** Median of the learning temperatures, or undefined with fewer than 5 (no probe, or it was unplugged). */
export function medianTemp(temps: number[]): number | undefined {
  if (temps.length < 5) return undefined;
  const t = [...temps].sort((a, b) => a - b), m = t.length >> 1;
  return Math.round((t.length % 2 ? t[m] : (t[m - 1] + t[m]) / 2) * 10) / 10;
}
