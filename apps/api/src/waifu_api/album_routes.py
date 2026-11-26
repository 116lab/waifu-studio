from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response

from waifu_api.albums import (
    Album,
    AlbumCoverChoice,
    AlbumItem,
    AlbumName,
    AlbumService,
    AlbumSort,
    FavoriteItem,
    ImageFavorite,
    JobAlbum,
)
from waifu_api.dependencies import Principal, provide_albums, require_principal
from waifu_api.errors import CodedHTTPException, ErrorCode
from waifu_api.gallery_query import favorite_cursor_time, gallery_filter
from waifu_api.job_requests import MAX_IMAGE_INDEX, ImageIndex
from waifu_api.store import JobFilter


def create_album_router() -> APIRouter:
    router = APIRouter()

    @router.post("/albums", response_model=Album, status_code=201)
    def create_album(
        request: AlbumName,
        principal: Annotated[Principal, Depends(require_principal)],
        albums: Annotated[AlbumService, Depends(provide_albums)],
    ) -> Album:
        return albums.save(principal.name, request.name)

    @router.get("/albums", response_model=list[Album])
    def list_albums(
        principal: Annotated[Principal, Depends(require_principal)],
        albums: Annotated[AlbumService, Depends(provide_albums)],
        sort: AlbumSort = "created",
    ) -> list[Album]:
        return albums.list(principal.name, sort)

    @router.patch("/albums/{album_id}", response_model=Album)
    def rename_album(
        album_id: str,
        request: AlbumName,
        principal: Annotated[Principal, Depends(require_principal)],
        albums: Annotated[AlbumService, Depends(provide_albums)],
    ) -> Album:
        return albums.save(principal.name, request.name, album_id)

    @router.delete("/albums/{album_id}", status_code=204, response_class=Response)
    def delete_album(
        album_id: str,
        principal: Annotated[Principal, Depends(require_principal)],
        albums: Annotated[AlbumService, Depends(provide_albums)],
    ) -> Response:
        albums.delete(principal.name, album_id)
        return Response(status_code=204)

    @router.put("/albums/{album_id}/cover", response_model=Album)
    def set_album_cover(
        album_id: str,
        request: AlbumCoverChoice,
        principal: Annotated[Principal, Depends(require_principal)],
        albums: Annotated[AlbumService, Depends(provide_albums)],
    ) -> Album:
        return albums.set_cover(
            principal.name, album_id, request.job_id, request.image_index
        )

    @router.delete("/albums/{album_id}/cover", response_model=Album)
    def clear_album_cover(
        album_id: str,
        principal: Annotated[Principal, Depends(require_principal)],
        albums: Annotated[AlbumService, Depends(provide_albums)],
    ) -> Album:
        return albums.clear_cover(principal.name, album_id)

    @router.get("/albums/{album_id}/items", response_model=list[AlbumItem])
    def list_album_items(
        album_id: str,
        principal: Annotated[Principal, Depends(require_principal)],
        albums: Annotated[AlbumService, Depends(provide_albums)],
        filters: Annotated[JobFilter, Depends(gallery_filter)],
    ) -> list[AlbumItem]:
        return albums.items(principal.name, album_id, filters)

    @router.put(
        "/albums/{album_id}/items/{job_id}/{index}",
        status_code=204,
        response_class=Response,
    )
    def add_album_item(
        album_id: str,
        job_id: str,
        index: int,
        principal: Annotated[Principal, Depends(require_principal)],
        albums: Annotated[AlbumService, Depends(provide_albums)],
    ) -> Response:
        albums.add(principal.name, album_id, job_id, index)
        return Response(status_code=204)

    @router.delete(
        "/albums/{album_id}/items/{job_id}/{index}",
        status_code=204,
        response_class=Response,
    )
    def remove_album_item(
        album_id: str,
        job_id: str,
        index: int,
        principal: Annotated[Principal, Depends(require_principal)],
        albums: Annotated[AlbumService, Depends(provide_albums)],
    ) -> Response:
        albums.remove(principal.name, album_id, job_id, index)
        return Response(status_code=204)

    @router.put(
        "/jobs/{job_id}/images/{image_index}/favorite", response_model=ImageFavorite
    )
    def mark_favorite(
        job_id: str,
        image_index: ImageIndex,
        principal: Annotated[Principal, Depends(require_principal)],
        albums: Annotated[AlbumService, Depends(provide_albums)],
    ) -> ImageFavorite:
        return albums.mark_favorite(principal.name, job_id, image_index)

    @router.delete(
        "/jobs/{job_id}/images/{image_index}/favorite", response_model=ImageFavorite
    )
    def unmark_favorite(
        job_id: str,
        image_index: ImageIndex,
        principal: Annotated[Principal, Depends(require_principal)],
        albums: Annotated[AlbumService, Depends(provide_albums)],
    ) -> ImageFavorite:
        return albums.unmark_favorite(principal.name, job_id, image_index)

    @router.get("/favorites", response_model=list[FavoriteItem])
    def list_favorites(
        principal: Annotated[Principal, Depends(require_principal)],
        albums: Annotated[AlbumService, Depends(provide_albums)],
        limit: Annotated[int, Query(ge=1, le=100)] = 100,
        before_favorited_at: str | None = None,
        before_job_id: str | None = None,
        before_image_index: Annotated[
            int | None, Query(ge=0, le=MAX_IMAGE_INDEX)
        ] = None,
    ) -> list[FavoriteItem]:
        cursor = (before_favorited_at, before_job_id, before_image_index)
        if any(part is None for part in cursor) and any(
            part is not None for part in cursor
        ):
            raise CodedHTTPException(
                422,
                ErrorCode.VALIDATION_ERROR,
                "before_favorited_at, before_job_id and before_image_index "
                "must be given together",
            )
        before = (
            (
                favorite_cursor_time(before_favorited_at),
                before_job_id,
                before_image_index,
            )
            if before_favorited_at is not None
            and before_job_id is not None
            and before_image_index is not None
            else None
        )
        return albums.favorites(principal.name, limit, before)

    @router.get("/jobs/{job_id}/albums", response_model=list[JobAlbum])
    def get_job_albums(
        job_id: str,
        principal: Annotated[Principal, Depends(require_principal)],
        albums: Annotated[AlbumService, Depends(provide_albums)],
    ) -> list[JobAlbum]:
        return albums.memberships(principal.name, job_id)

    return router
