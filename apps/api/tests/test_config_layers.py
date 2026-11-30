from __future__ import annotations

import ast
import hashlib
import json
import os
import shutil
import sys
from pathlib import Path
from typing import Any

import httpx
import pytest
import waifu_api.app as app_module
import yaml
from fastapi.testclient import TestClient
from waifu_api import layers as layers_module
from waifu_api import models_helper, models_lock
from waifu_api import presets as presets_module
from waifu_api import workflows as workflows_module
from waifu_api.app import create_app
from waifu_api.comfyui import ComfyUIBackend
from waifu_api.images import ImageStore
from waifu_api.jobs import JobService
from waifu_api.layers import user_layer_directory
from waifu_api.models_client import ModelsClient
from waifu_api.models_lock import (
    ModelLockEntry,
    ModelsLock,
    load_effective_lock,
    load_lock,
)
from waifu_api.presets import effective_deploy_config_path, load_presets
from waifu_api.required_models import required_model_filenames
from waifu_api.store import SqliteJobStore
from waifu_api.workflows import load_effective_registry, load_registry

from apps.api.tests.fakes.definitions import write_synthetic_repository

ROOT = Path(__file__).resolve().parents[3]
REPOSITORY_LOCK = ROOT / "models.lock.yaml"
REPOSITORY_PRESETS = ROOT / "presets"
REPOSITORY_WORKFLOWS = ROOT / "workflows"
USER_CHECKPOINT = "user-checkpoint.safetensors"
USER_LORA = "user-style.safetensors"
USER_WORKFLOW = "txt2img-user"
USER_PRESET = "user-custom"


