from __future__ import annotations

import sqlite3
import unicodedata
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

from pydantic import BaseModel, Field, field_validator


class CharacterNotFound(Exception):
    """The character card is unknown to this principal."""


class DuplicateCharacterName(Exception):
    """The principal already has a character card with this name."""


class InvalidCharacterName(Exception):
    """A character name must contain 1–64 characters after trimming."""


def normalize_character_name(name: str) -> str:
    name = name.strip()
    if not 1 <= len(name) <= 64:
        raise InvalidCharacterName("character name must contain 1–64 characters")
    return name


def character_name_key(name: str) -> str:
    return unicodedata.normalize("NFC", name).casefold()


class CharacterCard(BaseModel):
    id: str
    name: str
    prompt_tags: str
    seed: int | None = None
    preset: str | None = None
    album_id: str | None = None
    created_at: str
    updated_at: str


class CreateCharacterRequest(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    prompt_tags: str = Field(default="")
    seed: int | None = None
    preset: str | None = None
    album_id: str | None = None

    @field_validator("name", mode="before")
    @classmethod
    def trim_name(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @field_validator("prompt_tags", mode="before")
    @classmethod
    def trim_tags(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


class UpdateCharacterRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=64)
    prompt_tags: str | None = None
    seed: int | None = None
    preset: str | None = None
    album_id: str | None = None

    @field_validator("name", mode="before")
    @classmethod
    def trim_name(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @field_validator("prompt_tags", mode="before")
    @classmethod
    def trim_tags(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


class CharacterStore:
    def __init__(self, path: Path) -> None:
        self.path = path
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("""
                CREATE TABLE IF NOT EXISTS character_cards (
                    id TEXT PRIMARY KEY,
                    principal TEXT NOT NULL,
                    name TEXT NOT NULL,
                    name_key TEXT NOT NULL,
                    prompt_tags TEXT NOT NULL,
                    seed INTEGER,
                    preset TEXT,
                    album_id TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    UNIQUE (principal, name_key)
                )
            """)
            db.execute(
                "CREATE INDEX IF NOT EXISTS character_cards_principal_created "
                "ON character_cards(principal, created_at DESC)"
            )

    @contextmanager
    def connection(self) -> Iterator[sqlite3.Connection]:
        connection = sqlite3.connect(self.path)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA secure_delete = ON")
        try:
            yield connection
            connection.commit()
        except BaseException:
            connection.rollback()
            raise
        finally:
            connection.close()


class CharacterService:
    def __init__(self, store: CharacterStore) -> None:
        self.store = store

    def list(self, principal: str) -> list[CharacterCard]:
        with self.store.connection() as db:
            rows = db.execute(
                """SELECT id, name, prompt_tags, seed, preset, album_id, created_at, updated_at
                FROM character_cards
                WHERE principal = ?
                ORDER BY created_at DESC, id DESC""",
                (principal,),
            ).fetchall()
        return [CharacterCard(**dict(row)) for row in rows]

    def get(self, principal: str, card_id: str) -> CharacterCard:
        with self.store.connection() as db:
            row = db.execute(
                """SELECT id, name, prompt_tags, seed, preset, album_id, created_at, updated_at
                FROM character_cards
                WHERE id = ? AND principal = ?""",
                (card_id, principal),
            ).fetchone()
        if row is None:
            raise CharacterNotFound("character card not found")
        return CharacterCard(**dict(row))

    def create(self, principal: str, request: CreateCharacterRequest) -> CharacterCard:
        clean_name = normalize_character_name(request.name)
        key = character_name_key(clean_name)
        card_id = str(uuid4())
        now = datetime.now(UTC).isoformat()

        try:
            with self.store.connection() as db:
                db.execute("BEGIN IMMEDIATE")
                existing = db.execute(
                    "SELECT 1 FROM character_cards WHERE principal = ? AND name_key = ?",
                    (principal, key),
                ).fetchone()
                if existing is not None:
                    raise DuplicateCharacterName(
                        "character card with this name already exists"
                    )

                db.execute(
                    """INSERT INTO character_cards
                    (id, principal, name, name_key, prompt_tags, seed, preset, album_id, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        card_id,
                        principal,
                        clean_name,
                        key,
                        request.prompt_tags,
                        request.seed,
                        request.preset,
                        request.album_id,
                        now,
                        now,
                    ),
                )
        except sqlite3.IntegrityError as exc:
            raise DuplicateCharacterName(
                "character card with this name already exists"
            ) from exc

        return CharacterCard(
            id=card_id,
            name=clean_name,
            prompt_tags=request.prompt_tags,
            seed=request.seed,
            preset=request.preset,
            album_id=request.album_id,
            created_at=now,
            updated_at=now,
        )

    def update(
        self, principal: str, card_id: str, request: UpdateCharacterRequest
    ) -> CharacterCard:
        current = self.get(principal, card_id)
        now = datetime.now(UTC).isoformat()

        name = current.name
        key = character_name_key(current.name)
        if "name" in request.model_fields_set and request.name is not None:
            name = normalize_character_name(request.name)
            key = character_name_key(name)

        prompt_tags = (
            request.prompt_tags
            if "prompt_tags" in request.model_fields_set
            and request.prompt_tags is not None
            else current.prompt_tags
        )
        seed = request.seed if "seed" in request.model_fields_set else current.seed
        preset = (
            request.preset if "preset" in request.model_fields_set else current.preset
        )
        album_id = (
            request.album_id
            if "album_id" in request.model_fields_set
            else current.album_id
        )

        try:
            with self.store.connection() as db:
                db.execute("BEGIN IMMEDIATE")
                if "name" in request.model_fields_set and key != character_name_key(
                    current.name
                ):
                    existing = db.execute(
                        "SELECT 1 FROM character_cards WHERE principal = ? AND name_key = ? AND id != ?",
                        (principal, key, card_id),
                    ).fetchone()
                    if existing is not None:
                        raise DuplicateCharacterName(
                            "character card with this name already exists"
                        )

                db.execute(
                    """UPDATE character_cards
                    SET name = ?, name_key = ?, prompt_tags = ?, seed = ?, preset = ?, album_id = ?, updated_at = ?
                    WHERE id = ? AND principal = ?""",
                    (
                        name,
                        key,
                        prompt_tags,
                        seed,
                        preset,
                        album_id,
                        now,
                        card_id,
                        principal,
                    ),
                )
        except sqlite3.IntegrityError as exc:
            raise DuplicateCharacterName(
                "character card with this name already exists"
            ) from exc

        return CharacterCard(
            id=card_id,
            name=name,
            prompt_tags=prompt_tags,
            seed=seed,
            preset=preset,
            album_id=album_id,
            created_at=current.created_at,
            updated_at=now,
        )

    def delete(self, principal: str, card_id: str) -> None:
        with self.store.connection() as db:
            cursor = db.execute(
                "DELETE FROM character_cards WHERE id = ? AND principal = ?",
                (card_id, principal),
            )
            if cursor.rowcount == 0:
                raise CharacterNotFound("character card not found")
