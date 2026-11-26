import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from threading import Barrier

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from waifu_api.app import Principal, create_app, require_principal
from waifu_api.tag_groups import (
    CreateTagGroupRequest,
    DuplicateTagGroupName,
    InvalidTagGroupName,
    InvalidTagGroupTags,
    TagGroupService,
    TagGroupStore,
    clean_tags,
    normalize_tag_group_name,
)

from apps.api.tests.test_jobs_api import _service


@pytest.fixture
def tag_groups_app(tmp_path: Path, fake_comfyui):
    service = _service(tmp_path, fake_comfyui)
    app = create_app(service)
    with TestClient(app, raise_server_exceptions=False) as client:
        yield client, service, app


def test_every_connection_enables_secure_delete(tmp_path: Path, monkeypatch) -> None:
    connect = sqlite3.connect

    def initially_insecure(*args, **kwargs):
        db = connect(*args, **kwargs)
        db.execute("PRAGMA secure_delete = OFF")
        return db

    monkeypatch.setattr(sqlite3, "connect", initially_insecure)
    store = TagGroupStore(tmp_path / "secure_tags.sqlite")
    for _ in range(2):
        with store.connection() as db:
            assert db.execute("PRAGMA secure_delete").fetchone()[0] == 1, (
                "every fresh connection must enable secure_delete"
            )
            db.execute("PRAGMA secure_delete = OFF")


def test_tag_group_crud_lifecycle(tag_groups_app) -> None:
    client, _service, _ = tag_groups_app

    # 1. Create a style group
    style_payload = {
        "name": "Cel Anime",
        "kind": "style",
        "category": "art_style",
        "group": "Wardrobe",
        "tags": ["anime", "cel shading", "vibrant colors"],
    }
    resp = client.post("/tag-groups", json=style_payload)
    assert resp.status_code == 201
    created_style = resp.json()
    style_id = created_style["id"]
    assert created_style["name"] == "Cel Anime"
    assert created_style["kind"] == "style"
    assert created_style["category"] == "art_style"
    assert created_style["group"] == "Wardrobe"
    assert created_style["tags"] == ["anime", "cel shading", "vibrant colors"]
    assert created_style["created_at"]
    assert created_style["updated_at"]

    # 2. Create a negative group
    neg_payload = {
        "name": "Standard Negative",
        "kind": "negative",
        "category": "quality",
        "tags": ["lowres", "bad anatomy", "blurry"],
    }
    resp2 = client.post("/tag-groups", json=neg_payload)
    assert resp2.status_code == 201
    created_neg = resp2.json()
    neg_id = created_neg["id"]
    assert created_neg["kind"] == "negative"
    assert created_neg["group"] == ""

    # 3. List all
    all_resp = client.get("/tag-groups")
    assert all_resp.status_code == 200
    all_items = all_resp.json()
    assert len(all_items) == 2
    assert next(item for item in all_items if item["id"] == style_id)["group"] == (
        "Wardrobe"
    )

    # 4. Filter by kind
    styles = client.get("/tag-groups?kind=style").json()
    assert len(styles) == 1
    assert styles[0]["id"] == style_id

    negs = client.get("/tag-groups?kind=negative").json()
    assert len(negs) == 1
    assert negs[0]["id"] == neg_id

    # 5. Get by ID
    get_resp = client.get(f"/tag-groups/{style_id}")
    assert get_resp.status_code == 200
    assert get_resp.json()["id"] == style_id
    assert get_resp.json()["group"] == "Wardrobe"

    # 6. Update
    update_resp = client.patch(
        f"/tag-groups/{style_id}",
        json={
            "name": "Cyberpunk Anime",
            "category": "lighting",
            "group": "Outerwear",
            "tags": ["cyberpunk", "neon glow", "vibrant colors"],
        },
    )
    assert update_resp.status_code == 200
    updated = update_resp.json()
    assert updated["id"] == style_id
    assert updated["name"] == "Cyberpunk Anime"
    assert updated["category"] == "lighting"
    assert updated["group"] == "Outerwear"
    assert updated["tags"] == ["cyberpunk", "neon glow", "vibrant colors"]
    assert updated["created_at"] == created_style["created_at"]

    # 7. Delete
    del_resp = client.delete(f"/tag-groups/{style_id}")
    assert del_resp.status_code == 204

    # 8. Verify 404
    assert client.get(f"/tag-groups/{style_id}").status_code == 404
    remaining = client.get("/tag-groups").json()
    assert len(remaining) == 1
    assert remaining[0]["id"] == neg_id


