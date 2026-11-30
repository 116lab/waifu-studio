import ast
import hashlib
import json
import os
import runpy
import shutil
import signal
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "api" / "tests"))

from fakes.definitions import (
    IMG2IMG_WORKFLOW,
    MODEL_FILENAME,
    PRESET_NAME,
    TXT2IMG_WORKFLOW,
    write_synthetic_workflows,
)

DOCTOR = ROOT / "scripts" / "doctor.sh"
FETCH_MODELS = ROOT / "scripts" / "fetch-models.sh"
MODEL_LOCK = ROOT / "scripts" / "model-lock.sh"
SMOKE_TEST = ROOT / "scripts" / "smoke-test.sh"
SHARED_DOWNLOAD_CASES = ROOT / "tests" / "data" / "download_cases.json"


@pytest.fixture(autouse=True)
def _clear_synthetic_script_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in (
        "WAIFU_DEPLOY_CONFIG",
        "WAIFU_PRESETS_DIR",
        "WAIFU_WORKFLOWS_DIR",
    ):
        monkeypatch.delenv(name, raising=False)


def test_script_tests_do_not_execute_bash_xtrace() -> None:
    command_functions = {
        "run",
        "Popen",
        "call",
        "check_call",
        "check_output",
        "system",
        "create_subprocess_exec",
        "create_subprocess_shell",
        "popen",
    }
    bash_name = "ba" + "sh"
    xtrace_flag = "-" + "x"
    test_files = [
        *ROOT.glob("tests/**/test_*.py"),
        *ROOT.glob("apps/api/tests/**/test_*.py"),
    ]
    for test_file in test_files:
        tree = ast.parse(test_file.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call) or not isinstance(
                node.func, ast.Attribute
            ):
                continue
            if node.func.attr not in command_functions or not node.args:
                continue
            try:
                command = ast.literal_eval(node.args[0])
            except (TypeError, ValueError):
                continue
            if isinstance(command, str):
                argv = command.strip().split()
            elif isinstance(command, (list, tuple)):
                argv = list(command)
            else:
                continue
            assert all(
                argv[index : index + 2] != [bash_name, xtrace_flag]
                for index in range(len(argv) - 1)
            ) and all(
                f"{bash_name} {xtrace_flag}" not in str(argument) for argument in argv
            ), f"{test_file.relative_to(ROOT)} runs a script under bash -x"


def _write_command(path: Path, contents: str) -> Path:
    path.write_text(contents)
    path.chmod(0o755)
    return path


def _write_script_test_deployment(
    tmp_path: Path, filename: str = MODEL_FILENAME
) -> None:
    presets = tmp_path / "script-test-presets"
    workflows = write_synthetic_workflows(tmp_path / "script-test-workflows")
    for workflow_file in workflows.glob("*.api.json"):
        workflow_file.write_text(
            workflow_file.read_text().replace(MODEL_FILENAME, filename)
        )
    preset = presets / f"{PRESET_NAME}.preset.yaml"
    presets.mkdir(exist_ok=True)
    preset.write_text(
        f"workflow: {TXT2IMG_WORKFLOW}\n"
        f"img2img_workflow: {IMG2IMG_WORKFLOW}\n"
        "style_tags: []\n"
        "negative_tags: []\n"
        "params:\n"
        "  steps: 25\n"
        "  cfg: 7.0\n"
        "  width: 1024\n"
        "  height: 1024\n"
    )
    deploy = tmp_path / "script-test-deploy.yaml"
    deploy.write_text(f"enabled: [{PRESET_NAME}]\ndefault: {PRESET_NAME}\n")
    os.environ["WAIFU_PRESETS_DIR"] = str(presets)
    os.environ["WAIFU_WORKFLOWS_DIR"] = str(workflows)
    os.environ["WAIFU_DEPLOY_CONFIG"] = str(deploy)


def _write_required_models_uv_stub(tmp_path: Path) -> Path:
    return _write_command(
        tmp_path / "uv-required-models-stub",
        """#!/usr/bin/env bash
set -euo pipefail
while (($#)); do
  case "$1" in
    -c)
      if [[ -n "${FAKE_UV_WARNING:-}" ]]; then
        printf '%s\\n' "$FAKE_UV_WARNING" >&2
      fi
      exit 0
      ;;
    -m)
      shift
      if [[ "${1:-}" == "waifu_api.required_models" ]]; then
        if [[ -n "${FAKE_UV_WARNING:-}" ]]; then
          printf '%s\\n' "$FAKE_UV_WARNING" >&2
        fi
        if [[ -n "${FAKE_UV_ERROR:-}" ]]; then
          printf '%s\\n' "$FAKE_UV_ERROR" >&2
          exit 1
        fi
        if [[ "${2:-}" == "--count-lock-rows" ]]; then
          echo "${FAKE_LOCK_ROW_COUNT:-1}"
          exit 0
        fi
        if [[ "${2:-}" == "--has-enabled" ]]; then
          if [[ -n "${FAKE_REQUIRED_MODELS:-}" ]]; then
            printf 'enabled\\n'
          fi
          exit 0
        fi
        while IFS= read -r filename; do
          [[ -n "$filename" ]] && printf 'model\\t%s\\n' "$filename"
        done <<< "${FAKE_REQUIRED_MODELS:-}"
        exit 0
      fi
      ;;
  esac
  shift
done
exit 0
""",
    )


def _write_lock(
    tmp_path: Path,
    *,
    filename: str = "tiny.safetensors",
    size: int = 4,
    sha256: str = "null",
    download_url: str | None = "https://files.example.test/model",
    download_auth: str | None = None,
) -> Path:
    _write_script_test_deployment(tmp_path, filename)
    lock_path = tmp_path / "models.lock.yaml"
    contents = (
        "models:\n"
        f"  - filename: {filename}\n"
        "    kind: checkpoint\n"
        f"    size: {size}\n"
        f"    sha256: {sha256}\n"
        "    source_url: https://cards.example.test/model\n"
    )
    if download_url is not None:
        contents += f"    download_url: {download_url}\n"
    if download_auth is not None:
        contents += f"    download_auth: {download_auth}\n"
    lock_path.write_text(
        contents
        + "    license: test\n"
        + "    min_vram: 8192\n"
        + "    tested_on: []\n"
        + "    required_by: []\n"
    )
    return lock_path


def _write_fetch_auth_lock(
    tmp_path: Path, entries: list[tuple[str, str, str | None]]
) -> Path:
    _write_script_test_deployment(tmp_path)
    lock_path = tmp_path / "models.lock.yaml"
    lines = ["models:"]
    for filename, download_url, download_auth in entries:
        lines.extend(
            (
                f"  - filename: {filename}",
                "    kind: checkpoint",
                "    size: 4",
                "    sha256: null",
                f"    source_url: {download_url}",
                f"    download_url: {download_url}",
            )
        )
        if download_auth is not None:
            lines.append(f"    download_auth: {download_auth}")
        lines.extend(
            (
                "    license: test",
                "    min_vram: 8192",
                "    tested_on: []",
                "    required_by: []",
            )
        )
    lock_path.write_text("\n".join(lines) + "\n")
    return lock_path


def _write_recording_curl(tmp_path: Path) -> tuple[Path, Path]:
    records = tmp_path / "curl-records"
    script = _write_command(
        tmp_path / "curl-recording",
        """#!/usr/bin/env bash
set -euo pipefail
args=("$@")
output=''
while (($#)); do
  case "$1" in
    -o) output=$2; shift 2 ;;
    --write-out) shift 2 ;;
    *) shift ;;
  esac
done
mkdir -p "$FETCH_CURL_RECORD_DIR"
record_name=${output##*/}
printf '%s\\0' "${args[@]}" > "$FETCH_CURL_RECORD_DIR/$record_name.argv"
cat > "$FETCH_CURL_RECORD_DIR/$record_name.stdin"
if [[ -n "${FETCH_FAKE_HTTP_STATUS:-}" ]]; then
  printf '%s' "$FETCH_FAKE_HTTP_STATUS"
  exit 22
fi
printf tiny > "$output"
printf 200
""",
    )
    return script, records


def _run_fetch_with_recording_curl(
    tmp_path: Path,
    lock_path: Path,
    *,
    download_token: str | None = None,
    http_status: str | None = None,
) -> tuple[subprocess.CompletedProcess[str], Path]:
    fake_curl, records = _write_recording_curl(tmp_path)
    env = os.environ.copy()
    env.update(
        {
            "WAIFU_MODELS_LOCK": str(lock_path),
            "WAIFU_MODELS_DIR": str(tmp_path / "downloaded"),
            "FETCH_CURL": str(fake_curl),
            "FETCH_CURL_RECORD_DIR": str(records),
        }
    )
    env.pop("WAIFU_MODELS_DOWNLOAD_TOKEN", None)
    if download_token is not None:
        env["WAIFU_MODELS_DOWNLOAD_TOKEN"] = download_token
    if http_status is not None:
        env["FETCH_FAKE_HTTP_STATUS"] = http_status
    result = subprocess.run(
        ["bash", str(FETCH_MODELS), "--all"],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    return result, records


def _assert_secret_absent(secret: str, observed: str | bytes, place: str) -> None:
    encoded = secret.encode()
    present = encoded in observed if isinstance(observed, bytes) else secret in observed
    if present:
        pytest.fail(f"download token appeared in {place}")


def _assert_token_header_stdin(contents: str, secret: str) -> None:
    expected = f'header = "Authorization: Bearer {secret}"\n'
    if contents != expected:
        pytest.fail("curl standard input did not contain the expected auth config")


def _assert_curl_protocol_pins(argv: list[bytes], *, authenticated: bool) -> None:
    assert argv[argv.index(b"--proto-redir") + 1] == b"=https"
    if authenticated:
        assert argv[argv.index(b"--proto") + 1] == b"=https"
    else:
        assert b"--proto" not in argv


def _write_shared_download_case_lock(tmp_path: Path, row: dict[str, object]) -> Path:
    _write_script_test_deployment(tmp_path)
    lock_path = tmp_path / "shared-case-lock.yaml"
    lines = [
        "models:",
        f"  - filename: {row['filename']}",
        f"    kind: {row['kind']}",
        "    size: 4",
        "    sha256: null",
        f"    source_url: {row['source_url']}",
    ]
    if row["download_url"] is not None:
        lines.append(f"    download_url: {row['download_url']}")
    if row["download_auth"] is not None:
        lines.append(f"    download_auth: {row['download_auth']}")
    lines.extend(
        (
            "    license: test",
            "    min_vram: 1",
            "    tested_on: []",
            "    required_by: []",
        )
    )
    lock_path.write_text("\n".join(lines) + "\n")
    return lock_path


def _write_lock_entries(
    tmp_path: Path,
    entries: list[tuple[str, int, int]],
    *,
    include_tiny_checkpoint: bool = False,
) -> Path:
    checkpoint = next((filename for filename, _size, _vram in entries), MODEL_FILENAME)
    _write_script_test_deployment(tmp_path, checkpoint)
    lock_path = tmp_path / "models.lock.yaml"
    lines = ["models:"]
    for filename, size, min_vram in entries:
        lines.extend(
            (
                f"  - filename: {filename}",
                "    kind: checkpoint",
                f"    size: {size}",
                "    sha256: null",
                "    source_url: https://cards.example.test/example/model",
                f"    download_url: https://files.example.test/{filename}",
                "    license: test",
                f"    min_vram: {min_vram}",
                "    tested_on: []",
                "    required_by: []",
            )
        )
        model_path = tmp_path / "models" / "checkpoints" / filename
        model_path.parent.mkdir(parents=True, exist_ok=True)
        with model_path.open("wb") as model_file:
            model_file.truncate(size)
    if include_tiny_checkpoint and not any(
        filename == "tiny.safetensors" for filename, _size, _vram in entries
    ):
        lines.extend(
            (
                "  - filename: tiny.safetensors",
                "    kind: checkpoint",
                "    size: 4",
                "    sha256: null",
                "    source_url: https://cards.example.test/example/model",
                "    download_url: https://files.example.test/tiny.safetensors",
                "    license: test",
                "    min_vram: 4096",
                "    tested_on: []",
                "    required_by: []",
            )
        )
        tiny_path = tmp_path / "models" / "checkpoints" / "tiny.safetensors"
        tiny_path.parent.mkdir(parents=True, exist_ok=True)
        tiny_path.write_bytes(b"tiny")
    lock_path.write_text("\n".join(lines) + "\n")
    return lock_path


def _write_kind_lock_entries(
    tmp_path: Path,
    entries: list[tuple[str, str | None, int, str | None]],
) -> Path:
    checkpoint = next(
        (filename for filename, kind, _size, _url in entries if kind == "checkpoint"),
        MODEL_FILENAME,
    )
    _write_script_test_deployment(tmp_path, checkpoint)
    tmp_path.mkdir(parents=True, exist_ok=True)
    lock_path = tmp_path / "models.lock.yaml"
    lines = ["models:"]
    for filename, kind, size, download_url in entries:
        lines.append(f"  - filename: {filename}")
        if kind is not None:
            lines.append(f"    kind: {kind}")
        lines.extend(
            (
                f"    size: {size}",
                "    sha256: null",
                "    source_url: https://cards.example.test/example/model",
            )
        )
        if download_url is not None:
            lines.append(f"    download_url: {download_url}")
        lines.extend(
            (
                "    license: test",
                "    min_vram: 8192",
                "    tested_on: []",
                "    required_by: []",
            )
        )
    lock_path.write_text("\n".join(lines) + "\n")
    return lock_path


def test_model_lock_rows_emit_download_auth_as_the_last_column(
    tmp_path: Path,
) -> None:
    lock_path = _write_kind_lock_entries(
        tmp_path,
        [
            (
                "checkpoint-download.safetensors",
                "checkpoint",
                4,
                "https://downloads.example.test/checkpoint",
            ),
            ("checkpoint-derived.safetensors", "checkpoint", 4, None),
            ("custom-lora.safetensors", "lora", 4, None),
            ("missing-kind.safetensors", None, 4, None),
        ],
    )
    result = subprocess.run(
        [
            "bash",
            "-c",
            'source "$1"; waifu_lock_rows "$2"',
            "bash",
            str(MODEL_LOCK),
            str(lock_path),
        ],
        cwd=ROOT,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )

    assert result.returncode == 0, result.stdout + result.stderr
    rows = [row.split("\t") for row in result.stdout.splitlines()]
    assert len(rows) == 4
    assert len(rows[0]) == 8
    assert rows[0][5:] == [
        "checkpoint",
        "https://downloads.example.test/checkpoint",
        "",
    ]
    assert rows[1][5:] == ["checkpoint", "", ""]
    assert rows[2][5:] == ["lora", "", ""]
    assert rows[3][5:] == ["", "", ""]


def test_model_lock_selector_rejects_empty_selection() -> None:
    lock_rows = (
        "unused.safetensors\t4\t8192\tnull\thttps://example.test/model\tcheckpoint\t"
    )
    result = subprocess.run(
        [
            "bash",
            "-c",
            'source "$1"; waifu_select_lock_rows no "$2" "$3"',
            "bash",
            str(MODEL_LOCK),
            lock_rows,
            "enabled.safetensors",
        ],
        cwd=ROOT,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )

    assert result.returncode == 1
    assert "no enabled model has a lock row" in result.stderr


def test_write_lock_entries_creates_sparse_model_fixture(tmp_path: Path) -> None:
    size = 256 * 1024 * 1024
    _write_lock_entries(tmp_path, [("sparse.safetensors", size, 8192)])

    model_path = tmp_path / "models" / "checkpoints" / "sparse.safetensors"
    model_stat = os.stat(model_path)

    assert model_stat.st_size == size
    assert model_stat.st_blocks * 512 < 1024 * 1024


def _doctor_setup(
    tmp_path: Path, *, size: int = 4, sha256: str = "null"
) -> tuple[dict[str, str], Path]:
    lock_path = _write_lock(tmp_path, size=size, sha256=sha256)
    model_path = tmp_path / "models" / "checkpoints" / "tiny.safetensors"
    model_path.parent.mkdir(parents=True)
    model_path.write_bytes(b"tiny")
    workflows_dir = write_synthetic_workflows(tmp_path / "workflows")
    workflow_api = workflows_dir / "txt2img.api.json"
    workflow_api.write_text(
        (workflows_dir / f"{TXT2IMG_WORKFLOW}.api.json")
        .read_text()
        .replace(MODEL_FILENAME, "tiny.safetensors")
    )
    workflow_contract = workflow_api.with_name("txt2img.contract.yaml")
    workflow_contract.write_text(
        (workflows_dir / f"{TXT2IMG_WORKFLOW}.contract.yaml").read_text()
    )
    img2img_api = workflows_dir / "img2img.api.json"
    img2img_api.write_text(
        (workflows_dir / f"{IMG2IMG_WORKFLOW}.api.json")
        .read_text()
        .replace(MODEL_FILENAME, "tiny.safetensors")
    )
    (workflows_dir / "img2img.contract.yaml").write_text(
        (workflows_dir / f"{IMG2IMG_WORKFLOW}.contract.yaml").read_text()
    )
    presets_dir = tmp_path / "presets"
    presets_dir.mkdir()
    (presets_dir / f"{PRESET_NAME}.preset.yaml").write_text(
        "workflow: txt2img\nstyle_tags: []\nnegative_tags: []\n"
        "params:\n  steps: 25\n  cfg: 7.0\n  width: 1024\n  height: 1024\n"
    )
    (presets_dir / "deploy.yaml").write_text(
        f"enabled: [{PRESET_NAME}]\ndefault: {PRESET_NAME}\n"
    )
    os.environ.pop("WAIFU_DEPLOY_CONFIG", None)
    nvidia_smi = _write_command(
        tmp_path / "nvidia-smi",
        '#!/usr/bin/env bash\nprintf \'%s, %s\\n\' "${FAKE_GPU_NAME:-Test GPU}" "${FAKE_GPU_MEMORY:-8192}"\n',
    )
    docker = _write_command(
        tmp_path / "docker",
        "#!/usr/bin/env bash\n"
        'case "${1:-}" in\n'
        '  info) exit "${FAKE_DOCKER_INFO_STATUS:-0}" ;;\n'
        '  run) exit "${FAKE_DOCKER_GPU_STATUS:-0}" ;;\n'
        "  *) exit 2 ;;\n"
        "esac\n",
    )
    osrelease = tmp_path / "osrelease"
    osrelease.write_text("Linux test-kernel\n")
    env = os.environ.copy()
    env.update(
        {
            "WAIFU_MODELS_LOCK": str(lock_path),
            "WAIFU_MODELS_DIR": str(tmp_path / "models"),
            "WAIFU_PRESETS_DIR": str(presets_dir),
            "WAIFU_WORKFLOWS_DIR": str(workflows_dir),
            "DOCTOR_NVIDIA_SMI": str(nvidia_smi),
            "DOCTOR_DOCKER": str(docker),
            "DOCTOR_OSRELEASE_FILE": str(osrelease),
            "FAKE_GPU_MEMORY": "8192",
            "FAKE_DOCKER_GPU_STATUS": "0",
            "TMPDIR": str(tmp_path),
        }
    )
    return env, model_path


def _replace_doctor_checkpoint(env: dict[str, str], filename: str) -> None:
    workflow_api = Path(env["WAIFU_WORKFLOWS_DIR"]) / "txt2img.api.json"
    contents = workflow_api.read_text()
    workflow_api.write_text(contents.replace("tiny.safetensors", filename))


def _run_doctor(
    env: dict[str, str], *args: str, cwd: Path = ROOT
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(DOCTOR), *args],
        cwd=cwd,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )


def _write_enabled_lora_preset(preset_path: Path, *, include_lora: bool = True) -> None:
    contents = (
        "workflow: txt2img-example-model\n"
        "img2img_workflow: img2img-example-model\n"
        "style_tags: []\n"
        "negative_tags: []\n"
        "params:\n"
        "  steps: 28\n"
        "  cfg: 5.0\n"
        "  width: 832\n"
        "  height: 1216\n"
    )
    if include_lora:
        contents += (
            "loras:\n"
            "  - name: synthetic-style.safetensors\n"
            "    strength_model: 0.8\n"
            "    strength_clip: 0.7\n"
        )
    preset_path.write_text(contents)


def _write_enabled_lora_lock(
    lock_path: Path,
    *,
    lora_kind: str = "lora",
    lora_sha256: str | None = "computed",
    lora_download_url: str | None = None,
) -> None:
    if lora_sha256 == "computed":
        lora_sha256 = hashlib.sha256(b"lora").hexdigest()
    rows = [
        (
            "example-model.safetensors",
            "checkpoint",
            "null",
            "https://example.test/checkpoint",
            "https://downloads.example.test/checkpoint",
            "[txt2img-example-model, img2img-example-model]",
        ),
        (
            "synthetic-style.safetensors",
            lora_kind,
            lora_sha256 or "null",
            "https://example.test/lora",
            lora_download_url,
            "[txt2img-example-model, img2img-example-model]",
        ),
        (
            "unused-style.safetensors",
            "lora",
            "null",
            "https://example.test/unused-lora",
            None,
            "[]",
        ),
    ]
    lines = ["models:"]
    for filename, kind, sha256, source_url, download_url, required_by in rows:
        lines.extend(
            (
                f"  - filename: {filename}",
                f"    kind: {kind}",
                "    size: 4",
                f"    sha256: {sha256}",
                f"    source_url: {source_url}",
            )
        )
        if download_url is not None:
            lines.append(f"    download_url: {download_url}")
        lines.extend(
            (
                "    license: test",
                "    min_vram: 8192",
                "    tested_on: []",
                f"    required_by: {required_by}",
            )
        )
    lock_path.write_text("\n".join(lines) + "\n")


def _enabled_lora_setup(
    tmp_path: Path,
    *,
    include_lora: bool = True,
    lora_kind: str = "lora",
    lora_sha256: str | None = "computed",
    lora_download_url: str | None = None,
) -> tuple[dict[str, str], Path, Path, Path, Path]:
    presets_dir = tmp_path / "presets"
    presets_dir.mkdir()
    preset_path = presets_dir / "example-model.preset.yaml"
    _write_enabled_lora_preset(preset_path, include_lora=include_lora)
    deploy_path = tmp_path / "deploy.yaml"
    deploy_path.write_text("enabled: [example-model]\ndefault: example-model\n")
    lock_path = tmp_path / "models.lock.yaml"
    _write_enabled_lora_lock(
        lock_path,
        lora_kind=lora_kind,
        lora_sha256=lora_sha256,
        lora_download_url=lora_download_url,
    )
    models_dir = tmp_path / "models"
    checkpoints_dir = models_dir / "checkpoints"
    loras_dir = models_dir / "loras"
    checkpoints_dir.mkdir(parents=True)
    loras_dir.mkdir()

    nvidia_smi = _write_command(
        tmp_path / "nvidia-smi",
        '#!/usr/bin/env bash\nprintf \'%s, %s\\n\' "${FAKE_GPU_NAME:-Test GPU}" "${FAKE_GPU_MEMORY:-8192}"\n',
    )
    docker = _write_command(
        tmp_path / "docker",
        "#!/usr/bin/env bash\n"
        'case "${1:-}" in\n'
        '  info) exit "${FAKE_DOCKER_INFO_STATUS:-0}" ;;\n'
        '  run) exit "${FAKE_DOCKER_GPU_STATUS:-0}" ;;\n'
        "  *) exit 2 ;;\n"
        "esac\n",
    )
    osrelease = tmp_path / "osrelease"
    osrelease.write_text("Linux test-kernel\n")
    env = os.environ.copy()
    env.update(
        {
            "WAIFU_MODELS_LOCK": str(lock_path),
            "WAIFU_MODELS_DIR": str(models_dir),
            "WAIFU_PRESETS_DIR": str(presets_dir),
            "WAIFU_DEPLOY_CONFIG": str(deploy_path),
            "WAIFU_WORKFLOWS_DIR": str(
                write_synthetic_workflows(tmp_path / "workflows")
            ),
            "DOCTOR_UV": "uv",
            "DOCTOR_NVIDIA_SMI": str(nvidia_smi),
            "DOCTOR_DOCKER": str(docker),
            "DOCTOR_OSRELEASE_FILE": str(osrelease),
            "FAKE_GPU_MEMORY": "8192",
            "FAKE_DOCKER_GPU_STATUS": "0",
            "TMPDIR": str(tmp_path),
        }
    )
    return (
        env,
        checkpoints_dir / "example-model.safetensors",
        loras_dir / "synthetic-style.safetensors",
        preset_path,
        lock_path,
    )


def _write_user_layer_model(local_dir: Path, filename: str) -> None:
    local_dir.mkdir(parents=True, exist_ok=True)
    (local_dir / "models.lock.yaml").write_text(
        "models:\n"
        f"  - filename: {filename}\n"
        "    kind: checkpoint\n"
        "    size: 4\n"
        "    sha256: null\n"
        "    source_url: https://models.example.test/model\n"
        "    download_url: https://models.example.test/download/model\n"
        "    license: test\n"
        "    min_vram: 8192\n"
        "    tested_on: []\n"
        "    required_by: [user-txt2img]\n"
    )
    (local_dir / "models.lock.yaml").chmod(0o644)
    workflows = local_dir / "workflows"
    workflows.mkdir(exist_ok=True)
    source_workflows = write_synthetic_workflows(local_dir.parent / "source-workflows")
    api = (source_workflows / f"{TXT2IMG_WORKFLOW}.api.json").read_text()
    api = api.replace(MODEL_FILENAME, filename)
    (workflows / "user-txt2img.api.json").write_text(api)
    contract = (source_workflows / f"{TXT2IMG_WORKFLOW}.contract.yaml").read_text()
    (workflows / "user-txt2img.contract.yaml").write_text(contract)
    presets = local_dir / "presets"
    presets.mkdir(exist_ok=True)
    (presets / "user-model.preset.yaml").write_text(
        "workflow: user-txt2img\n"
        "style_tags: []\n"
        "negative_tags: []\n"
        "params:\n"
        "  steps: 4\n"
        "  cfg: 7.0\n"
        "  width: 512\n"
        "  height: 512\n"
    )
    (local_dir / "deploy.yaml").write_text(
        "enabled: [user-model]\ndefault: user-model\n"
    )
    (local_dir / "deploy.yaml").chmod(0o644)


def _run_script(
    script: Path, env: dict[str, str], *args: str
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(script), *args],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )


def test_scripts_use_the_repository_and_user_lock_layers(tmp_path: Path) -> None:
    repository_dir = tmp_path / "repository"
    repository_dir.mkdir()
    repository_lock = _write_lock_entries(
        repository_dir, [("base-example.safetensors", 4, 8192)]
    )
    repository_workflows = write_synthetic_workflows(repository_dir / "workflows")
    base_api = (repository_workflows / f"{TXT2IMG_WORKFLOW}.api.json").read_text()
    base_api = base_api.replace(MODEL_FILENAME, "base-example.safetensors")
    (repository_workflows / "txt2img.api.json").write_text(base_api)
    (repository_workflows / "txt2img.contract.yaml").write_text(
        (repository_workflows / f"{TXT2IMG_WORKFLOW}.contract.yaml").read_text()
    )
    local_dir = tmp_path / "local"
    _write_user_layer_model(local_dir, "user.safetensors")
    presets_dir = tmp_path / "presets"
    presets_dir.mkdir()
    (presets_dir / "base-example.preset.yaml").write_text(
        "workflow: txt2img\nstyle_tags: []\nnegative_tags: []\n"
        "params:\n  steps: 25\n  cfg: 7.0\n  width: 1024\n  height: 1024\n"
    )
    (presets_dir / "deploy.yaml").write_text(
        "enabled: [base-example]\ndefault: base-example\n"
    )
    env = os.environ.copy()
    env.update(
        {
            "WAIFU_LOCAL_DIR": str(local_dir),
            "WAIFU_MODELS_LOCK": str(repository_lock),
            "WAIFU_MODELS_DIR": str(tmp_path / "models"),
            "WAIFU_PRESETS_DIR": str(presets_dir),
            "WAIFU_WORKFLOWS_DIR": str(repository_workflows),
            "UV_OFFLINE": "1",
        }
    )
    env.pop("WAIFU_DEPLOY_CONFIG", None)
    fake_curl, curl_records = _write_recording_curl(tmp_path)
    env.update(
        {
            "FETCH_CURL": str(fake_curl),
            "FETCH_CURL_RECORD_DIR": str(curl_records),
        }
    )

    default_fetch = _run_script(FETCH_MODELS, env)
    assert default_fetch.returncode == 0, default_fetch.stdout + default_fetch.stderr
    assert (curl_records / "user.safetensors.argv").is_file()
    assert not (curl_records / "base-example.safetensors.argv").exists()

    all_fetch = _run_script(FETCH_MODELS, env, "--all")
    assert all_fetch.returncode == 0, all_fetch.stdout + all_fetch.stderr
    assert (curl_records / "base-example.safetensors.argv").is_file()

    doctor_dir = tmp_path / "doctor"
    doctor_dir.mkdir()
    doctor_env, _ = _doctor_setup(doctor_dir)
    doctor_local = tmp_path / "doctor-local"
    _write_user_layer_model(doctor_local, "doctor-user.safetensors")
    doctor_env.update(
        {
            "WAIFU_LOCAL_DIR": str(doctor_local),
            "WAIFU_MODELS_DIR": str(doctor_dir / "models"),
        }
    )
    (
        Path(doctor_env["WAIFU_MODELS_DIR"]) / "checkpoints" / "doctor-user.safetensors"
    ).write_bytes(b"tiny")
    doctor_result = _run_doctor(doctor_env)
    assert doctor_result.returncode == 0, doctor_result.stdout + doctor_result.stderr
    assert (
        "OK model:doctor-user.safetensors: user layer: size is 4 bytes"
        in doctor_result.stdout
    )


def test_doctor_checks_python_and_awk_effective_lock_row_counts(tmp_path: Path) -> None:
    env, _ = _doctor_setup(tmp_path)
    local_dir = tmp_path / "local"
    local_dir.mkdir()
    (local_dir / "models.lock.yaml").write_text(
        "models: [{filename: flow-style.safetensors, kind: checkpoint, size: 4, "
        "sha256: null, source_url: https://models.example.test/model, license: test, "
        "min_vram: 8192, tested_on: [], required_by: []}]\n"
    )
    env["WAIFU_LOCAL_DIR"] = str(local_dir)

    result = _run_doctor(env)

    assert result.returncode == 1
    assert (
        "FAIL models-lock-row-count: awk read 1 row(s), Python read 2" in result.stdout
    )


def test_doctor_warns_when_user_layer_files_are_not_world_readable(
    tmp_path: Path,
) -> None:
    env, _ = _doctor_setup(tmp_path)
    local_dir = tmp_path / "local"
    local_dir.mkdir()
    private_file = local_dir / "private.preset.yaml"
    private_file.write_text("private: true\n")
    private_file.chmod(0o600)
    env["WAIFU_LOCAL_DIR"] = str(local_dir)

    result = _run_doctor(env)

    assert result.returncode == 0, result.stdout + result.stderr
    assert (
        f"WARN user-layer-file:{private_file}: file is not world-readable"
        in result.stdout
    )
    assert f"chmod a+r '{private_file}'" in result.stdout


def test_doctor_uses_explicit_user_and_repository_deploy_precedence(
    tmp_path: Path,
) -> None:
    env, _ = _doctor_setup(tmp_path)
    local_dir = tmp_path / "local"
    _write_user_layer_model(local_dir, "user-model.safetensors")
    env["WAIFU_LOCAL_DIR"] = str(local_dir)
    (
        Path(env["WAIFU_MODELS_DIR"]) / "checkpoints" / "user-model.safetensors"
    ).write_bytes(b"tiny")

    user_result = _run_doctor(env)
    assert user_result.returncode == 0, user_result.stdout + user_result.stderr
    assert (
        "OK model:user-model.safetensors: user layer: size is 4 bytes"
        in user_result.stdout
    )
    assert "OK model:tiny.safetensors" not in user_result.stdout

    env["WAIFU_DEPLOY_CONFIG"] = str(Path(env["WAIFU_PRESETS_DIR"]) / "deploy.yaml")
    explicit_result = _run_doctor(env)
    assert explicit_result.returncode == 0, (
        explicit_result.stdout + explicit_result.stderr
    )
    assert "OK model:tiny.safetensors: size is 4 bytes" in explicit_result.stdout
    assert "OK model:user-model.safetensors" not in explicit_result.stdout

    env.pop("WAIFU_DEPLOY_CONFIG")
    (local_dir / "deploy.yaml").unlink()
    repository_result = _run_doctor(env)
    assert repository_result.returncode == 0, (
        repository_result.stdout + repository_result.stderr
    )
    assert "OK model:tiny.safetensors: size is 4 bytes" in repository_result.stdout


