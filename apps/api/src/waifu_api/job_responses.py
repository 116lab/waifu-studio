from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field

from waifu_api.job_requests import JobSettings, job_settings_adapter
from waifu_api.presets import RatingTags
from waifu_api.store import JobRecord


class DenoiseResponse(BaseModel):
    default: int | float
    min: int | float | None
    max: int | float | None


class Img2ImgResponse(BaseModel):
    workflow: str
    denoise: DenoiseResponse
    params: dict[str, Any]


class InpaintResponse(BaseModel):
    workflow: str
    denoise: DenoiseResponse
    params: dict[str, Any]


class DetailResponse(BaseModel):
    workflow: str
    denoise: DenoiseResponse
    threshold: DenoiseResponse
    detector: str | None = Field(
        description="The detail workflow's default detector, or null when it has none."
    )
    detectors: list[str] = Field(
        description=(
            "Every detector row of the merged lock with a sha256, as "
            "bbox/<file>.pt or segm/<file>.pt; none when the api has no models folder to "
            "check their files in."
        )
    )
    params: dict[str, Any]


class MaskDetailResponse(BaseModel):
    workflow: str
    denoise: DenoiseResponse
    crop_factor: DenoiseResponse
    guide_size: DenoiseResponse
    feather: DenoiseResponse | None = Field(
        description="The feather bounds, or null when the workflow has no feather input."
    )
    params: dict[str, Any]


class PresetLoraResponse(BaseModel):
    name: str
    strength_model: float
    strength_clip: float
    license: str
    source_url: str


class SizeDimensionResponse(BaseModel):
    default: int | float
    min: int | float | None
    max: int | float | None


class SizeResponse(BaseModel):
    width: SizeDimensionResponse
    height: SizeDimensionResponse


class VariationResponse(BaseModel):
    seed: SizeDimensionResponse
    strength: SizeDimensionResponse


class PresetResponse(BaseModel):
    name: str
    workflow: str
    model: str
    license: str
    source_url: str
    style_tags: list[str]
    negative_tags: list[str]
    rating: dict[str, RatingTags]
    params: dict[str, Any]
    size: SizeResponse | None
    loras: list[PresetLoraResponse] = Field(default_factory=list)
    default: bool
    variation: VariationResponse | None = Field(
        default=None,
        description=(
            "The variation seed and strength inputs of the preset's workflow with their "
            "bounds, or null when the workflow declares neither."
        ),
    )
    img2img: Img2ImgResponse | None = None
    inpaint: InpaintResponse | None = None
    detail: DetailResponse | None = None
    mask_detail: MaskDetailResponse | None = Field(
        default=None,
        description=(
            "The preset's mask detail workflow, which redraws a painted mask's area as a "
            "retouch job, or null when the preset has none."
        ),
    )


class JobImage(BaseModel):
    index: int
    url: str
    thumbnail_url: str
    width: int | None
    height: int | None
    favorite: bool


class Job(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    workflow: str
    preset: str | None
    contract_version: int
    inputs: dict[str, Any]
    settings: JobSettings | None
    state: Literal["queued", "running", "succeeded", "failed", "lost"]
    images: list[JobImage]
    error: str | None
    created_at: str
    updated_at: str
    trashed_at: str | None
    purge_at: str | None
    album_ids: list[str] = Field(
        default_factory=list,
        description=(
            "While the job has not succeeded, the albums it will file its images to when it "
            "does, which are the caller's own albums among those requested. Once it has "
            "succeeded, the albums its images were filed to, so a target deleted before then "
            "is not listed. A job that failed, was lost or was cancelled filed nothing and "
            "still lists its targets. Empty for a job without targets."
        ),
    )
    unfiled_indexes: list[int] | None = Field(
        default=None,
        description=(
            "Present only when listing with unfiled=true: the indexes of this job's "
            "images that are in none of the caller's albums, ascending."
        ),
        json_schema_extra=lambda schema: schema.pop("default", None),
    )


class TrashSummary(BaseModel):
    count: int
    retention_days: int


MAX_BATCH_IDS = 500


class EmptyTrashResult(BaseModel):
    deleted: int = Field(description="How many trashed jobs were permanently deleted.")
    ids: list[str] = Field(description="The jobs deleted, most recently trashed first.")
    failed: list[str] = Field(
        description="The jobs that could not be deleted; they stay in the trash."
    )
    remaining: int = Field(description="The caller's trash count afterwards.")


class JobBatchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    action: Literal["trash", "restore", "delete"] = Field(
        description="`delete` is permanent and guarded as `only_if_trashed` is."
    )
    ids: list[Annotated[str, Field(min_length=1, max_length=128)]] = Field(
        min_length=1, max_length=MAX_BATCH_IDS
    )


class JobBatchItem(BaseModel):
    id: str
    status: Literal[
        "ok", "job_not_found", "job_active", "job_not_trashed", "internal_error"
    ] = Field(
        description=(
            "`ok`, or the error code the id's single route would answer: "
            "`job_active` for a queued or running job moved to the trash, "
            "`job_not_trashed` for a permanent delete of a live job, "
            "`internal_error` for an unexpected failure with that id alone."
        )
    )
    job: Job | None = Field(
        default=None,
        description="The job after a trash or restore that answered `ok`.",
        json_schema_extra=lambda schema: schema.pop("default", None),
    )


class JobBatchResult(BaseModel):
    results: list[JobBatchItem] = Field(description="One result per id, in order.")


def job_response(record: JobRecord, retention_days: int = 30) -> Job:
    purge_at = None
    if record.trashed_at is not None and retention_days > 0:
        trashed_at = datetime.fromisoformat(record.trashed_at)
        if trashed_at.tzinfo is None:
            trashed_at = trashed_at.replace(tzinfo=UTC)
        purge_at = (trashed_at + timedelta(days=retention_days)).isoformat()
    sizes = {size.index: size for size in record.image_sizes}
    return Job(
        id=record.id,
        workflow=record.workflow,
        preset=record.preset,
        contract_version=record.contract_version,
        inputs=record.inputs,
        settings=(
            job_settings_adapter.validate_python(record.settings)
            if record.settings is not None
            else None
        ),
        state=record.state,
        images=[
            JobImage(
                index=index,
                url=f"/jobs/{record.id}/images/{index}",
                thumbnail_url=f"/jobs/{record.id}/images/{index}/thumbnail",
                width=sizes[index].width if index in sizes else None,
                height=sizes[index].height if index in sizes else None,
                favorite=index in record.favorite_indexes,
            )
            for index in range(record.image_count)
        ],
        album_ids=list(record.album_ids),
        error=record.error,
        created_at=record.created_at,
        updated_at=record.updated_at,
        trashed_at=record.trashed_at,
        purge_at=purge_at,
        **(
            {"unfiled_indexes": list(record.unfiled_indexes)}
            if record.unfiled_indexes is not None
            else {}
        ),
    )