@pytest.fixture(autouse=True)
def _synthetic_repository(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    repository = tmp_path / "synthetic-repository"
    workflows, presets, lock = write_synthetic_repository(repository)
    monkeypatch.setattr(sys.modules[__name__], "REPOSITORY_LOCK", lock)
    monkeypatch.setattr(sys.modules[__name__], "REPOSITORY_PRESETS", presets)
    monkeypatch.setattr(sys.modules[__name__], "REPOSITORY_WORKFLOWS", workflows)
    for module in (layers_module, models_lock, workflows_module, presets_module):
        monkeypatch.setattr(module, "repository_root", lambda root=repository: root)
    monkeypatch.setenv("WAIFU_MODELS_LOCK", str(lock))
    monkeypatch.setenv("WAIFU_PRESETS_DIR", str(presets))
    monkeypatch.setenv("WAIFU_WORKFLOWS_DIR", str(workflows))
    monkeypatch.setenv("WAIFU_DEPLOY_CONFIG", str(presets / "deploy.yaml"))


def _lock_entry(
    filename: str,
    kind: str = "checkpoint",
    *,
    download_auth: str | None = None,
    download_url: str | None = None,
    required_by: list[str] | None = None,
) -> ModelLockEntry:
    return ModelLockEntry(
        filename=filename,
        kind=kind,  # type: ignore[arg-type]
        size=123,
        sha256=None,
        source_url="https://models.example/source",
        download_url=download_url,
        download_auth=download_auth,  # type: ignore[arg-type]
        license="Test Model License",
        min_vram=1,
        tested_on=[],
        required_by=required_by or [],
    )


def _write_lock(path: Path, entries: list[ModelLockEntry]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        yaml.safe_dump({"models": [entry.model_dump() for entry in entries]})
    )


def _write_repository_lock_without_token_auth(path: Path) -> Path:
    data = yaml.safe_load(REPOSITORY_LOCK.read_text(encoding="utf-8"))
    for entry in data["models"]:
        entry.pop("download_auth", None)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(yaml.safe_dump(data, sort_keys=False), encoding="utf-8")
    return path


def _write_user_layer(local: Path, *, include_lora: bool = True) -> ModelsLock:
    workflows_dir = local / "workflows"
    presets_dir = local / "presets"
    workflows_dir.mkdir(parents=True, exist_ok=True)
    presets_dir.mkdir(parents=True, exist_ok=True)

    api_path = REPOSITORY_WORKFLOWS / "txt2img-example-model.api.json"
    contract_path = REPOSITORY_WORKFLOWS / "txt2img-example-model.contract.yaml"
    workflow_api = json.loads(api_path.read_text())
    for node in workflow_api.values():
        if (
            isinstance(node, dict)
            and node.get("class_type") == "CheckpointLoaderSimple"
        ):
            node["inputs"]["ckpt_name"] = USER_CHECKPOINT
    (workflows_dir / f"{USER_WORKFLOW}.api.json").write_text(json.dumps(workflow_api))
    shutil.copyfile(contract_path, workflows_dir / f"{USER_WORKFLOW}.contract.yaml")

    definition = yaml.safe_load(
        (REPOSITORY_PRESETS / "example-model.preset.yaml").read_text()
    )
    definition["workflow"] = USER_WORKFLOW
    definition.pop("img2img_workflow", None)
    if include_lora:
        definition["loras"] = [
            {
                "name": USER_LORA,
                "strength_model": 0.75,
                "strength_clip": 1.0,
            }
        ]
    (presets_dir / f"{USER_PRESET}.preset.yaml").write_text(
        yaml.safe_dump(definition, sort_keys=False)
    )
    (local / "deploy.yaml").write_text(
        yaml.safe_dump(
            {"enabled": ["example-model", USER_PRESET], "default": "example-model"},
            sort_keys=False,
        )
    )

    entries = [
        _lock_entry(
            USER_CHECKPOINT,
            download_auth="token",
            download_url="https://models.example.test/download/model",
            required_by=[USER_WORKFLOW],
        )
    ]
    if include_lora:
        entries.append(_lock_entry(USER_LORA, "lora", required_by=[USER_WORKFLOW]))
    _write_lock(local / "models.lock.yaml", entries)
    return ModelsLock(models=entries)


def _models_helper_row(entry: ModelLockEntry, lock_digest: str) -> dict[str, object]:
    return {
        "filename": entry.filename,
        "kind": entry.kind,
        "size": entry.size,
        "state": "present",
        "operation": None,
        "lock_digest": lock_digest,
        "bytes_done": None,
        "total": None,
        "reason": None,
        "needs_token": entry.download_auth == "token",
        "downloadable": entry.download_url is not None
        and entry.kind in {"checkpoint", "lora"},
    }


def test_user_layer_is_off_by_default_and_explicit_directory_is_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repository_copy = tmp_path / "repository-copy"
    repository_copy.mkdir()
    _write_repository_lock_without_token_auth(repository_copy / "models.lock.yaml")
    shutil.copytree(REPOSITORY_PRESETS, repository_copy / "presets")
    shutil.copytree(REPOSITORY_WORKFLOWS, repository_copy / "workflows")
    local = repository_copy / "local"
    _write_user_layer(local, include_lora=False)
    monkeypatch.setattr(layers_module, "repository_root", lambda: repository_copy)
    monkeypatch.setattr(models_lock, "repository_root", lambda: repository_copy)
    monkeypatch.setattr(workflows_module, "repository_root", lambda: repository_copy)
    monkeypatch.setattr(presets_module, "repository_root", lambda: repository_copy)
    monkeypatch.setenv("WAIFU_MODELS_LOCK", str(repository_copy / "models.lock.yaml"))
    monkeypatch.setenv("WAIFU_PRESETS_DIR", str(repository_copy / "presets"))
    monkeypatch.setenv("WAIFU_WORKFLOWS_DIR", str(repository_copy / "workflows"))
    monkeypatch.setenv("WAIFU_DEPLOY_CONFIG", "")
    monkeypatch.delenv("WAIFU_MODELS_LOCK", raising=False)
    monkeypatch.delenv("WAIFU_LOCAL_DIR", raising=False)

    base_lock = load_lock(repository_copy / "models.lock.yaml")
    assert user_layer_directory() is None
    assert load_effective_lock()[0] == base_lock
    assert USER_WORKFLOW not in load_effective_registry()
    assert USER_PRESET not in load_presets().enabled

    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local))
    assert USER_CHECKPOINT in {
        entry.filename for entry in load_effective_lock()[0].models
    }
    assert USER_WORKFLOW in load_effective_registry()
    assert USER_PRESET in load_presets().enabled


def test_local_layer_is_used_only_when_explicitly_configured(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    local = tmp_path / "local"
    expected = _write_user_layer(local, include_lora=False)
    monkeypatch.setenv(
        "WAIFU_MODELS_LOCK",
        str(_write_repository_lock_without_token_auth(tmp_path / "models.lock.yaml")),
    )
    monkeypatch.delenv("WAIFU_LOCAL_DIR", raising=False)
    repository_only, _digest = load_effective_lock()
    assert USER_CHECKPOINT not in {entry.filename for entry in repository_only.models}

    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local))
    merged, _digest = load_effective_lock()
    assert {entry.filename for entry in expected.models}.issubset(
        {entry.filename for entry in merged.models}
    )
    assert USER_WORKFLOW in load_effective_registry()


