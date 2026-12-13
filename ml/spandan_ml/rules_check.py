"""M2-23: re-check the live diagnosis thresholds on real bearing faults (CWRU), not the simulator.

The server decides like this (backend/app/analytics/worker.py): each fault gets a physics rule score; for
bearing faults it is combined with the trained classifier, combined = 1 − (1 − rule)(1 − W·p); the top fault
is reported unless it is below UNKNOWN_BELOW, then the answer is "unknown". The rules on their own call a
fault only from STANDS_OUT. This script sweeps those numbers on CWRU windows.

The classifier was trained on these same recordings, so its probabilities here come from leave-one-load-out
folds: each window is scored by a model that never saw its load (and so never its recording).

    python -m spandan_ml.rules_check ml/data/cwru ml/results
"""
import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np
from joblib import Parallel, delayed
from sklearn.model_selection import LeaveOneGroupOut

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "backend"))

from app.analytics import worker  # noqa: E402
from app.analytics.rules import STANDS_OUT  # noqa: E402
from spandan_ml import cwru  # noqa: E402
from spandan_ml.diagnosis import SERVED, VERSIONS, build_dataset, make_model  # noqa: E402
from spandan_ml.pipelines import _cwru_rows  # noqa: E402

FAULTS = ("bearing_inner", "bearing_outer", "bearing_ball")


def out_of_fold_proba(ds, version: str = SERVED) -> tuple[np.ndarray, list[str]]:
    """P(class) per window from models (the served kind) that never saw the window's motor load."""
    classes = sorted(set(ds.y))
    proba = np.zeros((len(ds.y), len(classes)))
    cfg = VERSIONS[version]
    for tr, te in LeaveOneGroupOut().split(ds.X, ds.y, ds.load):
        m = make_model(ds.recording[tr], ds.X[tr], ds.y[tr], balanced=cfg["balanced"],
                       kind=cfg["model"]).fit(ds.X[tr], ds.y[tr])
        cols = [classes.index(c) for c in m.classes_]
        proba[np.ix_(te, cols)] = m.predict_proba(ds.X[te])
    return proba, classes


def summarise(y: np.ndarray, pred: np.ndarray, sizes: np.ndarray) -> dict:
    """What matters for an owner: is a real fault named right, is a wrong fault ever named, and does a
    healthy machine get a fault name (it should get "unknown"/"normal")."""
    fault = np.isin(y, FAULTS)
    named = np.isin(pred, FAULTS)
    out = {
        "fault_windows": int(fault.sum()),
        "fault_named_right": round(float(np.mean(pred[fault] == y[fault])), 3),
        "fault_named_wrong": round(float(np.mean(named[fault] & (pred[fault] != y[fault]))), 3),
        "fault_missed": round(float(np.mean(~named[fault])), 3),
        "healthy_windows": int((~fault).sum()),
        "healthy_given_a_fault": round(float(np.mean(named[~fault])), 3),
        "recall_by_fault": {f: round(float(np.mean(pred[y == f] == f)), 3) for f in FAULTS},
        "right_by_size": {s: round(float(np.mean(pred[fault & (sizes == s)] == y[fault & (sizes == s)])), 3)
                          for s in sorted(set(sizes[fault]))},
    }
    return out


def rules_pred(ds, t: float) -> np.ndarray:
    idx = {f: ds.feature_names.index(f"rule_{f}") for f in FAULTS}
    s = np.column_stack([ds.X[:, idx[f]] for f in FAULTS])
    best = s.argmax(1)
    return np.where(s.max(1) >= t, np.array(FAULTS)[best], "normal")


def live_pred(ds, proba, classes, weight: float, unknown_below: float) -> np.ndarray:
    idx = {f: ds.feature_names.index(f"rule_{f}") for f in FAULTS}
    comb = np.column_stack([1 - (1 - ds.X[:, idx[f]]) * (1 - weight * proba[:, classes.index(f)]) for f in FAULTS])
    best = comb.argmax(1)
    return np.where(comb.max(1) >= unknown_below, np.array(FAULTS)[best], "unknown")


def run(root: str, out_dir: str, n_jobs: int = -1, version: str = SERVED) -> dict:
    t0 = time.time()
    recs = [r for r in cwru.discover(root) if r.fs == 12000 or r.label == "normal"]  # as the model was trained
    rows = [row for chunk in Parallel(n_jobs=n_jobs)(delayed(_cwru_rows)(r, 2.0, 1.0, 40) for r in recs)
            for row in chunk]
    ds = build_dataset(rows, version)
    sizes = np.array([r["fault_size"] or "-" for r in rows])
    y = np.array(ds.y)
    proba, classes = out_of_fold_proba(ds, version)

    rules = {f"{t:.2f}": summarise(y, rules_pred(ds, t), sizes) for t in np.round(np.arange(0.05, 0.65, 0.05), 2)}
    live = {}
    for w in (0.0, 0.4, 0.6, 0.8, 1.0):
        for u in (0.3, 0.4, 0.5, 0.6, 0.7):
            live[f"W={w:.1f} unknown<{u:.1f}"] = summarise(y, live_pred(ds, proba, classes, w, u), sizes)
    current = f"W={worker.CLASSIFIER_WEIGHT:.1f} unknown<{worker.UNKNOWN_BELOW:.1f}"
    report = {
        "dataset": f"CWRU drive end, {len(recs)} recordings, {len(rows)} windows of 2 s at 3.2 kHz",
        "classifier": version,
        "classifier_probabilities": "out of fold: leave one motor load out",
        "current": {"STANDS_OUT": STANDS_OUT, "CLASSIFIER_WEIGHT": worker.CLASSIFIER_WEIGHT,
                    "UNKNOWN_BELOW": worker.UNKNOWN_BELOW},
        "rules_alone_current": rules[f"{STANDS_OUT:.2f}"],
        "live_current": live[current],
        "rules_alone_sweep": rules,
        "live_sweep": live,
        "runtime_s": round(time.time() - t0, 1),
    }
    out = Path(out_dir) / "rules_check_report.json"
    out.write_text(json.dumps(report, indent=1))
    print(f"wrote {out} in {report['runtime_s']} s")
    return report


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("root")
    ap.add_argument("out")
    ap.add_argument("--jobs", type=int, default=-1)
    ap.add_argument("--version", default=SERVED, choices=sorted(VERSIONS))
    a = ap.parse_args()
    run(a.root, a.out, a.jobs, a.version)
