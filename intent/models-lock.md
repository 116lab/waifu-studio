# Model lock
format: 1
subject: models.lock.yaml
subject: apps/api/src/waifu_api/models_lock.py
subject: tests/test_models_lock.py

## Commitments
- Loading the model lock rejects a `source_url` unless it starts with `http://` or
  `https://` and parses as an http(s) URL with a non-empty host (netloc), with an error
  naming the required prefixes and host.
  This is a coordinator call, not an owner decision.
  The web uses this value for the Model card link, so rejecting other schemes at
  the source prevents javascript or data links from reaching the rendered notice.
  Requiring a host also prevents a model card link with no destination.
  - pytest: `tests/test_models_lock.py::test_load_lock_rejects_non_http_source_urls`
  - pytest: `tests/test_models_lock.py::test_load_lock_accepts_http_source_urls`
- A model cannot enter the lock without a non-empty `license` and `source_url`, so its licence
  can be looked up before any distribution.
  This is a coordinator call, not an owner decision.
  Without licence and source metadata, operators cannot review the model's terms or identify its origin before distribution.
  - pytest: `tests/test_models_lock.py::test_every_entry_has_license_and_source_url`
- Every checkpoint a workflow loads appears in the lock, so no workflow loads a checkpoint
  whose licence and source are unrecorded.
  This is a coordinator call, not an owner decision.
  The api derives a workflow's checkpoint from the graph, so the lock must hold the metadata for every checkpoint that graph can load.
  - pytest: `tests/test_models_lock.py::test_workflow_checkpoints_are_locked`
- Each checkpoint lists every workflow that loads it in `required_by`.
  This is a coordinator call, not an owner decision.
  Keeping the declared consumers in the lock makes its workflow inventory complete in both directions.
  - pytest: `tests/test_models_lock.py::test_workflow_checkpoints_are_locked`
  - pytest: `tests/test_models_lock.py::test_checkpoint_required_by_must_list_each_workflow`
- `models.lock` locks LoRAs, following 「照建議」.
  - pytest: `tests/test_scripts.py::test_fetch_models_routes_checkpoints_and_loras_to_kind_directories`
  - pytest: `tests/test_models_lock.py::test_lora_required_by_names_known_workflows_without_a_workflow_loader`
- The workflow inventory assertion accepts a LoRA `required_by` list containing only known
  workflow names without requiring any workflow node to load the LoRA.
  This is a coordinator call, not an owner decision.
  The assertion validates names only; it does not prove actual LoRA use or possible selection.
  - pytest: `tests/test_models_lock.py::test_lora_required_by_names_known_workflows_without_a_workflow_loader`
- `ModelLockEntry.filename` matches `^[A-Za-z0-9][A-Za-z0-9._+-]*$`.
  This is a coordinator call, not an owner decision.
  Lock filenames are used as filesystem paths and fetch-script arguments.
  - pytest: `tests/test_models_lock.py::test_load_lock_rejects_non_bare_filenames`
  - pytest: `tests/test_models_lock.py::test_lock_filenames_match_ascii_safe_pattern`
- The effective lock rejects token-authenticated rows whose parsed download hostnames differ,
  comparing case-insensitively and ignoring ports; the error identifies both rows and hosts.
  This is a coordinator call, not an owner decision.
  One environment token is safe only when all rows that declare it target the same host.
  - pytest: `apps/api/tests/test_config_layers.py::test_effective_lock_rejects_token_rows_for_multiple_download_hosts`
  - pytest: `apps/api/tests/test_config_layers.py::test_effective_lock_accepts_one_token_host_and_unauthenticated_other_hosts`
- Effective model lock entries have unique `(filename, kind)` pairs, and filenames are unique
  across kinds and layers.
  This is a coordinator call, not an owner decision.
  The preset loader, helper and enabled-only model selection key models by filename, so a
  repository and user row with the same name cannot be silently combined.
  - pytest: `tests/test_models_lock.py::test_model_lock_entries_have_unique_filenames_and_kinds`
  - pytest: `apps/api/tests/test_config_layers.py::test_user_lock_name_collision_names_both_layers`
- Script rows use the column order `filename size min_vram sha256 source_url kind download_url download_auth`.
  This is a coordinator call, not an owner decision.
  Bash treats tabs as IFS whitespace and collapses an empty middle column, so `kind` must come
  before the optional `download_url`; `download_auth` is last so the existing columns do not move.
  - pytest: `tests/test_scripts.py::test_model_lock_rows_emit_download_auth_as_the_last_column`
  - pytest: `tests/test_scripts.py::test_model_lock_reader_handles_empty_repository_and_unquotes_yaml_values`