def test_repository_layer_is_complete_with_layer_off_or_empty(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("WAIFU_LOCAL_DIR", raising=False)
    lock_off, _digest_off = load_effective_lock()
    workflows_off = load_effective_registry()
    presets_off = load_presets()

    empty_local = tmp_path / "empty-local"
    empty_local.mkdir()
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(empty_local))
    assert load_effective_lock()[0] == lock_off
    assert load_effective_registry() == workflows_off
    assert load_presets() == presets_off


def test_explicit_loader_arguments_are_used_as_is(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    invalid_local_path = tmp_path / "not-a-directory"
    invalid_local_path.write_text("bad")
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(invalid_local_path))
    lock = load_lock(REPOSITORY_LOCK)
    workflows = load_registry(REPOSITORY_WORKFLOWS)
    catalog = load_presets(
        workflows=workflows,
        lock=lock,
        presets_dir=REPOSITORY_PRESETS,
        deploy_config_path=REPOSITORY_PRESETS / "deploy.yaml",
    )
    assert USER_CHECKPOINT not in {entry.filename for entry in lock.models}
    assert USER_WORKFLOW not in workflows
    assert catalog.default == "example-model"


@pytest.mark.parametrize("bad_path_kind", ["missing", "file", "unreadable"])
def test_bad_waifu_local_dir_fails_closed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, bad_path_kind: str
) -> None:
    bad_path = tmp_path / "local"
    if bad_path_kind == "file":
        bad_path.write_text("not a directory")
    elif bad_path_kind == "unreadable":
        bad_path.mkdir()
        bad_path.chmod(0)
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(bad_path))
    with pytest.raises(ValueError, match="user layer path") as error:
        load_effective_lock()
    assert str(bad_path) in str(error.value)
    if bad_path_kind == "unreadable":
        bad_path.chmod(0o700)


def test_unknown_files_at_layer_root_are_ignored_but_preset_files_are_strict(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    local = tmp_path / "local"
    local.mkdir()
    (local / "README.md").write_text("notes")
    (local / ".gitignore").write_text("*")
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local))
    assert load_effective_lock()[0] == load_lock(REPOSITORY_LOCK)

    presets = local / "presets"
    presets.mkdir()
    (presets / "notes.txt").write_text("unsupported")
    with pytest.raises(ValueError, match="user layer") as error:
        load_presets()
    assert str(presets) in str(error.value)


def test_user_lock_name_collision_names_both_layers(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repository_lock = load_lock(REPOSITORY_LOCK)
    local = tmp_path / "local"
    _write_lock(local / "models.lock.yaml", [repository_lock.models[0]])
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local))
    with pytest.raises(ValueError, match="model lock collision") as error:
        load_effective_lock()
    assert "repository" in str(error.value)
    assert "user layer" in str(error.value)
    assert str(REPOSITORY_LOCK) in str(error.value)
    assert str(local / "models.lock.yaml") in str(error.value)


def test_effective_lock_rejects_token_rows_for_multiple_download_hosts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lock_path = tmp_path / "repository" / "models.lock.yaml"
    _write_lock(
        lock_path,
        [
            _lock_entry(
                "synthetic-alpha.safetensors",
                download_auth="token",
                download_url="https://alpha.example.test/model",
            ),
        ],
    )
    local = tmp_path / "local"
    _write_lock(
        local / "models.lock.yaml",
        [
            _lock_entry(
                "synthetic-beta.safetensors",
                download_auth="token",
                download_url="https://beta.example.test:8443/model",
            ),
        ],
    )
    monkeypatch.setenv("WAIFU_MODELS_LOCK", str(lock_path))
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local))

    with pytest.raises(ValueError, match="WAIFU_MODELS_DOWNLOAD_TOKEN") as error:
        load_effective_lock()

    message = str(error.value)
    assert "synthetic-alpha.safetensors" in message
    assert "alpha.example.test" in message
    assert "synthetic-beta.safetensors" in message
    assert "beta.example.test" in message


