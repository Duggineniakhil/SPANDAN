# 07 · API & Data Model

Base URL: `/api/v1`. JSON everywhere. Prototype auth: one static device token per phone (`Authorization: Bearer <device_token>`) and one admin token for the dashboard.

## 1. Endpoints

### Setup
| Method | Path | Purpose |
|--------|------|---------|
| POST | `/owners` | Create owner (name, phone, language `kn`/`hi`, spending_limit_inr, idle_hours) |
| POST | `/machines` | Register machine (owner_id, name, type, motor_rpm, bearing_model, sensor_mac) |
| POST | `/machines/{id}/baseline/start` | Start baseline period |
| POST | `/machines/{id}/baseline/complete` | Mark baseline done; upload threshold + model version |
| POST | `/machines/{id}/windows` | Up to 3 raw radial windows (g) `{kind: baseline\|alert, ts, fs, rpm, windows: [[...]]}`. Send a few after the baseline, and the last 3 **before** an alert's readings and `/events/anomaly`; diagnosis uses them (without them: feature-ratio rules). While the alert stays active, send fresh `alert` windows every 5 readings: if the cause was still `unknown` and nothing is planned yet, the cloud diagnoses again and plans once the fault is clear (`{stored, rediagnosed}`) |

### Telemetry
| Method | Path | Purpose |
|--------|------|---------|
| POST | `/telemetry/batch` | Upload feature rows (idempotent) |
| GET | `/machines/{id}/telemetry?from&to&features=rms_y,kurtosis_y&max_points=500` | Time series for charts (default last 24 h, max 60 days). Above `max_points` rows it is bucketed: max score, min health, mean rpm/features per bucket |
| GET | `/machines/{id}/health` | Latest reading (health, score), minutes since it, readings in 24 h, state, open event, pending plan id |

`POST /telemetry/batch` request:
```json
{
  "device_id": "phone-01",
  "machine_id": "m-001",
  "rows": [
    {
      "row_id": "3f6c...uuid",
      "ts": "2026-12-10T09:31:00+05:30",
      "features": { "rms_x": 0.21, "rms_y": 0.18, "rms_z": 0.09, "kurtosis_y": 3.4,
                    "crest_y": 4.1, "peak_y": 0.86, "band_0_500": 0.12, "...": 0 },
      "anomaly_score": 0.73,
      "health_index": 41,
      "model_version": "ae-m001-v3",
      "rpm_estimate": 2880
    }
  ]
}
```
Response: `{"accepted": 58, "duplicates": 2, "rejected": []}`. Rows with an existing `row_id` are counted as duplicates (safe retry). A malformed batch → 422 and the phone retries later.

### Run log (the sensor's own minute log)
| Method | Path | Purpose |
|--------|------|---------|
| POST | `/machines/{id}/run-log` | `{sensor_id, records: [{seq, boot, uptime_s, ts\|null, rms_mg, peak_mg, running, boot_start}]}` (1-5000). Idempotent on (machine, sensor, seq) → `{accepted, duplicates}`. A resend may fill a `ts` that was null. 422 bad value or future `ts`, 404 unknown machine |
| GET | `/machines/{id}/run-hours?days=7` | Days 1-31, IST, newest first: `{days: [{date, run_minutes, logged_minutes, power_cuts: [{from, to, minutes}]}], undated_power_cuts, last_record_at}`. Power cut = a boot record whose previous record had a lower boot number; `from` = previous `ts` + 60 s, `to` = boot `ts` (unknown end → `null`, `minutes` null). Boot records are not counted as minutes |

