import asyncio
import contextlib
from collections.abc import AsyncIterator

from fastapi import APIRouter, Depends, FastAPI, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import OperationalError

from app.api import dashboard, events, feedback, machines, mechanics, owners, plans, sim, telemetry, voice
from app.approval.sweep import sweep_loop
from app.config import get_settings
from app.db import engine
from app.security import authorize


@contextlib.asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    interval = get_settings().approval_sweep_interval_s
    task = asyncio.create_task(sweep_loop(interval)) if interval > 0 else None
    yield
    if task:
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
api.include_router(machines.router)
api.include_router(telemetry.router)
api.include_router(events.router)
api.include_router(plans.router)
api.include_router(voice.router)
api.include_router(feedback.router)
api.include_router(dashboard.router)
api.include_router(sim.router)
api.include_router(mechanics.router)
app.include_router(api)


@app.get("/health", tags=["meta"], responses={503: {"description": "The database is not reachable"}})
def health():
    """ok only if the database answers too: the web app's setup screen shows this to the person running the demo."""
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
    except OperationalError:
        return JSONResponse({"status": "database_down"}, status_code=status.HTTP_503_SERVICE_UNAVAILABLE)
    return {"status": "ok"}
