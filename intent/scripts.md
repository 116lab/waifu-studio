# Operator scripts
format: 1
subject: scripts/doctor.sh
subject: scripts/fetch-models.sh
subject: scripts/model-lock.sh
subject: apps/api/src/waifu_api/required_models.py
subject: scripts/lock-add.sh
subject: scripts/smoke-test.sh
subject: scripts/stub_comfyui.py
subject: tests/data/download_cases.json

## Commitments

- The ComfyUI smoke stub emits type=temp history entries and serves those temporary images.
  This is a coordinator call, not an owner decision.
  The stub must match the shipped PreviewImage workflows so smoke jobs exercise the same
  image type as production ingestion.
  - pytest: `tests/test_scripts.py::test_stub_outputs_are_temporary`
- `doctor` fails, naming the fix, when the NVIDIA driver tools are missing.
  This is a coordinator call, not an owner decision.
  Without the NVIDIA tools, doctor cannot inspect the GPU state needed for model readiness, and a named fix tells the operator how to restore that check.
  - pytest: `tests/test_scripts.py::test_doctor_fails_with_a_named_fix_when_the_gpu_is_missing`
- `doctor` checks each model needed by an enabled preset in the directory for its lock kind,
  ignores unused rows, and fails with a named fix when the deploy config cannot be read.
  This is a coordinator call, not an owner decision.
  A deployment needs only the model files its enabled presets use.
  - pytest: `tests/test_scripts.py::test_doctor_checks_only_enabled_preset_models`
  - pytest: `tests/test_scripts.py::test_doctor_fails_with_named_fix_when_deploy_config_is_unreadable`
  - pytest: `tests/test_scripts.py::test_doctor_and_api_loader_agree_on_enabled_models_for_override_config`
  - pytest: `tests/test_scripts.py::test_doctor_ignores_an_unused_lora_lock_row`
- `doctor` checks every `detector` row of the merged lock, whether or not a preset names it, in
  `models/ultralytics/<type>/` by its size and, with `--deep`, by its sha256, naming a fix the row
  can use: for a row with a download URL, `scripts/fetch-models.sh --all`; for one without, the
  folder and file to put it in, and for a sha256 mismatch the file its lock row pins.
  This is a coordinator call, not an owner decision.
  Any detail preset may name any registered detector, so no preset decides which ones are used,
  and a detector is unpickled in full as it loads. Without `--all`, fetch takes only what enabled
  presets name, which is never a detector.
  - pytest: `tests/test_scripts.py::test_doctor_deep_checks_each_detector_in_its_type_folder`
  - pytest: `tests/test_scripts.py::test_doctor_names_a_fix_a_detector_row_can_use`
- `doctor` reports missing or wrong-size checkpoint files and names
  `scripts/fetch-models.sh` as the fix.
  This is a coordinator call, not an owner decision.
  A missing or wrong-size checkpoint cannot be loaded reliably, so doctor needs to identify the provisioning command that repairs it.
  - pytest: `tests/test_scripts.py::test_doctor_reports_missing_or_wrong_size_models`
- `doctor` reports `FAIL models-lock-token-hosts` when effective rows declaring `token`
  target more than one hostname, comparing hostnames case-insensitively and ignoring ports.
  This is a coordinator call, not an owner decision.
  Operators must not send one credential to different gated hosts.
  - pytest: `tests/test_scripts.py::test_doctor_fails_when_token_rows_target_multiple_hosts`
- For a LoRA without `download_url`, `doctor` names the host `models/loras/` destination;
  for a LoRA with `download_url`, it names `scripts/fetch-models.sh`. An enabled row
  with an unsupported kind fails with `check models.lock.yaml`.
  This is a coordinator call, not an owner decision.
  A local-only LoRA belongs in the host models folder, and unsupported lock kinds need
  repair before doctor can check the file.
  - pytest: `tests/test_scripts.py::test_doctor_checks_lora_under_kind_directory_and_uses_the_right_fix`
  - pytest: `tests/test_scripts.py::test_doctor_fails_for_an_enabled_unsupported_kind`