def test_effective_lock_accepts_one_token_host_and_unauthenticated_other_hosts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lock_path = tmp_path / "models.lock.yaml"
    entries = [
        _lock_entry(
            "synthetic-first.safetensors",
            download_auth="token",
            download_url="https://Alpha.example.test:443/model",
        ),
        _lock_entry(
            "synthetic-second.safetensors",
            download_auth="token",
            download_url="https://alpha.EXAMPLE.test:9443/another-model",
        ),
        _lock_entry(
            "synthetic-public.safetensors",
            download_url="https://public.example.test/model",
        ),
    ]
    _write_lock(lock_path, entries)
    monkeypatch.setenv("WAIFU_MODELS_LOCK", str(lock_path))
    monkeypatch.delenv("WAIFU_LOCAL_DIR", raising=False)

    lock, _digest = load_effective_lock()

    assert [entry.filename for entry in lock.models] == [
        entry.filename for entry in entries
    ]


def test_user_preset_name_collision_is_an_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    local_presets = tmp_path / "local" / "presets"
    local_presets.mkdir(parents=True)
    shutil.copyfile(
        REPOSITORY_PRESETS / "example-model.preset.yaml",
        local_presets / "example-model.preset.yaml",
    )
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local_presets.parent))
    with pytest.raises(ValueError, match="preset collision") as error:
        load_presets()
    assert "repository" in str(error.value)
    assert "user layer" in str(error.value)
    assert str(local_presets / "example-model.preset.yaml") in str(error.value)


def test_user_workflow_name_collision_is_an_error(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    local_workflows = tmp_path / "local" / "workflows"
    local_workflows.mkdir(parents=True)
    for suffix in ("api.json", "contract.yaml"):
        shutil.copyfile(
            REPOSITORY_WORKFLOWS / f"txt2img-example-model.{suffix}",
            local_workflows / f"txt2img-example-model.{suffix}",
        )
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local_workflows.parent))
    with pytest.raises(ValueError, match="workflow collision") as error:
        load_effective_registry()
    assert "repository" in str(error.value)
    assert "user layer" in str(error.value)
    assert str(local_workflows / "txt2img-example-model.api.json") in str(error.value)


def test_user_workflow_files_must_be_paired_within_the_layer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    local_workflows = tmp_path / "local" / "workflows"
    local_workflows.mkdir(parents=True)
    shutil.copyfile(
        REPOSITORY_WORKFLOWS / "txt2img-example-model.api.json",
        local_workflows / "orphan.api.json",
    )
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local_workflows.parent))
    with pytest.raises(
        ValueError, match="unpaired workflow files in user layer"
    ) as error:
        load_effective_registry()
    assert str(local_workflows) in str(error.value)


def test_user_lora_required_by_is_validated_with_the_merged_registry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    local = tmp_path / "local"
    _write_user_layer(local)
    monkeypatch.setenv(
        "WAIFU_MODELS_LOCK",
        str(_write_repository_lock_without_token_auth(tmp_path / "models.lock.yaml")),
    )
    lock_path = local / "models.lock.yaml"
    lock_data = yaml.safe_load(lock_path.read_text())
    lock_data["models"][1]["required_by"] = []
    lock_path.write_text(yaml.safe_dump(lock_data, sort_keys=False))
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local))
    with pytest.raises(ValueError, match="required_by") as error:
        load_presets()
    assert USER_WORKFLOW in str(error.value)
    assert str(local / "presets" / f"{USER_PRESET}.preset.yaml") in str(error.value)


def test_unknown_files_inside_user_workflows_are_strict(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    local_workflows = tmp_path / "local" / "workflows"
    local_workflows.mkdir(parents=True)
    (local_workflows / "notes.md").write_text("unsupported")
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local_workflows.parent))
    with pytest.raises(
        ValueError, match="unsupported workflow file.*user layer"
    ) as error:
        load_effective_registry()
    assert str(local_workflows) in str(error.value)


def test_user_workflow_contract_validation_names_its_layer_and_path(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    local = tmp_path / "local"
    _write_user_layer(local, include_lora=False)
    contract_path = local / "workflows" / f"{USER_WORKFLOW}.contract.yaml"
    contract = yaml.safe_load(contract_path.read_text())
    contract["inputs"]["prompt"]["field"] = "missing-field"
    contract_path.write_text(yaml.safe_dump(contract, sort_keys=False))
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local))
    with pytest.raises(ValueError, match="user layer.*missing-field") as error:
        load_effective_registry()
    assert str(contract_path) in str(error.value)


