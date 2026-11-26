from __future__ import annotations

import pytest
from fastapi.testclient import TestClient
from waifu_api.app import Principal, create_app, require_principal
from waifu_api.store import JobRecord

from apps.api.tests.test_jobs_api import _service, _source_payload, _valid_png

SETTINGS_V2 = {
    "version": 2,
    "prompt": "Silver Witch",
    "negative_prompt": "blurry",
    "style_tags": ["watercolor"],
    "negative_tags": ["lowres"],
    "tag_groups": [
        {"id": "group-1", "name": "Moonlit", "kind": "style", "tags": ["night sky"]}
    ],
    "rating": "safe",
    "mode": "create",
    "characters": [
        {
            "id": "card-1",
            "name": "Aria",
            "tags": "red hair",
            "extra": "kneeling pose",
            "tag_groups": [
                {"id": "group-2", "name": "Armor", "kind": "style", "tags": ["plate"]}
            ],
        }
    ],
}


def _settings(**fields) -> dict:
    return {**SETTINGS_V2, **fields}


@pytest.fixture
def gallery(tmp_path, fake_comfyui):
    service = _service(tmp_path, fake_comfyui)
    app = create_app(service)
    sequence = iter(range(1000))

    def job(
        job_id: str,
        *,
        settings: dict | None = None,
        inputs: dict | None = None,
        created_at: str | None = None,
        principal: str = "local",
        preset: str | None = None,
        trashed_at: str | None = None,
        image_count: int = 1,
    ) -> str:
        created_at = created_at or f"2026-10-01T00:00:{next(sequence):02d}+00:00"
        service.store.create(
            JobRecord(
                id=job_id,
                principal=principal,
                workflow="txt2img-example-model",
                contract_version=1,
                inputs=inputs if inputs is not None else {"prompt": "composed"},
                idempotency_key=None,
                request_hash=job_id,
                backend_ref=None,
                state="succeeded",
                outputs=None,
                error=None,
                created_at=created_at,
                updated_at=created_at,
                image_count=image_count,
                preset=preset,
                trashed_at=trashed_at,
                settings=settings,
            )
        )
        return job_id

    with TestClient(app) as client:
        yield client, job, app


def ids(response) -> list[str]:
    assert response.status_code == 200, response.text
    return [item.get("id", item.get("job_id")) for item in response.json()]


@pytest.mark.parametrize(
    ("q", "matches"),
    [
        ("silver WITCH", True),
        ("BLURRY", True),
        ("waterc", True),
        ("lowres", True),
        ("moonlit", True),
        ("night sky", True),
        ("aria", True),
        ("red hair", True),
        ("armor", True),
        ("plate", True),
        ("KNEELING", True),
        ("safe", False),
        ("group-1", False),
        ("card-1", False),
        ("style", False),
        ("composed", False),
    ],
)
def test_keyword_searches_the_recorded_settings_fields(gallery, q, matches):
    client, job, _ = gallery
    job("v2", settings=SETTINGS_V2)
    job("other", settings=dict.fromkeys(SETTINGS_V2))
    assert ids(client.get("/jobs", params={"q": q})) == (["v2"] if matches else [])


def test_keyword_covers_version_1_character_and_unicode_case(gallery):
    client, job, _ = gallery
    v1 = {key: value for key, value in SETTINGS_V2.items() if key != "characters"}
    job("v1", settings={**v1, "version": 1, "character": {"id": "c", "name": "Bram"}})
    job("accented", settings=_settings(prompt="ÉCLAIR straße"))
    assert ids(client.get("/jobs", params={"q": "bram"})) == ["v1"]
    assert ids(client.get("/jobs", params={"q": "éclair"})) == ["accented"]
    assert ids(client.get("/jobs", params={"q": "STRASSE"})) == ["accented"]


