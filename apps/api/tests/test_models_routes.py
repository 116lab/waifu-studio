from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from urllib.parse import quote

import httpx
import pytest
import waifu_api.app as app_module
import yaml
from fastapi import HTTPException
from fastapi.testclient import TestClient
from waifu_api.app import create_app, require_principal
from waifu_api.comfyui import ComfyUIBackend
from waifu_api.images import ImageStore
from waifu_api.jobs import JobService
from waifu_api.models_client import ModelsClient, ModelsHelperError
from waifu_api.models_lock import (
    ModelLockEntry,
    ModelsLock,
    load_effective_lock,
    load_lock,
)
from waifu_api.presets import Preset, PresetCatalog, PresetLora, load_presets
from waifu_api.store import SqliteJobStore
from waifu_api.workflows import load_registry

from apps.api.tests.fakes.definitions import write_synthetic_lock

ROOT = Path(__file__).resolve().parents[3]
LOCK_PATH = ROOT / "models.lock.yaml"
ADMIN_TOKEN = "configured-admin-token-24"
DEFAULT_HOST = "127.0.0.1:8000"
DEFAULT_ORIGIN = f"http://{DEFAULT_HOST}"
MODEL_KEYS = {
    "filename",
    "kind",
    "size",
    "license",
    "source_url",
    "needed",
    "needs_token",
    "downloadable",
    "state",
    "operation",
    "bytes_done",
    "total",
    "reason",
}
HELPER_ROW_KEYS = {
    "filename",
    "kind",
    "size",
    "state",
    "operation",
    "lock_digest",
    "bytes_done",
    "total",
    "reason",
    "needs_token",
    "downloadable",
}


@pytest.fixture(autouse=True)
def _clear_models_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in (
        "WAIFU_ADMIN_TOKEN",
        "WAIFU_MODELS_HELPER_URL",
    ):
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv(
        "WAIFU_ADMIN_ALLOWED_HOSTS",
        "testserver,127.0.0.1:8000,localhost:8000",
    )


def _catalog(
    tmp_path: Path,
    *,
    enabled: tuple[str, ...] = ("example-model",),
) -> PresetCatalog:
    deploy = tmp_path / "deploy.yaml"
    deploy.write_text(
        yaml.safe_dump({"enabled": list(enabled), "default": enabled[0]}),
        encoding="utf-8",
    )
    return load_presets(deploy_config_path=deploy)


def _helper_row(entry, *, state: str = "present") -> dict[str, object]:
    return {
        "filename": entry.filename,
        "kind": entry.kind,
        "size": entry.size,
        "state": state,
        "operation": "download" if state == "downloading" else None,
        "lock_digest": _lock_digest(),
        "bytes_done": None,
        "total": None,
        "reason": None,
        "needs_token": entry.download_auth == "token",
        "downloadable": entry.download_url is not None
        and entry.kind in {"checkpoint", "lora"},
    }


def _lock_digest() -> str:
    return load_effective_lock()[1]


def _synthetic_lock_and_catalog(
    tmp_path: Path,
    *,
    filename: str = "route-fixture.safetensors",
) -> tuple[ModelsLock, PresetCatalog, Path]:
    entry = ModelLockEntry(
        filename=filename,
        kind="checkpoint",
        size=4,
        sha256=None,
        source_url="https://models.example.test/route-fixture",
        download_url="https://models.example.test/route-fixture.safetensors",
        license="Synthetic test license",
        min_vram=1,
        tested_on=["test fixture"],
        required_by=["synthetic-workflow"],
    )
    deploy_path = tmp_path / "deploy.yaml"
    deploy_path.write_text("enabled: [synthetic]\ndefault: synthetic\n")
    preset = Preset(
        name="synthetic",
        workflow="synthetic-workflow",
        model=entry.filename,
        license=entry.license,
        source_url=entry.source_url,
        style_tags=[],
        negative_tags=[],
        params={},
        rating={},
    )
    lock = ModelsLock(models=[entry])
    lock_path = tmp_path / "models.lock.yaml"
    lock_path.write_text(yaml.safe_dump(lock.model_dump()))
    return (
        lock,
        PresetCatalog(enabled={"synthetic": preset}, default="synthetic"),
        lock_path,
    )


