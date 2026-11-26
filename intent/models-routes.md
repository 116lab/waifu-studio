# Models routes
format: 1
subject: apps/api/src/waifu_api/models_client.py
subject: apps/api/src/waifu_api/models_routes.py
subject: apps/api/tests/test_models_routes.py

## Commitments

- The api offers model download and verification only for models in its lock, through the
  limited helper, following 「只做模型下載（lock 列出的） (Recommended)」.
  - pytest: `apps/api/tests/test_models_routes.py::test_unknown_model_is_rejected_before_any_helper_request`
  - pytest: `apps/api/tests/test_models_routes.py::test_models_rows_come_from_lock_and_mark_enabled_checkpoint_and_lora_needed`
- `GET /models` returns a strict whitelist built from the api's lock. The helper supplies
  only validated state, active operation, and progress; each helper row carries the effective
  lock digest. The response never includes download URLs, hashes,
  paths, helper URLs, admin tokens, helper bodies or exception text.
  This is a coordinator call, not an owner decision.
  The page needs display metadata and download progress without exposing helper or download credentials.
  - pytest: `apps/api/tests/test_models_routes.py::test_models_get_response_uses_lock_whitelist_for_hostile_helper_reply`
  - pytest: `apps/api/tests/test_models_routes.py::test_model_rows_preserve_active_operation_for_a_synthetic_model`
  - pytest: `apps/api/tests/test_models_routes.py::test_model_action_row_is_lock_whitelisted_and_does_not_echo_helper_body`
  - pytest: `apps/api/tests/test_models_routes.py::test_model_action_success_row_has_exact_api_key_set`
- The read page checks the allowed Host and principal but needs no admin token; every write
  checks Host, Origin, Sec-Fetch-Site, the configured token and the supplied token, plus
  the principal.
  This is a coordinator call, not an owner decision.
  A model inventory is safe to read on the allowed host, while starting or cancelling work requires the full guard.
  - pytest: `apps/api/tests/test_models_routes.py::test_get_models_requires_host_but_no_admin_token`
  - pytest: `apps/api/tests/test_models_routes.py::test_every_models_write_guard_rejects_before_helper_request`
  - pytest: `apps/api/tests/test_models_routes.py::test_models_routes_use_the_principal_dependency`
- Model download, verification and cancel operations go through the helper; the api makes
  no writes to the host models directory.
  This is a coordinator call, not an owner decision.
  The helper owns writes to the shared host folder and is limited to lock-listed files.
  - pytest: `apps/api/tests/test_models_routes.py::test_helper_client_forwards_only_token_and_uses_fixed_paths`
  - pytest: `apps/api/tests/test_models_routes.py::test_models_rows_come_from_lock_and_mark_enabled_checkpoint_and_lora_needed`
- Helper replies map through closed results: 202 or 200 with a valid row, allowlisted 409
  codes including stale, 404 unknown model, 403 rejected, and unreachable for every other
  answer.
  This is a coordinator call, not an owner decision.
  The browser receives stable error codes and never receives helper bodies or exception details.
  - pytest: `apps/api/tests/test_models_routes.py::test_model_action_helper_errors_map_to_closed_api_results`
  - pytest: `apps/api/tests/test_models_routes.py::test_get_models_reports_helper_failure_and_staleness_as_data`
- The client uses only fixed helper paths and validates a filename against the api lock
  before constructing its URL; it percent-encodes that filename and forwards no browser
  header, only the configured X-Admin-Token and the api's X-Lock-Digest on writes.
  This is a coordinator call, not an owner decision.
  A caller cannot choose a helper endpoint or pass browser credentials across the service boundary.
  - pytest: `apps/api/tests/test_models_routes.py::test_helper_client_forwards_only_token_and_uses_fixed_paths`
  - pytest: `apps/api/tests/test_models_routes.py::test_browser_headers_are_not_forwarded_to_the_helper`
  - pytest: `apps/api/tests/test_models_routes.py::test_helper_filename_is_validated_and_url_encoded`
  - pytest: `apps/api/tests/test_models_routes.py::test_unknown_model_is_rejected_before_any_helper_request`
- The api routes accept only a lock filename or the cancel `discard` flag; they accept no
  download URL, filesystem path or request body.
  This is a coordinator call, not an owner decision.
  Restricting inputs keeps the browser from selecting a helper destination or write target.
  - pytest: `apps/api/tests/test_models_routes.py::test_models_write_routes_reject_request_bodies`
  - pytest: `apps/api/tests/test_models_routes.py::test_get_models_rejects_a_request_body`
  - pytest: `apps/api/tests/test_models_routes.py::test_cancel_forwards_only_discard_and_returns_cancelled`
- The helper client uses one-second connect and pool timeouts, three-second read and write
  timeouts, and does not follow redirects.
  This is a coordinator call, not an owner decision.
  A helper outage or redirect must not make the api wait indefinitely or follow an unexpected destination.
  - pytest: `apps/api/tests/test_models_routes.py::test_helper_client_uses_environment_and_bounded_timeouts_without_redirects`