def test_jobs_without_settings_are_searched_through_their_inputs(gallery):
    client, job, _ = gallery
    job("legacy", inputs={"prompt": "Old Castle", "negative_prompt": "JPEG noise"})
    job("structured", settings=SETTINGS_V2, inputs={"prompt": "old castle composed"})
    assert ids(client.get("/jobs", params={"q": "castle"})) == ["legacy"]
    assert ids(client.get("/jobs", params={"q": "jpeg"})) == ["legacy"]
    assert ids(client.get("/jobs", params={"prompt": "old castle"})) == ["legacy"]
    assert ids(client.get("/jobs", params={"negative_prompt": "noise"})) == ["legacy"]
    assert ids(client.get("/jobs", params={"prompt": "silver"})) == ["structured"]


def test_prompt_and_negative_prompt_match_only_their_own_field(gallery):
    client, job, _ = gallery
    job("positive", settings=_settings(prompt="a cat", negative_prompt="a dog"))
    job("negative", settings=_settings(prompt="a dog", negative_prompt="a cat"))
    job(
        "tagged",
        settings=_settings(prompt="x", negative_prompt="y", style_tags=["cat"]),
    )
    assert ids(client.get("/jobs", params={"prompt": "CAT"})) == ["positive"]
    assert ids(client.get("/jobs", params={"negative_prompt": "cat"})) == ["negative"]
    assert ids(client.get("/jobs", params={"q": "cat"})) == [
        "tagged",
        "negative",
        "positive",
    ]


def test_like_wildcards_in_search_text_are_literal(gallery):
    client, job, _ = gallery
    job("percent", settings=_settings(prompt="100% cotton"))
    job("underscore", settings=_settings(prompt="snake_case"))
    job("plain", settings=_settings(prompt="snake case 1000 cotton"))
    assert ids(client.get("/jobs", params={"q": "%"})) == ["percent"]
    assert ids(client.get("/jobs", params={"q": "_"})) == ["underscore"]
    assert ids(client.get("/jobs", params={"prompt": "0% c"})) == ["percent"]
    assert ids(client.get("/jobs", params={"prompt": "e_c"})) == ["underscore"]


def test_empty_or_blank_values_mean_no_condition(gallery):
    client, job, _ = gallery
    job("one", settings=SETTINGS_V2)
    job("two")
    job("no-prompt", inputs={})
    expected = ids(client.get("/jobs"))
    names = ("q", "prompt", "negative_prompt", "preset", "created_from", "created_to")
    for name in (*names, "kind", "rating"):
        for value in ("", "   ", "\t"):
            assert ids(client.get("/jobs", params={name: value})) == expected, name
            unfiled_params = {name: value, "unfiled": True}
            assert client.get("/jobs", params=unfiled_params).status_code == 200


def test_non_blank_search_text_is_kept_as_typed_and_tokens_are_trimmed(gallery):
    client, job, _ = gallery
    job("witch", settings=SETTINGS_V2, preset="anime")
    assert ids(client.get("/jobs", params={"q": " witch"})) == ["witch"]
    assert ids(client.get("/jobs", params={"q": "silver  witch"})) == []
    assert ids(client.get("/jobs", params={"q": "witch "})) == []
    tokens = {"preset": " anime ", "kind": " create ", "rating": " safe "}
    assert ids(client.get("/jobs", params=tokens)) == ["witch"]
    assert ids(client.get("/jobs", params={"created_from": " 2026-10-01 "})) == [
        "witch"
    ]


def test_any_preset_name_can_be_filtered(gallery):
    client, job, _ = gallery
    long_name = "p" + "-long" * 100
    job("long", preset=long_name)
    job("short", preset="p")
    assert ids(client.get("/jobs", params={"preset": long_name})) == ["long"]


def test_preset_is_an_exact_name(gallery):
    client, job, _ = gallery
    job("anime", preset="anime")
    job("anime-xl", preset="anime-xl")
    job("none")
    assert ids(client.get("/jobs", params={"preset": "anime"})) == ["anime"]
    assert ids(client.get("/jobs", params={"preset": "ANIME"})) == []
    assert ids(client.get("/jobs", params={"preset": "anime-"})) == []


