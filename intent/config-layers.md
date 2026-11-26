# Configuration layers
format: 1
subject: local/README.md
subject: local/.gitignore
subject: .dockerignore
subject: apps/api/Dockerfile
subject: apps/web/Dockerfile
subject: infra/comfyui/Dockerfile
subject: apps/api/src/waifu_api/layers.py
subject: apps/api/src/waifu_api/models_lock.py
subject: apps/api/src/waifu_api/workflows.py
subject: apps/api/src/waifu_api/presets.py
subject: apps/api/src/waifu_api/app.py
subject: apps/api/src/waifu_api/models_helper.py
subject: conftest.py
subject: apps/api/tests/test_config_layers.py
subject: apps/api/tests/test_user_layer_contract.py
subject: scripts/*.sh
subject: compose.yaml
subject: stack.yaml
subject: .env.example
subject: tests/test_scripts.py
subject: tests/test_compose.py
subject: tests/test_stack.py
subject: tests/test_models_lock.py
subject: README.md
subject: docs/adding-models.md
subject: docs/examples/checkpoint/*
subject: apps/api/tests/test_docs_examples.py

## Commitments
- The user layer is a tracked directory containing only its README and .gitignore in git.
  This is a coordinator call, not an owner decision.
  A login-gated URL, licence text or trained LoRA's name belongs to the user and must not reach the repository by accident; tracking the directory gives fresh clones its mount point and lets a bind mount use a user-owned host directory.
  - pytest: `tests/test_repo_hygiene.py::test_local_directory_tracks_only_scaffolding`
- The local ignore file excludes deployment, lock, preset, workflow and other user files while allowing the README and .gitignore; the root ignore file leaves local/ available.
  This is a coordinator call, not an owner decision.
  User-layer definitions need local storage, while the tracked root directory provides a bind-mount target in a fresh clone.
  - pytest: `tests/test_repo_hygiene.py::test_local_user_content_is_ignored_except_scaffolding`
  - pytest: `tests/test_repo_hygiene.py::test_root_gitignore_leaves_local_directory_visible`
- The image build never contains the user layer: .dockerignore excludes local, and COPY or ADD sources in apps/ and infra/ do not use the repository root or local/.
  This is a coordinator call, not an owner decision.
  A future broad image copy must not carry user notes or user model names into a built image.
  - pytest: `tests/test_comfyui_build.py::test_user_layer_is_excluded_from_image_context_and_copy_sources`
- The local README states that WAIFU_MODELS_DOWNLOAD_TOKEN never lives in the user layer.
  This is a coordinator call, not an owner decision.
  The download token grants access to private sources, so it stays outside user content.
  - pytest: `tests/test_repo_hygiene.py::test_local_readme_keeps_download_token_outside_layer`
- 「config應該要有切分方案」 API configuration combines a repository layer with an optional user layer; overlapping lock filenames, preset names, or workflow names fail instead of overriding one another.
  - pytest: `apps/api/tests/test_config_layers.py::test_full_user_layer_flows_through_api_required_models_and_helper_main`
  - pytest: `apps/api/tests/test_config_layers.py::test_user_lora_required_by_is_validated_with_the_merged_registry`
  - pytest: `apps/api/tests/test_config_layers.py::test_user_lock_name_collision_names_both_layers`
  - pytest: `apps/api/tests/test_config_layers.py::test_user_preset_name_collision_is_an_error`
  - pytest: `apps/api/tests/test_config_layers.py::test_user_workflow_name_collision_is_an_error`
- The API reads the user layer only when WAIFU_LOCAL_DIR is set and non-empty; otherwise the library uses the repository layer alone. A configured missing, non-directory, or unreadable layer path fails startup with the path.
  This is a coordinator call, not an owner decision.
  Keeping the library default off prevents host-side calls from accidentally depending on local files, while a configured bad path must not silently disable the user's configuration.
  - pytest: `apps/api/tests/test_config_layers.py::test_user_layer_is_off_by_default_and_explicit_directory_is_read`
  - pytest: `apps/api/tests/test_config_layers.py::test_bad_waifu_local_dir_fails_closed`
  - pytest: `apps/api/tests/test_config_layers.py::test_missing_and_malformed_user_lock_are_startup_errors`
- A loader argument is used as supplied and does not add the user layer for that part; each omitted part resolves through its effective repository and user layers.
  This is a coordinator call, not an owner decision.
  Explicit paths are used by callers that need a fixed fixture or an isolated inventory.
  - pytest: `apps/api/tests/test_config_layers.py::test_explicit_loader_arguments_are_used_as_is`
- Lock filename, preset name, and workflow name collisions between layers stop loading and identify both source layers and paths. Workflow API and contract files must pair inside the same layer.
  This is a coordinator call, not an owner decision.
  Silently choosing one same-named definition would make the API and helper disagree about the selected model or graph.
  - pytest: `apps/api/tests/test_config_layers.py::test_user_lock_name_collision_names_both_layers`
  - pytest: `apps/api/tests/test_config_layers.py::test_user_preset_name_collision_is_an_error`
  - pytest: `apps/api/tests/test_config_layers.py::test_user_workflow_name_collision_is_an_error`
  - pytest: `apps/api/tests/test_config_layers.py::test_user_workflow_files_must_be_paired_within_the_layer`
  - pytest: `apps/api/tests/test_config_layers.py::test_unknown_files_inside_user_workflows_are_strict`
  - pytest: `apps/api/tests/test_config_layers.py::test_user_workflow_contract_validation_names_its_layer_and_path`
- Existing preset, checkpoint, LoRA, required_by, workflow contract, and LoRA-chain validation applies after repository and user definitions are combined.
  This is a coordinator call, not an owner decision.
  A user preset must satisfy the same contracts as a repository preset and may use rows from either lock layer.
  - pytest: `apps/api/tests/test_config_layers.py::test_full_user_layer_flows_through_api_required_models_and_helper_main`
  - pytest: `apps/api/tests/test_config_layers.py::test_user_lora_required_by_is_validated_with_the_merged_registry`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_lora_missing_required_workflow`
  - pytest: `tests/test_workflows.py::test_lora_chain_rejects_undeclared_source_consumer`
  - pytest: `apps/api/tests/test_config_layers.py::test_user_workflow_contract_validation_names_its_layer_and_path`
- A present user file that cannot be read or parsed fails with its layer and path; an empty user models.lock.yaml means zero rows. Unknown files at the user-layer root are ignored, while unexpected files inside presets/ and workflows/ fail under the same rules as the repository directories.
  This is a coordinator call, not an owner decision.
  Falling back after a broken user file could start the API with a different deployment or model inventory than the operator configured.
  - pytest: `apps/api/tests/test_config_layers.py::test_missing_and_malformed_user_lock_are_startup_errors`
  - pytest: `apps/api/tests/test_config_layers.py::test_unreadable_user_deploy_does_not_fall_back`
  - pytest: `apps/api/tests/test_config_layers.py::test_unknown_files_at_layer_root_are_ignored_but_preset_files_are_strict`
  - pytest: `apps/api/tests/test_config_layers.py::test_unknown_files_inside_user_workflows_are_strict`
- Deployment configuration resolves from an explicit argument, then non-empty WAIFU_DEPLOY_CONFIG, then local/deploy.yaml when present, then the repository deploy.yaml. The selected user deployment replaces the repository deployment.
  This is a coordinator call, not an owner decision.
  A single selected deployment gives the API one enabled list and default to validate.
  - pytest: `apps/api/tests/test_config_layers.py::test_user_deploy_replaces_repository_and_empty_env_is_unset`
  - pytest: `apps/api/tests/test_config_layers.py::test_unreadable_user_deploy_does_not_fall_back`
- The effective lock digest is SHA-256 over framed repository and user labels, presence states, byte lengths, and file bytes. Each lock file is read once and parsed from those same bytes; the API and helper use the same loader and digest.
  This is a coordinator call, not an owner decision.
  Framing distinguishes an absent user lock from an empty or populated lock, and a shared function avoids the API and helper hashing different reads.
  - pytest: `apps/api/tests/test_config_layers.py::test_lock_digest_frames_absent_empty_and_nonempty_user_files`
  - pytest: `apps/api/tests/test_config_layers.py::test_effective_lock_reads_each_present_lock_file_once`
  - pytest: `apps/api/tests/test_config_layers.py::test_api_lifespan_loads_the_effective_lock_once`
  - pytest: `apps/api/tests/test_models_helper.py::test_main_builds_from_environment_and_serves_on_helper_port`
- The effective lock rejects token-authenticated rows for multiple parsed download hostnames,
  comparing hostnames case-insensitively and ignoring ports; unauthenticated rows on another
  host do not count.
  This is a coordinator call, not an owner decision.
  One environment token cannot safely be sent to different credentialed hosts.
  - pytest: `apps/api/tests/test_config_layers.py::test_effective_lock_rejects_token_rows_for_multiple_download_hosts`
  - pytest: `apps/api/tests/test_config_layers.py::test_effective_lock_accepts_one_token_host_and_unauthenticated_other_hosts`
- One effective loader owns each default lock, workflow registry, preset definition set, and deployment path. Default-path readers in API and helper consumers go through those functions.
  This is a coordinator call, not an owner decision.
  Centralizing default resolution makes the repository and user merge rules consistent at every API entry point.
  - pytest: `apps/api/tests/test_config_layers.py::test_default_path_readers_are_confined_to_effective_loader_functions`
  - pytest: `apps/api/tests/test_config_layers.py::test_full_user_layer_flows_through_api_required_models_and_helper_main`
- 「非公開可直接下載的不在repo內定義」 Private-download credentials and user model rows belong in the user layer; lock-add.sh defaults to local/models.lock.yaml.
  This is a coordinator call, not an owner decision.
  User-specific model metadata stays with the user's definitions, and lock-add keeps new rows out of the repository by default.
  - pytest: `tests/test_scripts.py::test_lock_add_defaults_to_a_user_lock_with_models_header_and_mode_0644`
- 「我要改成預設沒模型，把模型套用寫在readme或其他教學文件」 The repository ships no model definitions, and its default deployment enables none.
  - pytest: `apps/api/tests/test_user_layer_contract.py::test_repository_layer_ships_no_model_definition`
- A WD14 tagger is a user-layer model like any other: its rows, of the `tagger` kind, go in
  `local/models.lock.yaml`, are merged with the repository lock and are read at api startup.
  This is a coordinator call, not an owner decision.
  The user chooses and is responsible for the tagger, as for every model.
  - pytest: `tests/test_models_lock.py::test_effective_lock_loads_a_user_tagger_pair`
  - pytest: `tests/test_models_lock.py::test_repository_lock_names_no_tagger`
- A region detector is a user-layer model like any other: its row, of the `detector` kind, goes
  in `local/models.lock.yaml` and is merged with the repository lock; the user chooses the
  detector and the project names none.
  This is a coordinator call, not an owner decision, applying the owner's rule that the
  repository ships no model to the owner's choice that the user picks the detector.
  - pytest: `tests/test_models_lock.py::test_effective_lock_loads_a_user_detector`
  - pytest: `tests/test_models_lock.py::test_repository_lock_names_no_detector`
- The adding-models guide ships copyable txt2img, img2img and optional inpaint, detail and mask detail workflow pairs in `docs/examples/checkpoint/`; copied and renamed pairs load through the real preset, workflow and lock readers, and doctor rejects the template's placeholder size until the user fills the actual size.
  This is a coordinator call, not an owner decision.
  With no model in the repository the guide is the only way to a first deployment, so a template that drifts from what the loaders accept would leave a new user with a stack that cannot start; an optional pair must pass the same real loaders.
  - pytest: `apps/api/tests/test_docs_examples.py::test_templates_load_through_the_real_loaders_as_the_guide_describes`
  - pytest: `apps/api/tests/test_docs_examples.py::test_documented_rename_produces_a_loadable_second_name`
  - pytest: `apps/api/tests/test_docs_examples.py::test_optional_inpaint_template_loads_through_the_real_loaders`
  - pytest: `apps/api/tests/test_docs_examples.py::test_optional_detail_template_loads_through_the_real_loaders`
  - pytest: `apps/api/tests/test_docs_examples.py::test_optional_mask_detail_template_loads_through_the_real_loaders`
  - pytest: `apps/api/tests/test_docs_examples.py::test_filled_template_row_passes_doctor_for_the_host_models_folder`
  - pytest: `apps/api/tests/test_docs_examples.py::test_template_row_fails_doctor_until_the_real_size_is_filled`
- The guide states that the project does not include, distribute, recommend or check any model, that the user is responsible for the licence of every model and LoRA used, and that the software has no warranty.
  This is a coordinator call, not an owner decision.
  Model choice and licence acceptance belong to the user, and the only place that can say so to someone who has just cloned the repository is the document that tells them how to add a model.
  - pytest: `apps/api/tests/test_docs_examples.py::test_guide_covers_every_template_and_states_who_owns_models_and_licences`
- A complete synthetic user layer exercises the public preset, workflow and lock formats through the API, fetch, doctor and lock-add paths.
  This is a coordinator call, not an owner decision.
  Synthetic definitions keep the user-layer formats and their cross-component behavior covered without shipping a model choice.
  - pytest: `apps/api/tests/test_user_layer_contract.py::test_synthetic_user_layer_crosses_api_and_script_boundaries`
- An empty deployment is valid with no default; the API returns an empty preset list and null status default, and rejects an unconfigured job request with 422.
  This is a coordinator call, not an owner decision.
  The deployment can be empty while the API remains available and gives callers a clear refusal instead of a server error.
  - pytest: `apps/api/tests/test_presets.py::test_empty_deploy_config_is_valid_and_nonempty_requires_default`
  - pytest: `apps/api/tests/test_user_layer_contract.py::test_empty_deployment_loads_and_serves_api`
- Fetch and doctor treat an empty model selection as no work and return success with an informational message; fetch also treats an empty lock as no work.
  This is a coordinator call, not an owner decision.
  An empty repository is a supported starting state.
  - pytest: `tests/test_scripts.py::test_fetch_models_empty_enabled_selection_is_a_noop`
  - pytest: `tests/test_scripts.py::test_fetch_models_empty_lock_is_a_noop`
  - pytest: `tests/test_scripts.py::test_doctor_reports_no_models_without_failing`
- The model scripts resolve unset `WAIFU_LOCAL_DIR` as `$ROOT/local`, an empty value as the user layer off, and a non-empty relative value from the repository root. They pass that effective setting to Python preset and lock readers.
  This is a coordinator call, not an owner decision.
  One directory rule keeps shell selection aligned with the api's optional user layer while keeping host defaults local to the checkout.
  - pytest: `tests/test_scripts.py::test_effective_lock_default_empty_and_explicit_local_directory`
  - pytest: `tests/test_scripts.py::test_scripts_use_the_repository_and_user_lock_layers`
- `waifu_effective_lock_rows` returns repository lock rows followed by user lock rows, and fails with both paths when filenames collide or with the path when a user lock is unreadable.
  This is a coordinator call, not an owner decision.
  Fetch, doctor and lock-add share one two-layer inventory so none silently omits or overrides a user model.
  - pytest: `tests/test_scripts.py::test_scripts_use_the_repository_and_user_lock_layers`
  - pytest: `tests/test_scripts.py::test_every_model_script_rejects_lock_collisions_and_unreadable_user_lock`
- `doctor` compares its line-reader row count with the api's parsed effective-lock count, warns when an existing user-layer file is not world-readable, and marks model lines only for user-layer models.
  This is a coordinator call, not an owner decision.
  The api container reads the mounted files as another user, and a successful awk parse must not conceal a row the Python loader accepts.
  - pytest: `tests/test_scripts.py::test_doctor_checks_python_and_awk_effective_lock_row_counts`
  - pytest: `tests/test_scripts.py::test_doctor_warns_when_user_layer_files_are_not_world_readable`
  - pytest: `tests/test_scripts.py::test_scripts_use_the_repository_and_user_lock_layers`
  - pytest: `tests/test_scripts.py::test_doctor_checkpoint_output_is_unchanged`
- `lock-add.sh` targets `local/models.lock.yaml` by default, creates a missing lock with a `models:` header and mode 0644, checks duplicate names and required workflows across both layers, and requires `--lock` when `WAIFU_LOCAL_DIR` is empty.
  This is a coordinator call, not an owner decision.
  A user-added LoRA belongs with the other user definitions and must remain readable by the api container.
  - pytest: `tests/test_scripts.py::test_lock_add_defaults_to_a_user_lock_with_models_header_and_mode_0644`
  - pytest: `tests/test_scripts.py::test_lock_add_fails_when_user_layer_is_off_without_lock_override`
  - pytest: `tests/test_scripts.py::test_lock_add_accepts_a_required_workflow_from_the_user_layer`
  - pytest: `tests/test_scripts.py::test_lock_add_lock_override_keeps_existing_temporary_lock_target`
  - pytest: `tests/test_scripts.py::test_scripts_use_the_repository_and_user_lock_layers`
  - pytest: `tests/test_scripts.py::test_every_model_script_rejects_lock_collisions_and_unreadable_user_lock`
- Compose and Swarm mount the user-layer directory read-only at `/app/local` in the api and models-helper, and pass `WAIFU_LOCAL_DIR=/app/local`. The api gets `/app/presets/deploy.yaml` as `WAIFU_DEPLOY_CONFIG` only for a non-empty host override; otherwise its precedence is user deploy then repository deploy.
  This is a coordinator call, not an owner decision.
  The directory mount follows atomic lock-file replacement, while an empty explicit deployment setting must leave the api's layer precedence active.
  - pytest: `tests/test_compose.py::test_api_mounts_the_deploy_config_read_only`
  - pytest: `tests/test_compose.py::test_models_helper_compose_mount_and_capability_mutations_are_rejected`
  - pytest: `tests/test_stack.py::test_stack_mounts_the_deploy_config`
  - pytest: `tests/test_stack.py::test_stack_matches_compose_services`
- Model lock entries reject unknown keys and hide input values in validation errors; download credentials come from the environment, and download URLs reject credential query keys.
  This is a coordinator call, not an owner decision.
  A lock file must not become a second credential store or echo a pasted secret in an API startup error.
  - pytest: `apps/api/tests/test_config_layers.py::test_user_lock_rejects_and_redacts_a_pasted_token`
  - pytest: `apps/api/tests/test_config_layers.py::test_lock_refuses_credential_query_parameters`
- The root pytest fixture gives every test a fresh empty WAIFU_LOCAL_DIR. Layer tests point the effective loaders at a temporary user directory only when intended.
  This is a coordinator call, not an owner decision.
  Hermetic defaults keep tests and subprocesses from reading private files on the developer's host.
  - pytest: `apps/api/tests/test_config_layers.py::test_hermetic_layer_functions_only_read_the_temporary_path_when_asked`
  - pytest: `apps/api/tests/test_config_layers.py::test_repository_layer_is_complete_with_layer_off_or_empty`
  - pytest: `apps/api/tests/test_config_layers.py::test_root_autouse_fixture_uses_a_fresh_empty_user_directory`

## Unobserved
- git add -f can still stage an ignored file; the tracked-files test catches it at make check, not at git add.
  This is a coordinator call, not an owner decision.
  Git lets a user deliberately override ignore rules, so the periodic tracked-file check remains necessary.
  Direction: misses.
  - pytest: `tests/test_repo_hygiene.py::test_local_directory_tracks_only_scaffolding`
- A Git hook is not used to enforce the tracked-file guard because hooks are not cloned with the repository.
  This is a coordinator call, not an owner decision.
  A fresh clone does not inherit checkout-specific hooks, so enforcement stays in make check.
  Direction: misses.
  - pytest: `tests/test_repo_hygiene.py::test_make_check_runs_lint_tests_and_plerosis`
- The user-layer file formats are a public contract. A later format change could break a user's files at startup; the complete synthetic layer is the only fixture that exercises the public formats together. Direction: misses.
  - pytest: `apps/api/tests/test_user_layer_contract.py::test_synthetic_user_layer_crosses_api_and_script_boundaries`
- User-layer model configuration changes are read at API startup and require an API restart; pack files are scanned on each request.
  This is a coordinator call, not an owner decision.
  Model catalogs remain startup snapshots while prompt modules are refreshed from current file bytes.
  Direction: misses.
  - pytest: `apps/api/tests/test_config_layers.py::test_user_layer_changes_take_effect_after_the_next_api_startup`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_content_hash_cache_observes_same_size_same_mtime_and_file_changes`
- A mistyped `WAIFU_LOCAL_DIR` can cause Docker to create the host bind source as root. Direction: misses.
  - pytest: `tests/test_compose.py::test_api_mounts_the_deploy_config_read_only`
- `doctor` warns about readability only for files that exist under the user layer when it runs; files added or changed afterward are not checked until the next run. Direction: misses.
  - pytest: `tests/test_scripts.py::test_doctor_warns_when_user_layer_files_are_not_world_readable`
