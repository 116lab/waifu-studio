from __future__ import annotations

import json
import sqlite3
import unicodedata
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal
from uuid import uuid4

from pydantic import BaseModel, Field, field_validator


class TagGroupNotFound(Exception):
    """The tag group is unknown to this principal."""


class DuplicateTagGroupName(Exception):
    """The principal already has a tag group with this name and kind."""

    def __init__(self, kind: str) -> None:
        self.kind = kind
        super().__init__(f"a {kind} tag group with this name already exists")


class InvalidTagGroupName(Exception):
    """A tag group name must contain 1–64 characters after trimming."""


class InvalidTagGroupTags(Exception):
    """A tag group must contain at least one non-empty tag."""


def normalize_tag_group_name(name: str) -> str:
    name = unicodedata.normalize("NFC", name.strip())
    if not 1 <= len(name) <= 64:
        raise InvalidTagGroupName("tag group name must contain 1–64 characters")
    return name


def tag_group_name_key(name: str) -> str:
    return unicodedata.normalize("NFC", name).casefold()


def clean_tags(tags: list[str]) -> list[str]:
    seen: set[str] = set()
    cleaned: list[str] = []
    for tag in tags:
        trimmed = tag.strip()
        if trimmed:
            if len(trimmed) > 128:
                raise InvalidTagGroupTags("individual tag cannot exceed 128 characters")
            if trimmed not in seen:
                seen.add(trimmed)
                cleaned.append(trimmed)
    if not cleaned:
        raise InvalidTagGroupTags("tag group must contain at least one non-empty tag")
    if len(cleaned) > 128:
        raise InvalidTagGroupTags("tag group cannot contain more than 128 tags")
    return cleaned


TagGroupKind = Literal["style", "negative"]


class TagGroup(BaseModel):
    id: str
    name: str
    kind: TagGroupKind
    category: str
    group: str
    description: str
    tags: list[str]
    created_at: str
    updated_at: str


