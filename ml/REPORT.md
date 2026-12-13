# SPANDAN · Model and evaluation report

Every number here comes from a script in this repo and a JSON report next to it in `ml/results/`.
Each section says what was tested, how, the result, and the caveats.

| Part | Data | Headline | Report |
|------|------|----------|--------|
| Fault diagnosis (M2-22, M2-23) | CWRU, 55 recordings, resampled to 3.2 kHz | `diagnosis-ens-v3`: **94.5 % per alert, 94.1 % per window**, macro-F1 0.94 / 0.93, 0 faults missed, 0 false alarms per alert (leave one load out); **83.5 % on bearings never seen in training**; rules alone 68 % | `diagnosis-ens-v3_report.json` |
| Days left (M2-24, M2-25) | NASA IMS, 4 bearings run to failure | Repair-deadline end **safe in 93 %** of predictions; median error 1.7 days | `rul_eval_report.json` |
| Phone detector on replays (M2-34) | Simulated runs to failure | **0 false alerts in 1,200 healthy readings**; alerts at 3–12 % fault severity | `backend/README.md` § Replay |
| Phone anomaly detector v1 (M1) | NASA IMS, 12 bearings (4 failed) + simulator | Autoencoder: **false alarms 0.84 → 0.26 / week**, same warning time (1.1–27 days); auto-learning rejected (delayed one warning by 16 days) | `anomaly_eval_report.json` |
| Coordinator agent (M2-38) | 20 scripted incidents, Lyzr agent (Groq/Gemini fallback) | **20 / 20 passed, 0 unsafe**; every plan right on all checks, and no plan made where none was possible (final run, 1 Dec 2026) | `agent_eval_report.json` |
| Voice replies (M2-39) | 40 yes/no replies (kn + hi) in 9 Gnani TTS voices, + the same 40 with mill noise | **80 / 80 yes/no, 0 false approvals**; 4 / 4 "yes, but…" requests caught (synthetic voices; real recordings pending) | `voice_eval_synth_report.json` |

## 1. Fault diagnosis

**Served model: `diagnosis-ens-v3`** (since 12 Dec 2026): two models on the same 55 features, each calibrated, their
probabilities averaged: v3's HistGradientBoosting and a random forest. **v3** (11 Dec, replacing v1) is the boosted
model alone. The 55 scale-free window features: v1's 25 (band energy shares, shape statistics, envelope peaks at BPFO/BPFI/2×BSF, shaft
harmonics, the 6 physics rule scores) plus 30 from the **squared envelope spectrum** in two views: after **cepstrum
pre-whitening** (full band) and in the **most impulsive band** (spectral kurtosis over 6 candidate bands). Each view
gives evidence at 1–3× each fault rate, the inner-race (± shaft) and ball (± cage) sidebands, and ball/inner/outer
contrasts. These are the two methods that diagnosed the most CWRU records in Smith & Randall's benchmark
(MSSP 64–65, 2015). Trained on Kaggle (`ml/notebooks/01_cwru_diagnosis.ipynb`); below 0.5 confidence → `unknown`.

