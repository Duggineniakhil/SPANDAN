"""Loaders and pipelines on small fake datasets laid out like the Kaggle mirrors (no downloads)."""
import csv
import json
from datetime import datetime, timedelta

import joblib
import numpy as np
import pytest
from scipy.io import savemat

from spandan_ml import cwru, ims
from spandan_ml.diagnosis import predict_top3
from spandan_ml.features import window_features, windows
from spandan_ml.pipelines import run_cwru, run_ims

from app.sim.vibration import generate_window  # noqa: E402  (backend, via spandan_ml)

SIM_FAULT = {"normal": "none", "bearing_inner": "bearing_inner", "bearing_outer": "bearing_outer",
             "bearing_ball": "bearing_ball"}
FIRST = {"bearing_inner": 105, "bearing_ball": 118, "bearing_outer": 130}


def _mat(path, number, label, hp, fs=12000, seconds=6.0, seed=0, stray=None):
    rpm = cwru.RPM_BY_LOAD[hp]
    w = generate_window(SIM_FAULT[label], 0.5, rpm=rpm, fs=fs, seconds=seconds, seed=seed)
    data = {f"X{number:03d}_DE_time": w.y[:, None], f"X{number:03d}_FE_time": w.x[:, None],
            f"X{number:03d}RPM": np.array([[rpm]])}
    if stray:
        data[f"X{stray:03d}_DE_time"] = w.z[:, None]
    savemat(path, data)


@pytest.fixture(scope="module")
def cwru_root(tmp_path_factory):
    """Mirror A: numbered files (with 99.mat carrying a stray X098 channel, normal at 48 kHz).
    Mirror B style names for the faults: IR007_0.mat … in a 12k_DE folder."""
    root = tmp_path_factory.mktemp("cwru")
    (root / "numbered").mkdir()
    (root / "12k_DE").mkdir()
    for hp in range(4):
        _mat(root / "numbered" / f"{97 + hp}.mat", 97 + hp, "normal", hp, fs=48000, seconds=3.0, seed=hp,
             stray=98 if hp == 2 else None)
        for label, first in FIRST.items():
            code = {"bearing_inner": "IR007", "bearing_ball": "B007", "bearing_outer": "OR007@6"}[label]
            _mat(root / "12k_DE" / f"{code}_{hp}.mat", first + hp, label, hp, seed=10 * hp + first)
    (root / "numbered" / "readme.mat").write_bytes(b"not a mat file")  # must be skipped, not crash
    return root


def test_cwru_discovery_labels_loads_and_rates(cwru_root):
    recs = cwru.discover(cwru_root)
    assert len(recs) == 16
    by = {(r.label, r.load_hp): r for r in recs}
    assert by[("bearing_outer", 2)].fault_size == "007@6" and by[("bearing_outer", 2)].label_source == "filename"
    assert by[("normal", 0)].label_source == "cwru_number"
    assert all(by[("normal", hp)].fs == 48000 for hp in range(4))  # measured from the signal
    assert all(r.fs == 12000 for r in recs if r.label != "normal")
    assert by[("normal", 2)].key == "X099_DE_time"  # not the stray X098 channel
    assert by[("bearing_inner", 3)].rpm == 1730
    assert len({r.recording_id for r in recs}) == 16


def test_number_table_is_consistent():
    assert cwru.NUMBERS[105][:3] == ("bearing_inner", "007", 0)
    assert cwru.NUMBERS[121][:3] == ("bearing_ball", "007", 3)
    assert cwru.NUMBERS[197][:3] == ("bearing_outer", "014@6", 0)
    assert cwru.NUMBERS[3001][3] == 12000 and cwru.NUMBERS[109][3] == 48000


def test_resampling_keeps_frequency(cwru_root):
    rec = next(r for r in cwru.discover(cwru_root) if r.label == "normal")
    y = cwru.load(rec)
    assert len(y) == pytest.approx(3.0 * 3200, abs=2)
    from app.analytics.signal import amplitude_spectrum
    f, _ = amplitude_spectrum(y, 3200).peak(rec.rpm / 60, 2)
    assert f == pytest.approx(rec.rpm / 60, abs=0.6)


