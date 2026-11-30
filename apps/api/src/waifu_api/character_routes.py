from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Response

from waifu_api.characters import (
    CharacterCard,
    CharacterService,
    CreateCharacterRequest,
    UpdateCharacterRequest,
)
from waifu_api.dependencies import Principal, provide_characters, require_principal


def create_character_router() -> APIRouter:
    router = APIRouter()

    @router.post("/characters", response_model=CharacterCard, status_code=201)
    def create_character(
        request: CreateCharacterRequest,
        principal: Annotated[Principal, Depends(require_principal)],
        characters: Annotated[CharacterService, Depends(provide_characters)],
    ) -> CharacterCard:
        return characters.create(principal.name, request)

    @router.get("/characters", response_model=list[CharacterCard])
    def list_characters(
        principal: Annotated[Principal, Depends(require_principal)],
        characters: Annotated[CharacterService, Depends(provide_characters)],
    ) -> list[CharacterCard]:
        return characters.list(principal.name)

    @router.get("/characters/{character_id}", response_model=CharacterCard)
    def get_character(
        character_id: str,
        principal: Annotated[Principal, Depends(require_principal)],
        characters: Annotated[CharacterService, Depends(provide_characters)],
    ) -> CharacterCard:
        return characters.get(principal.name, character_id)

    @router.patch("/characters/{character_id}", response_model=CharacterCard)
    def update_character(
        character_id: str,
        request: UpdateCharacterRequest,
        principal: Annotated[Principal, Depends(require_principal)],
        characters: Annotated[CharacterService, Depends(provide_characters)],
    ) -> CharacterCard:
        return characters.update(principal.name, character_id, request)

    @router.delete(
        "/characters/{character_id}", status_code=204, response_class=Response
    )
    def delete_character(
        character_id: str,
        principal: Annotated[Principal, Depends(require_principal)],
        characters: Annotated[CharacterService, Depends(provide_characters)],
    ) -> Response:
        characters.delete(principal.name, character_id)
        return Response(status_code=204)

    return router