class CreateTagGroupRequest(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    kind: TagGroupKind
    category: str = Field(default="general", min_length=1, max_length=32)
    group: str = Field(default="", max_length=128)
    description: str = Field(default="", max_length=1024)
    tags: list[str] = Field(min_length=1)

    @field_validator("name", mode="before")
    @classmethod
    def trim_name(cls, value: object) -> object:
        return (
            unicodedata.normalize("NFC", value.strip())
            if isinstance(value, str)
            else value
        )

    @field_validator("category", mode="before")
    @classmethod
    def trim_category(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @field_validator("group", "description", mode="before")
    @classmethod
    def normalize_group(cls, value: object) -> object:
        return (
            unicodedata.normalize("NFC", value.strip())
            if isinstance(value, str)
            else value
        )

    @field_validator("tags", mode="after")
    @classmethod
    def validate_tags(cls, value: list[str]) -> list[str]:
        return clean_tags(value)


class UpdateTagGroupRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=64)
    kind: TagGroupKind | None = None
    category: str | None = Field(default=None, min_length=1, max_length=32)
    group: str | None = Field(default=None, max_length=128)
    description: str | None = Field(default=None, max_length=1024)
    tags: list[str] | None = None

    @field_validator("name", mode="before")
    @classmethod
    def trim_name(cls, value: object) -> object:
        return (
            unicodedata.normalize("NFC", value.strip())
            if isinstance(value, str)
            else value
        )

    @field_validator("category", mode="before")
    @classmethod
    def trim_category(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value

    @field_validator("group", "description", mode="before")
    @classmethod
    def normalize_group(cls, value: object) -> object:
        return (
            unicodedata.normalize("NFC", value.strip())
            if isinstance(value, str)
            else value
        )

    @field_validator("tags", mode="after")
    @classmethod
    def validate_tags(cls, value: list[str] | None) -> list[str] | None:
        return clean_tags(value) if value is not None else None


class TagGroupStore:
    def __init__(self, path: Path) -> None:
        self.path = path
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("""
                CREATE TABLE IF NOT EXISTS tag_groups (
                    id TEXT PRIMARY KEY,
                    principal TEXT NOT NULL,
                    name TEXT NOT NULL,
                    name_key TEXT NOT NULL,
                    kind TEXT NOT NULL,
                    category TEXT NOT NULL,
                    group_name TEXT NOT NULL DEFAULT '',
                    description TEXT NOT NULL DEFAULT '',
                    tags_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    UNIQUE (principal, kind, name_key)
                )
            """)
            columns = {row[1] for row in db.execute("PRAGMA table_info(tag_groups)")}
            for column in ("group_name", "description"):
                if column in columns:
                    continue
                try:
                    db.execute(
                        f"ALTER TABLE tag_groups ADD COLUMN {column} TEXT NOT NULL DEFAULT ''"
                    )
                except sqlite3.OperationalError as exc:
                    if "duplicate column name" not in str(exc).lower():
                        raise
            db.execute(
                "CREATE INDEX IF NOT EXISTS tag_groups_principal_kind_created "
                "ON tag_groups(principal, kind, created_at DESC)"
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


class TagGroupService:
    def __init__(self, store: TagGroupStore) -> None:
        self.store = store

    def _row_to_model(self, row: sqlite3.Row) -> TagGroup:
        data = dict(row)
        tags_raw = json.loads(data.pop("tags_json"))
        return TagGroup(**data, tags=tags_raw)

    def list(self, principal: str, kind: TagGroupKind | None = None) -> list[TagGroup]:
        with self.store.connection() as db:
            if kind is not None:
                rows = db.execute(
                    """SELECT id, name, kind, category, group_name AS "group", description, tags_json, created_at, updated_at
                    FROM tag_groups
                    WHERE principal = ? AND kind = ?
                    ORDER BY created_at DESC, id DESC""",
                    (principal, kind),
                ).fetchall()
            else:
                rows = db.execute(
                    """SELECT id, name, kind, category, group_name AS "group", description, tags_json, created_at, updated_at
                    FROM tag_groups
                    WHERE principal = ?
                    ORDER BY created_at DESC, id DESC""",
                    (principal,),
                ).fetchall()
        return [self._row_to_model(row) for row in rows]

    def get(self, principal: str, group_id: str) -> TagGroup:
        with self.store.connection() as db:
            row = db.execute(
                """SELECT id, name, kind, category, group_name AS "group", description, tags_json, created_at, updated_at
                FROM tag_groups
                WHERE id = ? AND principal = ?""",
                (group_id, principal),
            ).fetchone()
        if row is None:
            raise TagGroupNotFound("tag group not found")
        return self._row_to_model(row)

    def create(self, principal: str, request: CreateTagGroupRequest) -> TagGroup:
        clean_name = normalize_tag_group_name(request.name)
        key = tag_group_name_key(clean_name)
        group_id = str(uuid4())
        now = datetime.now(UTC).isoformat()
        cleaned_tags = clean_tags(request.tags)
        category = request.category.strip() or "general"

        try:
            with self.store.connection() as db:
                db.execute("BEGIN IMMEDIATE")
                existing = db.execute(
                    "SELECT 1 FROM tag_groups WHERE principal = ? AND kind = ? AND name_key = ?",
                    (principal, request.kind, key),
                ).fetchone()
                if existing is not None:
                    raise DuplicateTagGroupName(request.kind)

                db.execute(
                    """INSERT INTO tag_groups (
                        id, principal, name, name_key, kind, category, group_name, description, tags_json, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    (
                        group_id,
                        principal,
                        clean_name,
                        key,
                        request.kind,
                        category,
                        request.group,
                        request.description,
                        json.dumps(cleaned_tags),
                        now,
                        now,
                    ),
                )
        except sqlite3.IntegrityError as exc:
            raise DuplicateTagGroupName(request.kind) from exc

        return TagGroup(
            id=group_id,
            name=clean_name,
            kind=request.kind,
            category=category,
            group=request.group,
            description=request.description,
            tags=cleaned_tags,
            created_at=now,
            updated_at=now,
        )

    def update(
        self, principal: str, group_id: str, request: UpdateTagGroupRequest
    ) -> TagGroup:
        fields_set = request.model_fields_set

        try:
            with self.store.connection() as db:
                db.execute("BEGIN IMMEDIATE")
                row = db.execute(
                    """SELECT id, name, kind, category, group_name AS "group", description, tags_json, created_at, updated_at
                    FROM tag_groups
                    WHERE id = ? AND principal = ?""",
                    (group_id, principal),
                ).fetchone()
                if row is None:
                    raise TagGroupNotFound("tag group not found")

                current_name = row["name"]
                current_kind = row["kind"]
                current_category = row["category"]
                current_group = row["group"]
                current_description = row["description"]
                current_tags = json.loads(row["tags_json"])
                created_at = row["created_at"]

                new_name = (
                    normalize_tag_group_name(request.name)
                    if "name" in fields_set and request.name is not None
                    else current_name
                )
                new_kind = (
                    request.kind
                    if "kind" in fields_set and request.kind is not None
                    else current_kind
                )
                new_category = (
                    request.category.strip()
                    if "category" in fields_set and request.category is not None
                    else current_category
                )
                new_group = (
                    request.group
                    if "group" in fields_set and request.group is not None
                    else current_group
                )
                new_description = (
                    request.description
                    if "description" in fields_set and request.description is not None
                    else current_description
                )
                new_tags = (
                    clean_tags(request.tags)
                    if "tags" in fields_set and request.tags is not None
                    else current_tags
                )

                new_key = tag_group_name_key(new_name)

                if new_name != current_name or new_kind != current_kind:
                    existing = db.execute(
                        """SELECT 1 FROM tag_groups
                        WHERE principal = ? AND kind = ? AND name_key = ? AND id != ?""",
                        (principal, new_kind, new_key, group_id),
                    ).fetchone()
                    if existing is not None:
                        raise DuplicateTagGroupName(new_kind)

                now = datetime.now(UTC).isoformat()
                db.execute(
                    """UPDATE tag_groups
                    SET name = ?, name_key = ?, kind = ?, category = ?, group_name = ?, description = ?, tags_json = ?, updated_at = ?
                    WHERE id = ? AND principal = ?""",
                    (
                        new_name,
                        new_key,
                        new_kind,
                        new_category,
                        new_group,
                        new_description,
                        json.dumps(new_tags),
                        now,
                        group_id,
                        principal,
                    ),
                )
        except sqlite3.IntegrityError as exc:
            raise DuplicateTagGroupName(new_kind) from exc

        return TagGroup(
            id=group_id,
            name=new_name,
            kind=new_kind,
            category=new_category,
            group=new_group,
            description=new_description,
            tags=new_tags,
            created_at=created_at,
            updated_at=now,
        )

    def delete(self, principal: str, group_id: str) -> None:
        with self.store.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            cursor = db.execute(
                "DELETE FROM tag_groups WHERE id = ? AND principal = ?",
                (group_id, principal),
            )
            if cursor.rowcount == 0:
                raise TagGroupNotFound("tag group not found")
