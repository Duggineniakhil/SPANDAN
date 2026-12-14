import asyncio
import contextlib
from collections.abc import AsyncIterator

from fastapi import APIRouter, Depends, FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import OperationalError

from app.api import (
    dashboard,
    events,
    feedback,
    machines,
    mechanics,
    owners,
    plans,
    reports,
    runlog,
    sim,
    sms,
    telemetry,
    voice,
)
from app.alerts import alert_loop
from app.approval.sweep import sweep_loop
from app.config import get_settings
from app.db import engine
from app.reports import email_loop, report_loop
from app.security import authorize
from app.sms.delivery import delivery_loop, twilio_enabled
from app.telegram import telegram_delivery_loop, telegram_enabled, telegram_loop


@contextlib.asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    tasks = []
    if settings.approval_sweep_interval_s > 0:
        tasks.append(asyncio.create_task(sweep_loop(settings.approval_sweep_interval_s)))
    if settings.delivery_interval_s > 0 and twilio_enabled(settings):
        tasks.append(asyncio.create_task(delivery_loop(settings.delivery_interval_s)))
    if telegram_enabled(settings):
        tasks.append(asyncio.create_task(telegram_loop(settings)))
        if settings.delivery_interval_s > 0:
            tasks.append(asyncio.create_task(telegram_delivery_loop(settings.delivery_interval_s)))
    if settings.report_interval_s > 0:
        tasks.append(asyncio.create_task(report_loop(settings.report_interval_s)))
    if settings.alert_interval_s > 0:
        tasks.append(asyncio.create_task(alert_loop(settings.alert_interval_s)))
    if settings.delivery_interval_s > 0 and settings.resend_api_key:
        tasks.append(asyncio.create_task(email_loop(settings.delivery_interval_s)))
    yield
    for task in tasks:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task


app = FastAPI(title="SPANDAN API", version="0.1.0", lifespan=lifespan)


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
    # Drop the echoed input: it can contain NaN/Infinity, which can't be JSON-encoded
    # and would otherwise turn a 422 into a 500.
    errors = [{"loc": e.get("loc"), "msg": e.get("msg"), "type": e.get("type")} for e in exc.errors()]
    return JSONResponse(status_code=status.HTTP_422_UNPROCESSABLE_CONTENT, content={"detail": errors})


api = APIRouter(prefix="/api/v1", dependencies=[Depends(authorize)])
api.include_router(owners.router)
api.include_router(reports.router)
api.include_router(machines.router)
api.include_router(telemetry.router)
api.include_router(runlog.router)
api.include_router(events.router)
api.include_router(plans.router)
api.include_router(voice.router)
api.include_router(feedback.router)
api.include_router(dashboard.router)
api.include_router(sim.router)
api.include_router(mechanics.router)
app.include_router(api)
# Twilio's callback carries no bearer token; it is checked by signature instead
app.include_router(sms.router, prefix="/api/v1")
app.include_router(owners.pair_router, prefix="/api/v1")  # no token: the pairing code is the proof


@app.get("/health", tags=["meta"], responses={503: {"description": "The database is not reachable"}})
def health():
    """ok only if the database answers too: the web app's setup screen shows this to the person running the demo."""
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
    except OperationalError:
        return JSONResponse({"status": "database_down"}, status_code=status.HTTP_503_SERVICE_UNAVAILABLE)
    return {"status": "ok"}