- Checkpoint-only `doctor` output remains unchanged; `doctor --deep` reports a null LoRA
  sha256 as unverified.
  This is a coordinator call, not an owner decision.
  Stable checkpoint diagnostics avoid changing existing operator output; a null LoRA hash
  cannot be verified.
  - pytest: `tests/test_scripts.py::test_doctor_checkpoint_output_is_unchanged`
  - pytest: `tests/test_scripts.py::test_doctor_reports_null_lora_checksum_as_unverified`
- `doctor --deep` examines lock entries only for models used by enabled presets.
  This is a coordinator call, not an owner decision.
  An unused lock row is not part of the active deployment, so requiring its file would block a deployment whose enabled models are ready.
  - pytest: `tests/test_scripts.py::test_doctor_checks_only_enabled_preset_models`
  - pytest: `tests/test_scripts.py::test_doctor_deep_treats_null_sha_as_unverified`
- With `--deep`, a lock entry whose sha256 is null is reported as unverified, never as
  verified.
  This is a coordinator call, not an owner decision.
  Size alone does not establish that the file matches the lock's bytes, so a null checksum cannot be reported as verified.
  - pytest: `tests/test_scripts.py::test_doctor_deep_treats_null_sha_as_unverified`
- `fetch-models.sh` deletes a download whose checksum does not match the lock and exits
  non-zero, so a corrupted model is never left in place.
  This is a coordinator call, not an owner decision.
  Leaving checksum-mismatched bytes at the destination could make a later run mistake a corrupt model for a usable one.
  - pytest: `tests/test_scripts.py::test_fetch_models_rejects_a_checksum_mismatch`
- Preset loading errors from `required_models.py` are prefixed `cannot load enabled presets:`
  for `OSError`, `TypeError` and `ValueError`; the shared helper joins multiple stderr lines
  with `; ` before doctor reports the error on one line.
  This is a coordinator call, not an owner decision.
  The API's reason stays readable in the doctor report.
  - pytest: `tests/test_scripts.py::test_doctor_reports_joined_enabled_preset_error`
- `DOCTOR_UV` names the uv command used by `doctor` and `fetch-models.sh`.
  This is a coordinator call, not an owner decision.
  One override keeps enabled-preset selection and lock-row checks on the same installed API environment.
  - pytest: `tests/test_scripts.py::test_doctor_reports_missing_uv_with_an_environment_fix`
  - pytest: `tests/test_scripts.py::test_fetch_models_requires_uv_by_default_and_rejects_unknown_arguments`
- `waifu_enabled_filenames` keeps only `model<TAB><filename>` output lines on success and
  reports captured stderr only when loading fails.
  This is a coordinator call, not an owner decision.
  uv warnings must not be mistaken for required filenames.
  - pytest: `tests/test_scripts.py::test_model_scripts_ignore_uv_stderr_when_reading_enabled_models`
  - pytest: `tests/test_scripts.py::test_model_scripts_include_uv_stderr_when_preset_loading_fails`
- An unsupported-kind lock row that is not enabled is skipped by default and reported by
  `--all`.
  This is a coordinator call, not an owner decision.
  Unselected kinds should not
  prevent provisioning enabled models.
  - pytest: `tests/test_scripts.py::test_model_scripts_skip_unsupported_unenabled_rows_but_all_reports_them`
- One shared table records the expected fetch-script and engine behavior for explicit URLs,
  missing download URLs, scoped credentials, local-only LoRAs and port-scoped token redirects.
  This is a coordinator call, not an owner decision.
  The script and engine intentionally differ for a missing `download_url` and a local-only
  LoRA, so the shared cases make those behaviors reviewable together. Cases cover credential
  whitespace, userinfo rejection, plain-HTTP rejection and a declared-token 401 response. The
  curl stub marks port-redirect behavior not applicable and records the curl 8.18.0 check.
  - pytest: `tests/test_scripts.py::test_fetch_models_matches_shared_download_cases`
  - pytest: `apps/api/tests/test_models_engine.py::test_engine_matches_shared_download_cases`
