#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="${BASH_SOURCE[0]%/*}"
[[ "$SCRIPT_DIR" == "${BASH_SOURCE[0]}" ]] && SCRIPT_DIR=.
SCRIPT_DIR="$(cd -- "$SCRIPT_DIR" && pwd)"
ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=scripts/model-lock.sh
source "$SCRIPT_DIR/model-lock.sh"
waifu_setup_local_dir "$ROOT"

usage() {
    cat <<'USAGE'
Usage: scripts/lock-add.sh <file> --kind lora --source-url URL --license TEXT --required-by WF[,WF...] [--download-url URL] [--min-vram MIB] [--lock PATH]

Add a local LoRA to the models lock. For a self-trained LoRA, --source-url
should identify its origin, such as a model-card or repository page.
Concurrent runs can lose updates; interruption after creating the temporary file but before replacement may leave a hidden temporary lock file.
USAGE
}
fail() { printf 'FAIL %s\n' "$1" >&2; exit 1; }
usage_error() {
    printf 'FAIL usage: %s\n' "$1" >&2
    usage >&2
    exit 2
}
contains_control() { [[ "$1" =~ [[:cntrl:]] ]]; }
is_http_url_with_host() {
    local value=$1 authority host
    [[ "$value" == http://* || "$value" == https://* ]] || return 1
    authority=${value#*://}
    authority=${authority%%[/?#]*}
    [[ -n "$authority" && "$authority" != *[[:space:]]* ]] || return 1
    host=${authority##*@}
    [[ -n "$host" ]] || return 1
    if [[ "$host" == \[* ]]; then
        [[ "$host" == *']'* ]] || return 1
        host=${host#\[}
        host=${host%%]*}
    else
        host=${host%%:*}
    fi
    [[ -n "$host" ]]
}
yaml_quote() {
    local value=$1
    value=${value//\'/\'\'}
    printf "'%s'" "$value"
}

if (($# == 0)); then usage_error "expected a local file and options"; fi
if [[ "${1:-}" == --help && $# -eq 1 ]]; then usage; exit 0; fi
file=$1
shift
kind=''
source_url=''
license=''
required_by=''
download_url=''
download_url_given=no
min_vram=''
min_vram_given=no
lock_file=''
lock_overridden=no

while (($# > 0)); do
    option=$1
    shift
    case "$option" in
        --kind|--source-url|--license|--required-by|--download-url|--min-vram|--lock)
            if (($# == 0)); then usage_error "$option requires a value"; fi
            value=$1
            shift
            case "$option" in
                --kind) kind=$value ;;
                --source-url) source_url=$value ;;
                --license) license=$value ;;
                --required-by) required_by=$value ;;
                --download-url) download_url=$value; download_url_given=yes ;;
                --min-vram) min_vram=$value; min_vram_given=yes ;;
                --lock) lock_file=$value; lock_overridden=yes ;;
            esac
            ;;
        *) usage_error "unknown option $option" ;;
    esac
done

if [[ "$lock_overridden" == no ]]; then
    [[ -n "$WAIFU_LOCAL_DIR" ]] || fail 'models-lock: user layer is off; set WAIFU_LOCAL_DIR or pass --lock'
    lock_file="$WAIFU_LOCAL_DIR/models.lock.yaml"
fi
[[ -n "$lock_file" ]] || fail 'models-lock: path is empty'
[[ "$lock_file" == /* ]] || lock_file="$ROOT/$lock_file"

[[ "$kind" == lora ]] || fail "kind: only LoRAs are importable"
[[ -n "$source_url" ]] || fail "source_url: --source-url is required"
contains_control "$source_url" && fail "source_url: control characters are not allowed"
is_http_url_with_host "$source_url" || fail "source_url: must be an http(s) URL with a host"
[[ -n "${license//[[:space:]]/}" ]] || fail "license: --license must be non-empty"
contains_control "$license" && fail "license: control characters are not allowed"
[[ -n "$required_by" ]] || fail "required_by: --required-by must not be empty"
contains_control "$required_by" && fail "required_by: control characters are not allowed"
if [[ "$download_url_given" == yes ]]; then
    contains_control "$download_url" && fail "download_url: control characters are not allowed"
    is_http_url_with_host "$download_url" || fail "download_url: must be an http(s) URL with a host"
fi

workflows_dir="${WAIFU_WORKFLOWS_DIR:-$ROOT/workflows}"
[[ "$workflows_dir" == /* ]] || workflows_dir="$ROOT/$workflows_dir"
user_workflows_dir=''
if [[ -n "$WAIFU_LOCAL_DIR" ]]; then
    user_workflows_dir="$WAIFU_LOCAL_DIR/workflows"
fi
IFS=',' read -r -a workflow_names <<< "$required_by"
((${#workflow_names[@]} > 0)) || fail "required_by: at least one workflow is required"
[[ "$required_by" != ,* && "$required_by" != *, && "$required_by" != *,,* ]] || fail "required_by: empty workflow name"
declare -A seen_workflows=()
unique_workflows=()
for workflow in "${workflow_names[@]}"; do
    [[ -n "$workflow" ]] || fail "required_by: empty workflow name"
    [[ "$workflow" =~ ^[A-Za-z0-9_-]+$ ]] || fail "required_by: invalid workflow name"
    if [[ ! -f "$workflows_dir/$workflow.api.json" && ( -z "$user_workflows_dir" || ! -f "$user_workflows_dir/$workflow.api.json" ) ]]; then
        fail "required_by: unknown workflow '$workflow'"
    fi
    if [[ -z "${seen_workflows[$workflow]+present}" ]]; then
        seen_workflows["$workflow"]=1
        unique_workflows+=("$workflow")
    fi
done
workflow_names=("${unique_workflows[@]}")
for workflow in "${workflow_names[@]}"; do
    contract_file="$workflows_dir/$workflow.contract.yaml"
    if [[ ! -f "$contract_file" && -n "$user_workflows_dir" && -f "$user_workflows_dir/$workflow.contract.yaml" ]]; then
        contract_file="$user_workflows_dir/$workflow.contract.yaml"
    fi
    if [[ ! -r "$contract_file" ]] || ! "${WAIFU_AWK:-awk}" '
        /^[[:space:]]*lora_chain[[:space:]]*:/ { found = 1 }
        END { exit !found }
    ' "$contract_file"; then
        printf 'NOTE workflow %s contract has no lora_chain key\n' "$workflow"
    fi
done

[[ "$file" != '' ]] || fail "file: path is empty"
if [[ ! -f "$file" || ! -r "$file" ]]; then fail "file: missing or unreadable local file"; fi
filename=${file##*/}
if [[ "$filename" == '' || "$filename" == .* || "$filename" != *.safetensors || "$filename" == */* ]] || contains_control "$filename"; then
    fail "filename: must be a non-hidden .safetensors base name without path separators or control characters"
fi
if [[ ! "$filename" =~ ^[A-Za-z0-9][A-Za-z0-9._+-]*\.safetensors$ ]]; then
    fail "filename: use an ASCII letter or digit first, then letters, digits, dot, underscore, plus, or hyphen before .safetensors; rename the file first"
fi

repository_lock="${WAIFU_MODELS_LOCK:-$ROOT/models.lock.yaml}"
[[ "$repository_lock" == /* ]] || repository_lock="$ROOT/$repository_lock"
user_lock=''
if [[ -n "$WAIFU_LOCAL_DIR" ]]; then
    user_lock="$WAIFU_LOCAL_DIR/models.lock.yaml"
fi
if ! waifu_effective_lock_rows "$ROOT"; then
    fail 'models-lock: cannot read the effective repository and user locks'
fi
effective_rows="$WAIFU_EFFECTIVE_LOCK_ROWS"
while IFS=$'\t' read -r existing_filename _rest; do
    [[ "$existing_filename" != "$filename" ]] || fail "filename: $filename already exists in the effective locks"
done <<< "$effective_rows"
if [[ -f "$lock_file" && "$lock_file" != "$repository_lock" && "$lock_file" != "$user_lock" ]]; then
    if [[ ! -r "$lock_file" ]]; then fail "models-lock: cannot read $lock_file"; fi
    if ! target_rows="$(waifu_lock_rows "$lock_file" 2>/dev/null)"; then
        fail "models-lock: cannot read $lock_file"
    fi
    while IFS=$'\t' read -r existing_filename _rest; do
        [[ "$existing_filename" != "$filename" ]] || fail "filename: $filename already exists in $lock_file"
    done <<< "$target_rows"
fi

size_output=''
if ! size_output=$(wc -c < "$file" 2>/dev/null); then fail "file: cannot read the local file size"; fi
size=${size_output//[[:space:]]/}
[[ "$size" =~ ^[0-9]+$ ]] || fail "file: could not determine the local file size"
[[ "$size" != 0 ]] || fail "file: local file is empty"

sha_cmd="${LOCK_ADD_SHA256SUM:-sha256sum}"
if ! command -v "$sha_cmd" >/dev/null 2>&1; then fail "sha256sum: $sha_cmd is not available"; fi
hash_output=''
if ! hash_output=$("$sha_cmd" -- "$file" 2>/dev/null); then fail "sha256sum: could not hash the local file"; fi
sha256=''
read -r sha256 _ <<< "$hash_output"
[[ "$sha256" =~ ^[0-9a-f]{64}$ ]] || fail "sha256sum: command did not return a lowercase SHA-256 hash"

if [[ "$min_vram_given" == yes ]]; then
    [[ "$min_vram" =~ ^[1-9][0-9]*$ ]] || fail "min_vram: must be a positive integer in MiB"
else
    first_workflow=${workflow_names[0]}
    min_vram=''
    checkpoint_locks=("$repository_lock")
    [[ -z "$user_lock" ]] || checkpoint_locks+=("$user_lock")
    [[ "$lock_file" == "$repository_lock" || "$lock_file" == "$user_lock" ]] || checkpoint_locks+=("$lock_file")
    for checkpoint_lock in "${checkpoint_locks[@]}"; do
        [[ -r "$checkpoint_lock" ]] || continue
        min_vram=$("${WAIFU_AWK:-awk}" -v target="$first_workflow" '
        function value(line) {
            sub(/^[^:]*:[[:space:]]*/, "", line)
            sub(/^[[:space:]]+/, "", line)
            sub(/[[:space:]]+$/, "", line)
            return line
        }
        function check_current( n, names, i, item) {
            if (found || kind != "checkpoint" || min_vram == "" || required_by == "") return
            item = required_by
            sub(/^\[/, "", item)
            sub(/\]$/, "", item)
            n = split(item, names, ",")
            for (i = 1; i <= n; i++) {
                gsub(/^[[:space:]]+|[[:space:]]+$/, "", names[i])
                if (names[i] == target) {
                    print min_vram
                    found = 1
                    return
                }
            }
        }
        /^  - filename:/ {
            check_current()
            kind = ""
            min_vram = ""
            required_by = ""
            next
        }
        /^    kind:/ { kind = value($0); next }
        /^    min_vram:/ { min_vram = value($0); next }
        /^    required_by:/ { required_by = value($0); next }
        END { check_current() }
    ' "$checkpoint_lock" 2>/dev/null) || fail "min_vram: could not read the checkpoint entry"
        [[ "$min_vram" =~ ^[1-9][0-9]*$ ]] && break
    done
    if [[ ! "$min_vram" =~ ^[1-9][0-9]*$ ]]; then
        fail "min_vram: no checkpoint entry requires '$first_workflow'; pass --min-vram"
    fi
fi

temp_file=''
cleanup() {
    [[ -z "$temp_file" ]] || rm -f -- "$temp_file" 2>/dev/null || true
}
trap cleanup EXIT
lock_dir=${lock_file%/*}
lock_base=${lock_file##*/}
if ! temp_file=$(mktemp "$lock_dir/.$lock_base.lock-add.XXXXXX" 2>/dev/null); then
    fail "models-lock: cannot create a temporary file beside $lock_file"
fi
target_existed=no
if [[ -f "$lock_file" ]]; then
    target_existed=yes
    if ! cat -- "$lock_file" > "$temp_file" 2>/dev/null; then fail "models-lock: cannot copy the previous lock into the temporary file"; fi
    last_byte=''
    if ! last_byte=$(tail -c 1 -- "$lock_file" 2>/dev/null); then fail "models-lock: cannot inspect the end of the lock"; fi
    if [[ -n "$last_byte" ]]; then printf '\n' >> "$temp_file"; fi
else
    printf 'models:\n' > "$temp_file" || fail "models-lock: cannot initialize $lock_file"
fi

quoted_source=$(yaml_quote "$source_url")
quoted_license=$(yaml_quote "$license")
{
    printf '  - filename: %s\n' "$filename"
    printf '    kind: lora\n'
    printf '    size: %s\n' "$size"
    printf '    sha256: %s\n' "$sha256"
    printf '    source_url: %s\n' "$quoted_source"
    if [[ "$download_url_given" == yes ]]; then
        quoted_download=$(yaml_quote "$download_url")
        printf '    download_url: %s\n' "$quoted_download"
    fi
    printf '    license: %s\n' "$quoted_license"
    printf '    min_vram: %s\n' "$min_vram"
    printf '    tested_on: []\n'
    printf '    required_by: [%s' "${workflow_names[0]}"
    for workflow in "${workflow_names[@]:1}"; do printf ', %s' "$workflow"; done
    printf ']\n'
} >> "$temp_file" || fail "models-lock: could not write the new lock entry"
if [[ "$target_existed" == yes ]]; then
    if ! chmod --reference="$lock_file" "$temp_file" 2>/dev/null; then fail "models-lock: could not preserve lock permissions"; fi
else
    if ! chmod 0644 "$temp_file" 2>/dev/null; then fail "models-lock: could not set permissions to 0644"; fi
fi

verified=no
if ! verify_rows=$(waifu_lock_rows "$temp_file" 2>/dev/null); then verify_rows=''; fi
while IFS=$'\t' read -r row_filename row_size row_min_vram row_sha256 row_source row_kind row_download row_auth; do
    if [[ "$row_filename" == "$filename" && "$row_size" == "$size" \
        && "$row_min_vram" == "$min_vram" && "$row_sha256" == "$sha256" \
        && "$row_source" == "$source_url" && "$row_kind" == lora \
        && "$row_download" == "${download_url:-}" && -z "$row_auth" ]]; then
        verified=yes
        break
    fi
done <<< "$verify_rows"
if [[ "$verified" != yes ]]; then
    fail "models-lock: awk verification failed; lock was not changed"
fi

uv_cmd="${LOCK_ADD_UV:-${DOCTOR_UV:-uv}}"
if DOCTOR_UV="$uv_cmd" waifu_check_api_environment "$ROOT"; then
    api_status=0
    if api_output=$(DOCTOR_UV="$uv_cmd" "$uv_cmd" run --project "$ROOT/apps/api" --no-sync python -c '
import sys
try:
    from waifu_api.models_lock import load_lock
    lock = load_lock(sys.argv[1])
except Exception as exc:
    reason = str(exc).splitlines()
    print(reason[0] if reason and reason[0] else type(exc).__name__, file=sys.stderr)
    raise SystemExit(1)
filename = sys.argv[2]
entry = next((row for row in lock.models if row.filename == filename), None)
if entry is None:
    print("new filename is missing from the parsed lock", file=sys.stderr)
    raise SystemExit(1)
if entry.kind != "lora":
    print("new filename is not kind lora", file=sys.stderr)
    raise SystemExit(1)
' "$temp_file" "$filename" 2>&1); then
        :
    else
        api_status=$?
    fi
    if ((api_status != 0)); then
        api_reason=$(printf '%s\n' "$api_output" | "${WAIFU_AWK:-awk}" 'NF { print; exit }')
        [[ -n "$api_reason" ]] || api_reason="loader rejected the lock without a reason"
        fail "models-lock: api verification failed: $api_reason; lock was not changed"
    fi
else
    api_environment_status=$?
    if ((api_environment_status == 10)); then
        printf 'NOTE api lock verification skipped: uv is not available\n'
    elif ((api_environment_status == 11)); then
        printf 'NOTE api lock verification skipped: synced api environment is unavailable\n'
    else
        printf 'NOTE api lock verification skipped: api environment is unavailable\n'
    fi
fi

mv_cmd="${LOCK_ADD_MV:-mv}"
if ! command -v "$mv_cmd" >/dev/null 2>&1; then fail "models-lock: mv command is not available"; fi
if ! "$mv_cmd" -f -- "$temp_file" "$lock_file" 2>/dev/null; then
    fail "models-lock: atomic replacement failed; lock was not changed"
fi
temp_file=''
models_dir="${WAIFU_MODELS_DIR:-models}"
[[ "$models_dir" == /* ]] || models_dir="$ROOT/$models_dir"
printf 'OK added LoRA %s to %s\n' "$filename" "$lock_file"
printf 'Copy the file to %s/loras/%s\n' "$models_dir" "$filename"
printf 'Add it to a user-layer preset such as %s/presets/<name>.preset.yaml under loras:\n' "${WAIFU_LOCAL_DIR:-$ROOT/local}"
printf '  - name: %s\n    strength_model: 0.8\n    strength_clip: 0.8\n' "$filename"
printf 'Use a new filename for each LoRA version because ComfyUI caches by path.\n'
