"""Window features for the diagnosis classifier: statistics + spectral bands (doc 04 §4, radial axis)
plus the physics rule measurements and scores (rules.py).

Used both for training (ml/spandan_ml imports this module) and live diagnosis, so the model always sees
features computed by the same code. Computed from raw windows on the server side; the phone's own
feature module (M1-07) is separate.
"""
import numpy as np
import scipy.signal as sps
from scipy.stats import skew

from app.analytics.bearings import fault_orders, lookup
from app.analytics.rules import _prominence, score_window
from app.analytics.signal import Spectrum, amplitude_spectrum, envelope, envelope_spectrum, kurtosis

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
    f.update(ses_evidence(y, fs, f.get("shaft_hz", rpm / 60), bearing_model))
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


# ---------- v3: squared envelope spectrum after cepstrum pre-whitening / spectral-kurtosis band ----------
# Smith & Randall's CWRU benchmark (MSSP 2015): cepstrum pre-whitening (CPW) followed by the squared envelope
# spectrum (SES) diagnosed the most records, spectral-kurtosis band selection came close. Both are scale-free and
# need no training. Ball faults stay the hardest case there too.

def is_ses_feature(name: str) -> bool:
    return name.startswith("ses_")


# Generic statistics with no bearing physics in them. On bearings never seen in training they can hurt (an honest
# CWRU re-evaluation found adding them lowered unseen-bearing accuracy); the "physics-only" candidates drop them.
GENERIC = {"crest", "kurtosis", "skew", "spectral_centroid", "spectral_flatness", "env_to_rms"}


def is_generic_feature(name: str) -> bool:
    return name.startswith("band_") or name in GENERIC


def cpw(x: np.ndarray) -> np.ndarray:
    """Cepstrum pre-whitening (real-cepstrum liftering to zero = unit spectral magnitude, phase kept): removes
    shaft harmonics and resonance colouring so weak repetitive impacts stand out."""
    spec = np.fft.rfft(np.asarray(x, dtype=float) - np.mean(x))
    return np.fft.irfft(spec / (np.abs(spec) + 1e-12), n=len(x))


def squared_envelope_spectrum(x: np.ndarray, fs: float) -> Spectrum:
    env2 = np.abs(sps.hilbert(x)) ** 2
    return amplitude_spectrum(env2 - env2.mean(), fs)


# Candidate demodulation bands for spectral-kurtosis selection: each ≥ 3× BPFI wide (Randall), inside 0.45 fs.
SK_BANDS = [(100, 600), (400, 900), (700, 1200), (1000, 1440), (100, 1100), (500, 1440)]


def sk_band(x: np.ndarray, fs: float) -> tuple[float, float]:
    """The candidate band whose envelope is most impulsive (a coarse, fixed kurtogram)."""
    best, band = -np.inf, SK_BANDS[0]
    for lo, hi in SK_BANDS:
        if hi > 0.45 * fs:
            continue
        xb = sps.sosfiltfilt(sps.butter(4, [lo, hi], btype="bandpass", fs=fs, output="sos"), x)
        k = kurtosis(np.abs(sps.hilbert(xb)))
        if k > best:
            best, band = k, (lo, hi)
    return band


def ses_evidence(y: np.ndarray, fs: float, f1: float, bearing_model: str) -> dict[str, float]:
    """Evidence at each fault's rate in two SES views ("cpw": pre-whitened full band, "sk": most impulsive band):
    mean log prominence of the 1st–3rd harmonics, the 1st harmonic alone, sidebands (inner race ± shaft, ball
    ± cage), and ball-vs-race contrasts."""
    b = lookup(bearing_model)
    if b is None or f1 <= 0:
        return {}
    o = fault_orders(b)
    x = np.asarray(y, dtype=float) - np.mean(y)
    lo, hi = sk_band(x, fs)
    xb = sps.sosfiltfilt(sps.butter(4, [lo, hi], btype="bandpass", fs=fs, output="sos"), x)
    rates = {"bpfo": o.bpfo * f1, "bpfi": o.bpfi * f1, "bsf2": 2 * o.bsf * f1, "bsf": o.bsf * f1, "ftf": o.ftf * f1}
    out: dict[str, float] = {}
    for src, ses in (("cpw", squared_envelope_spectrum(cpw(x), fs)), ("sk", squared_envelope_spectrum(xb, fs))):
        lp = lambda f: float(np.log(max(_prominence(ses, f)[1], 1e-3)))  # noqa: E731
        for name, rate in rates.items():
            h = [lp(k * rate) for k in (1, 2, 3)] if name not in ("ftf",) else [lp(rate)]
            out[f"ses_{src}_{name}"] = float(np.mean(h))
            out[f"ses_{src}_{name}_1x"] = h[0]
        out[f"ses_{src}_bpfi_sb"] = float(np.mean([lp(rates["bpfi"] - f1), lp(rates["bpfi"] + f1)]))
        out[f"ses_{src}_bsf2_sb"] = float(np.mean([lp(rates["bsf2"] - rates["ftf"]), lp(rates["bsf2"] + rates["ftf"])]))
        out[f"ses_{src}_ball_vs_outer"] = out[f"ses_{src}_bsf2"] - out[f"ses_{src}_bpfo"]
        out[f"ses_{src}_ball_vs_inner"] = out[f"ses_{src}_bsf2"] - out[f"ses_{src}_bpfi"]
        out[f"ses_{src}_inner_vs_outer"] = out[f"ses_{src}_bpfi"] - out[f"ses_{src}_bpfo"]
    return {k: round(v, 4) for k, v in out.items()}

