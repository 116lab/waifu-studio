#!/usr/bin/env bash

waifu_lock_rows() {
    local lock_path=$1
    "${WAIFU_AWK:-awk}" '
        function value(line) {
            sub(/^[^:]*:[[:space:]]*/, "", line)
            sub(/^[[:space:]]+/, "", line)
            sub(/[[:space:]]+$/, "", line)
            quote = sprintf("%c", 39)
            if (substr(line, 1, 1) == quote && substr(line, length(line), 1) == quote) {
                line = substr(line, 2, length(line) - 2)
                gsub(quote quote, quote, line)
            }
            if (substr(line, 1, 1) == "\"" && substr(line, length(line), 1) == "\"") {
                line = substr(line, 2, length(line) - 2)
            }
            return line
        }
        function emit() {
            if (filename != "") {
                # A detector row carries its type in the kind column, as detector:bbox or
                # detector:segm, since the type picks its folder.
                if (kind == "detector") kind = kind ":" detector_type
                printf "%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n", filename, size, min_vram, sha256, source_url, kind, download_url, download_auth
            }
        }
        /^  - filename:/ {
            emit()
            filename = value($0)
            size = ""
            min_vram = ""
            sha256 = "null"
            source_url = ""
            kind = ""
            download_url = ""
            download_auth = ""
            detector_type = ""
            next
        }
        filename != "" && /^    size:/ { size = value($0); next }
        filename != "" && /^    min_vram:/ { min_vram = value($0); next }
        filename != "" && /^    sha256:/ { sha256 = value($0); next }
        filename != "" && /^    source_url:/ { source_url = value($0); next }
        filename != "" && /^    kind:/ { kind = value($0); next }
        filename != "" && /^    download_url:/ { download_url = value($0); next }
        filename != "" && /^    download_auth:/ { download_auth = value($0); next }
        filename != "" && /^    detector_type:/ { detector_type = value($0); next }
        END { emit() }
    ' "$lock_path"
}

