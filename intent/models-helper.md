# Models helper
format: 1
subject: apps/api/src/waifu_api/models_helper.py
subject: apps/api/tests/test_models_helper.py

## Commitments
- The app has a limited helper service that runs only when needed and acts only on models
  listed in the lock, following 「只做模型下載（lock 列出的） (Recommended)」.
  - pytest: `apps/api/tests/test_models_helper.py::test_download_runs_through_the_engine_and_returns_closed_state_values`
  - pytest: `apps/api/tests/test_models_helper.py::test_routes_return_only_the_whitelisted_row_and_lock_digest`

- The helper downloads and verifies checkpoint, LoRA and tagger rows into `checkpoints/`,
  `loras/` and `taggers/` under the models folder, one map shared with the api's Models rows;
  other kinds fail closed as unsupported.
  This is a coordinator call, not an owner decision.
  A tagger the user locks must reach the folder the api reads it from.
  - pytest: `apps/api/tests/test_models_helper.py::test_tagger_files_download_and_verify_into_the_taggers_directory`
  - pytest: `apps/api/tests/test_models_engine.py::test_unsupported_kind_fails_closed`
- The helper downloads and verifies a detector row into `ultralytics/bbox/` or
  `ultralytics/segm/` under the models folder by its `detector_type`, creating each missing
  folder and refusing a symbolic link at any level of that path.
  This is a coordinator call, not an owner decision.
  Impact Subpack reads detectors only from those folders, and the deeper path must be held to the
  same no-link rule as the single-level kind folders.
  - pytest: `apps/api/tests/test_models_helper.py::test_detector_files_download_and_verify_into_their_type_directories`
  - pytest: `apps/api/tests/test_models_helper.py::test_a_linked_ultralytics_directory_is_refused`

- Every helper route requires a configured, stripped printable ASCII admin token of at least
  24 characters and compares the single supplied value in constant time; an unconfigured
  token denies all routes with admin token is not configured.
  This is a coordinator call, not an owner decision.
  ComfyUI custom nodes share the network, so service discovery alone does not grant access.
  - pytest: `apps/api/tests/test_models_helper.py::test_admin_token_configuration_is_checked_on_every_route`
  - pytest: `apps/api/tests/test_models_helper.py::test_missing_wrong_and_duplicate_headers_are_rejected_on_every_route`

- Model routes accept only lock-listed bare filenames and never accept a URL or filesystem path.
  This is a coordinator call, not an owner decision.
  The engine's write targets come from the lock, so a caller cannot redirect it to another host or path.
  - pytest: `apps/api/tests/test_models_helper.py::test_unknown_and_path_like_names_are_not_models`

- Each returned row contains only filename, kind, lock size, engine state, active operation,
  lock digest, download progress, closed reason, needs_token, and downloadable; URLs, hashes,
  paths, exception text, auth names, and headers are never returned.
  This is a coordinator call, not an owner decision.
  The UI needs the active action and the effective inventory identity with display state and
  progress, but not the engine's signed endpoint or credentials.
  - pytest: `apps/api/tests/test_models_helper.py::test_routes_return_only_the_whitelisted_row_and_lock_digest`
  - pytest: `apps/api/tests/test_models_helper.py::test_download_credential_is_never_returned_or_logged`

- A concurrent operation returns 409 busy, and a download of an already present model
  returns 409 already_present.
  This is a coordinator call, not an owner decision.
  The engine allows one operation at a time and does not need a queue at the HTTP boundary.
  - pytest: `apps/api/tests/test_models_helper.py::test_download_and_verify_conflicts_are_single_flight`
  - pytest: `apps/api/tests/test_models_helper.py::test_already_present_download_returns_409`
- Verifying a model that has no final file returns 409 not_present and starts no operation.
  This is a coordinator call, not an owner decision.
  A verification of nothing would report a misleading size failure; the caller is told to download first.
  - pytest: `apps/api/tests/test_models_helper.py::test_verify_of_a_model_without_a_file_is_a_conflict`

- The model-list response includes the framed SHA-256 digest of the repository lock and optional user lock bytes.
  This is a coordinator call, not an owner decision.
  Labels, presence states, byte lengths and contents identify the effective inventory without returning lock secrets.
  - pytest: `apps/api/tests/test_models_helper.py::test_routes_return_only_the_whitelisted_row_and_lock_digest`
  - pytest: `apps/api/tests/test_models_helper.py::test_main_builds_from_environment_and_serves_on_helper_port`
  - pytest: `apps/api/tests/test_config_layers.py::test_lock_digest_frames_absent_empty_and_nonempty_user_files`
  - pytest: `apps/api/tests/test_config_layers.py::test_effective_lock_reads_each_present_lock_file_once`

