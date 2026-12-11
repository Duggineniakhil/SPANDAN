"""Fault classifier (M2-22) and its evaluation (M2-23).

HistGradientBoosting on window features + rule scores, probability-calibrated, top-3 output with
evidence, `unknown` when the top confidence is below 0.5.

Evaluation never mixes windows of one recording across train and test:
  * leave-one-load-out (train on 3 motor loads, test on the 4th), the main number
  * grouped 5-fold by recording, as a second view
  * leave one fault size out (train on two of 0.007/0.014/0.021", test on the third): the test bearings were never
    seen in training. CWRU's load splits keep the same physical bearings on both sides (Hendriks et al., MSSP 2022),
    so this is the honest "new bearing" number. CWRU has one healthy bearing; its loads are spread over the folds.
Also reported: the physics rules alone (no training) on the same windows.

Two versions are trained side by side on the same windows and splits:
  * v1: the original 25 features, no class weights (the served model)
  * v2: + finer bearing features (`added_in_v2`: 1×BSF, cage rate, 2nd harmonics, two more envelope
    bands, envelope kurtosis, ball-vs-race ratios) and balanced class weights, because v1's weakest class
    was ball (65/108 right, 30 called outer) and outer had 2× the windows of ball and inner.
`compare` says whether v2 earns the switch; the backend keeps serving v1 until the config is changed.

Also scored "per alert": the live worker never decides on one window, it averages the classifier over the alert's
raw windows (3). So test windows of one recording are grouped into alerts of up to 3 non-overlapping windows and
their probabilities averaged. Reported next to the per-window numbers, never instead of them.
"""
import json
import time
from dataclasses import dataclass, field
from pathlib import Path

import joblib
import numpy as np
from sklearn.calibration import CalibratedClassifierCV
from sklearn.ensemble import HistGradientBoostingClassifier, RandomForestClassifier, VotingClassifier
from sklearn.metrics import accuracy_score, confusion_matrix, f1_score
from sklearn.model_selection import GroupKFold, LeaveOneGroupOut

from app.analytics.rules import STANDS_OUT

VERSION = "diagnosis-hgb-v1"
V2 = "diagnosis-hgb-v2"
LONG = "diagnosis-hgb-v1-w5"   # v1's features and settings, trained and tested on 5 s windows (the sensor sends 10 s)
V3 = "diagnosis-hgb-v3"        # v1 + SES evidence after cepstrum pre-whitening / spectral-kurtosis band
V3_RF = "diagnosis-rf-v3"      # same features, random forest (held up best under honest CWRU splits)
ENS3 = "diagnosis-ens-v3"      # v3's features, boosted trees + random forest, probabilities averaged
V4P = "diagnosis-hgb-v4p"      # physics only: v3 minus generic statistics (is_generic_feature)
ENS4P = "diagnosis-ens-v4p"    # physics only, ensemble
SERVED = ENS3                  # what the backend loads (since 12 Dec 2026); candidates are compared with it
# extra: feature groups added to v1's 25 ("v2" = added_in_v2, "ses" = is_ses_feature); physics: drop generic stats
VERSIONS = {VERSION: {"extra": (), "balanced": False, "model": "hgb"},
            V2: {"extra": ("v2",), "balanced": True, "model": "hgb"},
            LONG: {"extra": (), "balanced": False, "model": "hgb"},
            V3: {"extra": ("ses",), "balanced": False, "model": "hgb"},
            V3_RF: {"extra": ("ses",), "balanced": False, "model": "rf"},
            ENS3: {"extra": ("ses",), "balanced": False, "model": "ens"},
            V4P: {"extra": ("ses",), "balanced": False, "model": "hgb", "physics": True},
            ENS4P: {"extra": ("ses",), "balanced": False, "model": "ens", "physics": True}}
ALERT_WINDOWS = 3
UNKNOWN_BELOW = 0.5


@dataclass
class Dataset:
    X: np.ndarray
    y: np.ndarray            # class names
    recording: np.ndarray    # group: recording id
    load: np.ndarray         # group: motor load (HP)
    feature_names: list[str]
    meta: list[dict] = field(default_factory=list)


