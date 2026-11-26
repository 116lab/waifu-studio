"""Internal, lock-limited HTTP service for model downloads."""

from __future__ import annotations

import os
import threading
import time
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import uvicorn
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request

from waifu_api.admin import check_admin_token
from waifu_api.errors import (
    CodedHTTPException,
    ErrorCode,
    install_error_handlers,
)
from waifu_api.models_engine import (
    DOWNLOADABLE_KINDS,
    AlreadyPresent,
    Busy,
    ModelsEngine,
    ModelState,
    NotPresent,
    UnknownModel,
    configure_quiet_logging,
)
from waifu_api.models_lock import ModelLockEntry, load_effective_lock


class RequestActivity:
    """Thread-safe timestamp of the most recent helper request."""

    def __init__(self, clock: Callable[[], float]) -> None:
        self._clock = clock
        self._lock = threading.Lock()
        self._last_request = clock()

    def touch(self) -> None:
        with self._lock:
            self._last_request = self._clock()

    def last_request(self) -> float:
        with self._lock:
            return self._last_request


class IdleMonitor:
    """Set the server's exit flag after an idle interval while no operation runs."""

    def __init__(
        self,
        server: Any,
        engine: ModelsEngine,
        activity: RequestActivity,
        *,
        clock: Callable[[], float] = time.monotonic,
        interval_seconds: float,
    ) -> None:
        self.server = server
        self.engine = engine
        self.activity = activity
        self.clock = clock
        self.interval_seconds = interval_seconds

    def poll(self) -> bool:
        if self.server.should_exit:
            return True
        if self.engine.busy():
            return False
        last_operation_end = self.engine.last_operation_end()
        last_activity = max(
            self.activity.last_request(),
            last_operation_end if last_operation_end is not None else float("-inf"),
        )
        if self.clock() - last_activity < self.interval_seconds:
            return False
        self.server.should_exit = True
        return True


def _entry_for(engine: ModelsEngine, filename: str) -> ModelLockEntry:
    if "/" in filename or "\\" in filename:
        raise UnknownModel("unknown model")
    for entry in engine.lock.models:
        if entry.filename == filename:
            return entry
    raise UnknownModel("unknown model")


def _row(engine: ModelsEngine, filename: str, lock_digest: str) -> dict[str, object]:
    entry = _entry_for(engine, filename)
    status = engine.status(filename)
    downloading = status.state is ModelState.DOWNLOADING
    return {
        "filename": entry.filename,
        "kind": entry.kind,
        "size": entry.size,
        "state": status.state.value,
        "operation": status.operation,
        "lock_digest": lock_digest,
        "bytes_done": status.bytes_done if downloading else None,
        "total": status.total if downloading else None,
        "reason": status.reason.value if status.reason is not None else None,
        "needs_token": entry.download_auth == "token",
        "downloadable": (
            entry.download_url is not None and entry.kind in DOWNLOADABLE_KINDS
        ),
    }


def _unknown_model() -> HTTPException:
    return CodedHTTPException(404, ErrorCode.UNKNOWN_MODEL, "unknown model")


def _route_row(
    engine: ModelsEngine, filename: str, lock_digest: str
) -> dict[str, object]:
    try:
        return _row(engine, filename, lock_digest)
    except UnknownModel:
        raise _unknown_model() from None


