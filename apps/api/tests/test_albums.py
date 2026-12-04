import logging
import sqlite3
import threading
from contextlib import contextmanager
from dataclasses import replace
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from waifu_api.albums import (
    AlbumNotFound,
    AlbumService,
    AlbumStore,
    DuplicateAlbumName,
    InvalidAlbumName,
)
from waifu_api.app import Principal, create_app, provide_albums, require_principal
from waifu_api.store import SCHEMA_VERSION, SqliteJobStore

from apps.api.tests.test_jobs_api import _service, _succeed_job


@pytest.fixture
def albums(tmp_path, fake_comfyui):
    service = _service(tmp_path, fake_comfyui)
    app = create_app(service)
    with TestClient(app, raise_server_exceptions=False) as client:
        job = _succeed_job(client, service, fake_comfyui).json()["id"]
        first = client.post("/albums", json={"name": "first"}).json()["id"]
        second = client.post("/albums", json={"name": "second"}).json()["id"]
        yield client, service, app, job, first, second


def add(client, album, job, index=0):
    return client.put(f"/albums/{album}/items/{job}/{index}")


def test_image_can_belong_to_two_albums(albums):
    client, _, _, job, first, second = albums
    for album in (first, second):
        assert add(client, album, job).status_code == 204
        items = client.get(f"/albums/{album}/items").json()
        assert len(items) == 1
        assert items[0]["url"] == f"/jobs/{job}/images/0"
        assert items[0]["thumbnail_url"] == f"/jobs/{job}/images/0/thumbnail"
        assert items[0]["added_at"]
    assert client.get(f"/jobs/{job}/albums").json() == sorted(
        [{"album_id": first, "image_index": 0}, {"album_id": second, "image_index": 0}],
        key=lambda item: item["album_id"],
    )
    assert [a["item_count"] for a in client.get("/albums").json()] == [1, 1]


def test_removing_membership_keeps_other_album_and_image(albums):
    client, _, _, job, first, second = albums
    for album in (first, second):
        add(client, album, job)
    assert client.delete(f"/albums/{first}/items/{job}/0").status_code == 204
    assert client.get(f"/albums/{first}/items").json() == []
    assert len(client.get(f"/albums/{second}/items").json()) == 1
    assert client.get(f"/jobs/{job}/images/0").status_code == 200
    assert client.delete(f"/albums/{first}/items/{job}/0").status_code == 404


def test_job_delete_purges_every_album(albums):
    client, service, _, job, first, second = albums
    for album in (first, second):
        add(client, album, job)
    assert client.delete(f"/jobs/{job}").status_code == 204
    assert service.store.get(job) is None
    for album in (first, second):
        assert client.get(f"/albums/{album}/items").json() == []
    with service.store.albums.connection() as db:
        assert db.execute("SELECT COUNT(*) FROM album_items").fetchone()[0] == 0


def test_trashing_hides_album_images_and_restore_returns_memberships(albums):
    client, service, _, job, first, second = albums
    for album in (first, second):
        assert add(client, album, job).status_code == 204
    before = client.get(f"/albums/{first}/items").json()[0]

    trashed = client.post(f"/jobs/{job}/trash")
    assert trashed.status_code == 200
    assert [album["item_count"] for album in client.get("/albums").json()] == [0, 0]
    assert client.get(f"/albums/{first}/items").json() == []
    assert client.get(f"/albums/{second}/items").json() == []
    assert client.get(f"/jobs/{job}/albums").json() == sorted(
        [
            {"album_id": first, "image_index": 0},
            {"album_id": second, "image_index": 0},
        ],
        key=lambda item: item["album_id"],
    )
    assert add(client, first, job).status_code == 404
    with service.store.albums.connection() as db:
        assert db.execute("SELECT COUNT(*) FROM album_items").fetchone()[0] == 2

    restored = client.post(f"/jobs/{job}/restore")
    assert restored.status_code == 200
    assert [album["item_count"] for album in client.get("/albums").json()] == [1, 1]
    assert client.get(f"/albums/{first}/items").json()[0] == before
    assert client.get(f"/albums/{second}/items").json()[0]["job_id"] == job


def test_failed_image_removal_after_the_record_is_deleted_still_deletes_the_job(
    albums, monkeypatch, caplog
):
    client, service, _, job, first, second = albums
    for album in (first, second):
        add(client, album, job)
    assert mark(client, job).status_code == 200

    def fail(job_id):
        raise OSError("cannot purge images")

    monkeypatch.setattr(service.images, "delete", fail)
    caplog.set_level(logging.WARNING, logger="waifu_api.jobs")
    assert client.delete(f"/jobs/{job}").status_code == 204
    # The record, its memberships and its favorites went first, so the job is gone for the user.
    assert service.store.get(job) is None
    for album in (first, second):
        assert client.get(f"/albums/{album}/items").json() == []
    assert favorite_rows(service) == []
    assert client.get(f"/jobs/{job}/images/0").status_code == 404
    # Its files stay behind, stray, and the failure is logged.
    assert (service.images.root / job / "0.png").exists()
    assert f"Deleted job {job} but could not remove its files" in caplog.text


def test_album_delete_keeps_job_and_image(albums):
    client, service, _, job, first, _ = albums
    add(client, first, job)
    assert client.delete(f"/albums/{first}").status_code == 204
    assert client.get(f"/albums/{first}/items").status_code == 404
    assert client.get(f"/jobs/{job}/albums").json() == []
    assert service.store.get(job) is not None
    assert client.get(f"/jobs/{job}/images/0").status_code == 200


def album_requests(client, album, job):
    return [
        client.patch(f"/albums/{album}", json={"name": "changed"}),
        client.get(f"/albums/{album}/items"),
        add(client, album, job),
        set_cover(client, album, job),
        client.delete(f"/albums/{album}/cover"),
        client.delete(f"/albums/{album}/items/{job}/0"),
        client.delete(f"/albums/{album}"),
    ]


def set_cover(client, album, job, index=0):
    return client.put(
        f"/albums/{album}/cover", json={"job_id": job, "image_index": index}
    )


def cover_of(client, album):
    (listed,) = [a for a in client.get("/albums").json() if a["id"] == album]
    cover = listed["cover"]
    return None if cover is None else (cover["job_id"], cover["image_index"])


def stored_cover(service, album):
    with service.store.albums.connection() as db:
        return tuple(
            db.execute(
                "SELECT cover_job_id, cover_image_index FROM albums WHERE id = ?",
                (album,),
            ).fetchone()
        )


def copy_job(service, job, new_id):
    record = service.store.get(job)
    service.store.create(replace(record, id=new_id, idempotency_key=None))
    return new_id


def test_album_cover_is_newest_item_until_one_is_chosen(albums):
    client, service, _, job, first, _ = albums
    other = copy_job(service, job, "other-job")
    empty = client.get("/albums").json()[0]
    assert empty["cover"] is None
    assert empty["updated_at"] == empty["created_at"]

    add(client, first, job)
    add(client, first, other)
    assert cover_of(client, first) == (other, 0), "the newest item is the cover"
    listed = client.get("/albums").json()[0]
    assert listed["cover"] == {
        "job_id": other,
        "image_index": 0,
        "url": f"/jobs/{other}/images/0",
        "thumbnail_url": f"/jobs/{other}/images/0/thumbnail",
        "width": None,
        "height": None,
    }
    newest = client.get(f"/albums/{first}/items").json()[0]
    assert listed["updated_at"] == newest["added_at"]

    chosen = set_cover(client, first, job)
    assert chosen.status_code == 200
    assert chosen.json()["cover"]["job_id"] == job
    assert cover_of(client, first) == (job, 0)
    assert stored_cover(service, first) == (job, 0)

    cleared = client.delete(f"/albums/{first}/cover")
    assert cleared.status_code == 200
    assert cleared.json()["cover"]["job_id"] == other
    assert stored_cover(service, first) == (None, None)