- `doctor.sh`, `fetch-models.sh` and `lock-add.sh` read repository
  and user lock rows through the shared effective reader in `model-lock.sh`. It keeps
  repository rows first, rejects cross-layer filename collisions, and fails with the path for
  an unreadable user lock.
  This is a coordinator call, not an owner decision.
  - pytest: `tests/test_scripts.py::test_effective_lock_rows_preserve_repository_then_user_order`
  - pytest: `tests/test_scripts.py::test_every_model_script_rejects_lock_collisions_and_unreadable_user_lock`
- The model scripts resolve an unset `WAIFU_LOCAL_DIR` to `$ROOT/local`, an empty value to
  user layer off, and a non-empty relative value from the repository root. The selected path is
  passed to Python preset and lock readers.
  This is a coordinator call, not an owner decision.
  The shell default follows the checkout, while an explicit empty value supports isolated
  repository-only runs.
  - pytest: `tests/test_scripts.py::test_effective_lock_default_empty_and_explicit_local_directory`
  - pytest: `tests/test_scripts.py::test_scripts_use_the_repository_and_user_lock_layers`
- `doctor` compares the awk effective-lock row count with the API Python reader's count,
  warns when existing user-layer files are not world-readable, and labels user-layer model
  rows.
  This is a coordinator call, not an owner decision.
  The containers read user files as another identity, and a partial parser must not silently
  report a healthy inventory.
  - pytest: `tests/test_scripts.py::test_doctor_checks_python_and_awk_effective_lock_row_counts`
  - pytest: `tests/test_scripts.py::test_doctor_warns_when_user_layer_files_are_not_world_readable`
  - pytest: `tests/test_scripts.py::test_scripts_use_the_repository_and_user_lock_layers`
- `lock-add.sh` writes to `$WAIFU_LOCAL_DIR/models.lock.yaml` by default, creating a missing
  file with a `models:` header and mode 0644. It checks workflow and filename duplicates in
  both layers and requires `--lock` when the user layer is off.
  This is a coordinator call, not an owner decision.
  User lock entries need to be readable by the API container and belong beside user presets.
  - pytest: `tests/test_scripts.py::test_lock_add_defaults_to_a_user_lock_with_models_header_and_mode_0644`
  - pytest: `tests/test_scripts.py::test_lock_add_fails_when_user_layer_is_off_without_lock_override`
  - pytest: `tests/test_scripts.py::test_lock_add_accepts_a_required_workflow_from_the_user_layer`
  - pytest: `tests/test_scripts.py::test_lock_add_lock_override_keeps_existing_temporary_lock_target`
- The shared `waifu_lock_rows` parser preserves its existing eight-column script output and
  unquotes YAML scalar values.
  This is a coordinator call, not an owner decision.
  One parser keeps quoted source and download URLs consistent across all readers.
  - pytest: `tests/test_scripts.py::test_model_lock_reader_handles_empty_repository_and_unquotes_yaml_values`
  - pytest: `tests/test_scripts.py::test_lock_add_download_url_reaches_fetch_without_yaml_quotes`
- The scripts resolve the models directory and the lock against the repository root, so they
  give the same answer from any working directory.
  This is a coordinator call, not an owner decision.
  Resolving paths from the repository root makes the same command read the same lock and models from any caller directory.
  - pytest: `tests/test_scripts.py::test_scripts_resolve_paths_from_the_repo_root`
- `smoke-test.sh --stub` writes a synthetic deployment into its temporary user layer and runs a txt2img job end to end through the api against a stub ComfyUI over real HTTP; the smoke test exits non-zero with a reason when the job fails.
  This is a coordinator call, not an owner decision.
  A deterministic stub exercises the api/script boundary over HTTP, and a failed generation must produce a failing smoke command.
  - pytest: `tests/test_scripts.py::test_smoke_stub_runs_a_job_end_to_end`
  - pytest: `tests/test_scripts.py::test_smoke_fails_when_the_job_fails`
