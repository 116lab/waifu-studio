from __future__ import annotations

import json
import logging
import os
import re
import sqlite3
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal, Protocol

from waifu_api.albums import AlbumStore
from waifu_api.characters import CharacterStore
from waifu_api.images import ImageStore
from waifu_api.tag_groups import TagGroupStore

JobState = Literal["queued", "running", "succeeded", "failed", "lost"]

SCHEMA_VERSION = 5
"""The PRAGMA user_version this code upgrades the api database to.

Version 3 adds the albums' nullable cover columns, which `AlbumStore` creates;
version 4 adds the `favorites` table; version 5 adds the jobs' nullable `album_ids`
column.
"""


class SchemaBackupFailed(Exception):
    """The pre-upgrade copy of the database could not be written."""


def _utc_timestamp() -> str:
    return datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")


def _sync_directory(directory: Path) -> None:
    try:
        descriptor = os.open(directory, os.O_RDONLY)
    except OSError:
        return
    try:
        os.fsync(descriptor)
    except OSError:
        pass
    finally:
        os.close(descriptor)


_BACKFILL_BATCH_ROWS = 500
"""Image size rows the upgrade writes per transaction."""

_SIZE_QUERY_IDS = 500
"""Job ids per image size query, below SQLite's oldest variable limit of 999."""


JobKind = Literal["create", "retouch", "extend", "detail"]
JobRatingFilter = Literal["safe", "sensitive", "unrestricted", "none"]

# The settings strings a keyword searches besides the prompts: style and negative
# tags, tag group names and tags, and character names, tags and typed extra text,
# including the style groups attached to a character. Ids, kinds and the rating
# are left out.
# `{s}` is the settings column.
_KEYWORD_VALUES = """
    SELECT value AS v FROM json_each({s}, '$.style_tags')
    UNION ALL SELECT value FROM json_each({s}, '$.negative_tags')
    UNION ALL SELECT json_extract({s}, '$.character.name')
    UNION ALL SELECT json_extract(g.value, '$.name') FROM json_each({s}, '$.tag_groups') g
    UNION ALL SELECT t.value FROM json_each({s}, '$.tag_groups') g,
        json_each(g.value, '$.tags') t
    UNION ALL SELECT json_extract(c.value, '$.name') FROM json_each({s}, '$.characters') c
    UNION ALL SELECT json_extract(c.value, '$.tags') FROM json_each({s}, '$.characters') c
    UNION ALL SELECT json_extract(c.value, '$.extra') FROM json_each({s}, '$.characters') c
    UNION ALL SELECT json_extract(g.value, '$.name') FROM json_each({s}, '$.characters') c,
        json_each(c.value, '$.tag_groups') g
    UNION ALL SELECT t.value FROM json_each({s}, '$.characters') c,
        json_each(c.value, '$.tag_groups') g, json_each(g.value, '$.tags') t
"""


def _casefold(value: object) -> str | None:
    return value.casefold() if isinstance(value, str) else None


def _recorded(alias: str, field: str) -> str:
    """A prompt field from settings, or from inputs for a job without settings."""
    return (
        f"CASE WHEN {alias}.settings IS NULL "
        f"THEN json_extract({alias}.inputs, '$.{field}') "
        f"ELSE json_extract({alias}.settings, '$.{field}') END"
    )


def _contains(expression: str) -> str:
    return f"instr(waifu_casefold({expression}), ?) > 0"


