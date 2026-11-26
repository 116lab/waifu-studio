from __future__ import annotations

import asyncio
import logging
import math
import os
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Annotated, Any

from fastapi import Depends, FastAPI, Request
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.middleware import Middleware

from waifu_api.admin import RequireAllowedHostMiddleware
from waifu_api.album_routes import create_album_router
from waifu_api.albums import (
    AlbumNotFound,
    DuplicateAlbumName,
    InvalidAlbumName,
)
from waifu_api.character_routes import create_character_router
from waifu_api.characters import (
    CharacterNotFound,
    DuplicateCharacterName,
    InvalidCharacterName,
)
from waifu_api.comfyui import ComfyUIBackend
from waifu_api.dependencies import (
    Principal,
    provide_presets,
    provide_service,
    require_principal,
)
from waifu_api.dependencies import (
    provide_albums as provide_albums,  # noqa: PLC0414 - tests import it from here.
)
from waifu_api.dependencies import (
    provide_characters as provide_characters,  # noqa: PLC0414 - tests import it from here.
)
from waifu_api.dependencies import (
    provide_tag_groups as provide_tag_groups,  # noqa: PLC0414 - tests import it from here.
)
from waifu_api.detail import (
    DetectorFiles,
    default_models_directory,
    registered_detectors,
)
from waifu_api.errors import (
    ErrorCode,
    ErrorResponse,
    error_response,
    install_error_handlers,
)
from waifu_api.images import ImageStore
from waifu_api.job_requests import (
    UploadSource as UploadSource,  # noqa: PLC0414 - tests import it from here.
)
from waifu_api.job_requests import (
    job_settings_adapter as job_settings_adapter,  # noqa: PLC0414 - tests import it from here.
)
from waifu_api.job_responses import (
    DenoiseResponse,
    DetailResponse,
    Img2ImgResponse,
    InpaintResponse,
    MaskDetailResponse,
    PresetLoraResponse,
    PresetResponse,
    SizeDimensionResponse,
    SizeResponse,
    VariationResponse,
)
from waifu_api.job_routes import create_job_router
from waifu_api.jobs import (
    JobService,
)
from waifu_api.layers import user_layer_directory
from waifu_api.models_client import ModelsClient
from waifu_api.models_lock import ModelsLock, load_effective_lock
from waifu_api.models_routes import create_models_router
from waifu_api.presets import PresetCatalog, load_presets
from waifu_api.prompt_packs import PromptModulesResponse, PromptPackLoader
from waifu_api.source_image import (
    SourceImageError,
)
from waifu_api.status import StatusResponse, build_status_response
from waifu_api.store import (
    SqliteJobStore,
)
from waifu_api.tag_analysis_routes import (
    add_analyze_request_schema,
    create_tag_analysis_router,
)
from waifu_api.tag_group_routes import create_tag_group_router
from waifu_api.tag_groups import (
    DuplicateTagGroupName,
    InvalidTagGroupName,
    InvalidTagGroupTags,
    TagGroupNotFound,
)
from waifu_api.tagger import (
    Tagger,
    default_taggers_directory,
)
from waifu_api.workflows import load_registry

_SOURCE_IMAGE_CODES = {
    413: ErrorCode.SOURCE_IMAGE_TOO_LARGE,
    415: ErrorCode.SOURCE_IMAGE_UNSUPPORTED_TYPE,
    422: ErrorCode.SOURCE_IMAGE_INVALID,
}
_ERROR_RESPONSES: dict[int | str, dict[str, Any]] = {
    "4XX": {"model": ErrorResponse, "description": "Client error"},
    "5XX": {"model": ErrorResponse, "description": "Server error"},
}


def _build_default_service() -> tuple[JobService, PresetCatalog, ModelsLock, str]:
    registry = load_registry()
    lock, lock_digest = load_effective_lock()
    catalog = load_presets(registry, lock)
    database_path = (
        Path(os.environ.get("WAIFU_API_DB_PATH", "./data/api.sqlite"))
        .expanduser()
        .resolve()
    )
    images = ImageStore(
        Path(os.environ.get("WAIFU_API_IMAGES_DIR", "./data/images"))
        .expanduser()
        .resolve()
    )
    service = JobService(
        registry,
        SqliteJobStore(database_path, images),
        ComfyUIBackend(os.environ.get("COMFYUI_URL", "http://comfyui:8188")),
        images,
    )
    return service, catalog, lock, lock_digest


