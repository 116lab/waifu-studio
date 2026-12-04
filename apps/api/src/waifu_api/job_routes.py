from __future__ import annotations

import hashlib
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, Query, Response

from waifu_api.backend import BackendUnavailable
from waifu_api.dependencies import (
    Principal,
    provide_presets,
    provide_service,
    require_principal,
)
from waifu_api.detail import STEP_INPUTS, DetectorUnavailable
from waifu_api.errors import CodedHTTPException, ErrorCode
from waifu_api.gallery_query import gallery_filter
from waifu_api.images import THUMBNAIL_SIZES
from waifu_api.job_requests import (
    CreateJobRequest,
    JobDetailRequest,
    UploadMask,
    UploadSource,
)
from waifu_api.job_responses import (
    MAX_BATCH_IDS,
    EmptyTrashResult,
    Job,
    JobBatchItem,
    JobBatchRequest,
    JobBatchResult,
    TrashSummary,
    job_response,
)
from waifu_api.jobs import (
    ActiveJob,
    IdempotencyConflict,
    InvalidInputs,
    JobNotQueued,
    JobNotTrashed,
    JobService,
    UnknownJobCursor,
    UnknownWorkflow,
)
from waifu_api.mask_image import MaskImageError
from waifu_api.presets import PresetCatalog
from waifu_api.store import JobFilter

_MASK_IMAGE_CODES = {
    413: ErrorCode.MASK_TOO_LARGE,
    415: ErrorCode.MASK_UNSUPPORTED_TYPE,
    422: ErrorCode.MASK_INVALID,
}


def _detail_request(
    request: CreateJobRequest, catalog: PresetCatalog
) -> tuple[dict[str, Any] | None, dict[str, Any]]:
    """Check a request that details, at generate time or on an existing image, against its
    preset; answer its detail steps, or None, and the inputs the job takes besides.

    A detail job that sends no `detail` gives its one step's settings in `inputs`, as a
    single-step request did."""
    detail_mode = request.settings is not None and request.settings.mode == "detail"
    detail_workflows = {
        preset.detail.workflow
        for preset in catalog.enabled.values()
        if preset.detail is not None
    }
    if request.workflow in detail_workflows and not detail_mode:
        # A detail workflow runs only as a detail job, so it is never recorded as another kind.
        raise CodedHTTPException(
            422,
            ErrorCode.INVALID_INPUTS,
            {
                "errors": [
                    (
                        f"workflow {request.workflow!r} is a detail workflow and runs only "
                        "with settings.mode detail"
                    )
                ]
            },
        )
    if isinstance(request.detail, JobDetailRequest):
        steps: list[JobDetailRequest] | None = [request.detail]
    else:
        steps = request.detail or None
    if steps is None and not detail_mode:
        return None, request.inputs
    preset = catalog.enabled.get(request.preset) if request.preset else None
    if preset is None or preset.detail is None:
        raise CodedHTTPException(
            422,
            ErrorCode.DETAIL_UNAVAILABLE,
            "detail needs a preset with a detail workflow",
            params={"preset": request.preset or ""},
        )
    if detail_mode:
        if request.workflow != preset.detail.workflow:
            raise CodedHTTPException(
                422,
                ErrorCode.INVALID_INPUTS,
                {
                    "errors": [
                        (
                            "a detail job runs the preset's detail workflow "
                            f"{preset.detail.workflow!r} on a source image"
                        )
                    ]
                },
            )
        if steps is not None:
            return {
                "workflow": preset.detail.workflow,
                "steps": [step.model_dump(exclude_none=True) for step in steps],
            }, request.inputs
        return {
            "workflow": preset.detail.workflow,
            "steps": [
                {
                    name: value
                    for name, value in request.inputs.items()
                    if name in STEP_INPUTS
                }
            ],
        }, {
            name: value
            for name, value in request.inputs.items()
            if name not in STEP_INPUTS
        }
    assert steps is not None
    if request.workflow != preset.workflow or request.source is not None:
        raise CodedHTTPException(
            422,
            ErrorCode.INVALID_INPUTS,
            {
                "errors": [
                    (
                        "detail at generate time runs with the preset's text-to-image "
                        f"workflow {preset.workflow!r}"
                    )
                ]
            },
        )
    return {
        "workflow": preset.detail.workflow,
        "steps": [step.model_dump(exclude_none=True) for step in steps],
    }, request.inputs