def test_effective_lock_default_empty_and_explicit_local_directory(
    tmp_path: Path,
) -> None:
    result = subprocess.run(
        [
            "bash",
            "-c",
            'source "$1"; unset WAIFU_LOCAL_DIR; waifu_setup_local_dir "$2"; printf "%s\\n" "$WAIFU_LOCAL_DIR"; WAIFU_LOCAL_DIR=; waifu_setup_local_dir "$2"; printf "off=%s\\n" "$WAIFU_LOCAL_DIR"; WAIFU_LOCAL_DIR=relative; waifu_setup_local_dir "$2"; printf "%s\\n" "$WAIFU_LOCAL_DIR"',
            "bash",
            str(MODEL_LOCK),
            str(tmp_path),
        ],
        cwd=ROOT,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout.splitlines() == [
        str(tmp_path / "local"),
        "off=",
        str(tmp_path / "relative"),
    ]


def test_effective_lock_rows_preserve_repository_then_user_order(
    tmp_path: Path,
) -> None:
    repository_dir = tmp_path / "repository"
    repository_dir.mkdir()
    repository_lock = _write_lock_entries(
        repository_dir, [("repo.safetensors", 4, 8192)]
    )
    local_dir = tmp_path / "local"
    local_dir.mkdir()
    _write_lock_entries(local_dir, [("user.safetensors", 4, 8192)])
    env = os.environ.copy()
    env.update(
        {"WAIFU_LOCAL_DIR": str(local_dir), "WAIFU_MODELS_LOCK": str(repository_lock)}
    )
    result = subprocess.run(
        [
            "bash",
            "-c",
            'source "$1"; waifu_setup_local_dir "$2"; waifu_effective_lock_rows "$2"; printf "%s\\n" "$WAIFU_EFFECTIVE_LOCK_ROWS"',
            "bash",
            str(MODEL_LOCK),
            str(ROOT),
        ],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )

    assert result.returncode == 0, result.stdout + result.stderr
    rows = [line.split("\t") for line in result.stdout.splitlines()]
    assert [row[0] for row in rows] == ["repo.safetensors", "user.safetensors"]
    assert [row[8] for row in rows] == ["repository", "user layer"]


def test_every_model_script_rejects_lock_collisions_and_unreadable_user_lock(
    tmp_path: Path,
) -> None:
    repository_dir = tmp_path / "repository"
    repository_dir.mkdir()
    repository_lock = _write_lock_entries(
        repository_dir, [("same.safetensors", 4, 8192)]
    )
    local_dir = tmp_path / "local"
    local_dir.mkdir()
    user_lock = _write_lock_entries(local_dir, [("same.safetensors", 4, 8192)])
    env = os.environ.copy()
    fake_curl = _write_command(tmp_path / "curl-not-called", "#!/bin/sh\nexit 99\n")
    env.update(
        {
            "WAIFU_LOCAL_DIR": str(local_dir),
            "WAIFU_MODELS_LOCK": str(repository_lock),
            "WAIFU_MODELS_DIR": str(tmp_path / "models"),
            "FETCH_CURL": str(fake_curl),
        }
    )
    doctor_dir = tmp_path / "doctor"
    doctor_dir.mkdir()
    doctor_env, _ = _doctor_setup(doctor_dir)
    doctor_env.update(env)
    for script, args, script_env in (
        (FETCH_MODELS, ("--all",), env),
        (DOCTOR, (), doctor_env),
    ):
        result = _run_script(script, script_env, *args)
        assert result.returncode == 1
        assert "repository " in result.stderr and "user layer " in result.stderr
        assert str(repository_lock) in result.stderr and str(user_lock) in result.stderr

    lock_add_dir = tmp_path / "lock-add"
    lock_add_dir.mkdir()
    lock_add_env, target, _source, _old = _lock_add_setup(lock_add_dir)
    lock_add_env["WAIFU_LOCAL_DIR"] = str(local_dir)
    lock_add_env["WAIFU_MODELS_LOCK"] = str(repository_lock)
    collision_file = tmp_path / "same.safetensors"
    collision_file.write_bytes(b"style")
    collision_result = _run_lock_add(
        lock_add_env, collision_file, *_lock_add_args(), cwd=tmp_path
    )
    assert collision_result.returncode == 1
    assert "repository " in collision_result.stderr
    assert "user layer " in collision_result.stderr

    lock_add_env["WAIFU_MODELS_LOCK"] = str(target)
    local_file = tmp_path / "local-file.safetensors"
    local_file.write_bytes(b"style")
    duplicate_file = tmp_path / "base.safetensors"
    duplicate_file.write_bytes(b"style")
    duplicate_result = _run_lock_add(
        lock_add_env, duplicate_file, *_lock_add_args(), cwd=tmp_path
    )
    assert duplicate_result.returncode == 1
    assert "already exists in the effective locks" in duplicate_result.stderr

    user_lock.chmod(0o000)
    try:
        for script, args, script_env in (
            (FETCH_MODELS, ("--all",), env),
            (DOCTOR, (), doctor_env),
        ):
            result = _run_script(script, script_env, *args)
            assert result.returncode == 1
            assert "cannot read user layer lock" in result.stderr
        unreadable_add = _run_lock_add(
            lock_add_env, local_file, *_lock_add_args(), cwd=tmp_path
        )
        assert unreadable_add.returncode == 1
        assert "cannot read user layer lock" in unreadable_add.stderr
    finally:
        user_lock.chmod(0o644)


def test_doctor_checkpoint_output_is_unchanged(tmp_path: Path) -> None:
    env, _ = _doctor_setup(tmp_path)

    result = _run_doctor(env)

    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout == (
        "OK gpu: Test GPU, 8192 MiB\n"
        "OK vram: 8192 MiB meets 8192 MiB nominal requirement (2% tolerance)\n"
        "OK docker: docker info works\n"
        "OK docker-gpu: Docker GPU runtime works\n"
        "INFO wsl2: no\n"
        "OK wsl-filesystem: repository filesystem is suitable\n"
        "OK model:tiny.safetensors: size is 4 bytes\n"
    )


@pytest.mark.parametrize(
    ("download_url", "model_bytes", "detail", "expected_fix"),
    [
        (
            None,
            None,
            "file is missing",
            ("put the file in models/loras/synthetic-style.safetensors"),
        ),
        (
            "https://downloads.example.test/lora",
            None,
            "file is missing",
            "run scripts/fetch-models.sh",
        ),
        (
            None,
            b"bad",
            "size mismatch",
            ("put the file in models/loras/synthetic-style.safetensors"),
        ),
        (
            "https://downloads.example.test/lora",
            b"bad",
            "size mismatch",
            "run scripts/fetch-models.sh",
        ),
    ],
)
def test_doctor_checks_lora_under_kind_directory_and_uses_the_right_fix(
    tmp_path: Path,
    download_url: str | None,
    model_bytes: bytes | None,
    detail: str,
    expected_fix: str,
) -> None:
    env, checkpoint_file, lora_file, _preset, _lock = _enabled_lora_setup(
        tmp_path, lora_download_url=download_url
    )
    checkpoint_file.write_bytes(b"ckpt")
    if model_bytes is not None:
        lora_file.write_bytes(model_bytes)

    result = _run_doctor(env)

    assert result.returncode != 0
    assert f"FAIL model:synthetic-style.safetensors: {detail}" in result.stdout
    assert f"fix: {expected_fix}" in result.stdout


def test_doctor_reports_null_lora_checksum_as_unverified(tmp_path: Path) -> None:
    env, checkpoint_file, lora_file, _preset, lock_path = _enabled_lora_setup(tmp_path)
    checkpoint_file.write_bytes(b"ckpt")
    lora_file.write_bytes(b"lora")
    lock_contents = lock_path.read_text()
    lock_path.write_text(
        lock_contents.replace(hashlib.sha256(b"lora").hexdigest(), "null")
    )

    result = _run_doctor(env, "--deep")

    assert result.returncode == 0, result.stdout + result.stderr
    assert (
        "WARN model-sha256:synthetic-style.safetensors: unverified (sha256 is null)"
    ) in result.stdout
    assert "OK model-sha256:synthetic-style.safetensors" not in result.stdout


def test_doctor_fails_for_an_enabled_unsupported_kind(tmp_path: Path) -> None:
    env, checkpoint_file, _lora_file, _preset, _lock = _enabled_lora_setup(
        tmp_path, lora_kind="vae"
    )
    checkpoint_file.write_bytes(b"ckpt")
    (
        Path(env["WAIFU_MODELS_DIR"]) / "checkpoints" / "synthetic-style.safetensors"
    ).write_bytes(b"lora")
    fake_uv = _write_required_models_uv_stub(tmp_path)
    env["DOCTOR_UV"] = str(fake_uv)
    env["FAKE_REQUIRED_MODELS"] = "synthetic-style.safetensors"

    result = _run_doctor(env)

    assert result.returncode != 0
    assert (
        "FAIL models-lock: synthetic-style.safetensors has unsupported kind 'vae'; "
        "fix: check models.lock.yaml"
    ) in result.stdout


def test_doctor_fails_with_a_named_fix_when_the_gpu_is_missing(
    tmp_path: Path,
) -> None:
    env, _ = _doctor_setup(tmp_path)
    env["DOCTOR_NVIDIA_SMI"] = str(tmp_path / "missing-nvidia-smi")

    result = _run_doctor(env)

    assert result.returncode != 0
    assert "FAIL gpu:" in result.stdout
    assert "fix: install the NVIDIA driver" in result.stdout


def test_doctor_accepts_vram_within_tolerance(tmp_path: Path) -> None:
    env, _ = _doctor_setup(tmp_path)
    lock_orders = (
        [("large.safetensors", 4, 8192), ("small.safetensors", 4, 4096)],
        [("small.safetensors", 4, 4096), ("large.safetensors", 4, 8192)],
    )
    for entries in lock_orders:
        lock_path = _write_lock_entries(tmp_path, entries, include_tiny_checkpoint=True)
        env["WAIFU_MODELS_LOCK"] = str(lock_path)

        # ceil(98% of 8192 MiB) is 8029 MiB.
        env["FAKE_GPU_MEMORY"] = "8029"
        at_boundary = _run_doctor(env)
        assert at_boundary.returncode == 0
        assert "OK vram: 8029 MiB meets 8192 MiB" in at_boundary.stdout

        env["FAKE_GPU_MEMORY"] = "8028"
        below_boundary = _run_doctor(env)
        assert below_boundary.returncode != 0
        assert "FAIL vram: 8028 MiB" in below_boundary.stdout

    multi_gpu = _write_command(
        tmp_path / "nvidia-smi-multi",
        "#!/usr/bin/env bash\nprintf '%s\\n' \"$FAKE_GPU_ROWS\"\n",
    )
    env["DOCTOR_NVIDIA_SMI"] = str(multi_gpu)
    gpu_row_orders = (
        "Small GPU, 4096\nLarge GPU, 8188",
        "Large GPU, 8188\nSmall GPU, 4096",
    )
    for rows in gpu_row_orders:
        env["FAKE_GPU_ROWS"] = rows
        largest_gpu = _run_doctor(env)
        assert largest_gpu.returncode == 0
        assert "OK gpu: Large GPU, 8188 MiB" in largest_gpu.stdout
        assert "OK vram: 8188 MiB meets 8192 MiB" in largest_gpu.stdout


def test_doctor_warns_but_passes_without_docker_gpu_runtime(
    tmp_path: Path,
) -> None:
    env, _ = _doctor_setup(tmp_path)
    env["FAKE_DOCKER_GPU_STATUS"] = "1"

    result = _run_doctor(env)

    assert result.returncode == 0
    assert "WARN docker-gpu:" in result.stdout
    assert "nvidia-container-toolkit" in result.stdout
    assert "run ComfyUI natively (see README)" in result.stdout

    env["FAKE_DOCKER_INFO_STATUS"] = "1"
    broken_docker = _run_doctor(env)
    assert broken_docker.returncode != 0
    assert "FAIL docker: docker info failed" in broken_docker.stdout
    assert "SKIP docker-gpu: docker unavailable" in broken_docker.stdout
    assert "nvidia-container-toolkit" not in broken_docker.stdout

    env["DOCTOR_DOCKER"] = str(tmp_path / "missing-docker")
    missing_docker = _run_doctor(env)
    assert missing_docker.returncode != 0
    assert "FAIL docker: docker is not available" in missing_docker.stdout
    assert "SKIP docker-gpu: docker unavailable" in missing_docker.stdout
    assert "nvidia-container-toolkit" not in missing_docker.stdout


@pytest.mark.parametrize(
    ("model_state", "expected_detail"),
    (("missing", "file is missing"), ("wrong-size", "size mismatch")),
)
def test_doctor_reports_missing_or_wrong_size_models(
    tmp_path: Path, model_state: str, expected_detail: str
) -> None:
    env, model_path = _doctor_setup(tmp_path)
    if model_state == "missing":
        model_path.unlink()
    else:
        model_path.write_bytes(b"bad")

    result = _run_doctor(env)

    assert result.returncode != 0
    assert "FAIL model:tiny.safetensors:" in result.stdout
    assert expected_detail in result.stdout
    assert "fix: run scripts/fetch-models.sh" in result.stdout


def test_doctor_checks_only_enabled_preset_models(tmp_path: Path) -> None:
    env, _ = _doctor_setup(tmp_path)
    lock_path = _write_lock_entries(
        tmp_path,
        [("tiny.safetensors", 4, 8192), ("unused.safetensors", 8, 4096)],
    )
    env["WAIFU_MODELS_LOCK"] = str(lock_path)
    (tmp_path / "models" / "checkpoints" / "unused.safetensors").unlink()

    result = _run_doctor(env)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "OK model:tiny.safetensors: size is 4 bytes" in result.stdout
    assert "unused.safetensors" not in result.stdout


def test_doctor_ignores_an_unused_lora_lock_row(tmp_path: Path) -> None:
    env, _ = _doctor_setup(tmp_path)
    lock_path = _write_kind_lock_entries(
        tmp_path,
        [
            ("tiny.safetensors", "checkpoint", 4, None),
            ("unused-lora.safetensors", "lora", 4, None),
        ],
    )
    env["WAIFU_MODELS_LOCK"] = str(lock_path)

    result = _run_doctor(env)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "OK model:tiny.safetensors: size is 4 bytes" in result.stdout
    assert "unused-lora.safetensors" not in result.stdout


def test_doctor_fails_with_named_fix_when_deploy_config_is_unreadable(
    tmp_path: Path,
) -> None:
    env, _ = _doctor_setup(tmp_path)
    env["WAIFU_DEPLOY_CONFIG"] = str(tmp_path / "missing-deploy.yaml")

    result = _run_doctor(env)

    assert result.returncode != 0
    assert "FAIL presets: cannot read" in result.stdout
    assert "fix: set WAIFU_DEPLOY_CONFIG" in result.stdout


def test_doctor_reports_joined_enabled_preset_error(tmp_path: Path) -> None:
    env, _ = _doctor_setup(tmp_path)
    env["DOCTOR_UV"] = str(_write_required_models_uv_stub(tmp_path))
    env["FAKE_UV_ERROR"] = (
        "cannot load enabled presets: invalid deploy config\nsecond detail line"
    )

    result = _run_doctor(env)

    assert result.returncode != 0
    assert (
        "FAIL presets: cannot load enabled presets: invalid deploy config; "
        "second detail line"
    ) in result.stdout


def test_doctor_reports_missing_uv_with_an_environment_fix(tmp_path: Path) -> None:
    env, _ = _doctor_setup(tmp_path)
    tool_path = tmp_path / "path-without-uv"
    tool_path.mkdir()
    for command in ("bash", "awk", "wc", "sha256sum"):
        resolved = shutil.which(command)
        assert resolved is not None
        (tool_path / command).symlink_to(resolved)
    env["PATH"] = str(tool_path)

    result = _run_doctor(env)

    assert result.returncode != 0
    assert "FAIL uv: uv is not available" in result.stdout
    assert "fix: install uv and run uv sync --project apps/api" in result.stdout
    assert "fix: set WAIFU_DEPLOY_CONFIG" not in result.stdout


def test_doctor_reports_unsynced_api_environment_with_sync_fix(
    tmp_path: Path,
) -> None:
    env, _ = _doctor_setup(tmp_path)
    fake_uv = _write_command(tmp_path / "uv-fails", "#!/usr/bin/env bash\nexit 1\n")
    env["DOCTOR_UV"] = str(fake_uv)

    result = _run_doctor(env)

    assert result.returncode != 0
    assert "FAIL uv: api environment is not synced" in result.stdout
    assert "fix: run uv sync --project apps/api" in result.stdout
    assert "fix: set WAIFU_DEPLOY_CONFIG" not in result.stdout


def test_doctor_and_api_loader_agree_on_enabled_models_for_override_config(
    tmp_path: Path,
) -> None:
    env, _ = _doctor_setup(tmp_path)
    workflows_dir = Path(env["WAIFU_WORKFLOWS_DIR"])
    (workflows_dir / "alternate.api.json").write_text(
        (workflows_dir / "txt2img.api.json")
        .read_text()
        .replace("tiny.safetensors", "alternate.safetensors")
    )
    (workflows_dir / "alternate.contract.yaml").write_text(
        (workflows_dir / "txt2img.contract.yaml").read_text()
    )
    (Path(env["WAIFU_PRESETS_DIR"]) / "alternate.preset.yaml").write_text(
        "workflow: alternate\nstyle_tags: []\nnegative_tags: []\n"
        "params:\n  steps: 25\n  cfg: 7.0\n  width: 1024\n  height: 1024\n"
    )
    override = tmp_path / "deploy-override.yaml"
    override.write_text("enabled: [alternate]\ndefault: alternate\n")
    lock_path = _write_lock_entries(
        tmp_path,
        [("tiny.safetensors", 4, 8192), ("alternate.safetensors", 8, 4096)],
    )
    env["WAIFU_DEPLOY_CONFIG"] = str(override)
    env["WAIFU_MODELS_LOCK"] = str(lock_path)

    api_models = subprocess.run(
        [
            "uv",
            "run",
            "--project",
            str(ROOT / "apps" / "api"),
            "--no-sync",
            "python",
            "-c",
            (
                "from waifu_api.presets import load_presets; "
                "print('\\n'.join(preset.model for preset in load_presets().enabled.values()))"
            ),
        ],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    doctor_result = _run_doctor(env)

    assert api_models.returncode == 0, api_models.stdout + api_models.stderr
    assert doctor_result.returncode == 0, doctor_result.stdout + doctor_result.stderr
    expected_models = set(api_models.stdout.splitlines())
    doctor_models = {
        line.split("model:", 1)[1].split(":", 1)[0]
        for line in doctor_result.stdout.splitlines()
        if line.startswith("OK model:")
    }
    assert expected_models == doctor_models == {"alternate.safetensors"}


def test_doctor_deep_treats_null_sha_as_unverified(tmp_path: Path) -> None:
    env, _ = _doctor_setup(tmp_path, sha256="null")

    result = _run_doctor(env, "--deep")

    assert result.returncode == 0
    assert "WARN model-sha256:tiny.safetensors: unverified" in result.stdout
    assert "OK model-sha256:tiny.safetensors" not in result.stdout


def test_fetch_models_rejects_a_checksum_mismatch(tmp_path: Path) -> None:
    lock_path = _write_lock(tmp_path, size=3, sha256="0" * 64)
    fake_curl = _write_command(
        tmp_path / "curl",
        "#!/usr/bin/env bash\n"
        "output=''\n"
        "while (($#)); do\n"
        '  if [[ "$1" == -o ]]; then output=$2; shift 2; else shift; fi\n'
        "done\n"
        'printf bad > "$output"\n',
    )
    model_dir = tmp_path / "downloaded"
    env = os.environ.copy()
    env.update(
        {
            "WAIFU_MODELS_LOCK": str(lock_path),
            "WAIFU_MODELS_DIR": str(model_dir),
            "FETCH_CURL": str(fake_curl),
        }
    )

    result = subprocess.run(
        ["bash", str(FETCH_MODELS), "--all"],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )

    assert result.returncode != 0
    assert "sha256 mismatch" in result.stderr
    assert not (model_dir / "checkpoints" / "tiny.safetensors").exists()


@pytest.mark.parametrize("http_status", ["401", "403"])
def test_fetch_models_names_host_and_auth_requirement_on_401_or_403(
    tmp_path: Path, http_status: str
) -> None:
    lock_path = _write_lock(
        tmp_path,
        download_url="https://models.example.test/model",
    )
    fake_curl = _write_command(
        tmp_path / "curl-auth-failure",
        """#!/usr/bin/env bash
printf '%s' "$FETCH_FAKE_HTTP_STATUS"
exit 22
""",
    )
    env = os.environ.copy()
    env.update(
        {
            "WAIFU_MODELS_LOCK": str(lock_path),
            "WAIFU_MODELS_DIR": str(tmp_path / "downloaded"),
            "FETCH_CURL": str(fake_curl),
            "FETCH_FAKE_HTTP_STATUS": http_status,
        }
    )
    result = subprocess.run(
        ["bash", str(FETCH_MODELS), "--all"],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )

    assert result.returncode != 0
    assert "models.example.test" in result.stderr
    assert "needs a login" in result.stderr
    assert "add download_auth: token to the lock row" in result.stderr
    assert "set WAIFU_MODELS_DOWNLOAD_TOKEN" in result.stderr
    assert "check the network" not in result.stderr


@pytest.mark.parametrize("http_status", ["401", "403"])
def test_fetch_models_reports_rejected_declared_token(
    tmp_path: Path, http_status: str
) -> None:
    lock_path = _write_fetch_auth_lock(
        tmp_path,
        [("needs-token.safetensors", "https://models.example.test/model", "token")],
    )
    token = "test-download-token"

    result, records = _run_fetch_with_recording_curl(
        tmp_path, lock_path, download_token=token, http_status=http_status
    )

    assert result.returncode == 1
    assert (
        "needs-token.safetensors: token rejected by models.example.test; "
        "fix: check WAIFU_MODELS_DOWNLOAD_TOKEN"
    ) in result.stderr
    assert "add download_auth: token" not in result.stderr
    _assert_secret_absent(token, result.stdout + result.stderr, "output")
    argv = (records / "needs-token.safetensors.argv").read_bytes().split(b"\0")
    _assert_curl_protocol_pins(argv, authenticated=True)
    _assert_token_header_stdin(
        (records / "needs-token.safetensors.stdin").read_text(), token
    )


def test_fetch_models_sends_declared_token_on_stdin_not_argv(
    tmp_path: Path,
) -> None:
    lock_path = _write_lock(
        tmp_path,
        download_url="https://gated.example.test/api/download/models/290640?fileId=228616",
        download_auth="token",
    )
    token_args = tmp_path / "token-args.bin"
    token_stdin = tmp_path / "token-stdin.txt"
    fake_curl = _write_command(
        tmp_path / "curl-token",
        """#!/usr/bin/env bash
set -euo pipefail
args=("$@")
output=''
while (($#)); do
  case "$1" in
    -o) output=$2; shift 2 ;;
    --write-out) shift 2 ;;
    *) shift ;;
  esac
done
printf '%s\\0' "${args[@]}" > "$FETCH_TOKEN_ARGS"
cat > "$FETCH_TOKEN_STDIN"
printf tiny > "$output"
printf 200
""",
    )
    env = os.environ.copy()
    env.update(
        {
            "WAIFU_MODELS_LOCK": str(lock_path),
            "WAIFU_MODELS_DIR": str(tmp_path / "downloaded"),
            "FETCH_CURL": str(fake_curl),
            "FETCH_TOKEN_ARGS": str(token_args),
            "FETCH_TOKEN_STDIN": str(token_stdin),
            "WAIFU_MODELS_DOWNLOAD_TOKEN": "test-download-token",
        }
    )
    result = subprocess.run(
        ["bash", str(FETCH_MODELS), "--all"],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )

    assert result.returncode == 0, "fetch failed"
    recorded_args = token_args.read_bytes()
    _assert_secret_absent("test-download-token", recorded_args, "curl argv")
    _assert_secret_absent(
        "test-download-token", result.stdout + result.stderr, "output"
    )
    _assert_token_header_stdin(token_stdin.read_text(), "test-download-token")
    if b"-K\0-\0" not in recorded_args:
        pytest.fail("curl was not given its config on standard input")
    _assert_curl_protocol_pins(recorded_args.split(b"\0"), authenticated=True)
    if b"-H" in recorded_args:
        pytest.fail("curl argv contained an Authorization header")
    if "--location-trusted" in recorded_args.decode():
        pytest.fail("curl used --location-trusted")


def test_fetch_models_ignores_token_for_undeclared_row(tmp_path: Path) -> None:
    token = "test-download-token"
    lock_path = _write_fetch_auth_lock(
        tmp_path,
        [("plain.safetensors", "https://cards.example.test/plain/model", None)],
    )

    result, records = _run_fetch_with_recording_curl(
        tmp_path, lock_path, download_token=token
    )

    assert result.returncode == 0, "fetch failed"
    args = (records / "plain.safetensors.argv").read_bytes()
    _assert_secret_absent(token, args, "curl argv")
    _assert_secret_absent(token, result.stdout + result.stderr, "output")
    if b"-H" in args or b"-K" in args:
        pytest.fail("undeclared row received an Authorization config")
    _assert_curl_protocol_pins(args.split(b"\0"), authenticated=False)
    if (records / "plain.safetensors.stdin").read_bytes() != b"":
        pytest.fail("undeclared row received non-empty curl stdin")


def test_fetch_models_missing_declared_token_fails_row_and_continues(
    tmp_path: Path,
) -> None:
    lock_path = _write_fetch_auth_lock(
        tmp_path,
        [
            ("needs-token.safetensors", "https://models.example.test/model", "token"),
            ("plain.safetensors", "https://cards.example.test/plain/model", None),
        ],
    )

    result, records = _run_fetch_with_recording_curl(tmp_path, lock_path)

    assert result.returncode == 1
    assert (
        "needs-token.safetensors: needs WAIFU_MODELS_DOWNLOAD_TOKEN "
        "for models.example.test (download_auth: token)"
    ) in result.stderr
    assert "1 model(s) failed" in result.stderr
    assert (records / "plain.safetensors.argv").exists()
    assert not (records / "needs-token.safetensors.argv").exists()


def test_fetch_models_scopes_token_to_declared_row_in_mixed_lock(
    tmp_path: Path,
) -> None:
    token = "test-download-token"
    lock_path = _write_fetch_auth_lock(
        tmp_path,
        [
            (
                "needs-token.safetensors",
                "https://models.example.test:443/model",
                "token",
            ),
            (
                "other-token.safetensors",
                "https://MODELS.EXAMPLE.TEST:8443/model",
                "token",
            ),
            ("plain.safetensors", "https://cards.example.test/plain/model", None),
        ],
    )

    result, records = _run_fetch_with_recording_curl(
        tmp_path, lock_path, download_token=token
    )

    assert result.returncode == 0, "fetch failed"
    _assert_secret_absent(token, result.stdout + result.stderr, "output")
    for filename in (
        "needs-token.safetensors",
        "other-token.safetensors",
        "plain.safetensors",
    ):
        args = (records / f"{filename}.argv").read_bytes()
        _assert_secret_absent(token, args, "curl argv")
        if b"-H" in args:
            pytest.fail("curl argv contained an Authorization header")
        _assert_curl_protocol_pins(
            args.split(b"\0"), authenticated=filename != "plain.safetensors"
        )
    for filename in ("needs-token.safetensors", "other-token.safetensors"):
        if (
            f"Authorization: Bearer {token}".encode()
            not in (records / f"{filename}.stdin").read_bytes()
        ):
            pytest.fail(
                f"declared row {filename} did not receive an Authorization config"
            )
    if (records / "plain.safetensors.stdin").read_bytes() != b"":
        pytest.fail("undeclared row received non-empty curl stdin")


def test_fetch_models_rejects_token_rows_for_multiple_hosts(tmp_path: Path) -> None:
    lock_path = _write_fetch_auth_lock(
        tmp_path,
        [
            (
                "synthetic-alpha.safetensors",
                "https://alpha.example.test/model",
                "token",
            ),
            (
                "synthetic-beta.safetensors",
                "https://beta.example.test:8443/model",
                "token",
            ),
            (
                "synthetic-public.safetensors",
                "https://public.example.test/model",
                None,
            ),
        ],
    )

    result, records = _run_fetch_with_recording_curl(
        tmp_path, lock_path, download_token="synthetic-download-token"
    )

    assert result.returncode == 1
    assert "FAIL models-lock:" in result.stderr
    assert "synthetic-alpha.safetensors (alpha.example.test)" in result.stderr
    assert "synthetic-beta.safetensors (beta.example.test)" in result.stderr
    assert "synthetic-public.safetensors" not in result.stderr
    assert not records.exists()


def test_fetch_default_checks_only_selected_token_hosts(tmp_path: Path) -> None:
    lock_path = _write_fetch_auth_lock(
        tmp_path,
        [
            (
                "synthetic-enabled.safetensors",
                "https://alpha.example.test/model",
                "token",
            ),
            (
                "synthetic-unused.safetensors",
                "https://beta.example.test/model",
                "token",
            ),
        ],
    )
    presets_dir = tmp_path / "presets"
    presets_dir.mkdir()
    (presets_dir / "synthetic.preset.yaml").write_text(
        "workflow: synthetic-workflow\nstyle_tags: []\nnegative_tags: []\n"
    )
    deploy_path = tmp_path / "deploy.yaml"
    deploy_path.write_text("enabled: [synthetic]\ndefault: synthetic\n")
    fake_curl, records = _write_recording_curl(tmp_path)
    fake_uv = _write_required_models_uv_stub(tmp_path)
    env = os.environ.copy()
    env.update(
        {
            "WAIFU_MODELS_LOCK": str(lock_path),
            "WAIFU_MODELS_DIR": str(tmp_path / "downloaded"),
            "WAIFU_PRESETS_DIR": str(presets_dir),
            "WAIFU_DEPLOY_CONFIG": str(deploy_path),
            "WAIFU_MODELS_DOWNLOAD_TOKEN": "synthetic-download-token",
            "DOCTOR_UV": str(fake_uv),
            "FAKE_REQUIRED_MODELS": "synthetic-enabled.safetensors",
            "FETCH_CURL": str(fake_curl),
            "FETCH_CURL_RECORD_DIR": str(records),
        }
    )
    result = subprocess.run(
        ["bash", str(FETCH_MODELS)],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )

    assert result.returncode == 0, result.stdout + result.stderr
    assert (records / "synthetic-enabled.safetensors.argv").exists()
    assert not (records / "synthetic-unused.safetensors.argv").exists()


def test_doctor_fails_when_token_rows_target_multiple_hosts(tmp_path: Path) -> None:
    env, _model_path = _doctor_setup(tmp_path)
    lock_path = _write_fetch_auth_lock(
        tmp_path,
        [
            (
                "synthetic-alpha.safetensors",
                "https://alpha.example.test/model",
                "token",
            ),
            (
                "synthetic-beta.safetensors",
                "https://beta.example.test/model",
                "token",
            ),
        ],
    )
    env["WAIFU_MODELS_LOCK"] = str(lock_path)

    result = _run_doctor(env)

    assert result.returncode == 1
    assert "FAIL models-lock-token-hosts:" in result.stdout
    assert "synthetic-alpha.safetensors (alpha.example.test)" in result.stdout
    assert "synthetic-beta.safetensors (beta.example.test)" in result.stdout


@pytest.mark.parametrize(
    "bad_token",
    ['bad"quote', "bad\\slash", "bad\nline", "bad\ttab"],
    ids=["quote", "backslash", "newline", "control"],
)
def test_fetch_models_rejects_unsafe_token_without_echoing_it(
    tmp_path: Path, bad_token: str
) -> None:
    lock_path = _write_fetch_auth_lock(
        tmp_path,
        [("needs-token.safetensors", "https://models.example.test/model", "token")],
    )

    result, records = _run_fetch_with_recording_curl(
        tmp_path, lock_path, download_token=bad_token
    )

    assert result.returncode == 1
    if (
        "WAIFU_MODELS_DOWNLOAD_TOKEN contains unsupported characters"
        not in result.stderr
    ):
        pytest.fail("unsafe-token failure reason was missing")
    _assert_secret_absent(bad_token, result.stdout + result.stderr, "output")
    assert not records.exists()


def test_fetch_models_rejects_unsupported_download_auth_before_curl(
    tmp_path: Path,
) -> None:
    lock_path = _write_fetch_auth_lock(
        tmp_path,
        [("bad-auth.safetensors", "https://files.example.test/model", "header")],
    )

    result, records = _run_fetch_with_recording_curl(tmp_path, lock_path)

    assert result.returncode == 1
    assert (
        "bad-auth.safetensors: unsupported download_auth 'header'; "
        "fix: check models.lock.yaml"
    ) in result.stderr
    assert not records.exists()


def test_fetch_models_rejects_http_url_for_declared_auth_before_curl(
    tmp_path: Path,
) -> None:
    lock_path = _write_fetch_auth_lock(
        tmp_path,
        [("plain-http.safetensors", "http://gated.example.test/model", "token")],
    )

    result, records = _run_fetch_with_recording_curl(
        tmp_path, lock_path, download_token="test-download-token"
    )

    assert result.returncode == 1
    assert (
        "plain-http.safetensors: download_auth: token requires an "
        "https:// download_url with a host"
    ) in result.stderr
    assert not records.exists()


def test_model_scripts_ignore_uv_stderr_when_reading_enabled_models(
    tmp_path: Path,
) -> None:
    env, _ = _doctor_setup(tmp_path)
    lock_path = _write_kind_lock_entries(
        tmp_path,
        [
            (
                "tiny.safetensors",
                "checkpoint",
                4,
                "https://files.example.test/tiny.safetensors",
            ),
            (
                "unused.safetensors",
                "checkpoint",
                4,
                "https://files.example.test/unused.safetensors",
            ),
        ],
    )
    fake_uv = _write_required_models_uv_stub(tmp_path)
    env.update(
        {
            "WAIFU_MODELS_LOCK": str(lock_path),
            "DOCTOR_UV": str(fake_uv),
            "FAKE_REQUIRED_MODELS": "tiny.safetensors",
            "FAKE_UV_WARNING": "warning: active virtualenv is ignored",
        }
    )
    fake_curl = _write_command(
        tmp_path / "curl-noisy-uv",
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        "output=''\n"
        "while (($#)); do\n"
        '  if [[ "$1" == "-o" ]]; then output=$2; shift 2; else shift; fi\n'
        "done\n"
        'printf tiny > "$output"\nprintf 200\n',
    )
    env["FETCH_CURL"] = str(fake_curl)

    fetched = _run_script(FETCH_MODELS, env)

    assert fetched.returncode == 0, fetched.stdout + fetched.stderr
    assert "active virtualenv is ignored" not in fetched.stdout + fetched.stderr
    assert "Skipping unused.safetensors: no enabled preset needs it" in fetched.stdout


def test_model_scripts_include_uv_stderr_when_preset_loading_fails(
    tmp_path: Path,
) -> None:
    env, _ = _doctor_setup(tmp_path)
    fake_uv = _write_required_models_uv_stub(tmp_path)
    fetch_calls = tmp_path / "fetch-module-failure.txt"
    fake_curl = _write_command(
        tmp_path / "curl-module-failure",
        '#!/usr/bin/env bash\nprintf called >> "$FETCH_CALLS"\n',
    )
    env.update(
        {
            "DOCTOR_UV": str(fake_uv),
            "FAKE_UV_ERROR": "simulated preset loader stderr",
            "FETCH_CURL": str(fake_curl),
            "FETCH_CALLS": str(fetch_calls),
        }
    )

    result = _run_script(FETCH_MODELS, env)

    assert result.returncode == 1
    assert (
        "FAIL enabled-models: simulated preset loader stderr; "
        "use --all to process the whole lock"
    ) in result.stderr
    assert not fetch_calls.exists()


def test_model_scripts_skip_unsupported_unenabled_rows_but_all_reports_them(
    tmp_path: Path,
) -> None:
    env, _ = _doctor_setup(tmp_path)
    lock_path = _write_kind_lock_entries(
        tmp_path,
        [
            (
                "tiny.safetensors",
                "checkpoint",
                4,
                "https://files.example.test/tiny.safetensors",
            ),
            ("unused.vae", "vae", 4, None),
        ],
    )
    env["WAIFU_MODELS_LOCK"] = str(lock_path)
    fake_uv = _write_required_models_uv_stub(tmp_path)
    env.update(
        {
            "DOCTOR_UV": str(fake_uv),
            "FAKE_REQUIRED_MODELS": "tiny.safetensors",
        }
    )
    fake_curl = _write_command(
        tmp_path / "curl-unsupported-row",
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        "output=''\n"
        "while (($#)); do\n"
        '  if [[ "$1" == "-o" ]]; then output=$2; shift 2; else shift; fi\n'
        "done\n"
        'printf tiny > "$output"\nprintf 200\n',
    )
    env["FETCH_CURL"] = str(fake_curl)

    selected = _run_script(FETCH_MODELS, env)
    assert selected.returncode == 0, selected.stdout + selected.stderr
    assert "Skipping unused.vae: no enabled preset needs it" in selected.stdout

    all_models = _run_script(FETCH_MODELS, env, "--all")
    assert all_models.returncode == 1
    assert "unused.vae has unsupported kind 'vae'" in all_models.stderr


def test_doctor_reports_no_models_without_failing(tmp_path: Path) -> None:
    env, model_path = _doctor_setup(tmp_path)
    model_path.unlink()
    (Path(env["WAIFU_PRESETS_DIR"]) / "deploy.yaml").write_text("enabled: []\n")

    result = _run_doctor(env)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "INFO models: none deployed (see docs/adding-models.md)\n" in result.stdout
    assert "FAIL model:" not in result.stdout
    assert "FAIL vram:" not in result.stdout


def test_real_smoke_refuses_empty_presets_before_posting(tmp_path: Path) -> None:
    requests: list[str] = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            requests.append(f"GET {self.path}")
            payload = b'{"status":"ok"}' if self.path == "/health" else b"[]"
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def do_POST(self) -> None:
            requests.append(f"POST {self.path}")
            self.send_response(201)
            self.end_headers()

        def log_message(self, _format: str, *_args: object) -> None:
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    env = os.environ.copy()
    env["UV_OFFLINE"] = "1"
    try:
        result = subprocess.run(
            [
                "bash",
                str(SMOKE_TEST),
                "--api-url",
                f"http://127.0.0.1:{server.server_port}",
            ],
            cwd=ROOT,
            env=env,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
    finally:
        server.shutdown()
        thread.join(timeout=5)
        server.server_close()

    assert result.returncode == 1
    assert result.stderr.splitlines() == ["FAIL: no model is deployed"]
    assert requests == ["GET /health", "GET /presets"]


def test_fetch_models_routes_checkpoints_and_loras_to_kind_directories(
    tmp_path: Path,
) -> None:
    lock_path = _write_kind_lock_entries(
        tmp_path,
        [
            (
                "custom-lora.safetensors",
                "lora",
                4,
                "https://downloads.example.test/custom-lora",
            ),
            (
                "tiny.safetensors",
                "checkpoint",
                4,
                "https://downloads.example.test/tiny",
            ),
        ],
    )
    model_dir = tmp_path / "downloaded"
    url_log = tmp_path / "fetch-urls.txt"
    fake_curl = _write_command(
        tmp_path / "curl-mixed-lock",
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        "output=''\n"
        "url=''\n"
        "while (($#)); do\n"
        '  case "$1" in\n'
        "    -o) output=$2; shift 2 ;;\n"
        "    -*) shift ;;\n"
        "    *) url=$1; shift ;;\n"
        "  esac\n"
        "done\n"
        'printf \'%s\\n\' "$url" >> "$FETCH_URL_LOG"\n'
        'case "$url" in *custom-lora*) printf lora > "$output" ;; *) printf tiny > "$output" ;; esac\n'
        "printf 200\n",
    )
    env = os.environ.copy()
    env.update(
        {
            "WAIFU_MODELS_LOCK": str(lock_path),
            "WAIFU_MODELS_DIR": str(model_dir),
            "FETCH_CURL": str(fake_curl),
            "FETCH_URL_LOG": str(url_log),
        }
    )

    result = subprocess.run(
        ["bash", str(FETCH_MODELS), "--all"],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )

    assert result.returncode == 0, result.stdout + result.stderr
    assert (model_dir / "checkpoints" / "tiny.safetensors").read_bytes() == b"tiny"
    assert (model_dir / "loras" / "custom-lora.safetensors").read_bytes() == b"lora"
    assert {path.name for path in model_dir.iterdir()} == {"checkpoints", "loras"}
    assert url_log.read_text().splitlines() == [
        "https://downloads.example.test/custom-lora",
        "https://downloads.example.test/tiny",
    ]
    assert (
        "OK custom-lora.safetensors: size and configured checksum verified"
        in result.stdout
    )
    assert "OK tiny.safetensors: size and configured checksum verified" in result.stdout


def test_fetch_models_continues_after_a_lora_download_failure(
    tmp_path: Path,
) -> None:
    lock_path = _write_kind_lock_entries(
        tmp_path,
        [
            (
                "unavailable-lora.safetensors",
                "lora",
                4,
                "https://downloads.example.test/unavailable-lora",
            ),
            (
                "unavailable-checkpoint.safetensors",
                "checkpoint",
                4,
                "https://downloads.example.test/unavailable-checkpoint",
            ),
            (
                "tiny.safetensors",
                "checkpoint",
                4,
                "https://downloads.example.test/tiny",
            ),
        ],
    )
    model_dir = tmp_path / "downloaded"
    fake_curl = _write_command(
        tmp_path / "curl-lora-failure",
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        "output=''\n"
        "url=''\n"
        "while (($#)); do\n"
        '  case "$1" in\n'
        "    -o) output=$2; shift 2 ;;\n"
        "    -*) shift ;;\n"
        "    *) url=$1; shift ;;\n"
        "  esac\n"
        "done\n"
        'if [[ "$url" == *unavailable-* ]]; then printf 503; exit 22; fi\n'
        'printf tiny > "$output"\nprintf 200\n',
    )
    env = os.environ.copy()
    env.update(
        {
            "WAIFU_MODELS_LOCK": str(lock_path),
            "WAIFU_MODELS_DIR": str(model_dir),
            "FETCH_CURL": str(fake_curl),
        }
    )

    result = subprocess.run(
        ["bash", str(FETCH_MODELS), "--all"],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )

    assert result.returncode == 1
    assert "FAIL unavailable-lora.safetensors: download failed" in result.stderr
    assert "FAIL unavailable-checkpoint.safetensors: download failed" in result.stderr
    assert result.stderr.splitlines()[-3:] == [
        "FAIL unavailable-lora.safetensors: download failed; fix: check the network and retry to resume the partial download",
        "FAIL unavailable-checkpoint.safetensors: download failed; fix: check the network and retry to resume the partial download",
        "2 model(s) failed",
    ]
    assert "OK tiny.safetensors: size and configured checksum verified" in result.stdout
    assert (model_dir / "checkpoints" / "tiny.safetensors").read_bytes() == b"tiny"


def test_fetch_models_accepts_only_a_matching_local_lora_without_download_url(
    tmp_path: Path,
) -> None:
    lock_path = _write_kind_lock_entries(
        tmp_path, [("local-lora.safetensors", "lora", 4, None)]
    )
    local_lora = tmp_path / "models" / "loras" / "local-lora.safetensors"
    local_lora.parent.mkdir(parents=True)
    local_lora.write_bytes(b"lora")
    expected_sha256 = hashlib.sha256(b"lora").hexdigest()
    lock_path.write_text(
        lock_path.read_text().replace("sha256: null", f"sha256: {expected_sha256}")
    )
    curl_calls = tmp_path / "curl-called.txt"
    fake_curl = _write_command(
        tmp_path / "curl-must-not-run",
        '#!/usr/bin/env bash\nprintf called >> "$FETCH_CURL_CALLS"\n',
    )
    env = os.environ.copy()
    env.update(
        {
            "WAIFU_MODELS_LOCK": str(lock_path),
            "WAIFU_MODELS_DIR": str(tmp_path / "models"),
            "FETCH_CURL": str(fake_curl),
            "FETCH_CURL_CALLS": str(curl_calls),
        }
    )

    matching = subprocess.run(
        ["bash", str(FETCH_MODELS), "--all"],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert matching.returncode == 0, matching.stdout + matching.stderr
    assert matching.stdout.splitlines() == [
        "OK local-lora.safetensors: size and configured checksum verified"
    ]
    assert local_lora.read_bytes() == b"lora"
    assert not curl_calls.exists()

    lock_path.write_text(
        lock_path.read_text().replace(f"sha256: {expected_sha256}", "sha256: null")
    )
    size_only = subprocess.run(
        ["bash", str(FETCH_MODELS), "--all"],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert size_only.returncode == 0, size_only.stdout + size_only.stderr
    assert size_only.stdout.splitlines() == [
        "OK local-lora.safetensors: size verified (no checksum configured)"
    ]
    assert local_lora.read_bytes() == b"lora"
    assert not curl_calls.exists()

    lock_path.write_text(
        lock_path.read_text().replace("sha256: null", f"sha256: {'0' * 64}")
    )
    wrong_sha_bytes = b"nope"
    local_lora.write_bytes(wrong_sha_bytes)
    wrong_sha = subprocess.run(
        ["bash", str(FETCH_MODELS), "--all"],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    expected_mismatch = (
        "FAIL local-lora.safetensors: the local file does not match the lock "
        "(size or sha256)"
    )
    assert wrong_sha.returncode == 1
    assert [
        line
        for line in wrong_sha.stderr.splitlines()
        if line.startswith("FAIL local-lora")
    ] == [expected_mismatch]
    assert local_lora.is_file()
    assert local_lora.read_bytes() == wrong_sha_bytes
    assert not curl_calls.exists()

    lock_path.write_text(
        lock_path.read_text().replace(f"sha256: {'0' * 64}", "sha256: null")
    )
    wrong_size_bytes = b"bad"
    local_lora.write_bytes(wrong_size_bytes)
    wrong_size = subprocess.run(
        ["bash", str(FETCH_MODELS), "--all"],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert wrong_size.returncode == 1
    assert [
        line
        for line in wrong_size.stderr.splitlines()
        if line.startswith("FAIL local-lora")
    ] == [expected_mismatch]
    assert local_lora.is_file()
    assert local_lora.read_bytes() == wrong_size_bytes
    assert not curl_calls.exists()

    local_lora.unlink()
    missing = subprocess.run(
        ["bash", str(FETCH_MODELS), "--all"],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert missing.returncode == 1
    assert (
        f"FAIL local-lora.safetensors: no download_url; put the file at {local_lora}"
        in missing.stderr
    )
    assert not local_lora.exists()
    assert not curl_calls.exists()


@pytest.mark.parametrize(
    ("kind", "filename"),
    [
        ("checkpoint", "../unsafe.safetensors"),
        ("lora", "../unsafe.safetensors"),
        ("checkpoint", "/absolute/unsafe.safetensors"),
        ("lora", "/absolute/unsafe.safetensors"),
        ("checkpoint", "has space.safetensors"),
        ("lora", "semi;colon.safetensors"),
        ("checkpoint", "$(touch marker).safetensors"),
    ],
)
def test_fetch_models_rejects_unsafe_filenames_before_writing(
    tmp_path: Path, kind: str, filename: str
) -> None:
    lock_path = _write_kind_lock_entries(
        tmp_path,
        [(filename, kind, 4, "https://downloads.example.test/unsafe")],
    )
    models_dir = tmp_path / "models"
    curl_calls = tmp_path / "curl-called.txt"
    fake_curl = _write_command(
        tmp_path / "curl-record-unsafe",
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        'printf called >> "$FETCH_CURL_CALLS"\n'
        "output=''\n"
        "while (($#)); do\n"
        '  if [[ "$1" == -o ]]; then output=$2; shift 2; else shift; fi\n'
        "done\n"
        'printf test > "$output"\nprintf 200\n',
    )
    env = os.environ.copy()
    env.update(
        {
            "WAIFU_MODELS_LOCK": str(lock_path),
            "WAIFU_MODELS_DIR": str(models_dir),
            "FETCH_CURL": str(fake_curl),
            "FETCH_CURL_CALLS": str(curl_calls),
        }
    )

    result = subprocess.run(
        ["bash", str(FETCH_MODELS), "--all"],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )

    assert result.returncode == 1
    assert (
        f"FAIL models-lock: unsafe model filename {filename}; "
        "fix: check models.lock.yaml"
    ) in result.stderr
    assert "1 model(s) failed" in result.stderr
    assert not curl_calls.exists()
    assert not models_dir.exists()


@pytest.mark.parametrize(
    ("kind", "download_url"),
    [
        ("vae", "https://downloads.example.test/model"),
        ("upscaler", "https://downloads.example.test/model"),
        ("other", "https://downloads.example.test/model"),
        ("unknown", "https://downloads.example.test/model"),
        (None, "https://downloads.example.test/model"),
    ],
)
def test_fetch_models_fails_closed_for_unsupported_or_missing_kind(
    tmp_path: Path, kind: str | None, download_url: str
) -> None:
    lock_path = _write_kind_lock_entries(
        tmp_path, [("bad-kind.safetensors", kind, 4, download_url)]
    )
    curl_calls = tmp_path / "curl-called.txt"
    fake_curl = _write_command(
        tmp_path / "curl-not-called",
        '#!/usr/bin/env bash\nprintf called >> "$FETCH_CURL_CALLS"\n',
    )
    env = os.environ.copy()
    env.update(
        {
            "WAIFU_MODELS_LOCK": str(lock_path),
            "WAIFU_MODELS_DIR": str(tmp_path / "models"),
            "FETCH_CURL": str(fake_curl),
            "FETCH_CURL_CALLS": str(curl_calls),
        }
    )

    result = subprocess.run(
        ["bash", str(FETCH_MODELS), "--all"],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )

    expected_kind = "" if kind is None else kind
    assert result.returncode == 1
    assert (
        f"FAIL models-lock: bad-kind.safetensors has unsupported kind '{expected_kind}'; "
        "fix: check models.lock.yaml"
    ) in result.stderr
    assert not curl_calls.exists()


def test_scripts_resolve_paths_from_the_repo_root(tmp_path: Path) -> None:
    env, model_path = _doctor_setup(tmp_path)
    relative_lock = os.path.relpath(env["WAIFU_MODELS_LOCK"], ROOT)
    relative_models = os.path.relpath(env["WAIFU_MODELS_DIR"], ROOT)
    env["WAIFU_MODELS_LOCK"] = relative_lock
    env["WAIFU_MODELS_DIR"] = relative_models
    fake_uv = _write_required_models_uv_stub(tmp_path)
    env.update(
        {
            "DOCTOR_UV": str(fake_uv),
            "FAKE_REQUIRED_MODELS": "tiny.safetensors",
        }
    )
    subdirectory = tmp_path / "subdirectory"
    subdirectory.mkdir()

    doctor_result = _run_doctor(env, cwd=subdirectory)
    assert doctor_result.returncode == 0, doctor_result.stdout + doctor_result.stderr
    assert "OK model:tiny.safetensors: size is 4 bytes" in doctor_result.stdout

    model_path.unlink()
    fake_curl = _write_command(
        tmp_path / "curl-path-resolution",
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        "output=''\n"
        "while (($#)); do\n"
        '  if [[ "$1" == "-o" ]]; then output=$2; shift 2; else shift; fi\n'
        "done\n"
        'printf tiny > "$output"\nprintf 200\n',
    )
    env["FETCH_CURL"] = str(fake_curl)
    fetch_result = subprocess.run(
        ["bash", str(FETCH_MODELS), "--all"],
        cwd=subdirectory,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert fetch_result.returncode == 0, fetch_result.stdout + fetch_result.stderr
    assert model_path.read_bytes() == b"tiny"


def _run_smoke_stub(
    tmp_path: Path, *, fail_jobs: bool
) -> subprocess.CompletedProcess[str]:
    real_uv = shutil.which("uv")
    assert real_uv is not None
    captured_local_dir = tmp_path / "smoke-api-local-dir.txt"
    fake_uv = _write_command(
        tmp_path / "uv-capture-local-dir",
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        'if [[ " $* " == *"waifu_api.app:create_app"* ]]; then\n'
        '  printf "%s" "${WAIFU_LOCAL_DIR-unset}" > "$SMOKE_UV_CAPTURE"\n'
        "fi\n"
        'exec "$SMOKE_REAL_UV" "$@"\n',
    )
    env = os.environ.copy()
    env.update(
        {
            "TMPDIR": str(tmp_path),
            "SMOKE_TIMEOUT_SECONDS": "20",
            "SMOKE_STARTUP_TIMEOUT_SECONDS": "20",
            "SMOKE_STUB_FAIL_JOBS": "1" if fail_jobs else "0",
            "SMOKE_UV": str(fake_uv),
            "SMOKE_REAL_UV": real_uv,
            "SMOKE_UV_CAPTURE": str(captured_local_dir),
        }
    )
    process = subprocess.Popen(
        ["bash", str(SMOKE_TEST), "--stub"],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        stdout, stderr = process.communicate(timeout=90)
    except subprocess.TimeoutExpired as exc:
        process.send_signal(signal.SIGTERM)
        try:
            stdout, stderr = process.communicate(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            stdout, stderr = process.communicate()
        raise AssertionError(
            f"smoke stub timed out\nstdout:\n{stdout}\nstderr:\n{stderr}"
        ) from exc
    return subprocess.CompletedProcess(process.args, process.returncode, stdout, stderr)


def test_smoke_stub_runs_a_job_end_to_end(tmp_path: Path) -> None:
    result = _run_smoke_stub(tmp_path, fail_jobs=False)

    assert result.returncode == 0, result.stdout + result.stderr
    assert "OK health" in result.stdout
    assert "succeeded" in result.stdout
    assert "OK image: first image is a PNG" in result.stdout
    received_local_dir = Path((tmp_path / "smoke-api-local-dir.txt").read_text())
    assert received_local_dir.name == "local"
    assert received_local_dir.parent.name.startswith("waifu-smoke.")


def test_smoke_fails_when_the_job_fails(tmp_path: Path) -> None:
    result = _run_smoke_stub(tmp_path, fail_jobs=True)

    assert result.returncode != 0
    assert "FAIL: job" in result.stderr
    assert "stub configured to fail jobs" in result.stderr


def test_smoke_stub_rejects_an_explicit_api_url(tmp_path: Path) -> None:
    env = os.environ.copy()
    env.update(
        {
            "TMPDIR": str(tmp_path),
            "SMOKE_TIMEOUT_SECONDS": "5",
            "SMOKE_STARTUP_TIMEOUT_SECONDS": "5",
        }
    )
    result = subprocess.run(
        ["bash", str(SMOKE_TEST), "--stub", "--api-url", "http://127.0.0.1:8000"],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )

    assert result.returncode != 0
    assert "cannot combine --stub and --api-url" in result.stderr


def test_stub_outputs_are_temporary() -> None:
    stub = runpy.run_path(str(ROOT / "scripts/stub_comfyui.py"))
    state = stub["StubState"](fail_jobs=False, delay=0)
    backend = state.fake.client()
    ref = backend.post("/prompt", json={"prompt": {}}).json()["prompt_id"]
    state._finish_prompt(ref)
    entry = backend.get(f"/history/{ref}").json()[ref]
    image = entry["outputs"]["7"]["images"][0]
    assert image["type"] == "temp", "stub output must match PreviewImage type=temp"
    assert backend.get("/view", params=image).content == state.png


LOCK_ADD = ROOT / "scripts" / "lock-add.sh"
LOCK_ADD_SHA256 = "a" * 64


def _lock_add_setup(
    tmp_path: Path,
    *,
    filename: str = "new-lora.safetensors",
    checkpoint_required_by: str = "txt2img",
    checkpoint_min_vram: int = 8192,
    contents: bytes = b"PRIVATE-MODEL-CONTENT",
) -> tuple[dict[str, str], Path, Path, bytes]:
    _write_script_test_deployment(tmp_path)
    operator_tree = tmp_path / "operator-tree"
    operator_tree.mkdir()
    lock_path = operator_tree / "models.lock.yaml"
    lock_path.write_text(
        "models:\n"
        "  - filename: base.safetensors\n"
        "    kind: checkpoint\n"
        "    size: 4\n"
        "    sha256: null\n"
        "    source_url: https://example.test/base\n"
        "    download_url: https://example.test/base\n"
        "    license: test\n"
        f"    min_vram: {checkpoint_min_vram}\n"
        "    tested_on: []\n"
        f"    required_by: [{checkpoint_required_by}]\n"
    )
    old_lock = lock_path.read_bytes()
    support_dir = tmp_path / "support"
    support_dir.mkdir()
    workflows_dir = support_dir / "workflows"
    workflows_dir.mkdir()
    for workflow in ("txt2img", "img2img"):
        (workflows_dir / f"{workflow}.api.json").write_text("{}\n")
    local_file = operator_tree / "outside" / "subdir" / filename
    local_file.parent.mkdir(parents=True)
    local_file.write_bytes(contents)
    sha_stub = _write_command(
        support_dir / "sha256sum-stub",
        f"#!/bin/sh\nprintf '%s  %s\\n' '{LOCK_ADD_SHA256}' \"$2\"\n",
    )
    env = os.environ.copy()
    env.update(
        {
            "WAIFU_MODELS_LOCK": str(lock_path),
            "WAIFU_MODELS_DIR": str(operator_tree / "models"),
            "WAIFU_WORKFLOWS_DIR": str(workflows_dir),
            "LOCK_ADD_SHA256SUM": str(sha_stub),
            "LOCK_ADD_UV": "lock-add-test-uv-unavailable",
        }
    )
    return env, lock_path, local_file, old_lock


def _lock_add_args(
    *,
    workflow: str = "txt2img",
    license_text: str = "Test LoRA license",
) -> list[str]:
    return [
        "--kind",
        "lora",
        "--source-url",
        "https://example.test/models/custom-lora",
        "--license",
        license_text,
        "--required-by",
        workflow,
    ]


def _write_lock_add_uv_stub(tmp_path: Path) -> tuple[Path, Path]:
    uv_log = tmp_path / "lock-add-uv.log"
    uv_stub = _write_command(
        tmp_path / "lock-add-uv-stub",
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        "if [[ \" $* \" == *'import waifu_api.presets'* ]]; then\n"
        "  printf 'environment\\n' >> \"$LOCK_ADD_UV_LOG\"\n"
        "  exit 0\n"
        "fi\n"
        "script=''\n"
        'args=("$@")\n'
        'for argument in "${args[@]}"; do\n'
        "  if [[ \"$argument\" == *'from waifu_api.models_lock import load_lock'* ]]; then\n"
        "    script=$argument\n"
        "  fi\n"
        "done\n"
        'if [[ -n "$script" ]]; then\n'
        "  printf 'loader\\n' >> \"$LOCK_ADD_UV_LOG\"\n"
        '  if [[ "$script" != *\'entry.kind != "lora"\'* ]]; then\n'
        "    printf 'api check does not verify the new entry kind\\n' >&2\n"
        "    exit 1\n"
        "  fi\n"
        '  lock_file="${args[$((${#args[@]} - 2))]}"\n'
        '  filename="${args[$((${#args[@]} - 1))]}"\n'
        '  if ! awk -v target="$filename" \'\n'
        '    /^  - filename:/ { active = ($0 == "  - filename: " target); next }\n'
        '    active && /^    kind:/ { if ($0 == "    kind: lora") valid = 1; exit }\n'
        "    END { exit !valid }\n"
        '  \' "$lock_file"; then\n'
        "    printf 'new filename is not kind lora\\n' >&2\n"
        "    exit 1\n"
        "  fi\n"
        '  if [[ "${LOCK_ADD_FAKE_API_REJECT:-no}" == yes ]]; then\n'
        "    printf 'license is empty\\nsecond loader detail\\n' >&2\n"
        "    exit 1\n"
        "  fi\n"
        "  exit 0\n"
        "fi\n"
        "printf 'unexpected uv invocation\\n' >&2\n"
        "exit 1\n",
    )
    return uv_stub, uv_log


def _run_lock_add(
    env: dict[str, str],
    local_file: Path | str,
    *args: str,
    cwd: Path | None = None,
) -> subprocess.CompletedProcess[str]:
    effective_args = list(args)
    if "--lock" not in effective_args:
        effective_args.extend(("--lock", env["WAIFU_MODELS_LOCK"]))
    return subprocess.run(
        [str(LOCK_ADD), str(local_file), *effective_args],
        cwd=cwd or ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )


def _read_model_lock_rows(lock_path: Path, env: dict[str, str] | None = None) -> str:
    result = subprocess.run(
        [
            "bash",
            "-c",
            'source "$1"; waifu_lock_rows "$2"',
            "bash",
            str(MODEL_LOCK),
            str(lock_path),
        ],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    assert result.returncode == 0, result.stdout + result.stderr
    return result.stdout


def _lock_add_rows(env: dict[str, str], lock_path: Path) -> list[list[str]]:
    return [
        line.split("\t") for line in _read_model_lock_rows(lock_path, env).splitlines()
    ]


def test_model_lock_reader_handles_empty_repository_and_unquotes_yaml_values(
    tmp_path: Path,
) -> None:
    assert _read_model_lock_rows(ROOT / "models.lock.yaml") == ""

    synthetic_lock = tmp_path / "mixed-values.lock.yaml"
    synthetic_lock.write_text(
        "models:\n"
        "  - filename: plain.safetensors\n"
        "    size: 4\n"
        "    min_vram: 8192\n"
        "    sha256: null\n"
        "    source_url: https://plain.example/a:b#c\n"
        "    kind: checkpoint\n"
        "  - filename: double.safetensors\n"
        "    size: 5\n"
        "    min_vram: 8192\n"
        "    sha256: null\n"
        '    source_url: "https://double.example/a:b#c"\n'
        '    kind: "lora"\n'
        '    download_url: "https://downloads.example/a:b#c"\n'
        "    download_auth: token\n"
        "  - filename: single.safetensors\n"
        "    size: 6\n"
        "    min_vram: 8192\n"
        "    sha256: null\n"
        "    source_url: 'https://origin.example/owner''s:a#b'\n"
        "    kind: 'lora'\n"
        "    download_url: 'https://downloads.example/owner''s:a#b'\n"
    )
    rows = [
        row.split("\t") for row in _read_model_lock_rows(synthetic_lock).splitlines()
    ]
    assert [row[4:] for row in rows] == [
        ["https://plain.example/a:b#c", "checkpoint", "", ""],
        [
            "https://double.example/a:b#c",
            "lora",
            "https://downloads.example/a:b#c",
            "token",
        ],
        [
            "https://origin.example/owner's:a#b",
            "lora",
            "https://downloads.example/owner's:a#b",
            "",
        ],
    ]
    assert len(rows) == 3
    assert all(len(row) == 8 for row in rows)

    for reader in (ROOT / "scripts" / "doctor.sh", FETCH_MODELS):
        read_fields = [
            line.partition("read -r ")[2].rstrip(" \\").split()
            for line in reader.read_text().splitlines()
            if "IFS=$'\\034' read -r " in line
        ]
        assert read_fields, reader.name
        assert all(len(fields) == 10 for fields in read_fields), reader.name
        last_field = "download_auth" if reader == FETCH_MODELS else "_download_auth"
        assert all(fields[7] == last_field for fields in read_fields)
        assert all(fields[-1] == "_lock_path" for fields in read_fields)


def _assert_lock_add_refused(
    result: subprocess.CompletedProcess[str],
    lock_path: Path,
    old_lock: bytes,
    expected: str,
) -> None:
    assert result.returncode == 1
    assert result.stderr.splitlines() == [expected]
    assert lock_path.read_bytes() == old_lock
    assert not any(
        path.name.startswith(f".{lock_path.name}.lock-add")
        for path in lock_path.parent.iterdir()
    )


def test_lock_add_usage_and_help_exit_codes(tmp_path: Path) -> None:
    missing = subprocess.run(
        [str(LOCK_ADD)],
        cwd=tmp_path,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    help_result = subprocess.run(
        [str(LOCK_ADD), "--help"],
        cwd=tmp_path,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )

    assert missing.returncode == 2
    assert (
        missing.stderr.splitlines()[0]
        == "FAIL usage: expected a local file and options"
    )
    assert help_result.returncode == 0
    assert "model-card or repository page" in help_result.stdout
    assert "Concurrent runs can lose updates" in help_result.stdout
    assert (
        "interruption after creating the temporary file but before replacement may leave a hidden temporary lock file"
        in help_result.stdout
    )
    assert help_result.stderr == ""


def test_lock_add_does_not_accept_download_auth_flag(tmp_path: Path) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path)

    result = _run_lock_add(
        env, local_file, *_lock_add_args(), "--download-auth", "token", cwd=tmp_path
    )

    assert result.returncode == 2
    assert "unknown option --download-auth" in result.stderr
    assert lock_path.read_bytes() == old_lock


def test_lock_add_appends_a_lora_entry_in_parser_layout_and_preserves_old_bytes(
    tmp_path: Path,
) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path)
    result = _run_lock_add(env, local_file, *_lock_add_args(), cwd=tmp_path)

    assert result.returncode == 0, result.stderr
    assert "OK added LoRA new-lora.safetensors" in result.stdout
    assert lock_path.read_bytes().startswith(old_lock)
    entry = lock_path.read_text().split(old_lock.decode(), 1)[1]
    assert entry == (
        "  - filename: new-lora.safetensors\n"
        "    kind: lora\n"
        f"    size: {len(b'PRIVATE-MODEL-CONTENT')}\n"
        f"    sha256: {LOCK_ADD_SHA256}\n"
        "    source_url: 'https://example.test/models/custom-lora'\n"
        "    license: 'Test LoRA license'\n"
        "    min_vram: 8192\n"
        "    tested_on: []\n"
        "    required_by: [txt2img]\n"
    )
    rows = _lock_add_rows(env, lock_path)
    added = next(row for row in rows if row[0] == "new-lora.safetensors")
    assert added == [
        "new-lora.safetensors",
        str(len(b"PRIVATE-MODEL-CONTENT")),
        "8192",
        LOCK_ADD_SHA256,
        "https://example.test/models/custom-lora",
        "lora",
        "",
        "",
    ]
    assert "Copy the file to " in result.stdout
    assert "/models/loras/new-lora.safetensors" in result.stdout
    assert (
        "strength_model: 0.8" in result.stdout and "strength_clip: 0.8" in result.stdout
    )
    assert "new filename for each LoRA version" in result.stdout
    assert (
        result.stdout.splitlines()[-1]
        == "Use a new filename for each LoRA version because ComfyUI caches by path."
    )
    assert local_file.exists()
    assert b"PRIVATE-MODEL-CONTENT" not in result.stdout.encode()
    assert b"PRIVATE-MODEL-CONTENT" not in result.stderr.encode()


def test_lock_add_defaults_to_a_user_lock_with_models_header_and_mode_0644(
    tmp_path: Path,
) -> None:
    env, _repository_lock, local_file, _old_lock = _lock_add_setup(tmp_path)
    local_dir = tmp_path / "user-layer"
    local_dir.mkdir()
    env["WAIFU_LOCAL_DIR"] = str(local_dir)
    result = subprocess.run(
        [
            "bash",
            "-c",
            'umask 077; exec "$@"',
            "bash",
            str(LOCK_ADD),
            str(local_file),
            *_lock_add_args(),
        ],
        cwd=tmp_path,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )
    user_lock = local_dir / "models.lock.yaml"

    assert result.returncode == 0, result.stdout + result.stderr
    assert user_lock.read_text().startswith("models:\n")
    assert user_lock.stat().st_mode & 0o777 == 0o644
    assert str(user_lock) in result.stdout
    assert f"{local_dir}/presets/<name>.preset.yaml" in result.stdout


def test_lock_add_fails_when_user_layer_is_off_without_lock_override(
    tmp_path: Path,
) -> None:
    env, _lock_path, local_file, _old_lock = _lock_add_setup(tmp_path)
    env["WAIFU_LOCAL_DIR"] = ""
    result = subprocess.run(
        [str(LOCK_ADD), str(local_file), *_lock_add_args()],
        cwd=tmp_path,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )

    assert result.returncode == 1
    assert "set WAIFU_LOCAL_DIR or pass --lock" in result.stderr


def test_lock_add_accepts_a_required_workflow_from_the_user_layer(
    tmp_path: Path,
) -> None:
    env, _repository_lock, local_file, _old_lock = _lock_add_setup(tmp_path)
    local_dir = tmp_path / "user-layer"
    workflow_dir = local_dir / "workflows"
    workflow_dir.mkdir(parents=True)
    (workflow_dir / "private-flow.api.json").write_text("{}\n")
    (workflow_dir / "private-flow.contract.yaml").write_text("lora_chain: []\n")
    env["WAIFU_LOCAL_DIR"] = str(local_dir)
    result = _run_lock_add(
        env,
        local_file,
        *_lock_add_args(workflow="private-flow"),
        "--min-vram",
        "8192",
        "--lock",
        str(local_dir / "models.lock.yaml"),
        cwd=tmp_path,
    )

    assert result.returncode == 0, result.stdout + result.stderr
    assert "private-flow" in (local_dir / "models.lock.yaml").read_text()


def test_lock_add_lock_override_keeps_existing_temporary_lock_target(
    tmp_path: Path,
) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path)
    result = _run_lock_add(env, local_file, *_lock_add_args(), cwd=tmp_path)

    assert result.returncode == 0, result.stdout + result.stderr
    assert lock_path.read_bytes().startswith(old_lock)
    assert not Path(env["WAIFU_LOCAL_DIR"]).joinpath("models.lock.yaml").exists()


def test_lock_add_uses_only_the_local_file_basename(tmp_path: Path) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path)
    assert str(local_file).count("/") > 1

    result = _run_lock_add(env, local_file, *_lock_add_args(), cwd=tmp_path)

    assert result.returncode == 0, result.stderr
    assert lock_path.read_bytes().startswith(old_lock)
    assert "new-lora.safetensors" in lock_path.read_text()
    assert str(local_file) not in lock_path.read_text()
    assert "/models/loras/new-lora.safetensors" in result.stdout


def test_lock_add_refuses_non_lora_kinds_with_one_failure_line(tmp_path: Path) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path)
    args = _lock_add_args()
    args[1] = "checkpoint"

    result = _run_lock_add(env, local_file, *args)

    _assert_lock_add_refused(
        result, lock_path, old_lock, "FAIL kind: only LoRAs are importable"
    )


def test_lock_add_refuses_a_missing_file(tmp_path: Path) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path)
    missing = local_file.with_name("missing.safetensors")

    result = _run_lock_add(env, missing, *_lock_add_args())

    _assert_lock_add_refused(
        result, lock_path, old_lock, "FAIL file: missing or unreadable local file"
    )


def test_lock_add_refuses_an_empty_file(tmp_path: Path) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path, contents=b"")

    result = _run_lock_add(env, local_file, *_lock_add_args())

    _assert_lock_add_refused(
        result, lock_path, old_lock, "FAIL file: local file is empty"
    )


def test_lock_add_refuses_a_non_safetensors_file(tmp_path: Path) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(
        tmp_path, filename="custom.bin"
    )

    result = _run_lock_add(env, local_file, *_lock_add_args())

    _assert_lock_add_refused(
        result,
        lock_path,
        old_lock,
        "FAIL filename: must be a non-hidden .safetensors base name without path separators or control characters",
    )


@pytest.mark.parametrize(
    "filename",
    [
        "a #b.safetensors",
        "a: b.safetensors",
        "a'b.safetensors",
        "a b.safetensors",
        "é.safetensors",
    ],
)
def test_lock_add_refuses_yaml_unsafe_filenames(tmp_path: Path, filename: str) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path, filename=filename)

    result = _run_lock_add(env, local_file, *_lock_add_args())

    _assert_lock_add_refused(
        result,
        lock_path,
        old_lock,
        "FAIL filename: use an ASCII letter or digit first, then letters, digits, dot, underscore, plus, or hyphen before .safetensors; rename the file first",
    )


@pytest.mark.parametrize(
    "filename", [".hidden.safetensors", "control\nname.safetensors"]
)
def test_lock_add_refuses_hidden_or_control_filenames(
    tmp_path: Path, filename: str
) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path, filename=filename)

    result = _run_lock_add(env, local_file, *_lock_add_args())

    _assert_lock_add_refused(
        result,
        lock_path,
        old_lock,
        "FAIL filename: must be a non-hidden .safetensors base name without path separators or control characters",
    )


def test_lock_add_refuses_a_duplicate_filename_of_another_kind(tmp_path: Path) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(
        tmp_path, filename="base.safetensors"
    )

    result = _run_lock_add(env, local_file, *_lock_add_args())

    _assert_lock_add_refused(
        result,
        lock_path,
        old_lock,
        "FAIL filename: base.safetensors already exists in the effective locks",
    )


@pytest.mark.parametrize(
    "bad_url",
    ["ftp://example.test/model", "https://", "https://?missing-host"],
)
def test_lock_add_refuses_a_source_url_without_http_scheme_and_host(
    tmp_path: Path, bad_url: str
) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path)
    args = _lock_add_args()
    args[3] = bad_url

    result = _run_lock_add(env, local_file, *args)

    _assert_lock_add_refused(
        result,
        lock_path,
        old_lock,
        "FAIL source_url: must be an http(s) URL with a host",
    )


def test_lock_add_refuses_control_characters_in_urls(tmp_path: Path) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path)
    args = _lock_add_args()
    args[3] = "https://example.test/model\nlicense: injected"

    result = _run_lock_add(env, local_file, *args)

    _assert_lock_add_refused(
        result,
        lock_path,
        old_lock,
        "FAIL source_url: control characters are not allowed",
    )


def test_lock_add_refuses_control_characters_in_download_url(tmp_path: Path) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path)
    args = _lock_add_args() + ["--download-url", "https://example.test/file\tbad"]

    result = _run_lock_add(env, local_file, *args)

    _assert_lock_add_refused(
        result,
        lock_path,
        old_lock,
        "FAIL download_url: control characters are not allowed",
    )


def test_lock_add_refuses_a_missing_license(tmp_path: Path) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path)
    args = _lock_add_args()
    del args[4:6]

    result = _run_lock_add(env, local_file, *args)

    _assert_lock_add_refused(
        result, lock_path, old_lock, "FAIL license: --license must be non-empty"
    )