def test_user_deploy_replaces_repository_and_empty_env_is_unset(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    local = tmp_path / "local"
    presets = local / "presets"
    presets.mkdir(parents=True)
    definition = yaml.safe_load(
        (REPOSITORY_PRESETS / "example-model.preset.yaml").read_text()
    )
    definition["workflow"] = "txt2img-example-model"
    definition.pop("img2img_workflow", None)
    (presets / "custom.preset.yaml").write_text(yaml.safe_dump(definition))
    user_deploy = local / "deploy.yaml"
    user_deploy.write_text("enabled: [custom]\ndefault: custom\n")
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local))
    monkeypatch.setenv("WAIFU_DEPLOY_CONFIG", "")

    assert effective_deploy_config_path() == user_deploy
    catalog = load_presets()
    assert catalog.default == "custom"
    assert set(catalog.enabled) == {"custom"}

    explicit = tmp_path / "explicit.yaml"
    explicit.write_text("enabled: [example-model]\ndefault: example-model\n")
    assert effective_deploy_config_path(explicit) == explicit
    monkeypatch.setenv("WAIFU_DEPLOY_CONFIG", str(explicit))
    assert effective_deploy_config_path() == explicit
    assert set(load_presets().enabled) == {"example-model"}


def test_unreadable_user_deploy_does_not_fall_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    local = tmp_path / "local"
    local.mkdir()
    deploy = local / "deploy.yaml"
    deploy.mkdir()
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local))
    monkeypatch.setenv("WAIFU_DEPLOY_CONFIG", "")
    with pytest.raises(
        ValueError, match="cannot read deploy config user layer"
    ) as error:
        load_presets()
    assert str(deploy) in str(error.value)


def test_missing_and_malformed_user_lock_are_startup_errors(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    missing = tmp_path / "missing-local"
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(missing))
    with pytest.raises(ValueError, match="user layer path") as error:
        load_effective_lock()
    assert str(missing) in str(error.value)

    local = tmp_path / "local"
    local.mkdir()
    lock_path = local / "models.lock.yaml"
    lock_path.write_text("models: [\n")
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local))
    with pytest.raises(ValueError, match="invalid user layer models lock") as error:
        load_effective_lock()
    assert str(lock_path) in str(error.value)

    lock_path.unlink()
    lock_path.mkdir()
    with pytest.raises(ValueError, match="cannot read user layer file") as error:
        load_effective_lock()
    assert str(lock_path) in str(error.value)


def test_user_lock_rejects_and_redacts_a_pasted_token(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    local = tmp_path / "local"
    entry = _lock_entry(USER_CHECKPOINT).model_dump()
    entry["token"] = "NEVER-LEAK-THIS-USER-SECRET"
    _write_lock(local / "models.lock.yaml", [])
    (local / "models.lock.yaml").write_text(
        yaml.safe_dump({"models": [entry]}, sort_keys=False)
    )
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local))
    with pytest.raises(ValueError, match="token") as error:
        load_effective_lock()
    assert "NEVER-LEAK-THIS-USER-SECRET" not in str(error.value)
    assert str(local / "models.lock.yaml") in str(error.value)


@pytest.mark.parametrize("query_key", ["token", "KEY", "secret", "Signature"])
def test_lock_refuses_credential_query_parameters(query_key: str) -> None:
    with pytest.raises(ValueError, match="credential query parameters"):
        _lock_entry(
            USER_CHECKPOINT,
            download_url=f"https://private.example/model?{query_key}=hidden",
        )


def test_lock_digest_frames_absent_empty_and_nonempty_user_files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    local = tmp_path / "local"
    local.mkdir()
    monkeypatch.setenv(
        "WAIFU_MODELS_LOCK",
        str(_write_repository_lock_without_token_auth(tmp_path / "models.lock.yaml")),
    )
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local))
    digest_absent = load_effective_lock()[1]

    user_lock = local / "models.lock.yaml"
    user_lock.write_bytes(b"")
    digest_empty = load_effective_lock()[1]
    assert len(load_effective_lock()[0].models) == len(
        load_lock(REPOSITORY_LOCK).models
    )
    _write_lock(user_lock, [_lock_entry(USER_CHECKPOINT)])
    digest_nonempty = load_effective_lock()[1]
    assert len({digest_absent, digest_empty, digest_nonempty}) == 3
    assert digest_absent != hashlib.sha256(REPOSITORY_LOCK.read_bytes()).hexdigest()


