from __future__ import annotations

import hashlib
import os
import shutil
import subprocess
from pathlib import Path

import yaml
from waifu_api.models_lock import load_effective_lock
from waifu_api.presets import load_presets
from waifu_api.required_models import required_model_filenames
from waifu_api.workflows import load_effective_registry

ROOT = Path(__file__).resolve().parents[3]
GUIDE = ROOT / "docs" / "adding-models.md"
EXAMPLES = ROOT / "docs" / "examples" / "checkpoint"
DOCTOR = ROOT / "scripts" / "doctor.sh"
TEMPLATES = (
    "my-model.preset.yaml",
    "txt2img-my-model.api.json",
    "txt2img-my-model.contract.yaml",
    "img2img-my-model.api.json",
    "img2img-my-model.contract.yaml",
    "inpaint-my-model.api.json",
    "inpaint-my-model.contract.yaml",
    "detail-my-model.api.json",
    "detail-my-model.contract.yaml",
    "mask-detail-my-model.api.json",
    "mask-detail-my-model.contract.yaml",
    "models.lock.yaml",
    "deploy.yaml",
)
PAYLOAD = b"not a real model, only bytes for the size and hash"


def _follow_tutorial(tmp_path: Path, name: str) -> tuple[Path, Path]:
    """Do steps 1 to 6 of docs/adding-models.md in a temporary checkout layout."""
    models = tmp_path / "models"
    (models / "checkpoints").mkdir(parents=True)
    checkpoint = models / "checkpoints" / f"{name}.safetensors"
    checkpoint.write_bytes(PAYLOAD)

    local = tmp_path / "local"
    (local / "presets").mkdir(parents=True)
    (local / "workflows").mkdir()
    shutil.copy(EXAMPLES / "my-model.preset.yaml", local / "presets")
    for kind in ("txt2img", "img2img"):
        for suffix in ("api.json", "contract.yaml"):
            shutil.copy(EXAMPLES / f"{kind}-my-model.{suffix}", local / "workflows")
    shutil.copy(EXAMPLES / "models.lock.yaml", local / "models.lock.yaml")
    shutil.copy(EXAMPLES / "deploy.yaml", local / "deploy.yaml")

    if name != "my-model":
        # The documented rename: rename the files, then replace the name inside them.
        for path in [*(local / "presets").iterdir(), *(local / "workflows").iterdir()]:
            path.rename(path.with_name(path.name.replace("my-model", name)))
        for path in [
            *(local / "presets").iterdir(),
            *(local / "workflows").iterdir(),
            local / "deploy.yaml",
            local / "models.lock.yaml",
        ]:
            path.write_text(path.read_text().replace("my-model", name))

    # Step 4 of the guide: the user edits the two values in the copied row by hand.
    lock_path = local / "models.lock.yaml"
    text = lock_path.read_text()
    assert "    size: 1\n" in text and "    sha256: null\n" in text
    text = text.replace("    size: 1\n", f"    size: {len(PAYLOAD)}\n")
    text = text.replace(
        "    sha256: null\n", f"    sha256: {hashlib.sha256(PAYLOAD).hexdigest()}\n"
    )
    lock_path.write_text(text)
    return local, models


def _follow_inpaint_tutorial(tmp_path: Path) -> tuple[Path, Path]:
    local, models = _follow_tutorial(tmp_path, "my-model")
    for suffix in ("api.json", "contract.yaml"):
        shutil.copy(EXAMPLES / f"inpaint-my-model.{suffix}", local / "workflows")
    preset_path = local / "presets" / "my-model.preset.yaml"
    preset_definition = yaml.safe_load(preset_path.read_text())
    preset_definition["inpaint_workflow"] = "inpaint-my-model"
    preset_path.write_text(yaml.safe_dump(preset_definition, sort_keys=False))
    return local, models


def _load_with_user_layer(monkeypatch, local: Path, tmp_path: Path):
    repository_presets = tmp_path / "no-repository-presets"
    repository_workflows = tmp_path / "no-repository-workflows"
    repository_presets.mkdir()
    repository_workflows.mkdir()
    (repository_presets / "deploy.yaml").write_text("enabled: []\n")
    repository_lock = tmp_path / "no-repository-lock.yaml"
    repository_lock.write_text("models: []\n")
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local))
    monkeypatch.setenv("WAIFU_PRESETS_DIR", str(repository_presets))
    monkeypatch.setenv("WAIFU_WORKFLOWS_DIR", str(repository_workflows))
    monkeypatch.setenv("WAIFU_MODELS_LOCK", str(repository_lock))
    monkeypatch.delenv("WAIFU_DEPLOY_CONFIG", raising=False)
    lock, _digest = load_effective_lock()
    return load_presets(), load_effective_registry(), lock


