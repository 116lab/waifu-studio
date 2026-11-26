from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
import yaml
from fastapi import HTTPException
from fastapi.testclient import TestClient
from pydantic import ValidationError
from waifu_api.app import create_app, require_principal
from waifu_api.comfyui import ComfyUIBackend
from waifu_api.images import ImageStore
from waifu_api.jobs import JobService
from waifu_api.models_lock import ModelLockEntry, ModelsLock, load_lock
from waifu_api.presets import DeployConfig, PresetLora, load_presets
from waifu_api.required_models import required_model_filenames
from waifu_api.store import SqliteJobStore
from waifu_api.workflows import Workflow, WorkflowContract, load_registry

from apps.api.tests.fakes.definitions import write_synthetic_lock

ROOT = Path(__file__).resolve().parents[3]

PRESET = {
    "workflow": "txt2img-example-model",
    "style_tags": [],
    "negative_tags": [],
    "params": {"steps": 25, "cfg": 7.0, "width": 1024, "height": 1024},
}


def _write_presets(
    root: Path,
    *,
    enabled: list[str] | None = None,
    default: str | None = None,
    definitions: dict[str, dict] | None = None,
) -> None:
    root.mkdir(parents=True, exist_ok=True)
    enabled_names = (
        enabled
        if enabled is not None
        else list((definitions or {"example-model": PRESET}).keys())
    )
    default_name = (
        default
        if default is not None
        else (enabled_names[0] if enabled_names else None)
    )
    deploy_data: dict[str, object] = {"enabled": enabled_names}
    if default_name is not None:
        deploy_data["default"] = default_name
    (root / "deploy.yaml").write_text(yaml.safe_dump(deploy_data, sort_keys=False))
    for name, definition in (definitions or {"example-model": PRESET}).items():
        (root / f"{name}.preset.yaml").write_text(
            yaml.safe_dump(definition, sort_keys=False)
        )


def _img2img_preset() -> dict:
    return {
        "workflow": "txt2img-example-model",
        "img2img_workflow": "img2img-example-model",
        "style_tags": [],
        "negative_tags": [],
        "params": {"steps": 28, "cfg": 5.0, "width": 832, "height": 1216},
    }


def _img2img_presets_dir(root: Path, definition: dict | None = None) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    (root / "deploy.yaml").write_text(
        "enabled: [example-model]\ndefault: example-model\n"
    )
    (root / "example-model.preset.yaml").write_text(
        yaml.safe_dump(definition or _img2img_preset(), sort_keys=False)
    )
    return root


def _inpaint_registry() -> dict[str, Workflow]:
    registry = load_registry()
    examples = ROOT / "docs" / "examples" / "checkpoint"
    api = json.loads((examples / "inpaint-my-model.api.json").read_text())
    api["1"]["inputs"]["ckpt_name"] = "example-model.safetensors"
    contract = WorkflowContract.model_validate(
        yaml.safe_load((examples / "inpaint-my-model.contract.yaml").read_text())
    )
    registry["inpaint-example-model"] = Workflow(api=api, contract=contract)
    return registry


def _inpaint_preset() -> dict:
    return {
        **_img2img_preset(),
        "inpaint_workflow": "inpaint-example-model",
    }


def _lora_lock(
    *,
    kind: str = "lora",
    required_by: list[str] | None = None,
    filename: str = "test-style.safetensors",
    sha256: str | None = "c" * 64,
) -> ModelsLock:
    entry = ModelLockEntry(
        filename=filename,
        kind=kind,
        size=1,
        sha256=sha256,
        source_url="https://models.example/test-style",
        license="Test LoRA License",
        min_vram=1,
        tested_on=[],
        required_by=(
            required_by
            if required_by is not None
            else ["txt2img-example-model", "img2img-example-model"]
        ),
    )
    return ModelsLock(models=[*load_lock().models, entry])


def _lora_preset(*, workflow: str = "txt2img-example-model") -> dict:
    definition = (
        _img2img_preset()
        if workflow == "txt2img-example-model"
        else {**PRESET, "workflow": workflow}
    )
    return {
        **definition,
        "style_tags": ["trigger-word"],
        "loras": [
            {
                "name": "test-style.safetensors",
                "strength_model": 0.75,
                "strength_clip": 1.25,
            }
        ],
    }


def _repo_catalog(tmp_path: Path, *, enabled: list[str], default: str):
    deploy = tmp_path / "deploy-override.yaml"
    deploy.write_text(
        yaml.safe_dump({"enabled": enabled, "default": default}, sort_keys=False)
    )
    return load_presets(deploy_config_path=deploy)


def _service(tmp_path: Path, fake_comfyui) -> JobService:
    return JobService(
        load_registry(),
        SqliteJobStore(tmp_path / "api.sqlite"),
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
    )