def test_trashed_cover_falls_back_and_returns_on_restore(albums):
    client, service, _, job, first, _ = albums
    other = copy_job(service, job, "other-job")
    add(client, first, job)
    add(client, first, other)
    assert set_cover(client, first, job).status_code == 200

    assert client.post(f"/jobs/{job}/trash").status_code == 200
    assert cover_of(client, first) == (other, 0), "a trashed cover falls back"
    assert client.post(f"/jobs/{other}/trash").status_code == 200
    assert cover_of(client, first) is None, "an album of trashed images has none"

    assert client.post(f"/jobs/{other}/restore").status_code == 200
    assert cover_of(client, first) == (other, 0)
    assert client.post(f"/jobs/{job}/restore").status_code == 200
    assert cover_of(client, first) == (job, 0), "the chosen cover returns on restore"


def test_removing_or_deleting_the_cover_item_clears_the_chosen_cover(albums):
    client, service, _, job, first, second = albums
    other = copy_job(service, job, "other-job")
    newest = copy_job(service, job, "newest-job")
    for item in (job, other, newest):
        add(client, first, item)
    assert set_cover(client, first, job).status_code == 200

    assert client.delete(f"/albums/{first}/items/{other}/0").status_code == 204
    assert cover_of(client, first) == (job, 0), "removing another item keeps it"
    assert client.delete(f"/albums/{first}/items/{job}/0").status_code == 204
    assert stored_cover(service, first) == (None, None)
    assert cover_of(client, first) == (newest, 0)
    # Re-adding the old cover must not bring the choice back.
    add(client, first, job)
    client.delete(f"/albums/{first}/items/{newest}/0")
    add(client, first, newest)
    assert cover_of(client, first) == (newest, 0)

    for album in (first, second):
        add(client, album, other)
        assert set_cover(client, album, other).status_code == 200
    assert client.delete(f"/jobs/{other}").status_code == 204
    for album in (first, second):
        assert stored_cover(service, album) == (None, None)
    assert cover_of(client, first) == (newest, 0)
    assert cover_of(client, second) is None


def test_start_clears_covers_whose_membership_is_gone(albums):
    client, service, _, job, first, second = albums
    other = copy_job(service, job, "other-job")
    for album, item in ((first, job), (second, other)):
        add(client, album, item)
        assert set_cover(client, album, item).status_code == 200
    assert client.post(f"/jobs/{other}/trash").status_code == 200
    # A version 2 build removes the membership but knows nothing of covers.
    with sqlite3.connect(service.store.path) as db:
        db.execute("DELETE FROM album_items WHERE album_id = ?", (first,))
    db.close()

    SqliteJobStore(service.store.path)

    assert stored_cover(service, first) == (None, None)
    assert stored_cover(service, second) == (other, 0), "a trashed cover is kept"
    add(client, first, job)
    newest = copy_job(service, job, "newest-job")
    add(client, first, newest)
    assert cover_of(client, first) == (newest, 0), "the old choice does not return"
    assert client.post(f"/jobs/{other}/restore").status_code == 200
    assert cover_of(client, second) == (other, 0)


def test_set_cover_requires_a_visible_item_of_the_album(albums):
    client, service, _, job, first, second = albums
    other = copy_job(service, job, "other-job")
    add(client, second, job)
    add(client, first, other)

    for album, item, index in [
        (first, job, 0),
        (first, other, 1),
        (first, "unknown", 0),
    ]:
        response = set_cover(client, album, item, index)
        assert response.status_code == 404
        assert response.json()["code"] == "album_cover_not_member"
    missing = set_cover(client, "unknown", job)
    assert missing.status_code == 404
    assert missing.json()["code"] == "album_not_found"
    assert client.delete("/albums/unknown/cover").json()["code"] == "album_not_found"

    assert client.post(f"/jobs/{other}/trash").status_code == 200
    trashed = set_cover(client, first, other)
    assert trashed.status_code == 404
    assert trashed.json()["code"] == "album_cover_not_member"
    assert stored_cover(service, first) == (None, None)
    for body in ({"job_id": job}, {"job_id": job, "image_index": "x"}):
        response = client.put(f"/albums/{first}/cover", json=body)
        assert response.status_code == 422


def test_cover_image_index_is_bounded(albums):
    client, _, _, job, first, _ = albums
    add(client, first, job)
    for index in (-1, 2**31, 2**63, 2**64):
        response = set_cover(client, first, job, index)
        assert response.status_code == 422, index
        assert response.json()["code"] == "validation_error"
        assert response.json()["detail"][0]["loc"] == ["body", "image_index"]
    largest = set_cover(client, first, job, 2**31 - 1)
    assert largest.status_code == 404
    assert largest.json()["code"] == "album_cover_not_member"


def test_cover_routes_and_sorting_are_scoped_to_the_principal(albums):
    client, service, app, job, first, _ = albums
    add(client, first, job)
    assert set_cover(client, first, job).status_code == 200
    app.dependency_overrides[require_principal] = lambda: Principal(name="other")
    for sort in ("created", "name", "updated"):
        assert client.get("/albums", params={"sort": sort}).json() == []
    own = client.post("/albums", json={"name": "own"}).json()["id"]
    for response in (
        set_cover(client, first, job),
        client.delete(f"/albums/{first}/cover"),
    ):
        assert response.status_code == 404
        assert response.json()["code"] == "album_not_found"
    assert set_cover(client, own, job).json()["code"] == "album_cover_not_member"
    assert stored_cover(service, first) == (job, 0)
    assert [a["id"] for a in client.get("/albums").json()] == [own]


def set_times(service, albums=(), items=(), changed=()):
    with service.store.albums.connection() as db:
        for album, created_at in albums:
            db.execute(
                "UPDATE albums SET created_at = ? WHERE id = ?", (created_at, album)
            )
        for album, added_at in items:
            db.execute(
                "UPDATE album_items SET added_at = ? WHERE album_id = ?",
                (added_at, album),
            )
        for album, changed_at in changed:
            db.execute(
                "UPDATE albums SET items_changed_at = ? WHERE id = ?",
                (changed_at, album),
            )


def listed_ids(client, sort=None):
    params = {} if sort is None else {"sort": sort}
    response = client.get("/albums", params=params)
    assert response.status_code == 200
    return [album["id"] for album in response.json()]


def updated_at(client, album):
    return {a["id"]: a for a in client.get("/albums").json()}[album]["updated_at"]


def test_album_list_sorts_by_creation_name_or_latest_membership_change(albums):
    client, service, _, job, first, second = albums
    beta = client.post("/albums", json={"name": "Beta"}).json()["id"]
    set_times(
        service,
        albums=[(first, "2001-01-01"), (second, "2001-01-02"), (beta, "2001-01-03")],
    )
    assert listed_ids(client) == listed_ids(client, "created") == [first, second, beta]
    assert listed_ids(client, "name") == [beta, first, second]
    assert updated_at(client, beta) == "2001-01-03", "no change yet: its creation"

    add(client, first, job)
    add(client, second, job)
    set_times(
        service,
        items=[(first, "2001-01-10"), (second, "2001-01-10")],
        changed=[(first, "2001-02-01"), (second, "2001-03-01")],
    )
    assert listed_ids(client, "updated") == [second, first, beta]
    assert updated_at(client, second) == "2001-03-01"
    assert add(client, first, job).status_code == 204
    assert listed_ids(client, "updated") == [second, first, beta], (
        "adding an image already in the album changes nothing"
    )

    assert client.patch(f"/albums/{first}", json={"name": "renamed"}).status_code == 200
    assert listed_ids(client, "updated") == [second, first, beta], (
        "renames do not count"
    )
    assert client.delete(f"/albums/{first}/items/{job}/0").status_code == 204
    assert listed_ids(client, "updated") == [first, second, beta], (
        "removing an album's last image makes it the most recently updated"
    )

    other = copy_job(service, job, "other-job")
    add(client, beta, other)
    set_times(service, items=[(beta, "2001-01-04")], changed=[(beta, "2001-01-04")])
    assert listed_ids(client, "updated")[-1] == beta
    assert client.delete(f"/jobs/{other}").status_code == 204
    assert listed_ids(client, "updated")[0] == beta, "deleting a job counts"

    purged = copy_job(service, job, "purged-job")
    add(client, second, purged)
    set_times(service, items=[(second, "2001-01-04")], changed=[(second, "2001-01-04")])
    assert client.post(f"/jobs/{purged}/trash").status_code == 200
    assert listed_ids(client, "updated")[-1] == second, "trashing does not count"
    assert service.purge_expired(datetime.now(UTC) + timedelta(days=1)) == 1
    assert listed_ids(client, "updated")[0] == second, "purging from trash counts"

    set_times(
        service,
        albums=[(first, "2001-01-05"), (second, "2001-01-05"), (beta, "2001-01-04")],
        changed=[(first, "2001-01-05"), (second, "2001-01-05"), (beta, "2001-01-04")],
    )
    assert listed_ids(client, "updated") == [*sorted([first, second]), beta], (
        "ties are broken by creation, then id"
    )

    for sort in ("recent", "", "CREATED"):
        response = client.get("/albums", params={"sort": sort})
        assert response.status_code == 422
        assert response.json()["code"] == "validation_error"


