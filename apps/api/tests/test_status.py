from __future__ import annotations

import os
import shutil
from dataclasses import replace
from pathlib import Path

import pytest
import yaml
from fastapi import HTTPException
from fastapi.testclient import TestClient
from waifu_api.app import create_app, require_principal
from waifu_api.comfyui import ComfyUIBackend
from waifu_api.images import ImageStore
from waifu_api.jobs import JobService
from waifu_api.presets import PresetCatalog, PresetLora, load_presets
from waifu_api.store import SqliteJobStore
from waifu_api.workflows import load_registry


def _catalog(
    tmp_path: Path,
    *,
    enabled: tuple[str, ...] = ("example-model",),
    default: str = "example-model",
) -> PresetCatalog:
    source_presets = Path(os.environ["WAIFU_PRESETS_DIR"])
    presets_dir = tmp_path / "presets"
    presets_dir.mkdir()
    for name in enabled:
        shutil.copyfile(
            source_presets / "example-model.preset.yaml",
            presets_dir / f"{name}.preset.yaml",
        )
    deploy = presets_dir / "deploy.yaml"
    deploy.write_text(
        yaml.safe_dump(
            {"enabled": list(enabled), "default": default},
            sort_keys=False,
        ),
        encoding="utf-8",
    )
    return load_presets(presets_dir=presets_dir, deploy_config_path=deploy)


def _catalog_with_loras(tmp_path: Path) -> PresetCatalog:
    catalog = _catalog(tmp_path)
    preset = catalog.enabled["example-model"]
    loras = [
        PresetLora(
            name=name,
            strength_model=0.75,
            strength_clip=1.25,
            sha256=None,
            license="Test LoRA License",
            source_url="https://models.example/test-style",
        )
        for name in ("missing-style.safetensors", "present-style.safetensors")
    ]
    return PresetCatalog(
        enabled={"example-model": replace(preset, loras=loras)},
        default="example-model",
    )


def _app(tmp_path: Path, fake_comfyui, catalog: PresetCatalog | None = None):
    service = JobService(
        load_registry(),
        SqliteJobStore(tmp_path / "api.sqlite"),
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
    )
    return create_app(service, catalog or _catalog(tmp_path)), service


def _status(client: TestClient, fake_comfyui, failure=None):
    fake_comfyui.requests.clear()
    if failure is not None:
        route, kind = failure
        fake_comfyui.status_route_failures[route] = kind
    response = client.get("/status")
    fake_comfyui.status_route_failures.clear()
    return response


def test_status_reports_backend_and_deployment_data(
    tmp_path: Path, fake_comfyui
) -> None:
    catalog = _catalog(tmp_path)
    preset = catalog.enabled["example-model"]
    fake_comfyui.checkpoint_files = {preset.model}
    fake_comfyui._running = [[1, "running-prompt"]]
    fake_comfyui._pending = [[2, "pending-prompt"], [3, "second-pending-prompt"]]
    app, _service = _app(tmp_path, fake_comfyui, catalog)

    with TestClient(app) as client:
        response = _status(client, fake_comfyui)

    assert response.status_code == 200
    assert response.json() == {
        "backend": {
            "reachable": True,
            "backend_version": "0.42.4",
            "pytorch_version": "2.14.1+cu130",
            "devices": [
                {
                    "name": (
                        "cuda:0 NVIDIA GeForce RTX 4060 Laptop GPU : cudaMallocAsync"
                    ),
                    "vram_total": 8_585_216_000,
                    "vram_free": 7_440_695_296,
                }
            ],
            "queue": {"running": 1, "pending": 2},
        },
        "deployment": {
            "default": "example-model",
            "presets": [
                {
                    "name": "example-model",
                    "model": preset.model,
                    "model_present": True,
                    "loras": [],
                }
            ],
        },
    }