@pytest.mark.parametrize(
    "bad_license", ["owner license\nkind: checkpoint", "owner\tlicense"]
)
def test_lock_add_refuses_control_characters_in_license(
    tmp_path: Path, bad_license: str
) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path)
    args = _lock_add_args(license_text=bad_license)

    result = _run_lock_add(env, local_file, *args)

    _assert_lock_add_refused(
        result, lock_path, old_lock, "FAIL license: control characters are not allowed"
    )


def test_lock_add_refuses_an_unknown_workflow(tmp_path: Path) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path)
    args = _lock_add_args(workflow="unknown-workflow") + ["--min-vram", "8192"]

    result = _run_lock_add(env, local_file, *args)

    _assert_lock_add_refused(
        result,
        lock_path,
        old_lock,
        "FAIL required_by: unknown workflow 'unknown-workflow'",
    )


def test_lock_add_notes_when_a_required_workflow_has_no_lora_chain(
    tmp_path: Path,
) -> None:
    env, lock_path, local_file, _old_lock = _lock_add_setup(tmp_path)
    workflows_dir = Path(env["WAIFU_WORKFLOWS_DIR"])
    (workflows_dir / "txt2img.contract.yaml").write_text("lora_chain: true\n")

    result = _run_lock_add(
        env,
        local_file,
        *_lock_add_args(workflow="txt2img,img2img"),
    )

    assert result.returncode == 0, result.stderr
    assert "NOTE workflow img2img contract has no lora_chain key" in result.stdout
    assert "NOTE workflow txt2img contract has no lora_chain key" not in result.stdout
    assert "FAIL" not in result.stdout
    assert lock_path.is_file()


