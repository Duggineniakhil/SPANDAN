"""Window features for the diagnosis classifier: statistics + spectral bands (doc 04 §4, radial axis)
plus the physics rule measurements and scores (rules.py).

Used both for training (ml/spandan_ml imports this module) and live diagnosis, so the model always sees
features computed by the same code. Computed from raw windows on the server side; the phone's own
feature module (M1-07) is separate.
"""
import numpy as np
from scipy.stats import skew

from app.analytics.bearings import fault_orders, lookup
from app.analytics.rules import _prominence, score_window
from app.analytics.signal import amplitude_spectrum, envelope, envelope_spectrum, kurtosis

BANDS = [(0, 25), (25, 75), (75, 150), (150, 300), (300, 600), (600, 1000), (1000, 1600)]

# Kept for reports but not given to the classifier: absolute levels depend on the machine, sensor
# mounting and (in CWRU) on the recording rate. CWRU's normal data was recorded at a different rate
# than its fault data, so after resampling its noise floor differs, and a model could learn that
# instead of the fault physics. Speed would leak the motor load. Only scale-free features are used.
NOT_FOR_MODEL = {"rms", "peak", "env_rms", "amp_1x", "amp_2x", "amp_3x", "shaft_hz"}


def windows(x: np.ndarray, fs: int, seconds: float = 2.0, hop_seconds: float = 1.0) -> list[np.ndarray]:
    n, hop = int(fs * seconds), int(fs * hop_seconds)
    return [x[i:i + n] for i in range(0, len(x) - n + 1, hop)]


def window_features(y: np.ndarray, fs: int, *, rpm: float, bearing_model: str) -> dict[str, float]:
    y = np.asarray(y, dtype=float) - np.mean(y)
    rms = float(np.sqrt(np.mean(y * y)))
    peak = float(np.max(np.abs(y)))
    spec = amplitude_spectrum(y, fs)
    total = float(np.sum(spec.amp ** 2)) or 1e-12
    f: dict[str, float] = {
        "rms": rms, "peak": peak, "crest": peak / rms if rms else 0.0,
        "kurtosis": kurtosis(y), "skew": float(skew(y)),
        "env_rms": float(np.sqrt(np.mean(envelope(y, fs) ** 2))),
        "spectral_centroid": float(np.sum(spec.freqs * spec.amp ** 2) / total),
        "spectral_flatness": float(np.exp(np.mean(np.log(spec.amp ** 2 + 1e-20))) / np.mean(spec.amp ** 2 + 1e-20)),
    }
    for lo, hi in BANDS:
        m = (spec.freqs >= lo) & (spec.freqs < hi)
        f[f"band_{lo}_{hi}"] = float(np.sum(spec.amp[m] ** 2) / total)  # share of energy: scale-free
    report = score_window(y, fs, rpm=rpm, bearing_model=bearing_model)
    f.update({k: float(v) for k, v in report.features().items()})
    f["env_to_rms"] = f["env_rms"] / rms if rms else 0.0
    f.update(bearing_detail(y, fs, f.get("shaft_hz", rpm / 60), bearing_model))
    if "env_prom_bearing_ball" in f:  # v1's commonest ball error was "outer": give the tree the ratio directly
        f["ball_vs_outer"] = float(np.log((f["env_prom_bearing_ball"] + 1e-3) / (f["env_prom_bearing_outer"] + 1e-3)))
        f["ball_vs_inner"] = float(np.log((f["env_prom_bearing_ball"] + 1e-3) / (f["env_prom_bearing_inner"] + 1e-3)))
    return f


# Features added for diagnosis v2; diagnosis v1 was trained without them (ml/spandan_ml/diagnosis.py).
V2_FEATURES = {"env_kurtosis", "env_prom_bsf_1x", "env_prom_ftf", "env_prom_bpfo_2x", "env_prom_bpfi_2x",
               "env_prom_bsf_4x", "ball_vs_outer", "ball_vs_inner"}


def added_in_v2(name: str) -> bool:
    return name in V2_FEATURES or name.startswith("envb")


# Extra envelope bands: at 3.2 kHz the classic high-frequency resonance is gone, so look in two more bands.
DETAIL_BANDS = [(300, 800), (800, 1400)]


def bearing_detail(y: np.ndarray, fs: int, f1: float, bearing_model: str) -> dict[str, float]:
    """Finer bearing features, added for diagnosis v2 (ball faults were the weakest class in v1, mostly
    mistaken for outer race). All scale-free: peak prominences over the local noise floor and shape.
      * ball spin 1×BSF and cage (FTF) rate: a damaged ball hits once per spin and is carried by the cage
      * 2nd harmonics of BPFO / BPFI and 4×BSF as continuous values (v1 only counted them over a threshold)
      * the same fault peaks in two more demodulation bands
      * envelope kurtosis: how impulsive the impacts are
    """
    b = lookup(bearing_model)
    if b is None or f1 <= 0:
        return {}
    o = fault_orders(b)
    env = envelope_spectrum(y, fs)
    out: dict[str, float] = {
        "env_kurtosis": kurtosis(envelope(y, fs)),
        "env_prom_bsf_1x": _prominence(env, o.bsf * f1)[1],
        "env_prom_ftf": _prominence(env, o.ftf * f1)[1],
        "env_prom_bpfo_2x": _prominence(env, 2 * o.bpfo * f1)[1],
        "env_prom_bpfi_2x": _prominence(env, 2 * o.bpfi * f1)[1],
        "env_prom_bsf_4x": _prominence(env, 4 * o.bsf * f1)[1],
    }
    for lo, hi in DETAIL_BANDS:
        if hi > 0.45 * fs:
            continue
        eb = envelope_spectrum(y, fs, (lo, hi))
        for name, order in (("bpfo", o.bpfo), ("bpfi", o.bpfi), ("bsf_2x", 2 * o.bsf)):
            out[f"envb{lo}_{name}"] = _prominence(eb, order * f1)[1]
    return {k: float(round(v, 4)) for k, v in out.items()}
