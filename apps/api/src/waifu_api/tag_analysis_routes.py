from __future__ import annotations

import logging
from typing import Annotated, Any

import anyio
from fastapi import APIRouter, Depends, FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, ConfigDict, ValidationError
from starlette.requests import ClientDisconnect

from waifu_api.dependencies import Principal, provide_tagger, require_principal
from waifu_api.errors import CodedHTTPException, ErrorCode
from waifu_api.job_requests import UploadSource
from waifu_api.source_image import MAX_SOURCE_BASE64_LENGTH, SourceImageError
from waifu_api.tagger import (
    RATINGS,
    TagAnalysis,
    Tagger,
    TaggerBusy,
    TaggerFolderUnavailable,
    TaggerUnavailable,
)


class AnalyzeTagsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: UploadSource


class TagScoreResponse(BaseModel):
    tag: str
    score: float


class RatingScores(BaseModel):
    general: float
    sensitive: float
    questionable: float
    explicit: float


class TagAnalysisResponse(BaseModel):
    general: list[TagScoreResponse]
    character: list[TagScoreResponse]
    rating: RatingScores
    model: str


def _tag_analysis(analysis: TagAnalysis) -> TagAnalysisResponse:
    return TagAnalysisResponse(
        general=[
            TagScoreResponse(tag=item.tag, score=item.score)
            for item in analysis.general
        ],
        character=[
            TagScoreResponse(tag=item.tag, score=item.score)
            for item in analysis.character
        ],
        rating=RatingScores(**{name: analysis.rating[name] for name in RATINGS}),
        model=analysis.model,
    )


# The largest analyze body accepted: the largest source upload, its JSON around it and
# some room for whitespace. A larger body is refused before it is read to the end.
_MAX_ANALYZE_BODY_BYTES = MAX_SOURCE_BASE64_LENGTH + 4096


def _require_json_body(request: Request) -> None:
    """Refuse a body that is not `application/json`, as FastAPI does for a typed body.

    A page on another site can send `text/plain` or a form without a preflight, so the
    media type is checked before anything else, and the refusal is FastAPI's own.
    """
    media_type = request.headers.get("content-type", "").split(";", 1)[0].strip()
    if media_type.lower() != "application/json":
        raise RequestValidationError(
            [
                {
                    "type": "model_attributes_type",
                    "loc": ("body",),
                    "msg": "Input should be a valid dictionary or object to extract "
                    "fields from",
                }
            ]
        )


async def _read_analyze_request(request: Request) -> AnalyzeTagsRequest:
    """Read and parse an analyze body under the source image's size limit."""
    too_large = SourceImageError("source image must be at most 8 MiB", status_code=413)
    declared = request.headers.get("content-length", "")
    if declared.isdigit() and int(declared) > _MAX_ANALYZE_BODY_BYTES:
        raise too_large
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > _MAX_ANALYZE_BODY_BYTES:
            raise too_large
    try:
        return AnalyzeTagsRequest.model_validate_json(bytes(body))
    except ValidationError as exc:
        # The same errors FastAPI gives for a body it parses, located in the body.
        raise RequestValidationError(
            [
                {**error, "loc": ("body", *error["loc"])}
                for error in exc.errors(include_url=False)
            ]
        ) from None


def create_tag_analysis_router() -> APIRouter:
    router = APIRouter()

    @router.post(
        "/tags/analyze",
        openapi_extra={
            "requestBody": {
                "content": {
                    "application/json": {
                        "schema": {"$ref": "#/components/schemas/AnalyzeTagsRequest"}
                    }
                },
                "required": True,
            }
        },
    )
    async def analyze_tags(
        request: Request,
        principal: Annotated[Principal, Depends(require_principal)],
        current_tagger: Annotated[Tagger, Depends(provide_tagger)],
    ) -> TagAnalysisResponse:
        # A body that is not JSON is refused before anything else. The tagger is then
        # reserved on the event loop without waiting, before the body is read:
        # a request that finds it in use is answered at once, with its upload unread, and
        # holds no worker thread. Only the reserved request reads and parses its body, under
        # the source image's size limit, and its analysis runs in the threadpool. Leaving the
        # block for any reason, a refused body included, releases the reservation. Nothing
        # is stored.
        _require_json_body(request)
        try:
            with current_tagger.reserved():
                body = await _read_analyze_request(request)
                analysis = await anyio.to_thread.run_sync(
                    current_tagger.analyze_encoded_reserved, body.source.data
                )
        except ClientDisconnect:
            # Nobody is left to answer; the reservation was released on the way out.
            logging.getLogger("waifu_api.app").warning(
                "client left before its tag analysis upload ended"
            )
            return Response(status_code=400)
        except TaggerBusy as exc:
            raise CodedHTTPException(429, ErrorCode.TAGGER_BUSY, str(exc)) from exc
        except TaggerFolderUnavailable as exc:
            raise CodedHTTPException(
                503, ErrorCode.TAGGER_FOLDER_UNAVAILABLE, str(exc)
            ) from exc
        except TaggerUnavailable as exc:
            raise CodedHTTPException(
                503, ErrorCode.TAGGER_UNAVAILABLE, str(exc)
            ) from exc
        return _tag_analysis(analysis)

    return router


def add_analyze_request_schema(app: FastAPI) -> None:
    # The analyze route reads its own body, so its request model is added to the schema
    # by hand; the client's generated types keep it.
    default_openapi = app.openapi

    def openapi_with_analyze_request() -> dict[str, Any]:
        if app.openapi_schema is None:
            schema = default_openapi()
            request_schema = AnalyzeTagsRequest.model_json_schema(
                ref_template="#/components/schemas/{model}"
            )
            request_schema.pop("$defs", None)
            schema["components"]["schemas"]["AnalyzeTagsRequest"] = request_schema
        return app.openapi_schema

    app.openapi = openapi_with_analyze_request  # type: ignore[method-assign]