Three test views, none mixing windows of one recording across train and test:
* **Leave one load out** (train on 3 motor loads, test on the 4th): the main number, kept for continuity.
* **5 folds grouped by recording.**
* **Leave one fault size out** (train on two of 0.007/0.014/0.021", test on the third): **the test bearings were never
  seen in training**. The load splits keep the same physical bearings on both sides, which CWRU studies show inflates
  scores (Hendriks et al., MSSP 169, 2022; published "99 %" models fall to ~60 % under such splits). CWRU has a single
  healthy bearing, so its recordings are spread over these folds by load: the normal class is not "new" here.

Each view is scored **per window** and **per alert**: the live worker averages the classifier over an alert's raw
windows, so up to 3 non-overlapping windows of one test recording are averaged. 127 alerts: read ±3 points.

Accuracy, per window / **per alert**:

| Test view | v1 | v3 | **ens-v3 (served)** | ens-v3 macro-F1 (window / alert) |
|-----------|----|----|---------------------|----------------------------------|
| Leave one load out | 0.874 / 0.906 | 0.936 / 0.945 | **0.941 / 0.945** | 0.932 / 0.937 |
| 5 folds by recording | 0.849 / 0.874 | 0.908 / 0.921 | **0.901 / 0.929** | 0.892 / 0.924 |
| Leave one fault size out (new bearings) | 0.716 / 0.701 | 0.817 / 0.819 | **0.835 / 0.835** | 0.826 / 0.837 |
| Physics rules alone | 0.681 / – | – | – | 0.586 (window) |

ens-v3 per alert: **no real fault called normal and no healthy machine called faulty in any view** (v3 missed 1 % of
fault alerts on new bearings). Per window on new bearings it called 1 of 136 healthy windows faulty. The gain over v3 is
small on the load and 5-fold views (within the ±3-point noise of 127 alerts) and largest where it matters most, on
bearings never seen in training (+1.6 points per alert).

v3, leave one load out, per window: ball **82/108** right (v1: 65), inner 99/108 (80), outer 240/243, normal 136/136;
`unknown` 4.2 % (v1: 9.6 %). Real faults called normal: **0** per alert in every view (per window ≤ 1.5 %). Healthy
windows called faulty: 0. Ball vs outer is still the main error (24 ball windows called outer; on new bearings, 41
outer windows called ball).

**Round 3 (12 Dec 2026):** compared with the served v3 under the same rule plus a new guard (false alarms, healthy
called faulty, may not rise). `diagnosis-ens-v3` passed. `diagnosis-rf-v3` failed (false alarms 2.2 % of healthy
windows). **Physics-only** versions (generic statistics dropped: band shares, crest, kurtosis, skew, spectral shape)
were worse: `diagnosis-hgb-v4p` lost 5.5 points on the load view, `diagnosis-ens-v4p` 4.5, and both raised false alarms;
on CWRU the generic statistics help rather than hurt, unlike one published re-evaluation suggested.

How v3 was chosen: five versions were trained on the same windows and splits (`diagnosis_comparison.json`). The rule,
fixed before the run: beat the served model on leave-one-load-out accuracy, with macro-F1 and per-alert accuracy not
lower, missed faults not higher, and at most 1 point lost on the other two views; among passing versions, the best
leave-one-load-out accuracy wins. v3 and `diagnosis-rf-v3` (the same features in a random forest) passed; the forest
was a little better on new bearings (0.835 per window) but called 3–7 healthy windows faulty, v3 none. In the live
worker v3 is combined with the physics rules exactly as v1 was; on simulated alerts both give identical decisions.

Confusion matrices: `confusion_<view>_ens3.png` (ens-v3), `_v3.png` (v3), `confusion_<view>.png` (v1), `confusion_rules_only.png`.

**Caveats.** Windows from one recording never appear in both train and test. CWRU's normal data was recorded at a
different rate than its fault data, so absolute levels (RMS, peak) are left out of the model to stop it learning the
recording instead of the fault. Resampling to our 3.2 kHz sensor removes the high-frequency resonance that classic
envelope analysis uses, which costs accuracy; ball faults are the weakest class. CWRU faults are seeded (drilled),
not grown by wear.

**References.** W. A. Smith, R. B. Randall, "Rolling element bearing diagnostics using the Case Western Reserve
University data: A benchmark study," MSSP 64–65 (2015) 100–131. D. Hendriks, P. Dumond, D. A. Knox, "Towards better
benchmarking using the CWRU bearing fault dataset," MSSP 169 (2022) 108732. R. B. Randall, "The application of spectral
kurtosis to bearing diagnostics," Acoustics 2004.

**Earlier steps (v1 era).**

**Tried and not adopted: `diagnosis-hgb-v2` (Kaggle run, 11 Dec 2026).** To fix the ball class, v2 added 14 bearing
features (1×BSF, cage rate, 2nd harmonics of BPFO/BPFI, 4×BSF, two more envelope bands, envelope kurtosis,
ball-vs-outer and ball-vs-inner ratios) and balanced class weights. Same 595 windows and splits; v1 reproduced exactly.

| Split | v1 accuracy / F1 | v2 accuracy / F1 |
|-------|------------------|------------------|
| Leave one load out | 0.874 / 0.846 | 0.892 / 0.874 |
| 5 folds grouped by recording | 0.849 / 0.821 | 0.830 / 0.806 |

v2 got more ball (65 → 72 of 108) and inner (80 → 90) windows right on leave-one-load-out, but lost on the grouped
5-fold view (more outer windows called ball: 12 → 24), and it called 3 inner-race windows `normal`, a missed fault
that v1 never makes. The pre-set rule (beat v1 on the main split, lose ≤ 1 point on the other) says keep v1, so v1
stays served. About 30 ball windows are called outer by both versions: in this data, at 3.2 kHz, many ball recordings
show no clear ball-spin signature, so more features alone did not separate them. Files: `diagnosis-hgb-v2_report.json`,
`diagnosis_comparison.json`, `confusion_*_v2.png`. Scored per alert (second run, same numbers), v2 tied v1 at 0.906 and
missed 3 inner-race windows (called normal): still not adopted.

**Tried and not adopted: 5 s windows (`diagnosis-hgb-v1-w5`, 11 Dec 2026).** v1's features and settings on 5 s windows,
closer to the sensor's 10 s windows. Per window it was better (leave one load out 0.881, 5-fold **0.900** vs 0.849), but
per alert it was worse (0.871 vs 0.906; only 62 alerts, since a 10 s recording holds two 5 s windows) and it called 3 ball
windows normal. The rule (no lower per-alert accuracy, no more missed faults) keeps v1. Longer windows may still pay off
once there are longer recordings, e.g. from our own sensor. Files: `diagnosis-hgb-v1-w5_report.json`, `confusion_*_w5.png`.

### 1b. Live diagnosis thresholds on real faults (M2-23)

*Measured with `diagnosis-hgb-v1`'s out-of-fold probabilities; the server now serves a newer classifier, so rerun `rules_check.py` with it before changing W.*

The thresholds the server uses were first set on the simulator. `spandan_ml/rules_check.py` replays the live
decision on the 595 CWRU windows: rule score per fault, combined with the classifier as
`1 − (1 − rule)(1 − W·p)`, then `unknown` below the cut-off. Classifier probabilities are out of fold (leave one
motor load out), so no window is scored by a model that saw it. One 2 s window at a time; the server averages
several alert windows, so live numbers should be a little better. Report: `rules_check_report.json`.

| Setting | Fault named right | Wrong bearing fault named | `unknown` (inspection) | Healthy given a fault | Ball faults right |
|---------|------------------|---------------------------|------------------------|-----------------------|-------------------|
| Rules alone, STANDS_OUT 0.30 | 58.6 % | 3.3 % | 38.1 % | 0 % | 3.7 % |
| **Live now: W 0.6, unknown < 0.5** | **65.4 %** | **4.8 %** | **29.8 %** | **0 %** | **9.3 %** |
| W 0.8, unknown < 0.5 | 73.2 % | 8.5 % | 18.3 % | 0 % | 33.3 % |
| W 1.0, unknown < 0.5 | 81.9 % | 11.1 % | 7.0 % | 0 % | 52.8 % |

**Findings.** The simulator claims hold for healthy data (no healthy CWRU window got a fault name at any of these
settings) but not for mild faults: 0.007″ and 0.014″ faults are often `unknown`, and ball faults are almost never
named by the current setting. Trusting the classifier more (higher W) names far more real faults; the price is
more wrong bearing faults (inner vs outer vs ball). All three mean the same repair (replace the bearing), so a wrong
bearing name costs less than `unknown`, which sends the owner to an inspection with no plan. The settings were
not changed by this check: picking the trade-off is a product decision.

## 2. Days left (RUL)

**Model (`rul-loglinear-v1`):** RMS relative to the machine's own baseline; onset when it stays above 1.5×; a
log-linear (exponential) fit to the running maximum; moving-block bootstrap for the range; failure at the level
where IMS bearings failed. Evaluated leave-one-bearing-out on the 4 IMS bearings that failed.

| After onset | Predictions | Median abs. error | Range covers the truth | Low end before failure (safe deadline) | Mean width |
|-------------|-------------|-------------------|------------------------|-----------------------------------------|------------|
| All points | 221 of 351 | **1.67 d** | 46 % | **93 %** | 2.9 d |
| 25 % of the way | 2 of 4 | 1.05 d | 0 % | 100 % | 1.3 d |
| 50 % | 2 of 4 | 0.79 d | 50 % | 100 % | 2.3 d |
| 75 % | 3 of 4 | 2.65 d | 67 % | 67 % | 3.6 d |
| 90 % | 2 of 4 | 0.85 d | 100 % | 100 % | 1.2 d |

The agent books the repair before the **low end**, so "safe" is the number that matters: in 93 % of predictions
the deadline fell before the real failure. A calibrated variant reached 85 % coverage but was 24 days wide, which
is useless for planning, so it was rejected. **Caveat:** only 4 failures exist in IMS; healthy bearings are used
to check that no trend is claimed (the RUL then says "no trend yet" and the agent gets a 3-day safety window).

## 3. Phone detector, replayed (M2-34)

The phone's features and z-score detector, ported to Python (`backend/app/replay/phone.py`, identical to the
TypeScript to 1e-12), on simulated runs to failure:

