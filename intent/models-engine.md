# Models engine
format: 1
subject: apps/api/src/waifu_api/models_engine.py
subject: apps/api/tests/test_models_engine.py

## Commitments

- The engine downloads and verifies only models listed in `models.lock.yaml`, following
  「只做模型下載（lock 列出的） (Recommended)」.
  - pytest: `apps/api/tests/test_models_engine.py::test_engine_matches_shared_download_cases`

- Download requests use only the row's `download_url`; a missing URL fails with
  `no_download_url` and never falls back to `source_url`.
  This is a coordinator call, not an owner decision.
  Model-card URLs describe provenance and do not identify a file endpoint.
  - pytest: `apps/api/tests/test_models_engine.py::test_engine_matches_shared_download_cases`
  - pytest: `apps/api/tests/test_models_engine.py::test_preflight_failures_do_not_request`

- `download_auth: token` is the only condition that permits the configured token. A token must
  be printable ASCII, nonblank, unpadded, and contain no quote or backslash; unsupported values
  fail before a request. Each request gets a fresh header set. The token is sent only when the
  hop's parsed hostname matches the row hostname without case and its effective port matches
  the row's effective port (a missing HTTPS port means 443).
  This is a coordinator call, not an owner decision.
  The credential belongs to one declared endpoint and must not escape to another host or port.
  - pytest: `apps/api/tests/test_models_engine.py::test_preflight_failures_do_not_request`
  - pytest: `apps/api/tests/test_models_engine.py::test_engine_matches_shared_download_cases`
  - pytest: `apps/api/tests/test_models_engine.py::test_download_auth_is_removed_on_cross_host_redirect_and_host_match_is_exact`
  - pytest: `apps/api/tests/test_models_engine.py::test_token_never_uses_prefix_or_suffix_hostname_match`
  - pytest: `apps/api/tests/test_models_engine.py::test_token_host_comparison_ignores_case_and_refuses_a_different_port`
  - pytest: `apps/api/tests/test_models_engine.py::test_download_uses_token_snapshot_taken_at_start`

- Redirects use a manual loop with at most five request hops. Each hop must use HTTPS, a strict
  DNS name with at least two labels, no userinfo, and no IP literal. The last label must be
  alphabetic with at least two letters or an `xn--` punycode label; the private suffixes
  `local`, `localhost`, `internal`, `localdomain`, `lan` and `home.arpa` are refused without
  regard to case. Relative locations resolve against the current URL.
  This is a coordinator call, not an owner decision.
  The system resolver reads numeric shorthand such as `127.1` as an address, so a hostname must
  have a DNS suffix that cannot be interpreted as a numeric address. Refusing private suffixes
  also blocks names such as `host.docker.internal` before they can reach the local network.
  `follow_redirects=True` can follow an HTTP downgrade or private targets such as the ComfyUI
  container, and httpx can retain `Authorization` on a same-host scheme downgrade.
  - pytest: `apps/api/tests/test_models_engine.py::test_unsafe_initial_urls_are_refused`
  - pytest: `apps/api/tests/test_models_engine.py::test_global_ip_literal_is_refused_before_request`
  - pytest: `apps/api/tests/test_models_engine.py::test_unsafe_initial_dns_hosts_are_refused_before_request`
  - pytest: `apps/api/tests/test_models_engine.py::test_unsafe_redirect_urls_are_refused_before_following`
  - pytest: `apps/api/tests/test_models_engine.py::test_unsafe_redirect_dns_hosts_are_refused_before_following`
  - pytest: `apps/api/tests/test_models_engine.py::test_valid_dns_hosts_are_accepted`
  - pytest: `apps/api/tests/test_models_engine.py::test_sixth_redirect_hop_is_refused`
  - pytest: `apps/api/tests/test_models_engine.py::test_relative_redirect_location_is_resolved`
  - pytest: `apps/api/tests/test_models_engine.py::test_engine_disables_library_redirect_following`

