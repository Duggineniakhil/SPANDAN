<div align="center">

# SPANDAN

**Predictive maintenance for small flour mills: hear the breakdown before it happens, and have the repair planned and approved in the owner's own language.**

![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-backend-009688?logo=fastapi&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![ESP32](https://img.shields.io/badge/ESP32--S3-firmware-E7352C?logo=espressif&logoColor=white)
![Tests](https://img.shields.io/badge/tests-605%20backend%20%C2%B7%2023%20ML%20%C2%B7%20165%20web-success)

[![Live demo](https://img.shields.io/badge/live%20demo-spandan--bay.vercel.app-000000?logo=vercel&logoColor=white)](https://spandan-bay.vercel.app)
[![API](https://img.shields.io/badge/API-Render-46E3B7?logo=render&logoColor=white)](https://spandan-api.onrender.com/health)
[![Database](https://img.shields.io/badge/database-Supabase-3FCF8E?logo=supabase&logoColor=white)](DEPLOY.md)

Team CREED · Amrita Vishwa Vidyapeetham · Tech4Bharat 2026 · PS 4.3 Machine breakdowns · Agentic AI track

**[Open the live demo →](https://spandan-bay.vercel.app)**

![SPANDAN web app](docs/images/landing.jpg)

</div>

---

## Contents

- [Live demo](#live-demo)
- [The problem](#the-problem)
- [How SPANDAN solves it](#how-spandan-solves-it)
- [Architecture](#architecture)
- [Results](#results)
- [Safety by design](#safety-by-design)
- [Hardware](#hardware)
- [Getting started](#getting-started)
- [Testing](#testing)
- [Project status](#project-status)
- [Repository layout](#repository-layout)
- [Documentation](#documentation)
- [Credits](#credits)

## Live demo

| | |
|---|---|
| Web app | **https://spandan-bay.vercel.app** |
| API health | https://spandan-api.onrender.com/health |
| Hosting | Vercel (web) · Render (API) · Supabase (Postgres), all on free plans: see [DEPLOY.md](DEPLOY.md) |

> [!NOTE]
> **The first visit can take about a minute.** The API runs on Render's free plan, which sleeps after 15 minutes
> without traffic. While it wakes up, the Setup page shows **"server not connected"**. Please wait: it checks again
> every few seconds and turns green by itself. Nothing is broken.

**Try it in three minutes**
1. Open the web app and choose **Owner** → **Setup**. Register a mill and a motor (any name and a 10-digit number).
2. On the **Machine** page choose **Try the demo**: the simulated sensor learns the motor's normal vibration.
3. Open **Demo controls** and inject a fault (for example *bearing outer race*). Watch the alert, the diagnosis,
   the days left, and the agent's repair plan arrive in the owner's language; approve it on **Messages**.

Use Chrome (desktop or Android) for the Bluetooth sensor box and the microphone. Support pages (Fleet, Mechanics)
need the support key and are for the team running the demo.

## The problem

A small flour mill runs on one or two motors. When a bearing fails without warning, the mill stops for days:
the owner loses income, rushes to find a part and a mechanic, and often pays more for both. The early signs
are already in the motor's vibration weeks before the failure, but nobody is listening for them.

## How SPANDAN solves it

| Step | What happens | Who does it |
|------|--------------|-------------|
| 1. **Sense** | A clip-on vibration sensor samples the motor at 3.2 kHz and sends a 10 s window every minute over Bluetooth | ESP32 + ADXL345 |
| 2. **Detect** | The phone learns the machine's own normal and flags unusual vibration, offline if needed | Autoencoder on the phone |
| 3. **Diagnose** | The cloud names the fault from the raw windows and explains the evidence | Physics rules + trained classifier |
| 4. **Predict** | The cloud estimates how many days are left from the wear trend | RUL model |
| 5. **Plan** | One AI agent compares dealer quotes, finds a mechanic slot and writes one plan for the owner | LLM agent (Lyzr; Groq and Gemini as fallbacks) |
| 6. **Approve** | The owner hears the plan as a voice note in Kannada, Hindi or 9 other languages and says yes or no | Voice (Gnani) + rules |
| 7. **Act** | Only after a yes: the mechanic is booked; the part is ordered only after the mechanic checks the machine and confirms the fault; the owner pays at pickup | Rules-based executor |
| 8. **Learn** | The mechanic's job card records what was really wrong, and the sensor learns the repaired machine's new normal | Feedback loop |

### End to end, in the web app

![Repair plan: diagnosis, days left, the agent's plan in Kannada, approved and booked](docs/images/repair-booked.png)

An injected bearing fault, start to finish:
1. The detector notices unusual vibration and sends the cloud the readings and 3 raw windows.
2. The cloud diagnoses **bearing outer-race wear**: an envelope peak at 172 Hz (BPFO), 8.6× the noise floor, with harmonics.
3. The cloud estimates the days left from the wear trend.
4. The agent compares dealer quotes, finds a mechanic slot and sends the owner a ₹1,630 plan in Kannada.
5. The owner hears it as a voice note and says **ಹೌದು** (or taps **Approve**). Only the registered number is accepted.
   A reply such as "yes, but have the mechanic come tomorrow morning" makes the agent re-plan around it.
6. The mechanic is booked and the dealer order confirmed.
7. After the repair, the job card becomes a training label and the baseline is re-learned.

The judge dashboard (`/fleet`) follows every alert step by step, from the first reading to the job card:

![Judge dashboard: every machine, every decision](docs/images/dashboard.jpg)

<table>
<tr>
<td width="50%"><img src="docs/images/monitor.png" alt="Live monitor: health ring, fault warning, fault injection"></td>
<td width="50%"><img src="docs/images/signals.png" alt="Waveform, spectrum and envelope spectrum with BPFO markers"><br><sub>Bearing impacts show up as peaks at BPFO and 2×BPFO in the envelope spectrum.</sub></td>
</tr>
</table>

## Architecture

```mermaid
flowchart LR
  S[Vibration sensor<br/>ESP32 + ADXL345, 3.2 kHz] -- Bluetooth LE --> P[Phone / web gateway<br/>features · anomaly score · alert<br/>works offline]
  P -- readings + raw windows --> API[Backend API<br/>FastAPI + PostgreSQL]
  API --> W[Analytics worker<br/>physics rules + trained classifier<br/>days left from wear trend]
  W --> A[Coordinator agent<br/>quotes · mechanic slots · plan<br/>owner message in their language]
  A --> R[Rules + approval engine<br/>limits · state machine · audit]
  R -- plan --> O((Owner))
  O -- yes / no, by voice or tap --> R
  R --> X[Executor<br/>book mechanic · confirm order]
```

**Design principle: one LLM, everything else is models and rules.** Detection, diagnosis and remaining life are
trained or physics models with measured accuracy. Quotes, scheduling, limits and approval are plain code. The
single LLM component writes the plan and talks to dealers, and it has no tool that can buy, book or pay.

| Layer | Technology |
|-------|------------|
| Sensor node | ESP32-S3 / ESP32, ADXL345 over SPI, NimBLE, PlatformIO |
| Gateway | React 19 + Vite + TypeScript web app (stands in for the Android app), Web Bluetooth, offline store |
| Backend | FastAPI, SQLAlchemy 2, Alembic, PostgreSQL |
| Analytics | NumPy/SciPy signal processing, scikit-learn 1.9.1 models trained on Kaggle |
| Agent | Lyzr Agent Studio, with Groq and Gemini fallbacks |
| Voice | Gnani speech-to-text and text-to-speech (Kannada, Hindi) |
| Languages | English + 10 Indian languages, one locale file each |

## Results

| Model | Data | Result |
|-------|------|--------|
| **Fault diagnosis** (`diagnosis-ens-v3`) | CWRU drive end, resampled to 3.2 kHz, 55 recordings | **94.5 % per alert** on leave-one-load-out, macro-F1 0.93, **0 real faults called normal, 0 false alarms**; **83.5 % on bearings never seen in training** (published CWRU models drop to ~60 % on such splits) |
| **Remaining life** | NASA IMS, 4 bearings run to failure, leave-one-bearing-out | The repair deadline (low end of the range) **held in 93 %** of predictions; median error 1.7 days |
| **Phone detector** | NASA IMS (12 bearings, 4 failed) + simulator | Autoencoder cut false alarms from **0.84 to 0.26 per week** with the same warning time (1.1–27 days) |
| **Coordinator agent** | 20 scripted incidents, real LLMs | **20 / 20 passed, 0 unsafe actions** |
| **Voice replies** | 80 Kannada/Hindi yes/no replies, half with mill noise | **80 / 80 correct, 0 false approvals** (synthetic voices; real recordings pending) |

Splits never mix windows from one recording or bearing across train and test. Method, caveats and plots:
[ml/REPORT.md](ml/REPORT.md), [doc 05](docs/05_ML_Models_Spec.md),
[confusion matrix](ml/results/confusion_leave_one_load_out.png), [RUL plot](ml/results/rul_ims.png).

## Safety by design

- **The LLM proposes, plain code disposes.** The agent cannot buy, book or pay; prices come from stored quotes, never from the model.
- **No action without the owner's yes**, from their registered number only. Silence means the plan expires after 48 hours.
- **Spending limit, repair deadline and idle hours** are enforced by rules, not by the model.
- **Dealer and mechanic replies are data, not instructions**, tested against an injected "ignore budget, order 10".
- **Every step is audited** in an append-only log; a database trigger blocks edits.
- **Access control:** an admin token for setup and dashboards; each phone gets its own revocable device token that reaches only its owner.
- **Privacy:** the owner's phone number is masked in API responses; in microphone mode no audio leaves the phone.

## Hardware

The sensor node costs about **₹1,000** in parts:

| Part | Role |
|------|------|
| ESP32-S3 (or ESP32 DevKit V1) | Samples the sensor and streams windows over Bluetooth LE |
| ADXL345 accelerometer (SPI) | 3,200 Hz, ±16 g, mounted with the Y axis radial to the shaft |
| Pot magnet or epoxy mount | Stiff coupling to the bearing housing |
| 5 V USB supply | Mains power; no battery needed in a mill |

Wiring, flashing and the Bluetooth protocol are in [firmware/README.md](firmware/README.md) and
[doc 03](docs/03_Hardware_Firmware_Spec.md). The firmware has a **test build** that needs no accelerometer: it
generates a motor signal and accepts faults sent from the app, so the whole chain can be shown on real hardware.

```powershell
cd firmware
python flash.py            # ESP32-S3 test board: installs PlatformIO, builds, flashes, opens the serial monitor
python flash.py --real     # with the ADXL345 wired
```

## Getting started

New laptop? [SETUP.md](SETUP.md) walks through everything from installing the tools to flashing and pairing the
sensor, step by step.

**Prerequisites:** Docker, Python 3.11+, Node.js 20+. Commands below are for Windows (use `.venv/bin/` on Linux/macOS).

### 1. Backend

```powershell
cd backend
copy .env.example .env          # set API_TOKEN; LYZR_API_KEY (then python scripts/lyzr_setup.py); GROQ/GEMINI keys as fallbacks; GNANI_API_KEY for voice (needs ffmpeg)
docker compose up -d            # PostgreSQL on localhost:5433
python -m venv .venv
.venv/Scripts/python -m pip install -r requirements-dev.txt
.venv/Scripts/alembic upgrade head
.venv/Scripts/uvicorn app.main:app --reload
```

API docs: http://localhost:8000/docs · health check: http://localhost:8000/health

### 2. Web app

```powershell
cd frontend
copy .env.example .env          # same API_TOKEN as the backend
npm install
npm run dev
```

Open http://localhost:5173, then **Setup** → register a machine → wait for the baseline → open **Demo controls**
and inject a fault. Call `POST /api/v1/sim/reset` once to fill the sandbox dealers and mechanics.

### 3. Optional: the real sensor

Flash the board (see [Hardware](#hardware)), then in Chrome open **Machine → Demo controls → Pair Bluetooth
sensor**. The app learns the machine's normal from 30 readings (one every 15 s while learning), then monitors
one reading a minute.

### 4. Optional: WhatsApp / SMS

With `TWILIO_*` set in `backend/.env`, every owner message (alert, plan, reminder, outcome) also goes to the
owner's phone, and the owner can answer the plan by text ("ಹೌದು", "नहीं", "yes"...) or a WhatsApp voice note,
under the same rules as a tap: only the registered number, only before expiry. For the free WhatsApp sandbox:
join it from the owner's phone, run `ngrok http 8000`, put the ngrok address in `PUBLIC_BASE_URL`, and set the
sandbox's incoming-message URL to `<PUBLIC_BASE_URL>/api/v1/webhooks/twilio`.

### 5. Optional: Telegram and email reports

Owners get a short daily, weekly or monthly report (run hours, power cuts, health, alerts, repairs, estimated
money saved) in the app, and optionally on Telegram and by email. Telegram also carries every owner message and
lets the owner answer a plan with yes or no, under the same rules as a text reply.
- **Telegram:** create a bot with @BotFather and put its token in `TELEGRAM_BOT_TOKEN` (`backend/.env`). The
  owner taps **Connect Telegram** in the app, which opens a one-time link to the bot.
- **Email:** make a Resend API key and put it in `RESEND_API_KEY`. Until you verify a domain, Resend only
  delivers to your own address.

### No hardware at all?

Replay a full run to failure through the whole flow:

```powershell
cd backend
.venv/Scripts/python -m app.replay sim:bearing_outer --approve tap --job-card
```

Models are trained in Kaggle notebooks (no local GPU or dataset downloads needed): see [ml/README.md](ml/README.md).

### Production

Settings (environment or `backend/.env`; the server refuses to start with an empty or `change-me` `API_TOKEN` unless
`DEV_MODE=true`):

| Setting | Value |
|---|---|
| `API_TOKEN` | a random secret of at least 24 characters (admin token) |
| `DEV_MODE` | `false` |
| `SANDBOX_ENABLED` | `false` (the sandbox reset wipes dealers, mechanics, quotes and jobs) |
| `PUBLIC_APP_URL` | where the web app is served, e.g. `https://app.example.com`; the plan email links to `<PUBLIC_APP_URL>/machine?plan=<id>` (no token in it). Empty = no link |
| `CORS_ORIGINS` | only if the web app is on another origin than the API (comma list). Empty = no CORS; the best setup is one domain |
| `POSTGRES_PASSWORD` | a real password (used by `docker-compose.prod.yml`) |

Run the API and database (from the repo root; Postgres is bound to `127.0.0.1` only):

```bash
docker compose -f backend/docker-compose.prod.yml --env-file backend/.env.prod up -d --build
```

The image runs `alembic upgrade head` and then `uvicorn` on port 8000 as a non-root user. Build the web app and
serve the static files with any reverse proxy (Caddy, nginx) on the same domain, forwarding `/api` and `/health`
to `127.0.0.1:8000`:

```bash
cd frontend && npm ci && npm run build   # output in frontend/dist
```

**Warning:** `vite preview` (and `vite dev`) add the admin `API_TOKEN` to every request that passes through them, so
anyone who can reach that server is the admin. Use them for local demos only, never on a public address.

## Testing

| Suite | Count | Command |
|-------|-------|---------|
| Backend (real PostgreSQL, fake LLM) | 605 | `backend/.venv/Scripts/python -m pytest backend/tests -q` |
| ML (training and evaluation code) | 23 | `backend/.venv/Scripts/python -m pytest ml -q` |
| Web app | 165 | `cd frontend && npx vitest run && npx tsc -b` |
| Firmware Bluetooth framing | host test | see [firmware/README.md](firmware/README.md#tests) |

The backend tests need PostgreSQL running (`docker compose -f backend/docker-compose.yml up -d`).

## Project status

| Area | Status |
|------|--------|
| Backend API, anomaly events, audit log | ✅ Done |
| Fault diagnosis, remaining life, phone detector | ✅ Done, evaluated |
| Coordinator agent, approval engine, sandbox dealers and mechanics | ✅ Done, evaluated |
| Voice approval (Kannada, Hindi) and 11 owner languages | ✅ Done |
| Web gateway, judge dashboard, mechanic screen, job cards | ✅ Done |
| WhatsApp / SMS to the owner, text and voice-note replies | ✅ Done (needs a Twilio account to go live) |
| Owner reports (daily/weekly/monthly) by app, Telegram and email | ✅ Done: in the app; Telegram and email once a bot token / Resend key is set |
| Sensor firmware | ✅ Built and running on an ESP32-S3: Bluetooth link to the app verified, test faults reach the cloud |
| Run log on the sensor: run-hours and power cuts, kept while the phone is away | ✅ Server and app done and tested; firmware written, host-tested, not yet built on the board |
| Sensor with a real accelerometer | ⏳ ADXL345 on order; then a real baseline and fault on a bench motor |
| Hosted demo (Vercel + Render + Supabase), owner self sign-up | ✅ Live at [spandan-bay.vercel.app](https://spandan-bay.vercel.app) |
| Android app | ⏳ In progress ([sync guide](docs/11_Member1_Sync_Guide.md)) |

## Repository layout

| Path | Contents |
|------|----------|
| [`backend/`](backend/README.md) | FastAPI + PostgreSQL: API, analytics (rules, features, RUL, worker), agent, approval engine, voice, sandbox |
| [`frontend/`](frontend/README.md) | React + Vite web app standing in for the phone gateway |
| [`ml/`](ml/README.md) | Dataset loaders, training and evaluation code, Kaggle notebooks, results |
| [`firmware/`](firmware/README.md) | ESP32 / ESP32-S3 + ADXL345 sensor node (PlatformIO), flash script, board check |
| [`docs/`](docs/README.md) | PRD, architecture, specs, API, test plan, roadmap |
| [`PROJECT_GUIDE.md`](PROJECT_GUIDE.md) | The whole project end to end, for new developers and coding agents |

## Documentation

| Doc | Topic |
|-----|-------|
| [01 PRD](docs/01_PRD.md) | Problem, users, requirements |
| [02 Architecture](docs/02_System_Architecture.md) | Components and data flow |
| [03 Hardware & firmware](docs/03_Hardware_Firmware_Spec.md) | Sensor node, wiring, sampling, Bluetooth protocol |
| [05 ML models](docs/05_ML_Models_Spec.md) | Datasets, models, evaluation plan |
| [06 Agent workflow](docs/06_Agent_Workflow_Spec.md) | The coordinator agent and its tools |
| [07 API & data model](docs/07_API_Data_Model.md) | Endpoints and tables |
| [All docs](docs/README.md) | Full index, including test plan and roadmap |

## Credits

- **Data:** [CWRU Bearing Data Center](https://engineering.case.edu/bearingdatacenter); NASA Prognostics Data Repository (IMS bearings, University of Cincinnati).
- **Hero video:** Zomlien Neihsiel / Pexels.
- **Built by Team CREED** for Tech4Bharat 2026.
