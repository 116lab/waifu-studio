import logging
import re
import shutil
import sqlite3
import subprocess
import sys
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from waifu_api import store as store_module
from waifu_api.app import create_app
from waifu_api.characters import CharacterService
from waifu_api.comfyui import ComfyUIBackend
from waifu_api.images import ImageStore
from waifu_api.jobs import JobService
from waifu_api.store import (
    SCHEMA_VERSION,
    DuplicateIdempotencyKey,
    ImageSize,
    JobRecord,
    JobState,
    SchemaBackupFailed,
    SqliteJobStore,
)
from waifu_api.workflows import load_registry


def _record(
    *,
    principal: str,
    workflow: str,
    contract_version: int,
    idempotency_key: str | None,
    created_at: str,
    state: JobState = "queued",
    settings: dict | None = None,
) -> JobRecord:
    return JobRecord(
        id=uuid4().hex,
        principal=principal,
        workflow=workflow,
        contract_version=contract_version,
        inputs={"prompt": f"prompt for {principal}", "steps": contract_version},
        idempotency_key=idempotency_key,
        request_hash=f"hash-{principal}-{workflow}",
        backend_ref=f"cf-{contract_version}",
        state=state,
        outputs={"images": [{"filename": f"{principal}.png"}]},
        error="stored error" if state == "failed" else None,
        created_at=created_at,
        updated_at=created_at,
        settings=settings,
    )


def test_job_survives_api_restart(tmp_path) -> None:
    database = tmp_path / "nested" / "api.sqlite"
    created_at = datetime(2025, 1, 2, 3, 4, 5, tzinfo=UTC).isoformat()
    record = _record(
        principal="alice",
        workflow="txt2img",
        contract_version=7,
        idempotency_key="restart-key",
        created_at=created_at,
        state="running",
    )
    store = SqliteJobStore(database)
    assert store.create(record) == record
    del store

    reopened = SqliteJobStore(database)
    assert reopened.get(record.id) == record
    assert reopened.open_jobs() == [record]

    updated = reopened.update(
        record.id,
        state="succeeded",
        outputs={"images": [{"filename": "finished.png"}]},
    )
    assert updated is not None
    assert updated.workflow == "txt2img"
    assert updated.contract_version == 7
    assert updated.state == "succeeded"
    assert updated.updated_at > record.updated_at
    assert reopened.get(record.id) == updated
    assert reopened.open_jobs() == []
    assert reopened.update("missing-job", state="lost") is None


def test_job_records_its_principal(tmp_path) -> None:
    store = SqliteJobStore(tmp_path / "api.sqlite")
    base_time = datetime(2025, 1, 1, tzinfo=UTC)
    alice_old = _record(
        principal="alice",
        workflow="txt2img",
        contract_version=1,
        idempotency_key="same-key",
        created_at=base_time.isoformat(),
    )
    bob = _record(
        principal="bob",
        workflow="txt2img",
        contract_version=1,
        idempotency_key="same-key",
        created_at=(base_time.replace(day=2)).isoformat(),
        state="running",
    )
    alice_new = _record(
        principal="alice",
        workflow="upscale",
        contract_version=2,
        idempotency_key=None,
        created_at=(base_time.replace(day=3)).isoformat(),
        state="failed",
    )

    for record in (alice_old, bob, alice_new):
        store.create(record)

    assert store.get(alice_old.id).principal == "alice"
    assert store.get(bob.id).principal == "bob"
    assert store.list("alice") == [alice_new, alice_old]
    assert store.list("alice", limit=1) == [alice_new]
    assert store.find_by_idempotency_key("alice", "same-key") == alice_old
    assert store.find_by_idempotency_key("bob", "same-key") == bob
    assert {record.id for record in store.open_jobs()} == {alice_old.id, bob.id}

    duplicate = _record(
        principal="alice",
        workflow="txt2img",
        contract_version=1,
        idempotency_key="same-key",
        created_at=(base_time.replace(day=4)).isoformat(),
    )
    with pytest.raises(DuplicateIdempotencyKey):
        store.create(duplicate)


def test_delete_removes_job_record_and_frees_idempotency_key(tmp_path) -> None:
    store = SqliteJobStore(tmp_path / "api.sqlite")
    record = _record(
        principal="alice",
        workflow="txt2img",
        contract_version=1,
        idempotency_key="delete-key",
        created_at=datetime.now(UTC).isoformat(),
        state="succeeded",
    )
    store.create(record)

    assert store.delete(record.id) is True
    assert store.get(record.id) is None
    assert store.find_by_idempotency_key("alice", "delete-key") is None
    assert store.delete(record.id) is False


