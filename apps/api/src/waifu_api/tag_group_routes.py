from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Response

from waifu_api.dependencies import Principal, provide_tag_groups, require_principal
from waifu_api.tag_groups import (
    CreateTagGroupRequest,
    TagGroup,
    TagGroupKind,
    TagGroupService,
    UpdateTagGroupRequest,
)


def create_tag_group_router() -> APIRouter:
    router = APIRouter()

    @router.post("/tag-groups", response_model=TagGroup, status_code=201)
    def create_tag_group(
        request: CreateTagGroupRequest,
        principal: Annotated[Principal, Depends(require_principal)],
        tag_groups: Annotated[TagGroupService, Depends(provide_tag_groups)],
    ) -> TagGroup:
        return tag_groups.create(principal.name, request)

    @router.get("/tag-groups", response_model=list[TagGroup])
    def list_tag_groups(
        principal: Annotated[Principal, Depends(require_principal)],
        tag_groups: Annotated[TagGroupService, Depends(provide_tag_groups)],
        kind: TagGroupKind | None = None,
    ) -> list[TagGroup]:
        return tag_groups.list(principal.name, kind=kind)

    @router.get("/tag-groups/{tag_group_id}", response_model=TagGroup)
    def get_tag_group(
        tag_group_id: str,
        principal: Annotated[Principal, Depends(require_principal)],
        tag_groups: Annotated[TagGroupService, Depends(provide_tag_groups)],
    ) -> TagGroup:
        return tag_groups.get(principal.name, tag_group_id)

    @router.patch("/tag-groups/{tag_group_id}", response_model=TagGroup)
    def update_tag_group(
        tag_group_id: str,
        request: UpdateTagGroupRequest,
        principal: Annotated[Principal, Depends(require_principal)],
        tag_groups: Annotated[TagGroupService, Depends(provide_tag_groups)],
    ) -> TagGroup:
        return tag_groups.update(principal.name, tag_group_id, request)

    @router.delete(
        "/tag-groups/{tag_group_id}", status_code=204, response_class=Response
    )
    def delete_tag_group(
        tag_group_id: str,
        principal: Annotated[Principal, Depends(require_principal)],
        tag_groups: Annotated[TagGroupService, Depends(provide_tag_groups)],
    ) -> Response:
        tag_groups.delete(principal.name, tag_group_id)
        return Response(status_code=204)

    return router