def test_duplicate_tag_group_names_scoped_to_kind(tag_groups_app) -> None:
    client, _, _ = tag_groups_app

    # Create style group "Fantasy"
    resp = client.post(
        "/tag-groups",
        json={"name": "Fantasy", "kind": "style", "tags": ["magic", "castle"]},
    )
    assert resp.status_code == 201
    style_id = resp.json()["id"]

    # Same name allowed for negative kind!
    resp_neg = client.post(
        "/tag-groups",
        json={"name": "Fantasy", "kind": "negative", "tags": ["sci-fi", "modern"]},
    )
    assert resp_neg.status_code == 201
    assert resp_neg.json()["id"] != style_id

    # Duplicate name within same kind rejected with 409
    for dup in ("Fantasy", "  fantasy  ", "FANTASY"):
        dup_resp = client.post(
            "/tag-groups",
            json={
                "name": dup,
                "kind": "style",
                "group": "Another group",
                "tags": ["other"],
            },
        )
        assert dup_resp.status_code == 409
        assert "already exists" in dup_resp.json()["detail"]

    # Create a second style group
    resp2 = client.post(
        "/tag-groups",
        json={"name": "SciFi", "kind": "style", "tags": ["space", "laser"]},
    )
    assert resp2.status_code == 201
    scifi_id = resp2.json()["id"]

    # Renaming SciFi to Fantasy rejected with 409
    assert (
        client.patch(
            f"/tag-groups/{scifi_id}",
            json={"name": "fantasy"},
        ).status_code
        == 409
    )

    # Renaming Fantasy to itself / case variation allowed
    assert (
        client.patch(
            f"/tag-groups/{style_id}",
            json={"name": "FANTASY"},
        ).status_code
        == 200
    )

    # Changing kind to negative collides with existing negative "Fantasy" -> 409
    assert (
        client.patch(
            f"/tag-groups/{style_id}",
            json={"kind": "negative"},
        ).status_code
        == 409
    )


def test_duplicate_race_integrity_error_is_caught_as_duplicate_tag_group_name(
    tmp_path: Path, monkeypatch
) -> None:
    store = TagGroupStore(tmp_path / "race_tags.sqlite")
    service = TagGroupService(store)
    created = service.create(
        "local",
        CreateTagGroupRequest(name="Retro", kind="style", tags=["pixel art"]),
    )

    original_connection = store.connection

    @contextmanager
    def failing_insert():
        with original_connection() as conn:

            class ProxyConnection:
                def __getattr__(self, name):
                    return getattr(conn, name)

                def execute(self, stmt, params=()):
                    if stmt.strip().startswith("INSERT INTO tag_groups"):
                        raise sqlite3.IntegrityError(
                            "UNIQUE constraint failed: tag_groups.principal, tag_groups.kind, tag_groups.name_key"
                        )
                    return conn.execute(stmt, params)

            yield ProxyConnection()

    monkeypatch.setattr(store, "connection", failing_insert)
    with pytest.raises(DuplicateTagGroupName):
        service.create(
            "local",
            CreateTagGroupRequest(name="Modern", kind="style", tags=["3d render"]),
        )

    # Also verify UPDATE caught under IntegrityError
    @contextmanager
    def failing_update():
        with original_connection() as conn:

            class ProxyConnection:
                def __getattr__(self, name):
                    return getattr(conn, name)

                def execute(self, stmt, params=()):
                    if stmt.strip().startswith("UPDATE tag_groups"):
                        raise sqlite3.IntegrityError(
                            "UNIQUE constraint failed: tag_groups.principal, tag_groups.kind, tag_groups.name_key"
                        )
                    return conn.execute(stmt, params)

            yield ProxyConnection()

    monkeypatch.setattr(store, "connection", failing_update)
    from waifu_api.tag_groups import UpdateTagGroupRequest

    with pytest.raises(DuplicateTagGroupName):
        service.update("local", created.id, UpdateTagGroupRequest(name="Cyber"))