def test_lock_add_requires_min_vram_when_first_workflow_has_no_checkpoint(
    tmp_path: Path,
) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(
        tmp_path, checkpoint_required_by=""
    )

    result = _run_lock_add(env, local_file, *_lock_add_args())

    _assert_lock_add_refused(
        result,
        lock_path,
        old_lock,
        "FAIL min_vram: no checkpoint entry requires 'txt2img'; pass --min-vram",
    )


def test_lock_add_refuses_an_empty_required_by_list(tmp_path: Path) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path)
    args = _lock_add_args()
    args[-1] = ""

    result = _run_lock_add(env, local_file, *args)

    _assert_lock_add_refused(
        result, lock_path, old_lock, "FAIL required_by: --required-by must not be empty"
    )


def test_lock_add_defaults_min_vram_from_first_workflow_checkpoint(
    tmp_path: Path,
) -> None:
    env, lock_path, local_file, _old_lock = _lock_add_setup(
        tmp_path, checkpoint_min_vram=12288
    )

    result = _run_lock_add(env, local_file, *_lock_add_args())

    assert result.returncode == 0, result.stderr
    added = next(
        row
        for row in _lock_add_rows(env, lock_path)
        if row[0] == "new-lora.safetensors"
    )
    assert added[2] == "12288"


