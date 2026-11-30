"""Each error raise site returns its registered code beside its unchanged detail."""

from __future__ import annotations

from collections.abc import Callable
from contextlib import ExitStack
from dataclasses import dataclass, replace
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from starlette.exceptions import HTTPException as StarletteHTTPException
from waifu_api import models_engine
from waifu_api.albums import InvalidAlbumName
from waifu_api.app import (
    create_app,
    provide_albums,
    provide_characters,
    provide_tag_groups,
)
from waifu_api.backend import BackendUnavailable
from waifu_api.characters import InvalidCharacterName
from waifu_api.comfyui import ComfyUIBackend
from waifu_api.detail import DetectorUnavailable
from waifu_api.errors import ErrorCode, http_exception_response
from waifu_api.images import ImageStore
from waifu_api.jobs import JobService
from waifu_api.mask_image import MaskImageError
from waifu_api.models_client import ModelsHelperError
from waifu_api.models_lock import ModelsLock
from waifu_api.presets import MaskDetailPreset, Preset, PresetCatalog
from waifu_api.source_image import MAX_SOURCE_BASE64_LENGTH, SourceImageError
from waifu_api.store import SqliteJobStore
from waifu_api.tag_groups import InvalidTagGroupName
from waifu_api.tagger import Tagger
from waifu_api.workflows import load_registry

from apps.api.tests.error_bodies import error_body_problem
from apps.api.tests.fakes.definitions import (
    PRESET_NAME,
    TXT2IMG_WORKFLOW,
)
from apps.api.tests.test_models_helper import _app as _helper_app
from apps.api.tests.test_models_helper import _engine as _helper_engine
from apps.api.tests.test_models_helper import _headers as _helper_headers
from apps.api.tests.test_tagger import REFUSAL_BOUND, _within

ADMIN_TOKEN = "configured-admin-token-24"
LIST_DETAIL = object()


def _mask_detail_catalog() -> PresetCatalog:
    """One preset with a mask detail workflow, for a request that names none."""
    bounds = {"default": 0.5, "min": 0.05, "max": 1.0}
    preset = Preset(
        name=PRESET_NAME,
        workflow=TXT2IMG_WORKFLOW,
        model="example-model.safetensors",
        license="Example",
        source_url="https://models.example.test",
        style_tags=[],
        negative_tags=[],
        params={},
        rating={},
        mask_detail=MaskDetailPreset(
            workflow="mask-detail",
            denoise=bounds,
            crop_factor=bounds,
            guide_size=bounds,
            feather=None,
            params={},
        ),
    )
    return PresetCatalog(enabled={PRESET_NAME: preset}, default=PRESET_NAME)


class Ctx:
    """Builds the api or helper a case needs and closes it after the case."""

    def __init__(self, tmp_path, fake_comfyui, monkeypatch, stack: ExitStack):
        self.tmp_path = tmp_path
        self.monkeypatch = monkeypatch
        self.stack = stack
        self.service = JobService(
            load_registry(),
            SqliteJobStore(tmp_path / "api.sqlite"),
            ComfyUIBackend("http://fake", fake_comfyui.client()),
            ImageStore(tmp_path / "images"),
            history_sleep=lambda _: None,
        )

    def api(
        self,
        *,
        service: bool = True,
        catalog: PresetCatalog | None = None,
        start: bool = True,
    ) -> TestClient:
        app = create_app(self.service if service else None, catalog)
        client = TestClient(app, raise_server_exceptions=False)
        if start:
            self.stack.enter_context(client)
        else:
            self.stack.callback(client.close)
        return client

    def job(self, client: TestClient) -> str:
        response = client.post("/jobs", json={"workflow": "txt2img", "inputs": {}})
        assert response.status_code == 201, response.text
        return response.json()["id"]

    def album(self, client: TestClient) -> str:
        response = client.post("/albums", json={"name": "Favourites"})
        assert response.status_code == 201, response.text
        return response.json()["id"]

    def failing_create(self, error: Exception) -> TestClient:
        def create(*args: Any, **kwargs: Any) -> Any:
            raise error

        self.monkeypatch.setattr(self.service, "create", create)
        return self.api()

    def fake_record(self, client: TestClient, workflow: str, inputs: dict) -> str:
        job_id = self.job(client)
        record = replace(
            self.service.store.get(job_id), workflow=workflow, inputs=inputs
        )
        self.monkeypatch.setattr(self.service.store, "get", lambda _id: record)
        return job_id

    def refusing(self, provider, error: Exception) -> TestClient:
        class Refusing:
            def __getattr__(self, name: str) -> Callable[..., Any]:
                def refuse(*args: Any, **kwargs: Any) -> Any:
                    raise error

                return refuse

        client = self.api()
        client.app.dependency_overrides[provider] = Refusing
        return client

    def models(self, stub: object | None) -> TestClient:
        self.monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
        client = self.api()
        client.app.state.models_client = stub
        self.models_app = client.app
        return client

    def model_action(self, stub: object | None, action: str = "download"):
        client = self.models(stub)
        filename = client.app.state.models_lock.models[0].filename
        return client.post(
            f"/models/{filename}/{action}", headers={"X-Admin-Token": ADMIN_TOKEN}
        )

    def helper(self, *, token: str | None = "default") -> TestClient:
        engine = _helper_engine(self.tmp_path)
        self.engine = engine
        app = _helper_app(engine) if token == "default" else _helper_app(engine, token)
        client = TestClient(app, raise_server_exceptions=False)
        self.stack.enter_context(client)
        return client


