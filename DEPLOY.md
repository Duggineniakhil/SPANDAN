# Deploy SPANDAN for free: Vercel + Render + Supabase

The web app on **Vercel**, the backend on **Render**, the database on **Supabase**. All three free plans need
no card. **Never add a payment method** to any of them: without a card, going over a free limit pauses the
service instead of billing you.

```
Browser ──https──► Vercel (web app, static)
                     │  /api/* and /health are proxied (same origin, no CORS)
                     ▼
                   Render (backend, Docker, free web service) ──► Supabase (Postgres, free)
                     ▲
UptimeRobot pings /health every 5 min, so Render never sleeps
```

Why these three: Render's own free Postgres is deleted after 30 days, and Neon's free plan has ~400 awake hours a
month, while our backend touches the database every few seconds. Supabase's free Postgres stays on and only
pauses after a week with no activity.

---

## 1. Supabase: the database

1. Sign up at supabase.com (GitHub login is fine). **New project**: name `spandan`, a strong database password
   (save it), region **Southeast Asia (Singapore)** (next to the Render server).
2. When it is ready: **Connect** → **Session pooler** → copy the URI. It looks like
   `postgresql://postgres.<ref>:[YOUR-PASSWORD]@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`
   (use the session pooler, not "Direct connection": that one is IPv6 only and Render can't reach it).
3. Turn it into our `DATABASE_URL`: change `postgresql://` to `postgresql+psycopg://`, put in your password,
   and add `?sslmode=require` at the end:
   ```
   postgresql+psycopg://postgres.<ref>:<password>@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres?sslmode=require
   ```
   If the password has `@`, `:` or `/`, URL-encode those characters.

The tables are created by the backend itself on every start (`alembic upgrade head`).

## 2. Render: the backend

1. Make an admin token (this is the **support key** you type into the web app):
   ```powershell
   python -c "import secrets; print(secrets.token_urlsafe(32))"
   ```
2. Sign up at render.com with GitHub. **New** → **Blueprint** → pick this repository and branch. Render reads
   [`render.yaml`](render.yaml) and asks for the secrets:
   - `DATABASE_URL`: from step 1.
   - `API_TOKEN`: the token you just made.
   - LLM keys: at least `GROQ_API_KEY` and/or `GEMINI_API_KEY` (both have free tiers). Add `LYZR_API_KEY` and
     `LYZR_AGENT_ID` if you use Lyzr. Providers are tried in order; a missing key just falls through.
   - Optional: `GNANI_API_KEY` (voice; without it owners get text and taps), `TELEGRAM_BOT_TOKEN` +
     `TELEGRAM_BOT_USERNAME` (free owner messages), `RESEND_API_KEY` + `REPORT_FROM_EMAIL` (email). Leave the
     rest empty. `PUBLIC_APP_URL` is the Vercel address from step 3 (fill it in afterwards; plan emails link to it).
     `CORS_ORIGINS` stays empty: Vercel proxies `/api`, so the browser sees one site.
3. Deploy. The first build takes several minutes. Then open `https://<service>.onrender.com/health`: it must
   say `{"status":"ok"}`. Note the exact address; if `spandan-api` was taken, Render adds a suffix.

**Demo dealers and mechanics (once):** the agent needs dealers to quote. In Render → Environment, set
`SANDBOX_ENABLED` to `true` and save (it redeploys), then:
```powershell
curl.exe -X POST https://<service>.onrender.com/api/v1/sim/reset -H "Authorization: Bearer <API_TOKEN>"
```
Then set `SANDBOX_ENABLED` back to `false` (a shared server must not expose the reset; CLAUDE.md).

## 3. Vercel: the web app

1. If the Render address is not `spandan-api.onrender.com`, edit the two addresses in
   [`frontend/vercel.json`](frontend/vercel.json) and push.
2. Sign up at vercel.com with GitHub (Hobby plan). **Add New** → **Project** → import this repository.
   **Root Directory: `frontend`**. Vercel detects Vite; `vercel.json` sets the build. No environment variables:
   the admin token is never put on Vercel.
3. Deploy, then open the `https://<project>.vercel.app` address.

## 4. UptimeRobot: keep it awake and tell you when it is down

Render's free service sleeps after 15 minutes without requests, and while it sleeps the reminders, plan expiry,
message delivery, Telegram and reports all stop. Sign up at uptimerobot.com (free): **New monitor** → HTTP(s) →
`https://<service>.onrender.com/health` → every **5 minutes** → your email as the alert contact.
One service running all month uses ~744 of Render's 750 free hours, so run only this one free service.

## 5. Use it

- Live: https://spandan-bay.vercel.app (backend https://spandan-api.onrender.com).
- Owners set up a mill themselves on **Setup** (open sign-up, no key). Only the support pages (Fleet, Mechanics)
  ask for the **support key** (the `API_TOKEN`), once per tab. Give it only to whoever runs the judge dashboard.
- It is https, so Web Bluetooth (sensor box), the microphone and "Install app" work in Chrome on Android.
- Mechanics sign up on the Mechanic page as usual.

## 6. Backups (do this, free plans keep none for you)

Weekly, from your laptop (Docker; use a Postgres image at least as new as Supabase's, see Settings → Infrastructure):
```powershell
docker run --rm -v ${PWD}:/out postgres:17 pg_dump "<DATABASE_URL without +psycopg and ?sslmode>" --no-owner -Fc -f /out/spandan-backup.dump
```
Keep the file off the cloud account. Restore into any Postgres with `pg_restore --no-owner -d <url> spandan-backup.dump`.

## Limits to know

| Service | Free limit | What happens |
|---------|-----------|--------------|
| Render | 750 instance hours/month; may restart any time; files are lost on restart | Over the hours: paused until next month. A restart loses cached voice notes (made again on the next play) |
| Render | First request after sleep takes ~1 min | Avoided by the UptimeRobot ping |
| Supabase | 500 MB database; paused after 1 week with no activity | ~1,440 readings a day per running sensor; check Database → Usage monthly |
| Vercel | Hobby plan is for non-commercial use | Fine for a demo; a paid plan is needed for a commercial service |

If something is down: UptimeRobot emails you; Render → Logs shows the backend; Supabase → Logs shows the database.
