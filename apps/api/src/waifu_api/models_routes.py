"""Lock-limited models routes exposed by the api."""

from __future__ import annotations

from collections.abc import Callable
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, ConfigDict, StrictBool, StrictInt, StrictStr

from waifu_api.admin import require_admin, require_allowed_host
from waifu_api.errors import CodedHTTPException, ErrorCode
from waifu_api.models_client import ModelsClient, ModelsHelperError
from waifu_api.models_engine import DOWNLOADABLE_KINDS, FailureReason, ModelState
from waifu_api.models_lock import ModelLockEntry, ModelsLock
from waifu_api.presets import PresetCatalog
from waifu_api.required_models import required_model_filenames

ModelKind = Literal[
    "checkpoint", "vae", "lora", "upscaler", "tagger", "detector", "other"
]
ModelStateName = Literal[
    "missing",
    "partial",
    "downloading",
    "present",
    "verified",
    "unverified",
    "failed",
    "wrong_size",
    "unknown",
]
FailureReasonName = Literal[
    "no_download_url",
    "needs_token",
    "unsupported_token",
    "login_required",
    "http_error",
    "network",
    "redirect_refused",
    "too_many_redirects",
    "size_mismatch",
    "sha256_mismatch",
    "not_enough_space",
    "write_failed",
    "cancelled",
    "unsafe_path",
    "unsupported_kind",
    "busy",
    "already_present",
]
ModelOperation = Literal["download", "verify"]
ModelActionErrorCode = Literal["busy", "already_present", "not_present", "stale"]


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class ModelRow(_StrictModel):
    filename: StrictStr
    kind: ModelKind
    size: StrictInt
    license: StrictStr
    source_url: StrictStr
    needed: StrictBool
    needs_token: StrictBool
    downloadable: StrictBool
    state: ModelStateName
    operation: ModelOperation | None = None
    bytes_done: StrictInt | None
    total: StrictInt | None
    reason: FailureReasonName | None


class ModelsListResponse(_StrictModel):
    helper: Literal["reachable", "unreachable", "stale", "rejected"]
    busy: StrictBool | None
    models: list[ModelRow]


class CancelResponse(_StrictModel):
    cancelled: StrictBool


class ModelActionError(_StrictModel):
    detail: ModelActionErrorCode
    code: ErrorCode


_STATES = frozenset(state.value for state in ModelState)
_REASONS = frozenset(reason.value for reason in FailureReason)


def _client(request: Request) -> ModelsClient:
    client = request.app.state.models_client
    if client is None:
        raise _helper_unreachable()
    return client


def _lock(request: Request) -> ModelsLock:
    return request.app.state.models_lock


def _row(
    entry: ModelLockEntry,
    *,
    needed: bool,
    state: str = "unknown",
    operation: str | None = None,
    bytes_done: int | None = None,
    total: int | None = None,
    reason: str | None = None,
) -> dict[str, object]:
    return {
        "filename": entry.filename,
        "kind": entry.kind,
        "size": entry.size,
        "license": entry.license,
        "source_url": entry.source_url,
        "needed": needed,
        "needs_token": entry.download_auth == "token",
        "downloadable": (
            entry.download_url is not None and entry.kind in DOWNLOADABLE_KINDS
        ),
        "state": state,
        "operation": operation,
        "bytes_done": bytes_done,
        "total": total,
        "reason": reason,
    }


def _matches_lock(
    row: dict[str, object], entry: ModelLockEntry, lock_digest: str
) -> bool:
    return (
        row.get("lock_digest") == lock_digest
        and row.get("filename") == entry.filename
        and row.get("kind") == entry.kind
        and row.get("size") == entry.size
        and row.get("needs_token") == (entry.download_auth == "token")
        and row.get("downloadable")
        == (entry.download_url is not None and entry.kind in DOWNLOADABLE_KINDS)
        and row.get("state") in _STATES
        and (row.get("reason") is None or row.get("reason") in _REASONS)
    )


def _needed(catalog: PresetCatalog) -> set[str]:
    return set(required_model_filenames(catalog))


def _unknown_rows(lock: ModelsLock, catalog: PresetCatalog) -> list[dict[str, object]]:
    needed = _needed(catalog)
    return [_row(entry, needed=entry.filename in needed) for entry in lock.models]


_CONFLICT_CODES = {
    "busy": ErrorCode.MODEL_BUSY,
    "already_present": ErrorCode.MODEL_ALREADY_PRESENT,
    "not_present": ErrorCode.MODEL_NOT_PRESENT,
    "stale": ErrorCode.MODELS_LOCK_STALE,
}


def _helper_unreachable() -> HTTPException:
    return CodedHTTPException(503, ErrorCode.HELPER_UNREACHABLE, "helper unreachable")


def _helper_error(error: ModelsHelperError) -> HTTPException:
    if error.code in _CONFLICT_CODES:
        return CodedHTTPException(409, _CONFLICT_CODES[error.code], error.code)
    if error.code == "unknown model":
        return CodedHTTPException(404, ErrorCode.UNKNOWN_MODEL, "unknown model")
    if error.code == "rejected":
        return CodedHTTPException(
            502, ErrorCode.HELPER_REJECTED, "helper rejected the request"
        )
    return _helper_unreachable()