- In `--stub` mode, smoke-test.sh allows its dynamically selected
  `127.0.0.1:$SMOKE_API_PORT` Host on the api it starts.
  This is a coordinator call, not an owner decision.
  Smoke requests use that API URL, so the dynamic Host must pass the api guard.
  - pytest: `tests/test_scripts.py::test_smoke_stub_runs_a_job_end_to_end`

- `fetch-models.sh` rejects a `download_url` whose authority contains `@` for every row,
  without echoing the URL and before curl runs. It derives a host for diagnostics only after
  this check. Declared credentials also require an HTTPS URL with a host, and unsupported
  `download_auth` values fail before curl.
  This is a coordinator call, not an owner decision.
  Rejecting URL userinfo prevents embedded credentials from being sent as part of a download target or echoed in diagnostics.
  - pytest: `tests/test_scripts.py::test_fetch_models_matches_shared_download_cases`
  - pytest: `tests/test_scripts.py::test_fetch_models_rejects_http_url_for_declared_auth_before_curl`
  - pytest: `tests/test_scripts.py::test_fetch_models_rejects_unsupported_download_auth_before_curl`
- `fetch-models.sh` sends no `Authorization` header for a row without `download_auth`; a row
  declaring `token` sends `WAIFU_MODELS_DOWNLOAD_TOKEN` only for that request, through curl's
  standard input and never in its argument list or output. Blank tokens, tokens with leading
  or trailing whitespace, double quotes, backslashes and control characters are refused.
  The selected rows for a fetch run are checked as a group: token rows may target only one
  parsed hostname, ignoring case and port; `--all` checks the full lock before curl runs.
  This is a coordinator call, not an owner decision.
  The single token must not reach a second host, while unrelated unauthenticated rows remain
  eligible for download.
  - pytest: `tests/test_scripts.py::test_fetch_models_ignores_token_for_undeclared_row`
  - pytest: `tests/test_scripts.py::test_fetch_models_sends_declared_token_on_stdin_not_argv`
  - pytest: `tests/test_scripts.py::test_fetch_models_scopes_token_to_declared_row_in_mixed_lock`
  - pytest: `tests/test_scripts.py::test_fetch_models_rejects_unsafe_token_without_echoing_it`
  - pytest: `tests/test_scripts.py::test_fetch_models_rejects_token_rows_for_multiple_hosts`
  - pytest: `tests/test_scripts.py::test_fetch_default_checks_only_selected_token_hosts`
- `fetch-models.sh` pins redirects to HTTPS for every curl request and pins the initial
  protocol to HTTPS for rows declaring `token`.
  This is a coordinator call, not an owner decision.
  The token must not cross a plaintext connection.
  - pytest: `tests/test_scripts.py::test_fetch_models_ignores_token_for_undeclared_row`
  - pytest: `tests/test_scripts.py::test_fetch_models_sends_declared_token_on_stdin_not_argv`
  - pytest: `tests/test_scripts.py::test_fetch_models_matches_shared_download_cases`
- After HTTP 401 or 403, an undeclared row says it needs a login and names the lock field and
  environment variable; a row declaring `token` says the token was rejected by the host and
  names `WAIFU_MODELS_DOWNLOAD_TOKEN`.
  This is a coordinator call, not an owner decision.
  An authentication failure needs a concrete lock or environment fix.
  - pytest: `tests/test_scripts.py::test_fetch_models_names_host_and_auth_requirement_on_401_or_403`
  - pytest: `tests/test_scripts.py::test_fetch_models_reports_rejected_declared_token`
- A row declaring `download_auth: token` without a token fails before curl runs and names the
  destination host; a present but blank or edge-whitespace token fails with a value-free
  diagnostic. The row counts in the failure summary while later rows continue.
  This is a coordinator call, not an owner decision.
  Missing credentials must not block unrelated downloads or trigger an unauthenticated request.
  - pytest: `tests/test_scripts.py::test_fetch_models_missing_declared_token_fails_row_and_continues`