def _helper_list(
    lock: ModelsLock,
    *,
    digest: str | None = None,
    busy: bool = False,
) -> dict[str, object]:
    return {
        "lock_digest": digest or _lock_digest(),
        "busy": busy,
        "models": [_helper_row(entry) for entry in lock.models],
    }


def _response(
    request: httpx.Request,
    status: int = 200,
    *,
    body: object | None = None,
    content: bytes | None = None,
    headers: dict[str, str] | None = None,
) -> httpx.Response:
    if body is not None:
        return httpx.Response(status, json=body, headers=headers, request=request)
    return httpx.Response(
        status, content=content or b"", headers=headers, request=request
    )


def _make_app(
    tmp_path: Path,
    fake_comfyui,
    lock: ModelsLock,
    handler,
    *,
    catalog: PresetCatalog | None = None,
) -> tuple[object, ModelsClient]:
    service = JobService(
        load_registry(),
        SqliteJobStore(tmp_path / "api.sqlite"),
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
    )
    models_client = ModelsClient(
        lock,
        lock_digest=_lock_digest(),
        base_url="http://models-helper:8001",
        token=ADMIN_TOKEN,
        transport=httpx.MockTransport(handler),
    )
    return (
        create_app(
            service,
            catalog or _catalog(tmp_path),
            models_client=models_client,
        ),
        models_client,
    )


def _headers(**extra: str) -> dict[str, str]:
    return {
        "Host": DEFAULT_HOST,
        "Origin": DEFAULT_ORIGIN,
        "X-Admin-Token": ADMIN_TOKEN,
        **extra,
    }


def _all_keys(value: object) -> set[str]:
    if isinstance(value, dict):
        return {str(key) for key in value} | set().union(
            *(_all_keys(child) for child in value.values())
        )
    if isinstance(value, list):
        return set().union(*(_all_keys(child) for child in value)) if value else set()
    return set()


def test_models_get_response_uses_lock_whitelist_for_hostile_helper_reply(
    tmp_path: Path, fake_comfyui
) -> None:
    lock = load_lock()
    hostile_values = (
        "https://helper-attacker.invalid/signed?token=helper-secret",
        "api-admin-secret-never-returned",
        "/srv/models/private.safetensors",
        "exception-text-never-returned",
        "http://internal-helper-secret:8001",
    )
    rows = [_helper_row(entry) for entry in lock.models]
    rows[0].update(
        {
            "download_url": hostile_values[0],
            "sha256": "a" * 64,
            "helper_token": hostile_values[1],
            "path": hostile_values[2],
            "exception": hostile_values[3],
            "helper_url": hostile_values[4],
        }
    )

    def handler(request: httpx.Request) -> httpx.Response:
        return _response(
            request,
            body={"lock_digest": _lock_digest(), "busy": False, "models": rows},
        )

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)
    monkeypatch = pytest.MonkeyPatch()
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
    try:
        with TestClient(app) as client:
            response = client.get("/models", headers={"Host": DEFAULT_HOST})
    finally:
        monkeypatch.undo()

    payload = response.json()
    assert response.status_code == 200, response.text
    assert set(payload) == {"helper", "busy", "models"}
    assert payload["helper"] == "unreachable"
    assert all(set(row) == MODEL_KEYS for row in payload["models"])
    assert all(row["state"] == "unknown" for row in payload["models"])
    assert "download_url" not in _all_keys(payload)
    assert "sha256" not in _all_keys(payload)
    for hostile in hostile_values:
        assert hostile not in response.text


def test_model_action_row_is_lock_whitelisted_and_does_not_echo_helper_body(
    tmp_path: Path, fake_comfyui
) -> None:
    lock = load_lock()
    entry = lock.models[0]
    secret_body = "helper-body-with-secret-token-and-private-path"

    def handler(request: httpx.Request) -> httpx.Response:
        row = _helper_row(entry)
        row.update(
            {"download_url": "https://bad.invalid/signed", "private": secret_body}
        )
        return _response(request, 202, body=row)

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)
    with pytest.MonkeyPatch.context() as monkeypatch:
        monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
        with TestClient(app) as client:
            response = client.post(
                f"/models/{entry.filename}/download", headers=_headers()
            )

    assert response.status_code == 503
    assert response.json() == {
        "detail": "helper unreachable",
        "code": "helper_unreachable",
    }
    assert secret_body not in response.text
    assert "https://bad.invalid/signed" not in response.text