def test_invalid_tag_group_name_and_tags_rejected(tag_groups_app) -> None:
    client, _, _ = tag_groups_app

    # Empty name
    assert (
        client.post(
            "/tag-groups", json={"name": "", "kind": "style", "tags": ["a"]}
        ).status_code
        == 422
    )
    # Whitespace name
    assert (
        client.post(
            "/tag-groups", json={"name": "   ", "kind": "style", "tags": ["a"]}
        ).status_code
        == 422
    )
    # Too long name (> 64)
    assert (
        client.post(
            "/tag-groups",
            json={"name": "x" * 65, "kind": "style", "tags": ["a"]},
        ).status_code
        == 422
    )

    # Exactly 64 is accepted
    assert (
        client.post(
            "/tag-groups",
            json={"name": "x" * 64, "kind": "style", "tags": ["a"]},
        ).status_code
        == 201
    )
    bounded_tags = client.post(
        "/tag-groups",
        json={"name": "Bounded tags", "kind": "style", "tags": ["x" * 128]},
    )
    assert bounded_tags.status_code == 201
    assert bounded_tags.json()["tags"] == ["x" * 128]

    # Empty tags list
    assert (
        client.post(
            "/tag-groups", json={"name": "Valid", "kind": "style", "tags": []}
        ).status_code
        == 422
    )

    # Tags with only whitespace
    assert (
        client.post(
            "/tag-groups",
            json={"name": "Valid2", "kind": "style", "tags": ["", "   "]},
        ).status_code
        == 422
    )

    # Create a valid group to test PATCH validation
    create_res = client.post(
        "/tag-groups",
        json={"name": "ValidPatch", "kind": "style", "tags": ["tag1"]},
    )
    assert create_res.status_code == 201
    group_id = create_res.json()["id"]

    # PATCH with empty tags list
    assert client.patch(f"/tag-groups/{group_id}", json={"tags": []}).status_code == 422

    # PATCH with whitespace-only tags
    assert (
        client.patch(f"/tag-groups/{group_id}", json={"tags": ["  ", ""]}).status_code
        == 422
    )

    # Individual tag > 128 characters rejected
    assert (
        client.post(
            "/tag-groups",
            json={"name": "LongTag", "kind": "style", "tags": ["x" * 129]},
        ).status_code
        == 422
    )

    # More than 128 tags rejected
    assert (
        client.post(
            "/tag-groups",
            json={
                "name": "TooMany",
                "kind": "style",
                "tags": [f"t{i}" for i in range(129)],
            },
        ).status_code
        == 422
    )

    # Direct helper validation checks
    with pytest.raises(InvalidTagGroupName):
        normalize_tag_group_name("")
    with pytest.raises(InvalidTagGroupName):
        normalize_tag_group_name("a" * 65)

    with pytest.raises(InvalidTagGroupTags):
        clean_tags([])
    with pytest.raises(InvalidTagGroupTags):
        clean_tags(["  ", ""])
    with pytest.raises(InvalidTagGroupTags):
        clean_tags(["x" * 129])
    with pytest.raises(InvalidTagGroupTags):
        clean_tags([f"t{i}" for i in range(129)])


def test_cross_principal_tag_group_isolation(tag_groups_app) -> None:
    client, _, app = tag_groups_app

    resp = client.post(
        "/tag-groups",
        json={"name": "Gothic", "kind": "style", "tags": ["dark", "victorian"]},
    )
    assert resp.status_code == 201
    gothic_id = resp.json()["id"]

    # Switch principal to 'guest'
    app.dependency_overrides[require_principal] = lambda: Principal(name="guest")

    # 'guest' cannot see 'local's tag group
    assert client.get("/tag-groups").json() == []
    assert client.get(f"/tag-groups/{gothic_id}").status_code == 404
    assert (
        client.patch(f"/tag-groups/{gothic_id}", json={"name": "Lolita"}).status_code
        == 404
    )
    assert client.delete(f"/tag-groups/{gothic_id}").status_code == 404

    # 'guest' can create a tag group with the exact same name and kind without collision
    guest_gothic = client.post(
        "/tag-groups",
        json={"name": "Gothic", "kind": "style", "tags": ["black lace"]},
    )
    assert guest_gothic.status_code == 201
    assert guest_gothic.json()["id"] != gothic_id