- A `.part` file resumes with `Range`, is hashed while read, and is accepted only when a `206`
  starts at the requested offset. A `200` restarts from zero; an incomplete `416` retries without
  a range. A complete part is checked and renamed without making a request. For a `200`, a
  numeric `Content-Length`, when present, must equal the lock size. For a `206`, it must equal
  the remaining size, the range end must be the final locked byte, and a numeric range total must
  equal the locked size. A wrong length fails before writing and leaves the part intact; a range
  end or total showing different content removes the part. Requests send `Accept-Encoding:
  identity`; only `200` and `206` bodies are checked for identity encoding and read as raw bytes.
  The stream is capped at the lock size.
  This is a coordinator call, not an owner decision.
  A bad offset or oversized body must not be appended into a model file.
  - pytest: `apps/api/tests/test_models_engine.py::test_resume_206_hashes_part_and_checks_requested_offset`
  - pytest: `apps/api/tests/test_models_engine.py::test_resume_200_restarts_from_zero`
  - pytest: `apps/api/tests/test_models_engine.py::test_complete_part_goes_directly_to_checks`
  - pytest: `apps/api/tests/test_models_engine.py::test_resume_416_incomplete_part_restarts_without_range`
  - pytest: `apps/api/tests/test_models_engine.py::test_wrong_content_range_start_restarts_from_zero`
  - pytest: `apps/api/tests/test_models_engine.py::test_declared_content_length_is_checked_before_writing`
  - pytest: `apps/api/tests/test_models_engine.py::test_bad_content_length_keeps_existing_part`
  - pytest: `apps/api/tests/test_models_engine.py::test_resume_rejects_bad_declared_length_before_writing`
  - pytest: `apps/api/tests/test_models_engine.py::test_resume_accepts_unknown_content_range_total`
  - pytest: `apps/api/tests/test_models_engine.py::test_resume_removes_part_when_range_describes_different_content`
  - pytest: `apps/api/tests/test_models_engine.py::test_size_mismatch_removes_part_for_short_and_overlong_bodies`
  - pytest: `apps/api/tests/test_models_engine.py::test_requests_request_identity_encoding_on_every_hop`
  - pytest: `apps/api/tests/test_models_engine.py::test_encoded_response_is_refused_without_writing`
  - pytest: `apps/api/tests/test_models_engine.py::test_encoded_redirect_is_followed_and_encoded_403_requires_login`
  - pytest: `apps/api/tests/test_models_engine.py::test_download_reads_raw_response_bytes`

- Before a request, free space must cover the remaining lock size plus the configured disk
  margin. ENOSPC maps to `not_enough_space`; other write errors map to `write_failed`.
  This is a coordinator call, not an owner decision.
  A model operation must not start when the filesystem containing the models directory cannot hold its remaining bytes and safety margin.
  - pytest: `apps/api/tests/test_models_engine.py::test_not_enough_space_fails_before_any_request`
  - pytest: `apps/api/tests/test_models_engine.py::test_write_failure_is_reported_without_exception_text`

- Download checks require the exact lock size and, when present, the lock sha256. A mismatch
  removes the part; a passing part is flushed and fsynced before it atomically replaces the
  destination.
  This is a coordinator call, not an owner decision.
  Only a size and checksum match may replace the visible model file.
  - pytest: `apps/api/tests/test_models_engine.py::test_size_mismatch_removes_part_for_short_and_overlong_bodies`
  - pytest: `apps/api/tests/test_models_engine.py::test_sha256_mismatch_removes_download_part_but_verify_keeps_file`
  - pytest: `apps/api/tests/test_models_engine.py::test_part_is_fsynced_before_atomic_replace`
  - pytest: `apps/api/tests/test_models_engine.py::test_atomic_replace_sets_file_and_directory_modes_and_creates_loras`

- Created kind directories have mode 0755 and every written model file has mode 0644.
  This is a coordinator call, not an owner decision.
  ComfyUI reads these host files as another process user, so files and directories need explicit
  shared read and traversal permissions.
  - pytest: `apps/api/tests/test_models_engine.py::test_download_modes_hold_under_restrictive_umask`
  - pytest: `apps/api/tests/test_models_engine.py::test_atomic_replace_sets_file_and_directory_modes_and_creates_loras`

- The engine refuses symlink kind directories, destinations and parts, and refuses paths whose
  resolved destination escapes `models_dir`. It opens the final path component for parts and
  hashing with `O_NOFOLLOW`, mapping a final-component symlink race to `unsafe_path`.
  This is a coordinator call, not an owner decision.
  Lock-controlled names must not redirect writes outside the configured models directory.
  - pytest: `apps/api/tests/test_models_engine.py::test_symlink_paths_are_refused`
  - pytest: `apps/api/tests/test_models_engine.py::test_part_and_hash_opens_use_no_follow`
  - pytest: `apps/api/tests/test_models_engine.py::test_symlink_swapped_before_open_is_refused`
  - pytest: `apps/api/tests/test_models_engine.py::test_resolved_path_outside_models_dir_is_refused`