@pytest.mark.parametrize("helper_status", [200, 202])
def test_model_action_success_row_has_exact_api_key_set(
    tmp_path: Path,
    fake_comfyui,
    monkeypatch: pytest.MonkeyPatch,
    helper_status: int,
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
    lock = load_lock()
    entry = lock.models[0]

    def handler(request: httpx.Request) -> httpx.Response:
        row = _helper_row(entry, state="downloading")
        row.update({"bytes_done": 10, "total": entry.size})
        return _response(request, helper_status, body=row)

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)
    with TestClient(app) as client:
        response = client.post(f"/models/{entry.filename}/download", headers=_headers())

    assert response.status_code == 202
    assert set(response.json()) == MODEL_KEYS
    assert response.json()["bytes_done"] == 10
    assert response.json()["total"] == entry.size
    assert "download_url" not in _all_keys(response.json())
    assert "sha256" not in _all_keys(response.json())


def test_model_action_rejects_a_helper_row_with_a_stale_digest(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
    lock, catalog, lock_path = _synthetic_lock_and_catalog(tmp_path)
    monkeypatch.setenv("WAIFU_MODELS_LOCK", str(lock_path))
    entry = lock.models[0]
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        row = _helper_row(entry)
        row["lock_digest"] = "0" * 64
        return _response(request, 202, body=row)

    app, _models_client = _make_app(
        tmp_path, fake_comfyui, lock, handler, catalog=catalog
    )
    with TestClient(app) as client:
        response = client.post(f"/models/{entry.filename}/download", headers=_headers())

    assert response.status_code == 409
    assert response.json() == {"detail": "stale", "code": "models_lock_stale"}
    assert requests[0].headers["x-lock-digest"] == _lock_digest()
    error_schema = app.openapi()["components"]["schemas"]["ModelActionError"]
    assert "stale" in str(error_schema)


def test_model_rows_preserve_active_operation_for_a_synthetic_model(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
    lock, catalog, lock_path = _synthetic_lock_and_catalog(tmp_path)
    monkeypatch.setenv("WAIFU_MODELS_LOCK", str(lock_path))
    entry = lock.models[0]

    def active_row() -> dict[str, object]:
        row = _helper_row(entry, state="downloading")
        row.update({"operation": "verify", "bytes_done": 2, "total": entry.size})
        return row

    def handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET":
            return _response(
                request,
                body={
                    "lock_digest": _lock_digest(),
                    "busy": True,
                    "models": [active_row()],
                },
            )
        return _response(request, 202, body=active_row())

    app, _models_client = _make_app(
        tmp_path, fake_comfyui, lock, handler, catalog=catalog
    )
    with TestClient(app) as client:
        listing = client.get("/models", headers={"Host": DEFAULT_HOST})
        action = client.post(f"/models/{entry.filename}/verify", headers=_headers())

    list_row = listing.json()["models"][0]
    assert listing.status_code == 200
    assert list_row["state"] == "downloading"
    assert list_row["operation"] == "verify"
    assert action.status_code == 202
    assert action.json()["state"] == "downloading"
    assert action.json()["operation"] == "verify"


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("POST", "/models/example-model.safetensors/download"),
        ("POST", "/models/example-model.safetensors/verify"),
        ("POST", "/models/cancel"),
    ],
)
@pytest.mark.parametrize(
    "failure",
    [
        "bad-host",
        "missing-token",
        "wrong-token",
        "foreign-origin",
        "null-origin",
        "cross-site",
        "unconfigured-token",
    ],
)
def test_every_models_write_guard_rejects_before_helper_request(
    tmp_path: Path,
    fake_comfyui,
    monkeypatch: pytest.MonkeyPatch,
    method: str,
    path: str,
    failure: str,
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
    requests: list[httpx.Request] = []
    lock = load_lock()

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return _response(request, body=_helper_list(lock))

    headers = _headers()
    if failure == "bad-host":
        headers["Host"] = "evil.test"
    elif failure == "missing-token":
        headers.pop("X-Admin-Token")
    elif failure == "wrong-token":
        headers["X-Admin-Token"] = "wrong-admin-token-value-24"
    elif failure == "foreign-origin":
        headers["Origin"] = "http://evil.test"
    elif failure == "null-origin":
        headers["Origin"] = "null"
    elif failure == "cross-site":
        headers["Sec-Fetch-Site"] = "cross-site"
    elif failure == "unconfigured-token":
        monkeypatch.delenv("WAIFU_ADMIN_TOKEN", raising=False)

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)
    with TestClient(app) as client:
        response = client.request(method, path, headers=headers)

    assert response.status_code == 403
    assert requests == []