def test_tag_groups_upgrade_existing_database_and_survive_restart(
    tmp_path: Path, tag_groups_app
) -> None:
    # 1. Upgrade a pre-group tag_groups table without losing old rows.
    legacy_db = tmp_path / "legacy.sqlite"
    with sqlite3.connect(legacy_db) as conn:
        conn.execute(
            """CREATE TABLE tag_groups (
                id TEXT PRIMARY KEY,
                principal TEXT NOT NULL,
                name TEXT NOT NULL,
                name_key TEXT NOT NULL,
                kind TEXT NOT NULL,
                category TEXT NOT NULL,
                tags_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE (principal, kind, name_key)
            )"""
        )
        conn.execute(
            """INSERT INTO tag_groups VALUES
            ('old', 'local', 'Old group', 'old group', 'style', 'general',
             '["fabric"]', '2020-01-01', '2020-01-01')"""
        )

    upgraded_store = TagGroupStore(legacy_db)
    service_upgraded = TagGroupService(upgraded_store)
    old_group = service_upgraded.get("local", "old")
    assert old_group.group == ""
    assert old_group.description == ""
    created = service_upgraded.create(
        "local",
        CreateTagGroupRequest(
            name="Upgraded", kind="style", group="Fabrics", tags=["test"]
        ),
    )
    assert created.name == "Upgraded"
    assert created.group == "Fabrics"
    with sqlite3.connect(legacy_db) as conn:
        assert (
            conn.execute(
                "SELECT group_name FROM tag_groups WHERE id = 'old'"
            ).fetchone()[0]
            == ""
        )
        indexes = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'index'"
        ).fetchall()
        assert all("group_name" not in (row[0] or "") for row in indexes)

    # 2. Verify re-initialization survives restart
    client, service, _ = tag_groups_app
    resp = client.post(
        "/tag-groups",
        json={
            "name": "Pastel",
            "kind": "style",
            "category": "palette",
            "group": "Soft light",
            "tags": ["soft pastel", "gentle light"],
        },
    )
    assert resp.status_code == 201
    group_id = resp.json()["id"]

    # Re-initialize store from same SQLite database path
    restored_store = TagGroupStore(service.store.path)
    restored_service = TagGroupService(restored_store)
    groups = restored_service.list("local")
    assert len(groups) == 1
    assert groups[0].id == group_id
    assert groups[0].name == "Pastel"
    assert groups[0].category == "palette"
    assert groups[0].group == "Soft light"
    assert groups[0].tags == ["soft pastel", "gentle light"]


def test_tag_group_group_is_trimmed_normalized_and_bounded(tag_groups_app) -> None:
    client, _, _ = tag_groups_app
    maximum = "x" * 128
    created = client.post(
        "/tag-groups",
        json={
            "name": "Group bound",
            "kind": "style",
            "group": f"  {maximum}  ",
            "tags": ["cloth"],
        },
    )
    assert created.status_code == 201
    assert created.json()["group"] == maximum

    updated = client.patch(
        f"/tag-groups/{created.json()['id']}", json={"group": "  e\u0301  "}
    )
    assert updated.status_code == 200
    assert updated.json()["group"] == "é"
    assert (
        client.patch(
            f"/tag-groups/{created.json()['id']}", json={"group": "x" * 129}
        ).status_code
        == 422
    )


def test_tag_group_description_is_optional_trimmed_normalized_and_bounded(
    tag_groups_app,
) -> None:
    client, _, _ = tag_groups_app
    created = client.post(
        "/tag-groups",
        json={"name": "No note", "kind": "style", "tags": ["cloth"]},
    )
    assert created.status_code == 201
    assert created.json()["description"] == ""
    group_id = created.json()["id"]

    maximum = "x" * 1024
    described = client.patch(
        f"/tag-groups/{group_id}", json={"description": f"  {maximum}  "}
    )
    assert described.status_code == 200
    assert described.json()["description"] == maximum
    assert client.get(f"/tag-groups/{group_id}").json()["description"] == maximum
    assert client.get("/tag-groups").json()[0]["description"] == maximum

    # A PATCH that leaves the field out keeps it; a stored note keeps its line breaks.
    renamed = client.patch(f"/tag-groups/{group_id}", json={"name": "Noted"})
    assert renamed.json()["description"] == maximum
    multiline = client.patch(
        f"/tag-groups/{group_id}", json={"description": "  e\u0301\nline two  "}
    )
    assert multiline.json()["description"] == "é\nline two"
    assert (
        client.patch(
            f"/tag-groups/{group_id}", json={"description": "x" * 1025}
        ).status_code
        == 422
    )
    assert (
        client.post(
            "/tag-groups",
            json={
                "name": "Too long",
                "kind": "style",
                "description": "x" * 1025,
                "tags": ["cloth"],
            },
        ).status_code
        == 422
    )
    cleared = client.patch(f"/tag-groups/{group_id}", json={"description": ""})
    assert cleared.json()["description"] == ""