def test_albums_unchanged_since_the_upgrade_derive_updated_at(albums):
    client, service, _, job, first, second = albums
    add(client, first, job)
    set_times(
        service,
        albums=[(first, "2001-01-01"), (second, "2001-01-02")],
        items=[(first, "2001-02-01")],
        changed=[(first, None), (second, None)],
    )
    assert updated_at(client, first) == "2001-02-01", "the latest added_at"
    assert updated_at(client, second) == "2001-01-02", "no items: its creation"
    assert listed_ids(client, "updated") == [first, second]


def test_updated_at_is_the_later_of_change_time_and_latest_addition(albums):
    client, service, _, job, first, second = albums
    other = copy_job(service, job, "other-job")
    for album in (first, second):
        add(client, album, job)
    set_times(
        service,
        items=[(first, "2001-01-05"), (second, "2001-01-05")],
        changed=[(first, "2001-02-01"), (second, "2001-03-01")],
    )
    assert updated_at(client, first) == "2001-02-01", "a later removal wins"
    assert listed_ids(client, "updated")[:2] == [second, first]
    # A version 2 build adds an image without recording the change time.
    with sqlite3.connect(service.store.path) as db:
        db.execute(
            "INSERT INTO album_items VALUES (?, ?, 0, '2001-04-01')", (first, other)
        )
    db.close()

    assert updated_at(client, first) == "2001-04-01", "a later addition wins"
    assert listed_ids(client, "updated")[:2] == [first, second]
    # A version 2 build's removal leaves no trace to date it by.
    with sqlite3.connect(service.store.path) as db:
        db.execute("DELETE FROM album_items WHERE album_id = ?", (second,))
    db.close()

    assert updated_at(client, second) == "2001-03-01", "the removal is not seen"


def test_cross_principal_and_unknown_albums_are_not_found(albums):
    client, _, app, job, first, _ = albums
    add(client, first, job)
    app.dependency_overrides[require_principal] = lambda: Principal(name="other")
    assert client.get("/albums").json() == []
    assert client.post("/albums", json={"name": "first"}).status_code == 201
    for album in (first, "unknown"):
        assert all(r.status_code == 404 for r in album_requests(client, album, job))
    for job_id in (job, "unknown"):
        assert client.get(f"/jobs/{job_id}/albums").status_code == 404


def test_put_rejects_unknown_album_job_other_principal_and_invalid_index(albums):
    client, service, _, job, first, _ = albums
    assert add(client, "unknown", job).status_code == 404
    assert add(client, first, "unknown").status_code == 404
    assert add(client, first, job, -1).status_code == 404
    assert (
        add(client, first, job, service.store.get(job).image_count).status_code == 404
    )
    service.store.update(job, principal="other")
    assert add(client, first, job).status_code == 404
    assert client.get(f"/jobs/{job}/albums").status_code == 404


def test_album_names_are_trimmed_validated_and_unique_per_principal(albums):
    client, _, app, _, first, second = albums
    for name in ("", "   ", "x" * 65, 12, None):
        assert client.post("/albums", json={"name": name}).status_code == 422
        assert client.patch(f"/albums/{first}", json={"name": name}).status_code == 422
    response = client.patch(f"/albums/{first}", json={"name": "  renamed  "})
    assert response.status_code == 200
    assert response.json()["name"] == "renamed"
    assert client.post("/albums", json={"name": " renamed "}).status_code == 409
    assert client.post("/albums", json={"name": " RENAMED "}).status_code == 409
    assert (
        client.patch(f"/albums/{second}", json={"name": "ReNaMeD"}).status_code == 409
    )
    assert (
        client.patch(f"/albums/{second}", json={"name": "renamed"}).status_code == 409
    )
    assert client.patch(f"/albums/{first}", json={"name": "renamed"}).status_code == 200
    renamed = client.patch(f"/albums/{first}", json={"name": "RENAMED"})
    assert renamed.status_code == 200
    assert renamed.json()["name"] == "RENAMED"
    assert client.post("/albums", json={"name": "x" * 64}).status_code == 201
    app.dependency_overrides[require_principal] = lambda: Principal(name="other")
    assert client.post("/albums", json={"name": "renamed"}).status_code == 201


def test_put_is_idempotent(albums):
    client, _, _, job, first, _ = albums
    assert add(client, first, job).status_code == 204
    before = client.get(f"/albums/{first}/items").json()
    assert add(client, first, job).status_code == 204
    assert client.get(f"/albums/{first}/items").json() == before
    assert client.get("/albums").json()[0]["item_count"] == 1


def test_every_album_route_requires_principal(albums):
    client, _, app, job, first, _ = albums

    def refuse():
        raise HTTPException(401, "refused")

    app.dependency_overrides[require_principal] = refuse
    responses = album_requests(client, first, job) + [
        client.get("/albums"),
        client.get("/albums", params={"sort": "updated"}),
        client.post("/albums", json={"name": "new"}),
        client.get(f"/jobs/{job}/albums"),
        client.put(f"/jobs/{job}/images/0/favorite"),
        client.delete(f"/jobs/{job}/images/0/favorite"),
        client.get("/favorites"),
    ]
    assert all(r.status_code == 401 for r in responses)


def test_albums_upgrade_existing_database_and_survive_restart(albums):
    client, service, _, job, first, _ = albums
    add(client, first, job)
    from waifu_api.albums import AlbumService, AlbumStore

    restored = AlbumService(AlbumStore(service.store.path), service.store)
    assert [a.name for a in restored.list("local")] == ["first", "second"]
    assert restored.items("local", first)[0].job_id == job


def test_album_and_item_ordering(albums):
    client, service, _, job, first, second = albums
    assert [a["id"] for a in client.get("/albums").json()] == [first, second]
    record = service.store.get(job)
    service.store.create(replace(record, id="second-job", idempotency_key=None))
    add(client, first, job)
    add(client, first, "second-job")
    assert [i["job_id"] for i in client.get(f"/albums/{first}/items").json()] == [
        "second-job",
        job,
    ]


@contextmanager
def observed_connection(original, before_execute, *, no_wait=False):
    with original() as db:
        if no_wait:
            db.execute("PRAGMA busy_timeout = 0")

        class ObservedConnection:
            def execute(self, statement, parameters=()):
                before_execute(statement)
                return db.execute(statement, parameters)

        yield ObservedConnection()


def assert_no_dangling_items(service):
    with service.store.albums.connection() as db:
        assert (
            db.execute(
                """SELECT COUNT(*) FROM album_items i
            LEFT JOIN jobs j ON j.id = i.job_id WHERE j.id IS NULL"""
            ).fetchone()[0]
            == 0
        )


def test_job_delete_during_tagging_cannot_leave_dangling_item(albums, monkeypatch):
    client, service, _, job, first, _ = albums
    original_jobs = service.store._connection
    monkeypatch.setattr(
        service.store,
        "_connection",
        lambda: observed_connection(original_jobs, lambda sql: None, no_wait=True),
    )
    attempts = []

    def delete_after_validation(statement):
        if statement.startswith("INSERT OR IGNORE INTO album_items"):
            attempts.append(job)
            try:
                service.store.delete(job)
            except sqlite3.OperationalError as exc:
                assert exc.sqlite_errorcode == sqlite3.SQLITE_BUSY

    original_albums = service.store.albums.connection
    monkeypatch.setattr(
        service.store.albums,
        "connection",
        lambda: observed_connection(original_albums, delete_after_validation),
    )
    # Try deleting after validation, immediately before the insert. A separate
    # writer cannot pass an in-progress tagging transaction.
    assert add(client, first, job).status_code in {204, 404}
    assert attempts == [job]
    if service.store.get(job) is not None:
        assert service.store.delete(job)
    assert_no_dangling_items(service)
    assert client.get(f"/albums/{first}/items").json() == []