def test_effective_lock_reads_each_present_lock_file_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    local = tmp_path / "local"
    _write_lock(local / "models.lock.yaml", [_lock_entry(USER_CHECKPOINT)])
    monkeypatch.setenv("WAIFU_MODELS_LOCK", str(REPOSITORY_LOCK))
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local))
    original = Path.read_bytes
    reads: list[Path] = []

    def counted_read_bytes(path: Path) -> bytes:
        if path in {REPOSITORY_LOCK, local / "models.lock.yaml"}:
            reads.append(path)
        return original(path)

    monkeypatch.setattr(Path, "read_bytes", counted_read_bytes)
    load_effective_lock()
    assert reads.count(REPOSITORY_LOCK) == 1
    assert reads.count(local / "models.lock.yaml") == 1


def test_default_path_readers_are_confined_to_effective_loader_functions() -> None:
    source_root = ROOT / "apps/api/src/waifu_api"
    model_lock = (source_root / "models_lock.py").read_text()
    workflows = (source_root / "workflows.py").read_text()
    presets = (source_root / "presets.py").read_text()
    app = "".join(
        (source_root / name).read_text()
        for name in (
            "app.py",
            "dependencies.py",
            "gallery_query.py",
            "job_requests.py",
            "job_responses.py",
            "tag_analysis_routes.py",
            "job_routes.py",
            "album_routes.py",
            "character_routes.py",
            "tag_group_routes.py",
        )
    )
    helper = (source_root / "models_helper.py").read_text()
    assert (
        "Path(__file__).resolve().parents"
        not in model_lock + workflows + presets + app + helper
    )
    assert "WAIFU_MODELS_LOCK" not in app + helper
    assert "read_bytes()" not in app + helper
    expected_readers = {
        "WAIFU_MODELS_LOCK": {"load_effective_lock"},
        "WAIFU_WORKFLOWS_DIR": {"load_effective_registry"},
        "WAIFU_PRESETS_DIR": {
            "load_effective_preset_definitions",
            "effective_deploy_config_path",
        },
        "WAIFU_DEPLOY_CONFIG": {"effective_deploy_config_path"},
        "WAIFU_LOCAL_DIR": {"user_layer_directory"},
    }
    found_readers: dict[str, set[str]] = {name: set() for name in expected_readers}
    layer_helpers = (source_root / "layers.py").read_text()
    for source in (model_lock, workflows, presets, layer_helpers):
        tree = ast.parse(source)
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                function_source = ast.get_source_segment(source, node) or ""
                for name in expected_readers:
                    if name in function_source:
                        found_readers[name].add(node.name)
    assert found_readers == expected_readers
    assert "def load_effective_lock" in model_lock
    assert "def load_effective_registry" in workflows
    assert "def load_effective_preset_definitions" in presets
    assert "def effective_deploy_config_path" in presets


def test_hermetic_layer_functions_only_read_the_temporary_path_when_asked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    throwaway_local = tmp_path / "repository-copy" / "local"
    _write_user_layer(throwaway_local, include_lora=False)
    monkeypatch.setenv(
        "WAIFU_MODELS_LOCK",
        str(
            _write_repository_lock_without_token_auth(
                tmp_path / "repository-copy" / "models.lock.yaml"
            )
        ),
    )
    monkeypatch.delenv("WAIFU_LOCAL_DIR", raising=False)
    lock_off, _digest = load_effective_lock()
    assert USER_CHECKPOINT not in {entry.filename for entry in lock_off.models}
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(throwaway_local))
    lock_on, _digest = load_effective_lock()
    assert USER_CHECKPOINT in {entry.filename for entry in lock_on.models}


def test_root_autouse_fixture_uses_a_fresh_empty_user_directory() -> None:
    local = Path(os.environ["WAIFU_LOCAL_DIR"])
    assert local != ROOT / "local"
    assert local.is_dir()
    assert list(local.iterdir()) == []


