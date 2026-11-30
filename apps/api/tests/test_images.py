import logging
import sqlite3
import struct
import zlib
from datetime import UTC, datetime, timedelta
from io import BytesIO
from pathlib import Path

import pytest
import waifu_api.images as image_module
from fastapi.testclient import TestClient
from PIL import Image
from waifu_api.app import Principal, create_app, require_principal
from waifu_api.backend import ImageRef
from waifu_api.comfyui import ComfyUIBackend
from waifu_api.images import ImageStore
from waifu_api.jobs import JobService
from waifu_api.store import SqliteJobStore
from waifu_api.workflows import load_registry

WORKFLOWS = Path(__file__).resolve().parents[3] / "workflows"
IMAGE = b"fake png bytes"


def _service(tmp_path, fake_comfyui) -> JobService:
    return JobService(
        load_registry(),
        SqliteJobStore(tmp_path / "api.sqlite"),
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
    )


def _complete_job(
    client: TestClient,
    service: JobService,
    fake_comfyui,
    image_data: bytes = IMAGE,
) -> str:
    created = client.post("/jobs", json={"workflow": "txt2img", "inputs": {}})
    job_id = created.json()["id"]
    backend_ref = service.store.get(job_id).backend_ref
    assert backend_ref is not None
    fake_comfyui.set_image("waifu.png", "renders", "output", image_data)
    fake_comfyui.complete(
        backend_ref,
        {
            "7": {
                "images": [
                    {
                        "filename": "waifu.png",
                        "subfolder": "renders",
                        "type": "output",
                    }
                ]
            }
        },
    )
    return job_id


def _image_bytes(width: int, height: int, image_format: str = "PNG") -> bytes:
    buffer = BytesIO()
    image = Image.new("RGB", (width, height), color=(40, 90, 150))
    image.save(buffer, format=image_format)
    image.close()
    return buffer.getvalue()


def _png_header_only(width: int, height: int) -> bytes:
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    ihdr = b"IHDR" + header
    checksum = zlib.crc32(ihdr)
    return (
        b"\x89PNG\r\n\x1a\n"
        + struct.pack(">I", len(header))
        + ihdr
        + struct.pack(">I", checksum)
    )


def _thumbnail_job(
    client: TestClient, service: JobService, fake_comfyui, png: bytes
) -> str:
    job_id = _complete_job(client, service, fake_comfyui, image_data=png)
    assert client.get(f"/jobs/{job_id}").json()["state"] == "succeeded"
    return job_id


def test_delete_removes_job_directory_and_treats_missing_directory_as_success(
    tmp_path,
) -> None:
    images = ImageStore(tmp_path / "images")
    images.put("job-1", 0, IMAGE)
    directory = images.root / "job-1"
    assert directory.is_dir()

    images.delete("job-1")
    images.delete("job-1")

    assert not directory.exists()


@pytest.mark.parametrize(
    ("sha256", "extension"),
    [
        pytest.param("../x", "png", id="path-traversal"),
        pytest.param("A" * 64, "png", id="uppercase"),
        pytest.param("a" * 63, "png", id="short"),
        pytest.param("a" * 65, "png", id="long"),
        pytest.param("a" * 64, "gif", id="bad-extension"),
    ],
)
def test_put_source_rejects_invalid_sha256_or_extension(
    tmp_path, sha256: str, extension: str
) -> None:
    images = ImageStore(tmp_path / "images")

    with pytest.raises(ValueError, match="invalid source image name"):
        images.put_source("job-1", sha256, extension, b"small sentinel")

    assert not (images.root / "job-1").exists()


@pytest.mark.parametrize(
    ("sha256", "extension"),
    [
        pytest.param("../x", "png", id="path-traversal"),
        pytest.param("A" * 64, "png", id="uppercase"),
        pytest.param("a" * 63, "png", id="short"),
        pytest.param("a" * 65, "png", id="long"),
        pytest.param("a" * 64, "gif", id="bad-extension"),
    ],
)
def test_get_source_rejects_invalid_sha256_or_extension(
    tmp_path, sha256: str, extension: str
) -> None:
    images = ImageStore(tmp_path / "images")
    target = images.root / "job-1" / "source" / f"{sha256}.{extension}"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(b"small sentinel")

    assert images.get_source("job-1", sha256, extension) is None