- fetch-models.sh continues after a per-file failure, reports each failure, and exits 1 after
  processing the lock if any file failed; it prints the total as `N model(s) failed` after the
  individual failures.
  This is a coordinator call, not an owner decision.
  A failed download for one kind must not prevent another kind from being fetched.
  - pytest: `tests/test_scripts.py::test_fetch_models_continues_after_a_lora_download_failure`
- A LoRA row without `download_url` is accepted only when a local file at
  `models/loras/<filename>` matches the locked size and configured sha256; with a null sha256,
  size alone is accepted and reported as `size verified (no checksum configured)`. A present
  mismatch reports `the local file does not match the lock (size or sha256)` and leaves the
  file untouched; a missing file reports `no download_url; put the file at <path>`. Fetch does
  not call curl for these local-only rows.
  This is a coordinator call, not an owner decision.
  A trained local LoRA's model-card `source_url` is not a downloadable file URL.
  - pytest: `tests/test_scripts.py::test_fetch_models_accepts_only_a_matching_local_lora_without_download_url`
- `fetch-models.sh` accepts only filenames matching `^[A-Za-z0-9][A-Za-z0-9._+-]*$` before
  downloading.
  This is a coordinator call, not an owner decision.
  Lock names must be safe as filesystem paths and fetch-script arguments.
  - pytest: `tests/test_scripts.py::test_fetch_models_rejects_unsafe_filenames_before_writing`
- A LoRA trained outside the app can be added to the lock with a script, following 「照建議」.
  - pytest: `tests/test_scripts.py::test_lock_add_appends_a_lora_entry_in_parser_layout_and_preserves_old_bytes`
- The add script imports LoRAs only.
  This is a coordinator call, not an owner decision.
  The owner's import is for LoRAs; checkpoints continue to come from a download.
  - pytest: `tests/test_scripts.py::test_lock_add_refuses_non_lora_kinds_with_one_failure_line`
- The script validates a YAML-safe base filename and quotes free-text YAML values.
  This is a coordinator call, not an owner decision.
  Filenames use an unquoted YAML scalar, so restricting them to the allowed ASCII basename
  characters keeps the lock valid; quoting free text prevents a licence string from injecting
  lock keys.
  - pytest: `tests/test_scripts.py::test_lock_add_uses_only_the_local_file_basename`
  - pytest: `tests/test_scripts.py::test_lock_add_refuses_a_non_safetensors_file`
  - pytest: `tests/test_scripts.py::test_lock_add_refuses_yaml_unsafe_filenames`
  - pytest: `tests/test_scripts.py::test_lock_add_refuses_hidden_or_control_filenames`
  - pytest: `tests/test_scripts.py::test_lock_add_refuses_control_characters_in_license`
  - pytest: `tests/test_scripts.py::test_lock_add_quotes_license_and_urls_as_yaml_single_quoted_scalars`
- `lock-add.sh` deduplicates workflow names, reports empty names before malformed names, and
  prints a NOTE for each required workflow whose contract has no `lora_chain` key.
  This is a coordinator call, not an owner decision.
  Presets that declare LoRAs need their workflows to declare the chain contract; the script
  only records the LoRA and leaves workflow contracts to their owners.
  - pytest: `tests/test_scripts.py::test_lock_add_deduplicates_required_workflows`
  - pytest: `tests/test_scripts.py::test_lock_add_reports_empty_workflow_name_before_invalid_name`
  - pytest: `tests/test_scripts.py::test_lock_add_notes_when_a_required_workflow_has_no_lora_chain`
