from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import Path as PathParam
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictBool,
    StrictFloat,
    StrictInt,
    StrictStr,
    TypeAdapter,
    field_validator,
    model_validator,
)

from waifu_api.detail import MAX_DETAIL_STEPS
from waifu_api.mask_image import MAX_MASK_BASE64_LENGTH
from waifu_api.source_image import MAX_SOURCE_BASE64_LENGTH


class UploadSource(BaseModel):
    kind: Literal["upload"]
    data: str = Field(max_length=MAX_SOURCE_BASE64_LENGTH)


class ImageSource(BaseModel):
    kind: Literal["image"]
    job_id: str
    index: StrictInt


class EarlierSource(BaseModel):
    kind: Literal["source"]
    job_id: str


# Bounded so an index SQLite cannot store answers 422 instead of failing.
MAX_IMAGE_INDEX = 2**31 - 1
ImageIndex = Annotated[int, PathParam(ge=0, le=MAX_IMAGE_INDEX)]


SourceReference = Annotated[
    UploadSource | ImageSource | EarlierSource,
    Field(discriminator="kind"),
]


class UploadMask(BaseModel):
    kind: Literal["upload"]
    data: str = Field(max_length=MAX_MASK_BASE64_LENGTH)


class EarlierMask(BaseModel):
    kind: Literal["earlier"]
    job_id: str


MaskReference = Annotated[
    UploadMask | EarlierMask,
    Field(discriminator="kind"),
]


class JobTagGroupSnapshot(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: StrictStr = Field(min_length=1, max_length=128)
    name: StrictStr = Field(min_length=1, max_length=128)
    kind: Literal["style", "negative"]
    tags: list[Annotated[StrictStr, Field(max_length=256)]] = Field(
        min_length=1, max_length=128
    )


class JobCharacterSnapshot(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: StrictStr = Field(min_length=1, max_length=128)
    name: StrictStr = Field(min_length=1, max_length=64)


class JobSettingsBase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    prompt: StrictStr
    negative_prompt: StrictStr
    style_tags: list[Annotated[StrictStr, Field(max_length=128)]] = Field(
        max_length=128
    )
    negative_tags: list[Annotated[StrictStr, Field(max_length=128)]] = Field(
        max_length=128
    )
    tag_groups: list[JobTagGroupSnapshot] = Field(max_length=128)
    rating: Literal["safe", "sensitive", "unrestricted"] | None
    mode: Literal["create", "retouch", "detail"] = Field(
        default="create",
        description=(
            "Defaults to create when omitted. detail is a job that details an existing "
            "image with the preset's detail workflow."
        ),
        json_schema_extra=lambda schema: schema.pop("default", None),
    )

    @model_validator(mode="after")
    def serialized_size_is_bounded(self) -> JobSettingsBase:
        if len(self.model_dump_json(exclude_unset=True).encode("utf-8")) > 32 * 1024:
            raise ValueError("settings must serialize to 32 KiB or less")
        return self


class JobCharacterTagsSnapshot(JobCharacterSnapshot):
    tags: StrictStr = Field(max_length=4096)
    weight: StrictFloat | StrictInt = Field(
        default=1,
        ge=0.5,
        le=1.5,
        description="Defaults to 1 when omitted.",
        json_schema_extra=lambda schema: schema.pop("default", None),
    )
    extra: StrictStr = Field(
        default="",
        max_length=4096,
        description="Defaults to empty when omitted.",
        json_schema_extra=lambda schema: schema.pop("default", None),
    )
    tag_groups: list[JobTagGroupSnapshot] = Field(
        default_factory=list,
        max_length=128,
        description="Style tag groups applied to this character; empty when omitted.",
    )
    draft: StrictBool = Field(
        default=False,
        description=(
            "True when the character was an unsaved draft rather than a saved card; "
            "false when omitted."
        ),
        json_schema_extra=lambda schema: schema.pop("default", None),
    )

    @field_validator("tag_groups")
    @classmethod
    def tag_groups_are_style_groups(
        cls, groups: list[JobTagGroupSnapshot]
    ) -> list[JobTagGroupSnapshot]:
        if any(group.kind != "style" for group in groups):
            raise ValueError("a character's tag groups must be style groups")
        return groups


class JobSettingsV1(JobSettingsBase):
    version: Literal[1]
    character: JobCharacterSnapshot | None


class JobSettingsV2(JobSettingsBase):
    version: Literal[2]
    characters: list[JobCharacterTagsSnapshot] = Field(max_length=8)
    layout: Literal["blend", "side_by_side"] = Field(
        default="blend",
        description="Defaults to blend when omitted.",
        json_schema_extra=lambda schema: schema.pop("default", None),
    )
    source_origin: Literal["extend"] = Field(
        default=None,
        description=(
            "extend when a retouch job's source image came from the Extend dialog; "
            "absent for every other source and for jobs recorded before it existed."
        ),
        json_schema_extra=lambda schema: schema.pop("default", None),
    )

    @model_validator(mode="after")
    def source_origin_is_a_retouch_record(self) -> JobSettingsV2:
        if "source_origin" in self.model_fields_set and self.mode != "retouch":
            raise ValueError("source_origin is recorded only for retouch jobs")
        return self


JobSettings = JobSettingsV1 | JobSettingsV2
job_settings_adapter = TypeAdapter(JobSettings)


class JobRegions(BaseModel):
    model_config = ConfigDict(extra="forbid")

    layout: Literal["side_by_side"]
    parts: list[Annotated[StrictStr, Field(max_length=8192)]] = Field(
        min_length=2, max_length=2
    )


class JobDetailRequest(BaseModel):
    """One detail step with the preset's detail workflow; each setting left out takes the
    detail workflow's default."""

    model_config = ConfigDict(extra="forbid")

    detector: StrictStr = Field(
        max_length=256, description="A registered detector, as bbox/<file>.pt."
    )
    denoise: StrictFloat | StrictInt | None = None
    threshold: StrictFloat | StrictInt | None = None
    crop_factor: StrictFloat | StrictInt | None = None
    guide_size: StrictInt | None = None


# A job's characters are at most 8 and each binds one album.
MAX_ALBUM_IDS = 8


class CreateJobRequest(BaseModel):
    workflow: str
    inputs: dict[str, Any] = Field(default_factory=dict)
    preset: str | None = None
    source: SourceReference | None = None
    mask: MaskReference | None = None
    settings: JobSettings | None = None
    regions: JobRegions | None = None
    detail: (
        Annotated[list[JobDetailRequest], Field(max_length=MAX_DETAIL_STEPS)]
        | JobDetailRequest
        | None
    ) = Field(
        default=None,
        description=(
            "Detail steps, run in order, each on the image the one before it made: at "
            "generate time, on the generated image; in a detail job, on its source. One "
            "object is one step; an empty list is no detail."
        ),
    )

    album_ids: list[Annotated[StrictStr, Field(min_length=1, max_length=128)]] = Field(
        default_factory=list,
        max_length=MAX_ALBUM_IDS,
        description=(
            "Albums of the caller that every image of the job is filed to by the api when "
            "the job succeeds, whether or not a client is connected. An unknown album, or "
            "another caller's, is album_not_found and creates no job; an album deleted "
            "before the job succeeds is skipped. Empty when omitted."
        ),
    )

    @model_validator(mode="after")
    def source_origin_describes_a_kept_source(self) -> CreateJobRequest:
        if (
            isinstance(self.settings, JobSettingsV2)
            and "source_origin" in self.settings.model_fields_set
            and self.source is None
        ):
            raise ValueError("settings.source_origin needs a source image")
        return self