def _mask_detail_request(request: CreateJobRequest, catalog: PresetCatalog) -> bool:
    """Whether a request runs its preset's mask detail workflow, checked against its preset.

    A mask detail workflow runs only for a preset that names it, and only as a retouch job, so
    the gallery's kind and Copy settings read it as the retouch it is. A request whose preset
    is unknown, or names the workflow for another of its paths, is answered by the preset checks.
    """
    mask_detail_workflows = {
        preset.mask_detail.workflow
        for preset in catalog.enabled.values()
        if preset.mask_detail is not None
    }
    if request.workflow not in mask_detail_workflows:
        return False
    preset = None
    if request.preset is not None:
        preset = catalog.enabled.get(request.preset)
        if preset is None:
            return False
        if request.workflow in {
            preset.workflow,
            *(
                path.workflow
                for path in (preset.img2img, preset.inpaint, preset.detail)
                if path is not None
            ),
        }:
            return False
    if preset is None or preset.mask_detail is None:
        raise CodedHTTPException(
            422,
            ErrorCode.MASK_DETAIL_UNAVAILABLE,
            "mask detail needs a preset with a mask detail workflow",
            params={"preset": request.preset or ""},
        )
    if preset.mask_detail.workflow != request.workflow:
        return False
    if request.settings is None or request.settings.mode != "retouch":
        raise CodedHTTPException(
            422,
            ErrorCode.INVALID_INPUTS,
            {
                "errors": [
                    (
                        f"workflow {request.workflow!r} is a mask detail workflow and runs "
                        "only with settings.mode retouch"
                    )
                ]
            },
        )
    return True


def _image_etag(data: bytes, variant: str) -> str:
    digest = hashlib.sha256(variant.encode("ascii") + b"\0" + data).hexdigest()
    return f'"{digest}"'


def _if_none_match_matches(value: str | None, etag: str) -> bool:
    if value is None:
        return False
    for candidate in value.split(","):
        candidate = candidate.strip()
        if candidate == "*":
            return True
        candidate = candidate.removeprefix("W/")
        if candidate == etag:
            return True
    return False


def _image_response(data: bytes, media_type: str, etag: str) -> Response:
    return Response(
        content=data,
        media_type=media_type,
        headers={"Cache-Control": "private, no-cache", "ETag": etag},
    )