- The helper exits only after the idle interval has elapsed from the later of the last
  authorized mutating request and the last operation end, and only when the engine is not busy.
  GET requests do not reset the idle clock.
  This is a coordinator call, not an owner decision.
  A long transfer must leave its final in-memory state available for a full idle interval.
  - pytest: `apps/api/tests/test_models_helper.py::test_authorized_mutating_requests_reset_the_idle_monitor`
  - pytest: `apps/api/tests/test_models_helper.py::test_idle_monitor_stays_alive_while_the_engine_is_busy`
  - pytest: `apps/api/tests/test_models_helper.py::test_idle_monitor_waits_for_a_full_interval_after_operation_end`
  - pytest: `apps/api/tests/test_models_helper.py::test_get_requests_do_not_reset_the_idle_monitor`
  - pytest: `apps/api/tests/test_models_engine.py::test_status_records_operation_and_completion_time`

- Only authorized download, verify, and cancel requests reset the helper's idle clock;
  list and row reads do not.
  This is a coordinator call, not an owner decision.
  An unauthenticated container must not keep the root service alive, and cross-site reads
  must not extend its lifetime.
  - pytest: `apps/api/tests/test_models_helper.py::test_unauthorized_probes_do_not_reset_idle_monitor`
  - pytest: `apps/api/tests/test_models_helper.py::test_get_requests_do_not_reset_the_idle_monitor`
  - pytest: `apps/api/tests/test_models_helper.py::test_authorized_mutating_requests_reset_the_idle_monitor`
  - pytest: `apps/api/tests/test_models_helper.py::test_valid_token_unknown_model_get_does_not_reset_idle_monitor`

- The helper refuses each download, verify, or cancel request with 409 stale unless its
  `X-Lock-Digest` matches the effective lock digest it loaded, before starting or cancelling
  engine work.
  This is a coordinator call, not an owner decision.
  The api's row checks cannot prevent a mismatched helper from acting on its own stale lock.
  - pytest: `apps/api/tests/test_models_helper.py::test_mutating_routes_reject_a_stale_lock_digest_before_engine_action`

- Rows identify active work with operation `download` or `verify`, and use null when no
  operation is active.
  This is a coordinator call, not an owner decision.
  A verification uses the engine's downloading state while it runs, so the active operation
  is needed to explain that state.
  - pytest: `apps/api/tests/test_models_helper.py::test_download_and_verify_conflicts_are_single_flight`
  - pytest: `apps/api/tests/test_models_helper.py::test_verify_row_identifies_the_active_operation`

- On app shutdown, the helper cancels the engine with `discard=False` and waits for at most
  10 seconds for the active operation to stop.
  This is a coordinator call, not an owner decision.
  A stopped helper should leave a resumable part and a recorded state, not a torn write.
  - pytest: `apps/api/tests/test_models_helper.py::test_shutdown_cancels_and_waits_for_an_active_download`
  - pytest: `apps/api/tests/test_models_helper.py::test_shutdown_with_no_active_operation_is_a_noop`
  - pytest: `apps/api/tests/test_models_helper.py::test_shutdown_wait_is_bounded_when_worker_ignores_cancel`
  - pytest: `apps/api/tests/test_models_engine.py::test_wait_returns_at_its_timeout_while_the_worker_ignores_cancel`

- Compose and Swarm give models-helper a 30-second stop grace period.
  This is a coordinator call, not an owner decision.
  The period leaves time for Uvicorn to drain and the helper's bounded 10-second cancel wait.
  - pytest: `tests/test_compose.py::test_models_helper_compose_profile_and_internal_boundary`
  - pytest: `tests/test_stack.py::test_stack_models_helper_is_scaled_to_zero_and_boxed_in`
  - pytest: `tests/test_stack.py::test_stack_matches_compose_services`

- The model-download credential is read from the helper's environment and passed only to
  the engine.
  This is a coordinator call, not an owner decision.
  Its endpoint-scoped Authorization header must not cross into the UI response or logs.
  - pytest: `apps/api/tests/test_models_helper.py::test_download_credential_is_never_returned_or_logged`
  - pytest: `apps/api/tests/test_models_helper.py::test_main_builds_from_environment_and_serves_on_helper_port`

- The helper runs as the configured host UID/GID and writes to the host `models/` bind at
  `/models`; the user layer remains read-only at `/app/local`, the root filesystem stays
  read-only, and all capabilities are dropped.
  This is a coordinator call, not an owner decision.
  The helper must write into the same host inventory ComfyUI reads, and host ownership removes
  the need for DAC_OVERRIDE.
  - pytest: `tests/test_compose.py::test_models_helper_compose_mount_and_capability_mutations_are_rejected`
  - pytest: `tests/test_stack.py::test_stack_models_helper_is_scaled_to_zero_and_boxed_in`

- Compose publishes no helper port and the api has no dependency on the profiled helper.
  This is a coordinator call, not an owner decision.
  The api must start with the models profile disabled, and clients reach the helper by service name.
  - pytest: `tests/test_compose.py::test_models_helper_compose_profile_and_internal_boundary`
  - pytest: `tests/test_compose.py::test_compose_config_without_models_profile_omits_the_helper`

