import sqlite3
from contextlib import contextmanager
from pathlib import Path

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from waifu_api.app import Principal, create_app, require_principal
from waifu_api.characters import (
    CharacterService,
    CharacterStore,
    CreateCharacterRequest,
    DuplicateCharacterName,
    InvalidCharacterName,
    normalize_character_name,
)

from apps.api.tests.test_jobs_api import _service


@pytest.fixture
def characters_app(tmp_path: Path, fake_comfyui):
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
    store = CharacterStore(tmp_path / "secure_chars.sqlite")
    for _ in range(2):
        with store.connection() as db:
            assert db.execute("PRAGMA secure_delete").fetchone()[0] == 1, (
                "every fresh connection must enable secure_delete"
            )
            db.execute("PRAGMA secure_delete = OFF")


def test_character_crud_lifecycle(characters_app) -> None:
    client, _service, _ = characters_app

    # 1. Create
    create_payload = {
        "name": "Megumin",
        "prompt_tags": "1girl, arch mage, crimson eyes, brown hair, witch hat",
        "seed": 12345678,
        "preset": "waifu-v1",
        "album_id": "album-abc",
    }
    resp = client.post("/characters", json=create_payload)
    assert resp.status_code == 201
    created = resp.json()
    char_id = created["id"]
    assert created["name"] == "Megumin"
    assert created["prompt_tags"] == create_payload["prompt_tags"]
    assert created["seed"] == 12345678
    assert created["preset"] == "waifu-v1"
    assert created["album_id"] == "album-abc"
    assert created["created_at"]
    assert created["updated_at"]

    # 2. List
    list_resp = client.get("/characters")
    assert list_resp.status_code == 200
    items = list_resp.json()
    assert len(items) == 1
    assert items[0]["id"] == char_id
    assert items[0]["name"] == "Megumin"

    # 3. Get
    get_resp = client.get(f"/characters/{char_id}")
    assert get_resp.status_code == 200
    assert get_resp.json()["id"] == char_id

    # 4. Update
    update_resp = client.patch(
        f"/characters/{char_id}",
        json={
            "name": "Megumin (Explosion)",
            "prompt_tags": "1girl, explosion magic, eyepatch",
            "seed": 99999,
        },
    )
    assert update_resp.status_code == 200
    updated = update_resp.json()
    assert updated["id"] == char_id
    assert updated["name"] == "Megumin (Explosion)"
    assert updated["prompt_tags"] == "1girl, explosion magic, eyepatch"
    assert updated["seed"] == 99999
    assert updated["created_at"] == created["created_at"]

    # 5. Delete
    del_resp = client.delete(f"/characters/{char_id}")
    assert del_resp.status_code == 204

    # 6. Verify 404
    assert client.get(f"/characters/{char_id}").status_code == 404
    assert client.get("/characters").json() == []


def test_patch_explicit_null_clears_optional_fields(characters_app) -> None:
    client, _, _ = characters_app
    create_payload = {
        "name": "Holo",
        "prompt_tags": "wolf girl, wheat",
        "seed": 777,
        "preset": "waifu-v1",
        "album_id": "album-spices",
    }
    resp = client.post("/characters", json=create_payload)
    assert resp.status_code == 201
    char_id = resp.json()["id"]

    # Explicit null should clear seed, preset, and album_id (unbind)
    patch_resp = client.patch(
        f"/characters/{char_id}",
        json={"seed": None, "preset": None, "album_id": None},
    )
    assert patch_resp.status_code == 200
    patched = patch_resp.json()
    assert patched["seed"] is None
    assert patched["preset"] is None
    assert patched["album_id"] is None
    assert patched["name"] == "Holo"
    assert patched["prompt_tags"] == "wolf girl, wheat"


def test_duplicate_character_names_rejected_case_insensitive(characters_app) -> None:
    client, _, _app = characters_app

    # Create initial card
    resp = client.post("/characters", json={"name": "Karyl", "prompt_tags": "catgirl"})
    assert resp.status_code == 201
    char_id = resp.json()["id"]

    # Duplicate names (exact, trimmed, and case variation) must be rejected with 409
    for dup in ("Karyl", "  karyl  ", "KARYL"):
        dup_resp = client.post("/characters", json={"name": dup})
        assert dup_resp.status_code == 409
        assert "already exists" in dup_resp.json()["detail"]

    # Create a second card
    second_resp = client.post("/characters", json={"name": "Pecorine"})
    assert second_resp.status_code == 201
    second_id = second_resp.json()["id"]

    # Renaming second card to first card's name must be rejected with 409
    assert (
        client.patch(f"/characters/{second_id}", json={"name": "karyl"}).status_code
        == 409
    )

    # Renaming first card to itself (or casefold of itself) must succeed
    assert (
        client.patch(f"/characters/{char_id}", json={"name": "KARYL"}).status_code
        == 200
    )


