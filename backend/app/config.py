from functools import lru_cache

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

PUBLIC_TOKENS = {"", "change-me"}


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql+psycopg://spandan:spandan@localhost:5433/spandan"
    test_database_url: str = "postgresql+psycopg://spandan:spandan@localhost:5433/spandan_test"
    api_token: str = "change-me"
    dev_mode: bool = False          # allows the public default token; never set it on a shared server
    sandbox_enabled: bool = True    # /sim routes (reset wipes dealers, mechanics, quotes, jobs)

    # LLMs for the coordinator agent, tried in this order; the next one takes over on any failure.
    # Groq first: in live tests it wrote correct Kannada/Hindi script, while Gemini flash was
    # overloaded (503) and flash-lite wrote Kannada in English letters.
    agent_providers: str = "lyzr,groq,gemini"  # Lyzr first (hackathon partner); the others are fallbacks
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.5-flash-lite"  # flash models were overloaded (503) on the free tier
    groq_api_key: str = ""
    groq_model: str = "openai/gpt-oss-120b"
    # Lyzr Agent Studio (hackathon partner): the agent's reasoning runs on a Lyzr agent; tools stay on our server
    lyzr_api_key: str = ""
    lyzr_agent_id: str = ""         # the coordinator agent (created by scripts/lyzr_setup.py)
    lyzr_base_url: str = "https://agent-prod.studio.lyzr.ai/v3"
    agent_auto_plan: bool = True  # plan automatically when an anomaly event is diagnosed
    agent_max_tool_calls: int = 12
    agent_timeout_s: int = 90
    llm_request_timeout_s: float = 30  # per model call; a hung provider falls back instead of blocking

    # Approval engine: how often to send 24 h reminders / expire 48 h-old plans (0 = off)
    approval_sweep_interval_s: float = 300

    # Diagnosis + RUL (M2-26). Paths are relative to backend/; the files come from the ML runs.
    # The model file is a pickle: only ever point this at our own trained artifact.
    diagnosis_model_path: str = "../ml/results/diagnosis-ens-v3.joblib"  # ensemble passed the switch rule vs v3 (ml/REPORT.md §1)
    rul_config_path: str = "../ml/results/rul_config_v1.json"
    default_repair_days: float = 3.0   # repair deadline when RUL has no trend yet (conservative)
    reading_interval_min: float = 1.0  # one reading per minute on the phone (the web demo runs faster)
    raw_windows_keep: int = 12         # raw windows kept per machine and kind

    # Voice (M2-27 – M2-31): Gnani TTS for the plan's voice note, STT for the owner's spoken reply.
    # No key = no voice; the owner reads the text and taps Approve/Reject.
    gnani_api_key: str = ""
    gnani_tts_url: str = "https://api.vachana.ai/api/v1/tts/inference"
    gnani_stt_url: str = "https://api.vachana.ai/stt/v3"
    gnani_tts_model: str = "timbre-v3.0"
    gnani_stt_model: str = "prisma-v3.0"
    # v3.0 voices speak every language; these sounded clear in our Kannada/Hindi tests
    gnani_voice_kn: str = "Shruthi"
    gnani_voice_hi: str = "Shivani"
    gnani_voice_en: str = "Shruthi"
    voice_timeout_s: float = 20       # per Gnani call; on timeout the owner gets text + buttons
    voice_dir: str = "var/voice"      # generated notes and recorded replies (relative to backend/)
    voice_max_reply_bytes: int = 5_000_000
    voice_max_reply_s: float = 30     # Gnani STT limit
    voice_reask_max: int = 2          # unclear replies re-asked this many times, then tap buttons

    # Owner messages by WhatsApp or SMS through Twilio. No SID = messages stay in the app only.
    twilio_account_sid: str = ""
    twilio_auth_token: str = ""
    twilio_from: str = ""             # "whatsapp:+14155238886" (WhatsApp sandbox) or "+1..." for SMS
    public_base_url: str = ""         # the URL Twilio calls (e.g. an ngrok address); it signs that URL
    delivery_interval_s: float = 5    # how often unsent owner messages are sent (0 = off)
    ffmpeg_path: str = "ffmpeg"

    # Telegram bot (free): owner messages out, text replies in, reports. No token = off.
    telegram_bot_token: str = ""
    telegram_bot_username: str = ""   # empty = read once from getMe
    telegram_poll_timeout_s: int = 25
    # Email reports through Resend (free plan). No key = no email.
    resend_api_key: str = ""
    report_from_email: str = "SPANDAN <onboarding@resend.dev>"
    # Scheduled owner reports (IST): hour of day, weekday for weekly (0 = Monday), tick in seconds (0 = off)
    report_hour_ist: int = 8
    report_weekday: int = 0
    report_interval_s: float = 600
    # Silent-sensor / power-cut alerts to the owner: tick in seconds (0 = off), minutes of silence before the alert
    alert_interval_s: float = 120
    silent_alert_minutes: int = 30
    # "Estimated money saved" per alert caught early: a breakdown costs this much plus days of lost income
    breakdown_cost_inr: int = 8000
    breakdown_days_lost: int = 2
    mill_daily_income_inr: int = 1500

    # Web app on another origin than the API (comma list of origins). Empty = no CORS (same domain behind a proxy).
    cors_origins: str = ""
    # Where the web app lives (https://app.example.com). The plan email links to <this>/machine?plan=<id>; empty = no link.
    public_app_url: str = ""

    # Anomaly rule on the server (backup for the phone's own alert)
    server_alert_consecutive: int = 3

    # Telemetry acceptance window
    max_future_skew_minutes: int = 10
    max_row_age_days: int = 60
    max_rows_per_batch: int = 1000


    @model_validator(mode="after")
    def _token_is_secret(self) -> "Settings":
        if self.api_token.strip() in PUBLIC_TOKENS and not self.dev_mode:
            raise ValueError("API_TOKEN is empty or the public default 'change-me'. "
                             "Set a secret token, or DEV_MODE=true for a local-only run.")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