def test_window_features_are_finite():
    w = generate_window("bearing_outer", 0.5, rpm=1797, seconds=2, seed=1)
    f = window_features(w.y, 3200, rpm=1797, bearing_model="6205")
    assert len(f) > 30 and all(np.isfinite(v) for v in f.values())
    assert f["rule_bearing_outer"] > 0.5
    assert len(windows(np.zeros(3200 * 6), 3200, 2.0, 1.0)) == 5


def test_v2_bearing_features_point_at_the_damaged_part():
    # ball faults were v1's weakest class (mostly called outer); the v2 ratios must separate them
    f = {fault: window_features(generate_window(fault, 0.6, rpm=1797, seconds=2, seed=3).y, 3200, rpm=1797,
                                bearing_model="6205")
         for fault in ("bearing_ball", "bearing_outer", "bearing_inner", "none")}
    assert f["bearing_ball"]["ball_vs_outer"] > 1 > f["bearing_outer"]["ball_vs_outer"] + 2
    assert f["bearing_ball"]["ball_vs_inner"] > 1 > f["bearing_inner"]["ball_vs_inner"] + 2
    assert f["bearing_ball"]["envb800_bsf_2x"] > 3 * f["none"]["envb800_bsf_2x"]
    assert all(np.isfinite(v) for d in f.values() for v in d.values())


def test_v1_keeps_its_features_and_compare_needs_a_real_win():
    from spandan_ml.diagnosis import V2, VERSION, build_dataset, compare
    rows = [{"features": window_features(generate_window(fault, 0.5, seconds=2, seed=i).y, 3200, rpm=2880,
                                         bearing_model="6205"),
             "label": fault, "recording_id": f"{fault}{i}", "load_hp": i} for fault in ("none", "bearing_ball")
            for i in range(2)]
    v1, v2 = build_dataset(rows, VERSION), build_dataset(rows, V2)
    assert len(v1.feature_names) == 25 and "ball_vs_outer" not in v1.feature_names  # served artifact unchanged
    assert set(v1.feature_names) < set(v2.feature_names) and "ball_vs_outer" in v2.feature_names

    def rep(version, lolo, g5):
        return {"version": version, "leave_one_load_out": {"accuracy": lolo, "macro_f1": lolo},
                "grouped_5fold_by_recording": {"accuracy": g5, "macro_f1": g5}}
    assert compare(rep(VERSION, .874, .849), rep(V2, .91, .86))["use"] == V2
    assert compare(rep(VERSION, .874, .849), rep(V2, .874, .90))["use"] == VERSION   # no gain on the main split
    assert compare(rep(VERSION, .874, .849), rep(V2, .92, .82))["use"] == VERSION    # lost on the other view