def test_failed_job_record_delete_keeps_memberships_and_favorites(albums, monkeypatch):
    client, service, _, job, first, _ = albums
    add(client, first, job)
    assert mark(client, job).status_code == 200
    favorites = favorite_rows(service)
    original = service.store._connection

    def fail_record_delete(statement):
        if statement.startswith("DELETE FROM jobs"):
            raise sqlite3.OperationalError("record delete failed")

    monkeypatch.setattr(
        service.store,
        "_connection",
        lambda: observed_connection(original, fail_record_delete),
    )
    assert client.delete(f"/jobs/{job}").status_code == 500
    monkeypatch.setattr(service.store, "_connection", original)

    assert service.store.get(job) is not None
    assert favorite_rows(service) == favorites, "favorites go with the record"
    assert stored_items(service) == [(first, job, 0)], "so do memberships"
    # The files are removed only after the record, so a failed record delete keeps them.
    assert (service.images.root / job / "0.png").exists()
    assert client.get(f"/jobs/{job}/images/0").status_code == 200


def stored_items(service):
    with service.store.albums.connection() as db:
        return [
            tuple(row)
            for row in db.execute(
                "SELECT album_id, job_id, image_index FROM album_items"
            )
        ]


def test_tagging_during_job_delete_cannot_leave_dangling_item(albums, monkeypatch):
    client, service, _, job, first, _ = albums
    assert add(client, first, job).status_code == 204
    album_service = AlbumService(service.store.albums, service.store)
    original_albums = service.store.albums.connection
    monkeypatch.setattr(
        service.store.albums,
        "connection",
        lambda: observed_connection(original_albums, lambda sql: None, no_wait=True),
    )
    attempts = []

    def tag_after_item_purge(statement):
        if statement.startswith("DELETE FROM jobs"):
            attempts.append(job)
            try:
                album_service.add("local", first, job, 0)
            except sqlite3.OperationalError as exc:
                assert exc.sqlite_errorcode == sqlite3.SQLITE_BUSY
            except AlbumNotFound:
                pass

    original_jobs = service.store._connection
    monkeypatch.setattr(
        service.store,
        "_connection",
        lambda: observed_connection(original_jobs, tag_after_item_purge),
    )
    # Try tagging after the item purge, immediately before record deletion.
    assert client.delete(f"/jobs/{job}").status_code == 204
    assert attempts == [job]
    assert service.store.get(job) is None
    assert_no_dangling_items(service)
    assert client.get(f"/albums/{first}/items").json() == []


def test_album_service_raises_domain_errors(albums):
    _, service, _, _, _, _ = albums
    album_service = AlbumService(service.store.albums, service.store)
    with pytest.raises(AlbumNotFound, match="album not found"):
        album_service.get("local", "unknown")
    with pytest.raises(DuplicateAlbumName, match="album name already exists"):
        album_service.save("local", "first")
    for name in ("   ", "x" * 65):
        with pytest.raises(InvalidAlbumName):
            album_service.save("local", name)


@pytest.mark.parametrize(
    ("error", "status", "code"),
    [
        (AlbumNotFound, 404, "album_not_found"),
        (DuplicateAlbumName, 409, "album_name_conflict"),
        (InvalidAlbumName, 422, "invalid_album_name"),
    ],
)
def test_album_domain_errors_map_to_http(albums, error, status, code):
    client, _, app, _, _, _ = albums

    class RefusingAlbums:
        def save(self, principal, name):
            raise error("domain error")

    app.dependency_overrides[provide_albums] = RefusingAlbums
    response = client.post("/albums", json={"name": "valid"})
    assert response.status_code == status
    assert response.json() == {"detail": "domain error", "code": code}


@pytest.mark.parametrize("method", ["POST", "PATCH"])
@pytest.mark.parametrize(
    ("name", "error_type"),
    [("   ", "string_too_short"), ("x" * 65, "string_too_long"), (12, "string_type")],
)
def test_invalid_album_name_real_routes_return_validation_list(
    albums, method, name, error_type
):
    client, _, _, _, first, _ = albums
    path = "/albums" if method == "POST" else f"/albums/{first}"
    response = client.request(method, path, json={"name": name})
    assert response.status_code == 422
    body = response.json()
    assert set(body) == {"detail", "code"}
    assert body["code"] == "validation_error"
    assert isinstance(body["detail"], list)
    assert len(body["detail"]) == 1
    assert body["detail"][0]["loc"] == ["body", "name"]
    assert body["detail"][0]["type"] == error_type
    assert isinstance(body["detail"][0]["msg"], str)


def pre_album_database(tmp_path):
    database = tmp_path / "api.sqlite"
    connection = sqlite3.connect(database)
    try:
        with connection:
            connection.executescript("""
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
                    updated_at TEXT NOT NULL,
                    image_count INTEGER NOT NULL DEFAULT 0,
                    preset TEXT
                );
                INSERT INTO jobs VALUES (
                    'legacy-job', 'local', 'txt2img', 1, '{}', NULL, 'legacy-hash',
                    NULL, 'succeeded', NULL, NULL,
                    '2026-10-01T00:00:00+00:00', '2026-10-01T00:00:00+00:00', 1, NULL
                );
            """)
            assert connection.execute(
                "SELECT name FROM sqlite_master WHERE type = 'table'"
            ).fetchall() == [("jobs",)]
            original_job = connection.execute("SELECT * FROM jobs").fetchone()
    finally:
        connection.close()
    return database, original_job


def test_pre_album_database_upgrades_keeps_job_and_supports_tagging_and_delete(
    tmp_path, fake_comfyui
):
    database, original_job = pre_album_database(tmp_path)
    service = _service(tmp_path, fake_comfyui)
    assert service.store.path == database
    assert service.store.get("legacy-job").principal == "local"
    with service.store.albums.connection() as db:
        tables = {
            r["name"]
            for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
        }
        assert {"jobs", "albums", "album_items"} <= tables
        assert tuple(db.execute("SELECT * FROM jobs").fetchone()) == (
            *original_job,
            None,
            None,
            None,
        )
    service.images.put("legacy-job", 0, b"legacy image")
    with TestClient(create_app(service)) as client:
        created = client.post("/albums", json={"name": "upgraded"})
        assert created.status_code == 201
        album = created.json()["id"]
        assert add(client, album, "legacy-job").status_code == 204
        assert client.get(f"/albums/{album}/items").json()[0]["job_id"] == "legacy-job"
        assert client.get("/jobs/legacy-job/images/0").content == b"legacy image"
        assert client.delete("/jobs/legacy-job").status_code == 204
        assert service.store.get("legacy-job") is None
        assert service.images.get("legacy-job", 0) is None
        assert client.get(f"/albums/{album}/items").json() == []
        assert_no_dangling_items(service)