def test_status_response_is_whitelisted(tmp_path: Path, fake_comfyui) -> None:
    catalog = _catalog(tmp_path)
    fake_comfyui.checkpoint_files = {catalog.enabled["example-model"].model}
    app, _service = _app(tmp_path, fake_comfyui, catalog)

    with TestClient(app) as client:
        response = _status(client, fake_comfyui)

    body = response.text
    payload = response.json()
    assert set(payload) == {"backend", "deployment"}
    assert set(payload["backend"]) == {
        "reachable",
        "backend_version",
        "pytorch_version",
        "devices",
        "queue",
    }
    assert set(payload["deployment"]) == {"default", "presets"}
    assert set(payload["backend"]["devices"][0]) == {
        "name",
        "vram_total",
        "vram_free",
    }
    for forbidden in (
        "argv",
        '"os"',
        '"ram_total"',
        "python_version",
        "/etc/comfyui/extra.yaml",
        "http://comfyui:8188",
        "http://fake",
        "fake status",
    ):
        assert forbidden not in body


@pytest.mark.parametrize(
    "failure",
    ["connection", "timeout", "http_500", "non_json"],
)
def test_unreachable_comfyui_is_reported_as_data(
    tmp_path: Path, fake_comfyui, failure: str
) -> None:
    catalog = _catalog_with_loras(tmp_path)
    fake_comfyui.checkpoint_files = {catalog.enabled["example-model"].model}
    fake_comfyui.available_lora_files = {"present-style.safetensors"}
    app, _service = _app(tmp_path, fake_comfyui, catalog)

    with TestClient(app) as client:
        response = _status(client, fake_comfyui, ("/system_stats", failure))

    assert response.status_code == 200
    body = response.json()
    assert body["backend"] == {
        "reachable": False,
        "backend_version": None,
        "pytorch_version": None,
        "devices": [],
        "queue": None,
    }
    preset = body["deployment"]["presets"][0]
    assert preset["model_present"] is None
    assert [lora["present"] for lora in preset["loras"]] == [None, None]
    assert [request["path"] for request in fake_comfyui.requests] == ["/system_stats"]


@pytest.mark.parametrize("payload", [[], {}, {"foo": 1}, "not an object"])
def test_wrong_shaped_system_stats_is_unreachable_and_short_circuits(
    tmp_path: Path, fake_comfyui, payload
) -> None:
    fake_comfyui.status_payloads["/system_stats"] = payload
    app, _service = _app(tmp_path, fake_comfyui)

    with TestClient(app) as client:
        response = _status(client, fake_comfyui)

    assert response.status_code == 200
    assert response.json()["backend"] == {
        "reachable": False,
        "backend_version": None,
        "pytorch_version": None,
        "devices": [],
        "queue": None,
    }
    assert [request["path"] for request in fake_comfyui.requests] == ["/system_stats"]


@pytest.mark.parametrize(
    "payload",
    [
        {"system": {"comfyui_version": "0.42.4"}},
        {"devices": []},
    ],
)
def test_system_stats_with_system_or_devices_is_reachable(
    tmp_path: Path, fake_comfyui, payload
) -> None:
    fake_comfyui.status_payloads["/system_stats"] = payload
    app, _service = _app(tmp_path, fake_comfyui)

    with TestClient(app) as client:
        response = _status(client, fake_comfyui)

    assert response.status_code == 200
    assert response.json()["backend"]["reachable"] is True
    assert response.json()["backend"]["devices"] == []
    assert len(fake_comfyui.requests) == 4