def test_get_models_requires_host_but_no_admin_token(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("WAIFU_ADMIN_TOKEN", raising=False)
    lock = load_lock()
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return _response(request, body=_helper_list(lock))

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)
    with TestClient(app) as client:
        allowed = client.get("/models", headers={"Host": DEFAULT_HOST})
        denied = client.get("/models", headers={"Host": "evil.test"})

    assert allowed.status_code == 200, allowed.text
    assert denied.status_code == 403
    assert len(requests) == 1


def test_get_models_rejects_a_request_body(tmp_path: Path, fake_comfyui) -> None:
    lock = load_lock()
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return _response(request, body=_helper_list(lock))

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)
    with TestClient(app) as client:
        response = client.request(
            "GET",
            "/models",
            headers={"Host": DEFAULT_HOST},
            json={"url": "https://bad.invalid"},
        )

    assert response.status_code == 422
    assert response.json() == {
        "detail": "request body is not allowed",
        "code": "request_body_not_allowed",
    }
    assert requests == []


def test_models_routes_use_the_principal_dependency(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
    lock = load_lock()
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return _response(request, body=_helper_list(lock))

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)

    def deny_principal():
        raise HTTPException(status_code=403, detail="principal denied")

    app.dependency_overrides[require_principal] = deny_principal
    with TestClient(app) as client:
        responses = [
            client.get("/models", headers={"Host": DEFAULT_HOST}),
            client.post(
                f"/models/{lock.models[0].filename}/download", headers=_headers()
            ),
            client.post(
                f"/models/{lock.models[0].filename}/verify", headers=_headers()
            ),
            client.post("/models/cancel", headers=_headers()),
        ]

    assert [response.status_code for response in responses] == [403] * 4
    assert requests == []


def test_create_app_builds_and_closes_default_models_client_in_lifespan(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    lock = load_lock()
    service = JobService(
        load_registry(),
        SqliteJobStore(tmp_path / "api.sqlite"),
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
    )
    created: list[object] = []

    class DefaultClientStub:
        def __init__(self, api_lock: ModelsLock, *, lock_digest: str) -> None:
            self.lock = api_lock
            self.lock_digest = lock_digest
            self.closed = False
            created.append(self)

        def close(self) -> None:
            self.closed = True

    monkeypatch.setattr(app_module, "ModelsClient", DefaultClientStub)
    app = create_app(service, _catalog(tmp_path))
    assert app.state.models_client is None
    with TestClient(app):
        assert len(created) == 1
        assert created[0].lock == lock
        assert created[0].lock_digest == _lock_digest()
        assert app.state.models_client is created[0]
    assert created[0].closed is True


def test_existing_read_routes_reject_foreign_hosts(
    tmp_path: Path, fake_comfyui
) -> None:
    lock = load_lock()

    def handler(request: httpx.Request) -> httpx.Response:
        return _response(request, body=_helper_list(lock))

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)
    with TestClient(app) as client:
        model_page = client.get("/models", headers={"Host": DEFAULT_HOST})
        blocked_model_host = client.get("/models", headers={"Host": "evil.test"})
        existing_read_statuses = [
            client.get(path, headers={"Host": "evil.test"}).status_code
            for path in (
                "/presets",
                "/status",
                "/jobs",
                "/albums",
                "/jobs/not-a-job",
                "/jobs/not-a-job/images/0",
                "/jobs/not-a-job/source",
            )
        ]

    assert model_page.status_code == 200
    assert blocked_model_host.status_code == 403
    assert existing_read_statuses == [403] * 7


