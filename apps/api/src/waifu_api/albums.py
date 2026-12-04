from __future__ import annotations

import sqlite3
import unicodedata
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Literal
from uuid import uuid4

from pydantic import BaseModel, Field, field_validator

from waifu_api.errors import ErrorCode

if TYPE_CHECKING:
    from waifu_api.store import JobFilter, JobRecord, JobStore


class AlbumNotFound(Exception):
    """An album, job or membership is unknown to this principal."""

    def __init__(
        self, message: str, code: ErrorCode = ErrorCode.ALBUM_NOT_FOUND
    ) -> None:
        self.code = code
        super().__init__(message)


class DuplicateAlbumName(Exception):
    """The principal already has an album with this name."""


class InvalidAlbumName(Exception):
    """An album name must contain 1–64 characters after trimming."""


def normalize_album_name(name: str) -> str:
    name = name.strip()
    if not 1 <= len(name) <= 64:
        raise InvalidAlbumName("album name must contain 1–64 characters")
    return name


def album_name_key(name: str) -> str:
    return unicodedata.normalize("NFC", name).casefold()


class AlbumName(BaseModel):
    name: str = Field(min_length=1, max_length=64)

    @field_validator("name", mode="before")
    @classmethod
    def trim_name(cls, value: object) -> object:
        return value.strip() if isinstance(value, str) else value


AlbumSort = Literal["created", "name", "updated"]

_ALBUM_ORDER: dict[str, str] = {
    "created": "created_at ASC, album_rowid ASC",
    "name": "name_key ASC, created_at ASC, album_rowid ASC",
    "updated": "updated_at DESC, created_at ASC, id ASC",
}


class AlbumCover(BaseModel):
    job_id: str
    image_index: int
    url: str
    thumbnail_url: str
    width: int | None
    height: int | None


class AlbumCoverChoice(BaseModel):
    job_id: str
    # Bounded so an index SQLite cannot store answers 422 instead of failing.
    image_index: int = Field(ge=0, le=2**31 - 1)


class Album(BaseModel):
    id: str
    name: str
    created_at: str
    item_count: int
    cover: AlbumCover | None
    updated_at: str


class ImageItem(BaseModel):
    job_id: str
    image_index: int
    url: str
    thumbnail_url: str
    width: int | None
    height: int | None
    favorite: bool


class AlbumItem(ImageItem):
    added_at: str


class FavoriteItem(ImageItem):
    favorited_at: str


class ImageFavorite(BaseModel):
    job_id: str
    image_index: int
    favorite: bool


class JobAlbum(BaseModel):
    album_id: str
    image_index: int