def test_cwru_pipeline_end_to_end(cwru_root, tmp_path):
    report = run_cwru(str(cwru_root), str(tmp_path), window_s=2.0, hop_s=1.0, max_windows=4, n_jobs=1)
    for key in ("leave_one_load_out", "grouped_5fold_by_recording", "rules_only"):
        assert report[key]["accuracy"] >= 0.9, (key, report[key])
        assert (tmp_path / f"confusion_{key}.png").exists()
    assert report["n_recordings"] == 16
    saved = json.loads((tmp_path / "diagnosis-hgb-v1_report.json").read_text())
    assert saved["classes"] == ["bearing_ball", "bearing_inner", "bearing_outer", "normal"]
    v3 = json.loads((tmp_path / "diagnosis-hgb-v3_report.json").read_text())
    assert len(v3["features"]) > len(saved["features"])
    assert report["comparison"]["served"] == "diagnosis-ens-v3"
    assert [c["new"] for c in report["comparison"]["candidates"]] == ["diagnosis-hgb-v3", "diagnosis-rf-v3"]
    assert "skipped" not in report["comparison"] and not (tmp_path / "diagnosis-hgb-v2_report.json").exists()
    lolo = report["leave_one_load_out"]
    assert lolo["per_alert"]["windows_per_alert"] == 3 and lolo["per_alert"]["n"] < lolo["n"]
    assert 0 <= lolo["missed_fault_rate"] <= 1
    assert (tmp_path / "diagnosis_comparison.json").exists() and (tmp_path / "confusion_rules_only_v3.png").exists()
    assert 0 <= lolo["false_alarm_rate"] <= 1
    ens = joblib.load(tmp_path / "diagnosis-ens-v3.joblib")
    w = generate_window("bearing_outer", 0.5, rpm=1772, fs=12000, seconds=2, seed=7)
    assert predict_top3(ens, window_features(cwru.resample_to(w.y, 12000), 3200, rpm=1772, bearing_model="6205"))[0]["fault"] == "bearing_outer"
    manifest = list(csv.DictReader((tmp_path / "cwru_manifest.csv").open()))
    assert len(manifest) == 16

    art = joblib.load(tmp_path / "diagnosis-hgb-v1.joblib")
    assert art["sklearn_version"] and art["fs"] == 3200
    # a new recording made like the training data (12 kHz, then resampled to 3.2 kHz)
    assert not {"rms", "peak", "shaft_hz"} & set(art["feature_names"])  # scale-free inputs only
    for fault, label, fs in (("bearing_inner", "bearing_inner", 12000), ("bearing_outer", "bearing_outer", 12000),
                             ("none", "normal", 48000)):
        w = generate_window(fault, 0.5, rpm=1772, fs=fs, seconds=2, seed=99)
        y = cwru.resample_to(w.y, fs)
        top = predict_top3(art, window_features(y, 3200, rpm=1772, bearing_model="6205"))
        assert top[0]["fault"] == label and len(top) == 3, top


def test_long_window_candidate_is_trained_and_compared(cwru_root, tmp_path):
    report = run_cwru(str(cwru_root), str(tmp_path), max_windows=4, long_window_s=2.5, settled=True, n_jobs=1)
    assert report["comparison"]["served"] == "diagnosis-ens-v3"
    assert [c["new"] for c in report["comparison"]["candidates"]][0] == "diagnosis-hgb-v2"
    assert report["comparison"]["candidates"][-1]["new"] == "diagnosis-hgb-v1-w5"
    art = joblib.load(tmp_path / "diagnosis-hgb-v1-w5.joblib")
    assert art["window_s"] == 2.5 and art["feature_names"] == joblib.load(tmp_path / "diagnosis-hgb-v1.joblib")["feature_names"]
    assert (tmp_path / "confusion_leave_one_load_out_w5.png").exists()


def test_ses_evidence_points_at_the_damaged_part():
    # cepstrum pre-whitening + squared envelope spectrum (Smith & Randall 2015), and the spectral-kurtosis band
    f = {fault: window_features(generate_window(fault, 0.5, rpm=1797, seconds=2, seed=4).y, 3200, rpm=1797,
                                bearing_model="6205")
         for fault in ("bearing_ball", "bearing_outer", "bearing_inner", "none")}
    for src in ("cpw", "sk"):
        assert f["bearing_ball"][f"ses_{src}_ball_vs_outer"] > 1 > 0 > f["bearing_outer"][f"ses_{src}_ball_vs_outer"]
        assert f["bearing_inner"][f"ses_{src}_inner_vs_outer"] > 0.5 > f["bearing_outer"][f"ses_{src}_inner_vs_outer"]
        assert f["bearing_outer"][f"ses_{src}_bpfo"] > f["none"][f"ses_{src}_bpfo"] + 1