def test_lock_add_uses_explicit_min_vram(tmp_path: Path) -> None:
    env, lock_path, local_file, _old_lock = _lock_add_setup(
        tmp_path, checkpoint_min_vram=8192
    )

    result = _run_lock_add(env, local_file, *_lock_add_args(), "--min-vram", "16384")

    assert result.returncode == 0, result.stderr
    added = next(
        row
        for row in _lock_add_rows(env, lock_path)
        if row[0] == "new-lora.safetensors"
    )
    assert added[2] == "16384"


def test_lock_add_quotes_license_and_urls_as_yaml_single_quoted_scalars(
    tmp_path: Path,
) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path)
    source_url = "https://origin.example/model-owner's-page"
    download_url = "https://downloads.example/file-owner's-lora"
    license_text = "Model owner's: custom terms"
    args = [
        "--kind",
        "lora",
        "--source-url",
        source_url,
        "--license",
        license_text,
        "--required-by",
        "txt2img",
        "--download-url",
        download_url,
    ]

    result = _run_lock_add(env, local_file, *args)

    assert result.returncode == 0, result.stderr
    assert lock_path.read_bytes().startswith(old_lock)
    added_text = lock_path.read_text().split(old_lock.decode(), 1)[1]
    assert (
        "    source_url: 'https://origin.example/model-owner''s-page'\n" in added_text
    )
    assert (
        "    download_url: 'https://downloads.example/file-owner''s-lora'\n"
        in added_text
    )
    assert "    license: 'Model owner''s: custom terms'\n" in added_text
    rows = _lock_add_rows(env, lock_path)
    added = next(row for row in rows if row[0] == "new-lora.safetensors")
    assert added[4] == "https://origin.example/model-owner's-page"
    assert added[6] == "https://downloads.example/file-owner's-lora"
    assert added[7] == ""


