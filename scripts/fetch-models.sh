#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="${BASH_SOURCE[0]%/*}"
[[ "$SCRIPT_DIR" == "${BASH_SOURCE[0]}" ]] && SCRIPT_DIR=.
SCRIPT_DIR="$(cd -- "$SCRIPT_DIR" && pwd)"
ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=scripts/model-lock.sh
source "$SCRIPT_DIR/model-lock.sh"
waifu_setup_local_dir "$ROOT"

download_token_present="${WAIFU_MODELS_DOWNLOAD_TOKEN+x}"
download_token="${WAIFU_MODELS_DOWNLOAD_TOKEN:-}"
unset WAIFU_MODELS_DOWNLOAD_TOKEN

all=0
if [[ $# -eq 1 && "$1" == "--all" ]]; then
    all=1
elif [[ $# -ne 0 ]]; then
    printf 'usage: %s [--all] (DOCTOR_UV names the uv command for doctor and fetch)\n' "${BASH_SOURCE[0]}" >&2
    exit 2
fi

models_dir="${WAIFU_MODELS_DIR:-models}"
[[ "$models_dir" == /* ]] || models_dir="$ROOT/$models_dir"
curl_cmd="${FETCH_CURL:-curl}"
wc_cmd="${FETCH_WC:-wc}"
sha_cmd="${FETCH_SHA256SUM:-sha256sum}"
mkdir_cmd="${FETCH_MKDIR:-mkdir}"
rm_cmd="${FETCH_RM:-rm}"

if ! waifu_effective_lock_rows "$ROOT"; then
    exit 1
fi
model_rows="$WAIFU_EFFECTIVE_LOCK_ROWS"
no_models_message='INFO models: no model is locked or enabled; docs/adding-models.md describes how to add one'
if [[ -z "$model_rows" ]]; then
    printf '%s\n' "$no_models_message"
    exit 0
fi
if ((all)); then
    if waifu_has_enabled_presets "$ROOT"; then
        :
    else
        enabled_status=$?
        if ((enabled_status != 1)); then
            exit 1
        fi
        printf '%s\n' "$no_models_message"
        exit 0
    fi
    waifu_select_lock_rows yes "$model_rows" ''
else
    if waifu_has_enabled_presets "$ROOT"; then
        :
    else
        enabled_status=$?
        if ((enabled_status != 1)); then
            exit 1
        fi
        printf '%s\n' "$no_models_message"
        exit 0
    fi
    if enabled_filenames="$(waifu_enabled_filenames "$ROOT" 2>&1)"; then
        :
    else
        helper_message="${enabled_filenames//$'\n'/; }"
        printf 'FAIL enabled-models: %s; use --all to process the whole lock\n' "$helper_message" >&2
        exit 1
    fi
    if [[ -z "$enabled_filenames" ]]; then
        printf '%s\n' "$no_models_message"
        exit 0
    fi
    if ! waifu_select_lock_rows no "$model_rows" "$enabled_filenames"; then
        exit 1
    fi
fi
model_rows="$WAIFU_SELECTED_LOCK_ROWS"
if ! waifu_check_token_hosts "$model_rows"; then
    printf 'FAIL models-lock: %s\n' "$WAIFU_TOKEN_HOST_ERROR" >&2
    exit 1
fi
if ! command -v "$curl_cmd" >/dev/null 2>&1; then
    printf 'FAIL curl: %s is not available\n' "$curl_cmd" >&2
    exit 1
fi
if ! command -v "$mkdir_cmd" >/dev/null 2>&1; then
    printf 'FAIL mkdir: %s is not available\n' "$mkdir_cmd" >&2
    exit 1
fi

failures=0
declare -A made_dirs=()

report_failure() {
    printf 'FAIL %s\n' "$1" >&2
    failures=$((failures + 1))
}

verify_destination() {
    local filename=$1 destination=$2 expected_size=$3 expected_sha=$4 local_only=$5
    local size_output actual_size hash_output actual_sha

    if [[ ! -f "$destination" ]]; then
        if [[ "$local_only" == yes ]]; then
            report_failure "$filename: no download_url; put the file at $destination"
        else
            report_failure "$filename: download failed; fix: check the network and retry to resume the partial download"
        fi
        return 1
    fi
    if ! command -v "$wc_cmd" >/dev/null 2>&1; then
        report_failure "$filename: wc is not available; fix: install coreutils"
        return 1
    fi
    size_output=$("$wc_cmd" -c < "$destination") || size_output=''
    actual_size=''
    read -r actual_size _ <<< "$size_output"
    if [[ -z "$expected_size" || "$actual_size" != "$expected_size" ]]; then
        if [[ "$local_only" == yes ]]; then
            report_failure "$filename: the local file does not match the lock (size or sha256)"
        else
            "$rm_cmd" -f -- "$destination" || true
            report_failure "$filename: size mismatch (got ${actual_size:-unavailable}, expected ${expected_size:-unknown}); fix: retry scripts/fetch-models.sh"
        fi
        return 1
    fi

    if [[ -n "$expected_sha" && "$expected_sha" != null ]]; then
        if ! command -v "$sha_cmd" >/dev/null 2>&1; then
            report_failure "$filename: sha256sum is not available; fix: install sha256sum"
            return 1
        fi
        hash_output=$("$sha_cmd" -- "$destination") || hash_output=''
        actual_sha=''
        read -r actual_sha _ <<< "$hash_output"
        if [[ "$actual_sha" != "$expected_sha" ]]; then
            if [[ "$local_only" == yes ]]; then
                report_failure "$filename: the local file does not match the lock (size or sha256)"
            else
                "$rm_cmd" -f -- "$destination" || true
                report_failure "$filename: sha256 mismatch; fix: verify the model source and retry scripts/fetch-models.sh"
            fi
            return 1
        fi
    fi
    if [[ "$local_only" == yes && ( -z "$expected_sha" || "$expected_sha" == null ) ]]; then
        printf 'OK %s: size verified (no checksum configured)\n' "$filename"
        return 0
    fi
    printf 'OK %s: size and configured checksum verified\n' "$filename"
    return 0
}

while IFS= read -r row; do
    IFS=$'\034' read -r filename expected_size _min_vram expected_sha _source_url kind download_url download_auth _source_layer _lock_path \
        <<< "${row//$'\t'/$'\034'}"

    if [[ ! "$filename" =~ ^[A-Za-z0-9][A-Za-z0-9._+-]*$ ]]; then
        report_failure "models-lock: unsafe model filename $filename; fix: check models.lock.yaml"
        continue
    fi

    if [[ -n "$download_url" && "$download_url" == *://* ]]; then
        download_authority="${download_url#*://}"
        download_authority="${download_authority%%[/?#]*}"
        if [[ "$download_authority" == *'@'* ]]; then
            report_failure "$filename: download_url must not contain credentials; fix: check models.lock.yaml"
            continue
        fi
    fi

    case "$kind" in
        checkpoint) kind_dir="$models_dir/checkpoints" ;;
        lora) kind_dir="$models_dir/loras" ;;
        tagger) kind_dir="$models_dir/taggers" ;;
        detector:bbox) kind_dir="$models_dir/ultralytics/bbox" ;;
        detector:segm) kind_dir="$models_dir/ultralytics/segm" ;;
        *)
            report_failure "models-lock: $filename has unsupported kind '$kind'; fix: check models.lock.yaml"
            continue
            ;;
    esac

    if [[ -z "${made_dirs[$kind]+present}" ]]; then
        if ! "$mkdir_cmd" -p "$kind_dir"; then
            report_failure "models-dir: could not create $kind_dir"
            continue
        fi
        made_dirs["$kind"]=1
    fi

    destination="$kind_dir/$filename"
    if [[ "$kind" == lora && -z "$download_url" ]]; then
        if [[ -f "$destination" ]]; then
            verify_destination "$filename" "$destination" "$expected_size" "$expected_sha" yes || true
        else
            report_failure "$filename: no download_url; put the file at $destination"
        fi
        continue
    fi

    if [[ -z "$download_url" ]]; then
        report_failure "$filename: no download_url; put the file at $destination"
        continue
    fi
    resolved_url=$download_url

    download_host='unknown host'
    if [[ "$resolved_url" =~ ^https?://([^/:?#]+) ]]; then
        download_host=${BASH_REMATCH[1]}
    fi

    case "$download_auth" in
        '') ;;
        token)
            if [[ -z "$download_url" || ! "$download_url" =~ ^https://[^/:?#]+ ]]; then
                report_failure "$filename: download_auth: token requires an https:// download_url with a host"
                continue
            fi
            if [[ -z "$download_token_present" ]]; then
                report_failure "$filename: needs WAIFU_MODELS_DOWNLOAD_TOKEN for $download_host (download_auth: token)"
                continue
            fi
            if [[ -z "${download_token//[[:space:]]/}" || "$download_token" =~ ^[[:space:]] || "$download_token" =~ [[:space:]]$ ]]; then
                report_failure "$filename: WAIFU_MODELS_DOWNLOAD_TOKEN has leading or trailing whitespace or is blank"
                continue
            fi
            if [[ "$download_token" == *'"'* || "$download_token" == *'\'* || "$download_token" == *[[:cntrl:]]* ]] || ! waifu_token_is_printable_ascii "$download_token"; then
                report_failure "$filename: WAIFU_MODELS_DOWNLOAD_TOKEN contains unsupported characters"
                continue
            fi
            ;;
        *)
            report_failure "$filename: unsupported download_auth '$download_auth'; fix: check models.lock.yaml"
            continue
            ;;
    esac

    printf 'Fetching %s\n' "$filename"
    curl_args=(-fL --retry 5 -C - --proto-redir =https)
    if [[ "$download_auth" == token ]]; then
        curl_args+=(--proto =https)
    fi
    http_status=''
    curl_status=0
    if [[ "$download_auth" == token ]]; then
        if http_status=$(printf 'header = "Authorization: Bearer %s"\n' "$download_token" \
            | "$curl_cmd" "${curl_args[@]}" -K - --write-out '%{http_code}' "$resolved_url" -o "$destination"); then
            :
        else
            curl_status=$?
        fi
    else
        if http_status=$("$curl_cmd" "${curl_args[@]}" --write-out '%{http_code}' "$resolved_url" -o "$destination"); then
            :
        else
            curl_status=$?
        fi
    fi
    if ((curl_status != 0)); then
        if [[ "$http_status" == 401 || "$http_status" == 403 ]]; then
            if [[ "$download_auth" == token ]]; then
                report_failure "$filename: token rejected by $download_host; fix: check WAIFU_MODELS_DOWNLOAD_TOKEN"
            else
                report_failure "$filename: download from $download_host needs a login; fix: add download_auth: token to the lock row and set WAIFU_MODELS_DOWNLOAD_TOKEN"
            fi
        else
            report_failure "$filename: download failed; fix: check the network and retry to resume the partial download"
        fi
        continue
    fi

    verify_destination "$filename" "$destination" "$expected_size" "$expected_sha" no || true
done <<< "$model_rows"

if ((failures > 0)); then
    printf '%d model(s) failed\n' "$failures" >&2
    exit 1
fi