@pytest.mark.parametrize(
    ("mode", "expected"),
    [
        ("down", "unreachable"),
        ("rejected", "rejected"),
        ("redirect", "unreachable"),
        ("bad-json", "unreachable"),
        ("unknown-fields", "unreachable"),
        ("bad-state", "unreachable"),
        ("stale", "stale"),
    ],
)
def test_get_models_reports_helper_failure_and_staleness_as_data(
    tmp_path: Path,
    fake_comfyui,
    mode: str,
    expected: str,
) -> None:
    lock = load_lock()

    def handler(request: httpx.Request) -> httpx.Response:
        if mode == "down":
            raise httpx.ConnectError("secret endpoint and token", request=request)
        if mode == "rejected":
            return _response(request, 403, body={"detail": "private rejection body"})
        if mode == "redirect":
            return _response(
                request,
                307,
                headers={"Location": "http://redirect-secret.invalid/models"},
            )
        if mode == "bad-json":
            return _response(
                request,
                content=b"not-json-secret",
                headers={"content-type": "application/json"},
            )
        if mode == "unknown-fields":
            data = _helper_list(lock)
            data["helper_url"] = "http://hostile.invalid"
            return _response(request, body=data)
        if mode == "bad-state":
            data = _helper_list(lock)
            data["models"][0]["state"] = "not-an-engine-state"
            return _response(request, body=data)
        return _response(request, body=_helper_list(lock, digest="0" * 64))

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)
    with TestClient(app) as client:
        response = client.get("/models", headers={"Host": DEFAULT_HOST})

    payload = response.json()
    assert response.status_code == 200, response.text
    assert payload["helper"] == expected
    assert payload["busy"] is None
    assert all(row["state"] == "unknown" for row in payload["models"])
    assert "secret" not in response.text
    assert "hostile.invalid" not in response.text


def test_models_list_reports_stale_helper_with_extra_row(
    tmp_path: Path, fake_comfyui
) -> None:
    lock = load_lock()
    reply = _helper_list(lock, digest="0" * 64)
    extra_row = dict(reply["models"][0])
    extra_row["filename"] = "helper-only.safetensors"
    reply["models"].append(extra_row)

    def handler(request: httpx.Request) -> httpx.Response:
        return _response(request, body=reply)

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)
    with TestClient(app) as client:
        response = client.get("/models", headers={"Host": DEFAULT_HOST})

    payload = response.json()
    assert response.status_code == 200, response.text
    assert payload["helper"] == "stale"
    assert payload["busy"] is None
    assert all(row["state"] == "unknown" for row in payload["models"])


def test_models_list_reports_stale_helper_with_missing_row(
    tmp_path: Path, fake_comfyui
) -> None:
    lock = load_lock()
    reply = _helper_list(lock, digest="0" * 64)
    reply["models"].pop()

    def handler(request: httpx.Request) -> httpx.Response:
        return _response(request, body=reply)

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)
    with TestClient(app) as client:
        response = client.get("/models", headers={"Host": DEFAULT_HOST})

    payload = response.json()
    assert response.status_code == 200, response.text
    assert payload["helper"] == "stale"
    assert payload["busy"] is None
    assert all(row["state"] == "unknown" for row in payload["models"])


def test_models_list_rejects_different_row_set_with_matching_digest(
    tmp_path: Path, fake_comfyui
) -> None:
    lock = load_lock()
    reply = _helper_list(lock)
    extra_row = dict(reply["models"][0])
    extra_row["filename"] = "helper-only.safetensors"
    reply["models"].append(extra_row)

    def handler(request: httpx.Request) -> httpx.Response:
        return _response(request, body=reply)

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)
    with TestClient(app) as client:
        response = client.get("/models", headers={"Host": DEFAULT_HOST})

    payload = response.json()
    assert response.status_code == 200, response.text
    assert payload["helper"] == "unreachable"
    assert payload["busy"] is None
    assert all(row["state"] == "unknown" for row in payload["models"])


def test_models_list_rejects_malformed_row_with_different_digest(
    tmp_path: Path, fake_comfyui
) -> None:
    lock = load_lock()
    reply = _helper_list(lock, digest="0" * 64)
    reply["models"][0]["state"] = "not-an-engine-state"

    def handler(request: httpx.Request) -> httpx.Response:
        return _response(request, body=reply)

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)
    with TestClient(app) as client:
        response = client.get("/models", headers={"Host": DEFAULT_HOST})

    payload = response.json()
    assert response.status_code == 200, response.text
    assert payload["helper"] == "unreachable"
    assert payload["busy"] is None
    assert all(row["state"] == "unknown" for row in payload["models"])


