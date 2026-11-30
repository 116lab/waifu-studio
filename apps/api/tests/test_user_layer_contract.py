from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path

import httpx
import pytest
import yaml
from fastapi.testclient import TestClient
from waifu_api.app import create_app
from waifu_api.comfyui import ComfyUIBackend
from waifu_api.images import ImageStore
from waifu_api.jobs import JobService
from waifu_api.models_client import ModelsClient
from waifu_api.models_lock import load_effective_lock, load_lock
from waifu_api.presets import load_presets
from waifu_api.required_models import required_model_filenames
from waifu_api.store import SqliteJobStore
from waifu_api.workflows import load_effective_registry, load_registry

from apps.api.tests.fakes.definitions import (
    IMG2IMG_WORKFLOW,
    PRESET_NAME,
    TXT2IMG_WORKFLOW,
    write_synthetic_presets,
    write_synthetic_workflows,
)
from apps.api.tests.fakes.fake_comfyui import FakeComfyUI

ROOT = Path(__file__).resolve().parents[3]
PRESETS = ROOT / "presets"
WORKFLOWS = ROOT / "workflows"
LOCK = ROOT / "models.lock.yaml"
LOCK_ADD = ROOT / "scripts" / "lock-add.sh"
FETCH = ROOT / "scripts" / "fetch-models.sh"
DOCTOR = ROOT / "scripts" / "doctor.sh"
CHECKPOINT = "user-checkpoint.safetensors"
LORA = "user-style.safetensors"
PRESET = "user-custom"
TXT = "txt2img-user-custom"
IMG = "img2img-user-custom"


def _run(
    command: list[str], *, cwd: Path, env: dict[str, str]
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        command,
        cwd=cwd,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=45,
        check=False,
    )


