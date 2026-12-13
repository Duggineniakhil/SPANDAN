"""Twilio calls this when the owner replies on WhatsApp or SMS. No bearer token: the request is
trusted only if Twilio's signature (made with our auth token) matches."""
import httpx
from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response, status
from fastapi.concurrency import run_in_threadpool
from sqlalchemy.orm import Session

from app.api.voice import llm_providers, voice_provider
from app.approval.decision import DecisionError
from app.config import Settings, get_settings
from app.db import get_db
from app.events import plan_in_background
from app.sms.delivery import twilio_enabled
from app.sms.inbound import handle_text_reply, handle_voice_note, valid_signature
from app.voice.audio import AudioError
from app.voice.provider import VoiceProvider

router = APIRouter(tags=["sms"])
TWILIO_MEDIA = "https://api.twilio.com/"
EMPTY_TWIML = '<?xml version="1.0" encoding="UTF-8"?><Response/>'  # replies go out through the outbox


async def fetch_media(url: str, settings: Settings) -> bytes:
    """Download the owner's voice note from Twilio (needs our credentials). Only Twilio's own media
    host is fetched, so a forged URL can't make the server call elsewhere."""
    if not url.startswith(TWILIO_MEDIA):
        raise AudioError(422, "Unexpected media address")
    async with httpx.AsyncClient(follow_redirects=True, timeout=20) as client:
        r = await client.get(url, auth=(settings.twilio_account_sid, settings.twilio_auth_token))
    if r.status_code >= 400:
        raise AudioError(422, f"Could not download the voice note ({r.status_code})")
    if len(r.content) > settings.voice_max_reply_bytes:
        raise AudioError(413, "Recording too large")
    return r.content


@router.post("/webhooks/twilio", response_class=Response)
async def twilio_webhook(request: Request, background: BackgroundTasks, db: Session = Depends(get_db),
                         llms: list | None = Depends(llm_providers),
                         voice: VoiceProvider | None = Depends(voice_provider)) -> Response:
    settings = get_settings()
    if not twilio_enabled(settings):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "WhatsApp/SMS is not configured")
    params = {k: str(v) for k, v in (await request.form()).items()}
    # Twilio signs the public URL it called, which differs from ours behind a tunnel or proxy
    url = str(request.url)
    if settings.public_base_url:
        url = settings.public_base_url.rstrip("/") + request.url.path + (f"?{request.url.query}" if request.url.query else "")
    if not valid_signature(url, params, request.headers.get("X-Twilio-Signature", ""), settings.twilio_auth_token):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Bad signature")

    sender = params.get("From", "")
    channel = "whatsapp" if sender.startswith("whatsapp:") else "sms"
    phone = sender.removeprefix("whatsapp:")
    try:
        if params.get("NumMedia", "0") != "0" and params.get("MediaContentType0", "").startswith("audio/"):
            audio = await fetch_media(params.get("MediaUrl0", ""), settings)
            r = await run_in_threadpool(handle_voice_note, db, phone, audio, channel=channel,
                                        provider=voice, llm_providers=llms)
        else:
            r = await run_in_threadpool(handle_text_reply, db, phone, params.get("Body", "").strip()[:1000],
                                        channel=channel, llm_providers=llms)
    except (DecisionError, AudioError):  # refused and audited, or not usable audio: nothing approved
        r = None
    if r and r.replan_event_id and settings.agent_auto_plan:
        background.add_task(plan_in_background, r.replan_event_id, r.question)
    return Response(EMPTY_TWIML, media_type="application/xml")
