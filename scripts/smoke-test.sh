#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="${BASH_SOURCE[0]%/*}"
[[ "$SCRIPT_DIR" == "${BASH_SOURCE[0]}" ]] && SCRIPT_DIR=.
SCRIPT_DIR="$(cd -- "$SCRIPT_DIR" && pwd)"
ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"

api_base_url="${SMOKE_API_URL:-http://127.0.0.1:8000}"
stub=0
api_url_was_explicit=0
while (($#)); do
    case "$1" in
        --stub)
            stub=1
            shift
            ;;
        --api-url|--base-url)
            if (($# < 2)); then
                printf 'FAIL: %s requires a URL\n' "$1" >&2
                exit 2
            fi
            api_url_was_explicit=1
            api_base_url=$2
            shift 2
            ;;
        -h|--help)
            printf 'usage: %s [--stub] [--api-url URL]\n' "${BASH_SOURCE[0]}"
            exit 0
            ;;
        *)
            printf 'FAIL: unexpected argument: %s\n' "$1" >&2
            exit 2
            ;;
    esac
done
if ((stub && api_url_was_explicit)); then
    printf 'FAIL: cannot combine --stub and --api-url\n' >&2
    exit 2
fi
api_base_url="${api_base_url%/}"

smoke_timeout="${SMOKE_TIMEOUT_SECONDS:-600}"
startup_timeout="${SMOKE_STARTUP_TIMEOUT_SECONDS:-30}"
if [[ ! "$smoke_timeout" =~ ^[0-9]+$ || ! "$startup_timeout" =~ ^[0-9]+$ ]]; then
    printf 'FAIL: smoke timeout values must be positive integers\n' >&2
    exit 2
fi

run_smoke() {
    local target_url=$1 timeout_seconds=$2
    uv run --project "$ROOT/apps/api" python - "$target_url" "$timeout_seconds" <<'PY'
import json
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin
from urllib.request import Request, urlopen

base_url = sys.argv[1].rstrip("/")
timeout_seconds = int(sys.argv[2])


def fail(message: str) -> None:
    print(f"FAIL: {message}", file=sys.stderr, flush=True)
    raise SystemExit(1)


def request(method: str, path: str, payload: dict | None = None) -> tuple[int, bytes]:
    data = json.dumps(payload).encode() if payload is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = Request(urljoin(f"{base_url}/", path.lstrip("/")), data=data, headers=headers, method=method)
    try:
        with urlopen(req, timeout=15) as response:
            return response.status, response.read()
    except HTTPError as exc:
        return exc.code, exc.read()
    except URLError as exc:
        fail(f"{method} {path} failed: {exc.reason}")


status, body = request("GET", "/health")
if status != 200:
    fail(f"GET /health returned HTTP {status}: {body.decode(errors='replace')}")
try:
    health = json.loads(body)
except ValueError:
    fail("GET /health returned invalid JSON")
if health.get("status") != "ok":
    fail(f"GET /health returned an unexpected response: {health!r}")
print("OK health")

status, body = request("GET", "/presets")
if status != 200:
    fail(f"GET /presets returned HTTP {status}: {body.decode(errors='replace')}")
try:
    presets = json.loads(body)
except ValueError:
    fail("GET /presets returned invalid JSON")
if not isinstance(presets, list) or not presets:
    fail("no model is deployed")
preset = next((item for item in presets if item.get("default")), presets[0])
if not isinstance(preset, dict) or not isinstance(preset.get("name"), str) or not isinstance(preset.get("workflow"), str):
    fail("GET /presets did not identify an enabled default preset")

status, body = request(
    "POST",
    "/jobs",
    {
        "workflow": preset["workflow"],
        "preset": preset["name"],
        "inputs": {"prompt": "scenery, mountain, lake, sunrise, sky, no humans"},
    },
)
if not 200 <= status < 300:
    fail(f"POST /jobs returned HTTP {status}: {body.decode(errors='replace')}")
try:
    job = json.loads(body)
except ValueError:
    fail("POST /jobs returned invalid JSON")
job_id = job.get("id") if isinstance(job, dict) else None
if not isinstance(job_id, str) or not job_id:
    fail("POST /jobs returned no job id")
print(f"Submitted txt2img job {job_id}")

deadline = time.monotonic() + timeout_seconds
while time.monotonic() < deadline:
    status, body = request("GET", f"/jobs/{job_id}")
    if status != 200:
        fail(f"GET /jobs/{job_id} returned HTTP {status}: {body.decode(errors='replace')}")
    try:
        job = json.loads(body)
    except ValueError:
        fail(f"GET /jobs/{job_id} returned invalid JSON")
    state = job.get("state") if isinstance(job, dict) else None
    if state in {"succeeded", "failed", "lost"}:
        break
    time.sleep(0.25)
else:
    fail(f"job {job_id} did not finish within {timeout_seconds} seconds")

if state != "succeeded":
    reason = job.get("error") if isinstance(job, dict) else None
    fail(f"job {job_id} ended in {state}: {reason or 'no error details'}")
print(f"OK job {job_id}: succeeded")

images = job.get("images")
if not isinstance(images, list) or not images or not isinstance(images[0], dict):
    fail(f"job {job_id} succeeded without an image")
image_path = images[0].get("url")
if not isinstance(image_path, str) or not image_path:
    fail(f"job {job_id} has no image URL")
image_url = urljoin(f"{base_url}/", image_path)
status, image = request("GET", image_url)
if status != 200:
    fail(f"GET first image returned HTTP {status}")
if not image.startswith(b"\x89PNG\r\n\x1a\n"):
    fail("GET first image did not return PNG data")
print("OK image: first image is a PNG")
PY
}