def test_physics_only_candidates_drop_generic_statistics():
    from spandan_ml.diagnosis import ENS4P, V3, V4P, build_dataset
    rows = [{"features": window_features(generate_window(fault, 0.5, seconds=2, seed=i).y, 3200, rpm=2880,
                                         bearing_model="6205"),
             "label": fault, "recording_id": f"{fault}{i}", "load_hp": i} for fault in ("none", "bearing_ball")
            for i in range(2)]
    v3, v4p, e4p = (build_dataset(rows, v).feature_names for v in (V3, V4P, ENS4P))
    gone = set(v3) - set(v4p)
    assert v4p == e4p and gone and all(n.startswith("band_") or n in {"crest", "kurtosis", "skew", "spectral_centroid",
                                                                     "spectral_flatness", "env_to_rms"} for n in gone)
    assert "env_prom_bearing_ball" in v4p and "ses_cpw_bsf2" in v4p


def test_false_alarms_block_a_candidate():
    from spandan_ml.diagnosis import ENS3, V3, _metrics, pick
    assert _metrics(["normal", "normal", "bearing_ball"], ["bearing_ball", "normal", "bearing_ball"],
                    ["bearing_ball", "normal"])["false_alarm_rate"] == 0.5

    def rep(version, acc, fa):
        main = {"accuracy": acc, "macro_f1": acc, "missed_fault_rate": 0.0, "false_alarm_rate": fa,
                "per_alert": {"accuracy": acc}}
        return {"version": version, "leave_one_load_out": main,
                "grouped_5fold_by_recording": {"accuracy": 0.9, "macro_f1": 0.9}}
    assert pick(rep(V3, 0.936, 0.0), [rep(ENS3, 0.95, 0.02)])["use"] == V3
    assert pick(rep(V3, 0.936, 0.0), [rep(ENS3, 0.95, 0.0)])["use"] == ENS3


def test_v3_adds_ses_features_only():
    from spandan_ml.diagnosis import V3, V3_RF, VERSION, build_dataset
    rows = [{"features": window_features(generate_window(fault, 0.5, seconds=2, seed=i).y, 3200, rpm=2880,
                                         bearing_model="6205"),
             "label": fault, "recording_id": f"{fault}{i}", "load_hp": i} for fault in ("none", "bearing_ball")
            for i in range(2)]
    v1, v3, rf = (build_dataset(rows, v).feature_names for v in (VERSION, V3, V3_RF))
    assert len(v1) == 25 and v3 == rf and set(v1) < set(v3)
    assert all(n.startswith("ses_") for n in set(v3) - set(v1)) and "ball_vs_outer" not in v3


def test_fault_size_split_keeps_each_bearing_on_one_side():
    from spandan_ml.diagnosis import Dataset, fault_size_groups
    meta = [{"fault_size": z} for z in ("007", "014@6", "021", "007@3", "", "", "", "")]
    ds = Dataset(np.zeros((8, 1)), np.array(["b"] * 4 + ["normal"] * 4), np.arange(8).astype(str),
                 np.array([0, 0, 0, 0, 0, 1, 2, 3]), ["x"], meta)
    g = fault_size_groups(ds)
    assert list(g[:4]) == ["007", "014", "021", "007"]          # @position ignored: same size, different bearing
    assert list(g[4:]) == ["007", "014", "021", "007"]          # the one healthy bearing spread by load
    one = Dataset(ds.X, ds.y, ds.recording, ds.load, ds.feature_names, [{"fault_size": "007"}] * 8)
    assert fault_size_groups(one) is None


def test_alerts_group_non_overlapping_windows_of_one_recording():
    from spandan_ml.diagnosis import alert_groups
    rec = np.array(["a"] * 9 + ["b"] * 3)
    win = np.array(list(range(9)) + [0, 1, 2])
    assert alert_groups(rec, win, step=2) == [[0, 2, 4], [6, 8], [9, 11]]   # windows 0,2,4 | 6,8 of a; 0,2 of b
    assert alert_groups(rec, win, step=1, size=3)[:3] == [[0, 1, 2], [3, 4, 5], [6, 7, 8]]