- At most one download or verification runs at a time; another start raises `Busy`. Because only one operation runs, cancel names no file: the Models drawer shows Cancel only on the running row, so the file its buttons name is the file cancel stops.
  This is a coordinator call, not an owner decision.
  A single background operation keeps writes and progress ownership unambiguous.
  - pytest: `apps/api/tests/test_models_engine.py::test_downloading_state_and_status_are_safe_during_a_held_stream`
  - vitest: `apps/web/src/components/ModelsPanel.test.tsx > Models panel > renders verification and download progress with operation-specific cancellation`
  - vitest: `apps/web/src/components/ModelsPanel.test.tsx > Models panel > enables Download and Verify by state and token length, and blocks both while busy`

- `start_verify` requires a final file and raises `NotPresent` for a missing or part-only row.
  This is a coordinator call, not an owner decision.
  Verification reports the state of an existing model and does not start a meaningless worker.
  - pytest: `apps/api/tests/test_models_engine.py::test_verify_requires_a_final_file`

- Cancellation stops work at the next chunk, keeps the part by default, and removes it when
  `discard=True`. A cancelled download reports `failed: cancelled` until another operation
  starts; cancelling verification records no failure, so status reports the file's own state.
  This is a coordinator call, not an owner decision.
  The operator can retry a partial download or explicitly discard it, while cancelling a
  verification should not make an intact model look failed.
  - pytest: `apps/api/tests/test_models_engine.py::test_cancel_keeps_or_discards_partial_file`
  - pytest: `apps/api/tests/test_models_engine.py::test_cancel_without_running_operation_is_noop`
  - pytest: `apps/api/tests/test_models_engine.py::test_cancelled_verify_returns_to_file_state_without_failure`

- Verification hashes the existing file in chunks. A successful check removes a stale `.part`;
  a null sha256 reaches `unverified`. Successful verification is cached by resolved path, size,
  mtime, inode and ctime. A mismatch reports `sha256_mismatch` and leaves the existing model
  untouched.
  This is a coordinator call, not an owner decision.
  Verification should not delete a model already stored in the shared models directory.
  - pytest: `apps/api/tests/test_models_engine.py::test_verify_success_mismatch_null_hash_and_cache_invalidation`
  - pytest: `apps/api/tests/test_models_engine.py::test_verified_cache_invalidates_same_size_same_mtime_inode_replacement`
  - pytest: `apps/api/tests/test_models_engine.py::test_sha256_mismatch_removes_download_part_but_verify_keeps_file`

- `status()` reports disk state unless a recorded failure still matches the destination's
  `(size, mtime_ns, ino)` key. A changed destination clears that failure. `start_download` checks
  disk state directly before raising `AlreadyPresent`.
  This is a coordinator call, not an owner decision.
  A failure must not hide a model provided by the host loader or overwrite an already-present
  file.
  - pytest: `apps/api/tests/test_models_engine.py::test_recorded_failure_does_not_hide_a_file_added_later`
  - pytest: `apps/api/tests/test_models_engine.py::test_recorded_failure_remains_for_an_unchanged_missing_destination`
  - pytest: `apps/api/tests/test_models_engine.py::test_sha256_mismatch_removes_download_part_but_verify_keeps_file`

- `FailureReason` is a closed enum, and status contains no exception text or URL. HTTP 401 and
  403 responses produce the closed `login_required` reason.
  This is a coordinator call, not an owner decision.
  Exception and request messages can contain signed URLs or credentials.
  - pytest: `apps/api/tests/test_models_engine.py::test_closed_failure_reason_set`
  - pytest: `apps/api/tests/test_models_engine.py::test_login_required_statuses_are_closed_failures`
  - pytest: `apps/api/tests/test_models_engine.py::test_encoded_redirect_is_followed_and_encoded_403_requires_login`
  - pytest: `apps/api/tests/test_models_engine.py::test_http_error_and_network_failures_hide_exception_details`
  - pytest: `apps/api/tests/test_models_engine.py::test_write_failure_is_reported_without_exception_text`
  - pytest: `apps/api/tests/test_models_engine.py::test_unexpected_errors_log_class_without_message`

- The status state set covers missing, partial, downloading, present, verified, unverified,
  failed and wrong-size files.
  This is a coordinator call, not an owner decision.
  A closed state set lets callers distinguish missing files, active work, successful verification, and failures without ad hoc values.
  - pytest: `apps/api/tests/test_models_engine.py::test_states_cover_missing_partial_present_verified_unverified_wrong_size_failed`
  - pytest: `apps/api/tests/test_models_engine.py::test_downloading_state_and_status_are_safe_during_a_held_stream`