### Events, diagnosis, plans
| Method | Path | Purpose |
|--------|------|---------|
| POST | `/events/anomaly` | Phone reports a confirmed anomaly → 201 new (diagnosed, auto-planned) or 200 existing open event. The server also opens one after 3 readings over the threshold |
| GET | `/events?machine_id=&open_only=` | Events for a machine |
| GET | `/events/{id}` | Event with its diagnosis and plans |
| POST | `/events/{id}/plan` | Run the coordinator agent now (synchronous). The owner's app may call it too ("Find a mechanic again"); 429 after 5 agent runs on one alert in an hour |
| GET | `/events/{id}/mechanics?limit=3` | Mechanics with the skill this fault needs (any, if the cause is unclear), nearest then cheapest, for the owner to call or choose when there is no plan. Books nothing |
| POST | `/events/{id}/book-mechanic` | `{ "mechanic_id", "from_phone" }`: the owner chose a mechanic (no agent plan). Rules book that mechanic's earliest free slot (≥ 1 h ahead) for a visit, no part → `{plan, executed, job_id}`. 403 wrong number, 409 alert not waiting for a plan / no free slot |
| POST | `/sim/reset` | Recreate sandbox dealers, parts, mechanics and calendars |
| GET | `/machines/{id}/diagnosis/latest` | Top-3 faults + RUL of the latest diagnosis (404 if none) |
| GET | `/plans/{id}` | Plan detail |
| GET | `/owners/{id}/plans?state=pending` | Pending plans for app |
| POST | `/plans/{id}/decision` | `{ "decision": "approve" \| "reject", "channel": "tap" \| "voice" \| "sms", "from_phone": "+91…", "transcript": "..." }` → `{plan, executed, reason, job_id, replanning}`. 403 wrong number, 409 not pending / expired |
| POST | `/plans/{id}/replan` | `{ "from_phone" }`: "Ask for a different plan". The pending plan is withdrawn (slot freed) and the agent plans again. 403 / 409 as above, 429 after 5 agent runs on the alert in an hour |
| POST | `/mechanics/{id}/jobs/{job_id}/inspection` | Admin (mechanic screen). `{ "confirmed": true }` → the held part is ordered from the dealer; `{ "confirmed": false, "actual_fault": "looseness" }` → part cancelled, owner pays nothing for it. Owner told either way. 409 if no part is waiting |
| GET | `/owners/{id}/messages` | Owner's inbox (plan, reminder, booking, expiry … in their language) |
| POST | `/approval/sweep` | Send due reminders and expire overdue plans now (also runs on a timer) |
| GET | `/sim/messages?to_kind=dealer\|mechanic` | Sandbox inbox of the simulated dealers / mechanics |
| GET | `/plans/{id}/voice-note` | The voice script as OGG/Opus (Gnani TTS, cached per text). 503 when voice is off or TTS failed: show the text |
| POST | `/plans/{id}/voice-reply` | Multipart `audio` (≤ 30 s, ≤ 5 MB; WebM/OGG/M4A/MP3/WAV) + `from_phone` → `{transcript, intent, intent_source, action: approved\|rejected\|replanning\|reask\|use_buttons, attempt, question, decision, say: {lang, text, audio_url}}`. 403 wrong number (nothing sent to Gnani), 409 not pending, 413/415 bad audio, 503 STT failed (use the buttons) |
| GET | `/voice/phrases/{lang}/{name}` | Cached fixed phrases: `reask`, `use_buttons`, `approved`, `rejected`, `replanning` |

### Owner reports, Telegram and email
Device tokens reach their own owner only (owner id in the path). Reports are fixed templates in the owner's language; "money saved" is an estimate (`BREAKDOWN_COST_INR + BREAKDOWN_DAYS_LOST x MILL_DAILY_INCOME_INR - repair cost`, 0 at least) for repairs that closed an alert with a real fault (`problem` not `no_fault_found`/`other`).
| Method | Path | Purpose |
|--------|------|---------|
| GET | `/owners/{id}/report?period=weekly&current=false` | `period` daily/weekly/monthly. Last finished period (IST), or the running one with `current=true`. `{period, start_date, end_date, current, estimated: true, machines: [{machine_id, machine, run{minutes, days_logged, avg_minutes_per_logged_day}, power_cuts{count, known_minutes, undated}, health{first, last, min, direction better\|same\|worse (±5) \| nulls if no readings}, alerts{count, resolved, false_alarm, open}, repairs[{done_by, problem, cost_inr}], money_saved_inr}], totals{...}, text}`. Not stored |
| POST | `/owners/{id}/report/send?period=weekly` | "Send now": the running period so far, as an owner message `kind=report` (app, then Telegram/WhatsApp from the outbox) and by email if the owner has one and Resend is set. → `{report, message_id, channels: ["app","telegram","email"]}`. Not stored as a finished report. 429 after 5 a day |
| GET | `/owners/{id}/report-settings` | `{email, report_frequency, telegram_linked, telegram_bot, email_enabled, telegram_enabled}` |
| PATCH | `/owners/{id}/report-settings` | `{email?: string\|null, report_frequency?: off\|daily\|weekly\|monthly}`. Bad email or frequency → 422 |
| POST | `/owners/{id}/telegram/link` | → `{code, url: "https://t.me/<bot>?start=<code>", expires_at}` (30 min, single use). 503 if `TELEGRAM_BOT_TOKEN` is not set |
| DELETE | `/owners/{id}/telegram` | Unlink the chat → report settings |