def test_round_one_database_gains_case_insensitive_album_names(tmp_path, fake_comfyui):
    database, _ = pre_album_database(tmp_path)
    connection = sqlite3.connect(database)
    try:
        with connection:
            connection.executescript("""
                CREATE TABLE albums (
                    id TEXT PRIMARY KEY, principal TEXT NOT NULL,
                    name TEXT NOT NULL, created_at TEXT NOT NULL,
                    UNIQUE (principal, name)
                );
                CREATE TABLE album_items (
                    album_id TEXT NOT NULL, job_id TEXT NOT NULL,
                    image_index INTEGER NOT NULL, added_at TEXT NOT NULL,
                    PRIMARY KEY (album_id, job_id, image_index)
                );
                INSERT INTO albums VALUES ('legacy-album', 'local', 'Cats', '2026-10-01');
                INSERT INTO album_items VALUES ('legacy-album', 'legacy-job', 0, '2026-10-01');
            """)
    finally:
        connection.close()
    service = _service(tmp_path, fake_comfyui)
    app = create_app(service)
    with TestClient(app) as client:
        existing = client.get("/albums").json()
        assert len(existing) == 1
        assert existing[0]["name"] == "Cats"
        assert existing[0]["item_count"] == 1
        assert service.store.get("legacy-job") is not None
        assert client.post("/albums", json={"name": "cats"}).status_code == 409
        other = client.post("/albums", json={"name": "Dogs"}).json()["id"]
        assert (
            client.patch(f"/albums/{other}", json={"name": "CATS"}).status_code == 409
        )
        assert (
            client.patch("/albums/legacy-album", json={"name": "cAtS"}).status_code
            == 200
        )
        app.dependency_overrides[require_principal] = lambda: Principal(name="other")
        assert client.post("/albums", json={"name": "cats"}).status_code == 201
    reopened = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(reopened)) as client:
        assert client.post("/albums", json={"name": "CATS"}).status_code == 409
        assert (
            client.get("/albums/legacy-album/items").json()[0]["job_id"] == "legacy-job"
        )


@pytest.mark.parametrize(
    "name, collision", [("Écran", "écran"), ("Straße", "STRASSE"), ("é", "e\u0301")]
)
def test_unicode_album_names_are_unique_per_principal(albums, name, collision):
    client, service, app, _, _, second = albums
    created = client.post("/albums", json={"name": name})
    assert created.status_code == 201
    album_id = created.json()["id"]
    assert client.post("/albums", json={"name": collision}).status_code == 409
    assert (
        client.patch(f"/albums/{second}", json={"name": collision}).status_code == 409
    )
    renamed = client.patch(f"/albums/{album_id}", json={"name": collision})
    assert renamed.status_code == 200
    assert renamed.json()["name"] == collision
    with service.store.albums.connection() as db:
        import unicodedata

        assert (
            db.execute(
                "SELECT name_key FROM albums WHERE id = ?", (album_id,)
            ).fetchone()[0]
            == unicodedata.normalize("NFC", name).casefold()
        )
    app.dependency_overrides[require_principal] = lambda: Principal(name="other")
    assert client.post("/albums", json={"name": collision}).status_code == 201


def previous_album_schema(database):
    with sqlite3.connect(database) as db:
        db.executescript("""
            CREATE TABLE albums (
                id TEXT PRIMARY KEY, principal TEXT NOT NULL,
                name TEXT NOT NULL, created_at TEXT NOT NULL,
                UNIQUE (principal, name)
            );
            CREATE TABLE album_items (
                album_id TEXT NOT NULL, job_id TEXT NOT NULL,
                image_index INTEGER NOT NULL, added_at TEXT NOT NULL,
                PRIMARY KEY (album_id, job_id, image_index)
            );
            CREATE INDEX album_items_job ON album_items(job_id);
            CREATE UNIQUE INDEX albums_principal_name_nocase
            ON albums(principal, name COLLATE NOCASE);
        """)
        # Insertion order disagrees with both timestamp and id order.
        rows = [
            ("c", "local", "e\u0301cran", "2026-10-02"),
            ("b", "local", "écran", "2026-10-01"),
            ("a", "local", "Écran", "2026-10-01"),
            ("reserved", "local", "Écran (2)", "2026-10-03"),
            ("other", "other", "écran", "2026-10-01"),
            ("long-b", "local", "é" * 64, "2026-10-02"),
            ("long-a", "local", "É" * 64, "2026-10-01"),
            ("nfc-b", "local", "e\u0301", "2026-10-02"),
            ("nfc-a", "local", "é", "2026-10-01"),
            ("fold-b", "local", "STRASSE", "2026-10-02"),
            ("fold-a", "local", "Straße", "2026-10-01"),
        ]
        db.executemany("INSERT INTO albums VALUES (?, ?, ?, ?)", rows)
        items = [(row[0], "legacy-job", 0, row[3]) for row in rows]
        db.executemany("INSERT INTO album_items VALUES (?, ?, ?, ?)", items)
    return rows, items


def album_schema(database):
    with sqlite3.connect(database) as db:
        return {
            table: (
                db.execute(f"PRAGMA table_info({table})").fetchall(),
                sorted(db.execute(f"PRAGMA index_list({table})").fetchall()),
            )
            for table in ("albums", "album_items")
        }


def album_snapshot(database):
    with sqlite3.connect(database) as db:
        return (
            db.execute("SELECT * FROM albums ORDER BY id").fetchall(),
            db.execute("SELECT * FROM album_items ORDER BY album_id").fetchall(),
        )


def test_unicode_album_migration_preserves_data_and_schema(tmp_path, fake_comfyui):
    import unicodedata

    database, original_job = pre_album_database(tmp_path)
    rows, items = previous_album_schema(database)
    service = _service(tmp_path, fake_comfyui)
    with sqlite3.connect(database) as db:
        upgraded = db.execute("SELECT * FROM albums ORDER BY id").fetchall()
        names = {row[0]: row[2] for row in upgraded}
        assert names == {
            "a": "Écran",
            "b": "écran (3)",
            "c": "e\u0301cran (4)",
            "reserved": "Écran (2)",
            "other": "écran",
            "long-a": "É" * 64,
            "long-b": "é" * 60 + " (2)",
            "nfc-a": "é",
            "nfc-b": "e\u0301 (2)",
            "fold-a": "Straße",
            "fold-b": "STRASSE (2)",
        }
        assert len(upgraded) == len(rows)
        for album_id, principal, name, created_at, name_key, *cover in upgraded:
            original = next(row for row in rows if row[0] == album_id)
            assert (principal, created_at) == (original[1], original[3])
            assert cover == [None, None, None], (
                "the version 3 columns are not backfilled"
            )
            assert name_key == unicodedata.normalize("NFC", name).casefold()
            assert len(name) <= 64
        assert db.execute(
            "SELECT * FROM album_items ORDER BY album_id"
        ).fetchall() == sorted(items)
        assert db.execute("SELECT * FROM jobs").fetchone() == (
            *original_job,
            None,
            None,
            None,
        )
        with pytest.raises(sqlite3.IntegrityError):
            db.execute(
                "INSERT INTO albums (id, principal, name, created_at, name_key) VALUES (?, ?, ?, ?, ?)",
                ("duplicate", "local", "ÉCRAN", "now", "écran"),
            )
    fresh = tmp_path / "fresh.sqlite"
    AlbumStore(fresh)
    schema = album_schema(database)
    assert schema == album_schema(fresh)
    indexes = {row[1] for row in schema["albums"][1]}
    assert "albums_principal_name_key" in indexes
    assert "albums_principal_name_nocase" not in indexes
    before = album_snapshot(database)
    AlbumStore(database)
    AlbumStore(database)
    assert album_snapshot(database) == before
    assert album_schema(database) == schema
    with TestClient(create_app(service)) as client:
        assert client.post("/albums", json={"name": "ÉCRAN"}).status_code == 409
        assert client.get("/albums/a/items").json()[0]["job_id"] == "legacy-job"
        assert client.post("/albums", json={"name": "new"}).status_code == 201


def test_unicode_album_migration_rolls_back_on_failure(tmp_path, monkeypatch):
    database = tmp_path / "legacy.sqlite"
    previous_album_schema(database)
    schema = album_schema(database)
    before = album_snapshot(database)

    def fail_index(connection, statement, *args):
        if "CREATE UNIQUE INDEX IF NOT EXISTS albums_principal_name_key" in statement:
            raise RuntimeError("index creation failed")
        return sqlite3.Connection.execute(connection, statement, *args)

    class FailingConnection(sqlite3.Connection):
        execute = fail_index

    original_connect = sqlite3.connect
    with monkeypatch.context() as patch:
        patch.setattr(
            sqlite3,
            "connect",
            lambda *args, **kwargs: original_connect(
                *args, **kwargs, factory=FailingConnection
            ),
        )
        with pytest.raises(RuntimeError, match="index creation failed"):
            AlbumStore(database)
    assert album_schema(database) == schema
    assert album_snapshot(database) == before
    AlbumStore(database)
    assert album_schema(database) != schema


