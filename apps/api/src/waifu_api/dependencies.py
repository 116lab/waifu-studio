from __future__ import annotations

from typing import Annotated

from fastapi import Depends, Request
from pydantic import BaseModel

from waifu_api.albums import AlbumService
from waifu_api.characters import CharacterService
from waifu_api.errors import CodedHTTPException, ErrorCode
from waifu_api.jobs import JobService
from waifu_api.presets import PresetCatalog
from waifu_api.tag_groups import TagGroupService
from waifu_api.tagger import Tagger


class Principal(BaseModel):
    name: str


def require_principal() -> Principal:
    return Principal(name="local")


def provide_service(request: Request) -> JobService:
    service = request.app.state.job_service
    if service is None:
        raise CodedHTTPException(
            503, ErrorCode.JOB_SERVICE_NOT_READY, "job service is not ready"
        )
    return service


def provide_albums(
    service: Annotated[JobService, Depends(provide_service)],
) -> AlbumService:
    return AlbumService(service.store.albums, service.store)


def provide_characters(
    service: Annotated[JobService, Depends(provide_service)],
) -> CharacterService:
    return CharacterService(service.store.characters)


def provide_tag_groups(
    service: Annotated[JobService, Depends(provide_service)],
) -> TagGroupService:
    return TagGroupService(service.store.tag_groups)


def provide_presets(request: Request) -> PresetCatalog:
    catalog = request.app.state.preset_catalog
    if catalog is None:
        raise CodedHTTPException(
            503, ErrorCode.PRESETS_NOT_READY, "presets are not ready"
        )
    return catalog


def provide_tagger(request: Request) -> Tagger:
    tagger = getattr(request.app.state, "tagger", None)
    if tagger is None:
        raise CodedHTTPException(
            503, ErrorCode.TAGGER_UNAVAILABLE, "tagger is not ready"
        )
    return tagger