def _startup_error(
    tmp_path: Path,
    fake_comfyui,
    monkeypatch: pytest.MonkeyPatch,
    *,
    enabled: list[str],
    default: str,
    definitions: dict[str, dict],
    lock_text: str | None = None,
    expected: str,
) -> None:
    presets_dir = tmp_path / "presets"
    _write_presets(
        presets_dir,
        enabled=enabled,
        default=default,
        definitions=definitions,
    )
    monkeypatch.setenv("WAIFU_PRESETS_DIR", str(presets_dir))
    monkeypatch.delenv("WAIFU_DEPLOY_CONFIG", raising=False)
    if lock_text is not None:
        lock_path = tmp_path / "models.lock.yaml"
        lock_path.write_text(lock_text)
        monkeypatch.setenv("WAIFU_MODELS_LOCK", str(lock_path))
    else:
        lock_path = write_synthetic_lock(tmp_path / "synthetic-models.lock.yaml")
        monkeypatch.setenv("WAIFU_MODELS_LOCK", str(lock_path))

    with (
        pytest.raises(ValueError, match=expected),
        TestClient(create_app(_service(tmp_path, fake_comfyui))),
    ):
        pass


def test_loader_rejects_stray_files(tmp_path: Path) -> None:
    presets_dir = tmp_path / "presets"
    _write_presets(presets_dir)
    (presets_dir / "notes.txt").write_text("unexpected")

    with pytest.raises(ValueError, match="unsupported preset file"):
        load_presets(presets_dir=presets_dir)