def test_every_connection_enables_secure_delete(tmp_path, monkeypatch) -> None:
    connect = sqlite3.connect

    def initially_insecure(*args, **kwargs):
        db = connect(*args, **kwargs)
        db.execute("PRAGMA secure_delete = OFF")
        return db

    monkeypatch.setattr(sqlite3, "connect", initially_insecure)
    store = AlbumStore(tmp_path / "secure.sqlite")
    for _ in range(2):
        with store.connection() as db:
            assert db.execute("PRAGMA secure_delete").fetchone()[0] == 1, (
                "every fresh connection must enable secure_delete"
            )
            db.execute("PRAGMA secure_delete = OFF")


def mark(client, job, index=0):
    return client.put(f"/jobs/{job}/images/{index}/favorite")


def unmark(client, job, index=0):
    return client.delete(f"/jobs/{job}/images/{index}/favorite")


def favorite_rows(service):
    with service.store.albums.connection() as db:
        return [
            tuple(row)
            for row in db.execute(
                "SELECT principal, job_id, image_index, created_at FROM favorites"
                " ORDER BY rowid"
            )
        ]


def listed_favorites(client, **params):
    response = client.get("/favorites", params=params)
    assert response.status_code == 200, response.text
    return [(item["job_id"], item["image_index"]) for item in response.json()]


def multi_image_job(service, job, new_id, image_count=3):
    record = service.store.get(job)
    service.store.create(
        replace(record, id=new_id, idempotency_key=None, image_count=image_count)
    )
    return new_id


def test_favorite_put_and_delete_are_idempotent(albums):
    client, service, _, job, _, _ = albums
    state = {"job_id": job, "image_index": 0, "favorite": True}
    first = mark(client, job)
    assert (first.status_code, first.json()) == (200, state)
    stored = favorite_rows(service)
    again = mark(client, job)
    assert (again.status_code, again.json()) == (200, state)
    assert favorite_rows(service) == stored, "a repeated mark keeps the first time"
    assert len(stored) == 1

    state["favorite"] = False
    for _ in range(2):
        response = unmark(client, job)
        assert (response.status_code, response.json()) == (200, state)
        assert favorite_rows(service) == []
    assert client.get("/favorites").json() == []


def test_favorites_are_scoped_to_the_principal(albums):
    client, service, app, job, _, _ = albums
    theirs = copy_job(service, job, "their-job")
    service.store.update(theirs, principal="other")
    assert mark(client, job).status_code == 200

    app.dependency_overrides[require_principal] = lambda: Principal(name="other")
    assert client.get("/favorites").json() == []
    for response in (mark(client, job), unmark(client, job)):
        assert response.status_code == 404
        assert response.json()["code"] == "job_not_found"
    assert mark(client, theirs).status_code == 200
    assert listed_favorites(client) == [(theirs, 0)]
    assert client.get(f"/jobs/{theirs}").json()["images"][0]["favorite"] is True

    app.dependency_overrides.pop(require_principal)
    assert listed_favorites(client) == [(job, 0)]
    assert unmark(client, theirs).status_code == 404
    assert [row[:3] for row in favorite_rows(service)] == [
        ("local", job, 0),
        ("other", theirs, 0),
    ]


def test_favorite_rejects_unknown_job_and_image_and_marking_a_trashed_job(albums):
    client, service, _, job, _, _ = albums
    count = service.store.get(job).image_count
    for request in (mark, unmark):
        missing = request(client, "unknown")
        assert (missing.status_code, missing.json()["code"]) == (404, "job_not_found")
        outside = request(client, job, count)
        assert (outside.status_code, outside.json()["code"]) == (
            404,
            "image_not_found",
        )
    assert favorite_rows(service) == []

    kept = copy_job(service, job, "kept-job")
    assert mark(client, kept).status_code == 200
    for trashed in (job, kept):
        assert client.post(f"/jobs/{trashed}/trash").status_code == 200
    refused = mark(client, job)
    assert (refused.status_code, refused.json()["code"]) == (404, "job_not_found")
    stored = favorite_rows(service)
    assert [row[1] for row in stored] == [kept]
    again = mark(client, kept)
    assert again.status_code == 200, "an existing mark answers as marked"
    assert again.json() == {"job_id": kept, "image_index": 0, "favorite": True}
    assert favorite_rows(service) == stored, "and keeps its favorited time"

    removed = unmark(client, kept)
    assert removed.status_code == 200
    assert removed.json() == {"job_id": kept, "image_index": 0, "favorite": False}
    assert favorite_rows(service) == [], "a trashed job's image can be unmarked"


def test_trashing_hides_favorites_and_restore_returns_them(albums):
    client, service, _, job, _, _ = albums
    other = copy_job(service, job, "other-job")
    for item in (job, other):
        assert mark(client, item).status_code == 200
    before = client.get("/favorites").json()
    stored = favorite_rows(service)

    assert client.post(f"/jobs/{job}/trash").status_code == 200
    assert listed_favorites(client) == [(other, 0)], "a trashed job's are hidden"
    assert favorite_rows(service) == stored, "the favorite is kept while trashed"
    assert client.get(f"/jobs/{job}").json()["images"][0]["favorite"] is True

    assert client.post(f"/jobs/{job}/restore").status_code == 200
    assert client.get("/favorites").json() == before, "restore brings it back"


def test_purging_or_deleting_a_job_removes_its_favorites(albums):
    client, service, _, job, _, _ = albums
    purged = copy_job(service, job, "purged-job")
    kept = copy_job(service, job, "kept-job")
    for item in (job, purged, kept):
        assert mark(client, item).status_code == 200

    assert client.delete(f"/jobs/{job}").status_code == 204
    assert [row[1] for row in favorite_rows(service)] == [purged, kept]

    assert client.post(f"/jobs/{purged}/trash").status_code == 200
    assert service.purge_expired(datetime.now(UTC) + timedelta(days=1)) == 1
    assert [row[1] for row in favorite_rows(service)] == [kept]
    assert listed_favorites(client) == [(kept, 0)]


def test_job_images_and_album_items_carry_favorite(albums):
    client, service, _, job, first, _ = albums
    several = multi_image_job(service, job, "several-job")
    for index in range(3):
        add(client, first, several, index)
    assert mark(client, several, 1).status_code == 200

    expected = [False, True, False]
    shown = client.get(f"/jobs/{several}").json()
    assert [image["favorite"] for image in shown["images"]] == expected
    (listed,) = [j for j in client.get("/jobs").json() if j["id"] == several]
    assert [image["favorite"] for image in listed["images"]] == expected
    trashed = client.post(f"/jobs/{several}/trash").json()
    assert [image["favorite"] for image in trashed["images"]] == expected
    restored = client.post(f"/jobs/{several}/restore").json()
    assert [image["favorite"] for image in restored["images"]] == expected
    assert client.get(f"/jobs/{job}").json()["images"][0]["favorite"] is False

    items = client.get(f"/albums/{first}/items").json()
    assert {item["image_index"]: item["favorite"] for item in items} == {
        0: False,
        1: True,
        2: False,
    }
    assert unmark(client, several, 1).status_code == 200
    items = client.get(f"/albums/{first}/items").json()
    assert not any(item["favorite"] for item in items)


def set_favorited_at(service, times):
    with service.store.albums.connection() as db:
        for (job_id, index), created_at in times.items():
            db.execute(
                "UPDATE favorites SET created_at = ? WHERE job_id = ? AND image_index = ?",
                (created_at, job_id, index),
            )


def page_of(client, **params):
    response = client.get("/favorites", params=params)
    assert response.status_code == 200, response.text
    return response.json()


def after(item):
    return {
        "before_favorited_at": item["favorited_at"],
        "before_job_id": item["job_id"],
        "before_image_index": item["image_index"],
    }


def ids(items):
    return [(item["job_id"], item["image_index"]) for item in items]