- The Swarm helper is deployed with zero replicas and placed on the GPU node holding the
  host models directory.
  This is a coordinator call, not an owner decision.
  Stack deployment resets the service to zero; scaling is the explicit operator action.
  - pytest: `tests/test_stack.py::test_stack_models_helper_is_scaled_to_zero_and_boxed_in`

- The helper image is ${WAIFU_IMAGE_PREFIX:-waifu-studio}/models-helper:${WAIFU_TAG:-dev}
  and is built from the api Dockerfile in compose.
  This is a coordinator call, not an owner decision.
  The image needs the api package and lock while remaining independently addressable by service name.
  - pytest: `tests/test_compose.py::test_models_helper_compose_profile_and_internal_boundary`
  - pytest: `tests/test_stack.py::test_stack_images_come_from_the_registry_variables`

- Helper errors carry codes from the api registry beside their unchanged details:
  `unknown_model`, `model_busy`, `model_already_present`, `model_not_present`,
  `models_lock_stale`, `forbidden` and `admin_token_not_configured`; its request-validation
  422s carry `validation_error` with FastAPI's unchanged detail.
  The api and helper share one error contract, and the api still maps helper replies by detail.
  - pytest: `apps/api/tests/test_models_helper.py::test_download_and_verify_conflicts_are_single_flight`
  - pytest: `apps/api/tests/test_models_helper.py::test_admin_token_configuration_is_checked_on_every_route`
  - pytest: `apps/api/tests/test_error_codes.py::test_models_helper_errors_carry_codes`
  - pytest: `apps/api/tests/test_error_raise_sites.py::test_each_raise_site_returns_its_registered_code`

## Unobserved
- On 2026-10-24, the helper image built from main ran in its compose profile as root with a
  read-only root filesystem and `DAC_OVERRIDE`. `GET /models` listed every lock row; verifying
  an existing 6.9 GB checkpoint reported progress and ended `verified`; cancelling a verify
  mid-way reported `cancelled` and then the file's own state. A present-file download answered
  409 `already_present`; after a user lock row was added, verify and cancel answered 409
  `stale`. The helper exited with code 0 after an idle interval and shut down gracefully.
  This is a coordinator call, not an owner decision.
  The observation predates the bind design and cannot show configured host UID/GID behavior. Direction: misses.
  - pytest: `tests/test_compose.py::test_models_helper_compose_profile_and_internal_boundary`
- A real multi-gigabyte download from a host through the helper's engine has not been run. The
  6.9 GB live operation on 2026-10-24 verified an existing file rather than downloading it.
  This is a coordinator call, not an owner decision.
  Live verification does not establish host transfer behavior or progress for a real download.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_helper.py::test_download_runs_through_the_engine_and_returns_closed_state_values`
  - pytest: `apps/api/tests/test_models_engine.py::test_downloading_state_and_status_are_safe_during_a_held_stream`
- Swarm's handling of cap_add and read_only has not been observed because the stack has
  never been deployed. Direction: misses.
  - pytest: `tests/test_stack.py::test_stack_models_helper_is_scaled_to_zero_and_boxed_in`
- security_opt cannot be expressed in the stack service. Direction: misses.
  - pytest: `tests/test_stack.py::test_stack_models_helper_is_scaled_to_zero_and_boxed_in`
- The helper trusts any container on the compose network that holds its admin token.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_helper.py::test_helper_token_check_does_not_check_host_or_origin`
- A model written by the helper is owned by the configured host UID/GID. The ownership has not been observed with a live bind mount. Direction: misses.
  This is a coordinator call, not an owner decision.
  The stack structure tests cannot prove host filesystem ownership at runtime.
  - pytest: `tests/test_compose.py::test_models_helper_compose_mount_and_capability_mutations_are_rejected`
  - pytest: `apps/api/tests/test_models_helper.py::test_download_runs_through_the_engine_and_returns_closed_state_values`
- A SIGKILL or power cut leaves a `.part` file at its last flushed prefix, and the resume path
  re-hashes it.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_helper.py::test_shutdown_cancels_and_waits_for_an_active_download`
  - pytest: `apps/api/tests/test_models_engine.py::test_resume_206_hashes_part_and_checks_requested_offset`
- Uvicorn's own graceful-shutdown timeout is not configured.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_helper.py::test_main_builds_from_environment_and_serves_on_helper_port`
- The final fsync of a large model file cannot be interrupted once the filesystem call begins.
  This is a coordinator call, not an owner decision.
  The shutdown cancel wait cannot stop a blocking fsync already in progress.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_engine.py::test_part_is_fsynced_before_atomic_replace`
- Failure and verified state remain in memory and disappear after the helper exits; the idle
  interval after operation end only delays that loss.
  This is a coordinator call, not an owner decision.
  The helper has no durable state store for operation outcomes.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_helper.py::test_idle_monitor_waits_for_a_full_interval_after_operation_end`