class AlbumStore:
    def __init__(self, path: Path, *, clear_stale_covers: bool = True) -> None:
        """Create or upgrade the album tables.

        `clear_stale_covers` is false for a database from a newer build, which the
        api starts on without changing it.
        """
        self.path = path
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            db.execute("""
                CREATE TABLE IF NOT EXISTS albums (
                    id TEXT PRIMARY KEY, principal TEXT NOT NULL,
                    name TEXT NOT NULL, created_at TEXT NOT NULL,
                    UNIQUE (principal, name)
                )
            """)
            db.execute("""
                CREATE TABLE IF NOT EXISTS album_items (
                    album_id TEXT NOT NULL, job_id TEXT NOT NULL,
                    image_index INTEGER NOT NULL, added_at TEXT NOT NULL,
                    PRIMARY KEY (album_id, job_id, image_index)
                )
            """)
            db.execute(
                "CREATE INDEX IF NOT EXISTS album_items_job ON album_items(job_id)"
            )
            columns = {row["name"] for row in db.execute("PRAGMA table_info(albums)")}
            if "name_key" not in columns:
                db.execute("ALTER TABLE albums ADD COLUMN name_key TEXT")
            # Schema version 3: a chosen cover; null means automatic.
            if "cover_job_id" not in columns:
                db.execute("ALTER TABLE albums ADD COLUMN cover_job_id TEXT")
            if "cover_image_index" not in columns:
                db.execute("ALTER TABLE albums ADD COLUMN cover_image_index INTEGER")
            # Also version 3: when an image was last added or removed.
            if "items_changed_at" not in columns:
                db.execute("ALTER TABLE albums ADD COLUMN items_changed_at TEXT")
            # A build without covers removes memberships without clearing them.
            if clear_stale_covers:
                db.execute("""
                    UPDATE albums SET cover_job_id = NULL, cover_image_index = NULL
                    WHERE cover_job_id IS NOT NULL AND NOT EXISTS (
                        SELECT 1 FROM album_items i WHERE i.album_id = albums.id
                        AND i.job_id = albums.cover_job_id
                        AND i.image_index = albums.cover_image_index
                    )
                """)
            rows = db.execute(
                "SELECT id, principal, name FROM albums ORDER BY created_at, id"
            ).fetchall()
            reserved = {(row["principal"], album_name_key(row["name"])) for row in rows}
            seen: set[tuple[str, str]] = set()
            for row in rows:
                name = row["name"]
                key = album_name_key(name)
                if (row["principal"], key) in seen:
                    number = 2
                    while True:
                        suffix = f" ({number})"
                        name = row["name"][: 64 - len(suffix)] + suffix
                        key = album_name_key(name)
                        if (row["principal"], key) not in reserved:
                            break
                        number += 1
                    reserved.add((row["principal"], key))
                seen.add((row["principal"], key))
                db.execute(
                    "UPDATE albums SET name = ?, name_key = ? WHERE id = ?",
                    (name, key, row["id"]),
                )
            db.execute("""
                CREATE UNIQUE INDEX IF NOT EXISTS albums_principal_name_key
                ON albums(principal, name_key)
            """)
            db.execute("DROP INDEX IF EXISTS albums_principal_name_nocase")

    @contextmanager
    def connection(self) -> Iterator[sqlite3.Connection]:
        db = sqlite3.connect(self.path)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA secure_delete = ON")
        try:
            with db:
                yield db
        finally:
            db.close()


# The cover is the chosen item while it is a member whose job is not trashed,
# otherwise the newest-added such item. updated_at is the later of when an image
# was last added or removed and the latest added_at of its memberships, which
# also dates additions a version 2 build made; created_at when neither exists.
_ALBUMS = """
WITH summary AS (
    SELECT a.id, a.name, a.name_key, a.created_at, a.rowid AS album_rowid,
        (SELECT COUNT(*) FROM album_items i JOIN jobs j ON j.id = i.job_id
            WHERE i.album_id = a.id AND j.trashed_at IS NULL) AS item_count,
        COALESCE(
            (SELECT MAX(changed) FROM (
                SELECT a.items_changed_at AS changed
                UNION ALL
                SELECT i.added_at FROM album_items i WHERE i.album_id = a.id
            )),
            a.created_at
        ) AS updated_at,
        COALESCE(
            (SELECT i.rowid FROM album_items i JOIN jobs j ON j.id = i.job_id
                WHERE i.album_id = a.id AND i.job_id = a.cover_job_id
                AND i.image_index = a.cover_image_index
                AND j.principal = a.principal AND j.trashed_at IS NULL),
            (SELECT i.rowid FROM album_items i JOIN jobs j ON j.id = i.job_id
                WHERE i.album_id = a.id
                AND j.principal = a.principal AND j.trashed_at IS NULL
                ORDER BY i.added_at DESC, i.rowid DESC LIMIT 1)
        ) AS cover_rowid
    FROM albums a WHERE a.principal = ? {album_filter}
)
SELECT s.id, s.name, s.name_key, s.created_at, s.album_rowid, s.item_count,
    s.updated_at, c.job_id AS cover_job_id, c.image_index AS cover_image_index,
    z.width AS cover_width, z.height AS cover_height
FROM summary s
LEFT JOIN album_items c ON c.rowid = s.cover_rowid
LEFT JOIN job_images z ON z.job_id = c.job_id AND z.image_index = c.image_index
ORDER BY {order}
"""