@dataclass(frozen=True)
class JobFilter:
    """Gallery search conditions, all ANDed; None leaves a condition out.

    Text conditions are case-insensitive substrings matched literally. The
    created bounds are UTC timestamps in the stored `isoformat` form, the lower
    one inclusive and the upper one exclusive.
    """

    q: str | None = None
    prompt: str | None = None
    negative_prompt: str | None = None
    preset: str | None = None
    created_from: str | None = None
    created_to: str | None = None
    kind: JobKind | None = None
    rating: JobRatingFilter | None = None

    def clause(
        self, connection: sqlite3.Connection, alias: str
    ) -> tuple[str, list[Any]]:
        """Conditions on jobs row `alias`, each starting with AND, and their values."""
        if any(
            text is not None for text in (self.q, self.prompt, self.negative_prompt)
        ):
            connection.create_function(
                "waifu_casefold", 1, _casefold, deterministic=True
            )
        conditions: list[str] = []
        parameters: list[Any] = []
        if self.q is not None:
            needle = self.q.casefold()
            values = _KEYWORD_VALUES.format(s=f"{alias}.settings")
            conditions.append(
                f"({_contains(_recorded(alias, 'prompt'))}"
                f" OR {_contains(_recorded(alias, 'negative_prompt'))}"
                f" OR EXISTS (SELECT 1 FROM ({values}) WHERE {_contains('v')}))"
            )
            parameters.extend([needle, needle, needle])
        for field in ("prompt", "negative_prompt"):
            value = getattr(self, field)
            if value is not None:
                conditions.append(_contains(_recorded(alias, field)))
                parameters.append(value.casefold())
        if self.preset is not None:
            conditions.append(f"{alias}.preset = ?")
            parameters.append(self.preset)
        if self.created_from is not None:
            conditions.append(f"{alias}.created_at >= ?")
            parameters.append(self.created_from)
        if self.created_to is not None:
            conditions.append(f"{alias}.created_at < ?")
            parameters.append(self.created_to)
        if self.kind == "extend":
            # Only jobs that recorded the Extend origin; earlier ones stay retouch.
            conditions.append(
                f"json_extract({alias}.settings, '$.source_origin') = 'extend'"
            )
        elif self.kind is not None:
            # An absent mode means create, as the settings schema defaults it: the
            # web's Create sends none, even for img2img, and every retouch job has
            # recorded its mode since retouch existed. No settings is create too.
            conditions.append(
                f"COALESCE(json_extract({alias}.settings, '$.mode'), 'create') = ?"
            )
            parameters.append(self.kind)
        if self.rating == "none":
            conditions.append(f"json_extract({alias}.settings, '$.rating') IS NULL")
        elif self.rating is not None:
            conditions.append(f"json_extract({alias}.settings, '$.rating') = ?")
            parameters.append(self.rating)
        return "".join(f" AND {condition}" for condition in conditions), parameters


# A job's image indexes that are in at least one of its principal's albums, as a
# JSON array; another principal's albums and out-of-range indexes do not count.
_FILED_INDEXES = """SELECT json_group_array(DISTINCT i.image_index)
    FROM album_items i JOIN albums a ON a.id = i.album_id
    WHERE i.job_id = {job}.id AND a.principal = {job}.principal
    AND i.image_index >= 0 AND i.image_index < {job}.image_count"""


class CursorNotFound(Exception):
    """The cursor does not identify a job owned by the caller."""


class DuplicateIdempotencyKey(Exception):
    """A principal already has a job with the requested idempotency key."""


@dataclass(frozen=True)
class ImageSize:
    index: int
    width: int
    height: int


@dataclass(frozen=True)
class JobRecord:
    id: str
    principal: str
    workflow: str
    contract_version: int
    inputs: dict[str, Any]
    idempotency_key: str | None
    request_hash: str
    backend_ref: str | None
    state: JobState
    outputs: dict[str, Any] | None
    error: str | None
    created_at: str
    updated_at: str
    image_count: int = 0
    preset: str | None = None
    trashed_at: str | None = None
    settings: dict[str, Any] | None = None
    image_sizes: tuple[ImageSize, ...] = ()
    favorite_indexes: frozenset[int] = frozenset()
    unfiled_indexes: tuple[int, ...] | None = None
    # The albums the job's images are filed to when it succeeds, and once it has, the ones
    # they were filed to: a target deleted before then is dropped.
    album_ids: tuple[str, ...] = ()


class JobStore(Protocol):
    albums: AlbumStore
    characters: CharacterStore
    tag_groups: TagGroupStore

    def create(self, record: JobRecord) -> JobRecord: ...

    def get(self, id: str) -> JobRecord | None: ...

    def delete(self, id: str) -> bool: ...

    def list(
        self,
        principal: str,
        limit: int = 100,
        before: str | None = None,
        *,
        trashed: bool = False,
        filters: JobFilter | None = None,
        unfiled: bool = False,
        active: bool = False,
    ) -> list[JobRecord]: ...

    def find_by_idempotency_key(self, principal: str, key: str) -> JobRecord | None: ...

    def update(self, id: str, **fields: Any) -> JobRecord | None:
        """Return None for missing jobs or state updates that lose to a terminal job."""
        ...

    def open_jobs(self) -> list[JobRecord]: ...

    def trash_count(self, principal: str) -> int: ...

    def trashed_ids(self, principal: str) -> list[str]: ...

    def existing_ids(self, ids: Sequence[str]) -> set[str]: ...

    def expired_trash(self, cutoff: str, limit: int = 50) -> list[JobRecord]: ...