def tied_favorites(client, service, job):
    """Mark five images, three of them at one time, and return the listed order."""
    several = multi_image_job(service, job, "several-job")
    alpha = copy_job(service, job, "alpha-job")
    hidden = copy_job(service, job, "hidden-job")
    with service.store.albums.connection() as db:
        db.execute("INSERT INTO job_images VALUES (?, 2, 30, 40)", (several,))
    times = {
        (several, 0): "2026-01-01T00:00:00+00:00",
        (alpha, 0): "2026-01-02T00:00:00+00:00",
        (several, 1): "2026-01-02T00:00:00+00:00",
        (job, 0): "2026-01-03T00:00:00+00:00",
        (several, 2): "2026-01-02T00:00:00+00:00",
        (hidden, 0): "2026-01-04T00:00:00+00:00",
    }
    for item in times:
        assert mark(client, *item).status_code == 200
    set_favorited_at(service, times)
    assert client.post(f"/jobs/{hidden}/trash").status_code == 200
    # Ties list by job id, then image index, both descending.
    return [(job, 0), (several, 2), (several, 1), (alpha, 0), (several, 0)]


def test_favorites_list_order_pagination_and_trash_exclusion(albums):
    client, service, _, job, _, _ = albums
    order = tied_favorites(client, service, job)
    listed = page_of(client)
    assert ids(listed) == order, "newest favorited first, none trashed"
    assert listed[1] == {
        "job_id": "several-job",
        "image_index": 2,
        "url": "/jobs/several-job/images/2",
        "thumbnail_url": "/jobs/several-job/images/2/thumbnail",
        "width": 30,
        "height": 40,
        "favorite": True,
        "favorited_at": "2026-01-02T00:00:00+00:00",
    }

    pages, cursor = [], {}
    # Bounded so a cursor that repeats a row fails instead of looping.
    for _ in range(len(order) + 1):
        page = page_of(client, limit=2, **cursor)
        if not page:
            break
        pages.append(ids(page))
        cursor = after(page[-1])
    assert pages == [order[:2], order[2:4], order[4:]], (
        "pages split ties at their boundaries and list each favorite once"
    )

    for params in (
        {"limit": 0},
        {"limit": 101},
        {"before_job_id": job},
        {"before_image_index": 0},
        {"before_favorited_at": "2026-01-02T00:00:00+00:00"},
        {"before_job_id": job, "before_image_index": 0},
    ):
        response = client.get("/favorites", params=params)
        assert response.status_code == 422, params
        assert response.json()["code"] == "validation_error"
    assert len(page_of(client, limit=100)) == 5


def test_favorites_cursor_time_needs_an_offset_and_names_an_instant(albums):
    client, service, _, job, _, _ = albums
    order = tied_favorites(client, service, job)
    anchor = {"before_job_id": "several-job", "before_image_index": 2}
    assert (
        ids(page_of(client, before_favorited_at="2026-01-02T00:00:00+00:00", **anchor))
        == order[2:]
    )

    for same_instant in (
        "2026-01-02T00:00:00Z",
        "2026-01-02T08:00:00+08:00",
        "2026-01-02 00:00:00+00:00",
        "2026-01-02T00:00:00+0000",
        "2026-01-02T00:00:00+00",
    ):
        listed = page_of(client, before_favorited_at=same_instant, **anchor)
        assert ids(listed) == order[2:], f"{same_instant} is the anchor's own instant"

    for malformed in (
        "",
        "yesterday",
        "2026-01-02",
        "2026-01-02T00:00:00",
        "2026-13-02T00:00:00+00:00",
        "9999-12-31T23:59:59-23:59",
        "2026-01-02T00:00:00z",
    ):
        response = client.get(
            "/favorites", params={"before_favorited_at": malformed, **anchor}
        )
        assert response.status_code == 422, malformed
        assert response.json() == {
            "code": "validation_error",
            "detail": "before_favorited_at must be an ISO 8601 time with a UTC offset",
        }


def test_favorites_cursor_survives_removing_its_anchor(albums):
    client, service, _, job, _, _ = albums
    order = tied_favorites(client, service, job)

    first = page_of(client, limit=2)
    assert ids(first) == order[:2]
    assert unmark(client, *ids(first)[-1]).status_code == 200
    second = page_of(client, limit=2, **after(first[-1]))
    assert ids(second) == order[2:4], "unmarking the anchor keeps the next page"

    assert client.post(f"/jobs/{second[-1]['job_id']}/trash").status_code == 200
    third = page_of(client, limit=2, **after(second[-1]))
    assert ids(third) == order[4:], "trashing the anchor's job keeps the next page"

    seen = ids(first) + ids(second) + ids(third)
    assert sorted(seen) == sorted(order) and len(seen) == len(set(seen))


def test_favorite_image_index_is_bounded(albums):
    client, _, _, job, _, _ = albums
    for request in (mark, unmark):
        for index in (-1, 2**31, 2**63, 2**64):
            response = request(client, job, index)
            assert response.status_code == 422, index
            assert response.json()["code"] == "validation_error"
            assert response.json()["detail"][0]["loc"] == ["path", "image_index"]
        largest = request(client, job, 2**31 - 1)
        assert largest.status_code == 404
        assert largest.json()["code"] == "image_not_found"
    for index in (-1, 2**31):
        response = client.get(
            "/favorites",
            params={
                "before_favorited_at": "2026-01-01T00:00:00+00:00",
                "before_job_id": job,
                "before_image_index": index,
            },
        )
        assert response.status_code == 422, index
        assert response.json()["detail"][0]["loc"] == ["query", "before_image_index"]


def _post_job(client, album_ids, *, key=None, workflow="txt2img"):
    payload = {"workflow": workflow, "inputs": {}, "album_ids": album_ids}
    headers = {"Idempotency-Key": key} if key is not None else None
    return client.post("/jobs", json=payload, headers=headers)


def _finish_job(service, fake_comfyui, job_id, images=2):
    record = service.store.get(job_id)
    assert record is not None and record.backend_ref is not None
    for index in range(images):
        fake_comfyui.set_image(f"{job_id}-{index}.png", "", "output", b"image")
    fake_comfyui.complete(
        record.backend_ref,
        {
            "7": {
                "images": [
                    {
                        "filename": f"{job_id}-{index}.png",
                        "subfolder": "",
                        "type": "output",
                    }
                    for index in range(images)
                ]
            }
        },
    )


def _items(service, album_id):
    with service.store.albums.connection() as db:
        return [
            (row["job_id"], row["image_index"])
            for row in db.execute(
                "SELECT job_id, image_index FROM album_items WHERE album_id = ? "
                "ORDER BY job_id, image_index",
                (album_id,),
            )
        ]


def test_job_create_takes_album_ids_and_reports_them(albums):
    client, service, _, _, first, second = albums

    created = _post_job(client, [first, second, first])

    assert created.status_code == 201
    assert created.json()["album_ids"] == [first, second], "duplicates are dropped"
    job_id = created.json()["id"]
    assert client.get(f"/jobs/{job_id}").json()["album_ids"] == [first, second]
    assert service.store.get(job_id).album_ids == (first, second)
    assert _items(service, first) == [] == _items(service, second)
    plain = client.post("/jobs", json={"workflow": "txt2img", "inputs": {}})
    assert plain.json()["album_ids"] == [], "a job without targets names no album"


def test_job_create_drops_unknown_and_foreign_albums_and_never_files_into_them(
    albums, fake_comfyui
):
    client, service, app, _, first, _ = albums
    app.dependency_overrides[require_principal] = lambda: Principal(name="other")
    foreign = client.post("/albums", json={"name": "theirs"}).json()["id"]
    app.dependency_overrides[require_principal] = lambda: Principal(name="local")

    created = _post_job(client, [foreign, "unknown", first])

    assert created.status_code == 201
    assert created.json()["album_ids"] == [first], "only the caller's own albums stay"
    job_id = created.json()["id"]
    only_foreign = _post_job(client, [foreign, "unknown"])
    assert only_foreign.status_code == 201 and only_foreign.json()["album_ids"] == []
    for id_ in (job_id, only_foreign.json()["id"]):
        _finish_job(service, fake_comfyui, id_)
        assert client.get(f"/jobs/{id_}").json()["state"] == "succeeded"
    assert _items(service, first) == [(job_id, 0), (job_id, 1)]
    assert _items(service, foreign) == [], (
        "another principal's album is never filed into"
    )
    for invalid in ([""], ["a"] * 9, [1]):
        assert _post_job(client, invalid).status_code == 422, invalid