def create_helper_app(
    engine: ModelsEngine,
    *,
    lock_digest: str,
    token: str | None,
    clock: Callable[[], float] = time.monotonic,
) -> FastAPI:
    activity = RequestActivity(clock)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        yield
        engine.cancel(discard=False)
        engine.wait(timeout=10)

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    install_error_handlers(app)
    app.state.activity = activity
    app.state.engine = engine
    app.state.lock_digest = lock_digest

    def authorize(request: Request) -> None:
        check_admin_token(request, token)

    def authorize_mutation(request: Request) -> None:
        activity.touch()
        if request.headers.get("X-Lock-Digest") != lock_digest:
            raise CodedHTTPException(409, ErrorCode.MODELS_LOCK_STALE, "stale")

    router = APIRouter(dependencies=[Depends(authorize)])

    @router.get("/models")
    def list_models() -> dict[str, object]:
        return {
            "lock_digest": lock_digest,
            "busy": engine.busy(),
            "models": [
                _row(engine, entry.filename, lock_digest)
                for entry in engine.lock.models
            ],
        }

    @router.get("/models/{filename}")
    def get_model(filename: str) -> dict[str, object]:
        return _route_row(engine, filename, lock_digest)

    @router.post("/models/{filename}/download", status_code=202)
    def download_model(request: Request, filename: str) -> dict[str, object]:
        authorize_mutation(request)
        try:
            _entry_for(engine, filename)
            engine.start_download(filename)
        except UnknownModel:
            raise _unknown_model() from None
        except Busy:
            raise CodedHTTPException(409, ErrorCode.MODEL_BUSY, "busy") from None
        except AlreadyPresent:
            raise CodedHTTPException(
                409, ErrorCode.MODEL_ALREADY_PRESENT, "already_present"
            ) from None
        return _route_row(engine, filename, lock_digest)

    @router.post("/models/{filename}/verify", status_code=202)
    def verify_model(request: Request, filename: str) -> dict[str, object]:
        authorize_mutation(request)
        try:
            _entry_for(engine, filename)
            engine.start_verify(filename)
        except UnknownModel:
            raise _unknown_model() from None
        except Busy:
            raise CodedHTTPException(409, ErrorCode.MODEL_BUSY, "busy") from None
        except NotPresent:
            raise CodedHTTPException(
                409, ErrorCode.MODEL_NOT_PRESENT, "not_present"
            ) from None
        return _route_row(engine, filename, lock_digest)

    @router.post("/models/cancel")
    def cancel_model(request: Request, discard: bool = False) -> dict[str, bool]:
        authorize_mutation(request)
        was_busy = engine.busy()
        engine.cancel(discard=discard)
        return {"cancelled": was_busy}

    @router.api_route("/models/{filename:path}", methods=["GET", "POST"])
    def reject_non_model_path(filename: str) -> None:
        raise _unknown_model()

    app.include_router(router)
    return app


def _idle_minutes(value: str | None) -> int:
    raw = "30" if value is None else value
    try:
        minutes = int(raw)
    except (TypeError, ValueError):
        raise SystemExit(
            "WAIFU_HELPER_IDLE_MINUTES must be a positive integer"
        ) from None
    if minutes <= 0:
        raise SystemExit("WAIFU_HELPER_IDLE_MINUTES must be a positive integer")
    return minutes


def main() -> None:
    configure_quiet_logging()
    idle_minutes = _idle_minutes(os.environ.get("WAIFU_HELPER_IDLE_MINUTES"))
    lock, lock_digest = load_effective_lock()
    engine = ModelsEngine(
        lock,
        Path(os.environ.get("WAIFU_MODELS_DIR", "/models")),
        token=os.environ.get("WAIFU_MODELS_DOWNLOAD_TOKEN") or None,
    )
    app = create_helper_app(
        engine,
        lock_digest=lock_digest,
        token=os.environ.get("WAIFU_ADMIN_TOKEN"),
        clock=time.monotonic,
    )
    server = uvicorn.Server(uvicorn.Config(app, host="0.0.0.0", port=8001))
    monitor = IdleMonitor(
        server,
        engine,
        app.state.activity,
        clock=time.monotonic,
        interval_seconds=idle_minutes * 60,
    )
    stop_monitor = threading.Event()

    def monitor_until_stopped() -> None:
        while not stop_monitor.is_set() and not server.should_exit:
            if monitor.poll():
                return
            stop_monitor.wait(1)

    monitor_thread = threading.Thread(
        target=monitor_until_stopped,
        name="waifu-models-helper-idle-monitor",
        daemon=True,
    )
    monitor_thread.start()
    try:
        server.run()
    finally:
        stop_monitor.set()
        monitor_thread.join(timeout=2)


if __name__ == "__main__":
    main()