def test_succeeded_job_images_are_stored_by_the_api(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _complete_job(client, service, fake_comfyui)
        completed = client.get(f"/jobs/{job_id}")

    assert completed.json()["state"] == "succeeded"
    record = service.store.get(job_id)
    assert record.image_count == 1
    assert service.images.count(job_id) == 1
    assert service.images.get(job_id, 0) == IMAGE


def test_every_image_of_a_multi_image_job_is_stored(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    first_image = b"first fake png"
    second_image = b"second fake png"
    third_image = b"third fake png"
    with TestClient(create_app(service)) as client:
        created = client.post("/jobs", json={"workflow": "txt2img", "inputs": {}})
        job_id = created.json()["id"]
        backend_ref = service.store.get(job_id).backend_ref
        assert backend_ref is not None
        fake_comfyui.set_image("first.png", "renders", "output", first_image)
        fake_comfyui.set_image("second.png", "renders", "output", second_image)
        fake_comfyui.set_image("third.png", "renders", "output", third_image)
        fake_comfyui.complete(
            backend_ref,
            {
                "7": {
                    "images": [
                        {
                            "filename": "first.png",
                            "subfolder": "renders",
                            "type": "output",
                        },
                        {
                            "filename": "second.png",
                            "subfolder": "renders",
                            "type": "output",
                        },
                    ]
                },
                "10": {
                    "images": [
                        {
                            "filename": "third.png",
                            "subfolder": "renders",
                            "type": "output",
                        }
                    ]
                },
            },
        )
        completed = client.get(f"/jobs/{job_id}")
        first_response = client.get(f"/jobs/{job_id}/images/0")
        second_response = client.get(f"/jobs/{job_id}/images/1")
        third_response = client.get(f"/jobs/{job_id}/images/2")

    assert created.status_code == 201
    assert completed.json()["state"] == "succeeded"
    assert service.store.get(job_id).image_count == 3
    assert completed.json()["images"] == [
        {
            "index": 0,
            "url": f"/jobs/{job_id}/images/0",
            "thumbnail_url": f"/jobs/{job_id}/images/0/thumbnail",
            "width": None,
            "height": None,
            "favorite": False,
        },
        {
            "index": 1,
            "url": f"/jobs/{job_id}/images/1",
            "thumbnail_url": f"/jobs/{job_id}/images/1/thumbnail",
            "width": None,
            "height": None,
            "favorite": False,
        },
        {
            "index": 2,
            "url": f"/jobs/{job_id}/images/2",
            "thumbnail_url": f"/jobs/{job_id}/images/2/thumbnail",
            "width": None,
            "height": None,
            "favorite": False,
        },
    ]
    assert first_response.status_code == second_response.status_code == 200
    assert third_response.status_code == 200
    assert first_response.content == first_image
    assert second_response.content == second_image
    assert third_response.content == third_image


def test_image_is_served_without_contacting_comfyui(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _complete_job(client, service, fake_comfyui)
        assert client.get(f"/jobs/{job_id}").json()["state"] == "succeeded"
        view_count = len(fake_comfyui.view_requests)
        fake_comfyui.down = True

        response = client.get(f"/jobs/{job_id}/images/0")

    assert response.status_code == 200
    assert response.content == IMAGE
    assert response.headers["content-type"] == "image/png"
    assert len(fake_comfyui.view_requests) == view_count


def test_image_of_another_principal_is_not_found(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    principal = {"name": "alice"}
    app = create_app(service)
    app.dependency_overrides[require_principal] = lambda: Principal(
        name=principal["name"]
    )

    with TestClient(app) as client:
        job_id = _complete_job(client, service, fake_comfyui)
        assert client.get(f"/jobs/{job_id}").json()["state"] == "succeeded"
        principal["name"] = "bob"
        other_principal = client.get(f"/jobs/{job_id}/images/0")
        other_thumbnail = client.get(f"/jobs/{job_id}/images/0/thumbnail")
        principal["name"] = "alice"
        out_of_range = client.get(f"/jobs/{job_id}/images/1")
        out_of_range_thumbnail = client.get(f"/jobs/{job_id}/images/1/thumbnail")
        unknown_thumbnail = client.get("/jobs/unknown-job/images/0/thumbnail")

    assert other_principal.status_code == 404
    assert other_thumbnail.status_code == 404
    assert out_of_range.status_code == 404
    assert out_of_range_thumbnail.status_code == 404
    assert unknown_thumbnail.status_code == 404


def test_image_index_is_bounded_by_the_job_image_count(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        created = client.post("/jobs", json={"workflow": "txt2img", "inputs": {}})
        job_id = created.json()["id"]
        service.images.put(job_id, 0, b"partial fetch")
        assert service.store.get(job_id).image_count == 0
        assert service.images.get(job_id, 0) == b"partial fetch"

        partial_image = client.get(f"/jobs/{job_id}/images/0")
        negative_index = client.get(f"/jobs/{job_id}/images/-1")
        unknown_job = client.get("/jobs/unknown-job/images/0")

    assert created.status_code == 201
    assert partial_image.status_code == 404
    assert negative_index.status_code == 404
    assert unknown_job.status_code == 404


def test_image_fetch_failure_keeps_job_open(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _complete_job(client, service, fake_comfyui)
        fake_comfyui.view_error = True
        while_unavailable = client.get(f"/jobs/{job_id}")

        record = service.store.get(job_id)
        assert record.state in {"queued", "running"}
        assert record.image_count == 0
        assert service.images.count(job_id) == 0

        fake_comfyui.view_error = False
        recovered = client.get(f"/jobs/{job_id}")

    assert while_unavailable.json()["state"] in {"queued", "running"}
    assert recovered.json()["state"] == "succeeded"
    assert service.store.get(job_id).image_count == 1
    assert service.images.get(job_id, 0) == IMAGE


def test_job_response_exposes_api_image_links_only(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _complete_job(client, service, fake_comfyui)
        response = client.get(f"/jobs/{job_id}")

    assert response.status_code == 200
    assert response.json()["images"][0]["url"] == f"/jobs/{job_id}/images/0"
    assert response.json()["images"][0]["thumbnail_url"] == (
        f"/jobs/{job_id}/images/0/thumbnail"
    )
    assert "waifu.png" not in response.text
    assert "renders" not in response.text
    assert "output" not in response.text
    assert "subfolder" not in response.text
    assert "outputs" not in response.text


def test_view_request_carries_filename_subfolder_and_type(fake_comfyui) -> None:
    backend = ComfyUIBackend(fake_comfyui.base_url, fake_comfyui.client())
    ref = backend.submit({"node": {"inputs": {}}})
    fake_comfyui.set_history(
        ref,
        {
            "7": {
                "images": [
                    {
                        "filename": "waifu.png",
                        "subfolder": "renders",
                        "type": "temp",
                        "metadata": {"kind": "image", "width": 1024},
                    },
                    {"subfolder": "renders", "type": "temp"},
                ]
            }
        },
    )

    outcome = backend.outcome(ref)
    assert outcome is not None
    assert outcome.images == (ImageRef("waifu.png", "renders", "temp"),)
    fake_comfyui.set_image("waifu.png", "renders", "temp", IMAGE)
    assert backend.fetch_image(outcome.images[0]) == IMAGE
    assert fake_comfyui.view_requests == [
        {"filename": "waifu.png", "subfolder": "renders", "type": "temp"}
    ]


@pytest.mark.parametrize("state", ["succeeded", "failed", "lost"])
@pytest.mark.parametrize("delete_status", [200, 400, 503])
@pytest.mark.parametrize("reconcile", [False, True])
def test_terminal_job_deletes_history_once_after_storage(
    tmp_path, fake_comfyui, monkeypatch, caplog, state, delete_status, reconcile
) -> None:
    service = _service(tmp_path, fake_comfyui)
    record, _ = service.create("local", "txt2img", {})
    ref = record.backend_ref
    if state == "succeeded":
        for name in ("first.png", "second.png"):
            fake_comfyui.set_image(name, "", "temp", IMAGE)
        fake_comfyui.complete(
            ref,
            {
                "7": {
                    "images": [
                        {"filename": name, "subfolder": "", "type": "temp"}
                        for name in ("first.png", "second.png")
                    ]
                }
            },
        )
    elif state == "failed":
        fake_comfyui.fail(ref, "generation failed")
    else:
        fake_comfyui.restart()
    fake_comfyui.history_delete_status = delete_status
    delete_history = service.backend.delete_history

    def observe_delete(ref):
        stored = service.store.get(record.id)
        assert stored.state == state, "terminal state must be stored before cleanup"
        if state == "succeeded":
            assert stored.image_count == 2
            assert service.images.get(record.id, 0) == IMAGE
            assert service.images.get(record.id, 1) == IMAGE
        delete_history(ref)

    monkeypatch.setattr(service.backend, "delete_history", observe_delete)
    if reconcile:
        service.reconcile()
    else:
        service.get("local", record.id)
    stored = service.store.get(record.id)
    assert stored.state == state, "history cleanup must never change job state"
    assert stored.error == ("generation failed" if state == "failed" else None)
    assert fake_comfyui.history_deletes == [{"delete": [ref]}], "delete history once"
    assert ("Failed to delete backend history" in caplog.text) == (delete_status != 200)
    service.get("local", record.id)
    service.list("local")
    service.reconcile()
    assert service.store.get(record.id) == stored
    assert fake_comfyui.history_deletes == [{"delete": [ref]}], "do not retry cleanup"
    assert (service.backend.outcome(ref) is None) == (
        delete_status == 200 or state == "lost"
    )


def test_history_is_kept_until_every_image_is_stored(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    record, _ = service.create("local", "txt2img", {})
    ref = record.backend_ref
    fake_comfyui.set_image("first.png", "", "temp", IMAGE)
    fake_comfyui.complete(
        ref,
        {
            "7": {
                "images": [
                    {"filename": name, "subfolder": "", "type": "temp"}
                    for name in ("first.png", "second.png")
                ]
            }
        },
    )
    assert service.get("local", record.id).state == "queued"
    assert service.images.count(record.id) == 1
    assert fake_comfyui.history_deletes == []
    assert service.backend.outcome(ref) is not None
    fake_comfyui.set_image("second.png", "", "temp", IMAGE)
    assert service.get("local", record.id).state == "succeeded"
    assert service.images.count(record.id) == 2
    assert fake_comfyui.history_deletes == [{"delete": [ref]}]


@pytest.mark.parametrize("state", ["succeeded", "failed"])
def test_stale_reader_preserves_terminal_job_and_images(
    tmp_path, fake_comfyui, state
) -> None:
    service = _service(tmp_path, fake_comfyui)
    record, _ = service.create("local", "txt2img", {})
    stale = service.store.get(record.id)
    ref = record.backend_ref
    if state == "succeeded":
        fake_comfyui.set_image("finished.png", "", "temp", IMAGE)
        fake_comfyui.complete(
            ref,
            {
                "7": {
                    "images": [
                        {"filename": "finished.png", "subfolder": "", "type": "temp"}
                    ]
                }
            },
        )
    else:
        fake_comfyui.fail(ref, "generation failed")
    finished = service.get("local", record.id)
    assert finished.state == state
    assert service.backend.outcome(ref) is None

    refreshed = service._refresh_from_snapshot(stale, set())

    assert refreshed == finished, "a stale reader must preserve the terminal record"
    assert service.store.get(record.id) == finished
    assert service.images.count(record.id) == (1 if state == "succeeded" else 0)
    if state == "succeeded":
        assert service.images.get(record.id, 0) == IMAGE
    assert fake_comfyui.history_deletes == [{"delete": [ref]}], (
        "a losing reader must not delete history again"
    )


def test_stale_success_does_not_overwrite_images(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    record, _ = service.create("local", "txt2img", {})
    stale = service.store.get(record.id)
    ref = record.backend_ref
    outputs = {
        "7": {"images": [{"filename": "finished.png", "subfolder": "", "type": "temp"}]}
    }
    fake_comfyui.set_image("finished.png", "", "temp", IMAGE)
    fake_comfyui.complete(ref, outputs)
    finished = service.get("local", record.id)
    fake_comfyui.set_history(ref, outputs)
    fake_comfyui.set_image("finished.png", "", "temp", b"stale replacement")
    views = len(fake_comfyui.view_requests)

    assert service._refresh_from_snapshot(stale, set()) == finished
    assert service.images.get(record.id, 0) == IMAGE, (
        "stale readers must not write images"
    )
    assert len(fake_comfyui.view_requests) == views
    assert fake_comfyui.history_deletes == [{"delete": [ref]}]


def test_losing_terminal_writer_does_not_delete_history(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    record, _ = service.create("local", "txt2img", {})
    fake_comfyui.fail(record.backend_ref, "generation failed")
    finished = service.get("local", record.id)

    assert service._finish(record, state="lost") == finished
    assert service.store.get(record.id) == finished
    assert fake_comfyui.history_deletes == [{"delete": [record.backend_ref]}], (
        "a losing writer must not delete history again"
    )


@pytest.mark.parametrize(
    ("size", "expected_size"),
    [(256, (256, 128)), (512, (512, 256)), (1024, (1024, 512))],
)
def test_thumbnail_sizes_scale_the_long_side_and_return_jpeg(
    tmp_path, fake_comfyui, size: int, expected_size: tuple[int, int]
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _thumbnail_job(client, service, fake_comfyui, _image_bytes(1600, 800))
        response = client.get(
            f"/jobs/{job_id}/images/0/thumbnail", params={"size": size}
        )

    assert response.status_code == 200, response.text
    assert response.headers["content-type"] == "image/jpeg"
    with Image.open(BytesIO(response.content)) as thumbnail:
        assert thumbnail.format == "JPEG"
        assert thumbnail.size == expected_size
        assert max(thumbnail.size) <= size


def test_thumbnail_default_and_small_images_are_not_upscaled(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        default_job = _thumbnail_job(
            client, service, fake_comfyui, _image_bytes(1600, 800)
        )
        default_response = client.get(f"/jobs/{default_job}/images/0/thumbnail")
        small_job = _thumbnail_job(client, service, fake_comfyui, _image_bytes(80, 40))
        small_response = client.get(
            f"/jobs/{small_job}/images/0/thumbnail", params={"size": 1024}
        )

    assert default_response.status_code == 200
    with Image.open(BytesIO(default_response.content)) as default_thumbnail:
        assert default_thumbnail.size == (256, 128)
    assert small_response.status_code == 200
    with Image.open(BytesIO(small_response.content)) as small_thumbnail:
        assert small_thumbnail.size == (80, 40)


def test_thumbnail_rejects_unsupported_sizes(tmp_path, fake_comfyui) -> None:
    accepted_sizes = (256, 512, 1024)
    rejected_sizes = (1, 100, 128, 255, 257, 511, 513, 1023, 1025, 2048, "abc")
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _thumbnail_job(client, service, fake_comfyui, _image_bytes(64, 32))
        for size in accepted_sizes:
            response = client.get(
                f"/jobs/{job_id}/images/0/thumbnail", params={"size": size}
            )
            assert response.status_code == 200, f"size {size}: {response.text}"

        for size in rejected_sizes:
            response = client.get(
                f"/jobs/{job_id}/images/0/thumbnail", params={"size": size}
            )
            assert response.status_code == 422, (
                f"size {size} returned {response.status_code}"
            )

        operation = client.app.openapi()["paths"][
            "/jobs/{job_id}/images/{index}/thumbnail"
        ]["get"]
        size_parameter = next(
            parameter
            for parameter in operation["parameters"]
            if parameter["in"] == "query" and parameter["name"] == "size"
        )

    assert size_parameter["schema"]["enum"] == list(accepted_sizes)


def test_thumbnail_cache_is_atomic_and_does_not_change_image_count(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _thumbnail_job(client, service, fake_comfyui, _image_bytes(400, 200))
        original_open = image_module.Image.open
        original_replace = image_module.os.replace
        opened = 0
        replacements: list[tuple[Path, Path]] = []

        def counted_open(*args, **kwargs):
            nonlocal opened
            opened += 1
            return original_open(*args, **kwargs)

        def tracked_replace(source, destination):
            replacements.append((Path(source), Path(destination)))
            return original_replace(source, destination)

        monkeypatch.setattr(image_module.Image, "open", counted_open)
        monkeypatch.setattr(image_module.os, "replace", tracked_replace)
        url = f"/jobs/{job_id}/images/0/thumbnail"
        first = client.get(url)
        second = client.get(url)
        cache_path = service.images.root / job_id / "thumbs" / "256" / "0.jpg"

    assert first.status_code == second.status_code == 200
    assert first.content == second.content
    assert cache_path.is_file()
    assert opened == 1
    assert len(replacements) == 1
    temporary_path, destination = replacements[0]
    assert temporary_path.parent == cache_path.parent
    assert destination == cache_path
    assert not temporary_path.exists()
    assert list(cache_path.parent.glob(".*.tmp")) == []
    assert service.images.count(job_id) == 1


def test_late_thumbnail_request_does_not_recreate_a_purged_job_directory(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _thumbnail_job(client, service, fake_comfyui, _image_bytes(64, 32))
        job_directory = service.images.root / job_id
        service.images.delete(job_id)

        response = client.get(f"/jobs/{job_id}/images/0/thumbnail")
        direct_result = service.images.get_thumbnail(job_id, 0, 256)

    assert response.status_code == 404
    assert direct_result is None
    assert not job_directory.exists()


def test_deleting_job_removes_its_thumbnail_cache(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _thumbnail_job(client, service, fake_comfyui, _image_bytes(64, 32))
        thumbnail = client.get(f"/jobs/{job_id}/images/0/thumbnail")
        job_directory = service.images.root / job_id
        deleted = client.delete(f"/jobs/{job_id}")

    assert thumbnail.status_code == 200
    assert deleted.status_code == 204
    assert not job_directory.exists()


def test_thumbnail_corrupt_png_is_404_and_logs_only_exception_class(
    tmp_path, fake_comfyui, caplog
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service), raise_server_exceptions=False) as client:
        job_id = _thumbnail_job(client, service, fake_comfyui, _image_bytes(64, 32))
        service.images.put(job_id, 0, b"corrupt png payload")
        image_path = service.images.root / job_id / "0.png"
        caplog.set_level(logging.WARNING, logger="waifu_api.images")
        response = client.get(f"/jobs/{job_id}/images/0/thumbnail")

    assert response.status_code == 404
    assert str(image_path) not in response.text
    records = [record for record in caplog.records if record.name == "waifu_api.images"]
    assert records
    assert records[-1].message == "UnidentifiedImageError"
    assert str(image_path) not in caplog.text


def test_thumbnail_over_limit_png_is_refused_before_decode(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service), raise_server_exceptions=False) as client:
        job_id = _thumbnail_job(client, service, fake_comfyui, _image_bytes(64, 32))
        service.images.put(job_id, 0, _png_header_only(8000, 8001))
        decode_calls = 0

        class OversizedPngHeader:
            size = (8000, 8001)

            def __enter__(self):
                return self

            def __exit__(self, exc_type, exc_value, traceback):
                return None

            def load(self):
                nonlocal decode_calls
                decode_calls += 1

        def open_header(path, *, formats):
            assert path.name == "0.png"
            assert formats == ["PNG"]
            return OversizedPngHeader()

        monkeypatch.setattr(image_module.Image, "open", open_header)
        response = client.get(f"/jobs/{job_id}/images/0/thumbnail")

    assert response.status_code == 404
    assert decode_calls == 0


def test_thumbnail_refuses_non_png_bytes_under_png_name(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service), raise_server_exceptions=False) as client:
        job_id = _thumbnail_job(client, service, fake_comfyui, _image_bytes(64, 32))
        service.images.put(job_id, 0, _image_bytes(64, 32, "JPEG"))
        response = client.get(f"/jobs/{job_id}/images/0/thumbnail")

    assert response.status_code == 404


def test_image_responses_use_private_revalidating_etags(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _thumbnail_job(client, service, fake_comfyui, _image_bytes(320, 160))
        image_url = f"/jobs/{job_id}/images/0"
        full_response = client.get(image_url)
        full_etag = full_response.headers["etag"]
        full_not_modified = client.get(image_url, headers={"If-None-Match": full_etag})
        thumbnail_url = f"{image_url}/thumbnail"
        thumbnail_response = client.get(thumbnail_url)
        thumbnail_etag = thumbnail_response.headers["etag"]
        cache_path = service.images.root / job_id / "thumbs" / "256" / "0.jpg"
        original_read_bytes = Path.read_bytes
        cache_reads: list[Path] = []

        def tracked_read_bytes(path, *args, **kwargs):
            if path == cache_path:
                cache_reads.append(path)
                raise AssertionError("conditional request read the cache file")
            return original_read_bytes(path, *args, **kwargs)

        def fail_decode(*args, **kwargs):
            raise AssertionError("conditional request decoded the image")

        monkeypatch.setattr(Path, "read_bytes", tracked_read_bytes)
        monkeypatch.setattr(image_module.Image, "open", fail_decode)
        thumbnail_not_modified = client.get(
            thumbnail_url, headers={"If-None-Match": thumbnail_etag}
        )

    for response in (full_response, full_not_modified, thumbnail_response):
        assert response.headers["cache-control"] == "private, no-cache"
        assert "immutable" not in response.headers["cache-control"]
        assert response.headers["etag"].startswith('"')
        assert response.headers["etag"].endswith('"')
        assert not response.headers["etag"].startswith('W/"')
    assert full_response.status_code == 200
    assert full_not_modified.status_code == 304
    assert full_not_modified.content == b""
    assert thumbnail_response.status_code == 200
    assert thumbnail_not_modified.status_code == 304
    assert thumbnail_not_modified.headers["etag"] == thumbnail_etag
    assert cache_reads == []


def _image_size_rows(service: JobService, job_id: str) -> list[tuple[int, int, int]]:
    with sqlite3.connect(service.store.path) as db:
        return db.execute(
            "SELECT image_index, width, height FROM job_images WHERE job_id = ? "
            "ORDER BY image_index",
            (job_id,),
        ).fetchall()


def _complete_job_with_images(
    client: TestClient, service: JobService, fake_comfyui, images: list[bytes]
) -> str:
    created = client.post("/jobs", json={"workflow": "txt2img", "inputs": {}})
    job_id = created.json()["id"]
    backend_ref = service.store.get(job_id).backend_ref
    refs = []
    for number, data in enumerate(images):
        fake_comfyui.set_image(f"{number}.png", "", "output", data)
        refs.append({"filename": f"{number}.png", "subfolder": "", "type": "output"})
    fake_comfyui.complete(backend_ref, {"7": {"images": refs}})
    return job_id


def test_ingestion_records_image_sizes_and_responses_carry_them(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _complete_job_with_images(
            client,
            service,
            fake_comfyui,
            [_image_bytes(64, 48), b"not a png", _image_bytes(30, 90)],
        )
        job = client.get(f"/jobs/{job_id}").json()
        listed = client.get("/jobs").json()
        album = client.post("/albums", json={"name": "sizes"}).json()["id"]
        for index in (0, 1):
            response = client.put(f"/albums/{album}/items/{job_id}/{index}")
            assert response.status_code == 204
        items = client.get(f"/albums/{album}/items").json()

    assert job["state"] == "succeeded", "an unreadable image does not fail the job"
    assert [(image["width"], image["height"]) for image in job["images"]] == [
        (64, 48),
        (None, None),
        (30, 90),
    ]
    assert listed[0]["images"] == job["images"]
    assert _image_size_rows(service, job_id) == [(0, 64, 48), (2, 30, 90)], (
        "an image whose size cannot be read gets no row"
    )
    assert {item["image_index"]: (item["width"], item["height"]) for item in items} == {
        0: (64, 48),
        1: (None, None),
    }


def test_deleting_or_purging_a_job_removes_its_image_sizes(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        deleted = _complete_job(client, service, fake_comfyui, _image_bytes(8, 4))
        purged = _complete_job(client, service, fake_comfyui, _image_bytes(4, 8))
        kept = _complete_job(client, service, fake_comfyui, _image_bytes(2, 2))
        for job_id in (deleted, purged, kept):
            assert client.get(f"/jobs/{job_id}").json()["state"] == "succeeded"
            assert _image_size_rows(service, job_id)

        assert client.delete(f"/jobs/{deleted}").status_code == 204
        assert client.post(f"/jobs/{purged}/trash").status_code == 200
        assert service.purge_expired(datetime.now(UTC) + timedelta(days=1)) == 1

    assert _image_size_rows(service, deleted) == []
    assert _image_size_rows(service, purged) == []
    assert _image_size_rows(service, kept) == [(0, 2, 2)]