class SqliteJobStore:
    _FIELDS = (
        "id",
        "principal",
        "workflow",
        "contract_version",
        "inputs",
        "idempotency_key",
        "request_hash",
        "backend_ref",
        "state",
        "outputs",
        "error",
        "created_at",
        "updated_at",
        "image_count",
        "preset",
        "trashed_at",
        "settings",
        "album_ids",
    )
    _UPDATABLE_FIELDS = (set(_FIELDS) - {"id", "updated_at"}) | {"image_sizes"}

    def __init__(self, path: Path, images: ImageStore | None = None) -> None:
        """Open the api database and upgrade it to `SCHEMA_VERSION`.

        `images` is where the upgrade to version 2 reads existing images' sizes;
        without it that upgrade records no sizes for images that already exist.
        """
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._connection() as connection:
            version = connection.execute("PRAGMA user_version").fetchone()[0]
            holds_data = (
                connection.execute("SELECT 1 FROM sqlite_master LIMIT 1").fetchone()
                is not None
            )
        self._acts_on_backup_record = version <= SCHEMA_VERSION
        if version > SCHEMA_VERSION:
            logging.getLogger(__name__).warning(
                "Database %s has schema version %d, newer than %d; "
                "starting without changing it",
                self.path,
                version,
                SCHEMA_VERSION,
            )
        elif version < SCHEMA_VERSION and holds_data:
            self._write_upgrade_backup()
        self.albums = AlbumStore(
            self.path, clear_stale_covers=version <= SCHEMA_VERSION
        )
        self.characters = CharacterStore(self.path)
        self.tag_groups = TagGroupStore(self.path)
        self._clear_stale_card_bindings(clear_stale=version <= SCHEMA_VERSION)
        self._upgrade_jobs()
        self._upgrade_job_images()
        self._upgrade_favorites(clear_stale=version <= SCHEMA_VERSION)
        if version < 2 and images is not None:
            self._backfill_image_sizes(images)
        with self._connection() as connection:
            connection.execute(
                "CREATE TABLE IF NOT EXISTS upgrade_backups_pending ("
                "id INTEGER PRIMARY KEY CHECK (id = 1))"
            )
        if version < SCHEMA_VERSION:
            with self._connection() as connection:
                connection.execute("BEGIN IMMEDIATE")
                if holds_data:
                    connection.execute(
                        "INSERT OR IGNORE INTO upgrade_backups_pending (id) VALUES (1)"
                    )
                connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")

    def _write_upgrade_backup(self) -> None:
        """Copy the database to its backup name, which only a complete copy gets.

        VACUUM INTO writes a temporary name first; the copy is synced and renamed
        to the backup name only after it succeeds.
        """
        stamp = _utc_timestamp()
        backup = self.path.with_name(f"{self.path.name}.pre-v{SCHEMA_VERSION}-{stamp}")
        partial = self.path.with_name(
            f"{self.path.name}.partial-pre-v{SCHEMA_VERSION}-{stamp}"
        )
        partial_files = (partial, Path(f"{partial}-journal"))
        created: tuple[Path, ...] = ()
        try:
            for path in (backup, *partial_files):
                if os.path.lexists(path):
                    raise FileExistsError(f"{path} already exists")
            created = partial_files
            with self._connection() as connection:
                connection.execute("VACUUM INTO ?", (str(partial),))
            with open(partial, "rb") as copy:
                os.fsync(copy.fileno())
            os.replace(partial, backup)
            _sync_directory(self.path.parent)
        except (sqlite3.Error, OSError) as exc:
            for path in created:
                path.unlink(missing_ok=True)
            raise SchemaBackupFailed(
                f"cannot write backup {backup} before upgrading {self.path} "
                f"to schema version {SCHEMA_VERSION}: {exc}"
            ) from exc

    def remove_upgrade_backups(self) -> None:
        """Remove this database's backups and unfinished copies after a successful start.

        Backups are removed only while the database records that an upgrade of a
        database holding data left them pending, and only by a start at or below this
        code's version; the record is cleared once every backup is removed. A newer
        build's restore point survives a revert, and a backup that may be the only copy
        left survives any number of starts on a missing or empty database.
        Only backups for versions up to this code's version are removed.
        """
        if not self._acts_on_backup_record:
            return
        with self._connection() as connection:
            pending = connection.execute(
                "SELECT 1 FROM upgrade_backups_pending"
            ).fetchone()
        if pending is None:
            return
        pattern = re.compile(
            re.escape(self.path.name)
            + r"\.(?:partial-)?pre-v(\d+)-\d{8}T\d{6}Z(-journal)?"
        )
        logger = logging.getLogger(__name__)
        try:
            entries = list(os.scandir(self.path.parent))
        except OSError:
            logger.warning("Cannot list %s for backup removal", self.path.parent)
            return
        removed_all = True
        for entry in entries:
            match = pattern.fullmatch(entry.name)
            if match is None or int(match[1]) > SCHEMA_VERSION:
                continue
            try:
                if entry.is_file(follow_symlinks=False):
                    os.unlink(entry.path)
            except OSError:
                removed_all = False
                logger.warning(
                    "Cannot remove database backup %s", entry.path, exc_info=True
                )
        if removed_all:
            with self._connection() as connection:
                connection.execute("DELETE FROM upgrade_backups_pending")

    def _upgrade_jobs(self) -> None:
        with self._connection() as connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY,
                    principal TEXT NOT NULL,
                    workflow TEXT NOT NULL,
                    contract_version INTEGER NOT NULL,
                    inputs TEXT NOT NULL,
                    idempotency_key TEXT,
                    request_hash TEXT NOT NULL,
                    backend_ref TEXT,
                    state TEXT NOT NULL CHECK (
                        state IN ('queued', 'running', 'succeeded', 'failed', 'lost')
                    ),
                    outputs TEXT,
                    error TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    image_count INTEGER NOT NULL DEFAULT 0,
                    preset TEXT,
                    trashed_at TEXT,
                    settings TEXT,
                    album_ids TEXT
                )
                """
            )
            columns = {
                row["name"]
                for row in connection.execute("PRAGMA table_info(jobs)").fetchall()
            }
            if "image_count" not in columns:
                connection.execute(
                    "ALTER TABLE jobs ADD COLUMN image_count INTEGER NOT NULL DEFAULT 0"
                )
            if "preset" not in columns:
                connection.execute("ALTER TABLE jobs ADD COLUMN preset TEXT")
            if "trashed_at" not in columns:
                connection.execute("ALTER TABLE jobs ADD COLUMN trashed_at TEXT")
            if "settings" not in columns:
                connection.execute("ALTER TABLE jobs ADD COLUMN settings TEXT")
            # Schema version 5: the albums a job's images are filed to when it succeeds.
            if "album_ids" not in columns:
                connection.execute("ALTER TABLE jobs ADD COLUMN album_ids TEXT")
            connection.execute(
                """
                CREATE UNIQUE INDEX IF NOT EXISTS jobs_principal_idempotency_key
                ON jobs (principal, idempotency_key)
                WHERE idempotency_key IS NOT NULL
                """
            )
            connection.execute(
                """
                CREATE INDEX IF NOT EXISTS jobs_principal_created_at
                ON jobs (principal, created_at DESC)
                """
            )

    def _upgrade_job_images(self) -> None:
        with self._connection() as connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS job_images (
                    job_id TEXT NOT NULL,
                    image_index INTEGER NOT NULL,
                    width INTEGER NOT NULL,
                    height INTEGER NOT NULL,
                    PRIMARY KEY (job_id, image_index)
                )
                """
            )

    def _clear_stale_card_bindings(self, *, clear_stale: bool) -> None:
        """Unbind cards whose album is not an album of their principal.

        A build that did not unbind cards when an album was deleted, or a rollback to one,
        leaves such bindings; `clear_stale` is false for a newer database, which is not
        changed.
        """
        if not clear_stale:
            return
        with self._connection() as connection:
            connection.execute(
                "UPDATE character_cards SET album_id = NULL "
                "WHERE album_id IS NOT NULL AND NOT EXISTS ("
                "SELECT 1 FROM albums WHERE albums.id = character_cards.album_id "
                "AND albums.principal = character_cards.principal)"
            )

    def _upgrade_favorites(self, *, clear_stale: bool) -> None:
        """Create the favorites table; `clear_stale` is false for a newer database."""
        with self._connection() as connection:
            connection.execute(
                """
                CREATE TABLE IF NOT EXISTS favorites (
                    principal TEXT NOT NULL,
                    job_id TEXT NOT NULL,
                    image_index INTEGER NOT NULL,
                    created_at TEXT NOT NULL,
                    PRIMARY KEY (principal, job_id, image_index)
                )
                """
            )
            # Job deletes and purges remove a job's favorites by job id.
            connection.execute(
                "CREATE INDEX IF NOT EXISTS favorites_job ON favorites(job_id)"
            )
            # A build without favorites deletes jobs without removing them.
            if clear_stale:
                connection.execute(
                    "DELETE FROM favorites WHERE NOT EXISTS "
                    "(SELECT 1 FROM jobs WHERE jobs.id = favorites.job_id)"
                )

    def _backfill_image_sizes(self, images: ImageStore) -> None:
        """Record the sizes of existing images that have none, as far as they can be read.

        Sizes are best effort: a missing or unreadable image keeps no size, the pass
        logs at most one warning, and nothing here stops startup. Rows are written in
        batches so a large library holds no long transaction, and only jobs without
        any size rows are read, so a repeated pass changes nothing.
        """
        unreadable = 0
        try:
            with self._connection() as connection:
                jobs = connection.execute(
                    """
                    SELECT id, image_count FROM jobs
                    WHERE image_count > 0 AND NOT EXISTS (
                        SELECT 1 FROM job_images WHERE job_images.job_id = jobs.id
                    )
                    ORDER BY rowid
                    """
                ).fetchall()
            batch: list[tuple[str, int, int, int]] = []
            for job in jobs:
                for index in range(job["image_count"]):
                    size = images.size(job["id"], index)
                    if size is None:
                        unreadable += 1
                    else:
                        batch.append((job["id"], index, *size))
                if len(batch) >= _BACKFILL_BATCH_ROWS:
                    self._insert_image_sizes(batch)
                    batch = []
            if batch:
                self._insert_image_sizes(batch)
        except Exception:
            logging.getLogger(__name__).warning(
                "Recording existing image sizes stopped early; "
                "%d images found unreadable before that have no size",
                unreadable,
                exc_info=True,
            )
            return
        if unreadable:
            logging.getLogger(__name__).warning(
                "%d existing images are missing or unreadable and have no size",
                unreadable,
            )

    def _insert_image_sizes(self, rows: list[tuple[str, int, int, int]]) -> None:
        with self._connection() as connection:
            connection.executemany(
                "INSERT OR IGNORE INTO job_images (job_id, image_index, width, height) "
                "VALUES (?, ?, ?, ?)",
                rows,
            )

    @contextmanager
    def _connection(self) -> Iterator[sqlite3.Connection]:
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

    def create(self, record: JobRecord) -> JobRecord:
        values = [getattr(record, field) for field in self._FIELDS]
        values[self._FIELDS.index("inputs")] = json.dumps(
            record.inputs, sort_keys=True, separators=(",", ":")
        )
        if record.outputs is not None:
            values[self._FIELDS.index("outputs")] = json.dumps(
                record.outputs, sort_keys=True, separators=(",", ":")
            )
        if record.settings is not None:
            values[self._FIELDS.index("settings")] = json.dumps(
                record.settings, sort_keys=True, separators=(",", ":")
            )
        values[self._FIELDS.index("album_ids")] = self._db_value(
            "album_ids", record.album_ids
        )

        try:
            with self._connection() as connection:
                connection.execute(
                    f"INSERT INTO jobs ({', '.join(self._FIELDS)}) "
                    f"VALUES ({', '.join('?' for _ in self._FIELDS)})",
                    values,
                )
        except sqlite3.IntegrityError as exc:
            if str(exc) == (
                "UNIQUE constraint failed: jobs.principal, jobs.idempotency_key"
            ):
                raise DuplicateIdempotencyKey(str(exc)) from exc
            raise
        return record

    def get(self, id: str) -> JobRecord | None:
        with self._connection() as connection:
            row = connection.execute(
                "SELECT * FROM jobs WHERE id = ?", (id,)
            ).fetchone()
            records = self._records(connection, [row] if row is not None else [])
        return records[0] if records else None

    def delete(self, id: str) -> bool:
        with self._connection() as connection:
            connection.execute(
                "UPDATE albums SET items_changed_at = ? WHERE id IN "
                "(SELECT album_id FROM album_items WHERE job_id = ?)",
                (datetime.now(UTC).isoformat(), id),
            )
            connection.execute("DELETE FROM album_items WHERE job_id = ?", (id,))
            connection.execute(
                "UPDATE albums SET cover_job_id = NULL, cover_image_index = NULL "
                "WHERE cover_job_id = ?",
                (id,),
            )
            connection.execute("DELETE FROM job_images WHERE job_id = ?", (id,))
            connection.execute("DELETE FROM favorites WHERE job_id = ?", (id,))
            cursor = connection.execute("DELETE FROM jobs WHERE id = ?", (id,))
        return cursor.rowcount > 0

    def list(
        self,
        principal: str,
        limit: int = 100,
        before: str | None = None,
        *,
        trashed: bool = False,
        filters: JobFilter | None = None,
        unfiled: bool = False,
        active: bool = False,
    ) -> list[JobRecord]:
        """List a principal's live or trashed jobs newest first.

        The cursor must be in the same view but need not match `filters`, so a page
        can continue after a job the filters no longer select. `unfiled` keeps live
        jobs with an image in none of the principal's albums and records which.
        `active` keeps live jobs still queued or running, as the stored state says.
        """
        if limit < 0:
            raise ValueError("limit must be non-negative")
        if unfiled and trashed:
            raise ValueError("unfiled lists only live jobs")
        if active and trashed:
            raise ValueError("active lists only live jobs")
        with self._connection() as connection:
            filter_clause, filter_parameters = (
                filters.clause(connection, "jobs") if filters else ("", [])
            )
            trashed_clause = (
                " AND trashed_at IS NOT NULL" if trashed else " AND trashed_at IS NULL"
            )
            position = "trashed_at" if trashed else "created_at"
            clause = ""
            parameters: list[Any] = [principal]
            if before is not None:
                cursor = connection.execute(
                    f"SELECT {position}, rowid FROM jobs WHERE principal = ? AND id = ?"
                    + trashed_clause,
                    (principal, before),
                ).fetchone()
                if cursor is None:
                    raise CursorNotFound(before)
                clause = f" AND ({position} < ? OR ({position} = ? AND rowid < ?))"
                parameters.extend([cursor[position], cursor[position], cursor["rowid"]])
            parameters.extend(filter_parameters)
            parameters.append(limit)
            ordering = "trashed_at DESC" if trashed else "created_at DESC"
            # Filed indexes are read in the same statement as the rows, so the
            # condition and the reported indexes agree.
            filed = _FILED_INDEXES.format(job="jobs")
            rows = connection.execute(
                (f"SELECT *, ({filed}) AS filed_indexes" if unfiled else "SELECT *")
                + " FROM jobs WHERE principal = ?"
                + trashed_clause
                + clause
                + filter_clause
                + (" AND state IN ('queued', 'running')" if active else "")
                + (
                    f" AND image_count > (SELECT COUNT(*) FROM json_each(({filed})))"
                    if unfiled
                    else ""
                )
                + f" ORDER BY {ordering}, rowid DESC LIMIT ?",
                parameters,
            ).fetchall()
            records = self._records(connection, rows)
            if not unfiled:
                return records
            unfiled_records = []
            for record, row in zip(records, rows, strict=True):
                filed_indexes = set(json.loads(row["filed_indexes"]))
                unfiled_indexes = tuple(
                    index
                    for index in range(record.image_count)
                    if index not in filed_indexes
                )
                unfiled_records.append(replace(record, unfiled_indexes=unfiled_indexes))
            return unfiled_records

    def trash_count(self, principal: str) -> int:
        with self._connection() as connection:
            row = connection.execute(
                "SELECT COUNT(*) AS count FROM jobs WHERE principal = ? AND trashed_at IS NOT NULL",
                (principal,),
            ).fetchone()
        return row["count"]

    def existing_ids(self, ids: Sequence[str]) -> set[str]:
        """The ids among `ids` that have a job record, in any state and of any principal."""
        found: set[str] = set()
        with self._connection() as connection:
            for start in range(0, len(ids), 500):
                part = list(ids[start : start + 500])
                rows = connection.execute(
                    f"SELECT id FROM jobs WHERE id IN ({', '.join('?' * len(part))})",
                    part,
                ).fetchall()
                found.update(row["id"] for row in rows)
        return found

    def trashed_ids(self, principal: str) -> list[str]:
        with self._connection() as connection:
            rows = connection.execute(
                "SELECT id FROM jobs WHERE principal = ? AND trashed_at IS NOT NULL "
                "ORDER BY trashed_at DESC, rowid DESC",
                (principal,),
            ).fetchall()
        return [row["id"] for row in rows]

    def expired_trash(self, cutoff: str, limit: int = 50) -> list[JobRecord]:
        with self._connection() as connection:
            rows = connection.execute(
                """SELECT * FROM jobs
                WHERE trashed_at IS NOT NULL AND trashed_at < ?
                ORDER BY trashed_at ASC, rowid ASC LIMIT ?""",
                (cutoff, limit),
            ).fetchall()
            return self._records(connection, rows)

    def find_by_idempotency_key(self, principal: str, key: str) -> JobRecord | None:
        with self._connection() as connection:
            row = connection.execute(
                """
                SELECT * FROM jobs
                WHERE principal = ? AND idempotency_key = ?
                """,
                (principal, key),
            ).fetchone()
            records = self._records(connection, [row] if row is not None else [])
        return records[0] if records else None

    def update(self, id: str, **fields: Any) -> JobRecord | None:
        invalid_fields = fields.keys() - self._UPDATABLE_FIELDS
        if invalid_fields:
            names = ", ".join(sorted(invalid_fields))
            raise ValueError(f"cannot update job field(s): {names}")

        with self._connection() as connection:
            row = connection.execute(
                "SELECT * FROM jobs WHERE id = ?", (id,)
            ).fetchone()
            if row is None:
                return None

            current = self._record_from_row(row)
            updates = dict(fields)
            image_sizes = updates.pop("image_sizes", None)
            updates["updated_at"] = self._next_updated_at(current.updated_at)
            assignments = ", ".join(f"{field} = ?" for field in updates)
            values = [self._db_value(field, value) for field, value in updates.items()]
            condition = (
                " AND state IN ('queued', 'running')" if "state" in fields else ""
            )
            cursor = connection.execute(
                f"UPDATE jobs SET {assignments} WHERE id = ?" + condition, [*values, id]
            )
            if cursor.rowcount == 0:
                return None
            if image_sizes is not None:
                connection.execute("DELETE FROM job_images WHERE job_id = ?", (id,))
                connection.executemany(
                    "INSERT INTO job_images (job_id, image_index, width, height) "
                    "VALUES (?, ?, ?, ?)",
                    [(id, size.index, size.width, size.height) for size in image_sizes],
                )
            if fields.get("state") == "succeeded":
                self._file_into_albums(connection, id)
            updated_row = connection.execute(
                "SELECT * FROM jobs WHERE id = ?", (id,)
            ).fetchone()
            return self._records(connection, [updated_row])[0]

    @staticmethod
    def _file_into_albums(connection: sqlite3.Connection, id: str) -> None:
        """File every image of a job that has just succeeded into its target albums.

        Runs inside the transaction that records the success, which only one writer wins, so
        a job is filed once however many reads or restarts follow. A target album that no
        longer exists, or is not the job owner's, is skipped, and the job's `album_ids` then
        holds the albums it was filed to.
        """
        row = connection.execute(
            "SELECT principal, image_count, album_ids FROM jobs WHERE id = ?", (id,)
        ).fetchone()
        targets: list[str] = json.loads(row["album_ids"] or "[]")
        if not targets:
            return
        existing = {
            found["id"]
            for found in connection.execute(
                "SELECT id FROM albums WHERE principal = ? AND id IN "
                f"({', '.join('?' for _ in targets)})",
                [row["principal"], *targets],
            )
        }
        filed = [album_id for album_id in targets if album_id in existing]
        now = datetime.now(UTC).isoformat()
        for album_id in filed:
            added = connection.executemany(
                "INSERT OR IGNORE INTO album_items VALUES (?, ?, ?, ?)",
                [(album_id, id, index, now) for index in range(row["image_count"])],
            ).rowcount
            if added > 0:
                connection.execute(
                    "UPDATE albums SET items_changed_at = ? WHERE id = ?",
                    (now, album_id),
                )
        connection.execute(
            "UPDATE jobs SET album_ids = ? WHERE id = ?",
            (SqliteJobStore._db_value("album_ids", filed), id),
        )

    def open_jobs(self) -> list[JobRecord]:
        with self._connection() as connection:
            rows = connection.execute(
                """
                SELECT * FROM jobs
                WHERE state IN ('queued', 'running')
                ORDER BY created_at ASC, rowid ASC
                """
            ).fetchall()
            return self._records(connection, rows)

    @classmethod
    def _records(
        cls, connection: sqlite3.Connection, rows: list[sqlite3.Row]
    ) -> list[JobRecord]:
        records = [cls._record_from_row(row) for row in rows]
        if not records:
            return records
        sizes: dict[str, list[ImageSize]] = {}
        favorites: dict[str, set[int]] = {}
        for start in range(0, len(records), _SIZE_QUERY_IDS):
            ids = [record.id for record in records[start : start + _SIZE_QUERY_IDS]]
            placeholders = ", ".join("?" for _ in ids)
            for row in connection.execute(
                "SELECT job_id, image_index, width, height FROM job_images "
                f"WHERE job_id IN ({placeholders}) "
                "ORDER BY job_id, image_index",
                ids,
            ):
                sizes.setdefault(row["job_id"], []).append(
                    ImageSize(row["image_index"], row["width"], row["height"])
                )
            # Only the job's owner can mark its images, so these are the owner's.
            for row in connection.execute(
                "SELECT f.job_id, f.image_index FROM favorites f "
                "JOIN jobs j ON j.id = f.job_id AND j.principal = f.principal "
                f"WHERE f.job_id IN ({placeholders})",
                ids,
            ):
                favorites.setdefault(row["job_id"], set()).add(row["image_index"])
        return [
            replace(
                record,
                image_sizes=tuple(sizes.get(record.id, ())),
                favorite_indexes=frozenset(favorites.get(record.id, ())),
            )
            if record.id in sizes or record.id in favorites
            else record
            for record in records
        ]

    @staticmethod
    def _db_value(field: str, value: Any) -> Any:
        if field in {"inputs", "outputs", "settings"} and value is not None:
            return json.dumps(value, sort_keys=True, separators=(",", ":"))
        if field == "album_ids":
            return json.dumps(list(value)) if value else None
        return value

    @staticmethod
    def _record_from_row(row: sqlite3.Row) -> JobRecord:
        return JobRecord(
            id=row["id"],
            principal=row["principal"],
            workflow=row["workflow"],
            contract_version=row["contract_version"],
            inputs=json.loads(row["inputs"]),
            idempotency_key=row["idempotency_key"],
            request_hash=row["request_hash"],
            backend_ref=row["backend_ref"],
            state=row["state"],
            outputs=json.loads(row["outputs"]) if row["outputs"] is not None else None,
            error=row["error"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            image_count=row["image_count"],
            preset=row["preset"],
            trashed_at=row["trashed_at"],
            settings=json.loads(row["settings"])
            if row["settings"] is not None
            else None,
            album_ids=tuple(json.loads(row["album_ids"] or "[]")),
        )

    @staticmethod
    def _next_updated_at(current: str) -> str:
        now = datetime.now(UTC)
        previous = datetime.fromisoformat(current)
        if previous.tzinfo is None:
            previous = previous.replace(tzinfo=UTC)
        if now <= previous:
            now = previous + timedelta(microseconds=1)
        return now.isoformat()