def test_duplicate_race_integrity_error_is_caught_as_duplicate_character_name(
    tmp_path: Path, monkeypatch
) -> None:
    store = CharacterStore(tmp_path / "race.sqlite")
    service = CharacterService(store)
    service.create("local", CreateCharacterRequest(name="Asuna"))

    original_connection = store.connection

    @contextmanager
    def failing_insert():
        with original_connection() as conn:

            class ProxyConnection:
                def __getattr__(self, name):
                    return getattr(conn, name)

                def execute(self, stmt, params=()):
                    if stmt.strip().startswith("INSERT INTO character_cards"):
                        raise sqlite3.IntegrityError(
                            "UNIQUE constraint failed: character_cards.principal, character_cards.name_key"
                        )
                    return conn.execute(stmt, params)

            yield ProxyConnection()

    monkeypatch.setattr(store, "connection", failing_insert)
    with pytest.raises(DuplicateCharacterName):
        service.create("local", CreateCharacterRequest(name="Kirito"))


def test_invalid_character_name_rejected(characters_app) -> None:
    client, _, _ = characters_app

    # Empty name
    assert client.post("/characters", json={"name": ""}).status_code == 422
    # Whitespace only
    assert client.post("/characters", json={"name": "   "}).status_code == 422
    # Too long (> 64 chars)
    assert client.post("/characters", json={"name": "a" * 65}).status_code == 422
    # Exactly 64 chars is valid
    assert client.post("/characters", json={"name": "a" * 64}).status_code == 201

    # Direct normalization validation check
    with pytest.raises(InvalidCharacterName):
        normalize_character_name("")
    with pytest.raises(InvalidCharacterName):
        normalize_character_name("   ")
    with pytest.raises(InvalidCharacterName):
        normalize_character_name("a" * 65)


def test_cross_principal_character_isolation(characters_app) -> None:
    client, _, app = characters_app

    # Principal 'local' creates a card
    resp = client.post(
        "/characters", json={"name": "Rem", "prompt_tags": "blue hair, maid"}
    )
    assert resp.status_code == 201
    rem_id = resp.json()["id"]

    # Switch principal to 'guest'
    app.dependency_overrides[require_principal] = lambda: Principal(name="guest")

    # 'guest' cannot see 'local's card
    assert client.get("/characters").json() == []
    assert client.get(f"/characters/{rem_id}").status_code == 404
    assert (
        client.patch(f"/characters/{rem_id}", json={"name": "Ram"}).status_code == 404
    )
    assert client.delete(f"/characters/{rem_id}").status_code == 404

    # 'guest' can create a card with the same name 'Rem' without collision
    guest_rem = client.post(
        "/characters", json={"name": "Rem", "prompt_tags": "different"}
    )
    assert guest_rem.status_code == 201
    assert guest_rem.json()["id"] != rem_id


def test_characters_upgrade_existing_database_and_survive_restart(
    characters_app,
) -> None:
    client, service, _ = characters_app
    resp = client.post(
        "/characters", json={"name": "Aqua", "prompt_tags": "useless goddess"}
    )
    assert resp.status_code == 201
    char_id = resp.json()["id"]

    # Re-initialize store from same SQLite database path
    restored_store = CharacterStore(service.store.path)
    restored_service = CharacterService(restored_store)
    cards = restored_service.list("local")
    assert len(cards) == 1
    assert cards[0].id == char_id
    assert cards[0].name == "Aqua"
    assert cards[0].prompt_tags == "useless goddess"


def test_character_routes_require_principal(characters_app) -> None:
    client, _, app = characters_app

    def refuse():
        raise HTTPException(status_code=401, detail="unauthorized")

    app.dependency_overrides[require_principal] = refuse

    assert client.get("/characters").status_code == 401
    assert client.post("/characters", json={"name": "test"}).status_code == 401
    assert client.get("/characters/some-id").status_code == 401
    assert client.patch("/characters/some-id", json={"name": "test"}).status_code == 401
    assert client.delete("/characters/some-id").status_code == 401