def test_unreferenced_workflow_without_checkpoint_loader_allows_api_startup(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    presets_dir = tmp_path / "presets"
    _write_presets(presets_dir)
    monkeypatch.setenv("WAIFU_PRESETS_DIR", str(presets_dir))
    monkeypatch.delenv("WAIFU_DEPLOY_CONFIG", raising=False)
    monkeypatch.setenv(
        "WAIFU_MODELS_LOCK",
        str(write_synthetic_lock(tmp_path / "synthetic-models.lock.yaml")),
    )

    service = _service(tmp_path, fake_comfyui)
    service.registry["unused"] = Workflow(
        api={"1": {"class_type": "LoadImage", "inputs": {"image": "unused.png"}}},
        contract=service.registry["txt2img"].contract,
    )

    with TestClient(create_app(service)) as client:
        response = client.get("/health")

    assert response.status_code == 200


def test_startup_refuses_default_that_is_not_enabled(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    _startup_error(
        tmp_path,
        fake_comfyui,
        monkeypatch,
        enabled=["base-example"],
        default="other",
        definitions={"base-example": PRESET, "other": PRESET},
        expected="default preset.*is not enabled",
    )


def test_startup_refuses_missing_enabled_preset_file(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    _startup_error(
        tmp_path,
        fake_comfyui,
        monkeypatch,
        enabled=["missing"],
        default="missing",
        definitions={"base-example": PRESET},
        expected="enabled preset file.*missing",
    )


def test_startup_refuses_unknown_workflow(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    unknown = {**PRESET, "workflow": "not-a-workflow"}
    _startup_error(
        tmp_path,
        fake_comfyui,
        monkeypatch,
        enabled=["base-example"],
        default="base-example",
        definitions={"base-example": unknown},
        expected="names unknown workflow",
    )


def test_startup_refuses_multiple_checkpoint_loaders(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    presets_dir = tmp_path / "presets"
    _write_presets(presets_dir)
    monkeypatch.setenv("WAIFU_PRESETS_DIR", str(presets_dir))
    monkeypatch.delenv("WAIFU_DEPLOY_CONFIG", raising=False)
    monkeypatch.setenv(
        "WAIFU_MODELS_LOCK",
        str(write_synthetic_lock(tmp_path / "synthetic-models.lock.yaml")),
    )

    service = _service(tmp_path, fake_comfyui)
    existing = service.registry["txt2img-example-model"]
    service.registry["txt2img-example-model"] = Workflow(
        api={
            "1": {
                "class_type": "CheckpointLoaderSimple",
                "inputs": {"ckpt_name": "base-example.safetensors"},
            },
            "2": {
                "class_type": "CheckpointLoaderSimple",
                "inputs": {"ckpt_name": "base-example.safetensors"},
            },
        },
        contract=existing.contract,
    )

    with (
        pytest.raises(ValueError, match="exactly one CheckpointLoaderSimple"),
        TestClient(create_app(service)),
    ):
        pass


def test_startup_refuses_model_key_in_preset(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    definition = {**PRESET, "model": "base-example.safetensors"}
    _startup_error(
        tmp_path,
        fake_comfyui,
        monkeypatch,
        enabled=["base-example"],
        default="base-example",
        definitions={"base-example": definition},
        expected="invalid preset",
    )


def test_startup_refuses_params_outside_workflow_contract(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    invalid = {**PRESET, "params": {"steps": 101}}
    _startup_error(
        tmp_path,
        fake_comfyui,
        monkeypatch,
        enabled=["base-example"],
        default="base-example",
        definitions={"base-example": invalid},
        expected="params.steps must be at most 100",
    )


def test_startup_refuses_unlocked_workflow_checkpoint(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    _startup_error(
        tmp_path,
        fake_comfyui,
        monkeypatch,
        enabled=["base-example"],
        default="base-example",
        definitions={"base-example": PRESET},
        lock_text="models: []\n",
        expected="checkpoint.*is not in models.lock.yaml",
    )


def test_preset_loras_load_with_strengths(tmp_path: Path) -> None:
    presets_dir = _img2img_presets_dir(tmp_path / "presets", _lora_preset())

    preset = load_presets(presets_dir=presets_dir, lock=_lora_lock()).enabled[
        "example-model"
    ]

    assert preset.style_tags == ["trigger-word"]
    assert preset.loras == [
        PresetLora(
            name="test-style.safetensors",
            strength_model=0.75,
            strength_clip=1.25,
            sha256="c" * 64,
            license="Test LoRA License",
            source_url="https://models.example/test-style",
        )
    ]


def test_preset_lora_preserves_nullable_lock_hash(tmp_path: Path) -> None:
    presets_dir = _img2img_presets_dir(tmp_path / "presets", _lora_preset())

    preset = load_presets(
        presets_dir=presets_dir,
        lock=_lora_lock(sha256=None),
    ).enabled["example-model"]

    assert preset.loras[0].sha256 is None


@pytest.mark.parametrize(
    ("loras", "detail"),
    [
        (
            [
                {
                    "name": "test-style.safetensors",
                    "strength_model": 0.75,
                    "strength_clip": 1.25,
                    "strength_clp": 1.25,
                }
            ],
            "Extra inputs are not permitted",
        ),
        ({"name": "test-style.safetensors"}, "Input should be a valid list"),
    ],
    ids=["unknown-entry-key", "mapping-instead-of-list"],
)
def test_lora_yaml_rejects_unknown_entry_keys_and_mapping(
    tmp_path: Path, loras: object, detail: str
) -> None:
    definition = _lora_preset()
    definition["loras"] = loras
    presets_dir = _img2img_presets_dir(tmp_path / "presets", definition)

    with pytest.raises(ValueError) as exc_info:
        load_presets(presets_dir=presets_dir, lock=_lora_lock())

    message = str(exc_info.value)
    assert str(presets_dir / "example-model.preset.yaml") in message
    assert "loras" in message
    assert detail in message


def test_startup_refuses_unlocked_lora(tmp_path: Path) -> None:
    presets_dir = _img2img_presets_dir(tmp_path / "presets", _lora_preset())

    with pytest.raises(
        ValueError, match="preset 'example-model'.*not in models.lock.yaml"
    ):
        load_presets(presets_dir=presets_dir, lock=load_lock())


def test_startup_refuses_non_lora_lock_entry(tmp_path: Path) -> None:
    presets_dir = _img2img_presets_dir(tmp_path / "presets", _lora_preset())

    with pytest.raises(
        ValueError, match="preset 'example-model'.*must have kind 'lora'"
    ):
        load_presets(presets_dir=presets_dir, lock=_lora_lock(kind="vae"))


@pytest.mark.parametrize(
    "required_by,missing",
    [
        (["txt2img-example-model"], "img2img-example-model"),
        (["img2img-example-model"], "txt2img-example-model"),
    ],
)
def test_startup_refuses_lora_missing_required_workflow(
    tmp_path: Path, required_by: list[str], missing: str
) -> None:
    presets_dir = _img2img_presets_dir(tmp_path / "presets", _lora_preset())

    with pytest.raises(ValueError, match=rf"preset 'example-model'.*{missing}"):
        load_presets(presets_dir=presets_dir, lock=_lora_lock(required_by=required_by))


def test_startup_refuses_lora_workflow_without_chain(tmp_path: Path) -> None:
    presets_dir = tmp_path / "presets"
    _write_presets(
        presets_dir,
        enabled=["base-example"],
        definitions={"base-example": _lora_preset(workflow="without-chain")},
    )
    registry = load_registry()
    registry["without-chain"] = registry["txt2img-example-model"].model_copy(
        update={
            "contract": registry["txt2img-example-model"].contract.model_copy(
                update={"lora_chain": None}
            )
        }
    )

    with pytest.raises(
        ValueError, match="preset 'base-example'.*without-chain.*no lora_chain"
    ):
        load_presets(
            presets_dir=presets_dir,
            workflows=registry,
            lock=_lora_lock(required_by=["without-chain"]),
        )


def test_startup_refuses_lora_img2img_without_chain(tmp_path: Path) -> None:
    presets_dir = _img2img_presets_dir(tmp_path / "presets", _lora_preset())
    registry = load_registry()
    img2img = registry["img2img-example-model"]
    registry["img2img-example-model"] = Workflow(
        api=img2img.api,
        contract=img2img.contract.model_copy(update={"lora_chain": None}),
    )

    with pytest.raises(
        ValueError, match="preset 'example-model'.*img2img-example-model.*no lora_chain"
    ):
        load_presets(
            workflows=registry,
            lock=_lora_lock(),
            presets_dir=presets_dir,
        )


def test_startup_refuses_more_than_four_loras(tmp_path: Path) -> None:
    definition = _lora_preset()
    definition["loras"] = [{"name": f"style-{index}.safetensors"} for index in range(5)]
    presets_dir = _img2img_presets_dir(tmp_path / "presets", definition)
    lock = load_lock()
    lock.models.extend(
        _lora_lock(filename=f"style-{index}.safetensors").models[-1]
        for index in range(5)
    )

    with pytest.raises(ValueError, match="at most 4"):
        load_presets(presets_dir=presets_dir, lock=lock)


def test_startup_refuses_repeated_lora_name(tmp_path: Path) -> None:
    definition = _lora_preset()
    definition["loras"] = [*definition["loras"], definition["loras"][0]]
    presets_dir = _img2img_presets_dir(tmp_path / "presets", definition)

    with pytest.raises(ValueError, match="repeat a name"):
        load_presets(presets_dir=presets_dir, lock=_lora_lock())


def test_get_presets_includes_lora_metadata_without_hash_or_paths(
    tmp_path: Path, fake_comfyui
) -> None:
    presets_dir = _img2img_presets_dir(tmp_path / "presets", _lora_preset())
    catalog = load_presets(presets_dir=presets_dir, lock=_lora_lock())
    app = create_app(_service(tmp_path, fake_comfyui), catalog)

    with TestClient(app) as client:
        response = client.get("/presets")

    assert response.status_code == 200
    preset = response.json()[0]
    assert preset["loras"] == [
        {
            "name": "test-style.safetensors",
            "strength_model": 0.75,
            "strength_clip": 1.25,
            "license": "Test LoRA License",
            "source_url": "https://models.example/test-style",
        }
    ]
    assert preset["style_tags"] == ["trigger-word"]
    assert "sha256" not in response.text
    assert "path" not in response.text.casefold()


def test_get_presets_returns_only_enabled_presets_with_derived_model(
    tmp_path: Path, fake_comfyui
) -> None:
    presets_dir = tmp_path / "presets"
    _write_presets(
        presets_dir,
        enabled=["base-example"],
        definitions={"base-example": PRESET, "disabled": PRESET},
    )
    catalog = load_presets(presets_dir=presets_dir)
    app = create_app(_service(tmp_path, fake_comfyui), catalog)

    with TestClient(app) as client:
        response = client.get("/presets")

    assert response.status_code == 200
    assert response.json() == [
        {
            "name": "base-example",
            "workflow": "txt2img-example-model",
            "model": "example-model.safetensors",
            "license": load_lock().models[0].license,
            "source_url": load_lock().models[0].source_url,
            "style_tags": [],
            "negative_tags": [],
            "rating": {},
            "params": {"steps": 25, "cfg": 7.0, "width": 1024, "height": 1024},
            "size": {
                "width": {"default": 1024, "min": 64, "max": 2048},
                "height": {"default": 1024, "min": 64, "max": 2048},
            },
            "loras": [],
            "default": True,
            "variation": None,
            "img2img": None,
            "inpaint": None,
            "detail": None,
            "mask_detail": None,
        }
    ]
    assert str(tmp_path) not in response.text
    assert "models.lock.yaml" not in response.text


def test_get_presets_advertises_inpaint_workflow(tmp_path: Path, fake_comfyui) -> None:
    presets_dir = _img2img_presets_dir(tmp_path / "presets", _inpaint_preset())
    catalog = load_presets(workflows=_inpaint_registry(), presets_dir=presets_dir)
    app = create_app(_service(tmp_path, fake_comfyui), catalog)

    with TestClient(app) as client:
        response = client.get("/presets")

    assert response.status_code == 200
    assert response.json()[0]["inpaint"] == {
        "workflow": "inpaint-example-model",
        "denoise": {"default": 0.7, "min": 0.05, "max": 1.0},
        "params": {"steps": 28, "cfg": 5.0},
    }


def test_inpaint_preset_loras_require_and_use_the_workflow_chain(
    tmp_path: Path,
) -> None:
    definition = {
        **_inpaint_preset(),
        "loras": [
            {
                "name": "test-style.safetensors",
                "strength_model": 0.75,
                "strength_clip": 1.25,
            }
        ],
    }
    presets_dir = _img2img_presets_dir(tmp_path / "presets", definition)

    catalog = load_presets(
        workflows=_inpaint_registry(),
        lock=_lora_lock(
            required_by=[
                "txt2img-example-model",
                "img2img-example-model",
                "inpaint-example-model",
            ]
        ),
        presets_dir=presets_dir,
    )

    preset = catalog.enabled["example-model"]
    assert preset.inpaint is not None
    assert [lora.name for lora in preset.loras] == ["test-style.safetensors"]

    with pytest.raises(
        ValueError,
        match=r"required_by must list workflow\(s\): inpaint-example-model",
    ):
        load_presets(
            workflows=_inpaint_registry(),
            lock=_lora_lock(
                required_by=[
                    "txt2img-example-model",
                    "img2img-example-model",
                ]
            ),
            presets_dir=presets_dir,
        )


def test_startup_refuses_inpaint_loras_without_a_workflow_chain(
    tmp_path: Path,
) -> None:
    registry = _inpaint_registry()
    registry["inpaint-example-model"].contract.lora_chain = None
    definition = {
        **_inpaint_preset(),
        "loras": [
            {
                "name": "test-style.safetensors",
                "strength_model": 0.75,
                "strength_clip": 1.25,
            }
        ],
    }
    presets_dir = _img2img_presets_dir(tmp_path / "presets", definition)

    with pytest.raises(ValueError, match="inpaint-example-model.*no lora_chain"):
        load_presets(
            workflows=registry,
            lock=_lora_lock(
                required_by=[
                    "txt2img-example-model",
                    "img2img-example-model",
                    "inpaint-example-model",
                ]
            ),
            presets_dir=presets_dir,
        )


def test_get_presets_size_uses_contract_bounds_and_preset_dimensions(
    tmp_path: Path, fake_comfyui
) -> None:
    presets_dir = tmp_path / "presets"
    definition = {
        **_img2img_preset(),
        "params": {"steps": 28, "cfg": 5.0, "width": 768, "height": 1344},
    }
    _write_presets(presets_dir, definitions={"example-model": definition})
    workflows = load_registry()
    txt2img = workflows["txt2img-example-model"].model_copy(deep=True)
    txt2img.contract.inputs["width"].min = 128
    txt2img.contract.inputs["width"].max = 1536
    txt2img.contract.inputs["height"].min = 256
    txt2img.contract.inputs["height"].max = 1792
    workflows["txt2img-example-model"] = txt2img
    catalog = load_presets(workflows=workflows, presets_dir=presets_dir)

    with TestClient(create_app(_service(tmp_path, fake_comfyui), catalog)) as client:
        preset = client.get("/presets").json()[0]

    assert preset["size"] == {
        "width": {"default": 768, "min": 128, "max": 1536},
        "height": {"default": 1344, "min": 256, "max": 1792},
    }
    assert preset["img2img"]["params"] == {"steps": 28, "cfg": 5.0}
    assert "size" not in preset["img2img"]


def test_get_presets_size_uses_contract_defaults_when_preset_omits_dimensions(
    tmp_path: Path, fake_comfyui
) -> None:
    presets_dir = tmp_path / "presets"
    definition = {**PRESET, "params": {"steps": 25, "cfg": 7.0}}
    _write_presets(presets_dir, definitions={"example-model": definition})
    catalog = load_presets(presets_dir=presets_dir)

    with TestClient(create_app(_service(tmp_path, fake_comfyui), catalog)) as client:
        preset = client.get("/presets").json()[0]

    assert preset["size"] == {
        "width": {"default": 1024, "min": 64, "max": 2048},
        "height": {"default": 1024, "min": 64, "max": 2048},
    }


def test_get_presets_size_is_null_when_txt2img_contract_has_no_dimensions(
    tmp_path: Path, fake_comfyui
) -> None:
    workflows = load_registry()
    txt2img = workflows["txt2img-example-model"].model_copy(deep=True)
    del txt2img.contract.inputs["width"]
    del txt2img.contract.inputs["height"]
    workflows["txt2img-example-model"] = txt2img
    presets_dir = tmp_path / "presets"
    definition = {**PRESET, "params": {"steps": 25, "cfg": 7.0}}
    _write_presets(presets_dir, definitions={"example-model": definition})
    catalog = load_presets(workflows=workflows, presets_dir=presets_dir)

    with TestClient(create_app(_service(tmp_path, fake_comfyui), catalog)) as client:
        preset = client.get("/presets").json()[0]

    assert preset["size"] is None


@pytest.mark.parametrize("missing_dimension", ["width", "height"])
def test_get_presets_size_is_null_when_txt2img_contract_has_one_dimension(
    tmp_path: Path, fake_comfyui, missing_dimension: str
) -> None:
    workflows = load_registry()
    txt2img = workflows["txt2img-example-model"].model_copy(deep=True)
    del txt2img.contract.inputs[missing_dimension]
    workflows["txt2img-example-model"] = txt2img
    presets_dir = tmp_path / "presets"
    definition = {
        **PRESET,
        "params": {
            key: value
            for key, value in PRESET["params"].items()
            if key != missing_dimension
        },
    }
    _write_presets(presets_dir, definitions={"example-model": definition})
    catalog = load_presets(workflows=workflows, presets_dir=presets_dir)

    with TestClient(create_app(_service(tmp_path, fake_comfyui), catalog)) as client:
        response = client.get("/presets")

    assert response.status_code == 200
    assert response.json()[0]["size"] is None


def test_synthetic_rating_adapter_variants_load_from_temporary_preset(
    tmp_path: Path,
) -> None:
    definition = {
        **PRESET,
        "workflow": "txt2img-example-model",
        "style_tags": ["base-style"],
        "negative_tags": ["base-negative"],
        "rating": {
            "safe": {"style": ["safe-addition"], "negative": ["safe-exclusion"]},
            "sensitive": {
                "style": ["sensitive-addition"],
                "negative": ["sensitive-exclusion"],
            },
        },
    }
    presets_dir = tmp_path / "presets"
    _write_presets(
        presets_dir,
        enabled=["synthetic"],
        default="synthetic",
        definitions={"synthetic": definition},
    )
    preset = load_presets(presets_dir=presets_dir).enabled["synthetic"]
    assert {level: tags.model_dump() for level, tags in preset.rating.items()} == {
        "safe": {"style": ["safe-addition"], "negative": ["safe-exclusion"]},
        "sensitive": {
            "style": ["sensitive-addition"],
            "negative": ["sensitive-exclusion"],
        },
    }

    mutated = {**definition, "rating": {"sensitive": {"style": ["sensitive-addition"]}}}
    invalid_dir = tmp_path / "mutated-presets"
    _write_presets(
        invalid_dir,
        enabled=["synthetic"],
        default="synthetic",
        definitions={"synthetic": mutated},
    )
    with pytest.raises(ValueError, match="rating map must declare safe"):
        load_presets(presets_dir=invalid_dir)


def test_empty_deploy_config_is_valid_and_nonempty_requires_default() -> None:
    empty = DeployConfig.model_validate({"enabled": []})
    assert empty.enabled == []
    assert empty.default is None

    with pytest.raises(
        ValidationError, match="default must be absent when enabled is empty"
    ):
        DeployConfig.model_validate({"enabled": [], "default": "example-model"})
    with pytest.raises(
        ValidationError, match="default preset is required when presets are enabled"
    ):
        DeployConfig.model_validate({"enabled": ["example-model"]})


def test_empty_deployment_returns_empty_required_model_set() -> None:
    empty_catalog = load_presets(
        presets_dir=Path(__file__).resolve().parents[3] / "presets"
    )
    assert empty_catalog.enabled == {}
    assert empty_catalog.default is None
    assert required_model_filenames(empty_catalog) == []


def test_startup_refuses_unknown_img2img_workflow(tmp_path: Path) -> None:
    definition = {**_img2img_preset(), "img2img_workflow": "missing"}
    with pytest.raises(ValueError, match="unknown img2img workflow"):
        load_presets(presets_dir=_img2img_presets_dir(tmp_path / "presets", definition))


def test_startup_refuses_img2img_workflow_without_one_image_input(
    tmp_path: Path,
) -> None:
    registry = load_registry()
    workflow = registry["img2img-example-model"].model_copy(deep=True)
    del workflow.contract.inputs["source_image"]
    registry["img2img-example-model"] = workflow

    with pytest.raises(ValueError, match="must have exactly one image input"):
        load_presets(
            workflows=registry,
            presets_dir=_img2img_presets_dir(tmp_path / "presets"),
        )


def test_startup_refuses_img2img_workflow_without_denoise_input(
    tmp_path: Path,
) -> None:
    registry = load_registry()
    workflow = registry["img2img-example-model"].model_copy(deep=True)
    del workflow.contract.inputs["denoise"]
    registry["img2img-example-model"] = workflow

    with pytest.raises(ValueError, match="must have a denoise input"):
        load_presets(
            workflows=registry,
            presets_dir=_img2img_presets_dir(tmp_path / "presets"),
        )


def test_startup_refuses_img2img_denoise_with_non_number_type(
    tmp_path: Path,
) -> None:
    registry = load_registry()
    workflow = registry["img2img-example-model"].model_copy(deep=True)
    workflow.contract.inputs["denoise"] = workflow.contract.inputs[
        "denoise"
    ].model_copy(update={"type": "string"})
    registry["img2img-example-model"] = workflow

    with pytest.raises(ValueError, match="denoise input must have type 'number'"):
        load_presets(
            workflows=registry,
            presets_dir=_img2img_presets_dir(tmp_path / "presets"),
        )


def test_startup_refuses_img2img_denoise_with_non_numeric_default(
    tmp_path: Path,
) -> None:
    registry = load_registry()
    workflow = registry["img2img-example-model"].model_copy(deep=True)
    workflow.contract.inputs["denoise"] = workflow.contract.inputs[
        "denoise"
    ].model_copy(update={"default": "0.6"})
    registry["img2img-example-model"] = workflow

    with pytest.raises(
        ValueError,
        match="denoise input must have a finite numeric default",
    ):
        load_presets(
            workflows=registry,
            presets_dir=_img2img_presets_dir(tmp_path / "presets"),
        )


def test_startup_refuses_img2img_denoise_without_min(tmp_path: Path) -> None:
    registry = load_registry()
    workflow = registry["img2img-example-model"].model_copy(deep=True)
    workflow.contract.inputs["denoise"] = workflow.contract.inputs[
        "denoise"
    ].model_copy(update={"min": None})
    registry["img2img-example-model"] = workflow

    with pytest.raises(ValueError, match="denoise input must define min"):
        load_presets(
            workflows=registry,
            presets_dir=_img2img_presets_dir(tmp_path / "presets"),
        )


def test_startup_refuses_img2img_denoise_without_max(tmp_path: Path) -> None:
    registry = load_registry()
    workflow = registry["img2img-example-model"].model_copy(deep=True)
    workflow.contract.inputs["denoise"] = workflow.contract.inputs[
        "denoise"
    ].model_copy(update={"max": None})
    registry["img2img-example-model"] = workflow

    with pytest.raises(ValueError, match="denoise input must define max"):
        load_presets(
            workflows=registry,
            presets_dir=_img2img_presets_dir(tmp_path / "presets"),
        )


def test_startup_refuses_img2img_checkpoint_mismatch(tmp_path: Path) -> None:
    registry = load_registry()
    workflow = registry["img2img-example-model"].model_copy(deep=True)
    workflow.api["1"]["inputs"]["ckpt_name"] = "alternate-model.safetensors"
    registry["img2img-example-model"] = workflow

    with pytest.raises(ValueError, match="uses checkpoint.*not"):
        load_presets(
            workflows=registry,
            presets_dir=_img2img_presets_dir(tmp_path / "presets"),
        )


def test_startup_refuses_img2img_workflow_missing_preset_params(
    tmp_path: Path,
) -> None:
    registry = load_registry()
    workflow = registry["img2img-example-model"].model_copy(deep=True)
    del workflow.contract.inputs["steps"]
    registry["img2img-example-model"] = workflow

    with pytest.raises(ValueError, match="does not define preset params: steps"):
        load_presets(
            workflows=registry,
            presets_dir=_img2img_presets_dir(tmp_path / "presets"),
        )


def test_startup_refuses_unknown_inpaint_workflow(tmp_path: Path) -> None:
    definition = {**_inpaint_preset(), "inpaint_workflow": "missing"}
    presets_dir = _img2img_presets_dir(tmp_path / "presets", definition)

    with pytest.raises(ValueError, match="unknown inpaint workflow"):
        load_presets(workflows=_inpaint_registry(), presets_dir=presets_dir)


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ("remove_image", "exactly one image input named 'source_image'"),
        ("remove_mask", "exactly one mask input"),
        ("duplicate_mask", "exactly one mask input"),
        ("remove_denoise", "must have a denoise input"),
        ("bad_denoise_type", "denoise input must have type 'number'"),
        ("bad_denoise_default", "denoise input must have a finite numeric default"),
        ("remove_denoise_min", "denoise input must define min"),
        ("remove_denoise_max", "denoise input must define max"),
        (
            "unordered_denoise_bounds",
            "denoise input must have finite, ordered bounds containing its default",
        ),
        (
            "default_outside_denoise_bounds",
            "denoise input must have finite, ordered bounds containing its default",
        ),
        ("checkpoint_mismatch", "uses checkpoint 'other.safetensors'"),
        ("missing_param", "does not define preset params: steps"),
    ],
)
def test_startup_validates_inpaint_workflow_contract_and_checkpoint(
    tmp_path: Path, change: str, message: str
) -> None:
    registry = _inpaint_registry()
    workflow = registry["inpaint-example-model"]
    if change == "remove_image":
        workflow.contract.inputs.pop("source_image")
    elif change == "remove_mask":
        workflow.contract.inputs.pop("mask")
    elif change == "duplicate_mask":
        workflow.contract.inputs["other_mask"] = workflow.contract.inputs[
            "mask"
        ].model_copy()
    elif change == "remove_denoise":
        workflow.contract.inputs.pop("denoise")
    elif change == "bad_denoise_type":
        workflow.contract.inputs["denoise"].type = "string"
    elif change == "bad_denoise_default":
        workflow.contract.inputs["denoise"].default = float("nan")
    elif change == "remove_denoise_min":
        workflow.contract.inputs["denoise"].min = None
    elif change == "remove_denoise_max":
        workflow.contract.inputs["denoise"].max = None
    elif change == "unordered_denoise_bounds":
        workflow.contract.inputs["denoise"].min = 0.8
        workflow.contract.inputs["denoise"].max = 0.7
    elif change == "default_outside_denoise_bounds":
        workflow.contract.inputs["denoise"].default = 1.1
    elif change == "checkpoint_mismatch":
        workflow.api["1"]["inputs"]["ckpt_name"] = "other.safetensors"
    elif change == "missing_param":
        workflow.contract.inputs.pop("steps")
    presets_dir = _img2img_presets_dir(tmp_path / "presets", _inpaint_preset())

    with pytest.raises(ValueError, match=message):
        load_presets(workflows=registry, presets_dir=presets_dir)


def test_get_presets_is_rejected_when_auth_dependency_refuses(
    tmp_path: Path, fake_comfyui
) -> None:
    catalog = load_presets()
    app = create_app(_service(tmp_path, fake_comfyui), catalog)

    def deny_principal():
        raise HTTPException(status_code=401, detail="denied")

    app.dependency_overrides[require_principal] = deny_principal
    with TestClient(app) as client:
        response = client.get("/presets")

    assert response.status_code == 401
    assert response.json()["detail"] == "denied"


def test_deploy_config_override_replaces_default_file(tmp_path: Path) -> None:
    presets_dir = tmp_path / "presets"
    _write_presets(
        presets_dir,
        enabled=["base-example", "alternate"],
        definitions={
            "base-example": PRESET,
            "alternate": {**PRESET, "style_tags": ["watercolor"]},
        },
    )
    override = tmp_path / "deploy-override.yaml"
    override.write_text("enabled: [alternate]\ndefault: alternate\n")

    catalog = load_presets(
        presets_dir=presets_dir,
        deploy_config_path=override,
    )

    assert list(catalog.enabled) == ["alternate"]
    assert catalog.default == "alternate"
    assert catalog.enabled["alternate"].style_tags == ["watercolor"]


def test_load_presets_honours_deploy_config_environment_variable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    presets_dir = tmp_path / "presets"
    _write_presets(
        presets_dir,
        enabled=["base-example", "alternate"],
        definitions={"base-example": PRESET, "alternate": PRESET},
    )
    override = tmp_path / "deploy-override.yaml"
    override.write_text("enabled: [alternate]\ndefault: alternate\n")
    monkeypatch.setenv("WAIFU_DEPLOY_CONFIG", str(override))

    catalog = load_presets(presets_dir=presets_dir)

    assert list(catalog.enabled) == ["alternate"]
    assert catalog.default == "alternate"


def test_preset_model_is_derived_from_temporary_workflow_not_yaml(
    tmp_path: Path,
) -> None:
    presets_dir = tmp_path / "presets"
    _write_presets(presets_dir)
    catalog = load_presets(presets_dir=presets_dir)
    preset = catalog.enabled["example-model"]

    assert preset.workflow == "txt2img-example-model"
    assert preset.model == "example-model.safetensors"
    assert preset.model in {entry.filename for entry in load_lock().models}


def test_model_compatibility_doc_lists_model_addition_checklist() -> None:
    root = Path(__file__).resolve().parents[3]
    guide = (root / "docs" / "adding-models.md").read_text()

    for field in (
        "Quality tags",
        "Negative tags",
        "Suggested parameters: steps, CFG and size",
        "Rating tags",
    ):
        assert field in guide
    assert 'Write "none" explicitly for any field the model does not have.' in guide
    assert "This guide explains how to add a user-owned model." in guide
    assert (
        "The Size control follows the template's `width` and `height` inputs and their `min`/`max` bounds."
        in guide
    )
    assert (
        "The preset's `params.width` and `params.height` provide the native size from which aspect chips are computed"
        in guide
    )


def test_get_presets_licence_and_card_match_each_enabled_checkpoint(
    tmp_path: Path, fake_comfyui
) -> None:
    locked = {entry.filename: entry for entry in load_lock().models}
    with TestClient(create_app(_service(tmp_path, fake_comfyui))) as client:
        response = client.get("/presets")
    assert response.status_code == 200
    assert {preset["name"] for preset in response.json()} == {"example-model"}
    for preset in response.json():
        entry = locked[preset["model"]]
        assert preset["license"] == entry.license
        assert preset["source_url"] == entry.source_url


def test_get_presets_reflects_changed_lock_licence(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    preset_name = "example-model"
    model = "example-model.safetensors"
    deploy_path = tmp_path / "deploy-override.yaml"
    deploy_path.write_text(
        yaml.safe_dump({"enabled": [preset_name], "default": preset_name})
    )
    monkeypatch.setenv("WAIFU_DEPLOY_CONFIG", str(deploy_path))
    lock = load_lock()
    entry = next(item for item in lock.models if item.filename == model)
    entry.license = "Changed test licence"
    entry.source_url = "https://example.test/changed-model-card"
    lock_path = tmp_path / "models.lock.yaml"
    lock_path.write_text(yaml.safe_dump(lock.model_dump()))
    monkeypatch.setenv("WAIFU_MODELS_LOCK", str(lock_path))
    with TestClient(create_app(_service(tmp_path, fake_comfyui))) as client:
        response = client.get("/presets")
    assert response.status_code == 200
    preset = next(item for item in response.json() if item["model"] == entry.filename)
    assert preset["license"] == entry.license
    assert preset["source_url"] == entry.source_url


RATING = {
    "safe": {"style": ["safe"], "negative": ["nsfw", "explicit"]},
    "sensitive": {"style": ["sensitive"], "negative": ["explicit"]},
}


def test_get_presets_rating_adapter(tmp_path: Path, fake_comfyui) -> None:
    presets_dir = tmp_path / "presets"
    _write_presets(
        presets_dir,
        enabled=["example-model", "second-example"],
        default="example-model",
        definitions={
            "example-model": {**PRESET, "rating": RATING},
            "second-example": PRESET,
        },
    )
    catalog = load_presets(presets_dir=presets_dir)
    with TestClient(create_app(_service(tmp_path, fake_comfyui), catalog)) as client:
        presets = {item["name"]: item for item in client.get("/presets").json()}
    assert presets["example-model"]["rating"] == RATING
    assert presets["second-example"]["rating"] == {}
    assert presets["second-example"]["img2img"] is None


@pytest.mark.parametrize(
    "rating",
    [
        {"unrestricted": {}},
        {"other": {}},
        {"safe": {"style": "safe"}},
        {"safe": {"style": [""]}},
        {"safe": {"negative": ["  "]}},
        {"safe": {"negative": [1]}},
        {"safe": {"unknown": []}},
        {"safe": {"style": ["ordinary"]}},
        {"safe": {}, "sensitive": {"negative": ["negative"]}},
    ],
)
def test_startup_refuses_invalid_rating(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch, rating: dict
) -> None:
    _startup_error(
        tmp_path,
        fake_comfyui,
        monkeypatch,
        enabled=["base-example"],
        default="base-example",
        definitions={
            "base-example": {
                **PRESET,
                "style_tags": ["ordinary"],
                "negative_tags": ["negative"],
                "rating": rating,
            }
        },
        expected=rf"(?s)invalid preset {re.escape(str(tmp_path / 'presets' / 'base-example.preset.yaml'))}: .*rating",
    )


@pytest.mark.parametrize(
    "rating",
    [
        {},
        {"safe": {}},
        {"safe": {}, "sensitive": {"style": ["custom"]}},
        {"safe": {"style": ["custom"]}},
        {"safe": {"negative": ["custom"]}},
    ],
)
def test_rating_fields_are_optional(tmp_path: Path, rating: dict) -> None:
    _write_presets(
        tmp_path,
        definitions={"base-example": {"workflow": "txt2img", "rating": rating}},
    )
    preset = load_presets(presets_dir=tmp_path).enabled["base-example"]
    assert {level: tags.model_dump() for level, tags in preset.rating.items()} == {
        level: {"style": tags.get("style", []), "negative": tags.get("negative", [])}
        for level, tags in rating.items()
    }


@pytest.mark.parametrize(
    "rating", [{"sensitive": {}}, {"sensitive": {"style": ["custom"]}}]
)
def test_startup_refuses_rating_without_safe(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch, rating: dict
) -> None:
    _startup_error(
        tmp_path,
        fake_comfyui,
        monkeypatch,
        enabled=["base-example"],
        default="base-example",
        definitions={"base-example": {**PRESET, "rating": rating}},
        expected=rf"(?s)invalid preset {re.escape(str(tmp_path / 'presets' / 'base-example.preset.yaml'))}: .*rating map must declare safe",
    )