@pytest.mark.parametrize(
    ("route", "part"),
    [
        ("/queue", "queue"),
        ("/object_info/CheckpointLoaderSimple", "checkpoint"),
        ("/object_info/LoraLoader", "lora"),
    ],
)
def test_loader_failures_leave_other_status_data_intact(
    tmp_path: Path, fake_comfyui, route: str, part: str
) -> None:
    catalog = _catalog_with_loras(tmp_path)
    fake_comfyui.checkpoint_files = {catalog.enabled["example-model"].model}
    fake_comfyui.available_lora_files = {"present-style.safetensors"}
    app, _service = _app(tmp_path, fake_comfyui, catalog)

    with TestClient(app) as client:
        response = _status(client, fake_comfyui, (route, "http_500"))

    assert response.status_code == 200
    body = response.json()
    backend = body["backend"]
    preset = body["deployment"]["presets"][0]
    assert backend["reachable"] is True
    assert backend["backend_version"] == "0.42.4"
    assert backend["queue"] == (
        None if part == "queue" else {"running": 0, "pending": 0}
    )
    assert preset["model_present"] == (None if part == "checkpoint" else True)
    assert [lora["present"] for lora in preset["loras"]] == [
        None if part == "lora" else False,
        None if part == "lora" else True,
    ]


def test_missing_checkpoint_is_reported_absent(tmp_path: Path, fake_comfyui) -> None:
    app, _service = _app(tmp_path, fake_comfyui)

    with TestClient(app) as client:
        response = _status(client, fake_comfyui)

    assert response.status_code == 200
    assert response.json()["deployment"]["presets"][0]["model_present"] is False


def test_status_reports_declared_lora_presence(tmp_path: Path, fake_comfyui) -> None:
    catalog = _catalog_with_loras(tmp_path)
    fake_comfyui.available_lora_files = {"present-style.safetensors"}
    app, _service = _app(tmp_path, fake_comfyui, catalog)

    with TestClient(app) as client:
        response = _status(client, fake_comfyui)

    assert response.status_code == 200
    assert response.json()["deployment"]["presets"][0]["loras"] == [
        {"name": "missing-style.safetensors", "present": False},
        {"name": "present-style.safetensors", "present": True},
    ]


def test_status_skips_malformed_devices(tmp_path: Path, fake_comfyui) -> None:
    fake_comfyui.status_payloads["/system_stats"] = {
        "system": {
            "comfyui_version": "0.42.4",
            "pytorch_version": "2.14.1+cu130",
        },
        "devices": [
            {"name": "valid", "vram_total": 100, "vram_free": 40},
            {"name": "missing-free", "vram_total": 100},
            {"name": "bool-total", "vram_total": True, "vram_free": 10},
            {"name": "string-free", "vram_total": 100, "vram_free": "10"},
            {"name": "negative", "vram_total": -1, "vram_free": 0},
            {"name": "negative-free", "vram_total": 100, "vram_free": -1},
            "not a device",
        ],
    }
    app, _service = _app(tmp_path, fake_comfyui)

    with TestClient(app) as client:
        response = _status(client, fake_comfyui)

    assert response.status_code == 200
    assert response.json()["backend"]["devices"] == [
        {"name": "valid", "vram_total": 100, "vram_free": 40}
    ]


def test_status_truncates_backend_strings_to_200_characters(
    tmp_path: Path, fake_comfyui
) -> None:
    long_version = "v" * 10_000
    long_pytorch_version = "p" * 10_000
    long_device_name = "d" * 10_000
    fake_comfyui.status_payloads["/system_stats"] = {
        "system": {
            "comfyui_version": long_version,
            "pytorch_version": long_pytorch_version,
        },
        "devices": [{"name": long_device_name, "vram_total": 100, "vram_free": 50}],
    }
    app, _service = _app(tmp_path, fake_comfyui)

    with TestClient(app) as client:
        response = _status(client, fake_comfyui)

    backend = response.json()["backend"]
    assert len(backend["backend_version"]) == 200
    assert len(backend["pytorch_version"]) == 200
    assert len(backend["devices"][0]["name"]) == 200
    assert backend["backend_version"] == long_version[:200]
    assert backend["pytorch_version"] == long_pytorch_version[:200]
    assert backend["devices"][0]["name"] == long_device_name[:200]