Scheduler (`REPORT_INTERVAL_S`): from `REPORT_HOUR_IST` on the first day after a finished period (daily: every day; weekly: `REPORT_WEEKDAY`, 0 = Monday, covering the 7 days before; monthly: the 1st) it makes one report per owner (frequency not `off`, at least one machine). The `reports` unique key makes it safe to repeat. Telegram: the bot long-polls `getUpdates`; `/start <code>` links a chat; any other text from a linked chat is handled like an SMS reply from the owner's registered number (same intent rules and `decide()`); other chats get a short help reply.

### Judge dashboard
| Method | Path | Purpose |
|--------|------|---------|
| GET | `/fleet?limit=50` | Every machine, most recently active first: latest health/score, open alert, its top fault and days left, plan waiting |
| GET | `/stats` | Headline numbers: machines, open/total alerts, plans waiting, repairs booked/done, diagnosis right per job cards, median alert → plan seconds, voice/tap replies, false alarms |

### Feedback
| Method | Path | Purpose |
|--------|------|---------|
| POST | `/jobs/{id}/job-card` | `{actual_fault, parts_replaced[], notes, from_phone}` (booked mechanic's or owner's number) → `{job, event_status: "resolved", machine_state: "baseline", diagnosis_correct}`. Stores the label, resolves the alert, starts a new baseline. 403 other number, 409 already submitted. Job ids: `GET /events/{id}` → `jobs` |
| POST | `/alerts/{id}/false-alarm` | `{from_phone, note}` (owner) → `{event, machine_state, anomaly_threshold, threshold_base, threshold_raise_pct, cancelled_plan_id}`. Withdraws a pending plan; threshold = base × (1 + 5 % × false alarms since the last baseline, max 30 %). 409 if closed or a mechanic is already booked |
| POST | `/alerts/{id}/owner-fixed` | `{from_phone, problem: ActualFault, description ≤1000, parts[≤10 × ≤40], cost_inr ≥0}` (owner) → `{event, machine_state, record, cancelled_plan_id}`. "I fixed it myself": event resolved, draft/pending plan cancelled and slot freed, label source `owner_fix`, a `maintenance_records` row (`done_by` owner), machine goes to baseline, owner message `owner_fixed`. `problem` = `other` needs a description (422). 403 other number; 409 if closed or a mechanic is already booked |
| POST | `/machines/{id}/maintenance` | Same body + `done_at` (optional, not in the future) + `relearn` (default true) → `MaintenanceRecord`, 201. A fix with no alert; `event_id` null. 403 other number; 409 while the machine has an open alert |
| GET | `/machines/{id}/maintenance?limit=20` | `MaintenanceRecord[]`, newest first: `{id, machine_id, event_id, done_by, problem, description, parts, cost_inr, done_at, created_at}`. A mechanic's job card also adds a row (`done_by` mechanic, `cost_inr` = the plan's total) |

### Audit & admin
| Method | Path | Purpose |
|--------|------|---------|
| GET | `/audit?machine_id&from&to&actor&limit` | Audit log, newest first. `machine_id` covers its events, plans, jobs, quotes and plan-related slot changes |
| POST | `/sim/reset` | Reset sandbox dealers/mechanics (demo only) |

## 2. Database schema (PostgreSQL)