def create_job_router() -> APIRouter:
    router = APIRouter()

    @router.post(
        "/jobs", response_model=Job, response_model_exclude_unset=True, status_code=201
    )
    def create_job(
        request: CreateJobRequest,
        response: Response,
        principal: Annotated[Principal, Depends(require_principal)],
        current_service: Annotated[JobService, Depends(provide_service)],
        catalog: Annotated[PresetCatalog, Depends(provide_presets)],
        idempotency_key: Annotated[str | None, Header(alias="Idempotency-Key")] = None,
    ) -> Job:
        mask_detail = _mask_detail_request(request, catalog)
        if request.preset is not None:
            selected = catalog.enabled.get(request.preset)
            if selected is None:
                raise CodedHTTPException(
                    422,
                    ErrorCode.UNKNOWN_PRESET,
                    {"errors": [f"unknown or disabled preset: {request.preset}"]},
                    params={"preset": request.preset},
                )
            accepted_workflows = {selected.workflow}
            if selected.img2img is not None:
                accepted_workflows.add(selected.img2img.workflow)
            if selected.inpaint is not None:
                accepted_workflows.add(selected.inpaint.workflow)
            if selected.detail is not None:
                accepted_workflows.add(selected.detail.workflow)
            if selected.mask_detail is not None:
                accepted_workflows.add(selected.mask_detail.workflow)
            if request.workflow not in accepted_workflows:
                raise CodedHTTPException(
                    422,
                    ErrorCode.PRESET_WORKFLOW_MISMATCH,
                    {
                        "errors": [
                            (
                                f"preset {request.preset!r} uses workflow "
                                f"{selected.workflow!r}, not {request.workflow!r}"
                            )
                        ]
                    },
                    params={
                        "preset": request.preset,
                        "preset_workflow": selected.workflow,
                        "workflow": request.workflow,
                    },
                )
        elif catalog.default is None and request.workflow in current_service.registry:
            raise CodedHTTPException(
                422, ErrorCode.NO_MODEL_DEPLOYED, "no model is deployed"
            )
        detail, job_inputs = _detail_request(request, catalog)
        try:
            source_data = (
                request.source.data
                if isinstance(request.source, UploadSource)
                else None
            )
            source_reference = (
                request.source.model_dump()
                if request.source is not None and source_data is None
                else None
            )
            mask_data = (
                request.mask.data if isinstance(request.mask, UploadMask) else None
            )
            mask_reference = (
                request.mask.model_dump()
                if request.mask is not None and mask_data is None
                else None
            )
            record, created = current_service.create(
                principal.name,
                request.workflow,
                job_inputs,
                idempotency_key=idempotency_key,
                preset=request.preset,
                settings=(
                    request.settings.model_dump(mode="json", exclude_unset=True)
                    if request.settings is not None
                    else None
                ),
                source_data=source_data,
                source_reference=source_reference,
                mask_data=mask_data,
                mask_reference=mask_reference,
                regions=(
                    request.regions.model_dump(mode="json")
                    if request.regions is not None
                    else None
                ),
                loras=(
                    catalog.enabled[request.preset].loras
                    if request.preset is not None
                    else None
                ),
                detail=detail,
                mask_detail=mask_detail,
                album_ids=request.album_ids,
            )
        except MaskImageError as exc:
            raise CodedHTTPException(
                exc.status_code,
                _MASK_IMAGE_CODES.get(exc.status_code, ErrorCode.MASK_INVALID),
                str(exc),
            ) from exc
        except UnknownWorkflow as exc:
            raise CodedHTTPException(
                422,
                ErrorCode.UNKNOWN_WORKFLOW,
                {"errors": [str(exc)]},
                params={"workflow": exc.workflow},
            ) from exc
        except InvalidInputs as exc:
            raise CodedHTTPException(
                422, ErrorCode.INVALID_INPUTS, {"errors": exc.errors}
            ) from exc
        except DetectorUnavailable as exc:
            raise CodedHTTPException(
                422,
                ErrorCode.DETECTOR_UNAVAILABLE,
                str(exc),
                params={"detector": exc.detector},
            ) from exc
        except IdempotencyConflict as exc:
            raise CodedHTTPException(
                409, ErrorCode.IDEMPOTENCY_CONFLICT, str(exc), params={"key": exc.key}
            ) from exc

        response.status_code = 201 if created else 200
        return job_response(record)

    @router.get("/jobs/trash/summary", response_model=TrashSummary)
    def trash_summary(
        principal: Annotated[Principal, Depends(require_principal)],
        current_service: Annotated[JobService, Depends(provide_service)],
    ) -> TrashSummary:
        return TrashSummary(
            count=current_service.store.trash_count(principal.name),
            retention_days=current_service.trash_retention_days,
        )

    @router.post("/jobs/trash/empty", response_model=EmptyTrashResult)
    def empty_trash(
        principal: Annotated[Principal, Depends(require_principal)],
        current_service: Annotated[JobService, Depends(provide_service)],
        limit: Annotated[
            int | None,
            Query(
                ge=1,
                le=MAX_BATCH_IDS,
                description=(
                    "Delete at most this many, the most recently trashed first; "
                    f"without it, at most {MAX_BATCH_IDS}."
                ),
            ),
        ] = None,
    ) -> EmptyTrashResult:
        deleted, failed = current_service.empty_trash(
            principal.name, MAX_BATCH_IDS if limit is None else limit
        )
        return EmptyTrashResult(
            deleted=len(deleted),
            ids=deleted,
            failed=failed,
            remaining=current_service.store.trash_count(principal.name),
        )

    @router.post(
        "/jobs/batch", response_model=JobBatchResult, response_model_exclude_unset=True
    )
    def batch_jobs(
        request: JobBatchRequest,
        principal: Annotated[Principal, Depends(require_principal)],
        current_service: Annotated[JobService, Depends(provide_service)],
    ) -> JobBatchResult:
        retention_days = current_service.trash_retention_days
        return JobBatchResult(
            results=[
                JobBatchItem(id=id, status=status)
                if record is None
                else JobBatchItem(
                    id=id, status=status, job=job_response(record, retention_days)
                )
                for id, status, record in current_service.batch(
                    principal.name, request.action, request.ids
                )
            ]
        )

    @router.post(
        "/jobs/{job_id}/trash", response_model=Job, response_model_exclude_unset=True
    )
    def trash_job(
        job_id: str,
        principal: Annotated[Principal, Depends(require_principal)],
        current_service: Annotated[JobService, Depends(provide_service)],
    ) -> Job:
        try:
            record = current_service.trash(principal.name, job_id)
        except ActiveJob as exc:
            raise CodedHTTPException(409, ErrorCode.JOB_ACTIVE, "active") from exc
        if record is None:
            raise CodedHTTPException(404, ErrorCode.JOB_NOT_FOUND, "job not found")
        return job_response(record, current_service.trash_retention_days)

    @router.post(
        "/jobs/{job_id}/restore", response_model=Job, response_model_exclude_unset=True
    )
    def restore_job(
        job_id: str,
        principal: Annotated[Principal, Depends(require_principal)],
        current_service: Annotated[JobService, Depends(provide_service)],
    ) -> Job:
        record = current_service.restore(principal.name, job_id)
        if record is None:
            raise CodedHTTPException(404, ErrorCode.JOB_NOT_FOUND, "job not found")
        return job_response(record, current_service.trash_retention_days)

    @router.get("/jobs/{job_id}", response_model=Job, response_model_exclude_unset=True)
    def get_job(
        job_id: str,
        principal: Annotated[Principal, Depends(require_principal)],
        current_service: Annotated[JobService, Depends(provide_service)],
    ) -> Job:
        record = current_service.get(principal.name, job_id)
        if record is None:
            raise CodedHTTPException(404, ErrorCode.JOB_NOT_FOUND, "job not found")
        return job_response(record, current_service.trash_retention_days)

    @router.delete(
        "/jobs/{job_id}",
        status_code=204,
        response_class=Response,
        responses={503: {"description": "Backend unavailable; job kept for retry"}},
    )
    def delete_job(
        job_id: str,
        principal: Annotated[Principal, Depends(require_principal)],
        current_service: Annotated[JobService, Depends(provide_service)],
        only_if_trashed: bool = False,
        only_if_queued: bool = False,
    ) -> Response:
        try:
            deleted = current_service.delete(
                principal.name,
                job_id,
                only_if_trashed=only_if_trashed,
                only_if_queued=only_if_queued,
            )
        except JobNotTrashed as exc:
            raise CodedHTTPException(
                409, ErrorCode.JOB_NOT_TRASHED, "not trashed"
            ) from exc
        except JobNotQueued as exc:
            raise CodedHTTPException(
                409, ErrorCode.JOB_NOT_QUEUED, "not queued"
            ) from exc
        except BackendUnavailable as exc:
            raise CodedHTTPException(
                503,
                ErrorCode.BACKEND_UNAVAILABLE,
                "backend unavailable; the job was kept",
            ) from exc
        if not deleted:
            raise CodedHTTPException(404, ErrorCode.JOB_NOT_FOUND, "job not found")
        return Response(status_code=204)

    @router.get("/jobs/{job_id}/images/{index}")
    def get_job_image(
        job_id: str,
        index: int,
        principal: Annotated[Principal, Depends(require_principal)],
        current_service: Annotated[JobService, Depends(provide_service)],
        if_none_match: Annotated[str | None, Header(alias="If-None-Match")] = None,
    ) -> Response:
        record = current_service.store.get(job_id)
        if (
            record is None
            or record.principal != principal.name
            or index < 0
            or index >= record.image_count
        ):
            raise CodedHTTPException(404, ErrorCode.IMAGE_NOT_FOUND, "image not found")
        data = current_service.images.get(job_id, index)
        if data is None:
            raise CodedHTTPException(404, ErrorCode.IMAGE_NOT_FOUND, "image not found")
        etag = _image_etag(data, "image/png")
        if _if_none_match_matches(if_none_match, etag):
            return Response(
                status_code=304,
                headers={"Cache-Control": "private, no-cache", "ETag": etag},
            )
        return _image_response(data, "image/png", etag)

    @router.get("/jobs/{job_id}/images/{index}/thumbnail")
    def get_job_image_thumbnail(
        job_id: str,
        index: int,
        principal: Annotated[Principal, Depends(require_principal)],
        current_service: Annotated[JobService, Depends(provide_service)],
        size: int = Query(default=256, json_schema_extra={"enum": [256, 512, 1024]}),
        if_none_match: Annotated[str | None, Header(alias="If-None-Match")] = None,
    ) -> Response:
        if size not in THUMBNAIL_SIZES:
            raise CodedHTTPException(
                422, ErrorCode.INVALID_THUMBNAIL_SIZE, "size must be 256, 512 or 1024"
            )
        record = current_service.store.get(job_id)
        if (
            record is None
            or record.principal != principal.name
            or index < 0
            or index >= record.image_count
        ):
            raise CodedHTTPException(404, ErrorCode.IMAGE_NOT_FOUND, "image not found")

        source = current_service.images.get(job_id, index)
        if source is None:
            raise CodedHTTPException(404, ErrorCode.IMAGE_NOT_FOUND, "image not found")
        etag = _image_etag(source, f"image/jpeg:{size}")
        headers = {"Cache-Control": "private, no-cache", "ETag": etag}
        if _if_none_match_matches(if_none_match, etag):
            return Response(status_code=304, headers=headers)

        thumbnail = current_service.images.get_thumbnail(job_id, index, size)
        if thumbnail is None:
            raise CodedHTTPException(404, ErrorCode.IMAGE_NOT_FOUND, "image not found")
        return Response(content=thumbnail, media_type="image/jpeg", headers=headers)

    @router.get("/jobs/{job_id}/source")
    def get_job_source(
        job_id: str,
        principal: Annotated[Principal, Depends(require_principal)],
        current_service: Annotated[JobService, Depends(provide_service)],
    ) -> Response:
        record = current_service.store.get(job_id)
        if record is None or record.principal != principal.name:
            raise CodedHTTPException(
                404, ErrorCode.SOURCE_IMAGE_NOT_FOUND, "source image not found"
            )
        definition = current_service.registry.get(record.workflow)
        image_input_name = (
            next(
                (
                    name
                    for name, contract_input in definition.contract.inputs.items()
                    if contract_input.type == "image"
                ),
                None,
            )
            if definition is not None
            else None
        )
        source = record.inputs.get(image_input_name) if image_input_name else None
        if not isinstance(source, dict):
            raise CodedHTTPException(
                404, ErrorCode.SOURCE_IMAGE_NOT_FOUND, "source image not found"
            )
        sha256 = source.get("sha256")
        media_type = source.get("media_type")
        extension = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}.get(
            media_type
        )
        if extension is None:
            raise CodedHTTPException(
                404, ErrorCode.SOURCE_IMAGE_NOT_FOUND, "source image not found"
            )
        data = current_service.images.get_source(job_id, sha256, extension)
        if data is None:
            raise CodedHTTPException(
                404, ErrorCode.SOURCE_IMAGE_NOT_FOUND, "source image not found"
            )
        return Response(content=data, media_type=media_type)

    @router.get("/jobs/{job_id}/mask")
    def get_job_mask(
        job_id: str,
        principal: Annotated[Principal, Depends(require_principal)],
        current_service: Annotated[JobService, Depends(provide_service)],
    ) -> Response:
        record = current_service.store.get(job_id)
        if record is None or record.principal != principal.name:
            raise CodedHTTPException(
                404, ErrorCode.MASK_IMAGE_NOT_FOUND, "mask image not found"
            )
        definition = current_service.registry.get(record.workflow)
        mask_input_name = (
            next(
                (
                    name
                    for name, contract_input in definition.contract.inputs.items()
                    if contract_input.type == "mask"
                ),
                None,
            )
            if definition is not None
            else None
        )
        mask = record.inputs.get(mask_input_name) if mask_input_name else None
        if not isinstance(mask, dict):
            raise CodedHTTPException(
                404, ErrorCode.MASK_IMAGE_NOT_FOUND, "mask image not found"
            )
        data = current_service.images.get_mask(job_id, mask.get("sha256"))
        if data is None:
            raise CodedHTTPException(
                404, ErrorCode.MASK_IMAGE_NOT_FOUND, "mask image not found"
            )
        return Response(content=data, media_type="image/png")

    @router.get("/jobs", response_model=list[Job], response_model_exclude_unset=True)
    def list_jobs(
        principal: Annotated[Principal, Depends(require_principal)],
        current_service: Annotated[JobService, Depends(provide_service)],
        filters: Annotated[JobFilter, Depends(gallery_filter)],
        limit: Annotated[int, Query(ge=1, le=100)] = 100,
        before: str | None = None,
        trashed: bool = False,
        unfiled: Annotated[
            bool,
            Query(
                description=(
                    "Only live jobs with at least one image in none of the caller's "
                    "albums; each job then lists those images in unfiled_indexes. "
                    "Cannot be combined with trashed=true."
                )
            ),
        ] = False,
        active: Annotated[
            bool,
            Query(
                description=(
                    "Only live jobs still queued or running, each refreshed as in "
                    "any other list, so a job that settled meanwhile comes back with "
                    "its final state. Cannot be combined with trashed=true."
                )
            ),
        ] = False,
    ) -> list[Job]:
        for flag, given in (("unfiled", unfiled), ("active", active)):
            if given and trashed:
                raise CodedHTTPException(
                    422,
                    ErrorCode.VALIDATION_ERROR,
                    [
                        {
                            "type": "value_error",
                            "loc": ["query", flag],
                            "msg": f"{flag} cannot be combined with trashed",
                        }
                    ],
                )
        try:
            return [
                job_response(record, current_service.trash_retention_days)
                for record in current_service.list(
                    principal.name,
                    limit,
                    before,
                    trashed=trashed,
                    filters=filters,
                    unfiled=unfiled,
                    active=active,
                )
            ]
        except UnknownJobCursor as error:
            raise CodedHTTPException(
                404, ErrorCode.JOB_CURSOR_NOT_FOUND, "job cursor not found"
            ) from error

    return router