def _write_user_layer(local: Path, lora_file: Path) -> None:
    workflows = local / "workflows"
    presets = local / "presets"
    workflows.mkdir(parents=True)
    presets.mkdir()
    source_workflows = write_synthetic_workflows(local.parent / "synthetic-workflows")
    for source_name, target_name in ((TXT2IMG_WORKFLOW, TXT), (IMG2IMG_WORKFLOW, IMG)):
        source = json.loads((source_workflows / f"{source_name}.api.json").read_text())
        for node in source.values():
            if (
                isinstance(node, dict)
                and node.get("class_type") == "CheckpointLoaderSimple"
            ):
                node["inputs"]["ckpt_name"] = CHECKPOINT
        (workflows / f"{target_name}.api.json").write_text(json.dumps(source) + "\n")
        shutil.copyfile(
            source_workflows / f"{source_name}.contract.yaml",
            workflows / f"{target_name}.contract.yaml",
        )

    source_presets = write_synthetic_presets(local.parent / "synthetic-presets")
    definition = yaml.safe_load(
        (source_presets / f"{PRESET_NAME}.preset.yaml").read_text()
    )
    definition["workflow"] = TXT
    definition["img2img_workflow"] = IMG
    definition["loras"] = [{"name": LORA, "strength_model": 0.75, "strength_clip": 1.0}]
    (presets / f"{PRESET}.preset.yaml").write_text(
        yaml.safe_dump(definition, sort_keys=False)
    )
    (local / "deploy.yaml").write_text(
        yaml.safe_dump({"enabled": [PRESET], "default": PRESET})
    )
    local_lock = local / "models.lock.yaml"
    local_lock.write_text(
        "\n".join(
            [
                "models:",
                f"  - filename: {CHECKPOINT}",
                "    kind: checkpoint",
                "    size: 4",
                "    sha256: null",
                "    source_url: https://models.example.test/model/user-checkpoint",
                "    download_url: https://models.example.test/download/user-checkpoint",
                "    download_auth: token",
                "    license: Synthetic test license",
                "    min_vram: 8192",
                "    tested_on: []",
                f"    required_by: [{TXT}, {IMG}]",
            ]
        )
        + "\n"
    )
    lora_file.write_bytes(b"test-lora")

    env = os.environ.copy()
    env.update(
        {
            "WAIFU_LOCAL_DIR": str(local),
            "WAIFU_MODELS_LOCK": str(LOCK),
            "UV_OFFLINE": "1",
        }
    )
    result = _run(
        [
            str(LOCK_ADD),
            str(lora_file),
            "--kind",
            "lora",
            "--source-url",
            "https://models.example.test/model/user-style",
            "--license",
            "Synthetic test license",
            "--required-by",
            f"{TXT},{IMG}",
        ],
        cwd=ROOT,
        env=env,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    rows = yaml.safe_load(local_lock.read_text())["models"]
    assert [row["filename"] for row in rows] == [CHECKPOINT, LORA]
    assert rows[1]["kind"] == "lora"
    assert rows[1]["required_by"] == [TXT, IMG]


def test_repository_layer_ships_no_model_definition(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("WAIFU_LOCAL_DIR", raising=False)
    monkeypatch.setenv("WAIFU_PRESETS_DIR", str(PRESETS))
    monkeypatch.setenv("WAIFU_WORKFLOWS_DIR", str(WORKFLOWS))
    monkeypatch.setenv("WAIFU_MODELS_LOCK", str(LOCK))
    monkeypatch.setenv("WAIFU_DEPLOY_CONFIG", str(PRESETS / "deploy.yaml"))
    deploy = yaml.safe_load((PRESETS / "deploy.yaml").read_text())

    assert list(PRESETS.glob("*.preset.yaml")) == []
    assert list(WORKFLOWS.glob("*.api.json")) == []
    assert list(WORKFLOWS.glob("*.contract.yaml")) == []
    assert load_lock(LOCK).models == []
    assert deploy["enabled"] == []
    assert "default" not in deploy


def test_tracked_files_remain_free_of_model_product_names() -> None:
    terms = (
        "ani" + "magine",
        "illus" + "trious",
        "sd" + "xl",
        "sd" + "_xl_" + "base",
        "autism" + "mix",
        "po" + "ny",
        "mis" + "toon",
        "nova-" + "anime",
        "nova " + "anime",
        "runway" + "ml",
        "sd" + "_xl",
        "civi" + "tai",
        "hugging" + "face",
        "hf" + ".co",
        "stability" + "ai",
        "cagli" + "ostro",
        "ono" + "ma",
    )
    tracked = subprocess.run(
        ["git", "ls-files", "-z"],
        cwd=ROOT,
        check=True,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        timeout=20,
    )
    violations: list[str] = []
    for encoded_path in tracked.stdout.split(b"\0"):
        if not encoded_path:
            continue
        relative = Path(os.fsdecode(encoded_path))
        source_path = ROOT / relative
        if not source_path.is_file():
            continue
        # Bytes, so binary files (the README screenshots) are scanned for embedded text too.
        source = source_path.read_bytes().lower().replace(b"ponytail", b"")
        for term in terms:
            if term.encode("ascii") in source:
                violations.append(f"{relative}: {term}")

    assert violations == []


def test_empty_deployment_loads_and_serves_api(
    tmp_path: Path,
    fake_comfyui: FakeComfyUI,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("WAIFU_LOCAL_DIR", raising=False)
    monkeypatch.setenv("WAIFU_PRESETS_DIR", str(PRESETS))
    monkeypatch.setenv("WAIFU_WORKFLOWS_DIR", str(WORKFLOWS))
    monkeypatch.setenv("WAIFU_MODELS_LOCK", str(LOCK))
    monkeypatch.setenv("WAIFU_DEPLOY_CONFIG", str(PRESETS / "deploy.yaml"))
    monkeypatch.setenv("WAIFU_API_DB_PATH", str(tmp_path / "empty.sqlite"))
    monkeypatch.setenv("WAIFU_API_IMAGES_DIR", str(tmp_path / "images"))

    catalog = load_presets()
    registry = load_effective_registry()
    assert registry == {}
    service = JobService(
        load_registry(write_synthetic_workflows(tmp_path / "service-workflows")),
        SqliteJobStore(tmp_path / "empty-jobs.sqlite"),
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "empty-images"),
    )
    application = create_app(service, catalog)

    assert catalog.default is None
    assert catalog.enabled == {}
    assert required_model_filenames(catalog) == []
    with TestClient(application) as client:
        presets_response = client.get("/presets")
        status_response = client.get("/status")
        jobs_response = client.post(
            "/jobs", json={"workflow": "txt2img-example-model", "inputs": {}}
        )
        unknown_workflow_response = client.post(
            "/jobs", json={"workflow": "not-deployed", "inputs": {}}
        )
        unknown_preset_response = client.post(
            "/jobs",
            json={
                "workflow": "txt2img-example-model",
                "preset": "not-deployed",
                "inputs": {},
            },
        )
        models_response = client.get("/models", headers={"Host": "127.0.0.1:8000"})

    assert presets_response.status_code == 200
    assert presets_response.json() == []
    assert status_response.status_code == 200
    assert status_response.json()["deployment"] == {"default": None, "presets": []}
    assert jobs_response.status_code == 422
    assert jobs_response.json() == {
        "detail": "no model is deployed",
        "code": "no_model_deployed",
    }
    assert jobs_response.status_code != 500
    assert unknown_workflow_response.status_code == 422
    assert unknown_workflow_response.json() == {
        "detail": {"errors": ["unknown workflow: not-deployed"]},
        "code": "unknown_workflow",
        "params": {"workflow": "not-deployed"},
    }
    assert unknown_preset_response.status_code == 422
    assert unknown_preset_response.json() == {
        "detail": {"errors": ["unknown or disabled preset: not-deployed"]},
        "code": "unknown_preset",
        "params": {"preset": "not-deployed"},
    }
    assert models_response.status_code == 200
    assert models_response.json()["models"] == []


def test_synthetic_user_layer_crosses_api_and_script_boundaries(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    local = tmp_path / "local"
    lora_file = tmp_path / LORA
    _write_user_layer(local, lora_file)

    for variable in (
        "WAIFU_LOCAL_DIR",
        "WAIFU_DEPLOY_CONFIG",
        "WAIFU_PRESETS_DIR",
        "WAIFU_WORKFLOWS_DIR",
        "WAIFU_MODELS_LOCK",
    ):
        monkeypatch.delenv(variable, raising=False)
    repository_digest = load_effective_lock()[1]
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local))
    effective_lock, effective_digest = load_effective_lock()
    assert effective_digest != repository_digest, (
        "user layer must change the effective lock digest"
    )
    catalog = load_presets()
    assert set(catalog.enabled) == {PRESET}
    registry = load_effective_registry()
    assert TXT in registry and IMG in registry
    assert any(
        node.get("class_type") == "CheckpointLoaderSimple"
        and node.get("inputs", {}).get("ckpt_name") == CHECKPOINT
        for node in registry[TXT].api.values()
    )

    fake_comfyui = FakeComfyUI()
    service = JobService(
        registry,
        SqliteJobStore(tmp_path / "jobs.sqlite"),
        ComfyUIBackend("http://comfyui:8188", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
    )

    def helper_response(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "lock_digest": effective_digest,
                "busy": False,
                "models": [
                    {
                        "filename": entry.filename,
                        "kind": entry.kind,
                        "size": entry.size,
                        "state": "present",
                        "bytes_done": None,
                        "total": None,
                        "reason": None,
                        "needs_token": entry.download_auth == "token",
                        "downloadable": entry.download_url is not None,
                    }
                    for entry in effective_lock.models
                ],
            },
            request=request,
        )

    models_client = ModelsClient(
        effective_lock,
        lock_digest=effective_digest,
        transport=httpx.MockTransport(helper_response),
    )
    app = create_app(service, catalog, models_client=models_client)
    with TestClient(app) as client:
        presets_response = client.get("/presets")
        models_response = client.get("/models", headers={"Host": "127.0.0.1:8000"})
    assert {row["name"] for row in presets_response.json()} == {PRESET}
    assert models_response.status_code == 200
    gated_rows = [
        row for row in models_response.json()["models"] if row["filename"] == CHECKPOINT
    ]
    assert gated_rows, "synthetic gated checkpoint must be listed by GET /models"
    assert gated_rows[0]["needs_token"] is True

    models_dir = tmp_path / "models"
    lora_dest = models_dir / "loras" / LORA
    lora_dest.parent.mkdir(parents=True)
    shutil.copyfile(lora_file, lora_dest)
    size_map = tmp_path / "sizes.tsv"
    repository_count = len(load_lock(LOCK).models)
    all_entries = [*load_lock(LOCK).models, *effective_lock.models[repository_count:]]
    size_map.write_text(
        "".join(
            f"{entry.filename}\t{entry.size}\t{entry.sha256 or 'null'}\n"
            for entry in all_entries
        )
    )
    calls = tmp_path / "fetch-calls.txt"
    curl = tmp_path / "curl-stub"
    curl.write_text(
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        "output=$(awk 'previous == \"-o\" {print; exit} {previous=$0}' < <(printf '%s\\n' \"$@\"))\n"
        '[[ -n "$output" ]]\n'
        'name=$(basename "$output")\n'
        "size=$(awk -F '\\t' -v name=\"$name\" '$1 == name {print $2}' \"$FETCH_SIZE_MAP\")\n"
        '[[ -n "$size" ]]\n'
        "if [[ \" $* \" == *' -K - '* ]]; then\n"
        "  config=$(cat)\n"
        '  [[ "$config" == "header = \\"Authorization: Bearer $FETCH_EXPECTED_TOKEN\\"" ]]\n'
        "fi\n"
        'printf \'%s\\n\' "$name" >> "$FETCH_CALLS"\n'
        'truncate -s "$size" "$output"\n'
        "printf 200\n"
    )
    curl.chmod(0o755)
    sha = tmp_path / "sha-stub"
    sha.write_text(
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        'name=$(basename "$2")\n'
        "hash=$(awk -F '\\t' -v name=\"$name\" '$1 == name {print $3}' \"$FETCH_SIZE_MAP\")\n"
        'printf \'%s  %s\\n\' "$hash" "$2"\n'
    )
    sha.chmod(0o755)
    fetch_env = os.environ.copy()
    fetch_env.update(
        {
            "WAIFU_LOCAL_DIR": str(local),
            "WAIFU_MODELS_DIR": str(models_dir),
            "FETCH_CURL": str(curl),
            "FETCH_SHA256SUM": str(sha),
            "FETCH_SIZE_MAP": str(size_map),
            "FETCH_CALLS": str(calls),
            "FETCH_EXPECTED_TOKEN": "synthetic-token",
            "UV_OFFLINE": "1",
            "npm_config_offline": "true",
        }
    )
    fetch_env.pop("WAIFU_MODELS_DOWNLOAD_TOKEN", None)
    missing_token = _run(["bash", str(FETCH)], cwd=ROOT, env=fetch_env)
    assert missing_token.returncode == 1
    assert f"{CHECKPOINT}: needs WAIFU_MODELS_DOWNLOAD_TOKEN" in missing_token.stderr

    fetch_env["WAIFU_MODELS_DOWNLOAD_TOKEN"] = "synthetic-token"
    default_fetch = _run(["bash", str(FETCH)], cwd=ROOT, env=fetch_env)
    assert default_fetch.returncode == 0, default_fetch.stdout + default_fetch.stderr
    default_names = set(calls.read_text().splitlines())
    assert default_names == {CHECKPOINT}

    calls.unlink()
    all_fetch = _run(["bash", str(FETCH), "--all"], cwd=ROOT, env=fetch_env)
    assert all_fetch.returncode == 0, all_fetch.stdout + all_fetch.stderr
    all_names = set(calls.read_text().splitlines())
    expected_downloads = {
        entry.filename for entry in all_entries if entry.download_url is not None
    }
    assert all_names == expected_downloads

    gpu = tmp_path / "nvidia-smi"
    gpu.write_text("#!/usr/bin/env bash\nprintf 'Test GPU, 16384\\n'\n")
    gpu.chmod(0o755)
    docker = tmp_path / "docker-stub"
    docker.write_text("#!/usr/bin/env bash\nexit 0\n")
    docker.chmod(0o755)
    osrelease = tmp_path / "osrelease"
    osrelease.write_text("Linux test-kernel\n")
    doctor_env = fetch_env | {
        "DOCTOR_NVIDIA_SMI": str(gpu),
        "DOCTOR_DOCKER": str(docker),
        "DOCTOR_OSRELEASE_FILE": str(osrelease),
        "DOCTOR_UV": "uv",
    }
    doctor = _run(["bash", str(DOCTOR)], cwd=ROOT, env=doctor_env)
    assert doctor.returncode == 0, doctor.stdout + doctor.stderr
    assert f"OK model:{CHECKPOINT}: user layer: size is 4 bytes" in doctor.stdout
    assert (
        f"OK model:{LORA}: user layer: size is {lora_dest.stat().st_size} bytes"
        in doctor.stdout
    )