def _image_urls(job_id: str, index: int) -> dict[str, str]:
    return {
        "url": f"/jobs/{job_id}/images/{index}",
        "thumbnail_url": f"/jobs/{job_id}/images/{index}/thumbnail",
    }


def _album(row: sqlite3.Row) -> Album:
    cover = None
    if row["cover_job_id"] is not None:
        cover = AlbumCover(
            job_id=row["cover_job_id"],
            image_index=row["cover_image_index"],
            **_image_urls(row["cover_job_id"], row["cover_image_index"]),
            width=row["cover_width"],
            height=row["cover_height"],
        )
    return Album(
        id=row["id"],
        name=row["name"],
        created_at=row["created_at"],
        item_count=row["item_count"],
        cover=cover,
        updated_at=row["updated_at"],
    )


class AlbumService:
    def __init__(self, store: AlbumStore, jobs: JobStore) -> None:
        self.store = store
        self.jobs = jobs

    def list(self, principal: str, sort: AlbumSort = "created") -> list[Album]:
        with self.store.connection() as db:
            rows = db.execute(
                _ALBUMS.format(album_filter="", order=_ALBUM_ORDER[sort]),
                (principal,),
            ).fetchall()
        return [_album(row) for row in rows]

    def get(self, principal: str, album_id: str) -> Album:
        with self.store.connection() as db:
            row = db.execute(
                _ALBUMS.format(
                    album_filter="AND a.id = ?", order=_ALBUM_ORDER["created"]
                ),
                (principal, album_id),
            ).fetchone()
        if row is None:
            raise AlbumNotFound("album not found")
        return _album(row)

    def set_cover(
        self, principal: str, album_id: str, job_id: str, index: int
    ) -> Album:
        with self.store.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            album = db.execute(
                "SELECT 1 FROM albums WHERE id = ? AND principal = ?",
                (album_id, principal),
            ).fetchone()
            if album is None:
                raise AlbumNotFound("album not found")
            item = db.execute(
                """SELECT 1 FROM album_items i JOIN jobs j ON j.id = i.job_id
                WHERE i.album_id = ? AND i.job_id = ? AND i.image_index = ?
                AND j.principal = ? AND j.trashed_at IS NULL""",
                (album_id, job_id, index, principal),
            ).fetchone()
            if item is None:
                raise AlbumNotFound(
                    "album cover is not an item of this album",
                    ErrorCode.ALBUM_COVER_NOT_MEMBER,
                )
            db.execute(
                """UPDATE albums SET cover_job_id = ?, cover_image_index = ?
                WHERE id = ?""",
                (job_id, index, album_id),
            )
        return self.get(principal, album_id)

    def clear_cover(self, principal: str, album_id: str) -> Album:
        self.get(principal, album_id)
        with self.store.connection() as db:
            db.execute(
                """UPDATE albums SET cover_job_id = NULL, cover_image_index = NULL
                WHERE id = ? AND principal = ?""",
                (album_id, principal),
            )
        return self.get(principal, album_id)

    def save(self, principal: str, name: str, album_id: str | None = None) -> Album:
        name = normalize_album_name(name)
        if album_id is not None:
            self.get(principal, album_id)
        new_id = album_id or uuid4().hex
        try:
            with self.store.connection() as db:
                if album_id is None:
                    db.execute(
                        """INSERT INTO albums (id, principal, name, created_at, name_key)
                        VALUES (?, ?, ?, ?, ?)""",
                        (
                            new_id,
                            principal,
                            name,
                            datetime.now(UTC).isoformat(),
                            album_name_key(name),
                        ),
                    )
                else:
                    db.execute(
                        """UPDATE albums SET name = ?, name_key = ?
                        WHERE id = ? AND principal = ?""",
                        (name, album_name_key(name), album_id, principal),
                    )
        except sqlite3.IntegrityError as exc:
            raise DuplicateAlbumName("album name already exists") from exc
        return self.get(principal, new_id)

    def delete(self, principal: str, album_id: str) -> None:
        self.get(principal, album_id)
        with self.store.connection() as db:
            db.execute("DELETE FROM album_items WHERE album_id = ?", (album_id,))
            db.execute(
                "DELETE FROM albums WHERE id = ? AND principal = ?",
                (album_id, principal),
            )
            # Cards bound to the album are unbound in the same transaction, so none points at
            # an album that is gone. The table belongs to the character store.
            if db.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' "
                "AND name = 'character_cards'"
            ).fetchone():
                db.execute(
                    "UPDATE character_cards SET album_id = NULL "
                    "WHERE album_id = ? AND principal = ?",
                    (album_id, principal),
                )

    def items(
        self, principal: str, album_id: str, filters: JobFilter | None = None
    ) -> list[AlbumItem]:
        self.get(principal, album_id)
        with self.store.connection() as db:
            filter_clause, filter_parameters = (
                filters.clause(db, "j") if filters else ("", [])
            )
            rows = db.execute(
                """SELECT i.*, s.width, s.height, f.job_id IS NOT NULL AS favorite
                FROM album_items i
                JOIN jobs j ON j.id = i.job_id
                LEFT JOIN job_images s
                    ON s.job_id = i.job_id AND s.image_index = i.image_index
                LEFT JOIN favorites f ON f.principal = j.principal
                    AND f.job_id = i.job_id AND f.image_index = i.image_index
                WHERE i.album_id = ? AND j.principal = ? AND j.trashed_at IS NULL"""
                + filter_clause
                + " ORDER BY i.added_at DESC, i.rowid DESC",
                (album_id, principal, *filter_parameters),
            ).fetchall()
        return [
            AlbumItem(
                job_id=r["job_id"],
                image_index=r["image_index"],
                **_image_urls(r["job_id"], r["image_index"]),
                width=r["width"],
                height=r["height"],
                favorite=bool(r["favorite"]),
                added_at=r["added_at"],
            )
            for r in rows
        ]

    def favorites(
        self,
        principal: str,
        limit: int = 100,
        before: tuple[str, str, int] | None = None,
    ) -> list[FavoriteItem]:
        """List the caller's favorites whose jobs are not trashed, newest first.

        Ties are ordered by job id, then image index, both descending. `before` is
        a position (favorited time, job id, image index); the page holds the
        favorites after it in that order, whether or not a favorite is still there.
        """
        clause = ""
        parameters: list[object] = [principal]
        if before is not None:
            clause = " AND (f.created_at, f.job_id, f.image_index) < (?, ?, ?)"
            parameters.extend(before)
        with self.store.connection() as db:
            rows = db.execute(
                f"""SELECT f.job_id, f.image_index, f.created_at, s.width, s.height
                FROM favorites f
                JOIN jobs j ON j.id = f.job_id AND j.principal = f.principal
                LEFT JOIN job_images s
                    ON s.job_id = f.job_id AND s.image_index = f.image_index
                WHERE f.principal = ? AND j.trashed_at IS NULL{clause}
                ORDER BY f.created_at DESC, f.job_id DESC, f.image_index DESC
                LIMIT ?""",
                [*parameters, limit],
            ).fetchall()
        return [
            FavoriteItem(
                job_id=r["job_id"],
                image_index=r["image_index"],
                **_image_urls(r["job_id"], r["image_index"]),
                width=r["width"],
                height=r["height"],
                favorite=True,
                favorited_at=r["created_at"],
            )
            for r in rows
        ]

    def mark_favorite(self, principal: str, job_id: str, index: int) -> ImageFavorite:
        with self.store.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            job = self._favorite_job(db, principal, job_id, index)
            # A trashed job's image keeps an existing mark but takes no new one.
            if job["trashed_at"] is not None and (
                db.execute(
                    """SELECT 1 FROM favorites
                    WHERE principal = ? AND job_id = ? AND image_index = ?""",
                    (principal, job_id, index),
                ).fetchone()
                is None
            ):
                raise AlbumNotFound("job not found", ErrorCode.JOB_NOT_FOUND)
            db.execute(
                "INSERT OR IGNORE INTO favorites VALUES (?, ?, ?, ?)",
                (principal, job_id, index, datetime.now(UTC).isoformat()),
            )
        return ImageFavorite(job_id=job_id, image_index=index, favorite=True)

    def unmark_favorite(self, principal: str, job_id: str, index: int) -> ImageFavorite:
        with self.store.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            self._favorite_job(db, principal, job_id, index)
            db.execute(
                """DELETE FROM favorites
                WHERE principal = ? AND job_id = ? AND image_index = ?""",
                (principal, job_id, index),
            )
        return ImageFavorite(job_id=job_id, image_index=index, favorite=False)

    @staticmethod
    def _favorite_job(
        db: sqlite3.Connection, principal: str, job_id: str, index: int
    ) -> sqlite3.Row:
        job = db.execute(
            "SELECT image_count, trashed_at FROM jobs WHERE id = ? AND principal = ?",
            (job_id, principal),
        ).fetchone()
        if job is None:
            raise AlbumNotFound("job not found", ErrorCode.JOB_NOT_FOUND)
        if index < 0 or index >= job["image_count"]:
            raise AlbumNotFound("image not found", ErrorCode.IMAGE_NOT_FOUND)
        return job

    def _job(self, principal: str, job_id: str) -> JobRecord:
        job = self.jobs.get(job_id)
        if job is None or job.principal != principal:
            raise AlbumNotFound("job not found", ErrorCode.JOB_NOT_FOUND)
        return job

    def add(self, principal: str, album_id: str, job_id: str, index: int) -> None:
        with self.store.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            album = db.execute(
                "SELECT 1 FROM albums WHERE id = ? AND principal = ?",
                (album_id, principal),
            ).fetchone()
            if album is None:
                raise AlbumNotFound("album not found")
            job = db.execute(
                "SELECT image_count, trashed_at FROM jobs WHERE id = ? AND principal = ?",
                (job_id, principal),
            ).fetchone()
            if job is None:
                raise AlbumNotFound("job not found", ErrorCode.JOB_NOT_FOUND)
            if job["trashed_at"] is not None:
                raise AlbumNotFound("job not found", ErrorCode.JOB_NOT_FOUND)
            if index < 0 or index >= job["image_count"]:
                raise AlbumNotFound("image not found", ErrorCode.IMAGE_NOT_FOUND)
            now = datetime.now(UTC).isoformat()
            cursor = db.execute(
                "INSERT OR IGNORE INTO album_items VALUES (?, ?, ?, ?)",
                (album_id, job_id, index, now),
            )
            if cursor.rowcount:
                db.execute(
                    "UPDATE albums SET items_changed_at = ? WHERE id = ?",
                    (now, album_id),
                )

    def remove(self, principal: str, album_id: str, job_id: str, index: int) -> None:
        self.get(principal, album_id)
        with self.store.connection() as db:
            cursor = db.execute(
                "DELETE FROM album_items WHERE album_id = ? AND job_id = ? AND image_index = ?",
                (album_id, job_id, index),
            )
            if cursor.rowcount == 0:
                raise AlbumNotFound(
                    "album item not found", ErrorCode.ALBUM_ITEM_NOT_FOUND
                )
            db.execute(
                """UPDATE albums SET cover_job_id = NULL, cover_image_index = NULL
                WHERE id = ? AND cover_job_id = ? AND cover_image_index = ?""",
                (album_id, job_id, index),
            )
            db.execute(
                "UPDATE albums SET items_changed_at = ? WHERE id = ?",
                (datetime.now(UTC).isoformat(), album_id),
            )

    def memberships(self, principal: str, job_id: str) -> list[JobAlbum]:
        self._job(principal, job_id)
        with self.store.connection() as db:
            rows = db.execute(
                """SELECT i.album_id, i.image_index FROM album_items i
                JOIN albums a ON a.id = i.album_id
                WHERE i.job_id = ? AND a.principal = ?
                ORDER BY i.album_id, i.image_index""",
                (job_id, principal),
            ).fetchall()
        return [JobAlbum(**dict(row)) for row in rows]