def test_concurrent_tag_group_upgrade_adds_group_column_once(tmp_path: Path) -> None:
    database = tmp_path / "concurrent-upgrade.sqlite"
    with sqlite3.connect(database) as conn:
        conn.execute(
            """CREATE TABLE tag_groups (
                id TEXT PRIMARY KEY,
                principal TEXT NOT NULL,
                name TEXT NOT NULL,
                name_key TEXT NOT NULL,
                kind TEXT NOT NULL,
                category TEXT NOT NULL,
                tags_json TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                UNIQUE (principal, kind, name_key)
            )"""
        )
        conn.execute(
            """INSERT INTO tag_groups VALUES
            ('old', 'local', 'Old group', 'old group', 'style', 'general',
             '["weather"]', '2020-01-01', '2020-01-01')"""
        )

    barrier = Barrier(2)

    def open_store() -> TagGroupStore:
        barrier.wait(timeout=5)
        return TagGroupStore(database)

    with ThreadPoolExecutor(max_workers=2) as executor:
        stores = list(executor.map(lambda _: open_store(), range(2)))

    assert [TagGroupService(store).get("local", "old").group for store in stores] == [
        "",
        "",
    ]
    with sqlite3.connect(database) as conn:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(tag_groups)")}
    assert {"group_name", "description"} <= columns


def test_tag_group_routes_require_principal(tag_groups_app) -> None:
    client, _, app = tag_groups_app

    def refuse():
        raise HTTPException(status_code=401, detail="unauthorized")

    app.dependency_overrides[require_principal] = refuse

    assert client.get("/tag-groups").status_code == 401
    assert (
        client.post(
            "/tag-groups", json={"name": "test", "kind": "style", "tags": ["a"]}
        ).status_code
        == 401
    )
    assert client.get("/tag-groups/some-id").status_code == 401
    assert client.patch("/tag-groups/some-id", json={"name": "test"}).status_code == 401
    assert client.delete("/tag-groups/some-id").status_code == 401


def test_create_rejects_a_group_longer_than_128_characters(tag_groups_app) -> None:
    client, _, _ = tag_groups_app
    too_long = client.post(
        "/tag-groups",
        json={"name": "Too long", "kind": "style", "group": "x" * 129, "tags": ["a"]},
    )
    assert too_long.status_code == 422
    allowed = client.post(
        "/tag-groups",
        json={"name": "Just fits", "kind": "style", "group": "x" * 128, "tags": ["a"]},
    )
    assert allowed.status_code == 201


def test_upgrade_tolerates_a_column_added_by_a_concurrent_start(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    database = tmp_path / "race.sqlite"
    TagGroupStore(database)
    real_connect = sqlite3.connect

    class StaleSchemaConnection:
        """Reports the schema as it was before another process added the column."""

        def __init__(self, connection: sqlite3.Connection) -> None:
            object.__setattr__(self, "_connection", connection)

        def execute(self, sql: str, *args: object):
            if sql.startswith("PRAGMA table_info(tag_groups)"):
                return [(0, "id", "TEXT", 1, None, 1)]
            return self._connection.execute(sql, *args)

        def __getattr__(self, name: str):
            return getattr(self._connection, name)

        def __setattr__(self, name: str, value: object) -> None:
            setattr(self._connection, name, value)

    monkeypatch.setattr(
        sqlite3, "connect", lambda path: StaleSchemaConnection(real_connect(path))
    )
    store = TagGroupStore(database)
    monkeypatch.undo()

    created = TagGroupService(store).create(
        "local",
        CreateTagGroupRequest(name="After race", kind="style", group="G", tags=["a"]),
    )
    assert created.group == "G"