class HelperStub:
    def __init__(self, ctx: Ctx, *, error=None, row=None):
        self.ctx, self.error, self.row = ctx, error, row

    def _act(self, *args: Any) -> Any:
        if self.error is not None:
            raise self.error
        row = self.row
        return row(self.ctx) if callable(row) else row

    download = verify = cancel = _act


def _helper_error(code: str):
    return lambda ctx: ctx.model_action(HelperStub(ctx, error=ModelsHelperError(code)))


def _raise(error: Exception) -> Callable[..., Any]:
    def fail(*args: Any, **kwargs: Any) -> Any:
        raise error

    return fail


def _direct(exc: StarletteHTTPException) -> httpx.Response:
    response = http_exception_response(exc)
    return httpx.Response(
        response.status_code,
        headers=dict(response.headers),
        content=response.body,
        request=httpx.Request("GET", "http://testserver/direct"),
    )


def _with_image_count(ctx: Ctx, client: TestClient) -> str:
    job_id = ctx.job(client)
    ctx.service.store.update(job_id, image_count=1)
    return job_id


def _cancel_running_if_queued(ctx: Ctx) -> httpx.Response:
    client = ctx.api()
    job_id = ctx.job(client)
    ctx.service.store.update(job_id, state="running")
    return client.delete(f"/jobs/{job_id}", params={"only_if_queued": "true"})


def _thumbnail_not_rendered(ctx: Ctx) -> httpx.Response:
    client = ctx.api()
    job_id = _with_image_count(ctx, client)
    ctx.monkeypatch.setattr(ctx.service.images, "get", lambda *_: b"png")
    ctx.monkeypatch.setattr(ctx.service.images, "get_thumbnail", lambda *_: None)
    return client.get(f"/jobs/{job_id}/images/0/thumbnail")


def _source(media_type: str):
    def scenario(ctx: Ctx) -> httpx.Response:
        client = ctx.api()
        source = {"sha256": "a" * 64, "media_type": media_type}
        job_id = ctx.fake_record(client, "img2img", {"source_image": source})
        return client.get(f"/jobs/{job_id}/source")

    return scenario


def _mask_missing(ctx: Ctx) -> httpx.Response:
    client = ctx.api()
    mask_input = SimpleNamespace(type="mask")
    definition = SimpleNamespace(contract=SimpleNamespace(inputs={"mask": mask_input}))
    ctx.monkeypatch.setitem(ctx.service.registry, "masked", definition)
    job_id = ctx.fake_record(client, "masked", {"mask": {"sha256": "a" * 64}})
    return client.get(f"/jobs/{job_id}/mask")


def _album_item_missing(ctx: Ctx) -> httpx.Response:
    client = ctx.api()
    album_id = ctx.album(client)
    return client.delete(f"/albums/{album_id}/items/{ctx.job(client)}/0")


def _album_add(job: str):
    def scenario(ctx: Ctx) -> httpx.Response:
        client = ctx.api()
        album_id = ctx.album(client)
        job_id = "missing" if job == "missing" else ctx.job(client)
        if job == "trashed":
            ctx.service.store.update(job_id, trashed_at="2026-10-31T00:00:00+00:00")
        return client.put(f"/albums/{album_id}/items/{job_id}/0")

    return scenario


def _mark(job: str):
    def scenario(ctx: Ctx) -> httpx.Response:
        client = ctx.api()
        job_id = "missing" if job == "missing" else ctx.job(client)
        if job == "trashed":
            ctx.service.store.update(
                job_id, image_count=1, trashed_at="2026-10-31T00:00:00+00:00"
            )
        return client.put(f"/jobs/{job_id}/images/0/favorite")

    return scenario


def _cover_not_member(ctx: Ctx) -> httpx.Response:
    client = ctx.api()
    album_id = ctx.album(client)
    cover = {"job_id": ctx.job(client), "image_index": 0}
    return client.put(f"/albums/{album_id}/cover", json=cover)


def _twice(path: str, body: dict):
    def scenario(ctx: Ctx) -> httpx.Response:
        client = ctx.api()
        assert client.post(path, json=body).status_code == 201
        return client.post(path, json=body)

    return scenario