def test_kind_uses_the_recorded_mode_and_an_absent_mode_is_create(gallery):
    client, job, _ = gallery
    source = {
        "kind": "upload",
        "sha256": "0" * 64,
        "size": 1,
        "media_type": "image/png",
    }
    job("create", settings=_settings(mode="create"))
    job("retouch", settings=_settings(mode="retouch"), inputs={"source_image": source})
    unmoded = {key: value for key, value in SETTINGS_V2.items() if key != "mode"}
    job("unmoded", settings=unmoded)
    job("unmoded-img2img", settings=unmoded, inputs={"source_image": source})
    job("legacy", inputs={"prompt": "x"})
    job("legacy-img2img", inputs={"prompt": "x", "source_image": "earlier.png"})
    # The web's Create posts an img2img job with settings that carry no mode.
    posted = client.post(
        "/jobs",
        json={**_source_payload(_valid_png()), "settings": unmoded},
    )
    assert posted.status_code == 201, posted.text
    assert "mode" not in posted.json()["settings"]
    img2img = posted.json()["id"]
    assert ids(client.get("/jobs", params={"kind": "create"})) == [
        img2img,
        "legacy-img2img",
        "legacy",
        "unmoded-img2img",
        "unmoded",
        "create",
    ]
    assert ids(client.get("/jobs", params={"kind": "retouch"})) == ["retouch"]


def test_extend_kind_selects_recorded_extend_origins_within_retouch(gallery):
    client, job, _ = gallery
    source = {
        "kind": "upload",
        "sha256": "0" * 64,
        "size": 1,
        "media_type": "image/png",
    }
    extended = _settings(mode="retouch", source_origin="extend")
    job("create", settings=_settings(mode="create"))
    job(
        "older-extend",
        settings=_settings(mode="retouch"),
        inputs={"source_image": source},
    )
    job("legacy-img2img", inputs={"source_image": "earlier.png"})
    job("extended", settings=extended, inputs={"source_image": source})
    job("trashed-extended", settings=extended, trashed_at="2026-10-02T00:00:00+00:00")
    assert ids(client.get("/jobs", params={"kind": "extend"})) == ["extended"]
    assert ids(client.get("/jobs", params={"kind": "retouch"})) == [
        "extended",
        "older-extend",
    ]
    assert ids(client.get("/jobs", params={"kind": "create"})) == [
        "legacy-img2img",
        "create",
    ]
    trash = {"kind": "extend", "trashed": True}
    assert ids(client.get("/jobs", params=trash)) == ["trashed-extended"]
    album = client.post("/albums", json={"name": "extended"}).json()["id"]
    for job_id in ("extended", "older-extend"):
        assert client.put(f"/albums/{album}/items/{job_id}/0").status_code == 204
    items = f"/albums/{album}/items"
    assert ids(client.get(items, params={"kind": "extend"})) == ["extended"]
    assert sorted(ids(client.get(items, params={"kind": "retouch"}))) == [
        "extended",
        "older-extend",
    ]


def test_rating_matches_a_level_or_none_recorded(gallery):
    client, job, _ = gallery
    for level in ("safe", "sensitive", "unrestricted"):
        job(level, settings=_settings(rating=level))
    job("null-rating", settings=_settings(rating=None))
    job("legacy")
    for level in ("safe", "sensitive", "unrestricted"):
        assert ids(client.get("/jobs", params={"rating": level})) == [level]
    assert ids(client.get("/jobs", params={"rating": "none"})) == [
        "legacy",
        "null-rating",
    ]