- `fetch-models.sh` fails closed when `kind` is missing or unsupported, naming the filename
  and kind instead of routing the file to checkpoints.
  This is a coordinator call, not an owner decision.
  A bad or absent kind must not put a model in the wrong ComfyUI directory.
  - pytest: `tests/test_scripts.py::test_fetch_models_fails_closed_for_unsupported_or_missing_kind`
- A lock entry may give a `download_url`; the field is optional, so existing entries stay
  valid.
  This is a coordinator call, not an owner decision.
  Some lock rows describe local files or provenance rather than a fetchable endpoint, so the URL must remain optional.
  - pytest: `tests/test_models_lock.py::test_download_url_is_optional`

- A present `download_url` must be an HTTPS URL with a host and no userinfo.
  This is a coordinator call, not an owner decision.
  Download endpoints become request targets, so embedded user credentials and insecure
  schemes are rejected when the lock is loaded.
  - pytest: `tests/test_models_lock.py::test_download_url_requires_https_host_without_userinfo`
  - pytest: `tests/test_models_lock.py::test_download_url_accepts_https_host_without_userinfo`

- `download_auth` is optional and accepts only `token`; when present, the row must have an
  HTTPS `download_url` with a host.
  This is a coordinator call, not an owner decision.
  A credential must have a declared secure destination and must not be sent over HTTP.
  - pytest: `tests/test_models_lock.py::test_download_auth_accepts_only_token`
  - pytest: `tests/test_models_lock.py::test_download_auth_requires_https_download_url_with_host`

- An imported LoRA's source_url identifies its origin, and its download_url may be empty.
  This is a coordinator call, not an owner decision.
  A model-card or repository page records provenance without requiring a direct file endpoint; a locally held LoRA need not be fetched.
  - pytest: `tests/test_scripts.py::test_lock_add_appends_a_lora_entry_in_parser_layout_and_preserves_old_bytes`
  - pytest: `tests/test_scripts.py::test_lock_add_quotes_license_and_urls_as_yaml_single_quoted_scalars`
- A WD14 tagger is locked as two rows of `kind: tagger`: its `.onnx` model and its `.csv`
  tags, the model row naming the CSV row's filename in `tags_csv`. A tagger file name ends in
  `.onnx` or `.csv`; only a tagger model has `tags_csv`, and it must name a tagger `.csv` row of
  the same lock; a CSV row no model names is refused; at most one tagger model may be locked.
  This is a coordinator call, not an owner decision.
  Two rows keep one file per row, so size, sha256, source, licence and download address,
  the helper's per-file download and verify, the Models table and the line-based script reader
  work for the CSV unchanged; one row with a companion file would need a second set of each
  of those fields. One tagger keeps the api's choice unambiguous.
  - pytest: `tests/test_models_lock.py::test_tagger_model_names_a_tags_csv_row_of_the_same_lock`
  - pytest: `tests/test_models_lock.py::test_tags_csv_belongs_to_tagger_models_only`
  - pytest: `tests/test_models_lock.py::test_effective_lock_loads_a_user_tagger_pair`
- A tagger row has no `min_vram`, since it runs on the api's CPU, and needs a `sha256`, since
  the api checks the file before loading it; every other kind still needs a positive
  `min_vram`. Its script row leaves `min_vram` empty, which `doctor` skips.
  This is a coordinator call, not an owner decision.
  - pytest: `tests/test_models_lock.py::test_tagger_kind_needs_sha256_and_no_min_vram_while_others_need_min_vram`
- The repository lock names no tagger; the README documents the two files and a row template
  that loads, and names no model, source or address.
  This is a coordinator call, not an owner decision.
  The project includes, distributes, recommends and checks no model.
  - pytest: `tests/test_models_lock.py::test_repository_lock_names_no_tagger`
  - pytest: `tests/test_models_lock.py::test_readme_documents_the_tagger_format_and_a_row_template_that_loads`
- `fetch-models.sh` puts tagger rows in `models/taggers/`, as the helper does.
  This is a coordinator call, not an owner decision.
  `--all` would otherwise fail on a tagger row the user locked.
  - pytest: `tests/test_scripts.py::test_fetch_models_routes_tagger_files_to_the_taggers_directory`