- Unknown filenames raise `UnknownModel`, and downloading a present model raises `AlreadyPresent`.
  This is a coordinator call, not an owner decision.
  The engine must stay within its lock inventory and must not replace a model file that is already present.
  - pytest: `apps/api/tests/test_models_engine.py::test_unknown_model_raises_and_present_download_is_rejected`

- Only checkpoint, LoRA, tagger and detector rows can be downloaded or verified; an unsupported
  kind fails closed.
  This is a coordinator call, not an owner decision.
  Only those kinds map to the model directories this engine supports; an unknown kind cannot be routed safely.
  - pytest: `apps/api/tests/test_models_engine.py::test_unsupported_kind_fails_closed`

- The default client does not follow redirects and uses 10-second connect and pool, 60-second
  read and 30-second write timeouts.
  This is a coordinator call, not an owner decision.
  Large model streams need a longer read allowance than connection setup.
  - pytest: `apps/api/tests/test_models_engine.py::test_default_client_factory_uses_explicit_timeouts`

- `configure_quiet_logging()` sets the httpx and httpcore loggers to WARNING.
  This is a coordinator call, not an owner decision.
  Debug request records can expose a signed URL path or token.
  - pytest: `apps/api/tests/test_models_engine.py::test_quiet_logging_hides_token_and_signed_url_path`

## Judgment

- The fetch script and engine share one table of cases and agree that token scope uses the same
  hostname and effective-port rule. The engine deliberately differs from the script by having
  no fallback URL and no local-only LoRA path, requiring strict DNS names with a private-suffix
  deny list, allowing five request hops and sending identity encoding.
  - pytest: `tests/test_scripts.py::test_fetch_models_matches_shared_download_cases`
  - pytest: `apps/api/tests/test_models_engine.py::test_engine_matches_shared_download_cases`

## Unobserved

- The engine has not run against a real download host; its HTTP exchanges use `MockTransport`.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_engine.py::test_engine_matches_shared_download_cases`
- Resume across changed upstream content is detected only by the final lock hash check.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_engine.py::test_resume_206_hashes_part_and_checks_requested_offset`
- A model with a null sha256 can only reach `unverified`.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_engine.py::test_verify_success_mismatch_null_hash_and_cache_invalidation`
- Real disk-full behavior is simulated through the injected disk-usage function.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_engine.py::test_not_enough_space_fails_before_any_request`
- A public name, or a name with a private suffix not on the deny list, that resolves to a private
  address is not blocked. Direction: misses.
  - pytest: `apps/api/tests/test_models_engine.py::test_valid_dns_hosts_are_accepted`
- Only the final path component is opened with `O_NOFOLLOW`. A kind directory swapped for a
  symlink between the path check and open is not defended against; `os.replace` follows it.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_engine.py::test_symlink_swapped_before_open_is_refused`
- A leftover `.part` is removed only after a successful verify.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_engine.py::test_verify_success_mismatch_null_hash_and_cache_invalidation`
- The verified set and recorded failures are in memory and disappear when the process exits;
  after the helper's idle exit, each row falls back to its on-disk state.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_engine.py::test_verify_success_mismatch_null_hash_and_cache_invalidation`
  - pytest: `apps/api/tests/test_models_engine.py::test_recorded_failure_remains_for_an_unchanged_missing_destination`
- `fsync` costs time on a 7 GB file. A crash before the rename leaves only the `.part`.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_engine.py::test_part_is_fsynced_before_atomic_replace`
- An unexpected error is reported as `network` or `write_failed`; its class name is logged, but
  its message and URL are not.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_engine.py::test_unexpected_errors_log_class_without_message`
- The default `trust_env` remains enabled, so proxy variables in the helper's environment apply.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_engine.py::test_default_client_factory_uses_explicit_timeouts`
- `disk_usage` reads the models directory rather than the kind directory; they are on the same
  filesystem today.
  This is a coordinator call, not an owner decision.
  The host bind can use a filesystem independent of the repository, so the configured path matters.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_engine.py::test_not_enough_space_fails_before_any_request`
- There is a window after the worker records its result and before it exits: `status()` shows the
  final state while `start_*` still raises `Busy`; the caller refreshes and retries.
  Direction: misses.
  - pytest: `apps/api/tests/test_models_engine.py::test_downloading_state_and_status_are_safe_during_a_held_stream`