def test_created_dates_cover_whole_utc_days_and_timestamps_are_half_open(gallery):
    client, job, _ = gallery
    job("before", created_at="2026-10-31T23:59:59.999999+00:00")
    job("start", created_at="2026-11-01T00:00:00+00:00")
    job("end", created_at="2026-11-01T23:59:59.999999+00:00")
    job("next", created_at="2026-11-02T00:00:00+00:00")
    day = {"created_from": "2026-11-01", "created_to": "2026-11-01"}
    assert ids(client.get("/jobs", params=day)) == ["end", "start"]
    local_day = {
        "created_from": "2026-11-01T08:00:00+08:00",
        "created_to": "2026-11-02T08:00:00+08:00",
    }
    assert ids(client.get("/jobs", params=local_day)) == ["end", "start"]
    assert ids(
        client.get("/jobs", params={"created_from": "2026-11-01T23:59:59.999999Z"})
    ) == ["next", "end"]
    assert ids(client.get("/jobs", params={"created_to": "2026-11-01T00:00:00Z"})) == [
        "before"
    ]
    reversed_range = {"created_from": "2026-11-02", "created_to": "2026-11-01"}
    assert ids(client.get("/jobs", params=reversed_range)) == []


def test_filters_combine_as_and(gallery):
    client, job, _ = gallery
    job("all", settings=_settings(rating="sensitive"), preset="anime")
    job("other-rating", settings=_settings(rating="safe"), preset="anime")
    job("other-preset", settings=_settings(rating="sensitive"), preset="real")
    job(
        "other-text", settings=_settings(rating="sensitive", prompt="x"), preset="anime"
    )
    params = {
        "q": "witch",
        "preset": "anime",
        "rating": "sensitive",
        "kind": "create",
        "created_from": "2026-10-01",
    }
    assert ids(client.get("/jobs", params=params)) == ["all"]


@pytest.mark.parametrize("ties", [False, True])
def test_cursor_pages_through_filtered_jobs_once_in_order(gallery, ties):
    client, job, _ = gallery
    for index in range(9):
        job(
            f"job-{index}",
            settings=_settings(prompt="witch" if index % 3 else "knight"),
            created_at=(
                "2026-10-01T00:00:00+00:00"
                if ties
                else f"2026-10-01T00:00:0{index}+00:00"
            ),
        )
    expected = [f"job-{index}" for index in (8, 7, 5, 4, 2, 1)]
    seen: list[str] = []
    params = {"q": "witch", "limit": 2}
    while True:
        page = ids(client.get("/jobs", params=params))
        if not page:
            break
        seen += page
        params["before"] = page[-1]
    assert seen == expected
    # A cursor on a job the filter does not select still pages after it.
    after_knight = client.get("/jobs", params={"q": "witch", "before": "job-6"})
    assert ids(after_knight) == ["job-5", "job-4", "job-2", "job-1"]


def test_trash_view_searches_only_trashed_jobs(gallery):
    client, job, _ = gallery
    job("live", settings=SETTINGS_V2)
    job("trashed", settings=SETTINGS_V2, trashed_at="2026-10-02T00:00:00+00:00")
    job(
        "trashed-other",
        settings=_settings(prompt="x"),
        trashed_at="2026-10-03T00:00:00+00:00",
    )
    assert ids(client.get("/jobs", params={"q": "witch"})) == ["live"]
    assert ids(client.get("/jobs", params={"q": "witch", "trashed": True})) == [
        "trashed"
    ]
    assert ids(
        client.get("/jobs", params={"q": "witch", "trashed": True, "limit": 1})
    ) == ["trashed"]


def test_album_items_search_only_the_album(gallery):
    client, job, _ = gallery
    album = client.post("/albums", json={"name": "witches"}).json()["id"]
    for job_id, prompt in (
        ("in-match", "witch"),
        ("in-other", "knight"),
        ("out", "witch"),
    ):
        job(job_id, settings=_settings(prompt=prompt))
    job("in-trashed", settings=SETTINGS_V2)
    for job_id in ("in-match", "in-other", "in-trashed"):
        assert client.put(f"/albums/{album}/items/{job_id}/0").status_code == 204
    assert client.post("/jobs/in-trashed/trash").status_code == 200
    items = f"/albums/{album}/items"
    assert ids(client.get(items, params={"q": "witch"})) == ["in-match"]
    assert ids(client.get(items, params={"q": "witch", "rating": "sensitive"})) == []
    assert sorted(ids(client.get(items))) == ["in-match", "in-other"]