- The api compares the helper's top-level and per-row lock digests with the framed digest
  returned by its effective lock loader; a different digest marks the helper stale. Each
  write also sends that expected digest, and the helper refuses stale writes before acting.
  This is a coordinator call, not an owner decision.
  The framed repository and optional user lock bytes identify whether the running helper
  and api loaded the same inventory, including before an action starts.
  - pytest: `apps/api/tests/test_models_routes.py::test_api_lock_digest_uses_the_framed_effective_lock`
  - pytest: `apps/api/tests/test_models_routes.py::test_get_models_reports_helper_failure_and_staleness_as_data`
  - pytest: `apps/api/tests/test_models_routes.py::test_model_action_rejects_a_helper_row_with_a_stale_digest`
  - pytest: `apps/api/tests/test_models_helper.py::test_mutating_routes_reject_a_stale_lock_digest_before_engine_action`
  - pytest: `apps/api/tests/test_config_layers.py::test_full_user_layer_flows_through_api_required_models_and_helper_main`
- The helper field is reachable, stale, rejected or unreachable; only a reachable helper
  with matching top-level and row digests supplies model state, active operation, progress,
  reason and busy status.
  This is a coordinator call, not an owner decision.
  Every locked model stays visible while the helper is down or stale.
  - pytest: `apps/api/tests/test_models_routes.py::test_get_models_reports_helper_failure_and_staleness_as_data`
  - pytest: `apps/api/tests/test_models_routes.py::test_models_get_response_uses_lock_whitelist_for_hostile_helper_reply`
- `GET /models` reports `stale` whenever the helper's top-level lock digest differs, whatever
  the row set; every row is still shape-validated, and no rows from a stale reply are used.
  This is a coordinator call, not an owner decision.
  A different effective lock digest establishes that the helper and api loaded different
  inventories, so comparing their row sets must not mislabel the helper as unreachable.
  - pytest: `apps/api/tests/test_models_routes.py::test_get_models_reports_helper_failure_and_staleness_as_data`
  - pytest: `apps/api/tests/test_models_routes.py::test_models_list_reports_stale_helper_with_extra_row`
  - pytest: `apps/api/tests/test_models_routes.py::test_models_list_reports_stale_helper_with_missing_row`
  - pytest: `apps/api/tests/test_models_routes.py::test_models_list_rejects_different_row_set_with_matching_digest`
  - pytest: `apps/api/tests/test_models_routes.py::test_models_list_rejects_malformed_row_with_different_digest`

- Model route errors carry codes beside their unchanged fixed details: `model_busy`,
  `model_already_present`, `model_not_present`, `models_lock_stale`, `unknown_model`,
  `helper_rejected`, `helper_unreachable` and `request_body_not_allowed`. The client accepts a
  helper conflict body with or without its code and still reads only its allowlisted detail.
  The web client will choose a message per locale by code while existing clients read `detail`.
  - pytest: `apps/api/tests/test_models_routes.py::test_model_action_helper_errors_map_to_closed_api_results`
  - pytest: `apps/api/tests/test_error_codes.py::test_models_route_errors_carry_codes`

## Unobserved

- Host and Origin checks were tested with synthetic headers, not a real browser through the
  real gateway. Direction: misses.
  - pytest: `apps/api/tests/test_models_routes.py::test_every_models_write_guard_rejects_before_helper_request`
  - pytest: `tests/test_compose.py::test_models_gateway_forwards_guard_headers_in_both_locations`
- On 2026-10-24, the api reached the real helper: `GET /models` listed every lock row,
  including a user-layer row requiring a token. `POST verify` of an existing checkpoint
  reported progress and ended `verified`; a mid-way cancellation returned `cancelled`, a
  present-file download returned 409 `already_present`, and a lock change after helper
  startup made verify and cancel return 409 `stale`.
  This is a coordinator call, not an owner decision.
  The live route check covers these operations; the browser page remains unobserved.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_routes.py::test_helper_client_forwards_only_token_and_uses_fixed_paths`
- The Models page has not been driven in a browser against the live helper; the live API calls
  on 2026-10-24 do not exercise browser polling or rendering.
  This is a coordinator call, not an owner decision.
  The route tests do not establish the page's behavior with live helper responses.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_routes.py::test_helper_client_forwards_only_token_and_uses_fixed_paths`
- The shared Host guard covers every api route except GET /health. Tests use synthetic
  headers and have not exercised a real DNS-rebinding page through a browser and gateway.
  Direction: misses.
  This is a coordinator call, not an owner decision.
  The live browser and gateway path have not been exercised.
  - pytest: `apps/api/tests/test_admin.py::test_every_api_route_rejects_foreign_host_before_validation`
  - pytest: `apps/api/tests/test_models_routes.py::test_existing_read_routes_reject_foreign_hosts`
- The admin token is shared between api and helper and is exposed in both environments.
  Direction: misses.
  - pytest: `tests/test_compose.py::test_api_has_model_helper_environment`
  - pytest: `tests/test_compose.py::test_models_helper_compose_profile_and_internal_boundary`
  - pytest: `tests/test_stack.py::test_stack_api_model_helper_environment_is_configured`
- The digest compares framed file bytes, not semantic lock contents. Direction: misses.
  - pytest: `apps/api/tests/test_models_routes.py::test_api_lock_digest_uses_the_framed_effective_lock`