def test_user_layer_changes_take_effect_after_the_next_api_startup(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    local = tmp_path / "local"
    _write_user_layer(local, include_lora=False)
    monkeypatch.setenv(
        "WAIFU_MODELS_LOCK",
        str(_write_repository_lock_without_token_auth(tmp_path / "models.lock.yaml")),
    )
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local))
    monkeypatch.setenv("WAIFU_DEPLOY_CONFIG", "")
    service = JobService(
        load_registry(),
        SqliteJobStore(tmp_path / "api.sqlite"),
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
    )
    app = create_app(service)

    with TestClient(app) as client:
        assert {item["name"] for item in client.get("/presets").json()} == {
            "example-model",
            USER_PRESET,
        }
        (local / "deploy.yaml").write_text(
            "enabled: [example-model]\ndefault: example-model\n"
        )
        assert {item["name"] for item in client.get("/presets").json()} == {
            "example-model",
            USER_PRESET,
        }

    with TestClient(create_app(service)) as client:
        assert {item["name"] for item in client.get("/presets").json()} == {
            "example-model"
        }


def test_api_lifespan_loads_the_effective_lock_once(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    from waifu_api.models_lock import (
        load_effective_lock as original_load_effective_lock,
    )

    registry = load_registry()
    catalog = load_presets()
    service = JobService(
        registry,
        SqliteJobStore(tmp_path / "api.sqlite"),
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
    )
    calls = 0

    def counted_load_effective_lock():
        nonlocal calls
        calls += 1
        return original_load_effective_lock()

    monkeypatch.setattr(app_module, "load_effective_lock", counted_load_effective_lock)
    with TestClient(create_app(service, catalog)):
        assert calls == 1


def test_full_user_layer_flows_through_api_required_models_and_helper_main(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    local = tmp_path / "local"
    _write_user_layer(local)
    monkeypatch.setenv(
        "WAIFU_MODELS_LOCK",
        str(_write_repository_lock_without_token_auth(tmp_path / "models.lock.yaml")),
    )
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local))
    monkeypatch.setenv("WAIFU_DEPLOY_CONFIG", "")

    lock, digest = load_effective_lock()
    catalog = load_presets()
    assert {USER_CHECKPOINT, USER_LORA}.issubset(set(required_model_filenames(catalog)))
    assert set(catalog.enabled) == {"example-model", USER_PRESET}
    assert USER_WORKFLOW in load_effective_registry()

    fake_comfyui.checkpoint_files = {"example-model.safetensors", USER_CHECKPOINT}
    fake_comfyui.available_lora_files = {USER_LORA}
    service = JobService(
        load_effective_registry(),
        SqliteJobStore(tmp_path / "api.sqlite"),
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
    )

    def helper_response(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "lock_digest": digest,
                "busy": False,
                "models": [_models_helper_row(entry, digest) for entry in lock.models],
            },
            request=request,
        )

    client = ModelsClient(
        lock,
        lock_digest=digest,
        base_url="http://models-helper:8001",
        transport=httpx.MockTransport(helper_response),
    )
    application = create_app(service, catalog, models_client=client)
    with TestClient(application) as api:
        preset_names = {item["name"] for item in api.get("/presets").json()}
        model_response = api.get("/models", headers={"Host": "127.0.0.1:8000"})
        status = api.get("/status")
    assert preset_names == {"example-model", USER_PRESET}
    assert model_response.status_code == 200
    assert USER_CHECKPOINT in {
        item["filename"] for item in model_response.json()["models"]
    }
    assert USER_LORA in {item["filename"] for item in model_response.json()["models"]}
    assert status.status_code == 200
    assert USER_CHECKPOINT in json.dumps(status.json())
    assert USER_LORA in json.dumps(status.json())
    assert application.state.models_lock == lock
    assert application.state.models_lock_digest == digest

    monkeypatch.setenv(
        "WAIFU_MODELS_LOCK",
        str(_write_repository_lock_without_token_auth(tmp_path / "models.lock.yaml")),
    )
    monkeypatch.setenv("WAIFU_MODELS_DIR", str(tmp_path / "models"))
    monkeypatch.setenv("WAIFU_HELPER_IDLE_MINUTES", "3")
    captured: list[Any] = []

    class Server:
        def __init__(self, config: Any) -> None:
            self.config = config
            self.should_exit = False
            captured.append(self)

        def run(self) -> None:
            self.should_exit = True

    monkeypatch.setattr(models_helper.uvicorn, "Server", Server)
    models_helper.main()
    helper_app = captured[0].config.app
    assert helper_app.state.lock_digest == digest
    assert {entry.filename for entry in helper_app.state.engine.lock.models} == {
        entry.filename for entry in lock.models
    }