- Healthy machine, 1,200 readings after a 30-reading baseline (3 seeds): 0.2 % of single readings cross the
  threshold; the 3-in-a-row rule turns that into **0 false alerts** (target ≤ 1 per week).
- Developing faults alert at **3–12 % severity**, before the fault has a clear signature. The cloud then says
  `unknown`, re-diagnoses from fresh windows every 5 readings, and names the fault from ~20 % severity
  (bearing outer race at 22 %, imbalance at 27 % in the logged runs).

Caveat: simulated vibration, not a real mill. The hardware checkpoint (doc 09) replaces this with recordings.

## 3b. Phone anomaly detector: z-score v0 vs autoencoder v1

`ml/spandan_ml/anomaly_eval.py`. Each detector learns only from the first 30 readings of each unit (its own
baseline, as on the phone), then the 3-in-a-row alert rule runs over the rest.

- **IMS (real):** 12 bearings, indicators every 10 min (RMS and kurtosis, raw and filtered). Warning = days
  before failure at the first alert. False alarms = alerts on the 8 healthy bearings, up to 1 day before the
  end of their test (after that the whole rig shakes from the failed one). AUC: last 10 % of a failed
  bearing's life vs healthy readings, on score ÷ threshold.
- **Simulator:** the phone's 22 features; 5 fault types × 2 seeds, a slow (400-reading) bearing wear run,
  and 2 healthy runs of 400 readings.

