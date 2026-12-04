"""Anomaly detector comparison (doc 05 §1): z-score v0 vs autoencoder v1 vs Isolation Forest, each with and
without guarded learning. Every detector learns only from the first 30 readings of each unit (its own
baseline), as the phone does, so nothing leaks between units.

Data:
- NASA IMS (real run-to-failure): per-snapshot indicators in ml/results/ims_test*_indicators.csv,
  12 bearings, 4 failed. Snapshots are 10 min apart. Healthy bearings are scored up to 1 day before the
  end of their test: in the last hours the whole rig shakes from the failed bearing (doc 05 §3).
- Simulator (backend/app/sim): the phone's full 22 features, every fault type, a slow-wear run and long
  healthy runs.

Metrics: warning time before failure (first alert), false alarms per week on healthy running,
ROC-AUC of score/threshold. Run: python -m spandan_ml.anomaly_eval  →  ml/results/anomaly_eval_report.json
"""
import csv
import json
import math
import sys
from datetime import datetime
from pathlib import Path

import numpy as np
from sklearn.covariance import LedoitWolf
from sklearn.ensemble import IsolationForest
from sklearn.metrics import roc_auc_score

import spandan_ml  # noqa: F401  (backend on sys.path)
from app.replay.phone import AlertRule, Baseline, _percentile, _vector, fit_autoencoder, fit_baseline, phone_features
from app.replay.sources import sim_run_to_failure

RESULTS = Path(__file__).resolve().parents[1] / "results"
BASELINE_N = 30
IMS_FEATURES = ["rms_raw", "kurtosis_raw", "rms", "kurtosis"]


# Experiment, not shipped: on IMS it delayed bearing 1-b4's first alert from 24.8 to ~8.5 days before
# failure and raised false alarms, even judged against the fixed original baseline (see REPORT.md).
class GuardedLearner:
    """Keeps a detector learning from healthy running without learning slow wear as "normal".

    - learns only readings scoring under `learn_below` × threshold, and never while an alert is active;
    - the original baseline is always part of the training set (the anchor), so normal can't drift far;
    - a refit may tighten the threshold but never raise it (raising is the owner's false-alarm call);
    - `false_alarm` learns the readings the owner said were fine; `reset` starts over after a repair."""

    def __init__(self, fit, samples: list[dict], *, learn_below: float = 0.5, refit_every: int = 30,
                 keep: int = 300):
        self.fit, self.anchor = fit, list(samples)
        self.learn_below, self.refit_every, self.keep = learn_below, refit_every, keep
        self.model = self.original = fit(self.anchor)
        self.ceiling = self.model.threshold
        self.recent: list[dict] = []
        self.pending = 0

    def observe(self, f: dict, score: float, alert_active: bool) -> bool:
        """Call after scoring each reading. Returns True when the model was refitted."""
        if alert_active or score >= self.learn_below * self.model.threshold:
            return False
        # Judged by the original baseline too, which never moves: otherwise slow wear creeps in a little at
        # a time (each day only slightly worse than the last) and the alert comes weeks late (IMS 1-b4).
        if self.original.score(f) >= self.learn_below * self.original.threshold:
            return False
        self.recent = (self.recent + [f])[-self.keep:]
        self.pending += 1
        if self.pending < self.refit_every:
            return False
        return self._refit()

    def false_alarm(self, readings: list[dict]) -> None:
        self.recent = (self.recent + list(readings))[-self.keep:]
        self.ceiling = max(self.ceiling, self.model.threshold)
        self._refit(allow_raise=True)

    def reset(self, samples: list[dict]) -> None:
        self.__init__(self.fit, samples, learn_below=self.learn_below, refit_every=self.refit_every, keep=self.keep)

    def _refit(self, allow_raise: bool = False) -> bool:
        self.pending = 0
        model = self.fit(self.anchor + self.recent)
        if allow_raise:
            self.ceiling = max(self.ceiling, model.threshold)
        model.threshold = min(model.threshold, self.ceiling)
        model.p50 = min(model.p50, model.threshold / 6)
        self.model = model
        return True


class IForestBaseline:
    """Isolation Forest (200 trees) on the same log features; threshold set like the others."""

    def __init__(self, samples: list[dict]):
        self.names = sorted(samples[0])
        x = np.array([_vector(s, self.names) for s in samples])
        self.forest = IsolationForest(n_estimators=200, random_state=0).fit(x)
        scores = [self.score(s) for s in samples]
        # IF scores live in about [0.3, 0.8]: a 1.5× margin over the baseline's top is already far out
        self.p50, self.threshold = _percentile(scores, 50), _percentile(scores, 99.5) * 1.5

    def score(self, f: dict) -> float:
        return float(-self.forest.score_samples(np.array([_vector(f, self.names)]))[0])


