#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="${BASH_SOURCE[0]%/*}"
[[ "$SCRIPT_DIR" == "${BASH_SOURCE[0]}" ]] && SCRIPT_DIR=.
SCRIPT_DIR="$(cd -- "$SCRIPT_DIR" && pwd)"
ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=scripts/model-lock.sh
source "$SCRIPT_DIR/model-lock.sh"
waifu_setup_local_dir "$ROOT"

failures=0
deep=0
if [[ "${1:-}" == "--deep" && $# -eq 1 ]]; then
    deep=1
elif [[ $# -ne 0 ]]; then
    printf 'usage: %s [--deep]\n' "${BASH_SOURCE[0]}" >&2
    exit 2
fi

report() {
    local status=$1 name=$2 detail=$3 fix=${4:-}
    printf '%s %s: %s' "$status" "$name" "$detail"
    if [[ -n "$fix" ]]; then
        printf '; fix: %s' "$fix"
    fi
    printf '\n'
    if [[ "$status" == FAIL ]]; then
        failures=$((failures + 1))
    fi
}

trim() {
    local value=$1
    value="${value#"${value%%[![:space:]]*}"}"
    value="${value%"${value##*[![:space:]]}"}"
    printf '%s' "$value"
}

lock_file="${WAIFU_MODELS_LOCK:-$ROOT/models.lock.yaml}"
models_dir="${WAIFU_MODELS_DIR:-models}"
presets_dir="${WAIFU_PRESETS_DIR:-$ROOT/presets}"
deploy_config="${WAIFU_DEPLOY_CONFIG:-}"
[[ "$lock_file" == /* ]] || lock_file="$ROOT/$lock_file"
[[ "$models_dir" == /* ]] || models_dir="$ROOT/$models_dir"
[[ "$presets_dir" == /* ]] || presets_dir="$ROOT/$presets_dir"
if [[ -z "$deploy_config" ]]; then
    if [[ -n "$WAIFU_LOCAL_DIR" && -f "$WAIFU_LOCAL_DIR/deploy.yaml" ]]; then
        deploy_config="$WAIFU_LOCAL_DIR/deploy.yaml"
    else
        deploy_config="$presets_dir/deploy.yaml"
    fi
fi
[[ "$deploy_config" == /* ]] || deploy_config="$ROOT/$deploy_config"
driver_fix='install the NVIDIA driver (on WSL2: the Windows NVIDIA driver)'
nvidia_smi="${DOCTOR_NVIDIA_SMI:-nvidia-smi}"
docker_cmd="${DOCTOR_DOCKER:-docker}"
wc_cmd="${DOCTOR_WC:-wc}"
sha_cmd="${DOCTOR_SHA256SUM:-sha256sum}"

gpu_name=''
gpu_memory=''
if ! command -v "$nvidia_smi" >/dev/null 2>&1; then
    report FAIL gpu 'nvidia-smi is not available' "$driver_fix"
else
    if gpu_info=$("$nvidia_smi" --query-gpu=name,memory.total --format=csv,noheader,nounits 2>/dev/null); then
        max_gpu_memory=0
        while IFS=, read -r row_name row_memory; do
            row_name="$(trim "$row_name")"
            row_memory="$(trim "$row_memory")"
            if [[ -n "$row_name" && "$row_memory" =~ ^[0-9]+$ ]]; then
                row_memory=$((10#$row_memory))
                if ((row_memory > max_gpu_memory)); then
                    max_gpu_memory=$row_memory
                    gpu_name=$row_name
                fi
            fi
        done <<< "$gpu_info"
        if [[ -n "$gpu_name" ]]; then
            gpu_memory=$max_gpu_memory
            report OK gpu "$gpu_name, ${gpu_memory} MiB"
        else
            gpu_memory=''
            report FAIL gpu 'could not read the GPU name and memory' "$driver_fix"
        fi
    else
        report FAIL gpu 'nvidia-smi could not read the GPU name and memory' "$driver_fix"
    fi
fi

model_rows=''
if waifu_effective_lock_rows "$ROOT"; then
    model_rows="$WAIFU_EFFECTIVE_LOCK_ROWS"
    if [[ -n "$model_rows" ]] && ! waifu_check_token_hosts "$model_rows"; then
        report FAIL models-lock-token-hosts "$WAIFU_TOKEN_HOST_ERROR" \
            'use download_auth: token rows for one host'
    fi
else
    report FAIL vram 'cannot read effective repository and user model locks' 'check models.lock.yaml and local/models.lock.yaml'
fi

awk_row_count=0
if [[ -n "$model_rows" ]]; then
    while IFS= read -r _row; do
        [[ -n "$_row" ]] && awk_row_count=$((awk_row_count + 1))
    done <<< "$model_rows"
fi
uv_cmd="${DOCTOR_UV:-uv}"
if command -v "$uv_cmd" >/dev/null 2>&1; then
    if count_output="$(WAIFU_MODELS_LOCK="$lock_file" WAIFU_LOCAL_DIR="$WAIFU_LOCAL_DIR" "$uv_cmd" run --project "$ROOT/apps/api" --no-sync python -W ignore::RuntimeWarning -m waifu_api.required_models --count-lock-rows 2>/dev/null)"; then
        if [[ "$count_output" =~ ^[0-9]+$ ]]; then
            if ((awk_row_count != count_output)); then
                report FAIL models-lock-row-count "awk read $awk_row_count row(s), Python read $count_output" 'use a models.lock.yaml layout supported by the script reader'
            fi
        else
            report FAIL models-lock-row-count "Python returned an invalid row count: $count_output" 'check the effective model locks'
        fi
    else
        report FAIL models-lock-row-count "Python could not count effective lock rows: ${count_output:-the API command failed}" 'run uv sync --project apps/api and check the effective model locks'
    fi
fi

if [[ -n "$WAIFU_LOCAL_DIR" && -d "$WAIFU_LOCAL_DIR" ]]; then
    while IFS= read -r -d '' user_file; do
        user_mode="$(stat -c '%a' -- "$user_file" 2>/dev/null)" || user_mode=''
        if [[ ! "$user_mode" =~ ^[0-7]+$ ]] || (( (8#$user_mode & 0004) == 0 )); then
            report WARN "user-layer-file:$user_file" 'file is not world-readable' "chmod a+r '$user_file'"
        fi
    done < <(find "$WAIFU_LOCAL_DIR" -type f -print0)
fi

max_min_vram=0
declare -A active_model_names=()
no_models_deployed=0
if [[ ! -r "$deploy_config" ]]; then
    report FAIL presets "cannot read $deploy_config" 'set WAIFU_DEPLOY_CONFIG to a readable deploy file'
    if waifu_check_api_environment "$ROOT"; then
        :
    else
        environment_status=$?
        if [[ "$environment_status" -eq 10 ]]; then
            report FAIL uv 'uv is not available' 'install uv and run uv sync --project apps/api'
        elif [[ "$environment_status" -eq 11 ]]; then
            report FAIL uv 'api environment is not synced' 'run uv sync --project apps/api'
        fi
    fi
else
    if active_models="$(waifu_enabled_filenames "$ROOT" 2>&1)"; then
        if [[ -z "$active_models" ]]; then
            no_models_deployed=1
        else
            while IFS= read -r filename; do
                [[ -n "$filename" ]] && active_model_names["$filename"]=1
            done <<< "$active_models"
        fi
    else
        environment_status=$?
        if [[ "$environment_status" -eq 10 ]]; then
            report FAIL uv 'uv is not available' 'install uv and run uv sync --project apps/api'
        elif [[ "$environment_status" -eq 11 ]]; then
            report FAIL uv 'api environment is not synced' 'run uv sync --project apps/api'
        else
            report FAIL presets "$active_models" 'fix presets/deploy.yaml and its workflow or model lock references'
        fi
    fi
fi

if [[ -n "$model_rows" ]]; then
    while IFS= read -r row; do
        IFS=$'\034' read -r _filename _size min_vram _sha256 _source_url _kind _download_url _download_auth _source_layer _lock_path \
            <<< "${row//$'\t'/$'\034'}"
        if [[ "$min_vram" =~ ^[0-9]+$ ]]; then
            min_vram=$((10#$min_vram))
            if ((min_vram > max_min_vram)); then
                max_min_vram=$min_vram
            fi
        fi
    done <<< "$model_rows"
fi

if [[ -n "$gpu_memory" && "$max_min_vram" -gt 0 ]]; then
    # Accept up to 2% below the nominal MiB class in the lock.
    minimum_accepted=$(((max_min_vram * 98 + 99) / 100))
    if ((10#$gpu_memory >= minimum_accepted)); then
        report OK vram "${gpu_memory} MiB meets ${max_min_vram} MiB nominal requirement (2% tolerance)"
    else
        report FAIL vram "${gpu_memory} MiB is below ${max_min_vram} MiB nominal requirement (2% tolerance)" 'use a GPU with sufficient VRAM for the locked models'
    fi
elif [[ -z "$gpu_memory" ]]; then
    report FAIL vram 'GPU memory is unavailable' "$driver_fix"
elif [[ -z "$model_rows" || "$no_models_deployed" == 1 ]]; then
    report INFO vram 'no deployed model requirement'
else
    report FAIL vram 'models.lock.yaml has no valid min_vram value' 'check models.lock.yaml'
fi

docker_ready=0
if ! command -v "$docker_cmd" >/dev/null 2>&1; then
    report FAIL docker 'docker is not available' 'install Docker Engine or Docker Desktop and start it'
elif "$docker_cmd" info >/dev/null 2>&1; then
    docker_ready=1
    report OK docker 'docker info works'
else
    report FAIL docker 'docker info failed' 'start Docker and check access to the Docker daemon'
fi

base_image=''
while IFS= read -r dockerfile_line; do
    case "$dockerfile_line" in
        FROM\ *)
            base_image="${dockerfile_line#FROM }"
            base_image="${base_image%%[[:space:]]*}"
            break
            ;;
    esac
done < "$ROOT/infra/comfyui/Dockerfile"

docker_gpu_fix='install nvidia-container-toolkit (https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html) and restart docker; until then run ComfyUI natively (see README)'
if ((docker_ready)); then
    if [[ -n "$base_image" ]] && "$docker_cmd" run --rm --gpus all "$base_image" true >/dev/null 2>&1; then
        report OK docker-gpu 'Docker GPU runtime works'
    else
        report WARN docker-gpu 'Docker GPU runtime is unavailable' "$docker_gpu_fix"
    fi
else
    report SKIP docker-gpu 'docker unavailable'
fi

osrelease_file="${DOCTOR_OSRELEASE_FILE:-/proc/sys/kernel/osrelease}"
osrelease=''
if [[ -r "$osrelease_file" ]]; then
    IFS= read -r osrelease < "$osrelease_file" || true
fi
wsl2=no
if [[ "${osrelease,,}" == *microsoft* ]]; then
    wsl2=yes
fi
report INFO wsl2 "$wsl2"
if [[ "$wsl2" == yes && "$ROOT" == /mnt/* ]]; then
    report WARN wsl-filesystem 'repository is under /mnt' 'move the repository into the WSL2 Linux filesystem for faster file access'
else
    report OK wsl-filesystem 'repository filesystem is suitable'
fi

if [[ -z "$model_rows" || "$no_models_deployed" == 1 ]]; then
    report INFO models 'none deployed (see docs/adding-models.md)'
else
    while IFS= read -r row; do
        IFS=$'\034' read -r filename expected_size _min_vram expected_sha _source_url kind _download_url _download_auth source_layer _lock_path \
            <<< "${row//$'\t'/$'\034'}"
        # Any detail preset may name any registered detector, so every detector row is checked;
        # other rows are checked when an enabled preset uses them.
        if [[ "$kind" != detector:* && -z "${active_model_names[$filename]+enabled}" ]]; then
            continue
        fi
        sha_fix='re-run scripts/fetch-models.sh and verify the source'
        case "$kind" in
            detector:bbox|detector:segm)
                model_file="$models_dir/ultralytics/${kind#detector:}/$filename"
                # No preset names a detector, so fetch reaches a detector row only with --all.
                if [[ -z "$_download_url" ]]; then
                    model_fix="put the file in models/ultralytics/${kind#detector:}/$filename"
                    sha_fix="put the file its lock row pins in models/ultralytics/${kind#detector:}/$filename"
                else
                    model_fix='run scripts/fetch-models.sh --all'
                    sha_fix='re-run scripts/fetch-models.sh --all and verify the source'
                fi
                ;;
            checkpoint)
                model_file="$models_dir/checkpoints/$filename"
                model_fix='run scripts/fetch-models.sh'
                ;;
            lora)
                model_file="$models_dir/loras/$filename"
                if [[ -z "$_download_url" ]]; then
                    model_fix="put the file in models/loras/$filename"
                else
                    model_fix='run scripts/fetch-models.sh'
                fi
                ;;
            *)
                report FAIL models-lock "$filename has unsupported kind '$kind'" 'check models.lock.yaml'
                continue
                ;;
        esac
        if [[ ! -f "$model_file" ]]; then
            report FAIL "model:$filename" 'file is missing' "$model_fix"
            continue
        fi

        actual_size=''
        if command -v "$wc_cmd" >/dev/null 2>&1; then
            size_output=$("$wc_cmd" -c < "$model_file") || size_output=''
            read -r actual_size _ <<< "$size_output"
        fi
        if [[ -n "$expected_size" && "$actual_size" == "$expected_size" ]]; then
            if [[ "$source_layer" == 'user layer' ]]; then
                report OK "model:$filename" "user layer: size is ${actual_size} bytes"
            else
                report OK "model:$filename" "size is ${actual_size} bytes"
            fi
        else
            report FAIL "model:$filename" "size mismatch (got ${actual_size:-unavailable}, expected ${expected_size:-unknown} bytes)" "$model_fix"
        fi

        if ((deep)); then
            if [[ -z "$expected_sha" || "$expected_sha" == null ]]; then
                if [[ "$source_layer" == 'user layer' ]]; then
                    report WARN "model-sha256:$filename" 'user layer: unverified (sha256 is null)' 'record a verified sha256 in the user layer lock'
                else
                    report WARN "model-sha256:$filename" 'unverified (sha256 is null)' 'record a verified sha256 in models.lock.yaml'
                fi
            elif ! command -v "$sha_cmd" >/dev/null 2>&1; then
                report FAIL "model-sha256:$filename" 'sha256sum is not available' 'install sha256sum'
            else
                hash_output=$("$sha_cmd" -- "$model_file") || hash_output=''
                read -r actual_sha _ <<< "$hash_output"
                if [[ "$actual_sha" == "$expected_sha" ]]; then
                    report OK "model-sha256:$filename" "$actual_sha"
                else
                    report FAIL "model-sha256:$filename" "sha256 mismatch (got ${actual_sha:-unavailable})" "$sha_fix"
                fi
            fi
        fi
    done <<< "$model_rows"
fi

if ((failures > 0)); then
    exit 1
fi