def _utc_now() -> datetime:
    return datetime.now(UTC)


async def _wait_for_ingest_tick(stop: asyncio.Event, interval: float) -> bool:
    try:
        await asyncio.wait_for(stop.wait(), timeout=interval)
    except TimeoutError:
        return False
    return True


async def _background_ingest(
    service: JobService,
    stop: asyncio.Event,
    interval: float,
    tick: Callable[[asyncio.Event, float], Awaitable[bool]],
    *,
    retention_days: int = 30,
    clock: Callable[[], datetime] = _utc_now,
) -> None:
    last_trash_sweep: datetime | None = None
    while not await tick(stop, interval):
        try:
            await asyncio.to_thread(service.reconcile, mark_unsubmitted_lost=False)
        except Exception:
            logging.getLogger(__name__).warning(
                "Background job ingestion failed", exc_info=True
            )
        now = clock().astimezone(UTC)
        if last_trash_sweep is not None and now - last_trash_sweep < timedelta(hours=1):
            continue
        last_trash_sweep = now
        if retention_days != 0:
            try:
                await asyncio.to_thread(
                    service.purge_expired,
                    now - timedelta(days=retention_days),
                    limit=50,
                )
            except Exception:
                logging.getLogger(__name__).warning(
                    "Background trash purge failed", exc_info=True
                )
        # Files a delete could not remove, or a crash left, go too, whatever the retention.
        try:
            await asyncio.to_thread(service.sweep_stray_files)
        except Exception:
            logging.getLogger(__name__).warning(
                "Background stray file sweep failed", exc_info=True
            )