def test_filters_never_reach_another_principals_or_deleted_jobs(gallery):
    client, job, app = gallery
    job("mine", settings=SETTINGS_V2)
    job("theirs", settings=SETTINGS_V2, principal="other")
    job("their-trash", settings=SETTINGS_V2, principal="other", trashed_at="2026-10-02")
    job("deleted", settings=SETTINGS_V2, trashed_at="2026-10-02T00:00:00+00:00")
    assert client.delete("/jobs/deleted?only_if_trashed=true").status_code == 204
    for params in ({"q": "witch"}, {"rating": "safe"}, {"kind": "create"}):
        assert ids(client.get("/jobs", params=params)) == ["mine"]
        assert ids(client.get("/jobs", params={**params, "trashed": True})) == []
    app.dependency_overrides[require_principal] = lambda: Principal(name="other")
    assert ids(client.get("/jobs", params={"q": "witch"})) == ["theirs"]
    assert ids(client.get("/jobs", params={"q": "witch", "trashed": True})) == [
        "their-trash"
    ]


@pytest.mark.parametrize(
    "params",
    [
        {"kind": "extended"},
        {"kind": "Create"},
        {"rating": "nsfw"},
        {"created_from": "2026-13-01"},
        {"created_from": "yesterday"},
        {"created_to": "2026-11-01T00:00:00"},
        {"created_to": "9999-12-31"},
        {"created_from": "0001-01-01T00:00:00+01:00"},
        {"q": "x" * 1025},
        {"prompt": "x" * 1025},
        {"negative_prompt": "x" * 1025},
    ],
)
def test_invalid_filter_values_answer_422_validation_error(gallery, params):
    client, _, _ = gallery
    album = client.post("/albums", json={"name": "a"}).json()["id"]
    for path, extra in (
        ("/jobs", {}),
        ("/jobs", {"trashed": True}),
        (f"/albums/{album}/items", {}),
    ):
        response = client.get(path, params={**params, **extra})
        assert response.status_code == 422, (path, params)
        assert response.json()["code"] == "validation_error"


def unfiled(client, **params) -> dict[str, list[int]]:
    response = client.get("/jobs", params={"unfiled": True, **params})
    assert response.status_code == 200, response.text
    return {job["id"]: job["unfiled_indexes"] for job in response.json()}


def test_unfiled_lists_jobs_with_an_image_in_no_album_and_names_those_images(gallery):
    client, job, _ = gallery
    album = client.post("/albums", json={"name": "filed"}).json()["id"]
    job("no-images", image_count=0)
    job("all-filed", image_count=2)
    job("half-filed", image_count=2)
    job("unfiled", image_count=3)
    for job_id, index in (("all-filed", 0), ("all-filed", 1), ("half-filed", 0)):
        assert client.put(f"/albums/{album}/items/{job_id}/{index}").status_code == 204
    assert unfiled(client) == {"unfiled": [0, 1, 2], "half-filed": [1]}
    assert list(unfiled(client)) == ["unfiled", "half-filed"]
    assert all("unfiled_indexes" not in item for item in client.get("/jobs").json())


def test_filing_an_image_takes_it_out_of_the_next_unfiled_list(gallery):
    client, job, _ = gallery
    album = client.post("/albums", json={"name": "filed"}).json()["id"]
    job("pair", image_count=2)
    assert unfiled(client) == {"pair": [0, 1]}
    assert client.put(f"/albums/{album}/items/pair/1").status_code == 204
    assert unfiled(client) == {"pair": [0]}
    assert client.put(f"/albums/{album}/items/pair/0").status_code == 204
    assert unfiled(client) == {}
    assert client.delete(f"/albums/{album}/items/pair/0").status_code == 204
    assert unfiled(client) == {"pair": [0]}


