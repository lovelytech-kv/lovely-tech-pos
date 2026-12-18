import asyncio
import logging
import os
import subprocess
from contextlib import asynccontextmanager
from pathlib import Path
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from psycopg import errors as psycopg_errors
from sqlalchemy.exc import DataError
from fastapi.middleware.cors import CORSMiddleware
from app.core.config import settings
from app.core.env_bootstrap import RELEASE_APP_VERSION
from app.api.router import api_router
from app.api.routes.discovery import router as discovery_router
from app.core.config import log_resolved_settings, validate_production_settings
from app.core.logging import RequestContextMiddleware, configure_logging, get_request_id
from app.services.error_logging import record_backend_exception
from app.backup.auto import run_pending_sync_once
from app.backup.scheduled import ScheduledBackupRunner
from app.core.mdns import start_mdns_advertisement, stop_mdns_advertisement
from app.core.discovery import start_udp_discovery_responder, stop_udp_discovery_responder
from app.core.schema_version import verify_alembic_version
from app.core.time_sync import start_time_sync, stop_time_sync
from app.core.db_health import ping_database
from app.services.update_checker import run_update_check_loop
from sqlalchemy import select

validate_production_settings()
configure_logging()
# Show which env file and database the server resolved before it serves traffic.
log_resolved_settings()

log = logging.getLogger("app.startup")
REPO_ROOT = Path(__file__).resolve().parents[2]


def _get_git_sha() -> str | None:
    """Short commit hash of the running checkout, or None when unavailable."""
    try:
        return subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"],
            cwd=REPO_ROOT,
            stderr=subprocess.DEVNULL,
            timeout=2,
        ).decode().strip() or None
    except Exception:
        return None


# Exposed on /health so an operator can confirm a restart actually loaded the
# new code (e.g. after a merge/deploy).
BUILD_SHA = os.getenv("LTPOS_BUILD_SHA") or _get_git_sha() or "unknown"


async def _pending_backup_sync_loop() -> None:
    """Queued Google Drive upload: retry PENDING_SYNC backups until the network is back."""
    while True:
        await asyncio.sleep(max(30, settings.backup_sync_retry_interval_seconds))
        await asyncio.to_thread(run_pending_sync_once)


def _machine_role() -> str:
    """This machine's role from the single-row identity table.

    A fresh install has no identity row yet: default to SERVER, matching the
    mDNS behaviour and setup defaults. If the DB cannot be read we also default
    to SERVER (the scheduler is still protected by the advisory lock).
    """
    try:
        from app.db.session import get_session_factory
        from app.models.machine_identity import MachineIdentity
        db = get_session_factory()()
        try:
            machine = db.scalar(select(MachineIdentity).limit(1))
            if machine is None:
                return 'SERVER'
            return (machine.machine_role or 'SERVER').upper()
        finally:
            db.close()
    except Exception:
        return 'SERVER'


def _should_advertise_mdns() -> bool:
    """Only SERVER machines broadcast mDNS.
    CLIENT machines must not create phantom server entries on the LAN."""
    return _machine_role() == 'SERVER'


@asynccontextmanager
async def lifespan(app: FastAPI):
    # M7 — re-check production settings when the app starts serving traffic.
    validate_production_settings()
    log.info("build=%s", BUILD_SHA)
    # Only SERVER machines advertise. CLIENT must not broadcast phantom
    # server entries that confuse discovery on the LAN.
    advertise = _should_advertise_mdns()
    mdns_task = (
        asyncio.create_task(asyncio.to_thread(start_mdns_advertisement))
        if advertise
        else None
    )
    # Chunk 4.5 — UDP responder runs alongside mDNS. It is best-effort: a
    # busy port logs a warning and must never block or crash startup.
    udp_task = (
        asyncio.create_task(asyncio.to_thread(start_udp_discovery_responder))
        if advertise
        else None
    )
    sync_task = asyncio.create_task(_pending_backup_sync_loop()) if settings.google_drive_rclone_remote else None
    # Phase 16: warn (never block or crash) when the DB schema version does not
    # match the migration head shipped in code.
    schema_task = asyncio.create_task(asyncio.to_thread(verify_alembic_version))
    # Measure clock drift in the background. Never blocks startup: the shop LAN
    # may be offline, and the POS must still open.
    ntp_task = start_time_sync()
    # Chunk 18a — nightly verified backup + durable Google Drive upload queue.
    # Only the SERVER owns the authoritative DB, so only the SERVER may schedule
    # backups and drain the upload queue. A CLIENT laptop that happens to run a
    # local API for mDNS/discovery must never start a second scheduler.
    # Chunk 19 — GitHub release check (SERVER only). CLIENT requests are routed
    # to the SERVER, so a second check on every laptop would be wasted traffic.
    update_task = None
    backup_runner = None
    backup_task = None
    if _machine_role() == 'SERVER':
        update_task = asyncio.create_task(run_update_check_loop())
        # The runner never blocks startup; a missing branch/config is a no-op.
        backup_runner = ScheduledBackupRunner()
        backup_task = asyncio.create_task(backup_runner.run())
        app.state.backup_runner = backup_runner
        app.state.backup_runner_task = backup_task
    else:
        app.state.backup_runner = None
        app.state.backup_runner_task = None
        log.info('{"event":"ScheduledBackupRunner skipped","reason":"CLIENT role"}')
    try:
        yield
    finally:
        stop_time_sync(ntp_task)
        if backup_task is not None and not backup_task.done():
            await backup_runner.stop()
            backup_task.cancel()
            try:
                await asyncio.wait_for(backup_task, timeout=5)
            except (asyncio.CancelledError, asyncio.TimeoutError):
                pass
            except Exception:
                pass
        if update_task is not None and not update_task.done():
            update_task.cancel()
        if schema_task is not None and not schema_task.done():
            schema_task.cancel()
        if sync_task is not None:
            sync_task.cancel()
        if mdns_task is not None:
            try:
                await mdns_task
            except Exception:
                pass
            await asyncio.to_thread(stop_mdns_advertisement)
        if udp_task is not None:
            try:
                await udp_task
            except Exception:
                pass
            await asyncio.to_thread(stop_udp_discovery_responder)