def _idempotency_conflict(ctx: Ctx) -> httpx.Response:
    client = ctx.api()
    headers = {"Idempotency-Key": "retry-1"}
    first = {"workflow": "txt2img", "inputs": {"prompt": "a"}}
    assert client.post("/jobs", json=first, headers=headers).status_code == 201
    second = {"workflow": "txt2img", "inputs": {"prompt": "b"}}
    return client.post("/jobs", json=second, headers=headers)


def _helper_engine_error(method: str, error: Exception, action: str):
    def scenario(ctx: Ctx) -> httpx.Response:
        client = ctx.helper()
        ctx.monkeypatch.setattr(ctx.engine, method, _raise(error))
        return client.post(
            f"/models/tiny.safetensors/{action}", headers=_helper_headers()
        )

    return scenario


def _helper_list_fails(ctx: Ctx) -> httpx.Response:
    client = ctx.helper()
    ctx.monkeypatch.setattr(ctx.engine, "busy", _raise(RuntimeError("/models/x")))
    return client.get("/models", headers=_helper_headers())


def _no_tagger_locked(ctx: Ctx) -> httpx.Response:
    # A models folder the api can read, with no tagger in the lock.
    ctx.monkeypatch.setenv("WAIFU_MODELS_DIR", str(ctx.tmp_path))
    return ctx.api().post("/tags/analyze", json=TAG_UPLOAD)


def _tagger_held(ctx: Ctx) -> httpx.Response:
    client = ctx.api()
    with client.app.state.tagger.reserved():
        # Bounded, so a reservation that waits fails the case instead of hanging it.
        return _within(
            REFUSAL_BOUND, lambda: client.post("/tags/analyze", json=TAG_UPLOAD)
        )


def _tagger_without_folder(ctx: Ctx) -> httpx.Response:
    client = ctx.api()
    row = {
        "kind": "tagger",
        "size": 1,
        "sha256": "a" * 64,
        "source_url": "https://example.test/t",
        "license": "test",
        "tested_on": [],
        "required_by": [],
    }
    lock = ModelsLock.model_validate(
        {
            "models": [
                {**row, "filename": "t.onnx", "tags_csv": "t.csv"},
                {**row, "filename": "t.csv"},
            ]
        }
    )
    client.app.state.tagger = Tagger(lock, ctx.tmp_path / "absent" / "taggers")
    return client.post("/tags/analyze", json=TAG_UPLOAD)


@dataclass(frozen=True)
class Case:
    id: str
    status: int
    code: ErrorCode
    detail: Any
    scenario: Callable[[Ctx], httpx.Response]
    params: dict[str, str | int] | None = None


INTERNAL = "Internal Server Error"
SOURCE_404 = "source image not found"
MASK_404 = "mask image not found"
JOB_404 = "job not found"
IMAGE_404 = "image not found"
C = ErrorCode
# A 1×1 PNG, as the web uploads it for tag analysis.
TAG_UPLOAD = {
    "source": {
        "kind": "upload",
        "data": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
    }
}