def test_templates_load_through_the_real_loaders_as_the_guide_describes(
    tmp_path: Path, monkeypatch
) -> None:
    local, _models = _follow_tutorial(tmp_path, "my-model")

    catalog, registry, lock = _load_with_user_layer(monkeypatch, local, tmp_path)

    assert catalog.default == "my-model"
    assert list(catalog.enabled) == ["my-model"]
    preset = catalog.enabled["my-model"]
    assert preset.model == "my-model.safetensors"
    assert preset.workflow == "txt2img-my-model"
    assert preset.img2img is not None
    assert preset.img2img.workflow == "img2img-my-model"
    assert {"txt2img-my-model", "img2img-my-model"} <= set(registry)
    assert [entry.filename for entry in lock.models] == ["my-model.safetensors"]
    assert lock.models[0].required_by == ["txt2img-my-model", "img2img-my-model"]
    assert required_model_filenames(catalog) == ["my-model.safetensors"]


def test_documented_rename_produces_a_loadable_second_name(
    tmp_path: Path, monkeypatch
) -> None:
    local, _models = _follow_tutorial(tmp_path, "other-name")

    catalog, registry, lock = _load_with_user_layer(monkeypatch, local, tmp_path)

    assert catalog.default == "other-name"
    assert catalog.enabled["other-name"].model == "other-name.safetensors"
    assert {"txt2img-other-name", "img2img-other-name"} <= set(registry)
    assert [entry.filename for entry in lock.models] == ["other-name.safetensors"]
    assert "my-model" not in "".join(
        path.read_text() for path in (local / "workflows").iterdir()
    )


def test_optional_inpaint_template_loads_through_the_real_loaders(
    tmp_path: Path, monkeypatch
) -> None:
    local, _models = _follow_inpaint_tutorial(tmp_path)

    catalog, registry, _lock = _load_with_user_layer(monkeypatch, local, tmp_path)

    preset = catalog.enabled["my-model"]
    assert preset.inpaint is not None
    assert preset.inpaint.workflow == "inpaint-my-model"
    assert preset.inpaint.denoise == {"default": 0.7, "min": 0.05, "max": 1.0}
    assert set(registry["inpaint-my-model"].contract.inputs) == {
        "prompt",
        "negative_prompt",
        "seed",
        "steps",
        "cfg",
        "denoise",
        "source_image",
        "mask",
    }


def test_optional_detail_template_loads_through_the_real_loaders(
    tmp_path: Path, monkeypatch
) -> None:
    local, _models = _follow_tutorial(tmp_path, "my-model")
    for suffix in ("api.json", "contract.yaml"):
        shutil.copy(EXAMPLES / f"detail-my-model.{suffix}", local / "workflows")
    preset_path = local / "presets" / "my-model.preset.yaml"
    text = preset_path.read_text()
    assert "# detail_workflow: detail-my-model\n" in text
    preset_path.write_text(
        text.replace(
            "# detail_workflow: detail-my-model", "detail_workflow: detail-my-model"
        )
    )
    monkeypatch.setenv("WAIFU_MODELS_DIR", str(tmp_path / "models"))

    catalog, registry, _lock = _load_with_user_layer(monkeypatch, local, tmp_path)

    preset = catalog.enabled["my-model"]
    assert preset.detail is not None
    assert preset.detail.workflow == "detail-my-model"
    assert preset.detail.denoise == {"default": 0.4, "min": 0.05, "max": 1.0}
    assert preset.detail.threshold == {"default": 0.5, "min": 0.05, "max": 1.0}
    assert preset.detail.detector is None
    assert registry["detail-my-model"].contract.inputs["detector"].type == "detector"