```sql
CREATE TABLE owners (
  id UUID PRIMARY KEY, name TEXT, phone TEXT, language TEXT CHECK (language IN ('kn','hi','en')),
  spending_limit_inr INT NOT NULL DEFAULT 2000,
  idle_windows JSONB,            -- e.g. [{"dow":6,"start":"09:00","end":"14:00"}]
  location GEOGRAPHY(POINT) NULL, created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE machines (
  id UUID PRIMARY KEY, owner_id UUID REFERENCES owners(id), name TEXT,
  machine_type TEXT,             -- 'flour_mill_motor', 'bench_rig'
  motor_rpm INT, bearing_model TEXT,   -- e.g. '6205-2RS'
  sensor_mac TEXT UNIQUE, state TEXT DEFAULT 'setup', -- setup|baseline|monitoring|alert|maintenance
  anomaly_threshold REAL, threshold_base REAL,  -- base = set by the last baseline; false alarms raise anomaly_threshold
  model_version TEXT, baseline_started_at TIMESTAMPTZ, baseline_done_at TIMESTAMPTZ
);

CREATE TABLE telemetry (
  row_id UUID PRIMARY KEY, machine_id UUID REFERENCES machines(id), ts TIMESTAMPTZ NOT NULL,
  features JSONB NOT NULL, anomaly_score REAL, health_index REAL, model_version TEXT,
  received_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX ON telemetry (machine_id, ts DESC);

CREATE TABLE run_log (
  id UUID PRIMARY KEY, machine_id UUID REFERENCES machines(id), sensor_id TEXT, seq BIGINT,
  boot INT, uptime_s BIGINT, ts TIMESTAMPTZ NULL,   -- null = sensor had no clock yet
  rms_mg INT, peak_mg INT, running BOOL, boot_start BOOL, received_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (machine_id, sensor_id, seq)
);
CREATE INDEX ON run_log (machine_id, ts);

CREATE TABLE anomaly_events (
  id UUID PRIMARY KEY, machine_id UUID REFERENCES machines(id), started_at TIMESTAMPTZ,
  peak_score REAL, status TEXT DEFAULT 'open',   -- open|diagnosed|planned|resolved|false_alarm
  source TEXT                                     -- phone|server
);

CREATE TABLE diagnoses (
  id UUID PRIMARY KEY, event_id UUID REFERENCES anomaly_events(id),
  faults JSONB,          -- [{"fault":"outer_race","confidence":0.71,"evidence":"BPFO peak 3.6x"}, ...]
  rul_days_low REAL NULL, rul_days_high REAL NULL, rul_status TEXT, -- ok|default_window|insufficient_data
  model_versions JSONB, created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE dealers (id UUID PRIMARY KEY, name TEXT, phone TEXT, location GEOGRAPHY(POINT), sandbox BOOL DEFAULT true);
CREATE TABLE parts_catalog (id UUID PRIMARY KEY, dealer_id UUID REFERENCES dealers(id), part_code TEXT,
  description TEXT, price_inr INT, in_stock BOOL, lead_time_days INT);
CREATE TABLE mechanics (id UUID PRIMARY KEY, name TEXT, phone TEXT, skills TEXT[], rate_inr INT,
  location GEOGRAPHY(POINT), sandbox BOOL DEFAULT true);
CREATE TABLE mechanic_slots (id UUID PRIMARY KEY, mechanic_id UUID REFERENCES mechanics(id),
  start_at TIMESTAMPTZ, end_at TIMESTAMPTZ, status TEXT DEFAULT 'free'); -- free|held|booked

CREATE TABLE quotes (               -- dealer answers; the stored price is the source of truth
  id UUID PRIMARY KEY, event_id UUID REFERENCES anomaly_events(id), dealer_id UUID REFERENCES dealers(id),
  part_id UUID REFERENCES parts_catalog(id), part_code TEXT, qty INT, unit_price_inr INT NULL,
  lead_time_days INT NULL, status TEXT, dealer_reply TEXT, created_at TIMESTAMPTZ DEFAULT now()
);
-- mechanic_slots also has held_for_event_id + held_until (slot held while a plan awaits approval)
-- dealers also has reply_style (how the sandbox dealer writes)

CREATE TABLE raw_windows (          -- last few raw windows per machine for diagnosis (float32 bytes)
  id UUID PRIMARY KEY, machine_id UUID REFERENCES machines(id), kind TEXT CHECK (kind IN ('baseline','alert')),
  ts TIMESTAMPTZ, fs INT, rpm REAL NULL, samples BYTEA, created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE messages (             -- outbox; delivery channels (push, WhatsApp, voice note) read from here
  id UUID PRIMARY KEY, to_kind TEXT CHECK (to_kind IN ('owner','dealer','mechanic')), to_id UUID,
  plan_id UUID NULL REFERENCES plans(id), event_id UUID NULL REFERENCES anomaly_events(id),
  kind TEXT, lang TEXT, text TEXT, channel TEXT DEFAULT 'app', created_at TIMESTAMPTZ DEFAULT now(), read_at TIMESTAMPTZ NULL
);

CREATE TABLE plans (
  id UUID PRIMARY KEY, event_id UUID REFERENCES anomaly_events(id), owner_id UUID REFERENCES owners(id),
  plan JSONB NOT NULL,     -- see doc 06 §4 for schema
  total_cost_inr INT, state TEXT DEFAULT 'pending',  -- draft|pending|approved|rejected|expired|executed|cancelled
  voice_script JSONB, voice_audio_path TEXT,
  created_at TIMESTAMPTZ DEFAULT now(), expires_at TIMESTAMPTZ, decided_at TIMESTAMPTZ, decided_via TEXT,
  reminded_at TIMESTAMPTZ NULL
);

CREATE TABLE jobs (
  id UUID PRIMARY KEY, plan_id UUID REFERENCES plans(id), mechanic_id UUID REFERENCES mechanics(id),
  slot_id UUID REFERENCES mechanic_slots(id), status TEXT DEFAULT 'scheduled', -- scheduled|done|no_show
  job_card JSONB NULL      -- {"actual_fault":"outer_race","parts":["6205-2RS"],"notes":"..."}
);

CREATE TABLE feedback_labels (
  id UUID PRIMARY KEY, machine_id UUID, event_id UUID NULL, label TEXT, -- fault name | false_alarm
  source TEXT, created_at TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE maintenance_records (     -- owner fixes, logged repairs and job cards; cost feeds weekly reports
  id UUID PRIMARY KEY, machine_id UUID REFERENCES machines(id), event_id UUID NULL REFERENCES anomaly_events(id),
  done_by TEXT CHECK (done_by IN ('owner','mechanic')), problem TEXT,   -- ActualFault value
  description TEXT, parts JSONB, cost_inr INT NULL CHECK (cost_inr >= 0),
  done_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX ON maintenance_records (machine_id);

CREATE TABLE telegram_links (          -- one-time code behind t.me/<bot>?start=<code>
  code TEXT PRIMARY KEY, owner_id UUID REFERENCES owners(id), expires_at TIMESTAMPTZ, used_at TIMESTAMPTZ NULL
);

CREATE TABLE message_deliveries (      -- copy of an owner message on Telegram or email (Twilio uses messages.sent_at)
  id UUID PRIMARY KEY, message_id UUID REFERENCES messages(id), channel TEXT CHECK (channel IN ('telegram','email')),
  sent_at TIMESTAMPTZ NULL, external_id TEXT NULL, attempts INT DEFAULT 0, error TEXT NULL,
  last_attempt_at TIMESTAMPTZ NULL,   -- email retry: at least 5 min between tries, 3 tries, nothing older than 24 h
  payload JSONB NULL,                 -- email: {to, subject, html, text}, kept to resend it
  UNIQUE (message_id, channel)
);

CREATE TABLE reports (                 -- finished owner reports; the unique key keeps the scheduler idempotent
  id UUID PRIMARY KEY, owner_id UUID REFERENCES owners(id), period TEXT CHECK (period IN ('daily','weekly','monthly')),
  start_date DATE, end_date DATE, data JSONB, message_id UUID NULL REFERENCES messages(id),
  created_at TIMESTAMPTZ DEFAULT now(), UNIQUE (owner_id, period, start_date)
);
-- owners also has: email TEXT NULL, telegram_chat_id BIGINT NULL UNIQUE, report_frequency TEXT DEFAULT 'weekly' (off|daily|weekly|monthly)

CREATE TABLE audit_log (               -- append-only; no UPDATE/DELETE grants for the app user
  id BIGSERIAL PRIMARY KEY, ts TIMESTAMPTZ DEFAULT now(), actor TEXT,   -- system|agent|owner|mechanic|operator
  action TEXT, entity TEXT, entity_id UUID, details JSONB
);
```

## 3. Phone-side (Room) tables

| Table | Columns |
|-------|---------|
| `feature_rows` | row_id (PK), machine_id, ts, features_json, anomaly_score, health_index, model_version, synced (bool) |
| `alerts` | id, ts, type (anomaly / sensor_silent), score, sms_sent, acknowledged |
| `pending_plans` | plan_id, plan_json, voice_path, state |
| `config` | machine_id, threshold, baseline stats (mean/std per feature), model_version |

Retention job deletes `feature_rows` older than 30 days that are `synced = true`.