- A region detector is a row of `kind: detector`, which the owner answered
  「同意 (Recommended)」 to as a new model kind the user registers in `local/`. Its
  `detector_type`, `bbox` or `segm`, is a field only a detector has; its file name ends in `.pt`,
  and it needs a `sha256` and a positive `min_vram`.
  This is a coordinator call, not an owner decision, beyond the new kind.
  The type picks the folder Impact Subpack reads (`ultralytics/bbox` or `ultralytics/segm`) and
  so the name a workflow gives it; a file name does not reliably say whether a model also finds
  masks. A `.pt` file is a pickle that ComfyUI runs as it loads it, so the exact bytes are pinned
  for the api, the helper, fetch and doctor to check. A detector runs on the GPU inside ComfyUI like every
  other kind but a tagger, so it states its own VRAM need.
  - pytest: `tests/test_models_lock.py::test_detector_kind_names_its_type_a_pt_file_a_sha256_and_min_vram`
  - pytest: `tests/test_models_lock.py::test_detector_type_belongs_to_detectors_only`
  - pytest: `tests/test_models_lock.py::test_effective_lock_loads_a_user_detector`
  - pytest: `tests/test_scripts.py::test_doctor_deep_checks_each_detector_in_its_type_folder`
  - pytest: `apps/api/tests/test_detail.py::test_a_detector_file_must_be_the_one_its_lock_row_pins_before_anything_is_sent`
- The repository lock names no detector; the README documents the detector row, its type and
  folders and a row template that loads, and names no model, source or address.
  This is a coordinator call, not an owner decision.
  The project includes, distributes, recommends and checks no model.
  - pytest: `tests/test_models_lock.py::test_repository_lock_names_no_detector`
  - pytest: `tests/test_models_lock.py::test_readme_documents_the_detector_format_and_a_row_template_that_loads`
- `fetch-models.sh` puts a detector row in `models/ultralytics/bbox/` or
  `models/ultralytics/segm/` by its type, as the helper does; the script's row reader carries the
  type in the kind column, as `detector:bbox` or `detector:segm`, and `make up` creates both
  folders.
  This is a coordinator call, not an owner decision.
  The line-based row keeps its column count, so every other reader of it is unchanged.
  - pytest: `tests/test_scripts.py::test_fetch_models_routes_detector_files_by_their_type`
  - pytest: `tests/test_stack.py::test_make_up_builds_the_helper_before_starting_services`
## Judgment
- `sha256` may be null until a download script records it; a non-null value must be 64 hex
  characters. Requiring the hash now would force model-download automation, which is out of
  scope for the bootstrap.
  This is a coordinator call, not an owner decision.
  - pytest: `tests/test_models_lock.py::test_sha256_is_null_or_hex`

## Unobserved
- The values of `license`, `source_url`, `min_vram` and `tested_on` are written by a human.
  `source_url` is checked for presence and an http(s) scheme with a host, not for truth.
  The other values are checked for presence, not for truth. Direction: misses.
  - pytest: `tests/test_models_lock.py::test_every_entry_has_license_and_source_url`
  - pytest: `tests/test_models_lock.py::test_every_entry_has_min_vram_and_tested_on`
  - pytest: `tests/test_models_lock.py::test_load_lock_rejects_non_http_source_urls`
  - pytest: `tests/test_models_lock.py::test_load_lock_accepts_http_source_urls`
- LoRAs named by presets are matched against the lock by the preset check. The workflow guard
  forbids a LoRA loader in workflow files; a VAE or other model a workflow loads is not required
  to be locked. Direction: misses.
  - pytest: `tests/test_workflows.py::test_lora_loaders_are_absent_from_workflow_files`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_unlocked_lora`
- `lock-add.sh` checks filename, size and hash without verifying that a file is loadable as a LoRA. Direction: misses.
  This is a coordinator call, not an owner decision.
  The add command validates metadata and file integrity; ComfyUI owns runtime loading.
  - pytest: `tests/test_scripts.py::test_lock_add_appends_a_lora_entry_in_parser_layout_and_preserves_old_bytes`
  - pytest: `tests/test_scripts.py::test_lock_add_uses_real_sha256sum_when_not_stubbed`
- Per-host download credentials are not supported; token-authenticated rows for more than one
  host are rejected until per-host variables are designed.
  This is a coordinator call, not an owner decision.
  A single `WAIFU_MODELS_DOWNLOAD_TOKEN` cannot safely serve credentials for different hosts.
  Direction: other: deliberate limit.
  - pytest: `apps/api/tests/test_config_layers.py::test_effective_lock_rejects_token_rows_for_multiple_download_hosts`