- The script builds a temporary lock, verifies it with the awk reader and, when available, the
  API reader, then replaces the lock atomically.
  This is a coordinator call, not an owner decision.
  A lock that the model scripts cannot read must not replace the current lock; a failed check
  removes the temporary file.
  - pytest: `tests/test_scripts.py::test_lock_add_mv_failure_leaves_lock_unchanged`
  - pytest: `tests/test_scripts.py::test_lock_add_keeps_lock_unchanged_when_awk_reader_rejects_the_temporary_lock`
  - pytest: `tests/test_scripts.py::test_lock_add_keeps_lock_unchanged_when_api_reader_rejects_the_result`
  - pytest: `tests/test_scripts.py::test_lock_add_refuses_when_the_api_reader_does_not_see_the_new_entry`
  - pytest: `tests/test_scripts.py::test_lock_add_appends_a_lora_entry_in_parser_layout_and_preserves_old_bytes`
- When --min-vram is omitted, the script uses the checkpoint minimum for the first required workflow, and requires the flag when no such checkpoint exists.
  This is a coordinator call, not an owner decision.
  The LoRA's memory class is assumed from the checkpoint selected by its first required workflow.
  - pytest: `tests/test_scripts.py::test_lock_add_defaults_min_vram_from_first_workflow_checkpoint`
  - pytest: `tests/test_scripts.py::test_lock_add_requires_min_vram_when_first_workflow_has_no_checkpoint`
- The add script changes the lock only and never copies the model file.
  This is a coordinator call, not an owner decision.
  Copying a multi-GB file is an explicit operator action; this script's job is the lock only.
  - pytest: `tests/test_scripts.py::test_lock_add_appends_a_lora_entry_in_parser_layout_and_preserves_old_bytes`

- `make up` creates the host model kind directories first, the detector folders
  `ultralytics/bbox` and `ultralytics/segm` among them, and exports default `WAIFU_UID` and
  `WAIFU_GID` values from `id -u` and `id -g` unless the caller supplies overrides.
  This is a coordinator call, not an owner decision.
  Docker must not create the bind source as root, and the helper must write as the directory owner.
  - pytest: `tests/test_compose.py::test_make_up_prepares_host_model_directories_and_exports_host_ids`

- Fetch downloads into the host `models/` folder; ComfyUI reads that folder directly,
  so no copy step is required.
  This is a coordinator call, not an owner decision.
  One host inventory keeps fetch, doctor and ComfyUI aligned and removes a second model copy.
  - pytest: `tests/test_scripts.py::test_fetch_models_processes_only_enabled_models_by_default_and_all_when_requested`
  - pytest: `apps/api/tests/test_docs_examples.py::test_filled_template_row_passes_doctor_for_the_host_models_folder`

## Judgment
- `doctor` depends on `uv` and a synced api environment to read the deploy config; it reports
  that environment failure separately and names `uv sync` as the fix.
  This is a coordinator call, not an owner decision.
  - pytest: `tests/test_scripts.py::test_doctor_reports_missing_uv_with_an_environment_fix`
  - pytest: `tests/test_scripts.py::test_doctor_reports_unsynced_api_environment_with_sync_fix`
- A missing Docker GPU runtime is a warning, not a failure: ComfyUI can run natively on the
  host, and the warning names the container-toolkit fix. When Docker itself is missing,
  only the Docker failure is reported.
  This is a coordinator call, not an owner decision.
  - pytest: `tests/test_scripts.py::test_doctor_warns_but_passes_without_docker_gpu_runtime`
- `doctor` accepts the largest GPU's VRAM down to 2 % below the largest `min_vram` across all
  lock rows (MiB): the lock records a nominal memory class, and `nvidia-smi` reports slightly
  less (8188 MiB for an 8 GB card).
  This is a coordinator call, not an owner decision.
  - pytest: `tests/test_scripts.py::test_doctor_accepts_vram_within_tolerance`

## Unobserved
- The fetch tests use a curl stub. Cross-host redirect safety relies on curl's documented handling
  of a custom `Authorization` header; it was checked once by hand with curl 8.18.0 against two
  local servers on different ports, and no test repeats that check. A login redirect that returns
  HTTP 200 with an HTML page is not detected as authentication failure; the user sees a size
  mismatch instead. Direction: misses.
  - pytest: `tests/test_scripts.py::test_fetch_models_sends_declared_token_on_stdin_not_argv`
  - pytest: `tests/test_scripts.py::test_fetch_models_scopes_token_to_declared_row_in_mixed_lock`