def test_unfiled_never_lists_trashed_or_deleted_jobs(gallery):
    client, job, _ = gallery
    job("live")
    job("trashed", trashed_at="2026-10-02T00:00:00+00:00")
    job("deleted", trashed_at="2026-10-02T00:00:00+00:00")
    assert client.delete("/jobs/deleted?only_if_trashed=true").status_code == 204
    job("trashed-later")
    assert client.post("/jobs/trashed-later/trash").status_code == 200
    assert unfiled(client) == {"live": [0]}


def test_unfiled_counts_only_the_callers_albums_and_jobs(gallery):
    client, job, app = gallery
    job("mine", image_count=2)
    job("theirs", principal="other")
    mine = client.post("/albums", json={"name": "mine"}).json()["id"]
    assert client.put(f"/albums/{mine}/items/mine/0").status_code == 204
    # Another principal's album holding this job's image does not file it.
    with app.state.job_service.store.albums.connection() as db:
        db.execute(
            "INSERT INTO albums (id, principal, name, name_key, created_at) "
            "VALUES ('foreign', 'other', 'f', 'f', '2026-10-01T00:00:00+00:00')"
        )
        db.execute(
            "INSERT INTO album_items VALUES ('foreign', 'mine', 1, "
            "'2026-10-01T00:00:00+00:00')"
        )
    assert unfiled(client) == {"mine": [1]}
    app.dependency_overrides[require_principal] = lambda: Principal(name="other")
    assert unfiled(client) == {"theirs": [0]}


@pytest.mark.parametrize("ties", [False, True])
def test_unfiled_combines_with_filters_and_pages_once_in_order(gallery, ties):
    client, job, _ = gallery
    album = client.post("/albums", json={"name": "filed"}).json()["id"]
    for index in range(12):
        job(
            f"job-{index}",
            settings=_settings(prompt="witch" if index % 2 else "knight"),
            created_at=(
                "2026-10-01T00:00:00+00:00"
                if ties
                else f"2026-10-01T00:00:{index:02d}+00:00"
            ),
        )
        if index % 3 == 0:
            assert client.put(f"/albums/{album}/items/job-{index}/0").status_code == 204
    expected = [f"job-{index}" for index in (11, 7, 5, 1)]
    seen: list[str] = []
    params = {"q": "witch", "limit": 2}
    while page := list(unfiled(client, **params)):
        seen += page
        params["before"] = page[-1]
    assert seen == expected
    assert list(unfiled(client, q="witch", before="job-9")) == [
        "job-7",
        "job-5",
        "job-1",
    ]


@pytest.mark.parametrize(
    "params", [{"unfiled": True, "trashed": True}, {"unfiled": "maybe"}]
)
def test_unfiled_rejects_the_trash_view_and_non_boolean_values(gallery, params):
    client, _, _ = gallery
    response = client.get("/jobs", params=params)
    assert response.status_code == 422
    assert response.json()["code"] == "validation_error"


def test_a_membership_past_the_jobs_images_files_nothing(gallery):
    client, job, app = gallery
    job("single")
    album = client.post("/albums", json={"name": "stale"}).json()["id"]
    with app.state.job_service.store.albums.connection() as db:
        db.execute(
            "INSERT INTO album_items VALUES (?, 'single', 5, "
            "'2026-10-01T00:00:00+00:00')",
            (album,),
        )
    assert unfiled(client) == {"single": [0]}


def test_filtered_album_items_keep_newest_added_order(gallery):
    client, job, _ = gallery
    album = client.post("/albums", json={"name": "order"}).json()["id"]
    # Jobs are created in one order and added to the album in another.
    for job_id in ("first", "second", "third", "other"):
        job(
            job_id,
            settings=_settings(prompt="knight" if job_id == "other" else "witch"),
        )
    for job_id in ("second", "other", "third", "first"):
        assert client.put(f"/albums/{album}/items/{job_id}/0").status_code == 204
    items = f"/albums/{album}/items"
    assert ids(client.get(items, params={"q": "witch"})) == ["first", "third", "second"]