async def _reject_body(request: Request) -> None:
    if await request.body():
        raise CodedHTTPException(
            422, ErrorCode.REQUEST_BODY_NOT_ALLOWED, "request body is not allowed"
        )


def create_models_router(
    principal_dependency: Callable[..., object],
    presets_dependency: Callable[..., PresetCatalog],
) -> APIRouter:
    router = APIRouter()

    @router.get(
        "/models",
        response_model=ModelsListResponse,
        dependencies=[
            Depends(require_allowed_host),
            Depends(principal_dependency),
            Depends(presets_dependency),
            Depends(_reject_body),
        ],
    )
    def list_models(request: Request) -> ModelsListResponse:
        catalog: PresetCatalog = request.app.state.preset_catalog
        lock = _lock(request)
        try:
            reply = _client(request).get_models()
        except ModelsHelperError as error:
            helper = "rejected" if error.code == "rejected" else "unreachable"
            return ModelsListResponse(
                helper=helper,
                busy=None,
                models=_unknown_rows(lock, catalog),
            )
        except Exception:  # noqa: BLE001 - helper failures stay opaque to callers.
            return ModelsListResponse(
                helper="unreachable", busy=None, models=_unknown_rows(lock, catalog)
            )

        if reply["lock_digest"] != request.app.state.models_lock_digest:
            return ModelsListResponse(
                helper="stale", busy=None, models=_unknown_rows(lock, catalog)
            )

        needed = _needed(catalog)
        helper_rows = {row["filename"]: row for row in reply["models"]}
        api_rows: list[dict[str, object]] = []
        for entry in lock.models:
            helper_row = helper_rows.get(entry.filename)
            if helper_row is not None and helper_row["lock_digest"] != (
                request.app.state.models_lock_digest
            ):
                return ModelsListResponse(
                    helper="stale", busy=None, models=_unknown_rows(lock, catalog)
                )
            if helper_row is None or not _matches_lock(
                helper_row, entry, request.app.state.models_lock_digest
            ):
                return ModelsListResponse(
                    helper="unreachable",
                    busy=None,
                    models=_unknown_rows(lock, catalog),
                )
            downloading = helper_row["state"] == ModelState.DOWNLOADING.value
            api_rows.append(
                _row(
                    entry,
                    needed=entry.filename in needed,
                    state=str(helper_row["state"]),
                    operation=helper_row["operation"],
                    bytes_done=(helper_row["bytes_done"] if downloading else None),
                    total=(helper_row["total"] if downloading else None),
                    reason=helper_row["reason"],
                )
            )
        return ModelsListResponse(
            helper="reachable", busy=reply["busy"], models=api_rows
        )

    def get_entry(request: Request, filename: str) -> ModelLockEntry:
        entry = next(
            (item for item in _lock(request).models if item.filename == filename), None
        )
        if entry is None:
            raise CodedHTTPException(404, ErrorCode.UNKNOWN_MODEL, "unknown model")
        return entry

    def run_row_action(
        request: Request, filename: str, action: str
    ) -> dict[str, object]:
        entry = get_entry(request, filename)
        needed = filename in _needed(request.app.state.preset_catalog)
        try:
            helper_row = getattr(_client(request), action)(filename)
        except ModelsHelperError as error:
            raise _helper_error(error) from None
        except Exception:  # noqa: BLE001 - helper failures stay opaque to callers.
            raise _helper_unreachable() from None
        if helper_row["lock_digest"] != request.app.state.models_lock_digest:
            raise CodedHTTPException(409, ErrorCode.MODELS_LOCK_STALE, "stale")
        if not _matches_lock(helper_row, entry, request.app.state.models_lock_digest):
            raise _helper_unreachable()
        downloading = helper_row["state"] == ModelState.DOWNLOADING.value
        return _row(
            entry,
            needed=needed,
            state=str(helper_row["state"]),
            operation=helper_row["operation"],
            bytes_done=(helper_row["bytes_done"] if downloading else None),
            total=(helper_row["total"] if downloading else None),
            reason=helper_row["reason"],
        )

    @router.post(
        "/models/{filename}/download",
        status_code=202,
        response_model=ModelRow,
        responses={409: {"model": ModelActionError}},
        dependencies=[
            Depends(require_admin),
            Depends(principal_dependency),
            Depends(_reject_body),
        ],
    )
    def download_model(request: Request, filename: str) -> dict[str, object]:
        return run_row_action(request, filename, "download")

    @router.post(
        "/models/{filename}/verify",
        status_code=202,
        response_model=ModelRow,
        responses={409: {"model": ModelActionError}},
        dependencies=[
            Depends(require_admin),
            Depends(principal_dependency),
            Depends(_reject_body),
        ],
    )
    def verify_model(request: Request, filename: str) -> dict[str, object]:
        return run_row_action(request, filename, "verify")

    @router.post(
        "/models/cancel",
        response_model=CancelResponse,
        responses={409: {"model": ModelActionError}},
        dependencies=[
            Depends(require_admin),
            Depends(principal_dependency),
            Depends(_reject_body),
        ],
    )
    def cancel_model(request: Request, discard: bool = False) -> dict[str, bool]:
        try:
            return _client(request).cancel(discard)
        except ModelsHelperError as error:
            raise _helper_error(error) from None
        except Exception:  # noqa: BLE001 - helper failures stay opaque to callers.
            raise _helper_unreachable() from None

    return router