def test_existing_job_database_adds_image_count_and_preset(tmp_path) -> None:
    database = tmp_path / "w2.sqlite"
    connection = sqlite3.connect(database)
    connection.execute(
        """
        CREATE TABLE jobs (
            id TEXT PRIMARY KEY,
            principal TEXT NOT NULL,
            workflow TEXT NOT NULL,
            contract_version INTEGER NOT NULL,
            inputs TEXT NOT NULL,
            idempotency_key TEXT,
            request_hash TEXT NOT NULL,
            backend_ref TEXT,
            state TEXT NOT NULL,
            outputs TEXT,
            error TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )
    connection.commit()
    connection.close()

    store = SqliteJobStore(database)
    record = _record(
        principal="alice",
        workflow="txt2img",
        contract_version=1,
        idempotency_key=None,
        created_at=datetime.now(UTC).isoformat(),
    )
    store.create(record)

    assert store.get(record.id).image_count == 0
    assert store.get(record.id).preset is None
    assert store.get(record.id).trashed_at is None
    with sqlite3.connect(database) as migrated:
        migrated_columns = {
            row[1] for row in migrated.execute("PRAGMA table_info(jobs)")
        }
        assert "trashed_at" in migrated_columns
        assert "settings" in migrated_columns


def test_job_settings_survive_store_reopen(tmp_path) -> None:
    database = tmp_path / "settings.sqlite"
    settings = {
        "version": 1,
        "prompt": "typed prompt",
        "negative_prompt": "typed negative",
        "style_tags": ["style"],
        "negative_tags": ["negative"],
        "tag_groups": [
            {"id": "group-1", "name": "Saved group", "kind": "style", "tags": ["saved"]}
        ],
        "rating": "sensitive",
        "character": {"id": "character-1", "name": "Saved character"},
    }
    record = _record(
        principal="alice",
        workflow="txt2img",
        contract_version=1,
        idempotency_key=None,
        created_at=datetime.now(UTC).isoformat(),
        settings=settings,
    )
    assert SqliteJobStore(database).create(record) == record

    reopened = SqliteJobStore(database)
    assert reopened.get(record.id) == record


def test_every_connection_enables_secure_delete(tmp_path, monkeypatch) -> None:
    connect = sqlite3.connect

    def initially_insecure(*args, **kwargs):
        db = connect(*args, **kwargs)
        db.execute("PRAGMA secure_delete = OFF")
        return db

    monkeypatch.setattr(sqlite3, "connect", initially_insecure)
    store = SqliteJobStore(tmp_path / "secure.sqlite")
    for _ in range(2):
        with store._connection() as db:
            assert db.execute("PRAGMA secure_delete").fetchone()[0] == 1, (
                "every fresh connection must enable secure_delete"
            )
            db.execute("PRAGMA secure_delete = OFF")


@pytest.mark.parametrize("state", ["succeeded", "failed", "lost"])
@pytest.mark.parametrize(
    "next_state", ["queued", "running", "succeeded", "failed", "lost"]
)
def test_terminal_state_updates_change_nothing(tmp_path, state, next_state) -> None:
    store = SqliteJobStore(tmp_path / "terminal.sqlite")
    record = _record(
        principal="local",
        workflow="txt2img",
        contract_version=2,
        idempotency_key=None,
        created_at=datetime.now(UTC).isoformat(),
        state=state,
    )
    store.create(record)
    rejected = store.update(
        record.id,
        state=next_state,
        outputs={"wrong": True},
        error="stale",
        image_count=99,
        inputs={"prompt": "changed"},
        backend_ref="stale-ref",
    )
    assert rejected is None, "terminal state updates must be rejected"
    assert store.get(record.id) == record, "losing updates must change no fields"


_OLD_JOBS_TABLE = """
    CREATE TABLE jobs (
        id TEXT PRIMARY KEY,
        principal TEXT NOT NULL,
        workflow TEXT NOT NULL,
        contract_version INTEGER NOT NULL,
        inputs TEXT NOT NULL,
        idempotency_key TEXT,
        request_hash TEXT NOT NULL,
        backend_ref TEXT,
        state TEXT NOT NULL,
        outputs TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )
"""


def _snapshot(database: Path) -> dict:
    with sqlite3.connect(database) as db:
        tables = [
            row[0]
            for row in db.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name"
            )
        ]
        return {
            "user_version": db.execute("PRAGMA user_version").fetchone()[0],
            "schema": db.execute(
                "SELECT type, name, sql FROM sqlite_master ORDER BY type, name"
            ).fetchall(),
            "rows": {
                table: db.execute(f'SELECT * FROM "{table}" ORDER BY rowid').fetchall()
                for table in tables
            },
        }


def _backups(database: Path) -> list[Path]:
    return sorted(database.parent.glob(f"{database.name}.pre-v*"))


def _set_user_version(database: Path, version: int) -> None:
    with sqlite3.connect(database) as db:
        db.execute(f"PRAGMA user_version = {version}")


# The schema an unversioned (version 0) database has: the tables and indexes the
# stores created before the schema version was recorded.
_VERSION_0_SCHEMA = """
CREATE TABLE albums (
    id TEXT PRIMARY KEY, principal TEXT NOT NULL,
    name TEXT NOT NULL, created_at TEXT NOT NULL, name_key TEXT,
    UNIQUE (principal, name)
);
CREATE TABLE album_items (
    album_id TEXT NOT NULL, job_id TEXT NOT NULL,
    image_index INTEGER NOT NULL, added_at TEXT NOT NULL,
    PRIMARY KEY (album_id, job_id, image_index)
);
CREATE INDEX album_items_job ON album_items(job_id);
CREATE UNIQUE INDEX albums_principal_name_key ON albums(principal, name_key);
CREATE TABLE character_cards (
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
);
CREATE INDEX character_cards_principal_created
    ON character_cards(principal, created_at DESC);
CREATE TABLE tag_groups (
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
);
CREATE INDEX tag_groups_principal_kind_created
    ON tag_groups(principal, kind, created_at DESC);
CREATE TABLE jobs (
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
    settings TEXT
);
CREATE UNIQUE INDEX jobs_principal_idempotency_key
    ON jobs (principal, idempotency_key)
    WHERE idempotency_key IS NOT NULL;
CREATE INDEX jobs_principal_created_at ON jobs (principal, created_at DESC);
"""

_VERSION_0_ROWS = {
    "jobs": [
        (
            "job-1",
            "local",
            "txt2img",
            2,
            '{"prompt":"aqua"}',
            "key-1",
            "hash-1",
            "cf-1",
            "succeeded",
            '{"images":[]}',
            None,
            "2025-01-01T00:00:00+00:00",
            "2025-01-01T00:01:00+00:00",
            2,
            "anime",
            None,
            '{"prompt":"typed","version":1}',
        ),
        (
            "job-2",
            "local",
            "img2img",
            1,
            '{"prompt":"old"}',
            None,
            "hash-2",
            None,
            "failed",
            None,
            "stored error",
            "2025-01-02T00:00:00+00:00",
            "2025-01-02T00:00:00+00:00",
            0,
            None,
            "2025-01-03T00:00:00+00:00",
            None,
        ),
    ],
    "albums": [
        ("album-1", "local", "Heroines", "2025-01-01T00:02:00+00:00", "heroines"),
    ],
    "album_items": [
        ("album-1", "job-1", 0, "2025-01-01T00:03:00+00:00"),
        ("album-1", "job-1", 1, "2025-01-01T00:04:00+00:00"),
    ],
    "character_cards": [
        (
            "card-1",
            "local",
            "Aqua",
            "aqua",
            "blue hair, goddess",
            1234,
            "anime",
            "album-1",
            "2025-01-01T00:05:00+00:00",
            "2025-01-01T00:05:00+00:00",
        ),
        (
            "card-2",
            "local",
            "Megumin",
            "megumin",
            "eyepatch",
            None,
            None,
            None,
            "2025-01-01T00:06:00+00:00",
            "2025-01-01T00:06:00+00:00",
        ),
    ],
    "tag_groups": [
        (
            "group-1",
            "local",
            "Soft light",
            "soft light",
            "style",
            "general",
            "",
            "",
            '["soft light"]',
            "2025-01-01T00:07:00+00:00",
            "2025-01-01T00:07:00+00:00",
        ),
    ],
}


def _populated_unversioned_database(database: Path) -> dict[str, str]:
    """Write a version 0 database with rows in every table."""
    with sqlite3.connect(database) as db:
        db.executescript(_VERSION_0_SCHEMA)
        for table, rows in _VERSION_0_ROWS.items():
            db.executemany(
                f"INSERT INTO {table} VALUES ({', '.join('?' * len(rows[0]))})", rows
            )
    db.close()
    return {"album_id": "album-1", "card_id": "card-1"}


def _rows_in_columns(database: Path, columns: dict[str, list[str]]) -> dict:
    with sqlite3.connect(database) as db:
        return {
            table: db.execute(
                f"SELECT {', '.join(names)} FROM {table} ORDER BY rowid"
            ).fetchall()
            for table, names in columns.items()
        }


def _columns(database: Path) -> dict[str, list[str]]:
    with sqlite3.connect(database) as db:
        tables = [
            row[0]
            for row in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
        ]
        return {
            table: [row[1] for row in db.execute(f"PRAGMA table_info({table})")]
            for table in tables
        }


def test_upgrade_backs_up_and_preserves_every_row(tmp_path) -> None:
    database = tmp_path / "api.sqlite"
    ids = _populated_unversioned_database(database)
    before = _snapshot(database)
    assert before["rows"]["character_cards"], "the fixture must hold character cards"
    assert all(before["rows"][table] for table in before["rows"]), (
        "the fixture must hold rows in every table"
    )

    assert sorted(before["rows"]) == sorted(_VERSION_0_ROWS)
    old_columns = _columns(database)

    SqliteJobStore(database)

    after = _snapshot(database)
    assert after["user_version"] == SCHEMA_VERSION == 5
    assert _rows_in_columns(database, old_columns) == before["rows"], (
        "the upgrade must keep every row of every version 0 table"
    )
    cards = _rows_in_columns(
        database, {"character_cards": old_columns["character_cards"]}
    )["character_cards"]
    assert cards == _VERSION_0_ROWS["character_cards"], "cards are kept row for row"
    bound = {row[0]: row[7] for row in cards}
    assert bound[ids["card_id"]] == ids["album_id"], "the card keeps its album_id"
    backups = _backups(database)
    assert len(backups) == 1, "an upgrade from version 0 writes one backup"
    assert backups[0].name.startswith(f"api.sqlite.pre-v{SCHEMA_VERSION}-")
    assert _snapshot(backups[0]) == before, "the backup holds the pre-upgrade database"

    SqliteJobStore(database)

    assert _backups(database) == backups, "a second start writes no new backup"
    assert _snapshot(database) == after, "a second start changes nothing"


def test_backup_is_written_before_upgrade_steps(tmp_path) -> None:
    database = tmp_path / "old.sqlite"
    with sqlite3.connect(database) as db:
        db.execute(_OLD_JOBS_TABLE)
        db.execute(
            "INSERT INTO jobs VALUES "
            "('old-job', 'local', 'txt2img', 1, '{}', NULL, 'h', NULL,"
            " 'succeeded', NULL, NULL, '2024-01-01', '2024-01-01')"
        )
    before = _snapshot(database)

    SqliteJobStore(database)

    (backup,) = _backups(database)
    assert _snapshot(backup) == before, "the backup must precede every upgrade step"
    upgraded = _snapshot(database)
    assert "character_cards" in upgraded["rows"]
    assert upgraded["rows"]["jobs"][0][:13] == before["rows"]["jobs"][0]


def test_backup_holds_no_deleted_character_card(tmp_path) -> None:
    database = tmp_path / "api.sqlite"
    ids = _populated_unversioned_database(database)
    deleted_tags = b"deleted-card-identity-tag-7f3a9c"
    with sqlite3.connect(database) as db:
        db.execute(
            "UPDATE character_cards SET prompt_tags = ? WHERE id = ?",
            (deleted_tags.decode(), ids["card_id"]),
        )
    with sqlite3.connect(database) as db:
        # Deleted without secure_delete, as rows deleted before it was enabled.
        db.execute("PRAGMA secure_delete = OFF")
        db.execute("DELETE FROM character_cards WHERE id = ?", (ids["card_id"],))
    assert deleted_tags in database.read_bytes(), (
        "the deleted card must remain in a free page for this test to mean anything"
    )

    SqliteJobStore(database)

    (backup,) = _backups(database)
    content = backup.read_bytes()
    assert b"eyepatch" in content, "the backup holds the remaining card"
    assert deleted_tags not in content, "the backup must not hold deleted card data"


def test_backup_failure_refuses_start_and_changes_nothing(
    tmp_path, monkeypatch
) -> None:
    database = tmp_path / "api.sqlite"
    with sqlite3.connect(database) as db:
        db.execute(_OLD_JOBS_TABLE)
        db.execute(
            "INSERT INTO jobs VALUES "
            "('old-job', 'local', 'txt2img', 1, '{}', NULL, 'h', NULL,"
            " 'succeeded', NULL, NULL, '2024-01-01', '2024-01-01')"
        )
    before = _snapshot(database)
    monkeypatch.setattr(store_module, "_utc_timestamp", lambda: "20260101T000000Z")
    target = tmp_path / f"api.sqlite.pre-v{SCHEMA_VERSION}-20260101T000000Z"
    target.mkdir()

    with pytest.raises(SchemaBackupFailed, match="cannot write backup") as raised:
        SqliteJobStore(database)

    assert str(target) in str(raised.value)
    assert _snapshot(database) == before, "a failed backup must not upgrade or version"
    assert _snapshot(database)["user_version"] == 0


@pytest.mark.parametrize("existing_file", [False, True])
def test_fresh_database_gets_version_without_backup(tmp_path, existing_file) -> None:
    database = tmp_path / "fresh.sqlite"
    if existing_file:
        database.touch()

    SqliteJobStore(database)

    assert _snapshot(database)["user_version"] == SCHEMA_VERSION
    assert _backups(database) == []


def test_newer_database_starts_without_changing_version(tmp_path, caplog) -> None:
    database = tmp_path / "api.sqlite"
    _populated_unversioned_database(database)
    _set_user_version(database, SCHEMA_VERSION + 1)
    columns = _columns(database)
    before = _rows_in_columns(database, columns)

    with caplog.at_level(logging.WARNING, logger="waifu_api.store"):
        store = SqliteJobStore(database)

    assert _snapshot(database)["user_version"] == SCHEMA_VERSION + 1
    assert _rows_in_columns(database, columns) == before
    assert _backups(database) == []
    assert any("newer" in record.message for record in caplog.records)
    assert CharacterService(store.characters).list("local")


def _app_service(database: Path, tmp_path, fake_comfyui) -> JobService:
    return JobService(
        load_registry(),
        SqliteJobStore(database),
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
    )


def test_successful_app_start_removes_upgrade_backup(tmp_path, fake_comfyui) -> None:
    database = tmp_path / "api.sqlite"
    _populated_unversioned_database(database)
    unrelated = tmp_path / "other.sqlite.pre-v1-20260101T000000Z"
    unrelated.write_bytes(b"another database's backup")
    service = _app_service(database, tmp_path, fake_comfyui)
    assert len(_backups(database)) == 1

    with TestClient(create_app(service)):
        assert _backups(database) == [], "startup removes the backup"

    assert unrelated.exists(), "only this database's backups are removed"


def test_failed_app_start_keeps_upgrade_backup(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    database = tmp_path / "api.sqlite"
    _populated_unversioned_database(database)
    service = _app_service(database, tmp_path, fake_comfyui)
    backups = _backups(database)
    assert len(backups) == 1

    monkeypatch.setenv("WAIFU_TRASH_DAYS", "-1")
    with pytest.raises(ValueError), TestClient(create_app(service)):
        pass

    assert _backups(database) == backups, "a failed start keeps the backup"
    assert _removal_pending(database), "a failed start keeps the removal record"

    monkeypatch.delenv("WAIFU_TRASH_DAYS")
    with TestClient(create_app(service)):
        pass
    assert _backups(database) == [], "a later successful start removes it"
    assert not _removal_pending(database)


def _removal_pending(database: Path) -> bool:
    with sqlite3.connect(database) as db:
        return (
            db.execute("SELECT 1 FROM upgrade_backups_pending").fetchone() is not None
        )


def _backup_name(database: Path, version: int, stamp: str) -> Path:
    return database.with_name(f"{database.name}.pre-v{version}-{stamp}")


def test_start_on_newer_database_removes_no_backup(tmp_path) -> None:
    database = tmp_path / "api.sqlite"
    _populated_unversioned_database(database)
    SqliteJobStore(database)
    for backup in _backups(database):
        backup.unlink()
    assert _removal_pending(database)
    _set_user_version(database, SCHEMA_VERSION + 1)
    newer = _backup_name(database, SCHEMA_VERSION + 1, "20260101T000000Z")
    older = _backup_name(database, SCHEMA_VERSION, "20260101T000000Z")
    for backup in (newer, older):
        backup.write_bytes(b"restore point")

    SqliteJobStore(database).remove_upgrade_backups()

    assert newer.exists() and older.exists(), "a newer database keeps every backup"
    assert _removal_pending(database), "a newer database leaves the record alone"


def test_start_at_current_version_keeps_newer_versions_backups(tmp_path) -> None:
    database = tmp_path / "api.sqlite"
    _populated_unversioned_database(database)
    SqliteJobStore(database)
    newer = _backup_name(database, SCHEMA_VERSION + 1, "20260101T000000Z")
    current = _backup_name(database, SCHEMA_VERSION, "20260101T000000Z")
    for backup in (newer, current):
        backup.write_bytes(b"restore point")

    SqliteJobStore(database).remove_upgrade_backups()

    assert newer.exists(), "a newer version's backup is not this code's to remove"
    assert not current.exists()


def test_backup_removal_matches_only_backup_files(
    tmp_path, fake_comfyui, caplog
) -> None:
    database = tmp_path / "api.sqlite"
    _populated_unversioned_database(database)
    kept = [
        tmp_path / "api.sqlite.pre-vacuum-manual-copy",
        tmp_path / "api.sqlite.pre-v1-keep-me",
        tmp_path / "api.sqlite.pre-v1-20260101T000000Z.old",
        tmp_path / "xapi.sqlite.pre-v1-20260101T000000Z",
    ]
    for path in kept:
        path.write_bytes(b"not an upgrade backup")
    directory = tmp_path / "api.sqlite.pre-v1-20260102T000000Z"
    directory.mkdir()
    journal = tmp_path / "api.sqlite.pre-v1-20260103T000000Z-journal"
    journal.write_bytes(b"journal of an interrupted backup")
    service = _app_service(database, tmp_path, fake_comfyui)
    (upgrade_backup,) = set(_backups(database)) - set(kept) - {directory, journal}

    with (
        caplog.at_level(logging.WARNING, logger="waifu_api.store"),
        TestClient(create_app(service)),
    ):
        pass

    assert all(path.exists() for path in kept), "other files are kept"
    assert directory.is_dir(), "a directory is never removed"
    assert not journal.exists(), "a backup's journal is removed"
    assert not upgrade_backup.exists(), "the upgrade backup is removed"
    assert not caplog.records, "non-backup entries are skipped, not attempted"


def test_backup_removal_failure_logs_and_starts(
    tmp_path, fake_comfyui, monkeypatch, caplog
) -> None:
    database = tmp_path / "api.sqlite"
    _populated_unversioned_database(database)
    service = _app_service(database, tmp_path, fake_comfyui)
    (stuck,) = _backups(database)
    later = _backup_name(database, SCHEMA_VERSION, "20260101T000000Z")
    later.write_bytes(b"another backup")
    unlink = store_module.os.unlink

    def refuse_stuck(path, *args, **kwargs):
        if Path(path) == stuck:
            raise PermissionError(13, "Permission denied", str(path))
        return unlink(path, *args, **kwargs)

    monkeypatch.setattr(store_module.os, "unlink", refuse_stuck)
    with (
        caplog.at_level(logging.WARNING, logger="waifu_api.store"),
        TestClient(create_app(service)),
    ):
        pass

    assert stuck.exists() and not later.exists()
    assert any(str(stuck) in record.getMessage() for record in caplog.records)
    assert _removal_pending(database), "a file left behind keeps the record for a retry"

    monkeypatch.setattr(store_module.os, "unlink", unlink)
    with TestClient(create_app(_app_service(database, tmp_path, fake_comfyui))):
        pass

    assert not stuck.exists(), "a later start with removal working removes it"
    assert not _removal_pending(database), "and then clears the record"


def test_interrupted_backup_never_carries_the_backup_name(
    tmp_path, monkeypatch, fake_comfyui
) -> None:
    database = tmp_path / "api.sqlite"
    with sqlite3.connect(database) as db:
        db.execute(_OLD_JOBS_TABLE)
        db.executemany(
            "INSERT INTO jobs VALUES "
            "(?, 'local', 'txt2img', 1, ?, NULL, 'h', NULL,"
            " 'succeeded', NULL, NULL, '2024-01-01', '2024-01-01')",
            [(f"job-{n}", "x" * 4000) for n in range(500)],
        )
    before = _snapshot(database)
    connect = sqlite3.connect
    # The files a kill at this point would leave, with their contents.
    left_by_kill: dict[str, bytes] = {}

    def interrupt_vacuum(*args, **kwargs):
        db = connect(*args, **kwargs)

        def abort_once_copy_started() -> int:
            for path in tmp_path.iterdir():
                if path != database and not path.name.startswith(database.name + "-"):
                    left_by_kill[path.name] = path.read_bytes()
            return 1 if left_by_kill else 0

        db.set_progress_handler(abort_once_copy_started, 1000)
        return db

    monkeypatch.setattr(store_module, "_utc_timestamp", lambda: "20260101T000000Z")
    monkeypatch.setattr(sqlite3, "connect", interrupt_vacuum)
    with pytest.raises(SchemaBackupFailed, match="interrupted"):
        SqliteJobStore(database)
    monkeypatch.setattr(sqlite3, "connect", connect)

    assert left_by_kill, "the backup must fail part way for this test to mean anything"
    assert not any(name.startswith("api.sqlite.pre-v") for name in left_by_kill), (
        "an unfinished copy must never carry the backup name"
    )
    assert [path.name for path in tmp_path.iterdir()] == [database.name], (
        "a failed attempt removes its files"
    )
    assert _snapshot(database) == before

    # A killed attempt cannot clean up: its files stay until a successful start.
    for name, content in left_by_kill.items():
        (tmp_path / name).write_bytes(content)
    monkeypatch.setattr(store_module, "_utc_timestamp", lambda: "20260101T000001Z")
    service = _app_service(database, tmp_path, fake_comfyui)
    (backup,) = _backups(database)
    assert _snapshot(backup) == before, "only the complete copy has the backup name"

    with TestClient(create_app(service)):
        pass

    assert [path.name for path in tmp_path.iterdir() if path.is_file()] == [
        database.name
    ], "a successful start removes the backup and the killed attempt's files"


ARCHITECTURE = Path(__file__).resolve().parents[3] / "docs" / "architecture.md"


_RESTORE_LEAD = "If the new version fails to start, restore the backup in this order:"
_RESTORE_STEPS = {
    "Stop the api.": "stop",
    "Delete the database's `-journal`, `-wal` and `-shm` files": "delete side files",
    "Copy the backup over the database file.": "copy backup",
    "Start the previous version.": "start",
}


def _documented_restore_steps() -> list[str]:
    """Read the numbered restore steps from docs/architecture.md, in their order."""
    lines = ARCHITECTURE.read_text().split(_RESTORE_LEAD, 1)[1].splitlines()
    numbered = [line for line in lines[2:] if line][: len(_RESTORE_STEPS)]
    steps = []
    for line in numbered:
        text = re.sub(r"^\d+\. ", "", line)
        if text.startswith("Copy the backup"):
            assert "use the newest" in text, "the newest backup holds the latest rows"
        (step,) = [
            step for prefix, step in _RESTORE_STEPS.items() if text.startswith(prefix)
        ]
        steps.append(step)
    return steps


def _restore_as_documented(database: Path, backup: Path) -> None:
    """Perform the documented restore steps in the order the docs give them."""
    steps = _documented_restore_steps()
    assert steps == ["stop", "delete side files", "copy backup", "start"], (
        "the docs must delete side files before the backup is copied over"
    )
    for step in steps:
        if step == "delete side files":
            for suffix in ("-journal", "-wal", "-shm"):
                Path(f"{database}{suffix}").unlink(missing_ok=True)
        elif step == "copy backup":
            shutil.copyfile(backup, database)
        elif step == "start":
            with sqlite3.connect(database) as db:
                assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"


def _crash_copy(source: Path, crashed: Path, suffixes: tuple[str, ...]) -> None:
    for suffix in ("", *suffixes):
        shutil.copyfile(f"{source}{suffix}", f"{crashed}{suffix}")


@pytest.mark.parametrize("journal_mode", ["delete", "wal"])
def test_documented_restore_ignores_stale_side_files(tmp_path, journal_mode) -> None:
    live = tmp_path / "live" / "api.sqlite"
    live.parent.mkdir()
    _populated_unversioned_database(live)
    if journal_mode == "wal":
        with sqlite3.connect(live) as db:
            db.execute("PRAGMA journal_mode = WAL")
    SqliteJobStore(live)
    (backup,) = _backups(live)
    expected = _snapshot(backup)
    crashed = tmp_path / "crashed" / "api.sqlite"
    crashed.parent.mkdir()

    writer = sqlite3.connect(live, isolation_level=None)
    if journal_mode == "wal":
        # A committed write still in the WAL when the api stopped.
        writer.execute("PRAGMA wal_autocheckpoint = 0")
        writer.execute("DELETE FROM character_cards")
        _crash_copy(live, crashed, ("-wal", "-shm"))
    else:
        # A write interrupted after it spilled pages, leaving a hot journal.
        writer.execute("PRAGMA cache_size = 1")
        writer.execute("BEGIN IMMEDIATE")
        writer.execute("DELETE FROM character_cards")
        writer.executemany(
            "INSERT INTO jobs (id, principal, workflow, contract_version, inputs,"
            " request_hash, state, created_at, updated_at)"
            " VALUES (?, 'local', 'txt2img', 1, ?, 'h', 'queued', '2024', '2024')",
            [(f"filler-{n}", "x" * 2000) for n in range(200)],
        )
        _crash_copy(live, crashed, ("-journal",))
        writer.execute("ROLLBACK")
    writer.close()
    shutil.copyfile(backup, Path(f"{crashed}.backup"))

    _restore_as_documented(crashed, Path(f"{crashed}.backup"))

    with sqlite3.connect(crashed) as db:
        assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert _snapshot(crashed) == expected, "the restored database equals the backup"


def test_backup_refuses_a_taken_temporary_name(tmp_path, monkeypatch) -> None:
    database = tmp_path / "api.sqlite"
    _populated_unversioned_database(database)
    before = _snapshot(database)
    monkeypatch.setattr(store_module, "_utc_timestamp", lambda: "20260101T000000Z")
    stale = tmp_path / f"api.sqlite.partial-pre-v{SCHEMA_VERSION}-20260101T000000Z"
    stale.write_bytes(b"")

    with pytest.raises(SchemaBackupFailed, match="already exists"):
        SqliteJobStore(database)

    assert stale.read_bytes() == b"", "another attempt's file is left alone"
    assert _backups(database) == []
    assert _snapshot(database) == before


@pytest.mark.parametrize("database_state", ["missing", "empty"])
def test_start_on_missing_or_empty_database_removes_no_backup(
    tmp_path, fake_comfyui, database_state
) -> None:
    database = tmp_path / "api.sqlite"
    _populated_unversioned_database(database)
    SqliteJobStore(database)
    (backup,) = _backups(database)
    # The database is moved aside, so the backup is the only copy of the data.
    database.rename(tmp_path / "moved-aside.sqlite")
    if database_state == "empty":
        database.touch()

    for _ in range(3):
        with TestClient(create_app(_app_service(database, tmp_path, fake_comfyui))):
            pass

    assert backup.exists(), "starts that found no data never remove the backup"
    assert _snapshot(database)["user_version"] == SCHEMA_VERSION
    assert not _removal_pending(database), "a fresh database never gets the record"


def test_upgraded_database_removes_backups_once_and_clears_record(
    tmp_path, fake_comfyui
) -> None:
    database = tmp_path / "api.sqlite"
    _populated_unversioned_database(database)
    service = _app_service(database, tmp_path, fake_comfyui)
    assert len(_backups(database)) == 1
    assert _removal_pending(database), "the upgrade records that backups are pending"

    with TestClient(create_app(service)):
        pass

    assert _backups(database) == []
    assert not _removal_pending(database), "the first successful start clears it"
    kept = _backup_name(database, SCHEMA_VERSION, "20260101T000000Z")
    kept.write_bytes(b"a copy the operator made later")
    with TestClient(create_app(_app_service(database, tmp_path, fake_comfyui))):
        pass
    assert kept.exists(), "without the record, a later start removes nothing"


# Runs the store in a child process that exits abruptly when SQLite starts the
# statement that begins with argv[2], as a killed api would.
_DIE_AT_STATEMENT = """
import os, sqlite3, sys
from pathlib import Path
from waifu_api.store import SqliteJobStore

connect = sqlite3.connect
statement = sys.argv[2]


def die_at_statement(*args, **kwargs):
    db = connect(*args, **kwargs)
    db.set_trace_callback(
        lambda sql: os._exit(17) if sql.lstrip().startswith(statement) else None
    )
    return db


sqlite3.connect = die_at_statement
SqliteJobStore(Path(sys.argv[1]))
os._exit(0)
"""


@pytest.mark.parametrize(
    "statement",
    [
        "INSERT OR IGNORE INTO upgrade_backups_pending",
        f"PRAGMA user_version = {SCHEMA_VERSION}",
    ],
)
def test_killed_versioning_step_sets_version_and_record_together(
    tmp_path, monkeypatch, statement
) -> None:
    database = tmp_path / "api.sqlite"
    _populated_unversioned_database(database)

    child = subprocess.run(
        [sys.executable, "-c", _DIE_AT_STATEMENT, str(database), statement],
        stdin=subprocess.DEVNULL,
        capture_output=True,
        timeout=60,
        check=False,
    )

    assert child.returncode == 17, child.stderr.decode()
    version = _snapshot(database)["user_version"]
    pending = _removal_pending(database)
    assert (version, pending) in {(0, False), (SCHEMA_VERSION, True)}, (
        f"version {version} and record {pending} must be committed together"
    )
    # A later start, past the killed attempt's backup name.
    monkeypatch.setattr(store_module, "_utc_timestamp", lambda: "29991231T235959Z")
    SqliteJobStore(database)
    assert _snapshot(database)["user_version"] == SCHEMA_VERSION
    assert _removal_pending(database), "the retried upgrade records pending removal"


# The schema a version 1 database has: the version 0 tables plus the record of
# backups pending removal that version 1 added.
_VERSION_1_SCHEMA = (
    _VERSION_0_SCHEMA
    + """
CREATE TABLE upgrade_backups_pending (id INTEGER PRIMARY KEY CHECK (id = 1));
PRAGMA user_version = 1;
"""
)

_VERSION_1_ROWS = {
    **_VERSION_0_ROWS,
    "jobs": [
        *_VERSION_0_ROWS["jobs"],
        (
            "job-3",
            "local",
            "txt2img",
            2,
            '{"prompt":"crimson"}',
            None,
            "hash-3",
            "cf-3",
            "succeeded",
            '{"images":[]}',
            None,
            "2025-01-04T00:00:00+00:00",
            "2025-01-04T00:01:00+00:00",
            2,
            None,
            None,
            None,
        ),
    ],
    "upgrade_backups_pending": [(1,)],
}


def _png(width: int, height: int) -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (width, height), color=(200, 40, 90)).save(buffer, format="PNG")
    return buffer.getvalue()


def _populated_version_1_database(database: Path, images: ImageStore) -> None:
    """Write a version 1 database with rows in every table and its jobs' images.

    job-1 has a readable first image and a corrupt second one; job-3's first image
    file is missing and its second is readable.
    """
    with sqlite3.connect(database) as db:
        db.executescript(_VERSION_1_SCHEMA)
        for table, rows in _VERSION_1_ROWS.items():
            db.executemany(
                f"INSERT INTO {table} VALUES ({', '.join('?' * len(rows[0]))})", rows
            )
    db.close()
    images.put("job-1", 0, _png(64, 48))
    images.put("job-1", 1, b"\x89PNG\r\n\x1a\n" + b"corrupt image data")
    images.put("job-3", 1, _png(20, 30))


def _image_size_rows(database: Path) -> list[tuple]:
    with sqlite3.connect(database) as db:
        return db.execute(
            "SELECT * FROM job_images ORDER BY job_id, image_index"
        ).fetchall()


def test_upgrade_from_version_1_backs_up_preserves_rows_and_records_image_sizes(
    tmp_path, fake_comfyui, caplog
) -> None:
    database = tmp_path / "api.sqlite"
    images = ImageStore(tmp_path / "images")
    _populated_version_1_database(database, images)
    before = _snapshot(database)
    assert before["user_version"] == 1
    assert sorted(before["rows"]) == sorted(_VERSION_1_ROWS)
    assert all(before["rows"][table] for table in before["rows"]), (
        "the fixture must hold rows in every table"
    )
    old_columns = _columns(database)

    with caplog.at_level(logging.WARNING, logger="waifu_api.store"):
        store = SqliteJobStore(database, images)

    assert _snapshot(database)["user_version"] == SCHEMA_VERSION == 5
    (backup,) = _backups(database)
    assert backup.name.startswith("api.sqlite.pre-v5-")
    assert _snapshot(backup) == before, "the backup precedes every upgrade step"
    assert _rows_in_columns(database, old_columns) == before["rows"], (
        "the upgrade must keep every row of every version 1 table"
    )
    assert (
        _rows_in_columns(database, {"character_cards": old_columns["character_cards"]})[
            "character_cards"
        ]
        == _VERSION_1_ROWS["character_cards"]
    ), "cards are kept row for row"
    assert _image_size_rows(database) == [("job-1", 0, 64, 48), ("job-3", 1, 20, 30)], (
        "readable images get their size; missing and corrupt ones get none"
    )
    warnings = [r for r in caplog.records if r.levelno >= logging.WARNING]
    assert len(warnings) == 1, "unreadable images log one summary warning"
    assert "2 existing images" in warnings[0].getMessage()

    service = JobService(
        load_registry(),
        store,
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        images,
    )
    with TestClient(create_app(service)) as client:
        third = client.get("/jobs/job-3").json()["images"]

    assert store.get("job-1").image_sizes == (ImageSize(0, 64, 48),)
    assert [(image["width"], image["height"]) for image in third] == [
        (None, None),
        (20, 30),
    ]
    assert _backups(database) == [], "the upgraded api started successfully"


def test_image_size_backfill_is_batched_and_idempotent(tmp_path, monkeypatch) -> None:
    database = tmp_path / "api.sqlite"
    images = ImageStore(tmp_path / "images")
    _populated_version_1_database(database, images)
    monkeypatch.setattr(store_module, "_BACKFILL_BATCH_ROWS", 1)
    batches: list[int] = []
    insert = SqliteJobStore._insert_image_sizes

    def counting_insert(self, rows):
        batches.append(len(rows))
        insert(self, rows)

    monkeypatch.setattr(SqliteJobStore, "_insert_image_sizes", counting_insert)

    store = SqliteJobStore(database, images)
    recorded = _image_size_rows(database)
    assert batches == [1, 1], "each batch commits on its own"

    images.put("job-1", 1, _png(5, 5))
    store._backfill_image_sizes(images)
    SqliteJobStore(database, images)

    assert _image_size_rows(database) == recorded, (
        "a repeated pass changes nothing for jobs that already have sizes"
    )


def test_image_size_backfill_failure_never_stops_startup(tmp_path, caplog) -> None:
    class UnreadableImages:
        def size(self, job_id: str, index: int) -> tuple[int, int] | None:
            raise OSError("image storage unavailable")

    database = tmp_path / "api.sqlite"
    _populated_version_1_database(database, ImageStore(tmp_path / "images"))

    with caplog.at_level(logging.WARNING, logger="waifu_api.store"):
        store = SqliteJobStore(database, UnreadableImages())

    assert _snapshot(database)["user_version"] == SCHEMA_VERSION
    assert _image_size_rows(database) == []
    assert len([r for r in caplog.records if r.levelno >= logging.WARNING]) == 1
    assert store.get("job-1").image_sizes == ()


def test_image_sizes_load_for_more_jobs_than_one_query_may_name(
    tmp_path, monkeypatch
) -> None:
    connect = sqlite3.connect

    def connect_with_oldest_variable_limit(*args, **kwargs):
        db = connect(*args, **kwargs)
        db.setlimit(sqlite3.SQLITE_LIMIT_VARIABLE_NUMBER, 999)
        return db

    database = tmp_path / "api.sqlite"
    store = SqliteJobStore(database)
    count = 1200
    with sqlite3.connect(database) as db:
        db.executemany(
            "INSERT INTO jobs (id, principal, workflow, contract_version, inputs,"
            " request_hash, state, created_at, updated_at, image_count)"
            " VALUES (?, 'local', 'txt2img', 1, '{}', 'h', 'queued', ?, ?, 1)",
            [
                (f"job-{n:05}", f"2025-01-01T{n:05}", f"2025-01-01T{n:05}")
                for n in range(count)
            ],
        )
        db.executemany(
            "INSERT INTO job_images VALUES (?, 0, ?, ?)",
            [(f"job-{n:05}", n + 1, 2 * n + 1) for n in range(count)],
        )
    db.close()
    monkeypatch.setattr(sqlite3, "connect", connect_with_oldest_variable_limit)

    open_jobs = store.open_jobs()
    listed = store.list("local", limit=count)

    assert len(open_jobs) == len(listed) == count
    for record in [*open_jobs, *listed]:
        n = int(record.id.removeprefix("job-"))
        assert record.image_sizes == (ImageSize(0, n + 1, 2 * n + 1),)


def test_start_on_version_2_database_records_no_image_sizes(tmp_path) -> None:
    database = tmp_path / "api.sqlite"
    images = ImageStore(tmp_path / "images")
    _populated_version_2_database(database)
    with sqlite3.connect(database) as db:
        db.execute(
            "INSERT INTO jobs (id, principal, workflow, contract_version, inputs,"
            " request_hash, state, created_at, updated_at, image_count)"
            " VALUES ('sizeless', 'local', 'txt2img', 1, '{}', 'h', 'succeeded',"
            " '2025-01-01', '2025-01-01', 1)"
        )
    db.close()
    images.put("sizeless", 0, _png(12, 34))
    assert _snapshot(database)["user_version"] == 2
    recorded = _image_size_rows(database)

    SqliteJobStore(database, images)

    assert _image_size_rows(database) == recorded, (
        "only the upgrade to version 2 records existing images' sizes"
    )


# The schema a version 2 database has: the version 1 tables plus the image sizes
# that version 2 added.
_VERSION_2_SCHEMA = (
    _VERSION_1_SCHEMA
    + """
CREATE TABLE job_images (
    job_id TEXT NOT NULL,
    image_index INTEGER NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    PRIMARY KEY (job_id, image_index)
);
PRAGMA user_version = 2;
"""
)

_VERSION_2_ROWS = {
    **_VERSION_1_ROWS,
    "album_items": [
        *_VERSION_1_ROWS["album_items"],
        ("album-1", "job-3", 1, "2025-01-04T00:02:00+00:00"),
    ],
    "job_images": [("job-1", 0, 64, 48), ("job-3", 1, 20, 30)],
}


def _populated_version_2_database(database: Path) -> None:
    """Write a version 2 database with rows in every table."""
    with sqlite3.connect(database) as db:
        db.executescript(_VERSION_2_SCHEMA)
        for table, rows in _VERSION_2_ROWS.items():
            db.executemany(
                f"INSERT INTO {table} VALUES ({', '.join('?' * len(rows[0]))})", rows
            )
    db.close()


def test_upgrade_from_version_2_backs_up_preserves_rows_and_adds_album_columns(
    tmp_path, fake_comfyui
) -> None:
    database = tmp_path / "api.sqlite"
    _populated_version_2_database(database)
    before = _snapshot(database)
    assert before["user_version"] == 2
    assert sorted(before["rows"]) == sorted(_VERSION_2_ROWS)
    assert all(before["rows"][table] for table in before["rows"]), (
        "the fixture must hold rows in every table"
    )
    old_columns = _columns(database)

    store = SqliteJobStore(database)

    assert _snapshot(database)["user_version"] == SCHEMA_VERSION == 5
    (backup,) = _backups(database)
    assert backup.name.startswith("api.sqlite.pre-v5-")
    assert _snapshot(backup) == before, "the backup precedes every upgrade step"
    assert _rows_in_columns(database, old_columns) == before["rows"], (
        "the upgrade must keep every row of every version 2 table"
    )
    cards = _rows_in_columns(
        database, {"character_cards": old_columns["character_cards"]}
    )["character_cards"]
    assert cards == _VERSION_2_ROWS["character_cards"], "cards are kept row for row"
    assert {row[0]: row[7] for row in cards}["card-1"] == "album-1", (
        "the card keeps the id of its album"
    )
    columns = _columns(database)
    assert columns == {
        **old_columns,
        "albums": [
            *old_columns["albums"],
            "cover_job_id",
            "cover_image_index",
            "items_changed_at",
        ],
        "jobs": [*old_columns["jobs"], "album_ids"],
        "favorites": _FAVORITES_COLUMNS,
    }, (
        "the upgrade only adds the album cover and change columns, album_ids and favorites"
    )
    with sqlite3.connect(database) as db:
        added = db.execute(
            "SELECT cover_job_id, cover_image_index, items_changed_at FROM albums"
        )
        assert added.fetchall() == [(None, None, None)], "nothing is backfilled"
    db.close()
    fresh = tmp_path / "fresh.sqlite"
    SqliteJobStore(fresh)
    assert _columns(fresh) == columns, "fresh and upgraded databases match"

    service = JobService(
        load_registry(),
        store,
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
    )
    with TestClient(create_app(service)) as client:
        (album,) = client.get("/albums").json()

    assert album["id"] == "album-1"
    assert album["cover"] == {
        "job_id": "job-3",
        "image_index": 1,
        "url": "/jobs/job-3/images/1",
        "thumbnail_url": "/jobs/job-3/images/1/thumbnail",
        "width": 20,
        "height": 30,
    }, "an upgraded album's cover is its newest item"
    assert album["updated_at"] == "2025-01-04T00:02:00+00:00"
    assert _backups(database) == [], "the upgraded api started successfully"


def _stored_covers(database: Path) -> list[tuple]:
    with sqlite3.connect(database) as db:
        return db.execute(
            "SELECT id, cover_job_id, cover_image_index FROM albums ORDER BY id"
        ).fetchall()


def test_start_on_newer_database_keeps_stored_covers(tmp_path) -> None:
    database = tmp_path / "api.sqlite"
    _populated_version_2_database(database)
    SqliteJobStore(database)
    with sqlite3.connect(database) as db:
        db.execute(
            "UPDATE albums SET cover_job_id = 'job-1', cover_image_index = 0"
            " WHERE id = 'album-1'"
        )
        # The cover's membership is gone, as a stale cover would be.
        db.execute("DELETE FROM album_items WHERE job_id = 'job-1'")
    db.close()
    _set_user_version(database, SCHEMA_VERSION + 1)

    SqliteJobStore(database)

    assert _stored_covers(database) == [("album-1", "job-1", 0)], (
        "a start on a newer database changes nothing in it"
    )
    assert _snapshot(database)["user_version"] == SCHEMA_VERSION + 1
    _set_user_version(database, SCHEMA_VERSION)
    SqliteJobStore(database)
    assert _stored_covers(database) == [("album-1", None, None)], (
        "a start at this version clears the stale cover"
    )


_FAVORITES_COLUMNS = ["principal", "job_id", "image_index", "created_at"]

# The schema a version 3 database has: the version 2 tables plus the albums'
# cover and change columns that version 3 added.
_VERSION_3_SCHEMA = (
    _VERSION_2_SCHEMA
    + """
ALTER TABLE albums ADD COLUMN cover_job_id TEXT;
ALTER TABLE albums ADD COLUMN cover_image_index INTEGER;
ALTER TABLE albums ADD COLUMN items_changed_at TEXT;
PRAGMA user_version = 3;
"""
)

_VERSION_3_ROWS = {
    **_VERSION_2_ROWS,
    "jobs": [
        *_VERSION_2_ROWS["jobs"],
        (
            "job-4",
            "local",
            "txt2img",
            2,
            '{"prompt":"violet"}',
            None,
            "hash-4",
            "cf-4",
            "succeeded",
            '{"images":[]}',
            None,
            "2025-01-05T00:00:00+00:00",
            "2025-01-05T00:01:00+00:00",
            3,
            None,
            "2025-01-06T00:00:00+00:00",
            None,
        ),
    ],
    "albums": [
        (
            "album-1",
            "local",
            "Heroines",
            "2025-01-01T00:02:00+00:00",
            "heroines",
            "job-1",
            1,
            "2025-01-04T00:03:00+00:00",
        ),
        (
            "album-2",
            "local",
            "Night",
            "2025-01-05T00:02:00+00:00",
            "night",
            None,
            None,
            None,
        ),
    ],
    "album_items": [
        *_VERSION_2_ROWS["album_items"],
        ("album-2", "job-4", 2, "2025-01-05T00:03:00+00:00"),
    ],
    "character_cards": [
        *_VERSION_2_ROWS["character_cards"],
        (
            "card-3",
            "local",
            "Darkness",
            "darkness",
            "blonde, armor",
            99,
            "anime",
            "album-2",
            "2025-01-05T00:04:00+00:00",
            "2025-01-05T00:04:00+00:00",
        ),
    ],
    "job_images": [*_VERSION_2_ROWS["job_images"], ("job-4", 2, 40, 50)],
}


def _populated_version_3_database(database: Path) -> None:
    """Write a version 3 database with rows in every table.

    job-1, job-3 and job-4 have several images, job-2 and job-4 are trashed, and
    two character cards name albums.
    """
    with sqlite3.connect(database) as db:
        db.executescript(_VERSION_3_SCHEMA)
        for table, rows in _VERSION_3_ROWS.items():
            db.executemany(
                f"INSERT INTO {table} VALUES ({', '.join('?' * len(rows[0]))})", rows
            )
    db.close()


def _favorite_rows(database: Path) -> list[tuple]:
    with sqlite3.connect(database) as db:
        return db.execute(
            "SELECT principal, job_id, image_index FROM favorites ORDER BY rowid"
        ).fetchall()


def _favorites_schema(database: Path) -> list[tuple]:
    with sqlite3.connect(database) as db:
        return db.execute(
            "SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'favorites'"
            " ORDER BY type, name"
        ).fetchall()


def test_upgrade_from_version_3_backs_up_preserves_rows_and_adds_favorites(
    tmp_path, fake_comfyui
) -> None:
    database = tmp_path / "api.sqlite"
    _populated_version_3_database(database)
    before = _snapshot(database)
    assert before["user_version"] == 3
    assert sorted(before["rows"]) == sorted(_VERSION_3_ROWS)
    assert all(before["rows"][table] for table in before["rows"]), (
        "the fixture must hold rows in every table"
    )
    old_columns = _columns(database)

    store = SqliteJobStore(database)

    after = _snapshot(database)
    assert after["user_version"] == SCHEMA_VERSION == 5
    (backup,) = _backups(database)
    assert backup.name.startswith("api.sqlite.pre-v5-")
    assert _snapshot(backup) == before, "the backup holds the pre-upgrade database"
    assert after["rows"] == {
        **before["rows"],
        "jobs": [(*row, None) for row in before["rows"]["jobs"]],
        "favorites": [],
    }, "every row of every version 3 table is identical and nothing is backfilled"
    cards = after["rows"]["character_cards"]
    assert cards == _VERSION_3_ROWS["character_cards"], "cards are kept row for row"
    assert {row[0]: row[7] for row in cards} == {
        "card-1": "album-1",
        "card-2": None,
        "card-3": "album-2",
    }, "the cards keep the ids of their albums"
    columns = _columns(database)
    assert columns == {
        **old_columns,
        "jobs": [*old_columns["jobs"], "album_ids"],
        "favorites": _FAVORITES_COLUMNS,
    }, "the upgrade only adds the favorites table and the jobs' album_ids column"
    favorites_schema = _favorites_schema(database)
    assert [entry[:2] for entry in favorites_schema] == [
        ("index", "favorites_job"),
        ("index", "sqlite_autoindex_favorites_1"),
        ("table", "favorites"),
    ], "favorites are indexed by job id"
    assert [
        e
        for e in after["schema"]
        if e not in favorites_schema and e[:2] != ("table", "jobs")
    ] == [e for e in before["schema"] if e[:2] != ("table", "jobs")], (
        "the upgrade adds no other table, index or column"
    )

    SqliteJobStore(database)

    assert _backups(database) == [backup], "a second start writes no new backup"
    assert _snapshot(database) == after, "a second start changes nothing"

    fresh = tmp_path / "fresh.sqlite"
    SqliteJobStore(fresh)
    assert _snapshot(fresh)["user_version"] == SCHEMA_VERSION
    assert _backups(fresh) == [], "a fresh database gets no backup"
    assert _columns(fresh) == columns, "fresh and upgraded databases match"
    assert _favorites_schema(fresh) == favorites_schema, "with the same index"

    service = JobService(
        load_registry(),
        store,
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
    )
    with TestClient(create_app(service)) as client:
        assert _backups(database) == [], "a successful start removes the backup"
        job = client.get("/jobs/job-3").json()
        assert [image["favorite"] for image in job["images"]] == [False, False]
        assert client.get("/favorites").json() == []
        marked = client.put("/jobs/job-3/images/1/favorite")
        assert marked.json() == {"job_id": "job-3", "image_index": 1, "favorite": True}
        items = client.get("/albums/album-1/items").json()

    assert [(i["job_id"], i["image_index"], i["favorite"]) for i in items] == [
        ("job-3", 1, True),
        ("job-1", 1, False),
        ("job-1", 0, False),
    ]


def test_start_removes_favorites_whose_job_is_gone(tmp_path) -> None:
    database = tmp_path / "api.sqlite"
    _populated_version_3_database(database)
    SqliteJobStore(database)
    with sqlite3.connect(database) as db:
        db.executemany(
            "INSERT INTO favorites VALUES ('local', ?, 0, '2025-02-01T00:00:00+00:00')",
            [("job-1",), ("job-2",), ("deleted-job",)],
        )
    db.close()
    # A build from a newer version may know why these rows are there.
    _set_user_version(database, SCHEMA_VERSION + 1)

    SqliteJobStore(database)

    assert _favorite_rows(database) == [
        ("local", "job-1", 0),
        ("local", "job-2", 0),
        ("local", "deleted-job", 0),
    ], "a start on a newer database changes nothing in it"
    _set_user_version(database, SCHEMA_VERSION)

    SqliteJobStore(database)

    assert _favorite_rows(database) == [
        ("local", "job-1", 0),
        ("local", "job-2", 0),
    ], "a start removes favorites a build without them left behind; trashed stay"


def test_upgrade_from_version_4_adds_album_ids_and_keeps_every_job(
    tmp_path, fake_comfyui
) -> None:
    database = tmp_path / "api.sqlite"
    _populated_version_3_database(database)
    SqliteJobStore(database)
    with sqlite3.connect(database) as db:
        db.execute("ALTER TABLE jobs DROP COLUMN album_ids")
        db.execute("DELETE FROM upgrade_backups_pending")
        db.execute("PRAGMA user_version = 4")
        _insert_dangling_card(db)
    before = _snapshot(database)
    old_columns = _columns(database)
    assert "album_ids" not in old_columns["jobs"]
    for backup in _backups(database):
        backup.unlink()

    store = SqliteJobStore(database)

    after = _snapshot(database)
    assert after["user_version"] == SCHEMA_VERSION == 5
    (backup,) = _backups(database)
    assert backup.name.startswith("api.sqlite.pre-v5-")
    assert _snapshot(backup) == before, "the backup holds the pre-upgrade database"
    assert after["rows"] == {
        **before["rows"],
        "jobs": [(*row, None) for row in before["rows"]["jobs"]],
        "character_cards": _unbound_dangling(before["rows"]["character_cards"]),
        "upgrade_backups_pending": [(1,)],
    }, "every row is kept, no job gains a target and only the dangling binding goes"
    assert _dangling_binding(backup) == "album-gone", "the backup keeps the binding"
    assert _dangling_binding(database) is None
    assert _columns(database) == {
        **old_columns,
        "jobs": [*old_columns["jobs"], "album_ids"],
    }, "the upgrade only adds the nullable album_ids column"
    assert {record.album_ids for record in map(store.get, ("job-1", "job-3"))} == {()}
    assert {row[0]: row[7] for row in after["rows"]["character_cards"]} == {
        "card-1": "album-1",
        "card-2": None,
        "card-3": "album-2",
        "card-gone": None,
    }, "the cards keep the ids of their albums, but for the dangling one"

    SqliteJobStore(database)

    assert _backups(database) == [backup], "a second start writes no new backup"
    assert _snapshot(database) == after, "a second start changes nothing"
    fresh = tmp_path / "fresh.sqlite"
    SqliteJobStore(fresh)
    assert _columns(fresh) == _columns(database), "fresh and upgraded databases match"

    service = JobService(
        load_registry(),
        store,
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
    )
    with TestClient(create_app(service)) as client:
        job = client.get("/jobs/job-3").json()
    assert job["album_ids"] == [] and job["state"] == "succeeded"


_DANGLING_CARD = (
    "card-gone",
    "local",
    "Gone",
    "gone",
    "tags",
    None,
    None,
    "album-gone",
    "2025-01-01T00:00:00+00:00",
    "2025-01-01T00:00:00+00:00",
)


def _insert_dangling_card(db: sqlite3.Connection) -> None:
    """A card bound to an album that no album row has, as an earlier build could leave."""
    db.execute(
        "INSERT INTO character_cards VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        _DANGLING_CARD,
    )


def _dangling_binding(database: Path) -> str | None:
    with sqlite3.connect(database) as db:
        return db.execute(
            "SELECT album_id FROM character_cards WHERE id = 'card-gone'"
        ).fetchone()[0]


def _unbound_dangling(cards: list[tuple]) -> list[tuple]:
    return [
        (*card[:7], None, *card[8:]) if card[0] == "card-gone" else card
        for card in cards
    ]


@pytest.mark.parametrize("version", [1, 2, 3])
def test_every_upgrade_unbinds_a_card_whose_album_is_gone_and_the_backup_keeps_it(
    tmp_path, version
) -> None:
    database = tmp_path / "api.sqlite"
    if version == 1:
        _populated_version_1_database(database, ImageStore(tmp_path / "images"))
    elif version == 2:
        _populated_version_2_database(database)
    else:
        _populated_version_3_database(database)
    with sqlite3.connect(database) as db:
        _insert_dangling_card(db)
    before = _snapshot(database)
    assert before["user_version"] == version

    SqliteJobStore(database)

    (backup,) = _backups(database)
    assert _dangling_binding(backup) == "album-gone", "the backup keeps the binding"
    assert _dangling_binding(database) is None, "the upgrade start unbinds it"
    with sqlite3.connect(database) as db:
        cards = db.execute("SELECT * FROM character_cards ORDER BY rowid").fetchall()
    assert cards == _unbound_dangling(before["rows"]["character_cards"]), (
        "every other card, and every other column of this one, is as it was"
    )