def test_optional_mask_detail_template_loads_through_the_real_loaders(
    tmp_path: Path, monkeypatch
) -> None:
    local, _models = _follow_inpaint_tutorial(tmp_path)
    for suffix in ("api.json", "contract.yaml"):
        shutil.copy(EXAMPLES / f"mask-detail-my-model.{suffix}", local / "workflows")
    preset_path = local / "presets" / "my-model.preset.yaml"
    assert (
        "# mask_detail_workflow: mask-detail-my-model\n"
        in (EXAMPLES / "my-model.preset.yaml").read_text()
    )
    preset_definition = yaml.safe_load(preset_path.read_text())
    preset_definition["mask_detail_workflow"] = "mask-detail-my-model"
    preset_path.write_text(yaml.safe_dump(preset_definition, sort_keys=False))

    catalog, registry, _lock = _load_with_user_layer(monkeypatch, local, tmp_path)

    preset = catalog.enabled["my-model"]
    assert preset.inpaint is not None and preset.mask_detail is not None
    assert preset.mask_detail.workflow == "mask-detail-my-model"
    assert preset.mask_detail.denoise == {"default": 0.5, "min": 0.05, "max": 1.0}
    assert preset.mask_detail.crop_factor == {"default": 3.0, "min": 1.0, "max": 10.0}
    assert preset.mask_detail.guide_size == {"default": 512, "min": 64, "max": 2048}
    assert preset.mask_detail.feather == {"default": 5, "min": 0, "max": 100}
    assert preset.mask_detail.params == {"steps": 25, "cfg": 7.0}
    inputs = registry["mask-detail-my-model"].contract.inputs
    assert inputs["mask"].type == "mask"
    assert not any(item.type == "detector" for item in inputs.values())


def _run_guide_doctor(
    tmp_path: Path, local: Path, models: Path
) -> subprocess.CompletedProcess[str]:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    nvidia = bin_dir / "nvidia-smi"
    nvidia.write_text("#!/bin/sh\nprintf 'Test GPU, 8192\\n'\n")
    nvidia.chmod(0o755)
    docker = bin_dir / "docker"
    docker.write_text("#!/bin/sh\nexit 0\n")
    docker.chmod(0o755)
    empty_presets = tmp_path / "repository-presets"
    empty_presets.mkdir(exist_ok=True)
    (empty_presets / "deploy.yaml").write_text("enabled: []\n")
    empty_workflows = tmp_path / "repository-workflows"
    empty_workflows.mkdir(exist_ok=True)
    empty_lock = tmp_path / "repository-lock.yaml"
    empty_lock.write_text("models: []\n")
    osrelease = tmp_path / "osrelease"
    osrelease.write_text("linux\n")
    env = {
        **os.environ,
        "DOCTOR_NVIDIA_SMI": str(nvidia),
        "DOCTOR_DOCKER": str(docker),
        "DOCTOR_OSRELEASE_FILE": str(osrelease),
        "DOCTOR_UV": "uv",
        "UV_OFFLINE": "1",
        "WAIFU_LOCAL_DIR": str(local),
        "WAIFU_MODELS_DIR": str(models),
        "WAIFU_MODELS_LOCK": str(empty_lock),
        "WAIFU_PRESETS_DIR": str(empty_presets),
        "WAIFU_WORKFLOWS_DIR": str(empty_workflows),
        "WAIFU_DEPLOY_CONFIG": str(local / "deploy.yaml"),
    }
    return subprocess.run(
        [str(DOCTOR)],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )


def test_template_row_fails_doctor_until_the_real_size_is_filled(
    tmp_path: Path,
) -> None:
    local, models = _follow_tutorial(tmp_path, "my-model")
    shutil.copy(EXAMPLES / "models.lock.yaml", local / "models.lock.yaml")

    result = _run_guide_doctor(tmp_path, local, models)

    assert result.returncode == 1, result.stdout + result.stderr
    assert "size mismatch" in result.stdout
    assert "expected 1" in result.stdout


def test_filled_template_row_passes_doctor_for_the_host_models_folder(
    tmp_path: Path,
) -> None:
    local, models = _follow_tutorial(tmp_path, "my-model")

    result = _run_guide_doctor(tmp_path, local, models)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "OK model:my-model.safetensors: user layer: size is" in result.stdout


def test_guide_covers_every_template_and_states_who_owns_models_and_licences() -> None:
    guide = GUIDE.read_text(encoding="utf-8")

    assert sorted(path.name for path in EXAMPLES.iterdir()) == sorted(TEMPLATES)
    for template in TEMPLATES:
        assert f"docs/examples/checkpoint/{template}" in guide
    assert "does not include, distribute, recommend or check any model" in guide
    assert "You are responsible for reading and following the licence" in guide
    assert "provided without any warranty" in guide
    assert "Keep the layout of the template" in guide
    assert "lists new model files in" in guide
    assert "docker compose restart api" in guide
    assert "scripts/doctor.sh" in guide