app = FastAPI(
    title=settings.app_name,
    version=RELEASE_APP_VERSION,
    lifespan=lifespan,
)
app.state.build_sha = BUILD_SHA

# The desktop/Tauri client and the Vite development client are separate origins
# from the LAN FastAPI server. Keep the allow-list explicit; never use `*` for
# a credential-bearing POS API.
_cors_origins = [x.strip() for x in settings.cors_origins.split(",") if x.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Idempotency-Key"],
)
# Outermost: every request gets a correlation id, and every access line is JSON.
app.add_middleware(RequestContextMiddleware)


@app.exception_handler(DataError)
async def _invalid_identifier_handler(request: Request, exc: DataError):
    """A malformed id in the URL (e.g. /returns/abc) used to surface as HTTP 500; it is simply 'not found'."""
    if isinstance(getattr(exc, "orig", None), psycopg_errors.InvalidTextRepresentation):
        return JSONResponse(status_code=404, content={"detail": "Record not found (invalid identifier)"})
    raise exc


@app.exception_handler(Exception)
async def _unhandled_exception_handler(request: Request, exc: Exception):
    """Capture unhandled 500s in error_logs, then return the normal JSON 500.

    Error logging is best-effort: a failed INSERT must never mask or replace the
    original response. 4xx paths never reach this handler (HTTPException has its
    own handler), so only genuine server faults are recorded.
    """
    request_id = getattr(request.state, 'request_id', None) or get_request_id()
    log.exception(
        "unhandled exception",
        extra={"event": "unhandled_exception", "path": request.url.path, "request_id": request_id},
    )
    record_backend_exception(request, exc)
    return JSONResponse(
        status_code=500,
        content={"detail": "Internal Server Error", "request_id": request_id},
    )


app.include_router(api_router)
app.include_router(discovery_router)

# The web/desktop client probes `${API base}/health` (i.e. /api/v1/health); /health stays for scripts.
@app.get("/api/v1/health", tags=["system"], include_in_schema=False)
@app.get("/health", tags=["system"])
def health():
    """Liveness + DB reachability.

    200 {"status":"ok"} only when SELECT 1 succeeds; 503 {"status":"degraded",
    "db":"down"} otherwise. The payload never includes the DSN or exception text.
    """
    db_ok, _db_error = ping_database()
    if not db_ok:
        return JSONResponse(
            status_code=503,
            content={"status": "degraded", "db": "down", "build": BUILD_SHA},
        )

    result: dict = {
        "status": "ok",
        "service": settings.app_name,
        "version": app.version,
        "build": BUILD_SHA,
        "db": "ok",
    }
    try:
        from app.models.shop_identity import ShopIdentity
        from app.db.session import get_session_factory
        db = get_session_factory()()
        try:
            shop = db.scalar(select(ShopIdentity).limit(1))
            if shop:
                result["shop_uuid"] = str(shop.shop_uuid)
                result["shop_name"] = shop.shop_name
        finally:
            db.close()
    except Exception:
        pass
    return result

@app.get("/health/readiness", tags=["system"])
def readiness():
    db_ok, _db_error = ping_database()
    if not db_ok:
        return JSONResponse(
            status_code=503, content={"status": "degraded", "database": "down"}
        )
    return {"status": "ready", "database": "ok", "version": app.version}