def create_app(
    service: JobService | None = None,
    preset_catalog: PresetCatalog | None = None,
    *,
    models_client: ModelsClient | None = None,
    ingest_tick: Callable[
        [asyncio.Event, float], Awaitable[bool]
    ] = _wait_for_ingest_tick,
    clock: Callable[[], datetime] = _utc_now,
    tagger: Tagger | None = None,
) -> FastAPI:
    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        if service is None:
            current_service, current_presets, current_lock, current_lock_digest = (
                _build_default_service()
            )
        else:
            current_service = service
            current_lock, current_lock_digest = load_effective_lock()
            current_presets = preset_catalog or load_presets(
                current_service.registry, current_lock
            )
        if current_service.detectors is None:
            current_service.detectors = lambda: registered_detectors(current_lock)
        if current_service.detector_files is None:
            current_service.detector_files = DetectorFiles(
                current_lock, default_models_directory()
            )
        application.state.job_service = current_service
        application.state.preset_catalog = current_presets
        application.state.models_lock = current_lock
        application.state.models_lock_digest = current_lock_digest
        application.state.prompt_pack_loader = PromptPackLoader(user_layer_directory())
        current_models_client = models_client or ModelsClient(
            application.state.models_lock,
            lock_digest=application.state.models_lock_digest,
        )
        application.state.models_client = current_models_client
        application.state.tagger = tagger or Tagger(
            current_lock, default_taggers_directory()
        )
        stop = asyncio.Event()
        ingest_task = None
        try:
            configured_trash_days = os.environ.get("WAIFU_TRASH_DAYS", "30")
            try:
                trash_days = int(configured_trash_days)
            except ValueError:
                raise ValueError(
                    "WAIFU_TRASH_DAYS must be a non-negative integer"
                ) from None
            if trash_days < 0:
                raise ValueError("WAIFU_TRASH_DAYS must be a non-negative integer")
            current_service.trash_retention_days = trash_days
            interval = float(os.environ.get("WAIFU_API_INGEST_INTERVAL_SECONDS", "3"))
            if not math.isfinite(interval) or interval <= 0:
                raise ValueError(
                    "WAIFU_API_INGEST_INTERVAL_SECONDS must be positive and finite"
                )
            current_service.reconcile()
            ingest_task = asyncio.create_task(
                _background_ingest(
                    current_service,
                    stop,
                    interval,
                    ingest_tick,
                    retention_days=trash_days,
                    clock=clock,
                )
            )
            application.state.ingest_task = ingest_task
            remove_upgrade_backups = getattr(
                current_service.store, "remove_upgrade_backups", None
            )
            if callable(remove_upgrade_backups):
                remove_upgrade_backups()
            yield
        finally:
            stop.set()
            if ingest_task is not None:
                await ingest_task
            if service is None:
                close = getattr(current_service.backend, "close", None)
                if callable(close):
                    close()
            close_models_client = getattr(current_models_client, "close", None)
            if callable(close_models_client):
                close_models_client()

    app = FastAPI(
        lifespan=lifespan,
        middleware=[Middleware(RequireAllowedHostMiddleware)],
        responses=_ERROR_RESPONSES,
    )
    install_error_handlers(app)
    app.state.job_service = service
    app.state.preset_catalog = preset_catalog
    app.state.models_client = models_client
    app.state.models_lock = None
    app.state.models_lock_digest = None
    app.state.tagger = None

    @app.exception_handler(RequestValidationError)
    async def request_validation_error(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        errors = []
        for error in exc.errors():
            location = error.get("loc", ())
            if (
                error.get("type") == "string_too_long"
                and "source" in location
                and location[-1:] == ("data",)
            ):
                return error_response(
                    413,
                    ErrorCode.SOURCE_IMAGE_TOO_LARGE,
                    "source image must be at most 8 MiB",
                )
            safe_error = dict(error)
            safe_error.pop("input", None)
            errors.append(safe_error)
        return error_response(422, ErrorCode.VALIDATION_ERROR, jsonable_encoder(errors))

    @app.exception_handler(SourceImageError)
    async def source_image_error(
        request: Request, exc: SourceImageError
    ) -> JSONResponse:
        return error_response(
            exc.status_code,
            _SOURCE_IMAGE_CODES.get(exc.status_code, ErrorCode.SOURCE_IMAGE_INVALID),
            str(exc),
        )

    @app.exception_handler(AlbumNotFound)
    async def album_not_found(request: Request, exc: AlbumNotFound) -> JSONResponse:
        return error_response(404, exc.code, str(exc))

    @app.exception_handler(DuplicateAlbumName)
    async def duplicate_album_name(
        request: Request, exc: DuplicateAlbumName
    ) -> JSONResponse:
        return error_response(409, ErrorCode.ALBUM_NAME_CONFLICT, str(exc))

    @app.exception_handler(InvalidAlbumName)
    async def invalid_album_name(
        request: Request, exc: InvalidAlbumName
    ) -> JSONResponse:
        return error_response(422, ErrorCode.INVALID_ALBUM_NAME, str(exc))

    @app.exception_handler(CharacterNotFound)
    async def character_not_found(
        request: Request, exc: CharacterNotFound
    ) -> JSONResponse:
        return error_response(404, ErrorCode.CHARACTER_NOT_FOUND, str(exc))

    @app.exception_handler(DuplicateCharacterName)
    async def duplicate_character_name(
        request: Request, exc: DuplicateCharacterName
    ) -> JSONResponse:
        return error_response(409, ErrorCode.CHARACTER_NAME_CONFLICT, str(exc))

    @app.exception_handler(InvalidCharacterName)
    async def invalid_character_name(
        request: Request, exc: InvalidCharacterName
    ) -> JSONResponse:
        return error_response(422, ErrorCode.INVALID_CHARACTER_NAME, str(exc))

    @app.exception_handler(TagGroupNotFound)
    async def tag_group_not_found(
        request: Request, exc: TagGroupNotFound
    ) -> JSONResponse:
        return error_response(404, ErrorCode.TAG_GROUP_NOT_FOUND, str(exc))

    @app.exception_handler(DuplicateTagGroupName)
    async def duplicate_tag_group_name(
        request: Request, exc: DuplicateTagGroupName
    ) -> JSONResponse:
        return error_response(
            409,
            ErrorCode.TAG_GROUP_NAME_CONFLICT,
            str(exc),
            params={"kind": exc.kind},
        )

    @app.exception_handler(InvalidTagGroupName)
    async def invalid_tag_group_name(
        request: Request, exc: InvalidTagGroupName
    ) -> JSONResponse:
        return error_response(422, ErrorCode.INVALID_TAG_GROUP_NAME, str(exc))

    @app.exception_handler(InvalidTagGroupTags)
    async def invalid_tag_group_tags(
        request: Request, exc: InvalidTagGroupTags
    ) -> JSONResponse:
        return error_response(422, ErrorCode.INVALID_TAG_GROUP_TAGS, str(exc))

    @app.get("/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/presets", response_model=list[PresetResponse])
    def list_presets(
        principal: Annotated[Principal, Depends(require_principal)],
        catalog: Annotated[PresetCatalog, Depends(provide_presets)],
        current_service: Annotated[JobService, Depends(provide_service)],
    ) -> list[PresetResponse]:
        # A detector the api cannot check its file for is never offered: without the models
        # folder, as on Swarm, every detail job would be refused.
        detectors = (
            sorted(current_service.detectors())
            if current_service.detectors is not None
            and current_service.detector_files is not None
            and current_service.detector_files.available()
            and any(preset.detail is not None for preset in catalog.enabled.values())
            else []
        )
        return [
            PresetResponse(
                name=preset.name,
                workflow=preset.workflow,
                model=preset.model,
                license=preset.license,
                source_url=preset.source_url,
                style_tags=preset.style_tags,
                negative_tags=preset.negative_tags,
                params=preset.params,
                size=(
                    SizeResponse(
                        width=SizeDimensionResponse(
                            default=preset.size.width.default,
                            min=preset.size.width.min,
                            max=preset.size.width.max,
                        ),
                        height=SizeDimensionResponse(
                            default=preset.size.height.default,
                            min=preset.size.height.min,
                            max=preset.size.height.max,
                        ),
                    )
                    if preset.size is not None
                    else None
                ),
                loras=[
                    PresetLoraResponse(
                        name=lora.name,
                        strength_model=lora.strength_model,
                        strength_clip=lora.strength_clip,
                        license=lora.license,
                        source_url=lora.source_url,
                    )
                    for lora in preset.loras
                ],
                rating=preset.rating,
                default=name == catalog.default,
                variation=(
                    VariationResponse(
                        seed=SizeDimensionResponse(
                            default=preset.variation.seed.default,
                            min=preset.variation.seed.min,
                            max=preset.variation.seed.max,
                        ),
                        strength=SizeDimensionResponse(
                            default=preset.variation.strength.default,
                            min=preset.variation.strength.min,
                            max=preset.variation.strength.max,
                        ),
                    )
                    if preset.variation is not None
                    else None
                ),
                img2img=(
                    Img2ImgResponse(
                        workflow=preset.img2img.workflow,
                        denoise=DenoiseResponse(**preset.img2img.denoise),
                        params=preset.img2img.params,
                    )
                    if preset.img2img is not None
                    else None
                ),
                inpaint=(
                    InpaintResponse(
                        workflow=preset.inpaint.workflow,
                        denoise=DenoiseResponse(**preset.inpaint.denoise),
                        params=preset.inpaint.params,
                    )
                    if preset.inpaint is not None
                    else None
                ),
                detail=(
                    DetailResponse(
                        workflow=preset.detail.workflow,
                        denoise=DenoiseResponse(**preset.detail.denoise),
                        threshold=DenoiseResponse(**preset.detail.threshold),
                        detector=preset.detail.detector,
                        detectors=detectors,
                        params=preset.detail.params,
                    )
                    if preset.detail is not None
                    else None
                ),
                mask_detail=(
                    MaskDetailResponse(
                        workflow=preset.mask_detail.workflow,
                        denoise=DenoiseResponse(**preset.mask_detail.denoise),
                        crop_factor=DenoiseResponse(**preset.mask_detail.crop_factor),
                        guide_size=DenoiseResponse(**preset.mask_detail.guide_size),
                        feather=(
                            DenoiseResponse(**preset.mask_detail.feather)
                            if preset.mask_detail.feather is not None
                            else None
                        ),
                        params=preset.mask_detail.params,
                    )
                    if preset.mask_detail is not None
                    else None
                ),
            )
            for name, preset in catalog.enabled.items()
        ]

    @app.get("/status", response_model=StatusResponse)
    def get_status(
        principal: Annotated[Principal, Depends(require_principal)],
        current_service: Annotated[JobService, Depends(provide_service)],
        catalog: Annotated[PresetCatalog, Depends(provide_presets)],
    ) -> StatusResponse:
        return build_status_response(current_service.backend.status(), catalog)

    @app.get("/prompt-modules", response_model=PromptModulesResponse)
    def list_prompt_modules(
        principal: Annotated[Principal, Depends(require_principal)],
        request: Request,
    ) -> PromptModulesResponse:
        return request.app.state.prompt_pack_loader.load()

    app.include_router(create_job_router())

    app.include_router(create_album_router())

    app.include_router(create_character_router())
    app.include_router(create_tag_group_router())

    app.include_router(create_tag_analysis_router())
    app.include_router(create_models_router(require_principal, provide_presets))

    add_analyze_request_schema(app)
    return app