class MahalanobisBaseline(Baseline):
    """Round 2: full-covariance distance (Ledoit-Wolf shrinkage) on the standardised features; LOO threshold."""

    def __init__(self, samples: list[dict]):
        self.names = sorted(samples[0])
        v = np.array([_vector(s, self.names) for s in samples])
        self.mean, self.std = v.mean(0), np.maximum(v.std(0, ddof=1), 0.05)
        z = (v - self.mean) / self.std
        self.prec = LedoitWolf().fit(z).precision_
        loo = []
        for i in range(len(z)):
            rest = np.delete(z, i, 0)
            d = z[i] - rest.mean(0)
            loo.append(float(d @ LedoitWolf().fit(rest).precision_ @ d) / len(self.names))
        self.p50 = _percentile(loo, 50)
        self.threshold = max(_percentile(loo, 99.5) * 2, self.p50 * 6)

    def score(self, f: dict) -> float:
        z = (_vector(f, self.names) - self.mean) / self.std
        return float(z @ self.prec @ z) / len(self.names)


class EnsembleBaseline:
    """Round 2: the larger of z-score and autoencoder, each as score ÷ its own threshold."""

    def __init__(self, samples: list[dict]):
        self.a, self.b = fit_baseline(samples), fit_autoencoder(samples)
        self.threshold = 1.0

    def score(self, f: dict) -> float:
        return max(self.a.score(f) / self.a.threshold, self.b.score(f) / self.b.threshold)


# name: (fit, guarded learning, CUSUM (ref, h) on log(score / threshold); alert = 3-in-a-row OR CUSUM)
DETECTORS = {
    "zscore": (fit_baseline, False, None),
    "autoencoder": (fit_autoencoder, False, None),
    "iforest": (IForestBaseline, False, None),
    "zscore+learning": (fit_baseline, True, None),
    "autoencoder+learning": (fit_autoencoder, True, None),
    "mahalanobis": (MahalanobisBaseline, False, None),
    "ensemble": (EnsembleBaseline, False, None),
    "autoencoder+cusum(0.5,6)": (fit_autoencoder, False, (0.5, 6)),
    "autoencoder+cusum(0.7,4)": (fit_autoencoder, False, (0.7, 4)),
}


def run(fit, learn: bool, readings: list[dict], cusum: tuple[float, float] | None = None
        ) -> tuple[list[float], list[int]]:
    """Score readings after the baseline. Returns (score/threshold per reading, indices of raised alerts)."""
    base = readings[:BASELINE_N]
    learner = GuardedLearner(fit, base) if learn else None
    model = learner.model if learner else fit(base)
    rule, ratios, raised = AlertRule(3), [], []
    acc, cus_on, active = 0.0, False, False
    for i, f in enumerate(readings[BASELINE_N:], start=BASELINE_N):
        s = model.score(f)
        ratios.append(s / model.threshold)
        rule.update(s, model.threshold)
        if cusum:  # adds up small, persistent rises: readings above ref × threshold push it up
            ref, h = cusum
            acc = min(2 * h, max(0.0, acc + math.log(max(s, 1e-12) / model.threshold) - math.log(ref)))
            cus_on = acc > h if not cus_on else acc > h / 2
        now = rule.active or cus_on
        if now and not active:
            raised.append(i)
        active = now
        if learner and learner.observe(f, s, rule.active):
            model = learner.model
    return ratios, raised


# ---------- IMS ----------

def ims_units() -> list[dict]:
    units: dict[str, dict] = {}
    for t in (1, 2, 3):
        with open(RESULTS / f"ims_test{t}_indicators.csv") as fh:
            for r in csv.DictReader(fh):
                u = units.setdefault(r["unit_id"], {"unit": r["unit_id"], "failed": r["failed_with"] or None,
                                                    "times": [], "readings": []})
                u["times"].append(datetime.strptime(r["time"], "%Y.%m.%d.%H.%M.%S"))
                # the phone's 22 features when the CSV has them (notebook 02 since Dec 2026), else 4 indicators
                keys = [k for k in r if k.startswith("ph_")] or IMS_FEATURES
                u["readings"].append({k: float(r[k]) for k in keys})
    return list(units.values())


