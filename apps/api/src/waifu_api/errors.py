"""Stable machine-readable codes carried by every api error body.

An error body keeps its human-readable ``detail`` and adds a ``code`` from
:class:`ErrorCode` and, when a message needs values, a ``params`` object. The web
client will choose a message per locale by ``code`` while existing clients read
``detail``. ``params`` only repeats values the ``detail`` already shows.
"""

from __future__ import annotations

from collections.abc import Mapping
from enum import StrEnum, unique
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.utils import is_body_allowed_for_status_code
from pydantic import BaseModel, ConfigDict, Field
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.responses import Response

ErrorParams = Mapping[str, str | int]


@unique
class ErrorCode(StrEnum):
    # Request handling shared by every route.
    VALIDATION_ERROR = "validation_error"
    NOT_FOUND = "not_found"
    METHOD_NOT_ALLOWED = "method_not_allowed"
    HTTP_ERROR = "http_error"
    INTERNAL_ERROR = "internal_error"
    JOB_SERVICE_NOT_READY = "job_service_not_ready"
    PRESETS_NOT_READY = "presets_not_ready"

    # Admin access.
    FORBIDDEN = "forbidden"
    ADMIN_TOKEN_NOT_CONFIGURED = "admin_token_not_configured"

    # Jobs.
    JOB_NOT_FOUND = "job_not_found"
    JOB_ACTIVE = "job_active"
    JOB_NOT_TRASHED = "job_not_trashed"
    JOB_NOT_QUEUED = "job_not_queued"
    JOB_CURSOR_NOT_FOUND = "job_cursor_not_found"
    BACKEND_UNAVAILABLE = "backend_unavailable"
    UNKNOWN_PRESET = "unknown_preset"
    PRESET_WORKFLOW_MISMATCH = "preset_workflow_mismatch"
    DETAIL_UNAVAILABLE = "detail_unavailable"
    MASK_DETAIL_UNAVAILABLE = "mask_detail_unavailable"
    DETECTOR_UNAVAILABLE = "detector_unavailable"
    NO_MODEL_DEPLOYED = "no_model_deployed"
    UNKNOWN_WORKFLOW = "unknown_workflow"
    INVALID_INPUTS = "invalid_inputs"
    IDEMPOTENCY_CONFLICT = "idempotency_conflict"

    # Images, source images and masks.
    IMAGE_NOT_FOUND = "image_not_found"
    INVALID_THUMBNAIL_SIZE = "invalid_thumbnail_size"
    SOURCE_IMAGE_NOT_FOUND = "source_image_not_found"
    SOURCE_IMAGE_INVALID = "source_image_invalid"
    SOURCE_IMAGE_TOO_LARGE = "source_image_too_large"
    SOURCE_IMAGE_UNSUPPORTED_TYPE = "source_image_unsupported_type"
    MASK_IMAGE_NOT_FOUND = "mask_image_not_found"
    MASK_INVALID = "mask_invalid"
    MASK_TOO_LARGE = "mask_too_large"
    MASK_UNSUPPORTED_TYPE = "mask_unsupported_type"

    # Albums.
    ALBUM_NOT_FOUND = "album_not_found"
    ALBUM_ITEM_NOT_FOUND = "album_item_not_found"
    ALBUM_COVER_NOT_MEMBER = "album_cover_not_member"
    ALBUM_NAME_CONFLICT = "album_name_conflict"
    INVALID_ALBUM_NAME = "invalid_album_name"

    # Character cards.
    CHARACTER_NOT_FOUND = "character_not_found"
    CHARACTER_NAME_CONFLICT = "character_name_conflict"
    INVALID_CHARACTER_NAME = "invalid_character_name"

    # Tag groups.
    TAG_GROUP_NOT_FOUND = "tag_group_not_found"
    TAG_GROUP_NAME_CONFLICT = "tag_group_name_conflict"
    INVALID_TAG_GROUP_NAME = "invalid_tag_group_name"
    INVALID_TAG_GROUP_TAGS = "invalid_tag_group_tags"

    # Models routes and the models helper.
    UNKNOWN_MODEL = "unknown_model"
    MODEL_BUSY = "model_busy"
    MODEL_ALREADY_PRESENT = "model_already_present"
    MODEL_NOT_PRESENT = "model_not_present"
    MODELS_LOCK_STALE = "models_lock_stale"
    HELPER_UNREACHABLE = "helper_unreachable"
    HELPER_REJECTED = "helper_rejected"
    REQUEST_BODY_NOT_ALLOWED = "request_body_not_allowed"

    # Tag analysis.
    TAGGER_UNAVAILABLE = "tagger_unavailable"
    TAGGER_FOLDER_UNAVAILABLE = "tagger_folder_unavailable"
    TAGGER_BUSY = "tagger_busy"