def test_lock_add_download_url_reaches_fetch_without_yaml_quotes(
    tmp_path: Path,
) -> None:
    env, lock_path, local_file, _old_lock = _lock_add_setup(tmp_path)
    download_url = "https://downloads.example.test/custom-lora.safetensors"
    result = _run_lock_add(
        env,
        local_file,
        *_lock_add_args(),
        "--download-url",
        download_url,
    )

    assert result.returncode == 0, result.stderr
    added = next(
        row
        for row in _lock_add_rows(env, lock_path)
        if row[0] == "new-lora.safetensors"
    )
    assert added[6] == download_url
    assert added[7] == ""

    url_log = tmp_path / "fetch-url-log.txt"
    curl_stub = _write_command(
        tmp_path / "fetch-curl-stub",
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        "output=''\n"
        "url=''\n"
        "while (($#)); do\n"
        '  case "$1" in\n'
        "    -o) output=$2; shift 2 ;;\n"
        "    -*) shift ;;\n"
        "    *) url=$1; shift ;;\n"
        "  esac\n"
        "done\n"
        'printf \'%s\\n\' "$url" >> "$FETCH_URL_LOG"\n'
        'if [[ "$url" == https://example.test/base ]]; then\n'
        '  printf base > "$output"\n'
        "else\n"
        '  cat -- "$FETCH_SOURCE_FILE" > "$output"\n'
        "fi\n"
        "printf '200'\n",
    )
    sha_stub = _write_command(
        tmp_path / "fetch-sha256sum-stub",
        f"#!/bin/sh\nprintf '%s  %s\\n' '{LOCK_ADD_SHA256}' \"$2\"\n",
    )
    fetch_env = env.copy()
    fetch_env.update(
        {
            "WAIFU_MODELS_DIR": str(tmp_path / "fetched-models"),
            "FETCH_CURL": str(curl_stub),
            "FETCH_SHA256SUM": str(sha_stub),
            "FETCH_URL_LOG": str(url_log),
            "FETCH_SOURCE_FILE": str(local_file),
        }
    )
    fetch_result = subprocess.run(
        ["bash", str(FETCH_MODELS), "--all"],
        cwd=ROOT,
        env=fetch_env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )

    assert fetch_result.returncode == 0, fetch_result.stdout + fetch_result.stderr
    assert url_log.read_text().splitlines() == [
        "https://example.test/base",
        download_url,
    ]
    assert "'" not in url_log.read_text() and '"' not in url_log.read_text()


def test_lock_add_keeps_lock_unchanged_when_api_reader_rejects_the_result(
    tmp_path: Path,
) -> None:
    env, lock_path, local_file, _old_lock = _lock_add_setup(tmp_path)
    with lock_path.open("a") as handle:
        handle.write(
            "  - filename: unreadable-by-api.safetensors\n"
            "    kind: checkpoint\n"
            "    size: 4\n"
            "    sha256: null\n"
            "    source_url: https://example.test/unreadable\n"
            "    license: ''\n"
            "    min_vram: 8192\n"
            "    tested_on: []\n"
            "    required_by: [txt2img]\n"
        )
    old_lock = lock_path.read_bytes()
    uv_stub, uv_log = _write_lock_add_uv_stub(tmp_path)
    env.update(
        {
            "LOCK_ADD_UV": str(uv_stub),
            "LOCK_ADD_UV_LOG": str(uv_log),
            "LOCK_ADD_FAKE_API_REJECT": "yes",
        }
    )

    result = _run_lock_add(env, local_file, *_lock_add_args())

    assert result.returncode == 1
    assert result.stderr.splitlines() == [
        "FAIL models-lock: api verification failed: license is empty; lock was not changed"
    ]
    assert uv_log.read_text().splitlines() == ["environment", "loader"]
    assert lock_path.read_bytes() == old_lock
    assert not any(
        path.name.startswith(".models.lock.yaml.lock-add")
        for path in lock_path.parent.iterdir()
    )


def test_lock_add_refuses_when_the_api_reader_does_not_see_the_new_entry(
    tmp_path: Path,
) -> None:
    uv = shutil.which("uv")
    if uv is None:
        pytest.skip("uv is unavailable")
    env, lock_path, local_file, _old_lock = _lock_add_setup(tmp_path)
    with lock_path.open("a") as handle:
        handle.write("extras:\n  - one\n")
    old_lock = lock_path.read_bytes()
    env["LOCK_ADD_UV"] = uv

    result = _run_lock_add(env, local_file, *_lock_add_args())

    if "NOTE api lock verification skipped" in result.stdout:
        pytest.skip("synced api environment is unavailable")
    assert result.returncode == 1
    assert (
        "FAIL models-lock: api verification failed: "
        "new filename is missing from the parsed lock; lock was not changed"
    ) in result.stderr
    assert lock_path.read_bytes() == old_lock
    assert not any(
        path.name.startswith(".models.lock.yaml.lock-add")
        for path in lock_path.parent.iterdir()
    )


def test_lock_add_api_reader_accepts_the_new_entry_when_available(
    tmp_path: Path,
) -> None:
    env, lock_path, local_file, _old_lock = _lock_add_setup(tmp_path)
    uv = shutil.which("uv")
    if uv is not None:
        env["LOCK_ADD_UV"] = uv

    result = _run_lock_add(
        env, local_file, *_lock_add_args(license_text="Owner's: terms")
    )

    assert result.returncode == 0, result.stderr
    if "NOTE api lock verification skipped" in result.stdout:
        assert "NOTE api lock verification skipped" in result.stdout
        return

    assert uv is not None

    code = (
        "import json, sys; from waifu_api.models_lock import load_lock; "
        "entry = next(row for row in load_lock(sys.argv[1]).models "
        "if row.filename == 'new-lora.safetensors'); "
        "print(json.dumps(entry.model_dump(), sort_keys=True))"
    )
    api_result = subprocess.run(
        [
            uv,
            "run",
            "--project",
            str(ROOT / "apps" / "api"),
            "--no-sync",
            "--offline",
            "--",
            "python",
            "-c",
            code,
            str(lock_path),
        ],
        cwd=ROOT,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert api_result.returncode == 0, api_result.stdout + api_result.stderr
    entry = json.loads(api_result.stdout)
    assert entry == {
        "filename": "new-lora.safetensors",
        "kind": "lora",
        "size": len(b"PRIVATE-MODEL-CONTENT"),
        "sha256": LOCK_ADD_SHA256,
        "source_url": "https://example.test/models/custom-lora",
        "download_url": None,
        "download_auth": None,
        "license": "Owner's: terms",
        "min_vram": 8192,
        "tested_on": [],
        "required_by": ["txt2img"],
        "tags_csv": None,
        "detector_type": None,
    }


def test_lock_add_uses_real_sha256sum_when_not_stubbed(tmp_path: Path) -> None:
    env, lock_path, local_file, _old_lock = _lock_add_setup(tmp_path)
    del env["LOCK_ADD_SHA256SUM"]
    digest = hashlib.sha256(local_file.read_bytes()).hexdigest()

    result = _run_lock_add(env, local_file, *_lock_add_args())

    assert result.returncode == 0, result.stderr
    added = next(
        row
        for row in _lock_add_rows(env, lock_path)
        if row[0] == "new-lora.safetensors"
    )
    assert added[3] == digest


def test_lock_add_appends_both_files_across_sequential_invocations(
    tmp_path: Path,
) -> None:
    env, lock_path, first_file, old_lock = _lock_add_setup(tmp_path)
    second_file = first_file.with_name("second-lora.safetensors")
    second_file.write_bytes(b"second login-gated model")
    first_result = _run_lock_add(env, first_file, *_lock_add_args())
    second_result = _run_lock_add(env, second_file, *_lock_add_args())

    assert first_result.returncode == 0, first_result.stderr
    assert second_result.returncode == 0, second_result.stderr
    assert lock_path.read_bytes().startswith(old_lock)
    rows = _lock_add_rows(env, lock_path)
    assert [row[0] for row in rows] == [
        "base.safetensors",
        "new-lora.safetensors",
        "second-lora.safetensors",
    ]


def test_lock_add_deduplicates_required_workflows(tmp_path: Path) -> None:
    env, lock_path, local_file, _old_lock = _lock_add_setup(tmp_path)

    result = _run_lock_add(
        env,
        local_file,
        *_lock_add_args(workflow="txt2img,img2img,txt2img"),
    )

    assert result.returncode == 0, result.stderr
    added_text = lock_path.read_text().split("  - filename: new-lora.safetensors\n", 1)[
        1
    ]
    assert "    required_by: [txt2img, img2img]\n" in added_text


def test_lock_add_reports_empty_workflow_name_before_invalid_name(
    tmp_path: Path,
) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path)

    result = _run_lock_add(
        env,
        local_file,
        *_lock_add_args(workflow="txt2img,,img2img"),
    )

    _assert_lock_add_refused(
        result, lock_path, old_lock, "FAIL required_by: empty workflow name"
    )


def test_lock_add_mv_failure_leaves_lock_unchanged(tmp_path: Path) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path)
    env["LOCK_ADD_MV"] = str(
        _write_command(tmp_path / "fail-mv", "#!/bin/sh\nexit 1\n")
    )

    result = _run_lock_add(env, local_file, *_lock_add_args())

    _assert_lock_add_refused(
        result,
        lock_path,
        old_lock,
        "FAIL models-lock: atomic replacement failed; lock was not changed",
    )


def test_lock_add_keeps_lock_unchanged_when_awk_reader_rejects_the_temporary_lock(
    tmp_path: Path,
) -> None:
    env, lock_path, local_file, old_lock = _lock_add_setup(tmp_path)
    real_awk = shutil.which("awk")
    assert real_awk is not None
    wrapper = _write_command(
        tmp_path / "awk-post-write-mismatch",
        "#!/bin/bash\n"
        "set -o pipefail\n"
        'for argument do lock_path="$argument"; done\n'
        "if grep -q '^  - filename: new-lora.safetensors$' \"$lock_path\"; then\n"
        f"  '{real_awk}' \"$@\" | sed 's/new-lora.safetensors/mismatched.safetensors/'\n"
        "else\n"
        f"  exec '{real_awk}' \"$@\"\n"
        "fi\n",
    )
    env["WAIFU_AWK"] = str(wrapper)

    result = _run_lock_add(env, local_file, *_lock_add_args())

    _assert_lock_add_refused(
        result,
        lock_path,
        old_lock,
        "FAIL models-lock: awk verification failed; lock was not changed",
    )