def test_a_deleted_albums_cards_are_unbound_and_a_job_with_its_old_id_files_nothing(
    albums, fake_comfyui
):
    client, service, app, _, first, second = albums
    bound = client.post(
        "/characters", json={"name": "Bound", "prompt_tags": "a", "album_id": first}
    ).json()["id"]
    kept = client.post(
        "/characters", json={"name": "Kept", "prompt_tags": "b", "album_id": second}
    ).json()["id"]
    app.dependency_overrides[require_principal] = lambda: Principal(name="other")
    theirs = client.post(
        "/characters", json={"name": "Theirs", "prompt_tags": "c", "album_id": first}
    ).json()["id"]
    app.dependency_overrides[require_principal] = lambda: Principal(name="local")

    assert client.delete(f"/albums/{first}").status_code == 204

    assert client.get(f"/characters/{bound}").json()["album_id"] is None
    assert client.get(f"/characters/{kept}").json()["album_id"] == second
    app.dependency_overrides[require_principal] = lambda: Principal(name="other")
    assert client.get(f"/characters/{theirs}").json()["album_id"] == first, (
        "another principal's card is not this principal's to unbind"
    )
    app.dependency_overrides[require_principal] = lambda: Principal(name="local")
    created = _post_job(client, [first])  # a stale page still sends the old id
    assert created.status_code == 201
    assert created.json()["album_ids"] == []
    _finish_job(service, fake_comfyui, created.json()["id"])
    assert client.get(f"/jobs/{created.json()['id']}").json()["state"] == "succeeded"
    assert _items(service, first) == []


def test_start_unbinds_cards_whose_album_is_not_their_principals(tmp_path):
    database = tmp_path / "api.sqlite"
    SqliteJobStore(database)
    with sqlite3.connect(database) as db:
        db.executemany(
            "INSERT INTO albums (id, principal, name, name_key, created_at) "
            "VALUES (?, ?, ?, ?, ?)",
            [
                ("album-a", "local", "A", "a", "2026-01-01T00:00:00+00:00"),
                ("album-o", "other", "O", "o", "2026-01-01T00:00:00+00:00"),
            ],
        )
        db.executemany(
            "INSERT INTO character_cards (id, principal, name, name_key, prompt_tags, "
            "album_id, created_at, updated_at) VALUES (?, ?, ?, ?, 'x', ?, 't', 't')",
            [
                ("ok", "local", "ok", "ok", "album-a"),
                ("gone", "local", "gone", "gone", "album-deleted"),
                ("foreign", "local", "foreign", "foreign", "album-o"),
                ("free", "local", "free", "free", None),
            ],
        )

    SqliteJobStore(database)

    with sqlite3.connect(database) as db:
        bound = dict(db.execute("SELECT id, album_id FROM character_cards"))
    assert bound == {"ok": "album-a", "gone": None, "foreign": None, "free": None}


def test_start_on_a_newer_database_leaves_card_bindings_alone(tmp_path):
    database = tmp_path / "api.sqlite"
    SqliteJobStore(database)
    with sqlite3.connect(database) as db:
        db.execute(
            "INSERT INTO character_cards (id, principal, name, name_key, prompt_tags, "
            "album_id, created_at, updated_at) VALUES "
            "('c', 'local', 'c', 'c', 'x', 'album-deleted', 't', 't')"
        )
        db.execute(f"PRAGMA user_version = {SCHEMA_VERSION + 1}")

    SqliteJobStore(database)

    with sqlite3.connect(database) as db:
        assert db.execute("SELECT album_id FROM character_cards").fetchone() == (
            "album-deleted",
        )


def test_two_threads_settling_one_job_file_it_exactly_once(albums, fake_comfyui):
    client, service, _, _, first, second = albums
    job_id = _post_job(client, [first, second]).json()["id"]
    barrier = threading.Barrier(2)
    results = []

    def settle():
        barrier.wait()
        results.append(service.store.update(job_id, state="succeeded", image_count=2))

    threads = [threading.Thread(target=settle) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert len([result for result in results if result is not None]) == 1
    assert len(results) == 2
    for album in (first, second):
        assert _items(service, album) == [(job_id, 0), (job_id, 1)]
        with service.store.albums.connection() as db:
            count = db.execute(
                "SELECT COUNT(*) FROM album_items WHERE album_id = ? AND job_id = ?",
                (album, job_id),
            ).fetchone()[0]
        assert count == 2


def test_a_succeeded_job_is_filed_to_every_album_once_with_no_browser(
    albums, fake_comfyui, tmp_path
):
    client, service, _, _, first, second = albums
    job_id = _post_job(client, [first, second]).json()["id"]
    _finish_job(service, fake_comfyui, job_id)

    service.reconcile()  # the background pass, with no client reading the job

    assert _items(service, first) == [(job_id, 0), (job_id, 1)]
    assert _items(service, second) == [(job_id, 0), (job_id, 1)]
    record = service.store.get(job_id)
    assert record.state == "succeeded" and record.album_ids == (first, second)
    # A later read, another pass and a restart on the same database file the job again.
    assert client.delete(f"/albums/{first}/items/{job_id}/1").status_code == 204
    assert client.get(f"/jobs/{job_id}").json()["album_ids"] == [first, second]
    service.reconcile()
    restarted = SqliteJobStore(tmp_path / "api.sqlite")
    assert restarted.get(job_id).album_ids == (first, second)
    assert restarted.update(job_id, state="succeeded", image_count=2) is None, (
        "a second success loses to the first and files nothing"
    )
    assert _items(service, first) == [(job_id, 0)], "a removed image is not filed again"
    assert [a["item_count"] for a in client.get("/albums").json()] == [1, 2]
    unfiled = client.get("/jobs", params={"unfiled": "true"}).json()
    assert job_id not in [job["id"] for job in unfiled]


def test_a_job_the_browser_reads_is_filed_in_that_read(albums, fake_comfyui):
    client, service, _, _, first, _ = albums
    job_id = _post_job(client, [first]).json()["id"]
    _finish_job(service, fake_comfyui, job_id, images=1)

    read = client.get(f"/jobs/{job_id}").json()

    assert read["state"] == "succeeded" and read["album_ids"] == [first]
    assert _items(service, first) == [(job_id, 0)]


def test_a_failed_or_cancelled_job_files_nothing(albums, fake_comfyui):
    client, service, _, _, first, second = albums
    failed = _post_job(client, [first, second]).json()["id"]
    fake_comfyui.fail(service.store.get(failed).backend_ref, "boom")
    assert client.get(f"/jobs/{failed}").json()["state"] == "failed"
    cancelled = _post_job(client, [first, second]).json()["id"]
    assert client.delete(f"/jobs/{cancelled}", params={"only_if_queued": "true"})

    service.reconcile()

    assert _items(service, first) == [] == _items(service, second)
    assert client.get(f"/jobs/{failed}").json()["album_ids"] == [first, second]


def test_an_album_deleted_before_success_is_skipped_without_failing_the_job(
    albums, fake_comfyui
):
    client, service, _, _, first, second = albums
    job_id = _post_job(client, [first, second]).json()["id"]
    assert client.delete(f"/albums/{first}").status_code == 204
    _finish_job(service, fake_comfyui, job_id)

    finished = client.get(f"/jobs/{job_id}").json()

    assert finished["state"] == "succeeded"
    assert finished["album_ids"] == [second], "only the albums it was filed to"
    assert _items(service, first) == []
    assert _items(service, second) == [(job_id, 0), (job_id, 1)]


def test_album_ids_are_part_of_the_idempotent_request(albums):
    client, _, _, _, first, second = albums
    created = _post_job(client, [first], key="same")
    assert created.status_code == 201

    replay = _post_job(client, [first], key="same")
    changed = _post_job(client, [first, second], key="same")

    assert replay.status_code == 200 and replay.json()["id"] == created.json()["id"]
    assert changed.status_code == 409
    assert client.delete(f"/albums/{first}").status_code == 204
    after_delete = _post_job(client, [first], key="same")
    assert after_delete.status_code == 200, "a replay does not re-check the albums"
    assert after_delete.json()["id"] == created.json()["id"]