class ErrorResponse(BaseModel):
    """The body of every coded api error response."""

    model_config = ConfigDict(title="ErrorResponse")

    detail: str | list[dict[str, Any]] | dict[str, Any] = Field(
        description="Human-readable error; its value and shape are unchanged by codes."
    )
    code: ErrorCode = Field(description="Stable machine-readable error kind.")
    # Omitted, never null, when the message needs no values.
    params: dict[str, str | int] = Field(
        default=None, description="Values a localized message for this code needs."
    )


class CodedHTTPException(HTTPException):
    """An HTTPException whose response body carries a registered code."""

    def __init__(
        self,
        status_code: int,
        code: ErrorCode,
        detail: Any,
        *,
        params: ErrorParams | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(status_code=status_code, detail=detail, headers=headers)
        self.code = code
        self.params = dict(params) if params is not None else None


_FRAMEWORK_CODES = {
    404: ErrorCode.NOT_FOUND,
    405: ErrorCode.METHOD_NOT_ALLOWED,
}


def error_body(
    detail: Any, code: ErrorCode, params: ErrorParams | None = None
) -> dict[str, Any]:
    body: dict[str, Any] = {"detail": detail, "code": str(code)}
    if params is not None:
        body["params"] = dict(params)
    return body


def error_response(
    status_code: int,
    code: ErrorCode,
    detail: Any,
    *,
    params: ErrorParams | None = None,
    headers: Mapping[str, str] | None = None,
) -> JSONResponse:
    return JSONResponse(
        status_code=status_code,
        content=error_body(detail, code, params),
        headers=headers,
    )


def http_exception_response(exc: StarletteHTTPException) -> Response:
    if not is_body_allowed_for_status_code(exc.status_code):
        return Response(status_code=exc.status_code, headers=exc.headers)
    if isinstance(exc, CodedHTTPException):
        code, params = exc.code, exc.params
    else:
        # Starlette raises these itself, for example for an unknown route.
        code = _FRAMEWORK_CODES.get(exc.status_code, ErrorCode.HTTP_ERROR)
        params = None
    return error_response(
        exc.status_code, code, exc.detail, params=params, headers=exc.headers
    )


async def coded_http_exception_handler(
    request: Request, exc: StarletteHTTPException
) -> Response:
    return http_exception_response(exc)


async def coded_validation_error_handler(
    request: Request, exc: RequestValidationError
) -> Response:
    # The same detail FastAPI's own handler sends.
    return error_response(
        422, ErrorCode.VALIDATION_ERROR, jsonable_encoder(exc.errors())
    )


async def coded_server_error_handler(request: Request, exc: Exception) -> Response:
    # Starlette's own text, so no exception text or path reaches the client.
    return error_response(500, ErrorCode.INTERNAL_ERROR, "Internal Server Error")


def install_error_handlers(app: FastAPI) -> None:
    app.add_exception_handler(StarletteHTTPException, coded_http_exception_handler)
    app.add_exception_handler(RequestValidationError, coded_validation_error_handler)
    app.add_exception_handler(Exception, coded_server_error_handler)