def _extended_lock(tmp_path: Path) -> tuple[ModelsLock, Path]:
    base_lock_path = write_synthetic_lock(tmp_path / "synthetic-models.lock.yaml")
    data = yaml.safe_load(base_lock_path.read_text(encoding="utf-8"))
    data["models"].append(
        {
            "filename": "portrait-style.safetensors",
            "kind": "lora",
            "size": 1234,
            "sha256": None,
            "source_url": "https://models.example/portrait-style",
            "download_url": "https://models.example/portrait-style.safetensors",
            "license": "Test LoRA License",
            "min_vram": 4096,
            "tested_on": ["test fixture"],
            "required_by": ["txt2img-example-model"],
        }
    )
    data["models"].append(
        {
            "filename": "unused-example.safetensors",
            "kind": "checkpoint",
            "size": 456,
            "sha256": None,
            "source_url": "https://models.example/unused-checkpoint",
            "download_url": "https://models.example/unused-checkpoint.safetensors",
            "license": "Synthetic test license",
            "min_vram": 1024,
            "tested_on": ["test fixture"],
            "required_by": [],
        }
    )
    lock_path = tmp_path / "models.lock.yaml"
    lock_path.write_text(yaml.safe_dump(data, sort_keys=False), encoding="utf-8")
    return load_lock(lock_path), lock_path