def ims_eval(fit, learn: bool, cusum=None) -> dict:
    leads, false_raises, weeks, pos, neg = {}, 0, 0.0, [], []
    for u in ims_units():
        ratios, raised = run(fit, learn, u["readings"], cusum)
        end = u["times"][-1]
        days_left = [(end - t).total_seconds() / 86400 for t in u["times"]]
        life = days_left[0]
        if u["failed"]:
            leads[u["unit"]] = round(days_left[raised[0]], 2) if raised else 0.0
            for d, r in zip(days_left[BASELINE_N:], ratios):
                (pos if d <= 0.1 * life else neg if d >= 0.5 * life else []).append(r)
        else:
            false_raises += sum(1 for i in raised if days_left[i] > 1.0)
            weeks += (life - 1.0) / 7
            neg += [r for d, r in zip(days_left[BASELINE_N:], ratios) if d > 1.0]
    return {"warning_days_before_failure": leads, "false_alarms_per_week_healthy": round(false_raises / weeks, 3),
            "roc_auc": round(roc_auc_score([1] * len(pos) + [0] * len(neg), pos + neg), 3)}


# ---------- simulator ----------

def _sim(fault: str, seed: int, **kw) -> tuple[list[dict], list[float]]:
    feats, sev = [], []
    for w in sim_run_to_failure(fault, seed=seed, **kw):
        feats.append(phone_features(w.x, w.y, w.z, w.fs, w.rpm)[0])
        sev.append(w.severity)
    return feats, sev


def sim_runs() -> dict:
    runs = {f"{f}#{s}": _sim(f, s) for f in ("bearing_outer", "bearing_inner", "imbalance", "looseness",
                                             "misalignment") for s in (0, 1)}
    runs["slow_bearing_outer#0"] = _sim("bearing_outer", 0, normal=40, developing=400)
    runs.update({f"healthy#{s}": _sim("none", s, normal=400, developing=0) for s in (0, 1)})
    return runs


def sim_eval(fit, learn: bool, runs: dict, cusum=None) -> dict:
    leads, false_raises, healthy_n, pos, neg = {}, 0, 0, [], []
    for name, (feats, sev) in runs.items():
        ratios, raised = run(fit, learn, feats, cusum)
        n = len(feats)
        if name.startswith("healthy"):
            false_raises += len(raised)
            healthy_n += n - BASELINE_N
        else:
            first_fault = next(i for i, s in enumerate(sev) if s > 0)
            false_raises += sum(1 for i in raised if i < first_fault)
            healthy_n += first_fault - BASELINE_N
            # readings left before failure when the first real alert came (1 reading = 1 minute on a phone)
            real = [i for i in raised if i >= first_fault]
            leads[name] = n - real[0] if real else 0
            alerted_at = sev[real[0]] if real else None
            leads[name + ":severity_at_alert"] = round(alerted_at, 3) if alerted_at is not None else None
        for i, r in enumerate(ratios, start=BASELINE_N):
            if sev[i] >= 0.2:
                pos.append(r)
            elif sev[i] == 0:
                neg.append(r)
    return {"readings_left_at_first_alert": leads,
            "false_alarms_per_week_healthy": round(false_raises / healthy_n * 10_080, 2),  # 1 reading/min
            "roc_auc": round(roc_auc_score([1] * len(pos) + [0] * len(neg), pos + neg), 3)}


def main() -> None:
    runs = sim_runs()
    report = {"baseline_readings": BASELINE_N, "detectors": {}}
    only = sys.argv[1:]  # optional detector names
    if only:
        report = json.loads((RESULTS / "anomaly_eval_report.json").read_text())
    for name, (fit, learn, cusum) in DETECTORS.items():
        if only and name not in only:
            continue
        report["detectors"][name] = {"ims": ims_eval(fit, learn, cusum), "sim": sim_eval(fit, learn, runs, cusum)}
        d = report["detectors"][name]
        print(f"{name:22s} IMS auc {d['ims']['roc_auc']:.3f} fa/wk {d['ims']['false_alarms_per_week_healthy']:6.2f} "
              f"warn {d['ims']['warning_days_before_failure']} | SIM auc {d['sim']['roc_auc']:.3f} "
              f"fa/wk {d['sim']['false_alarms_per_week_healthy']:6.2f}", file=sys.stderr)
    out = RESULTS / "anomaly_eval_report.json"
    out.write_text(json.dumps(report, indent=2))
    print(out)


if __name__ == "__main__":
    main()
