"""End-to-end runs used by the Kaggle notebooks (and runnable locally).

    python -m spandan_ml.pipelines cwru <cwru_root> <out_dir>
    python -m spandan_ml.pipelines ims  <ims_root>  <out_dir> [--every 1]
"""
import argparse
import csv
import json
import time
from pathlib import Path

import numpy as np
import sklearn
from joblib import Parallel, delayed

from spandan_ml import TARGET_FS, check_sklearn, cwru, ims
from spandan_ml.diagnosis import ENS3, ENS4P, LONG, SERVED, V2, V3, V3_RF, V4P, VERSION, build_dataset, evaluate, pick, plot_confusion, save, train_final
from spandan_ml.features import window_features, windows


def _cwru_rows(rec: cwru.Recording, window_s: float, hop_s: float, max_windows: int) -> list[dict]:
    y = cwru.load(rec)
    ws = windows(y, TARGET_FS, window_s, hop_s)[:max_windows]
    return [{"features": window_features(w, TARGET_FS, rpm=rec.rpm, bearing_model=cwru.BEARING),
             "label": rec.label, "recording_id": rec.recording_id, "load_hp": rec.load_hp,
             "fault_size": rec.fault_size, "window": i} for i, w in enumerate(ws)]


SUFFIX = {VERSION: "", V2: "_v2", LONG: "_w5", V3: "_v3", V3_RF: "_v3rf", ENS3: "_ens3", V4P: "_v4p", ENS4P: "_ens4p"}
CANDIDATES = (V3, V3_RF)  # compared with SERVED; v2, 5 s windows and physics-only were settled (REPORT §1)
SPLITS = ("leave_one_load_out", "grouped_5fold_by_recording", "leave_one_fault_size_out", "rules_only")  # v1 plots keep their old names