CASES = [
    # Shared request handling.
    Case(
        "request-validation",
        422,
        C.VALIDATION_ERROR,
        LIST_DETAIL,
        lambda ctx: ctx.api().post("/albums", json={"name": 12}),
    ),
    Case(
        "unknown-route",
        404,
        C.NOT_FOUND,
        "Not Found",
        lambda ctx: ctx.api().get("/no-such-route"),
    ),
    Case(
        "method-not-allowed",
        405,
        C.METHOD_NOT_ALLOWED,
        "Method Not Allowed",
        lambda ctx: ctx.api().delete("/presets"),
    ),
    # No route raises a framework HTTPException other than 404 or 405, so the
    # fallback code is reached only through the shared response function.
    Case(
        "framework-fallback",
        418,
        C.HTTP_ERROR,
        "teapot",
        lambda ctx: _direct(StarletteHTTPException(418, "teapot")),
    ),
    Case(
        "unhandled-exception",
        500,
        C.INTERNAL_ERROR,
        INTERNAL,
        lambda ctx: (
            ctx.monkeypatch.setattr(
                ctx.service, "list", _raise(RuntimeError("/var/secret"))
            ),
            ctx.api().get("/jobs"),
        )[1],
    ),
    Case(
        "service-not-ready",
        503,
        C.JOB_SERVICE_NOT_READY,
        "job service is not ready",
        lambda ctx: ctx.api(service=False, start=False).get("/jobs"),
    ),
    Case(
        "presets-not-ready",
        503,
        C.PRESETS_NOT_READY,
        "presets are not ready",
        lambda ctx: ctx.api(start=False).get("/presets"),
    ),
    Case(
        "tagger-not-ready",
        503,
        C.TAGGER_UNAVAILABLE,
        "tagger is not ready",
        lambda ctx: ctx.api(start=False).post("/tags/analyze", json=TAG_UPLOAD),
    ),
    Case(
        "tagger-busy",
        429,
        C.TAGGER_BUSY,
        "another image is being analyzed",
        lambda ctx: _tagger_held(ctx),
    ),
    Case(
        "tagger-folder-unavailable",
        503,
        C.TAGGER_FOLDER_UNAVAILABLE,
        "the models folder is not available to the api",
        lambda ctx: _tagger_without_folder(ctx),
    ),
    Case(
        "tagger-unavailable",
        503,
        C.TAGGER_UNAVAILABLE,
        "no tagger model is locked",
        lambda ctx: _no_tagger_locked(ctx),
    ),
    # Admin access.
    Case(
        "foreign-host",
        403,
        C.FORBIDDEN,
        "forbidden",
        lambda ctx: ctx.api().get("/jobs", headers={"Host": "evil.test"}),
    ),
    Case(
        "admin-token-unset",
        403,
        C.ADMIN_TOKEN_NOT_CONFIGURED,
        "admin token is not configured",
        lambda ctx: ctx.api().post(
            "/models/cancel", headers={"X-Admin-Token": ADMIN_TOKEN}
        ),
    ),
    # Jobs.
    Case(
        "get-job",
        404,
        C.JOB_NOT_FOUND,
        JOB_404,
        lambda ctx: ctx.api().get("/jobs/missing"),
    ),
    Case(
        "trash-job",
        404,
        C.JOB_NOT_FOUND,
        JOB_404,
        lambda ctx: ctx.api().post("/jobs/missing/trash"),
    ),
    Case(
        "restore-job",
        404,
        C.JOB_NOT_FOUND,
        JOB_404,
        lambda ctx: ctx.api().post("/jobs/missing/restore"),
    ),
    Case(
        "delete-job",
        404,
        C.JOB_NOT_FOUND,
        JOB_404,
        lambda ctx: ctx.api().delete("/jobs/missing"),
    ),
    Case(
        "trash-active-job",
        409,
        C.JOB_ACTIVE,
        "active",
        lambda ctx: (c := ctx.api()).post(f"/jobs/{ctx.job(c)}/trash"),
    ),
    Case(
        "guarded-delete",
        409,
        C.JOB_NOT_TRASHED,
        "not trashed",
        lambda ctx: (c := ctx.api()).delete(
            f"/jobs/{ctx.job(c)}", params={"only_if_trashed": "true"}
        ),
    ),
    Case(
        "queued-only-cancel",
        409,
        C.JOB_NOT_QUEUED,
        "not queued",
        _cancel_running_if_queued,
    ),
    Case(
        "unknown-cursor",
        404,
        C.JOB_CURSOR_NOT_FOUND,
        "job cursor not found",
        lambda ctx: ctx.api().get("/jobs", params={"before": "missing"}),
    ),
    Case(
        "jobs-unfiled-trashed",
        422,
        C.VALIDATION_ERROR,
        [
            {
                "type": "value_error",
                "loc": ["query", "unfiled"],
                "msg": "unfiled cannot be combined with trashed",
            }
        ],
        lambda ctx: ctx.api().get("/jobs", params={"unfiled": True, "trashed": True}),
    ),
    Case(
        "jobs-active-trashed",
        422,
        C.VALIDATION_ERROR,
        [
            {
                "type": "value_error",
                "loc": ["query", "active"],
                "msg": "active cannot be combined with trashed",
            }
        ],
        lambda ctx: ctx.api().get("/jobs", params={"active": True, "trashed": True}),
    ),
    Case(
        "delete-backend-unavailable",
        503,
        C.BACKEND_UNAVAILABLE,
        "backend unavailable; the job was kept",
        lambda ctx: (
            ctx.monkeypatch.setattr(
                ctx.service, "delete", _raise(BackendUnavailable("/private"))
            ),
            ctx.api().delete("/jobs/any"),
        )[1],
    ),
    Case(
        "unknown-preset",
        422,
        C.UNKNOWN_PRESET,
        {"errors": ["unknown or disabled preset: nope"]},
        lambda ctx: ctx.api().post(
            "/jobs", json={"workflow": "txt2img", "inputs": {}, "preset": "nope"}
        ),
        {"preset": "nope"},
    ),
    Case(
        "preset-workflow-mismatch",
        422,
        C.PRESET_WORKFLOW_MISMATCH,
        {
            "errors": [
                (
                    f"preset {PRESET_NAME!r} uses workflow {TXT2IMG_WORKFLOW!r}, "
                    "not 'txt2img'"
                )
            ]
        },
        lambda ctx: ctx.api().post(
            "/jobs",
            json={"workflow": "txt2img", "inputs": {}, "preset": PRESET_NAME},
        ),
        {
            "preset": PRESET_NAME,
            "preset_workflow": TXT2IMG_WORKFLOW,
            "workflow": "txt2img",
        },
    ),
    Case(
        "detail-unavailable",
        422,
        C.DETAIL_UNAVAILABLE,
        "detail needs a preset with a detail workflow",
        lambda ctx: ctx.api().post(
            "/jobs",
            json={
                "workflow": TXT2IMG_WORKFLOW,
                "inputs": {},
                "preset": PRESET_NAME,
                "detail": {"detector": "bbox/detector.pt"},
            },
        ),
        {"preset": PRESET_NAME},
    ),
    Case(
        "detector-unavailable",
        422,
        C.DETECTOR_UNAVAILABLE,
        "detail step 2: detector 'bbox/detector.pt' has no file at ultralytics/bbox/detector.pt",
        lambda ctx: ctx.failing_create(
            DetectorUnavailable(
                "bbox/detector.pt", "has no file at ultralytics/bbox/detector.pt", 2
            )
        ).post("/jobs", json={"workflow": "txt2img", "inputs": {}}),
        {"detector": "bbox/detector.pt"},
    ),
    Case(
        "mask-detail-unavailable",
        422,
        C.MASK_DETAIL_UNAVAILABLE,
        "mask detail needs a preset with a mask detail workflow",
        lambda ctx: ctx.api(catalog=_mask_detail_catalog()).post(
            "/jobs", json={"workflow": "mask-detail", "inputs": {}}
        ),
        {"preset": ""},
    ),
    Case(
        "no-model-deployed",
        422,
        C.NO_MODEL_DEPLOYED,
        "no model is deployed",
        lambda ctx: ctx.api(catalog=PresetCatalog(enabled={}, default=None)).post(
            "/jobs", json={"workflow": "txt2img", "inputs": {}}
        ),
    ),
    Case(
        "unknown-workflow",
        422,
        C.UNKNOWN_WORKFLOW,
        {"errors": ["unknown workflow: nope"]},
        lambda ctx: ctx.api().post("/jobs", json={"workflow": "nope", "inputs": {}}),
        {"workflow": "nope"},
    ),
    Case(
        "invalid-inputs",
        422,
        C.INVALID_INPUTS,
        {"errors": ["unknown input: bogus"]},
        lambda ctx: ctx.api().post(
            "/jobs", json={"workflow": "txt2img", "inputs": {"bogus": 1}}
        ),
    ),
    Case(
        "idempotency-conflict",
        409,
        C.IDEMPOTENCY_CONFLICT,
        "idempotency key 'retry-1' was used with a different request",
        _idempotency_conflict,
        {"key": "retry-1"},
    ),
    # Source image and mask uploads.
    Case(
        "source-field-too-long",
        413,
        C.SOURCE_IMAGE_TOO_LARGE,
        "source image must be at most 8 MiB",
        lambda ctx: ctx.api().post(
            "/jobs",
            json={
                "workflow": "img2img",
                "inputs": {},
                "source": {
                    "kind": "upload",
                    "data": "A" * (MAX_SOURCE_BASE64_LENGTH + 1),
                },
            },
        ),
    ),
    *[
        Case(
            f"source-error-{status}",
            status,
            code,
            "source refused",
            lambda ctx, status=status: ctx.failing_create(
                SourceImageError("source refused", status_code=status)
            ).post("/jobs", json={"workflow": "txt2img", "inputs": {}}),
        )
        for status, code in [
            (413, C.SOURCE_IMAGE_TOO_LARGE),
            (415, C.SOURCE_IMAGE_UNSUPPORTED_TYPE),
            (422, C.SOURCE_IMAGE_INVALID),
            (400, C.SOURCE_IMAGE_INVALID),
        ]
    ],
    *[
        Case(
            f"mask-error-{status}",
            status,
            code,
            "mask refused",
            lambda ctx, status=status: ctx.failing_create(
                MaskImageError("mask refused", status_code=status)
            ).post("/jobs", json={"workflow": "txt2img", "inputs": {}}),
        )
        for status, code in [
            (413, C.MASK_TOO_LARGE),
            (415, C.MASK_UNSUPPORTED_TYPE),
            (422, C.MASK_INVALID),
            (400, C.MASK_INVALID),
        ]
    ],
    # Images.
    Case(
        "image-of-missing-job",
        404,
        C.IMAGE_NOT_FOUND,
        IMAGE_404,
        lambda ctx: ctx.api().get("/jobs/missing/images/0"),
    ),
    Case(
        "image-file-missing",
        404,
        C.IMAGE_NOT_FOUND,
        IMAGE_404,
        lambda ctx: (c := ctx.api()).get(f"/jobs/{_with_image_count(ctx, c)}/images/0"),
    ),
    Case(
        "thumbnail-size",
        422,
        C.INVALID_THUMBNAIL_SIZE,
        "size must be 256, 512 or 1024",
        lambda ctx: ctx.api().get("/jobs/any/images/0/thumbnail", params={"size": 300}),
    ),
    Case(
        "thumbnail-of-missing-job",
        404,
        C.IMAGE_NOT_FOUND,
        IMAGE_404,
        lambda ctx: ctx.api().get("/jobs/missing/images/0/thumbnail"),
    ),
    Case(
        "thumbnail-source-missing",
        404,
        C.IMAGE_NOT_FOUND,
        IMAGE_404,
        lambda ctx: (c := ctx.api()).get(
            f"/jobs/{_with_image_count(ctx, c)}/images/0/thumbnail"
        ),
    ),
    Case(
        "thumbnail-not-rendered",
        404,
        C.IMAGE_NOT_FOUND,
        IMAGE_404,
        _thumbnail_not_rendered,
    ),
    Case(
        "source-of-missing-job",
        404,
        C.SOURCE_IMAGE_NOT_FOUND,
        SOURCE_404,
        lambda ctx: ctx.api().get("/jobs/missing/source"),
    ),
    Case(
        "source-of-text-job",
        404,
        C.SOURCE_IMAGE_NOT_FOUND,
        SOURCE_404,
        lambda ctx: (c := ctx.api()).get(f"/jobs/{ctx.job(c)}/source"),
    ),
    Case(
        "source-media-type",
        404,
        C.SOURCE_IMAGE_NOT_FOUND,
        SOURCE_404,
        _source("image/gif"),
    ),
    Case(
        "source-file-missing",
        404,
        C.SOURCE_IMAGE_NOT_FOUND,
        SOURCE_404,
        _source("image/png"),
    ),
    Case(
        "mask-of-missing-job",
        404,
        C.MASK_IMAGE_NOT_FOUND,
        MASK_404,
        lambda ctx: ctx.api().get("/jobs/missing/mask"),
    ),
    Case(
        "mask-of-text-job",
        404,
        C.MASK_IMAGE_NOT_FOUND,
        MASK_404,
        lambda ctx: (c := ctx.api()).get(f"/jobs/{ctx.job(c)}/mask"),
    ),
    Case(
        "mask-file-missing",
        404,
        C.MASK_IMAGE_NOT_FOUND,
        MASK_404,
        _mask_missing,
    ),
    # Albums.
    Case(
        "album-missing",
        404,
        C.ALBUM_NOT_FOUND,
        "album not found",
        lambda ctx: ctx.api().get("/albums/missing/items"),
    ),
    Case(
        "add-to-missing-album",
        404,
        C.ALBUM_NOT_FOUND,
        "album not found",
        lambda ctx: (c := ctx.api()).put(f"/albums/missing/items/{ctx.job(c)}/0"),
    ),
    Case(
        "album-item-missing",
        404,
        C.ALBUM_ITEM_NOT_FOUND,
        "album item not found",
        _album_item_missing,
    ),
    Case(
        "cover-of-missing-album",
        404,
        C.ALBUM_NOT_FOUND,
        "album not found",
        lambda ctx: ctx.api().put(
            "/albums/missing/cover", json={"job_id": "missing", "image_index": 0}
        ),
    ),
    Case(
        "cover-not-member",
        404,
        C.ALBUM_COVER_NOT_MEMBER,
        "album cover is not an item of this album",
        _cover_not_member,
    ),
    Case(
        "album-name-conflict",
        409,
        C.ALBUM_NAME_CONFLICT,
        "album name already exists",
        _twice("/albums", {"name": "Favourites"}),
    ),
    # Request validation rejects these names before the service sees them.
    Case(
        "album-name-invalid",
        422,
        C.INVALID_ALBUM_NAME,
        "album name must contain 1–64 characters",
        lambda ctx: ctx.refusing(
            provide_albums, InvalidAlbumName("album name must contain 1–64 characters")
        ).post("/albums", json={"name": "valid"}),
    ),
    Case(
        "albums-of-missing-job",
        404,
        C.JOB_NOT_FOUND,
        JOB_404,
        lambda ctx: ctx.api().get("/jobs/missing/albums"),
    ),
    Case("add-missing-job", 404, C.JOB_NOT_FOUND, JOB_404, _album_add("missing")),
    Case("add-trashed-job", 404, C.JOB_NOT_FOUND, JOB_404, _album_add("trashed")),
    Case("add-missing-image", 404, C.IMAGE_NOT_FOUND, IMAGE_404, _album_add("open")),
    # Favorites.
    Case("mark-missing-job", 404, C.JOB_NOT_FOUND, JOB_404, _mark("missing")),
    Case("mark-trashed-job", 404, C.JOB_NOT_FOUND, JOB_404, _mark("trashed")),
    Case("mark-missing-image", 404, C.IMAGE_NOT_FOUND, IMAGE_404, _mark("open")),
    Case(
        "favorite-cursor-incomplete",
        422,
        C.VALIDATION_ERROR,
        "before_favorited_at, before_job_id and before_image_index "
        "must be given together",
        lambda ctx: ctx.api().get(
            "/favorites", params={"before_job_id": "missing", "before_image_index": 0}
        ),
    ),
    Case(
        "favorite-cursor-time",
        422,
        C.VALIDATION_ERROR,
        "before_favorited_at must be an ISO 8601 time with a UTC offset",
        lambda ctx: ctx.api().get(
            "/favorites",
            params={
                "before_favorited_at": "2026-01-02T00:00:00",
                "before_job_id": "missing",
                "before_image_index": 0,
            },
        ),
    ),
    # Character cards.
    Case(
        "character-missing",
        404,
        C.CHARACTER_NOT_FOUND,
        "character card not found",
        lambda ctx: ctx.api().get("/characters/missing"),
    ),
    Case(
        "character-name-conflict",
        409,
        C.CHARACTER_NAME_CONFLICT,
        "character card with this name already exists",
        _twice("/characters", {"name": "Ann"}),
    ),
    Case(
        "character-name-invalid",
        422,
        C.INVALID_CHARACTER_NAME,
        "character name must contain 1–64 characters",
        lambda ctx: ctx.refusing(
            provide_characters,
            InvalidCharacterName("character name must contain 1–64 characters"),
        ).post("/characters", json={"name": "Ann"}),
    ),
    # Tag groups.
    Case(
        "tag-group-missing",
        404,
        C.TAG_GROUP_NOT_FOUND,
        "tag group not found",
        lambda ctx: ctx.api().get("/tag-groups/missing"),
    ),
    Case(
        "tag-group-name-conflict",
        409,
        C.TAG_GROUP_NAME_CONFLICT,
        "a style tag group with this name already exists",
        _twice("/tag-groups", {"name": "Hair", "kind": "style", "tags": ["a"]}),
        {"kind": "style"},
    ),
    Case(
        "tag-group-name-invalid",
        422,
        C.INVALID_TAG_GROUP_NAME,
        "tag group name must contain 1–64 characters",
        lambda ctx: ctx.refusing(
            provide_tag_groups,
            InvalidTagGroupName("tag group name must contain 1–64 characters"),
        ).post("/tag-groups", json={"name": "Hair", "kind": "style", "tags": ["a"]}),
    ),
    Case(
        "tag-group-tags-invalid",
        422,
        C.INVALID_TAG_GROUP_TAGS,
        "tag group must contain at least one non-empty tag",
        lambda ctx: ctx.api().post(
            "/tag-groups", json={"name": "Hair", "kind": "style", "tags": ["  "]}
        ),
    ),
    # Models routes.
    Case(
        "models-request-body",
        422,
        C.REQUEST_BODY_NOT_ALLOWED,
        "request body is not allowed",
        lambda ctx: ctx.api().request("GET", "/models", content=b"{}"),
    ),
    Case(
        "models-unlisted-file",
        404,
        C.UNKNOWN_MODEL,
        "unknown model",
        lambda ctx: ctx.models(None).post(
            "/models/not-in-lock/download", headers={"X-Admin-Token": ADMIN_TOKEN}
        ),
    ),
    Case("models-busy", 409, C.MODEL_BUSY, "busy", _helper_error("busy")),
    Case(
        "models-already-present",
        409,
        C.MODEL_ALREADY_PRESENT,
        "already_present",
        _helper_error("already_present"),
    ),
    Case(
        "models-not-present",
        409,
        C.MODEL_NOT_PRESENT,
        "not_present",
        _helper_error("not_present"),
    ),
    Case(
        "models-helper-stale",
        409,
        C.MODELS_LOCK_STALE,
        "stale",
        _helper_error("stale"),
    ),
    Case(
        "models-helper-unknown",
        404,
        C.UNKNOWN_MODEL,
        "unknown model",
        _helper_error("unknown model"),
    ),
    Case(
        "models-helper-rejected",
        502,
        C.HELPER_REJECTED,
        "helper rejected the request",
        _helper_error("rejected"),
    ),
    Case(
        "models-helper-unreachable",
        503,
        C.HELPER_UNREACHABLE,
        "helper unreachable",
        _helper_error("unreachable"),
    ),
    Case(
        "models-row-digest",
        409,
        C.MODELS_LOCK_STALE,
        "stale",
        lambda ctx: ctx.model_action(HelperStub(ctx, row={"lock_digest": "other"})),
    ),
    Case(
        "models-row-mismatch",
        503,
        C.HELPER_UNREACHABLE,
        "helper unreachable",
        lambda ctx: ctx.model_action(
            HelperStub(
                ctx,
                row=lambda ctx: {
                    "lock_digest": ctx.models_app.state.models_lock_digest
                },
            )
        ),
    ),
    Case(
        "models-helper-raises",
        503,
        C.HELPER_UNREACHABLE,
        "helper unreachable",
        lambda ctx: ctx.model_action(
            HelperStub(ctx, error=RuntimeError("/private")), "verify"
        ),
    ),
    Case(
        "models-no-client",
        503,
        C.HELPER_UNREACHABLE,
        "helper unreachable",
        lambda ctx: ctx.model_action(None),
    ),
    Case(
        "models-cancel-conflict",
        409,
        C.MODEL_BUSY,
        "busy",
        lambda ctx: ctx.models(HelperStub(ctx, error=ModelsHelperError("busy"))).post(
            "/models/cancel", headers={"X-Admin-Token": ADMIN_TOKEN}
        ),
    ),
    # Models helper.
    Case(
        "helper-get-unknown",
        404,
        C.UNKNOWN_MODEL,
        "unknown model",
        lambda ctx: ctx.helper().get("/models/not-in-lock", headers=_helper_headers()),
    ),
    Case(
        "helper-path-like-name",
        404,
        C.UNKNOWN_MODEL,
        "unknown model",
        lambda ctx: ctx.helper().get("/models/a/b", headers=_helper_headers()),
    ),
    Case(
        "helper-download-unknown",
        404,
        C.UNKNOWN_MODEL,
        "unknown model",
        lambda ctx: ctx.helper().post(
            "/models/not-in-lock/download", headers=_helper_headers()
        ),
    ),
    Case(
        "helper-verify-unknown",
        404,
        C.UNKNOWN_MODEL,
        "unknown model",
        lambda ctx: ctx.helper().post(
            "/models/not-in-lock/verify", headers=_helper_headers()
        ),
    ),
    Case(
        "helper-download-busy",
        409,
        C.MODEL_BUSY,
        "busy",
        _helper_engine_error("start_download", models_engine.Busy(), "download"),
    ),
    Case(
        "helper-already-present",
        409,
        C.MODEL_ALREADY_PRESENT,
        "already_present",
        _helper_engine_error(
            "start_download", models_engine.AlreadyPresent(), "download"
        ),
    ),
    Case(
        "helper-verify-busy",
        409,
        C.MODEL_BUSY,
        "busy",
        _helper_engine_error("start_verify", models_engine.Busy(), "verify"),
    ),
    Case(
        "helper-not-present",
        409,
        C.MODEL_NOT_PRESENT,
        "not_present",
        _helper_engine_error("start_verify", models_engine.NotPresent(), "verify"),
    ),
    Case(
        "helper-stale-digest",
        409,
        C.MODELS_LOCK_STALE,
        "stale",
        lambda ctx: ctx.helper().post(
            "/models/cancel", headers={**_helper_headers(), "X-Lock-Digest": "old"}
        ),
    ),
    Case(
        "helper-wrong-token",
        403,
        C.FORBIDDEN,
        "forbidden",
        lambda ctx: ctx.helper().get("/models", headers=_helper_headers("x" * 30)),
    ),
    Case(
        "helper-token-unset",
        403,
        C.ADMIN_TOKEN_NOT_CONFIGURED,
        "admin token is not configured",
        lambda ctx: ctx.helper(token=None).get("/models", headers=_helper_headers()),
    ),
    Case(
        "helper-request-validation",
        422,
        C.VALIDATION_ERROR,
        LIST_DETAIL,
        lambda ctx: ctx.helper().post(
            "/models/cancel", params={"discard": "zz"}, headers=_helper_headers()
        ),
    ),
    Case(
        "helper-unhandled-exception",
        500,
        C.INTERNAL_ERROR,
        INTERNAL,
        _helper_list_fails,
    ),
]


@pytest.fixture
def ctx(tmp_path, fake_comfyui, monkeypatch):
    with ExitStack() as stack:
        context = Ctx(tmp_path, fake_comfyui, monkeypatch, stack)
        yield context


@pytest.mark.parametrize("case", CASES, ids=[case.id for case in CASES])
def test_each_raise_site_returns_its_registered_code(ctx: Ctx, case: Case) -> None:
    response = case.scenario(ctx)

    assert response.status_code == case.status, response.text
    body = response.json()
    expected: dict[str, Any] = {"code": case.code.value}
    if case.params is not None:
        expected["params"] = case.params
    if case.detail is LIST_DETAIL:
        assert isinstance(body["detail"], list) and body["detail"]
        assert all(isinstance(error["msg"], str) for error in body["detail"])
        expected["detail"] = body["detail"]
    else:
        expected["detail"] = case.detail
    assert body == expected
    assert error_body_problem(response) is None


def test_every_registered_code_is_asserted_at_a_raise_site() -> None:
    assert len({case.id for case in CASES}) == len(CASES)
    asserted = {case.code for case in CASES}
    assert sorted(set(ErrorCode) - asserted) == []