def test_status_lists_only_enabled_presets_in_order(
    tmp_path: Path, fake_comfyui
) -> None:
    catalog = _catalog(
        tmp_path,
        enabled=("second-example", "example-model"),
        default="example-model",
    )
    app, _service = _app(tmp_path, fake_comfyui, catalog)

    with TestClient(app) as client:
        response = _status(client, fake_comfyui)

    assert response.status_code == 200
    deployment = response.json()["deployment"]
    assert deployment["default"] == "example-model"
    assert [preset["name"] for preset in deployment["presets"]] == [
        "second-example",
        "example-model",
    ]


def test_status_only_reads_comfyui_and_does_not_write_jobs(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    app, service = _app(tmp_path, fake_comfyui)
    writes: list[str] = []
    with TestClient(app) as client:
        for name in ("create", "update", "delete"):
            original = getattr(service.store, name)

            def record_write(*args, _name=name, _original=original, **kwargs):
                writes.append(_name)
                return _original(*args, **kwargs)

            monkeypatch.setattr(service.store, name, record_write)

        response = _status(client, fake_comfyui)
        requests = list(fake_comfyui.requests)
        post_response = client.post("/status")
        head_response = client.head("/status")

    assert response.status_code == 200
    assert post_response.status_code == 405
    assert head_response.status_code == 405
    assert [request["method"] for request in requests] == ["GET"] * 4
    assert [request["path"] for request in requests] == [
        "/system_stats",
        "/queue",
        "/object_info/CheckpointLoaderSimple",
        "/object_info/LoraLoader",
    ]
    assert not writes
    assert service.store.list("local", limit=100) == []


def test_status_requires_same_principal_dependency_as_presets(
    tmp_path: Path, fake_comfyui
) -> None:
    app, _service = _app(tmp_path, fake_comfyui)

    def deny_principal():
        raise HTTPException(status_code=401, detail="denied")

    app.dependency_overrides[require_principal] = deny_principal
    with TestClient(app) as client:
        fake_comfyui.requests.clear()
        response = client.get("/status")

    assert response.status_code == 401
    assert response.json()["detail"] == "denied"
    assert fake_comfyui.requests == []


def test_status_uses_three_second_timeouts_for_each_read(
    tmp_path: Path, fake_comfyui
) -> None:
    app, _service = _app(tmp_path, fake_comfyui)

    with TestClient(app) as client:
        response = _status(client, fake_comfyui)

    assert response.status_code == 200
    assert len(fake_comfyui.requests) == 4
    assert all(
        request["timeout"] == {"connect": 3.0, "read": 3.0, "write": 3.0, "pool": 3.0}
        for request in fake_comfyui.requests
    )


def test_status_reads_a_fresh_snapshot_on_each_request(
    tmp_path: Path, fake_comfyui
) -> None:
    app, _service = _app(tmp_path, fake_comfyui)

    with TestClient(app) as client:
        first = _status(client, fake_comfyui)
        fake_comfyui.status_payloads["/system_stats"] = {
            "system": {
                "comfyui_version": "new-version",
                "pytorch_version": "new-pytorch",
            },
            "devices": [],
        }
        second = _status(client, fake_comfyui)

    assert first.json()["backend"]["backend_version"] == "0.42.4"
    assert second.json()["backend"]["backend_version"] == "new-version"
    assert len(fake_comfyui.requests) == 4


def test_openapi_exposes_status_response_schemas(tmp_path: Path, fake_comfyui) -> None:
    app, _service = _app(tmp_path, fake_comfyui)

    openapi = app.openapi()
    assert set(openapi["paths"]["/status"]) == {"get"}
    schemas = openapi["components"]["schemas"]
    assert {
        "StatusResponse",
        "BackendStatusResponse",
        "DeploymentStatusResponse",
        "DeviceStatus",
        "QueueStatus",
        "PresetStatus",
        "LoraStatus",
    } <= schemas.keys()