def test_models_rows_come_from_lock_and_mark_enabled_checkpoint_and_lora_needed(
    tmp_path: Path,
    fake_comfyui,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    lock, lock_path = _extended_lock(tmp_path)
    monkeypatch.setenv("WAIFU_MODELS_LOCK", str(lock_path))
    base_catalog = _catalog(tmp_path, enabled=("example-model",))
    preset = base_catalog.enabled["example-model"]
    lora = PresetLora(
        name="portrait-style.safetensors",
        strength_model=0.8,
        strength_clip=0.9,
        sha256=None,
        license="Test LoRA License",
        source_url="https://models.example/portrait-style",
    )
    catalog = PresetCatalog(
        enabled={"example-model": replace(preset, loras=[lora])},
        default="example-model",
    )

    def handler(request: httpx.Request) -> httpx.Response:
        payload = _helper_list(lock, busy=True)
        payload["models"][0].update(
            {
                "state": "downloading",
                "operation": "download",
                "bytes_done": 17,
                "total": lock.models[0].size,
            }
        )
        payload["models"][1].update({"state": "failed", "reason": "network"})
        return _response(request, body=payload)

    app, _models_client = _make_app(
        tmp_path, fake_comfyui, lock, handler, catalog=catalog
    )
    with TestClient(app) as client:
        response = client.get("/models", headers={"Host": DEFAULT_HOST})

    rows = {row["filename"]: row for row in response.json()["models"]}
    checkpoint = preset.model
    assert response.status_code == 200
    assert rows[checkpoint]["needed"] is True
    assert rows["portrait-style.safetensors"]["needed"] is True
    assert rows["unused-example.safetensors"]["needed"] is False
    assert rows["portrait-style.safetensors"]["license"] == "Test LoRA License"
    assert response.json()["busy"] is True
    assert rows[lock.models[0].filename]["bytes_done"] == 17
    assert rows[lock.models[0].filename]["total"] == lock.models[0].size
    assert rows[lock.models[1].filename]["reason"] == "network"
    assert all(set(row) == MODEL_KEYS for row in rows.values())


def test_unknown_model_is_rejected_before_any_helper_request(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
    lock = load_lock()
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return _response(request, 202, body=_helper_row(lock.models[-1]))

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)
    with TestClient(app) as client:
        response = client.post(
            "/models/not-in-the-lock.safetensors/download", headers=_headers()
        )

    assert response.status_code == 404
    assert response.json() == {"detail": "unknown model", "code": "unknown_model"}
    assert requests == []


def test_helper_client_forwards_only_token_and_uses_fixed_paths(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
    lock = load_lock()
    requests: list[httpx.Request] = []
    entry = lock.models[0]

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path == "/models":
            return _response(request, body=_helper_list(lock))
        if request.url.path == f"/models/{entry.filename}":
            return _response(request, body=_helper_row(entry))
        if request.url.path.endswith("/download") or request.url.path.endswith(
            "/verify"
        ):
            return _response(request, 202, body=_helper_row(entry))
        return _response(request, body={"cancelled": True})

    models_client = ModelsClient(
        lock,
        lock_digest=_lock_digest(),
        base_url="http://models-helper:8001",
        token=ADMIN_TOKEN,
        transport=httpx.MockTransport(handler),
    )
    try:
        models_client.get_models()
        models_client.get_model(entry.filename)
        models_client.download(entry.filename)
        models_client.verify(entry.filename)
        models_client.cancel(True)
    finally:
        models_client.close()

    assert [(request.method, request.url.path) for request in requests] == [
        ("GET", "/models"),
        ("GET", f"/models/{entry.filename}"),
        ("POST", f"/models/{entry.filename}/download"),
        ("POST", f"/models/{entry.filename}/verify"),
        ("POST", "/models/cancel"),
    ]
    assert dict(requests[-1].url.params) == {"discard": "true"}
    for request in requests:
        assert request.headers["x-admin-token"] == ADMIN_TOKEN
        assert request.headers["host"] == "models-helper:8001"
        assert "origin" not in request.headers
        assert "cookie" not in request.headers
        assert "authorization" not in request.headers
        assert "configured-host-that-must-not-cross" not in request.headers["host"]
    assert [request.headers.get("x-lock-digest") for request in requests] == [
        None,
        None,
        _lock_digest(),
        _lock_digest(),
        _lock_digest(),
    ]


def test_browser_headers_are_not_forwarded_to_the_helper(
    tmp_path: Path, fake_comfyui
) -> None:
    lock = load_lock()
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return _response(request, body=_helper_list(lock))

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)
    with TestClient(app) as client:
        response = client.get(
            "/models",
            headers={
                "Host": DEFAULT_HOST,
                "Origin": DEFAULT_ORIGIN,
                "Cookie": "session=browser-cookie-secret",
                "Authorization": "Bearer browser-auth-secret",
                "X-Admin-Token": "browser-header-token",
            },
        )

    assert response.status_code == 200
    assert len(requests) == 1
    helper_request = requests[0]
    assert helper_request.headers["x-admin-token"] == ADMIN_TOKEN
    assert helper_request.headers["host"] == "models-helper:8001"
    for name in ("origin", "cookie", "authorization"):
        assert name not in helper_request.headers
    assert DEFAULT_HOST not in helper_request.headers["host"]
    assert "browser-cookie-secret" not in helper_request.headers.values()
    assert "browser-auth-secret" not in helper_request.headers.values()


def test_helper_filename_is_validated_and_url_encoded(
    tmp_path: Path,
    fake_comfyui,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
    odd_filename = "odd+name.safetensors"
    lock, catalog, lock_path = _synthetic_lock_and_catalog(
        tmp_path, filename=odd_filename
    )
    monkeypatch.setenv("WAIFU_MODELS_LOCK", str(lock_path))
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return _response(request, 202, body=_helper_row(lock.models[0]))

    app, _models_client = _make_app(
        tmp_path, fake_comfyui, lock, handler, catalog=catalog
    )
    encoded = quote(odd_filename, safe="")
    with TestClient(app) as client:
        response = client.post(f"/models/{encoded}/download", headers=_headers())

    assert response.status_code == 202
    assert requests[0].url.raw_path == f"/models/{encoded}/download".encode()


def test_helper_client_uses_environment_and_bounded_timeouts_without_redirects(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    lock = load_lock()
    monkeypatch.setenv("WAIFU_MODELS_HELPER_URL", "http://models.test:8123")
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return _response(
            request,
            307,
            headers={"Location": "http://redirect-target.invalid/models"},
        )

    models_client = ModelsClient(
        lock,
        lock_digest=_lock_digest(),
        transport=httpx.MockTransport(handler),
    )
    try:
        assert models_client.base_url == "http://models.test:8123"
        assert models_client.token == ADMIN_TOKEN
        timeout = models_client.http_client.timeout
        assert timeout.connect == 1.0
        assert timeout.read == 3.0
        assert timeout.write == 3.0
        assert timeout.pool == 1.0
        assert models_client.http_client.follow_redirects is False
        assert models_client.http_client.trust_env is False
        with pytest.raises(ModelsHelperError) as error:
            models_client.get_models()
    finally:
        models_client.close()

    assert error.value.code == "unreachable"
    assert len(requests) == 1
    monkeypatch.delenv("WAIFU_MODELS_HELPER_URL", raising=False)
    default_client = ModelsClient(
        lock,
        lock_digest=_lock_digest(),
        transport=httpx.MockTransport(handler),
    )
    try:
        assert default_client.base_url == "http://models-helper:8001"
    finally:
        default_client.close()


@pytest.mark.parametrize(
    ("status", "body", "expected_status", "expected_detail", "expected_code"),
    [
        (409, {"detail": "busy"}, 409, "busy", "model_busy"),
        (
            409,
            {"detail": "busy", "code": "model_busy"},
            409,
            "busy",
            "model_busy",
        ),
        (
            409,
            {"detail": "already_present"},
            409,
            "already_present",
            "model_already_present",
        ),
        (409, {"detail": "not_present"}, 409, "not_present", "model_not_present"),
        (409, {"detail": "stale"}, 409, "stale", "models_lock_stale"),
        (
            403,
            {"detail": "secret helper response"},
            502,
            "helper rejected the request",
            "helper_rejected",
        ),
        (
            500,
            {"detail": "private stack trace"},
            503,
            "helper unreachable",
            "helper_unreachable",
        ),
        (404, {"detail": "anything"}, 404, "unknown model", "unknown_model"),
    ],
)
def test_model_action_helper_errors_map_to_closed_api_results(
    tmp_path: Path,
    fake_comfyui,
    monkeypatch: pytest.MonkeyPatch,
    status: int,
    body: object,
    expected_status: int,
    expected_detail: str,
    expected_code: str,
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
    lock = load_lock()

    def handler(request: httpx.Request) -> httpx.Response:
        return _response(request, status, body=body)

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)
    with TestClient(app) as client:
        response = client.post(
            f"/models/{lock.models[0].filename}/verify", headers=_headers()
        )

    assert response.status_code == expected_status
    assert response.json() == {"detail": expected_detail, "code": expected_code}
    assert "secret" not in response.text
    assert "stack trace" not in response.text


@pytest.mark.parametrize("discard", [False, True])
def test_cancel_forwards_only_discard_and_returns_cancelled(
    tmp_path: Path,
    fake_comfyui,
    monkeypatch: pytest.MonkeyPatch,
    discard: bool,
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
    lock = load_lock()
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return _response(request, body={"cancelled": True})

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)
    with TestClient(app) as client:
        response = client.post(
            f"/models/cancel?discard={str(discard).lower()}&ignored=secret",
            headers=_headers(),
        )

    assert response.status_code == 200
    assert response.json() == {"cancelled": True}
    assert requests[0].url.path == "/models/cancel"
    assert dict(requests[0].url.params) == {"discard": str(discard).lower()}
    assert requests[0].content == b""


@pytest.mark.parametrize(
    "path",
    [
        "/models/example-model.safetensors/download",
        "/models/example-model.safetensors/verify",
        "/models/cancel",
    ],
)
def test_models_write_routes_reject_request_bodies(
    tmp_path: Path,
    fake_comfyui,
    monkeypatch: pytest.MonkeyPatch,
    path: str,
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
    lock = load_lock()
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return _response(request, 202, body=_helper_row(lock.models[0]))

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)
    with TestClient(app) as client:
        response = client.post(
            path, headers=_headers(), json={"url": "https://example.invalid"}
        )

    assert response.status_code == 422
    assert response.json() == {
        "detail": "request body is not allowed",
        "code": "request_body_not_allowed",
    }
    assert requests == []


def test_api_lock_digest_uses_the_framed_effective_lock(
    tmp_path: Path,
    fake_comfyui,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    lock, lock_path = _extended_lock(tmp_path)
    monkeypatch.setenv("WAIFU_MODELS_LOCK", str(lock_path))
    digest = load_effective_lock()[1]

    def handler(request: httpx.Request) -> httpx.Response:
        return _response(request, body=_helper_list(lock, digest=digest))

    app, _models_client = _make_app(tmp_path, fake_comfyui, lock, handler)
    with TestClient(app) as client:
        response = client.get("/models", headers={"Host": DEFAULT_HOST})

    assert response.status_code == 200
    assert response.json()["helper"] == "reachable"