def test_candidate_missing_more_faults_is_not_served():
    from spandan_ml.diagnosis import LONG, V2, VERSION, _metrics, pick
    m = _metrics(["bearing_ball", "bearing_ball", "normal"], ["normal", "bearing_ball", "normal"],
                 ["bearing_ball", "normal"])
    assert m["missed_fault_rate"] == 0.5

    def rep(version, acc, missed, alert):
        main = {"accuracy": acc, "macro_f1": acc, "missed_fault_rate": missed, "per_alert": {"accuracy": alert}}
        return {"version": version, "leave_one_load_out": main,
                "grouped_5fold_by_recording": {"accuracy": 0.85, "macro_f1": 0.82}}
    v1 = rep(VERSION, 0.874, 0.0, 0.90)
    out = pick(v1, [rep(V2, 0.95, 0.02, 0.95), rep(LONG, 0.91, 0.0, 0.93)])
    assert [c["use"] for c in out["candidates"]] == [VERSION, LONG] and out["use"] == LONG
    assert pick(v1, [rep(LONG, 0.91, 0.0, 0.88)])["use"] == VERSION   # worse per alert


def test_predict_returns_unknown_when_unsure(cwru_root, tmp_path):
    run_cwru(str(cwru_root), str(tmp_path), max_windows=3, n_jobs=1)
    art = joblib.load(tmp_path / "diagnosis-hgb-v1.joblib")
    art["unknown_below"] = 1.01  # nothing can be that confident
    assert predict_top3(art, {})[0]["fault"] == "unknown"


# ---------- IMS ----------

@pytest.fixture(scope="module")
def ims_root(tmp_path_factory):
    root = tmp_path_factory.mktemp("ims")
    t0 = datetime(2004, 2, 12, 10, 32, 39)
    for folder, channels in (("1st_test", 8), ("2nd_test", 4), ("4th_test/txt", 4)):
        d = root / folder
        d.mkdir(parents=True)
        for i in range(3):
            w = generate_window("bearing_outer" if i == 2 else "none", 0.6, rpm=2000, fs=20000, seconds=0.25,
                               bearing="ZA-2115", seed=i)
            data = np.column_stack([w.y if c == 0 else w.x for c in range(channels)])
            np.savetxt(d / (t0 + timedelta(minutes=10 * i)).strftime("%Y.%m.%d.%H.%M.%S"), data, fmt="%.4f",
                       delimiter="\t")
    return root


def test_ims_discovery(ims_root):
    sets = ims.discover(ims_root)
    assert [s.number for s in sets] == [1, 2, 3]  # "4th_test" is set 3
    assert all(len(s.snapshots) == 3 for s in sets)
    assert sets[0].times()[1] - sets[0].times()[0] == timedelta(minutes=10)
    snap = ims.load_snapshot(sets[0].snapshots[0])
    assert snap.shape[1] == 8 and len(ims.bearing_signal(snap, 1, 4)) == snap.shape[0]


def test_ims_pipeline_writes_indicators(ims_root, tmp_path):
    paths = run_ims(str(ims_root), str(tmp_path), n_jobs=1)
    assert [p.name for p in paths] == [f"ims_test{n}_indicators.csv" for n in (1, 2, 3)]
    rows = list(csv.DictReader(paths[1].open()))
    assert len(rows) == 3 * 4
    b1 = [r for r in rows if r["bearing"] == "1"]
    assert b1[0]["failed_with"] == "bearing_outer" and b1[0]["unit_id"] == "ims-2-b1"
    assert float(b1[2]["kurtosis_raw"]) > float(b1[0]["kurtosis_raw"])  # the faulty snapshot is impulsive


def test_training_refuses_a_different_sklearn(monkeypatch, tmp_path):
    import sklearn

    from spandan_ml import pinned_sklearn
    assert pinned_sklearn() == sklearn.__version__  # local env matches the pin
    monkeypatch.setattr(sklearn, "__version__", "0.0.1")
    with pytest.raises(RuntimeError, match="pinned"):
        run_cwru(str(tmp_path), str(tmp_path))