def run_cwru(root: str, out_dir: str, *, window_s: float = 2.0, hop_s: float = 1.0, max_windows: int = 40,
             long_window_s: float | None = None, settled: bool = False, include_48k: bool = False,
             n_jobs: int = -1) -> dict:
    """Discover → manifest → features → evaluation (per window and per alert) → final model + report for v1 (the
    baseline), the served version and CANDIDATES on `window_s` windows; with `settled`, also v2; with `long_window_s`,
    v1's setup on longer windows (skipped if the recordings are too short). Returns v1's report with `comparison`:
    which version to serve (`diagnosis.pick`, against SERVED)."""
    check_sklearn()  # before the long run, not after
    t0 = time.time()
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    recs = [r for r in cwru.discover(root) if include_48k or r.fs == 12000 or r.label == "normal"]
    with (out / "cwru_manifest.csv").open("w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["file", "cwru_number", "label", "fault_size", "load_hp", "rpm", "fs", "label_source", "split_unit"])
        for r in recs:
            w.writerow([r.path.name, r.number, r.label, r.fault_size, r.load_hp, r.rpm, r.fs, r.label_source,
                        r.recording_id])
    counts = {c: sum(r.label == c for r in recs) for c in cwru.CLASSES}
    print(f"{len(recs)} recordings: {counts}")
    if min(counts.values()) == 0:
        raise SystemExit(f"Some classes have no recordings ({counts}); check the dataset path")

    def rows_for(seconds: float) -> list[dict]:
        return [row for chunk in Parallel(n_jobs=n_jobs)(
            delayed(_cwru_rows)(r, seconds, hop_s, max_windows) for r in recs) for row in chunk]

    def train(rows: list[dict], version: str, seconds: float) -> dict:
        ds = build_dataset(rows, version)
        print(f"{version}: {len(rows)} windows of {seconds:g} s at {TARGET_FS} Hz, {len(ds.feature_names)} features")
        report = evaluate(ds, version=version, alert_step=max(1, round(seconds / hop_s)))
        report.update({"dataset": "CWRU drive end, resampled to 3.2 kHz", "window_s": seconds, "hop_s": hop_s,
                       "recordings": counts, "runtime_s": round(time.time() - t0, 1)})
        model = train_final(ds, version=version)
        path = save(model, ds, report, out, version=version,
                    extra={"window_s": seconds, "fs": TARGET_FS, "bearing": cwru.BEARING,
                           "sklearn_version": sklearn.__version__, "trained_on": "CWRU DE (12 kHz faults + normal)"})
        for key in (k for k in SPLITS if k in report):
            plot_confusion(report, key, out / f"confusion_{key}{SUFFIX[version]}.png")
        summary = {k: {m: report[k].get(m) for m in ("accuracy", "macro_f1", "missed_fault_rate")}
                   | ({"per_alert_accuracy": report[k]["per_alert"]["accuracy"]} if "per_alert" in report[k] else {})
                   for k in SPLITS if k in report}
        print(json.dumps(summary, indent=2))
        print(f"model → {path}")
        return report

    rows = rows_for(window_s)
    versions = (VERSION, *([V2] if settled else []), SERVED, *CANDIDATES)
    reports = {v: train(rows, v, window_s) for v in dict.fromkeys(versions)}
    skipped = None
    if long_window_s:
        long_rows = rows_for(long_window_s)
        have = {r["label"] for r in long_rows}
        per_rec = len(long_rows) / max(1, len({r["recording_id"] for r in long_rows}))
        if have != set(cwru.CLASSES) or per_rec < 2:
            skipped = f"{long_window_s:g} s windows: recordings too short ({len(long_rows)} windows)"
            print("skipped", skipped)
        else:
            reports[LONG] = train(long_rows, LONG, long_window_s)
    comparison = pick(reports[SERVED], [reports[v] for v in reports if v not in (VERSION, SERVED)])
    if skipped:
        comparison["skipped"] = skipped
    (out / "diagnosis_comparison.json").write_text(json.dumps(comparison, indent=2))
    print(f"serve: {comparison['use']}")
    for c in comparison["candidates"]:
        print(f"  {c['new']} vs {c['old']}: {json.dumps(c['delta'])}")
    report = {**reports[VERSION], "comparison": comparison}
    return report


# ---------- IMS: health-indicator time series for RUL (M2-24 / M2-25) ----------

def _ims_snapshot(path: Path, test: int) -> list[dict]:
    from app.analytics.signal import kurtosis
    from app.analytics.rules import score_window
    from app.replay.phone import phone_features

    snap = ims.load_snapshot(path)
    out = []
    for b in range(1, 5):
        x = ims.bearing_signal(snap, test, b)
        y = cwru.resample_to(x, ims.FS, TARGET_FS)
        r = score_window(y, TARGET_FS, rpm=ims.RPM, bearing_model=ims.BEARING)
        out.append({"rms_raw": float(np.sqrt(np.mean((x - x.mean()) ** 2))), "kurtosis_raw": kurtosis(x),
                    "rms": float(np.sqrt(np.mean((y - y.mean()) ** 2))), "kurtosis": kurtosis(y),
                    **{f"rule_{s.fault}": s.score or 0.0 for s in r.scores},
                    # the phone's 22 features (one radial channel stands in for all three axes), so the
                    # anomaly detectors can be evaluated on real data with what the phone really computes
                    **{f"ph_{k}": v for k, v in phone_features(y, y, y, TARGET_FS, ims.RPM)[0].items()},
                    "bearing": b})
    return out


def run_ims(root: str, out_dir: str, *, every: int = 1, n_jobs: int = -1) -> list[Path]:
    """One CSV per test: time, bearing, unit, failure label, health indicators."""
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    paths = []
    for ts in ims.discover(root):
        snaps = ts.snapshots[::every]
        print(f"IMS test {ts.number}: {len(snaps)} snapshots")
        res = Parallel(n_jobs=n_jobs, batch_size=16)(delayed(_ims_snapshot)(p, ts.number) for p in snaps)
        p = out / f"ims_test{ts.number}_indicators.csv"
        with p.open("w", newline="") as f:
            fields = ["time", "test", "bearing", "unit_id", "failed_with"] + [k for k in res[0][0] if k != "bearing"]
            w = csv.DictWriter(f, fieldnames=fields)
            w.writeheader()
            for snap_path, per_bearing in zip(snaps, res):
                for row in per_bearing:
                    b = row.pop("bearing")
                    w.writerow({"time": snap_path.name, "test": ts.number, "bearing": b,
                                "unit_id": ims.unit_id(ts.number, b),
                                "failed_with": ims.FAILURES[ts.number].get(b, ""), **row})
        paths.append(p)
    return paths


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("dataset", choices=["cwru", "ims"])
    ap.add_argument("root")
    ap.add_argument("out")
    ap.add_argument("--window", type=float, default=2.0)
    ap.add_argument("--every", type=int, default=1, help="IMS: use every n-th snapshot")
    ap.add_argument("--jobs", type=int, default=-1)
    a = ap.parse_args()
    if a.dataset == "cwru":
        run_cwru(a.root, a.out, window_s=a.window, n_jobs=a.jobs)
    else:
        run_ims(a.root, a.out, every=a.every, n_jobs=a.jobs)


if __name__ == "__main__":
    main()