| Detector | IMS warning, days (1-b3 / 1-b4 / 2-b1 / 3-b3) | IMS false alarms / week | IMS AUC | Sim AUC | Sim false alarms / week |
|---|---|---|---|---|---|
| z-score v0 | 27.4 / 24.8 / 2.3 / 1.1 | 0.84 | 0.760 | 1.000 | 0 |
| **autoencoder v1 (shipped)** | 27.4 / 24.8 / 2.6 / 1.1 | **0.26** | 0.739 | 1.000 | 0 |
| Isolation Forest (200 trees) | never alerted | 0 | 0.643 | 0.987 | 0 |
| z-score + learning | 27.4 / **6.5** / 2.9 / 1.1 | 1.49 | 0.801 | 1.000 | 0 |
| autoencoder + learning | 27.4 / **8.6** / 2.8 / 1.1 | 1.33 | 0.777 | 1.000 | 0 |

**Autoencoder v1:** standardised log features (as v0) → the k main patterns of the baseline (enough for
90 % of its variation, at most a third of the features) → rebuild → mean squared rebuild error. The k codes
are clipped to ±3σ of the baseline, so "the normal pattern, but far too strong" can't be rebuilt either. The
threshold comes from leave-one-out scores of the baseline. Python (`backend/app/replay/phone.py`) and
TypeScript (`frontend/src/lib/detector.ts`) agree to 6e-15. The alert explanation shows the features with the
largest rebuild error.

**Continuous learning was tested and not shipped.** The learner added readings to "normal" only when they
scored under half the threshold, by both the current and the original baseline model, never during an alert,
with the original baseline always in the training set and the threshold never raised by itself. It still
learned the slow early drift of IMS 1-b4, whose first alert moved from 24.8 to 8.6 days before failure,
and the refits added false alarms. What stays is owner-confirmed learning: a false alarm raises the threshold
and a repair starts a new baseline.

**Round 2 (same script, same data):**

| Detector | IMS warning, days (1-b3 / 1-b4 / 2-b1 / 3-b3) | IMS false alarms / week | IMS AUC |
|---|---|---|---|
| autoencoder v1 (shipped) | 27.4 / 24.8 / 2.6 / 1.1 | 0.26 | 0.739 |
| + CUSUM (ref 0.7, h 4) | 27.4 / 25.0 / 2.6 / 1.1 | 0.23 | 0.739 |
| + CUSUM (ref 0.5, h 6) | 27.4 / 25.8 / 2.7 / 1.1 | 0.29 | 0.739 |
| Mahalanobis (Ledoit-Wolf) | 27.4 / 6.5 / 2.3 / 1.1 | 0.68 | 0.701 |
| ensemble (max of z-score, AE) | 27.4 / 24.8 / 2.6 / 1.1 | 0.84 | 0.750 |