# ---------- RUL evaluation (M2-25) ----------

def test_rul_evaluation_leave_one_bearing_out():
    from app.analytics.rul import RulConfig
    from spandan_ml.rul_eval import FAILED, evaluate

    rng = np.random.default_rng(0)
    series = {}
    for k, unit in enumerate([(t, b) for t in (1, 2, 3) for b in range(1, 5)]):
        t = np.arange(0, 6, 1 / 144)
        if unit in FAILED:  # degrades from day 3, fails at the end at ratio ~ 4-6
            g = np.log(4 + k % 3) / 3
            r = np.where(t < 3, 1.0, np.exp(g * (t - 3)))
        else:
            r = np.ones_like(t)
        series[unit] = {"t_days": t, "ratio": r * np.exp(0.02 * rng.standard_normal(len(t))),
                        "failed_with": "bearing_outer" if unit in FAILED else ""}
    rep = evaluate(series, RulConfig(n_boot=100), step=24)
    a = rep["all_points_after_onset"]
    assert a["n_predicted"] > 0 and a["mae_days"] < 1.0 and a["low_bound_safe"] >= 0.8
    assert all(u["onset_days"] is not None for u in rep["units"].values())
    assert all(h["onset_days_before_test_end"] is None for h in rep["healthy_bearings"].values())
    assert rep["life_checkpoints"]["life_50"]["no_degradation"] == 4  # before day 3 nothing is predicted


# ---------- C4 replay sessions (M2-34) ----------

def test_cwru_to_c4_session(cwru_root, tmp_path):
    from app.replay.sources import c4_windows, read_meta

    from spandan_ml.c4 import cwru_session
    path = cwru_session(cwru_root, tmp_path, load=1, fault="bearing_outer", size="007")
    meta = read_meta(path)
    assert meta["fs"] == 3200 and meta["bearing_model"] == "6205-2RS" and meta["unit"] == "cwru-load1"
    labels = [w["label"] for w in meta["windows"]]
    assert labels[0] == "normal" and labels[-1] == "bearing_outer"
    assert labels == sorted(labels, key=lambda lb: lb != "normal")  # all normal first, then the fault
    assert meta["recordings"][0] == "98.mat"  # the same load's normal recording comes first
    w = next(c4_windows(path))
    assert len(w.y) == 2 * 3200 and np.std(w.x) > 0 and not np.any(w.z)  # DE → y, FE → x
    with pytest.raises(SystemExit):
        cwru_session(cwru_root, tmp_path, fault="bearing_outer", size="021")


def test_ims_to_c4_session(ims_root, tmp_path):
    from app.replay.sources import c4_windows, read_meta

    from spandan_ml.c4 import ims_session
    path = ims_session(ims_root, tmp_path, test=1, bearing=3)
    meta = read_meta(path)
    assert meta["unit"] == "ims-1-b3" and meta["failed"] == "bearing_inner" and meta["interval_s"] == 600
    assert [w["severity"] for w in meta["windows"]] == [0.0, 0.5, 1.0]  # fraction of life
    w = list(c4_windows(path))
    assert len(w) == 3 and len(w[0].y) == 800 and np.std(w[0].x) > 0  # set 1 has x and y channels
    healthy = read_meta(ims_session(ims_root, tmp_path, test=2, bearing=2))
    assert {w["label"] for w in healthy["windows"]} == {"normal"}


def test_anomaly_eval_alerts_on_a_growing_fault_not_before():
    from spandan_ml.anomaly_eval import BASELINE_N, _sim, run
    from app.replay.phone import fit_autoencoder
    feats, sev = _sim("bearing_outer", 0, normal=40, developing=30)
    _, raised = run(fit_autoencoder, False, feats)
    first_fault = next(i for i, s in enumerate(sev) if s > 0)
    assert raised and all(i >= first_fault for i in raised) and BASELINE_N < first_fault