if ((stub == 0)); then
    run_smoke "$api_base_url" "$smoke_timeout"
    exit 0
fi

if ! command -v setsid >/dev/null 2>&1; then
    printf 'FAIL: setsid is required for process-group cleanup in --stub mode\n' >&2
    exit 1
fi

temp_parent="${TMPDIR:-${TMP:-/tmp}}"
if [[ ! -d "$temp_parent" ]]; then
    printf 'FAIL: TMPDIR does not exist: %s\n' "$temp_parent" >&2
    exit 1
fi
temp_dir="$(mktemp -d "$temp_parent/waifu-smoke.XXXXXX")"
stack_pid=''

cleanup() {
    local status=$?
    trap - EXIT INT TERM
    if [[ -n "$stack_pid" ]]; then
        kill -TERM -- "-$stack_pid" 2>/dev/null || true
        for _ in {1..50}; do
            if ! kill -0 -- "-$stack_pid" 2>/dev/null; then
                break
            fi
            sleep 0.1
        done
        kill -KILL -- "-$stack_pid" 2>/dev/null || true
        wait "$stack_pid" 2>/dev/null || true
    fi
    rm -rf -- "$temp_dir"
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

free_port() {
    "${SMOKE_UV:-uv}" run --project "$ROOT/apps/api" python -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()'
}

stub_port="$(free_port)"
api_port="$(free_port)"
while [[ "$api_port" == "$stub_port" || "$api_port" == 8188 ]]; do
    api_port="$(free_port)"
done
while [[ "$stub_port" == 8188 ]]; do
    stub_port="$(free_port)"
done
stub_url="http://127.0.0.1:$stub_port"
api_base_url="http://127.0.0.1:$api_port"
mkdir -p "$temp_dir/local"
"${SMOKE_UV:-uv}" run --project "$ROOT/apps/api" python "$ROOT/scripts/stub_comfyui.py" --write-deployment "$temp_dir/local"

SMOKE_ROOT="$ROOT" \
    SMOKE_STUB_PORT="$stub_port" \
    SMOKE_API_PORT="$api_port" \
    SMOKE_TEMP_DIR="$temp_dir" \
    SMOKE_STUB_FAIL_JOBS="${SMOKE_STUB_FAIL_JOBS:-0}" \
    setsid bash -c '
        set -euo pipefail
        STUB_COMFYUI_FAIL_JOBS="$SMOKE_STUB_FAIL_JOBS" \
            PYTHONDONTWRITEBYTECODE=1 "${SMOKE_UV:-uv}" run --project "$SMOKE_ROOT/apps/api" python "$SMOKE_ROOT/scripts/stub_comfyui.py" --host 127.0.0.1 --port "$SMOKE_STUB_PORT" >"$SMOKE_TEMP_DIR/comfyui.log" 2>&1 &
        stub_pid=$!
        COMFYUI_URL="http://127.0.0.1:$SMOKE_STUB_PORT" \
            WAIFU_API_DB_PATH="$SMOKE_TEMP_DIR/api.sqlite" \
            WAIFU_API_IMAGES_DIR="$SMOKE_TEMP_DIR/images" \
            WAIFU_LOCAL_DIR="$SMOKE_TEMP_DIR/local" \
            WAIFU_ADMIN_ALLOWED_HOSTS="127.0.0.1:$SMOKE_API_PORT" \
            PYTHONDONTWRITEBYTECODE=1 "${SMOKE_UV:-uv}" run --project "$SMOKE_ROOT/apps/api" python -m uvicorn waifu_api.app:create_app --factory --host 127.0.0.1 --port "$SMOKE_API_PORT" \
                >"$SMOKE_TEMP_DIR/api.log" 2>&1 &
        api_pid=$!
        wait "$stub_pid" "$api_pid"
    ' >"$temp_dir/stack.log" 2>&1 &
stack_pid=$!

wait_for_http() {
    local url=$1 name=$2
    local deadline=$((SECONDS + startup_timeout))
    while ((SECONDS < deadline)); do
        if curl --fail --silent --show-error --max-time 2 "$url" >/dev/null 2>&1; then
            return 0
        fi
        if ! kill -0 "$stack_pid" 2>/dev/null; then
            printf 'FAIL: %s process group exited during startup\n' "$name" >&2
            cat "$temp_dir/stack.log" "$temp_dir/comfyui.log" "$temp_dir/api.log" >&2 2>/dev/null || true
            return 1
        fi
        sleep 0.25
    done
    printf 'FAIL: %s did not become ready within %s seconds\n' "$name" "$startup_timeout" >&2
    cat "$temp_dir/stack.log" "$temp_dir/comfyui.log" "$temp_dir/api.log" >&2 2>/dev/null || true
    return 1
}

wait_for_http "$stub_url/health" 'stub ComfyUI'
wait_for_http "$api_base_url/health" 'API'
run_smoke "$api_base_url" "$smoke_timeout"