def test_lock_add_without_uv_reports_api_verification_note(tmp_path: Path) -> None:
    env, _lock_path, local_file, _old_lock = _lock_add_setup(tmp_path)
    env["LOCK_ADD_UV"] = "lock-add-test-uv-unavailable"

    result = _run_lock_add(env, local_file, *_lock_add_args())

    assert result.returncode == 0, result.stderr
    assert "NOTE api lock verification skipped: uv is not available" in result.stdout


@pytest.mark.parametrize(
    "case",
    json.loads(SHARED_DOWNLOAD_CASES.read_text(encoding="utf-8")),
    ids=lambda case: case["name"],
)
def test_fetch_models_matches_shared_download_cases(
    tmp_path: Path, case: dict[str, object]
) -> None:
    expected = case["script"]
    row = case["row"]
    token = case.get("token", "shared-case-token" if case["token_set"] else None)
    lock_path = _write_shared_download_case_lock(tmp_path, row)

    result, records = _run_fetch_with_recording_curl(
        tmp_path,
        lock_path,
        download_token=token,
        http_status=case.get("http_status"),
    )

    if expected["result"] == "download":
        assert result.returncode == 0, result.stdout + result.stderr
        curl_record = records / f"{row['filename']}.argv"
        assert curl_record.is_file()
        argv = curl_record.read_bytes().split(b"\0")
        assert expected["url"].encode() in argv
        _assert_curl_protocol_pins(argv, authenticated=row["download_auth"] == "token")
    else:
        assert result.returncode == 1, result.stdout + result.stderr
        curl_record = records / f"{row['filename']}.argv"
        if expected.get("request"):
            assert curl_record.is_file()
            argv = curl_record.read_bytes().split(b"\0")
            if expected.get("url") is not None:
                assert expected["url"].encode() in argv
            _assert_curl_protocol_pins(
                argv, authenticated=row["download_auth"] == "token"
            )
        else:
            assert not curl_record.exists()
        if row["kind"] == "lora" and row["download_url"] is None:
            assert "/loras/local-style.safetensors" in result.stderr
    if expected.get("failure_message"):
        assert expected["failure_message"] in result.stderr
    if expected.get("not_applicable"):
        assert expected.get("not_applicable_reason") == (
            "a redirect between ports cannot be simulated with the curl stub; "
            "curl's own rule, checked by hand with curl 8.18.0"
        )
    for forbidden_text in expected.get("forbidden_output", []):
        _assert_secret_absent(forbidden_text, result.stdout + result.stderr, "output")

    credential = expected["credential"]
    stdin_record = records / f"{row['filename']}.stdin"
    if credential == "sent":
        _assert_token_header_stdin(stdin_record.read_text(), token or "")
    elif credential == "none" and expected["result"] == "download":
        assert stdin_record.read_bytes() == b""
    elif credential == "refused":
        assert not records.exists()


def test_fetch_models_processes_only_enabled_models_by_default_and_all_when_requested(
    tmp_path: Path,
) -> None:
    env, _ = _doctor_setup(tmp_path)
    lock_path = _write_lock_entries(
        tmp_path,
        [("tiny.safetensors", 4, 8192), ("unused.safetensors", 4, 4096)],
    )
    env["WAIFU_MODELS_LOCK"] = str(lock_path)
    env["WAIFU_LOCAL_DIR"] = ""
    fetch_calls = tmp_path / "fetch-calls.txt"
    fake_curl = _write_command(
        tmp_path / "curl-enabled-only",
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        "output=''\n"
        "while (($#)); do\n"
        '  case "$1" in -o) output=$2; shift 2 ;; --write-out) shift 2 ;; *) shift ;; esac\n'
        "done\n"
        'printf \'%s\\n\' "$output" >> "$FETCH_CALLS"\n'
        'printf tiny > "$output"\nprintf 200\n',
    )
    env.update(
        {
            "FETCH_CURL": str(fake_curl),
            "FETCH_CALLS": str(fetch_calls),
            "UV_OFFLINE": "1",
        }
    )

    selected = _run_script(FETCH_MODELS, env)
    assert selected.returncode == 0, selected.stdout + selected.stderr
    assert "Fetching tiny.safetensors" in selected.stdout
    assert "Skipping unused.safetensors: no enabled preset needs it" in selected.stdout
    assert fetch_calls.read_text().splitlines() == [
        str(Path(env["WAIFU_MODELS_DIR"]) / "checkpoints" / "tiny.safetensors")
    ]

    (Path(env["WAIFU_MODELS_DIR"]) / "checkpoints" / "unused.safetensors").unlink()
    all_models = _run_script(FETCH_MODELS, env, "--all")
    assert all_models.returncode == 0, all_models.stdout + all_models.stderr
    assert fetch_calls.read_text().splitlines()[-1] == str(
        Path(env["WAIFU_MODELS_DIR"]) / "checkpoints" / "unused.safetensors"
    )


def test_doctor_deep_rejects_a_sha256_mismatch(tmp_path: Path) -> None:
    env, _model_path = _doctor_setup(tmp_path, sha256="0" * 64)
    env["DOCTOR_UV"] = str(_write_required_models_uv_stub(tmp_path))
    env["FAKE_REQUIRED_MODELS"] = "tiny.safetensors"

    result = _run_doctor(env, "--deep")

    assert result.returncode == 1
    assert "FAIL model-sha256:tiny.safetensors: sha256 mismatch" in result.stdout


def _doctor_detector_setup(tmp_path: Path) -> tuple[dict[str, str], Path, Path]:
    """A doctor setup whose lock also registers a bbox and a segm detector, each in its folder
    with the bytes its row pins; no preset names a detector."""
    env, _model_path = _doctor_setup(
        tmp_path, sha256=hashlib.sha256(b"tiny").hexdigest()
    )
    env["DOCTOR_UV"] = str(_write_required_models_uv_stub(tmp_path))
    env["FAKE_REQUIRED_MODELS"] = "tiny.safetensors"
    env["FAKE_LOCK_ROW_COUNT"] = "3"
    lock_path = Path(env["WAIFU_MODELS_LOCK"])
    rows = ""
    files = []
    for filename, detector_type in (("boxes.pt", "bbox"), ("masks.pt", "segm")):
        data = f"{detector_type} detector".encode()
        path = tmp_path / "models" / "ultralytics" / detector_type / filename
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        files.append(path)
        rows += (
            f"  - filename: {filename}\n"
            "    kind: detector\n"
            f"    detector_type: {detector_type}\n"
            f"    size: {len(data)}\n"
            f"    sha256: {hashlib.sha256(data).hexdigest()}\n"
            "    source_url: https://cards.example.test/example/detector\n"
            "    license: test\n"
            "    min_vram: 512\n"
            "    tested_on: []\n"
            "    required_by: []\n"
        )
    lock_path.write_text(lock_path.read_text() + rows)
    return env, files[0], files[1]


def test_doctor_deep_checks_each_detector_in_its_type_folder(tmp_path: Path) -> None:
    env, boxes, masks = _doctor_detector_setup(tmp_path)

    matching = _run_doctor(env, "--deep")
    boxes.write_bytes(b"bbox DETECTOR")
    swapped = _run_doctor(env, "--deep")
    masks.unlink()
    missing = _run_doctor(env)

    assert matching.returncode == 0, matching.stdout + matching.stderr
    assert "OK model:boxes.pt: size is 13 bytes" in matching.stdout
    assert "OK model:masks.pt: size is 13 bytes" in matching.stdout
    assert (
        f"OK model-sha256:boxes.pt: {hashlib.sha256(b'bbox detector').hexdigest()}"
        in matching.stdout
    )
    assert "OK model-sha256:masks.pt" in matching.stdout
    assert swapped.returncode == 1
    assert "FAIL model-sha256:boxes.pt: sha256 mismatch" in swapped.stdout
    assert missing.returncode == 1
    assert "FAIL model:masks.pt: file is missing" in missing.stdout
    assert "fix: put the file in models/ultralytics/segm/masks.pt" in missing.stdout


def test_doctor_names_a_fix_a_detector_row_can_use(tmp_path: Path) -> None:
    env, boxes, masks = _doctor_detector_setup(tmp_path)
    lock_path = Path(env["WAIFU_MODELS_LOCK"])
    # masks.pt can be downloaded; boxes.pt was put in its folder by hand.
    lock_path.write_text(
        lock_path.read_text().replace(
            "    detector_type: segm\n",
            "    detector_type: segm\n"
            "    download_url: https://downloads.example.test/masks.pt\n",
        )
    )
    boxes.write_bytes(b"bbox DETECTOR")
    masks.write_bytes(b"segm DETECTOR")
    swapped = _run_doctor(env, "--deep")
    masks.unlink()
    missing = _run_doctor(env)

    lines = swapped.stdout.splitlines()
    boxes_sha = hashlib.sha256(b"bbox DETECTOR").hexdigest()
    masks_sha = hashlib.sha256(b"segm DETECTOR").hexdigest()
    # Without a download URL, only the right file in its folder fixes it.
    assert (
        f"FAIL model-sha256:boxes.pt: sha256 mismatch (got {boxes_sha}); fix: put the file "
        "its lock row pins in models/ultralytics/bbox/boxes.pt"
    ) in lines
    # Fetch reaches a detector row only with --all, since no preset names a detector.
    assert (
        f"FAIL model-sha256:masks.pt: sha256 mismatch (got {masks_sha}); fix: re-run "
        "scripts/fetch-models.sh --all and verify the source"
    ) in lines
    assert (
        "FAIL model:masks.pt: file is missing; fix: run scripts/fetch-models.sh --all"
        in missing.stdout.splitlines()
    )


def test_fetch_models_empty_enabled_selection_is_a_noop(tmp_path: Path) -> None:
    env, _ = _doctor_setup(tmp_path)
    fake_curl = _write_command(tmp_path / "curl-not-called", "#!/bin/sh\nexit 99\n")
    env["FETCH_CURL"] = str(fake_curl)
    deploy = tmp_path / "empty-deploy.yaml"
    deploy.write_text("enabled: []\ndefault: null\n")
    env["WAIFU_DEPLOY_CONFIG"] = str(deploy)

    result = _run_script(FETCH_MODELS, env)

    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout.startswith("INFO models:")
    assert "Fetching " not in result.stdout


def test_fetch_models_empty_lock_is_a_noop(tmp_path: Path) -> None:
    env, _ = _doctor_setup(tmp_path)
    fake_curl = _write_command(tmp_path / "curl-not-called", "#!/bin/sh\nexit 99\n")
    env["FETCH_CURL"] = str(fake_curl)
    empty_lock = tmp_path / "empty-lock.yaml"
    empty_lock.write_text("models: []\n")
    env["WAIFU_MODELS_LOCK"] = str(empty_lock)

    result = _run_script(FETCH_MODELS, env)

    assert result.returncode == 0, result.stdout + result.stderr
    assert result.stdout.startswith("INFO models:")
    assert "Fetching " not in result.stdout


def test_fetch_models_fails_when_enabled_model_has_no_lock_row(
    tmp_path: Path,
) -> None:
    env, _ = _doctor_setup(tmp_path)
    fake_curl = _write_command(tmp_path / "curl-not-called", "#!/bin/sh\nexit 99\n")
    env["FETCH_CURL"] = str(fake_curl)
    lock_path = Path(env["WAIFU_MODELS_LOCK"])
    lock_path.write_text(
        lock_path.read_text().replace("tiny.safetensors", "other.safetensors")
    )
    fake_uv = _write_required_models_uv_stub(tmp_path)
    env.update(
        {
            "DOCTOR_UV": str(fake_uv),
            "FAKE_REQUIRED_MODELS": "tiny.safetensors",
        }
    )

    result = _run_script(FETCH_MODELS, env)

    assert result.returncode == 1
    assert "enabled model tiny.safetensors has no lock row" in result.stderr


def test_fetch_models_requires_uv_by_default_and_rejects_unknown_arguments(
    tmp_path: Path,
) -> None:
    env, _ = _doctor_setup(tmp_path)
    env["WAIFU_LOCAL_DIR"] = ""
    env["DOCTOR_UV"] = str(tmp_path / "missing-uv")
    fake_curl = _write_command(
        tmp_path / "curl-no-uv",
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        "output=''\n"
        "while (($#)); do\n"
        '  if [[ "$1" == "-o" ]]; then output=$2; shift 2; else shift; fi\n'
        "done\n"
        'printf tiny > "$output"\nprintf 200\n',
    )
    env["FETCH_CURL"] = str(fake_curl)

    default_run = _run_script(FETCH_MODELS, env)
    assert default_run.returncode == 1
    assert "uv is not available" in default_run.stderr
    assert "--all to process the whole lock" in default_run.stderr

    all_run = _run_script(FETCH_MODELS, env, "--all")
    assert all_run.returncode == 0, all_run.stdout + all_run.stderr
    assert "Fetching tiny.safetensors" in all_run.stdout

    invalid_args = _run_script(FETCH_MODELS, env, "--unknown")
    assert invalid_args.returncode == 2
    assert "usage:" in invalid_args.stderr
    assert (
        "(DOCTOR_UV names the uv command for doctor and fetch)" in invalid_args.stderr
    )


def test_fetch_models_routes_tagger_files_to_the_taggers_directory(
    tmp_path: Path,
) -> None:
    lock_path = _write_kind_lock_entries(
        tmp_path,
        [("tiny.safetensors", "checkpoint", 4, "https://downloads.example.test/tiny")],
    )
    tagger_rows = "".join(
        f"  - filename: {filename}\n"
        "    kind: tagger\n"
        "    size: 4\n"
        f"    sha256: {hashlib.sha256(b'tiny').hexdigest()}\n"
        "    source_url: https://cards.example.test/example/tagger\n"
        f"    download_url: https://downloads.example.test/{filename}\n"
        "    license: test\n"
        "    tested_on: []\n"
        "    required_by: []\n" + (f"    tags_csv: {tags}\n" if tags else "")
        for filename, tags in (
            ("tagger.onnx", "tagger-tags.csv"),
            ("tagger-tags.csv", None),
        )
    )
    lock_path.write_text(lock_path.read_text() + tagger_rows)
    model_dir = tmp_path / "downloaded"
    fake_curl = _write_command(
        tmp_path / "curl-tagger-lock",
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        "output=''\n"
        "while (($#)); do\n"
        '  case "$1" in\n'
        "    -o) output=$2; shift 2 ;;\n"
        "    *) shift ;;\n"
        "  esac\n"
        "done\n"
        'printf tiny > "$output"\n'
        "printf 200\n",
    )
    env = os.environ.copy()
    env.update(
        {
            "WAIFU_MODELS_LOCK": str(lock_path),
            "WAIFU_MODELS_DIR": str(model_dir),
            "FETCH_CURL": str(fake_curl),
        }
    )

    result = subprocess.run(
        ["bash", str(FETCH_MODELS), "--all"],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )

    assert result.returncode == 0, result.stdout + result.stderr
    assert (model_dir / "taggers" / "tagger.onnx").read_bytes() == b"tiny"
    assert (model_dir / "taggers" / "tagger-tags.csv").read_bytes() == b"tiny"
    assert {path.name for path in model_dir.iterdir()} == {"checkpoints", "taggers"}


def test_fetch_models_routes_detector_files_by_their_type(tmp_path: Path) -> None:
    lock_path = _write_kind_lock_entries(
        tmp_path,
        [("tiny.safetensors", "checkpoint", 4, "https://downloads.example.test/tiny")],
    )
    detector_rows = "".join(
        f"  - filename: {filename}\n"
        "    kind: detector\n"
        f"    detector_type: {detector_type}\n"
        "    size: 4\n"
        f"    sha256: {hashlib.sha256(b'tiny').hexdigest()}\n"
        "    source_url: https://cards.example.test/example/detector\n"
        f"    download_url: https://downloads.example.test/{filename}\n"
        "    license: test\n"
        "    min_vram: 512\n"
        "    tested_on: []\n"
        "    required_by: []\n"
        for filename, detector_type in (("boxes.pt", "bbox"), ("masks.pt", "segm"))
    )
    lock_path.write_text(lock_path.read_text() + detector_rows)
    model_dir = tmp_path / "downloaded"
    fake_curl = _write_command(
        tmp_path / "curl-detector-lock",
        "#!/usr/bin/env bash\n"
        "set -euo pipefail\n"
        "output=''\n"
        "while (($#)); do\n"
        '  case "$1" in\n'
        "    -o) output=$2; shift 2 ;;\n"
        "    *) shift ;;\n"
        "  esac\n"
        "done\n"
        'printf tiny > "$output"\n'
        "printf 200\n",
    )
    env = os.environ.copy()
    env.update(
        {
            "WAIFU_MODELS_LOCK": str(lock_path),
            "WAIFU_MODELS_DIR": str(model_dir),
            "FETCH_CURL": str(fake_curl),
        }
    )

    result = subprocess.run(
        ["bash", str(FETCH_MODELS), "--all"],
        cwd=ROOT,
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=20,
        check=False,
    )

    assert result.returncode == 0, result.stdout + result.stderr
    assert (model_dir / "ultralytics" / "bbox" / "boxes.pt").read_bytes() == b"tiny"
    assert (model_dir / "ultralytics" / "segm" / "masks.pt").read_bytes() == b"tiny"