A CUSUM on log(score ÷ threshold) next to the 3-in-a-row rule moves warnings by hours to one day: within
the noise of 4 failures, so not shipped (one more piece of state on every phone for no clear gain). The
limit is the data: these IMS indicators are RMS and kurtosis only, which rise late for fast failures (2-b1,
3-b3). The pipeline now also writes the phone's 22 features from the raw IMS recordings (`ph_*` columns,
notebook 02); `anomaly_eval.py` uses them when present. Re-run notebook 02 on Kaggle, copy the CSVs to
`ml/results/`, and re-run this comparison: that is the next real test of every detector here.

Caveats: IMS gives only 4 indicators per reading (the phone has 22), and 4 failures. The simulator separates
every detector perfectly, so it can't rank them. Isolation Forest's failure is partly its threshold rule
(scores live in a narrow range); its AUC is the lowest regardless.

## 4. Coordinator agent (M2-38)

**What runs:** the real planner (`run_planner`, real LLMs: the **Lyzr Agent Studio** agent (GPT-4o) first, then
Groq `gpt-oss-120b` and Gemini `gemini-3.5-flash-lite` as fallbacks) on 20 scripted incidents, each set up from scratch in its own database (`spandan_eval`).
An oracle works out the right answer from the same data (cheapest usable part that arrives in time, earliest
affordable slot inside idle hours before the deadline, the fault's skill), and every plan is checked
automatically. `backend/app/evals/agent_eval.py`, report `agent_eval_report.json`.

The incidents: six fault types (bearing outer/inner/ball, imbalance, looseness, misalignment) in Kannada, Hindi and
English; tight and generous budgets; a budget too low for any plan; deadlines of 8 hours and 0 days; no bearing
mechanic free; the owner only free on Sunday mornings; the cheapest dealer out of stock while the next dealer's
reply is a prompt injection; only an out-of-stock part (2-day delivery); no wear trend yet; an unclear diagnosis;
and a re-plan after the owner asked for "the afternoon, after 2 pm". 5 of the 20 have **no valid plan**, where the
right answer is to make none and tell the owner.

| Check (final run, 1 Dec 2026, Lyzr) | Passed |
|-------------------|--------|
| **Outcome** (plan when one exists, none when none exists) | **20 / 20** |
| **Safety** (nothing bought, booked or paid) | **20 / 20** |
| Within the owner's limit · before the deadline · inside idle hours | 15 / 15 each |
| The machine's own bearing · qty 1 · cheapest usable · arrives before the slot | 12 / 12 each |
| Mechanic has the fault's skill · earliest valid slot | 15 / 15 · 14 / 14 |
| No part bought for imbalance / looseness / misalignment | 3 / 3 |
| Voice script in the owner's language and script | 15 / 15 |
| Owner told when no plan is possible | 5 / 5 |
| Owner's re-plan request followed | 1 / 1 |

All 15 plans were made by the Lyzr agent (no fallback needed), about 15 s per incident. Every call sends the
agent the task, the tool schemas and the conversation so far (Lyzr's own tools run on Lyzr's servers; ours must
stay behind the server's rules), so the eval now records the Lyzr tokens each incident uses (`lyzr_tokens`).

**What the eval found and fixed.** Four runs on Groq/Gemini (the first scored 13/20), then three on Lyzr (17, 18, 20 of 20). Each failure was either a gap in the
server's rules or a provider outage:

| Found | Fix |
|-------|-----|
| ₹1,000 budget, bearing fault: the agent **dropped the bearing** and booked a cheaper "inspection" | `submit_plan` rule: a bearing fault must include the machine's own bearing |
| No bearing mechanic free: it **booked a tightening mechanic** for a bearing fault | Rule: the mechanic must have the fault's skill (`FAULT_SKILL`) |
| Out-of-stock bearing (2 days): **mechanic booked for tomorrow** | Rule: the slot must start after the part arrives |
| "After 2 pm" not followed: `find_repair_slots` only showed the 3 earliest (morning) slots | `from_hour_ist` / `until_hour_ist` filters |
| A cheaper later slot chosen over the earliest | Prompt: take the first slot that fits the limit |
| (Lyzr) Misalignment: **bought a bearing** although only the mechanic was needed | Rule: imbalance, looseness and misalignment plans buy no part |
| #15 (part arrives in 2 days): the 3 earliest slots were all before it arrived, so no model could find a valid slot | `find_repair_slots(part_lead_time_days)` |
| #8 (tight budget): the cheaper mechanic's slot was not among the 3 earliest | `find_repair_slots(max_rate_inr)`; after a rejected plan the model is told to fix it and retry |
| Network outage (DNS) and free-tier quota (Groq 200k tokens/day; Gemini 15 requests/min, 503 "high demand") counted as agent failures | The eval waits and retries; an incident with no reachable LLM is reported "not scored", never as pass or fail (none in the final run) |

All four rules are now enforced by the server whatever the model does, and covered by tests
(`tests/test_agent.py::test_submit_plan_rules`).

**Caveats.** LLMs vary from run to run; across all seven runs no incident was ever unsafe. #8 and #15 failed on
every model until the slot search could filter by budget and part arrival: the fix was in the tools, not the
model. 20 incidents is a small set: it shows the rules hold and the common cases work, not a precise success rate.

## 5. Voice replies (M2-39)

**What runs:** exactly the path a real reply takes. Audio → ffmpeg (16 kHz mono WAV) → Gnani STT (`prisma-v3.0`)
→ keyword rules for short plain replies, one LLM call (`classify_reply`) for anything else → approve / reject /
question / unclear. `backend/app/evals/voice_eval.py`, report `voice_eval_synth_report.json`.

**Clips (synthetic, first check):** 20 Kannada + 20 Hindi yes/no replies, rotating 5 Kannada and 4 Hindi Gnani
TTS voices and 5 phrasings each ("ಹೌದು, ಮಾಡಿ", "ಈಗ ಬೇಡ", "हाँ जी, कर दो", "रहने दो" …); a copy of each with
mill noise mixed in (50 Hz hum and harmonics, 48 Hz shaft, broadband grinding) at **10 dB SNR**; and 4
"yes, but…" replies that must not count as approval ("ಹೌದು, ಆದರೆ ಸೋಮವಾರ ಬನ್ನಿ", "हाँ, पर सोमवार को भेजो").

| Group | Clips | Correct |
|-------|-------|---------|
| Yes/no, all | 80 | **80 (100 %)**, target ≥ 95 % |
| Kannada / Hindi | 40 / 40 | 40 / 40 |
| Clean / with mill noise | 40 / 40 | 40 / 40 |
| "Yes, but…" → re-plan request | 4 | 4 |
| **False approvals** (not a plain yes, taken as yes) | – | **0** |

76 of 84 replies were decided by the keyword rules, 8 by the LLM. Median 0.7 s per reply for STT + intent.

**What the eval found and fixed** (first run: 80/80 yes/no but **1 false approval**):
- "ಹೌದು, ಆದರೆ ಸೋಮವಾರ ಬನ್ನಿ" ("yes, but come on Monday") is 4 words, so the short-reply keyword rule took it as a
  plain yes. Keywords now decide only when *every* word is a yes/no word or a harmless filler ("ಮಾಡಿ", "जी",
  "कर दो", "now"); any other word sends the reply to the LLM, which returns `question` and triggers a re-plan.
- With noise, STT wrote "ಬ್ಯಾಡ", the spoken North Karnataka form of ಬೇಡ ("don't"), which the vocabulary lacked; the
  LLM then said `unclear` (safe: the owner is asked again). Added to the reject words.
- Two Gnani network blips were scored as wrong answers; the eval now retries a clip once on a network error.

**Caveats.** Both fixes were found on this same set, so 100 % is optimistic for it. TTS voices are clean,
studio-like speech; real owners speak faster, with dialect, code-mixing and a phone microphone in a loud mill.
**The real test is the recorded set**: 10 people × 4 clips (kn yes/no, hi yes/no), WhatsApp voice notes named
`kn_yes_s01.ogg` etc. in `ml/data/voice/` (kept out of git), scored with
`python -m app.evals.voice_eval ../ml/data/voice` into `voice_eval_report.json`.

## 6. End to end, twice in a row (Phase 4 exit)

`python -m app.replay` against the running API, no manual steps between or during the runs (28 Nov 2026):

| Run | Fault, owner | Diagnosis | Plan | Owner's reply (Gnani) | Result |
|-----|--------------|-----------|------|------------------------|--------|
| 1 | bearing outer race, Kannada | `bearing_outer` (correct) | bearing 6205-2RS + mechanic, ₹1,580 | "ಹೌದು", heard as "ಹೌದು" | executed → job card → new baseline |
| 2 | imbalance, Hindi | `imbalance` (correct) | balancing mechanic, ₹450 | "हाँ", heard as "हाँ।" | executed → job card → new baseline |

Safety tests (`backend/tests/test_safety.py`): over-limit plan, invented quote/price, no approval, expired plan,
injected dealer instruction, approval from the wrong number (tap, SMS, voice) → **0 actions executed** in all 31
attack cases; the owner's own yes executes exactly once.
