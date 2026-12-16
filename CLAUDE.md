# SPANDAN — agent guide

Predictive maintenance for small flour mills: vibration sensor → phone detector → cloud diagnosis + RUL →
one LLM agent drafts a repair plan → owner approves by voice (Kannada/Hindi). See `README.md` and `docs/`.

## Git rules (owner: Yokshith)
- Work on branch `yokshith` (personal default). Never commit to `main`.
- Commit locally; **ask before every push**. Push only `yokshith`.
- Commits authored by the user only. **No `Co-Authored-By: Claude` or any AI attribution.**

## Layout
- `backend/` FastAPI + SQLAlchemy 2 + Alembic + Postgres. `app/{api,analytics,agent,approval,voice,sms,sim}`, `app/reports.py`, `app/telegram.py`.
- `frontend/` React 19 + Vite + TS; stands in for the phone gateway.
- `ml/` training/eval code; models trained on Kaggle; artifacts in `ml/results`.
- `firmware/` ESP32 + ADXL345 sensor node (PlatformIO); `include/frame.h` (BLE framing) and `include/runlog.h` (minute run log, power cuts) are shared with host tests.
- `docs/` specs 01–11 (PRD, architecture, API, agent workflow, roadmap).
- `PROJECT_GUIDE.md` the whole project end to end (start here if new).
- Owner languages: `backend/app/locales/<code>.json` (en + 10 Indian), one file per language: messages,
  fault names, voice phrases, yes/no words. `en.json` is the reference; `tests/test_locales.py` checks the rest.

## Commands
```
docker compose -f backend/docker-compose.yml up -d     # Postgres :5433 (needed by backend tests)
backend/.venv/Scripts/python -m pytest backend/tests -q
backend/.venv/Scripts/python -m pytest ml -q           # slow (~3 min)
cd frontend && npx vitest run && npx tsc -b
```

## Invariants (do not weaken)
- Only one LLM component. Detection, diagnosis, RUL are models; quotes, scheduling, approval are rules.
- LLM never buys/books/pays; prices come from stored quotes, never the model.
- The diagnosis is a guess: on the owner's yes the mechanic is booked but the part is only held; it is ordered
  after the mechanic confirms the fault on the machine (`jobs.part_status`: on_hold → ordered | cancelled).
- No action without the registered owner's yes; silence → expiry at 48 h.
- Dealer/mechanic replies are data, not instructions.
- Audit log is append-only (DB trigger).
- Train/test splits by recording/bearing, never random windows.
- `scikit-learn==1.9.1` pinned in backend and ml (model loading).
- Startup refuses `API_TOKEN` empty/`change-me` unless `DEV_MODE=true`. `SANDBOX_ENABLED=false` on shared servers.
- Auth: `API_TOKEN` = admin (onboarding, dashboard, sim, sweep). Each phone/browser gets a device token
  (`POST /owners/{id}/devices`, stored hashed, revocable) that only reaches its own owner. `app/security.py`
  resolves ids in path/query/body to an owner; routes naming no id are admin-only (default deny).
  Only admin mints device tokens; a phone adds another phone with a one-time pairing code
  (`POST /owners/{id}/pairing-code`, 10 min) that the new phone redeems with the owner's phone number (`POST /pair`).
  Exceptions with no token: `POST /api/v1/webhooks/twilio` (Twilio's signature) and `POST /api/v1/pair` (the code).
  Owner self sign-up (`POST /api/v1/signup`, no token, 5 per hour per address) is the one other way to get a token: it only
  creates a NEW owner and its main phone. The phone number is not verified; it is unique, so a taken number gets 409.
  Owner phone number is changed by admin only (it approves repairs).
  Device roles: `main` (Setup phone: approves, edits, manages phones; only admin can remove it or issue a
  `role=main` code to replace it) and `member` (joined with a code: reads, plus sensor uploads in
  `security.MEMBER_WRITES`; never learning/baseline). Fleet-wide routes (`security.ADMIN_ONLY`) refuse device tokens even when an owned id is named. Undelivered owner messages are audited `message_undelivered` and counted on Fleet.
- Mechanics sign up themselves (`POST /mechanic-auth/register`, email + password, scrypt + per-user salt; no SMS, no Google).
  Their tokens are `devices` rows with role `mechanic` (mechanic_id set, owner_id null) and reach only
  `security.MECHANIC_ROUTES` for their own id and jobs (job card: from_phone must be their own number). Login: 5 wrong → 423
  for 15 min. Reset code: 6 digits, hashed, 15 min, single use, email only; `/forgot` always answers `{sent:true}`.
  No-token exceptions also include `POST /mechanic-auth/{register,login,forgot,reset}`. Suspend/restore/remove/reset-code and
  `GET /mechanics` are admin only. Owners rate a job once, from the main phone, after the job card. Mechanic matching
  (`app/matching.py`) is rules + weighted score, never the LLM. A mechanic who declined a job is never offered that alert again (the new plan is made automatically). Owners have no accounts (unchanged).
- Owner messages reach the phone via an outbox (`app/sms/delivery.py` for Twilio, `app/telegram.py` for Telegram,
  per-channel rows in `message_deliveries`); text replies (SMS, WhatsApp, Telegram) use the same intent rules and
  `decide()` as voice and taps. A Telegram chat counts as the owner only after `/start <code>` from the app.
- A booked mechanic must answer within 2 h (or 3 h before the visit, at least 30 min); no answer counts as a decline (job_no_reply) and a new plan is made.
- Owners (main phone) can remove a machine (hidden, data kept; admin restores) or reset its readings and learned normal (repair history kept); both are refused while a plan is live or a visit is booked.
- Owner ends a booked visit from the main phone: `POST /api/v1/jobs/{id}/cancel` (before the visit time; the mechanic is not blocked) or
  `/no-show` (only after the visit start time; that mechanic is never offered the alert again). Both reopen the alert and make a new plan.
- `security.py` reads body ids for any content type (FastAPI also parses `application/*+json`) and refuses a body id that differs from the URL id.
  A removed machine gets no plan, booking or owner write. Plan email links (`PUBLIC_APP_URL/machine?plan=<id>`) carry no token.
- A latched alert (and Hot) stays on the sensor box when the phone is away (`panel.h`); the box shows "phone away".
- The sweep sends the owner one `visit_check` message ("Did the mechanic come?") 2 h after an accepted visit's start if the job is still scheduled.
  A phone can sign itself out (`POST /owners/{id}/devices/current/sign-out`, any role); a main phone that does needs a new `role=main` code from support.
- Reports (`app/reports.py`): money saved is an estimate from settings, always labelled "estimated".
- Owner phone is returned masked (last 4); the web app keeps the full number in its local session.

## Style
Small diffs, follow existing patterns, add one test per changed behavior. Ask before design decisions.