waifu_setup_local_dir() {
    local root=$1
    if [[ ! ${WAIFU_LOCAL_DIR+x} ]]; then
        WAIFU_LOCAL_DIR="$root/local"
    elif [[ -n "$WAIFU_LOCAL_DIR" && "$WAIFU_LOCAL_DIR" != /* ]]; then
        WAIFU_LOCAL_DIR="$root/$WAIFU_LOCAL_DIR"
    fi
    export WAIFU_LOCAL_DIR
}

waifu_token_is_printable_ascii() {
    local LC_ALL=C
    [[ "$1" != *[![:print:]]* ]]
}

waifu_effective_lock_rows() {
    local root=$1 repository_lock user_lock repository_rows user_rows row filename
    local user_mode
    local combined_rows=''
    declare -A seen_lock_files=()

    repository_lock="${WAIFU_MODELS_LOCK:-$root/models.lock.yaml}"
    [[ "$repository_lock" == /* ]] || repository_lock="$root/$repository_lock"
    if [[ ! -r "$repository_lock" ]]; then
        printf 'FAIL models-lock: cannot read repository lock %s\n' "$repository_lock" >&2
        return 1
    fi
    if ! repository_rows="$(waifu_lock_rows "$repository_lock")"; then
        printf 'FAIL models-lock: cannot read repository lock %s\n' "$repository_lock" >&2
        return 1
    fi

    while IFS= read -r row; do
        [[ -n "$row" ]] || continue
        filename="${row%%$'\t'*}"
        seen_lock_files["$filename"]="repository $repository_lock"
        combined_rows+="${row}"$'\t''repository'$'\t'"$repository_lock"$'\n'
    done <<< "$repository_rows"

    if [[ -n "$WAIFU_LOCAL_DIR" ]]; then
        user_lock="$WAIFU_LOCAL_DIR/models.lock.yaml"
        if [[ -e "$user_lock" || -L "$user_lock" ]]; then
            if [[ ! -f "$user_lock" || ! -r "$user_lock" ]]; then
                printf 'FAIL models-lock: cannot read user layer lock %s\n' "$user_lock" >&2
                return 1
            fi
            user_mode="$(stat -c '%a' -- "$user_lock" 2>/dev/null)" || user_mode=''
            if [[ ! "$user_mode" =~ ^[0-7]+$ ]] || (( (8#$user_mode & 0444) == 0 )); then
                printf 'FAIL models-lock: cannot read user layer lock %s\n' "$user_lock" >&2
                return 1
            fi
            if ! user_rows="$(waifu_lock_rows "$user_lock")"; then
                printf 'FAIL models-lock: cannot read user layer lock %s\n' "$user_lock" >&2
                return 1
            fi
            while IFS= read -r row; do
                [[ -n "$row" ]] || continue
                filename="${row%%$'\t'*}"
                if [[ -n "${seen_lock_files[$filename]+present}" ]]; then
                    printf 'FAIL models-lock: filename collision between %s and user layer %s: %s\n' \
                        "${seen_lock_files[$filename]}" "$user_lock" "$filename" >&2
                    return 1
                fi
                seen_lock_files["$filename"]="user layer $user_lock"
                combined_rows+="${row}"$'\t''user layer'$'\t'"$user_lock"$'\n'
            done <<< "$user_rows"
        fi
    fi

    WAIFU_EFFECTIVE_LOCK_ROWS="${combined_rows%$'\n'}"
}

waifu_check_token_hosts() {
    local rows=$1 row filename _size _min_vram _sha256 _source_url _kind
    local download_url download_auth _source_layer _lock_path authority host
    local first_filename='' first_host=''
    WAIFU_TOKEN_HOST_ERROR=''

    while IFS= read -r row; do
        [[ -n "$row" ]] || continue
        IFS=$'\034' read -r filename _size _min_vram _sha256 _source_url _kind \
            download_url download_auth _source_layer _lock_path \
            <<< "${row//$'\t'/$'\034'}"
        [[ "$download_auth" == token ]] || continue
        if [[ "$download_url" =~ ^https://([^/?#]+) ]]; then
            authority="${BASH_REMATCH[1]}"
            authority="${authority##*@}"
            if [[ "$authority" == \[* ]]; then
                host="${authority#\[}"
                host="${host%%]*}"
            else
                host="${authority%%:*}"
            fi
            host="${host,,}"
        else
            continue
        fi
        [[ -n "$host" ]] || continue
        if [[ -z "$first_filename" ]]; then
            first_filename=$filename
            first_host=$host
        elif [[ "$host" != "$first_host" ]]; then
            WAIFU_TOKEN_HOST_ERROR="WAIFU_MODELS_DOWNLOAD_TOKEN cannot serve token rows on multiple hosts: $first_filename ($first_host) and $filename ($host)"
            return 1
        fi
    done <<< "$rows"
    return 0
}

waifu_check_api_environment() {
    local root=$1
    local uv_cmd="${DOCTOR_UV:-uv}"

    if ! command -v "$uv_cmd" >/dev/null 2>&1; then
        return 10
    fi
    if ! "$uv_cmd" run --project "$root/apps/api" --no-sync python -c 'import waifu_api.presets' >/dev/null 2>&1; then
        return 11
    fi
    return 0
}

waifu_enabled_filenames() {
    local root=$1
    local lock_path="${WAIFU_MODELS_LOCK:-$root/models.lock.yaml}"
    local presets_dir="${WAIFU_PRESETS_DIR:-$root/presets}"
    local deploy_config="${WAIFU_DEPLOY_CONFIG:-}"
    local uv_cmd="${DOCTOR_UV:-uv}"
    local output stderr_output stderr_file line filename enabled_filenames='' status

    if waifu_check_api_environment "$root"; then
        :
    else
        local environment_status=$?
        if [[ "$environment_status" -eq 10 ]]; then
            printf 'uv is not available; fix: install uv and run uv sync --project apps/api\n' >&2
        elif [[ "$environment_status" -eq 11 ]]; then
            printf 'api environment is not synced; fix: run uv sync --project apps/api\n' >&2
        fi
        return "$environment_status"
    fi

    [[ "$lock_path" == /* ]] || lock_path="$root/$lock_path"
    [[ "$presets_dir" == /* ]] || presets_dir="$root/$presets_dir"
    if [[ -z "$deploy_config" ]]; then
        if [[ -n "$WAIFU_LOCAL_DIR" && -f "$WAIFU_LOCAL_DIR/deploy.yaml" ]]; then
            deploy_config="$WAIFU_LOCAL_DIR/deploy.yaml"
        else
            deploy_config="$presets_dir/deploy.yaml"
        fi
    fi
    [[ "$deploy_config" == /* ]] || deploy_config="$root/$deploy_config"

    if ! stderr_file="$(mktemp)"; then
        printf 'cannot create a temporary file to capture preset-loader errors\n' >&2
        return 12
    fi
    if output="$(WAIFU_MODELS_LOCK="$lock_path" WAIFU_PRESETS_DIR="$presets_dir" WAIFU_DEPLOY_CONFIG="$deploy_config" WAIFU_LOCAL_DIR="$WAIFU_LOCAL_DIR" "$uv_cmd" run --project "$root/apps/api" --no-sync python -m waifu_api.required_models 2>"$stderr_file")"; then
        status=0
    else
        status=$?
    fi
    stderr_output="$(<"$stderr_file")"
    rm -f -- "$stderr_file"

    if ((status == 0)); then
        while IFS= read -r line; do
            [[ "$line" == $'model\t'* ]] || continue
            filename="${line#*$'\t'}"
            [[ -n "$filename" ]] || continue
            if [[ -n "$enabled_filenames" ]]; then
                enabled_filenames+=$'\n'
            fi
            enabled_filenames+="$filename"
        done <<< "$output"
        if [[ -z "$enabled_filenames" ]]; then
            return 0
        fi
        printf '%s\n' "$enabled_filenames"
        return 0
    fi
    stderr_output="${stderr_output//$'\n'/; }"
    printf '%s\n' "${stderr_output:-cannot load enabled presets}" >&2
    return 12
}

waifu_has_enabled_presets() {
    local root=$1
    local presets_dir="${WAIFU_PRESETS_DIR:-$root/presets}"
    local deploy_config="${WAIFU_DEPLOY_CONFIG:-}"
    local awk_cmd="${WAIFU_AWK:-awk}"

    [[ "$presets_dir" == /* ]] || presets_dir="$root/$presets_dir"
    if [[ -z "$deploy_config" ]]; then
        if [[ -n "$WAIFU_LOCAL_DIR" && -f "$WAIFU_LOCAL_DIR/deploy.yaml" ]]; then
            deploy_config="$WAIFU_LOCAL_DIR/deploy.yaml"
        else
            deploy_config="$presets_dir/deploy.yaml"
        fi
    fi
    [[ "$deploy_config" == /* ]] || deploy_config="$root/$deploy_config"
    if [[ ! -r "$deploy_config" ]]; then
        printf 'FAIL deploy-config: cannot read %s\n' "$deploy_config" >&2
        return 12
    fi
    "$awk_cmd" '
        function trim(value) {
            sub(/^[[:space:]]+/, "", value)
            sub(/[[:space:]]+$/, "", value)
            return value
        }
        /^enabled[[:space:]]*:/ {
            value = $0
            sub(/^[^:]*:/, "", value)
            sub(/[[:space:]]+#.*$/, "", value)
            value = trim(value)
            if (value ~ /^\[/) {
                if (value ~ /^\[[[:space:]]*\]/) exit 1
                exit 0
            }
            if (value == "") {
                in_enabled = 1
                next
            }
            exit 2
        }
        in_enabled && /^[[:space:]]*-[[:space:]]*[^[:space:]#]/ { found = 1 }
        in_enabled && /^[^[:space:]#]/ { in_enabled = 0 }
        END {
            if (found) exit 0
            if (in_enabled) exit 1
        }
    ' "$deploy_config"
}

waifu_select_lock_rows() {
    local all=$1
    local lock_rows=$2
    local enabled_filenames=$3
    local filename
    local row
    local selected_rows=''
    local selected_count=0
    local missing_count=0
    declare -A enabled_names=()
    declare -A found_names=()

    if [[ "$all" == yes ]]; then
        WAIFU_SELECTED_LOCK_ROWS=$lock_rows
        return 0
    fi

    while IFS= read -r filename; do
        if [[ -n "$filename" ]]; then
            enabled_names["$filename"]=1
        fi
    done <<< "$enabled_filenames"

    while IFS= read -r row; do
        filename="${row%%$'\t'*}"
        if [[ -n "${enabled_names[$filename]+enabled}" ]]; then
            if [[ -n "$selected_rows" ]]; then
                selected_rows+=$'\n'
            fi
            selected_rows+="$row"
            found_names["$filename"]=1
            selected_count=$((selected_count + 1))
        else
            printf 'Skipping %s: no enabled preset needs it (use --all to process every locked model)\n' "$filename"
        fi
    done <<< "$lock_rows"

    while IFS= read -r filename; do
        if [[ -n "$filename" && -z "${found_names[$filename]+found}" ]]; then
            printf 'FAIL models-lock: enabled model %s has no lock row; fix: check models.lock.yaml\n' "$filename" >&2
            missing_count=$((missing_count + 1))
        fi
    done <<< "$enabled_filenames"

    if ((selected_count == 0)); then
        printf 'FAIL models-lock: no enabled model has a lock row; fix: check models.lock.yaml\n' >&2
    fi
    if ((missing_count > 0 || selected_count == 0)); then
        return 1
    fi

    WAIFU_SELECTED_LOCK_ROWS=$selected_rows
    return 0
}