- The token reaches curl through standard input, but remains in the fetch script's memory and
  in the kernel's copy of its startup environment at `/proc/<pid>/environ`. Direction: misses.
  - pytest: `tests/test_scripts.py::test_fetch_models_sends_declared_token_on_stdin_not_argv`
- Running `fetch-models.sh` under `bash -x` prints the token because `set -x` traces the
  `printf` command that builds the Authorization header. Direction: other: deliberate limit.
  - pytest: `tests/test_scripts.py::test_script_tests_do_not_execute_bash_xtrace`
- Per-host token variables are not supported. Conflicting token rows fail before curl runs,
  and `doctor` reports the same conflict in the effective lock.
  This is a coordinator call, not an owner decision.
  The current one-host limit prevents credential reuse across gated sites; per-host variables
  remain a future design point.
  Direction: other: deliberate limit.
  - pytest: `tests/test_scripts.py::test_fetch_models_scopes_token_to_declared_row_in_mixed_lock`
  - pytest: `tests/test_scripts.py::test_fetch_models_rejects_token_rows_for_multiple_hosts`
  - pytest: `tests/test_scripts.py::test_doctor_fails_when_token_rows_target_multiple_hosts`
- `--proto-redir =https` prevents a same-host HTTPS-to-HTTP redirect from downgrading the
  request; tests inspect curl arguments but do not test that behavior with real curl. Direction:
  other: deliberate limit.
  - pytest: `tests/test_scripts.py::test_fetch_models_matches_shared_download_cases`
- `lock-add.sh` cannot write `download_auth`; a login-gated LoRA URL needs a hand edit of the
  lock because the import script has no flag for the field. Direction: misses.
  - pytest: `tests/test_scripts.py::test_lock_add_does_not_accept_download_auth_flag`
  - pytest: `tests/test_scripts.py::test_lock_add_appends_a_lora_entry_in_parser_layout_and_preserves_old_bytes`
- On 2026-10-24, `doctor` on the owner's machine flagged a user-layer file created under
  `umask 077`. The live checks do not report a real `fetch-models.sh` download or a run of
  the scripted GPU smoke path; those remain covered by fake-command tests only.
  This is a coordinator call, not an owner decision.
  The live doctor observation covers one warning, not the fetch or scripted smoke paths.
  Direction: misses.
  - pytest: `tests/test_scripts.py::test_doctor_fails_with_a_named_fix_when_the_gpu_is_missing`
  - pytest: `tests/test_scripts.py::test_smoke_stub_runs_a_job_end_to_end`
- A LoRA row uses the same `min_vram` as its checkpoint because the LoRA is assumed not to
  change the base checkpoint's memory class; the LoRA minimum has not been measured. Direction:
  misses.
  - pytest: `tests/test_scripts.py::test_doctor_accepts_vram_within_tolerance`
- Two simultaneous lock-add runs can lose an update while copying the old lock, appending the
  new entry and replacing the file. Direction: other: deliberate limit.
  - pytest: `tests/test_scripts.py::test_lock_add_appends_both_files_across_sequential_invocations`
- A run interrupted after creating its temporary lock and before replacement can leave a hidden
  `.models.lock.yaml.lock-add*` file beside the lock. Direction: other: deliberate limit.
  - pytest: `tests/test_scripts.py::test_lock_add_keeps_lock_unchanged_when_awk_reader_rejects_the_temporary_lock`
- The guide says each LoRA version needs a new filename because ComfyUI caches a LoRA by path;
  this statement was read from the source and was not observed in a live ComfyUI run. Direction:
  misses.
  - pytest: `tests/test_models_lock.py::test_lora_docs_explain_path_cache_versioning`