def build_dataset(rows: list[dict], version: str = VERSION) -> Dataset:
    """rows: {"features": {...}, "label", "recording_id", "load_hp", ...}"""
    from spandan_ml.features import NOT_FOR_MODEL, added_in_v2, is_generic_feature, is_ses_feature

    names = sorted(set.intersection(*(set(r["features"]) for r in rows)) - NOT_FOR_MODEL)
    extra = VERSIONS[version]["extra"]
    names = [n for n in names if not (added_in_v2(n) and "v2" not in extra) and not (is_ses_feature(n) and "ses" not in extra)]
    if VERSIONS[version].get("physics"):
        names = [n for n in names if not is_generic_feature(n)]
    X = np.array([[r["features"][n] for n in names] for r in rows], dtype=float)
    X = np.nan_to_num(X, nan=0.0, posinf=0.0, neginf=0.0)
    return Dataset(X, np.array([r["label"] for r in rows]), np.array([r["recording_id"] for r in rows]),
                   np.array([r["load_hp"] for r in rows]), names,
                   [{k: v for k, v in r.items() if k != "features"} for r in rows])


def make_model(groups: np.ndarray | None = None, X=None, y=None, seed: int = 0, balanced: bool = False,
               kind: str = "hgb"):
    """kind: "hgb" boosted trees, "rf" random forest, "ens" both, calibrated separately, probabilities averaged."""
    n = len(y) if y is not None else 1000
    weight = "balanced" if balanced else None
    # default min leaf (20) can't split small folds; scale it with the data
    hgb = HistGradientBoostingClassifier(max_iter=200, learning_rate=0.08, max_leaf_nodes=15,
                                         min_samples_leaf=max(3, min(20, n // 40)),
                                         l2_regularization=1.0, random_state=seed, class_weight=weight)
    rf = RandomForestClassifier(n_estimators=400, min_samples_leaf=max(2, min(10, n // 80)), max_features="sqrt",
                                class_weight=weight, n_jobs=-1, random_state=seed)

    def calibrated(base):
        if groups is None or len(set(groups)) < 3:
            return CalibratedClassifierCV(base, method="sigmoid", cv=3)
        cv = list(GroupKFold(n_splits=min(3, len(set(groups)))).split(X, y, groups))  # calibrate on held-out recordings
        return CalibratedClassifierCV(base, method="sigmoid", cv=cv)

    if kind == "ens":
        return VotingClassifier([("hgb", calibrated(hgb)), ("rf", calibrated(rf))], voting="soft")
    return calibrated(rf if kind == "rf" else hgb)


def _metrics(y_true, y_pred, classes) -> dict:
    y_true, y_pred = np.asarray(y_true), np.asarray(y_pred)
    faults = y_true != "normal"
    return {
        "n": int(len(y_true)),
        # the dangerous error: a real fault called normal (no alert, no repair)
        "missed_fault_rate": round(float(np.mean(y_pred[faults] == "normal")), 4) if faults.any() else 0.0,
        # the costly error: a healthy machine called faulty (the owner pays for a repair it didn't need)
        "false_alarm_rate": round(float(np.mean(y_pred[~faults] != "normal")), 4) if (~faults).any() else 0.0,
        "accuracy": round(float(accuracy_score(y_true, y_pred)), 4),
        "macro_f1": round(float(f1_score(y_true, y_pred, labels=classes, average="macro", zero_division=0)), 4),
        "confusion": {"labels": list(classes),
                      "matrix": confusion_matrix(y_true, y_pred, labels=classes).tolist()},
    }


def alert_groups(recording: np.ndarray, window: np.ndarray, step: int, size: int = ALERT_WINDOWS) -> list[list[int]]:
    """Row indices grouped into alerts: per recording, every `step`-th window (so windows don't overlap), then
    consecutive runs of up to `size`. Alerts never mix recordings."""
    out: list[list[int]] = []
    for rec in dict.fromkeys(recording.tolist()):
        idx = sorted((i for i in range(len(recording)) if recording[i] == rec), key=lambda i: window[i])
        picked = [i for i in idx if window[i] % step == 0]
        out += [picked[k:k + size] for k in range(0, len(picked), size)]
    return out


def rules_only(ds: Dataset, classes: list[str]) -> np.ndarray:
    """Physics rules without training: best bearing rule score, else normal."""
    idx = {c: ds.feature_names.index(f"rule_{c}") for c in classes if f"rule_{c}" in ds.feature_names}
    out = []
    for row in ds.X:
        best = max(idx, key=lambda c: row[idx[c]]) if idx else "normal"
        out.append(best if idx and row[idx[best]] >= STANDS_OUT else "normal")
    return np.array(out)


def fault_size_groups(ds: Dataset) -> np.ndarray | None:
    """Fold per fault size (0.007/0.014/0.021"); the healthy bearing's recordings spread over the folds by load."""
    sizes = [str(m.get("fault_size") or "").split("@")[0] for m in ds.meta]
    found = sorted({z for z in sizes if z})
    if len(found) < 2:
        return None
    return np.array([z if z else found[int(ds.load[i]) % len(found)] for i, z in enumerate(sizes)])


def evaluate(ds: Dataset, seed: int = 0, version: str = VERSION, alert_step: int = 2) -> dict:
    """alert_step: windows between non-overlapping ones (window length / hop)."""
    classes = sorted(str(c) for c in set(ds.y))
    balanced, kind = VERSIONS[version]["balanced"], VERSIONS[version]["model"]
    report: dict = {"version": version, "class_weight": "balanced" if balanced else None, "classes": classes, "n_windows": int(len(ds.y)),
                    "n_recordings": int(len(set(ds.recording))), "features": ds.feature_names}

    def run(splitter, groups, name):
        pred = np.empty(len(ds.y), dtype=object)
        conf = np.zeros(len(ds.y))
        probs = np.full((len(ds.y), len(classes)), np.nan)
        for tr, te in splitter.split(ds.X, ds.y, groups):
            if len(set(ds.y[tr])) < len(classes):
                continue  # a fold missing a class can't be trained fairly; skip it
            model = make_model(ds.recording[tr], ds.X[tr], ds.y[tr], seed, balanced, kind).fit(ds.X[tr], ds.y[tr])
            proba = model.predict_proba(ds.X[te])
            pred[te] = model.classes_[proba.argmax(1)]
            conf[te] = proba.max(1)
            probs[np.ix_(te, [classes.index(str(c)) for c in model.classes_])] = proba
        done = pred != None  # noqa: E711
        y_t, y_p, c = ds.y[done], pred[done].astype(str), conf[done]
        known = c >= UNKNOWN_BELOW
        res = _metrics(y_t, y_p, classes)
        res["unknown_rate"] = round(float(1 - known.mean()), 4) if len(c) else None
        res["accuracy_when_confident"] = round(float(accuracy_score(y_t[known], y_p[known])), 4) if known.any() else None
        window = np.array([m.get("window", i) for i, m in enumerate(ds.meta)]) if ds.meta else np.arange(len(ds.y))
        groups = [g for g in alert_groups(ds.recording, window, alert_step) if done[g].all()]
        if groups:
            g_true = [ds.y[g[0]] for g in groups]
            g_pred = [classes[int(np.nanmean(probs[g], axis=0).argmax())] for g in groups]
            res["per_alert"] = {**_metrics(g_true, g_pred, classes), "windows_per_alert": ALERT_WINDOWS}
        report[name] = res
        return pred

    run(LeaveOneGroupOut(), ds.load, "leave_one_load_out")
    run(GroupKFold(n_splits=min(5, len(set(ds.recording)))), ds.recording, "grouped_5fold_by_recording")
    sizes = fault_size_groups(ds)
    if sizes is not None:
        run(LeaveOneGroupOut(), sizes, "leave_one_fault_size_out")
    report["rules_only"] = _metrics(ds.y, rules_only(ds, classes), classes)
    return report


def train_final(ds: Dataset, seed: int = 0, version: str = VERSION):
    v = VERSIONS[version]
    return make_model(ds.recording, ds.X, ds.y, seed, v["balanced"], v["model"]).fit(ds.X, ds.y)


def compare(old: dict, new: dict) -> dict:
    """Does `new` earn the switch? On the main split (leave one load out) it must have higher accuracy, macro F1
    not lower, per-alert accuracy not lower, and missed-fault and false-alarm rates not higher; and it may lose at most one point
    of accuracy on the grouped 5-fold view and on the new-bearing view (leave one fault size out)."""
    keys = ("leave_one_load_out", "grouped_5fold_by_recording")
    delta = {k: {m: round(new[k][m] - old[k][m], 4) for m in ("accuracy", "macro_f1")} for k in keys}
    lolo, g5 = delta["leave_one_load_out"], delta["grouped_5fold_by_recording"]
    o, n = old["leave_one_load_out"], new["leave_one_load_out"]
    fs_key = "leave_one_fault_size_out"
    if fs_key in old and fs_key in new:
        delta[fs_key] = {m: round(new[fs_key][m] - old[fs_key][m], 4) for m in ("accuracy", "macro_f1")}
    for m in ("missed_fault_rate", "false_alarm_rate"):
        if m in o and m in n:
            lolo[m] = round(n[m] - o[m], 4)
    if "per_alert" in o and "per_alert" in n:
        lolo["per_alert_accuracy"] = round(n["per_alert"]["accuracy"] - o["per_alert"]["accuracy"], 4)
    better = (lolo["accuracy"] > 0 and lolo["macro_f1"] >= 0 and g5["accuracy"] >= -0.01
              and lolo.get("missed_fault_rate", 0) <= 0 and lolo.get("false_alarm_rate", 0) <= 0
              and lolo.get("per_alert_accuracy", 0) >= 0
              and delta.get(fs_key, {}).get("accuracy", 0) >= -0.01)
    return {"old": old["version"], "new": new["version"], "delta": delta,
            "use": new["version"] if better else old["version"]}


def pick(served: dict, candidates: list[dict]) -> dict:
    """Compare each candidate with the served version; serve the passing one with the best main-split accuracy."""
    results = [compare(served, c) for c in candidates]
    passed = [c for c, r in zip(candidates, results) if r["use"] == c["version"]]
    best = max(passed, key=lambda c: c["leave_one_load_out"]["accuracy"], default=served)
    return {"served": served["version"], "candidates": results, "use": best["version"]}


def save(model, ds: Dataset, report: dict, out_dir: str | Path, extra: dict | None = None,
         version: str = VERSION) -> Path:
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    artifact = {"model": model, "version": version, "feature_names": ds.feature_names,
                "classes": [str(c) for c in model.classes_], "unknown_below": UNKNOWN_BELOW,
                "trained_at": time.strftime("%Y-%m-%dT%H:%M:%S"), **(extra or {})}
    path = out / f"{version}.joblib"
    joblib.dump(artifact, path)
    (out / f"{version}_report.json").write_text(json.dumps(report, indent=2))
    return path


def predict_top3(artifact: dict, features: dict[str, float], evidence: dict[str, str] | None = None) -> list[dict]:
    """Inference for the analytics worker: top-3 with confidence; `unknown` first if not confident."""
    x = np.array([[features.get(n, 0.0) for n in artifact["feature_names"]]], dtype=float)
    proba = artifact["model"].predict_proba(np.nan_to_num(x))[0]
    order = np.argsort(proba)[::-1][:3]
    top = [{"fault": str(artifact["model"].classes_[i]), "confidence": round(float(proba[i]), 3),
            "evidence": (evidence or {}).get(str(artifact["model"].classes_[i]), "")} for i in order]
    if top[0]["confidence"] < artifact["unknown_below"]:
        top.insert(0, {"fault": "unknown", "confidence": top[0]["confidence"],
                       "evidence": "No fault is likely enough (confidence below 0.5); inspect the machine."})
        top = top[:3]
    return top


def plot_confusion(report: dict, key: str, path: str | Path) -> None:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    cm = np.array(report[key]["confusion"]["matrix"])
    labels = report[key]["confusion"]["labels"]
    fig, ax = plt.subplots(figsize=(5, 4.2))
    ax.imshow(cm, cmap="Greens")
    ax.set_xticks(range(len(labels)), labels, rotation=35, ha="right")
    ax.set_yticks(range(len(labels)), labels)
    for i in range(len(labels)):
        for j in range(len(labels)):
            ax.text(j, i, cm[i, j], ha="center", va="center", color="black")
    ax.set_xlabel("predicted")
    ax.set_ylabel("true")
    ax.set_title(f"{key.replace('_', ' ')}: acc {report[key]['accuracy']:.2f}, F1 {report[key]['macro_f1']:.2f}")
    fig.tight_layout()
    fig.savefig(path, dpi=130)
    plt.close(fig)
