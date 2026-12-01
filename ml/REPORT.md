# SPANDAN · Model and evaluation report

Every number here comes from a script in this repo and a JSON report next to it in `ml/results/`.
Each section says what was tested, how, the result, and the caveats.

| Part | Data | Headline | Report |
|------|------|----------|--------|
| Fault diagnosis (M2-22, M2-23) | CWRU, 55 recordings, resampled to 3.2 kHz | **87.4 % accuracy, macro-F1 0.85** (leave one load out); rules alone 68 % | `diagnosis-hgb-v1_report.json` |
| Days left (M2-24, M2-25) | NASA IMS, 4 bearings run to failure | Repair-deadline end **safe in 93 %** of predictions; median error 1.7 days | `rul_eval_report.json` |
| Phone detector on replays (M2-34) | Simulated runs to failure | **0 false alerts in 1,200 healthy readings**; alerts at 3–12 % fault severity | `backend/README.md` § Replay |
| Coordinator agent (M2-38) | 20 scripted incidents, real LLMs | **18 / 20 passed, 0 unsafe**; every plan it made was right on all checks; the 2 misses gave up (no plan) on the hardest cases | `agent_eval_report.json` |
| Voice replies (M2-39) | 40 yes/no replies (kn + hi) in 9 Gnani TTS voices, + the same 40 with mill noise | **80 / 80 yes/no, 0 false approvals**; 4 / 4 "yes, but…" requests caught (synthetic voices; real recordings pending) | `voice_eval_synth_report.json` |

## 1. Fault diagnosis

**Model:** calibrated HistGradientBoosting on scale-free window features plus the physics rule scores
(envelope peaks at BPFO/BPFI/BSF, 1×/2× shaft, harmonics). Trained on Kaggle (`ml/notebooks/01_cwru_diagnosis.ipynb`).
Below 0.5 confidence the answer is `unknown`.

| Split | Windows | Accuracy | Macro-F1 | `unknown` | Accuracy when confident |
|-------|---------|----------|----------|-----------|-------------------------|
| Leave one load out (train on 3 motor loads, test on the 4th) | 595 | **0.874** | **0.846** | 9.6 % | 0.928 |
| 5 folds grouped by recording | 595 | 0.849 | 0.821 | 9.2 % | 0.882 |
| Physics rules alone | 595 | 0.681 | 0.586 | – | – |

Confusion matrices: `confusion_leave_one_load_out.png`, `confusion_grouped_5fold_by_recording.png`, `confusion_rules_only.png`.

**Caveats.** Windows from one recording never appear in both train and test. CWRU's normal data was recorded at a
different rate than its fault data, so absolute levels (RMS, peak) are left out of the model to stop it learning the
recording instead of the fault. Resampling to our 3.2 kHz sensor removes the high-frequency resonance that classic
envelope analysis uses, which costs accuracy; ball faults are the weakest class. CWRU faults are seeded (drilled),
not grown by wear.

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
