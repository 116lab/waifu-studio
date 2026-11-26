# Admin access
format: 1
subject: apps/api/src/waifu_api/admin.py

## Commitments

- Read routes using the Host dependency admit only a full Host value in
  WAIFU_ADMIN_ALLOWED_HOSTS, compared case-insensitively with its port; when the
  variable is unset or empty, the allowlist is 127.0.0.1:8000 and localhost:8000.
  The dependency rejects duplicate Host fields and does not canonicalize trailing
  dots or userinfo before matching.
  The parser trims whitespace and ignores empty entries.
  This is a coordinator call, not an owner decision.
  A DNS-rebinding page can resolve an attacker-controlled name to loopback and send
  that name as Host; the exact allowlist blocks those reads.
  - pytest: `apps/api/tests/test_admin.py::test_allowed_host_parser_trims_entries_and_ignores_empty_entries`
  - pytest: `apps/api/tests/test_admin.py::test_allowed_host_parser_uses_defaults_for_empty_values`
  - pytest: `apps/api/tests/test_admin.py::test_default_allowlist_accepts_hosts_without_a_token`
  - pytest: `apps/api/tests/test_admin.py::test_default_allowlist_rejects_unlisted_full_hosts`
  - pytest: `apps/api/tests/test_admin.py::test_default_allowlist_rejects_a_missing_host`
  - pytest: `apps/api/tests/test_admin.py::test_allowed_host_configuration_overrides_the_default`
  - pytest: `apps/api/tests/test_admin.py::test_empty_allowed_host_configuration_falls_back_to_the_default`
  - pytest: `apps/api/tests/test_admin.py::test_host_comparison_is_case_insensitive`
  - pytest: `apps/api/tests/test_admin.py::test_duplicate_guard_headers_are_rejected`
  - pytest: `apps/api/tests/test_admin.py::test_ipv6_allowlisted_host_and_origin_are_accepted`

- The privileged dependency checks the allowed Host, checks Origin before token
  configuration, requires a stripped configured token of at least 24 printable ASCII
  characters, compares the supplied X-Admin-Token in constant time, and when Origin is
  present accepts only `http://` followed by an allowed Host.
  This is a coordinator call, not an owner decision.
  A web page can reach 127.0.0.1:8000, so a privileged operation cannot rely on the
  loopback binding alone. Comparing token bytes in constant time avoids disclosing
  matching token prefixes through timing differences.
  The dependency rejects an empty, duplicate, or non-allowlisted Origin and rejects
  `Sec-Fetch-Site: cross-site` on privileged requests.
  This is a coordinator call, not an owner decision.
  - pytest: `apps/api/tests/test_admin.py::test_unconfigured_admin_token_fails_closed`
  - pytest: `apps/api/tests/test_admin.py::test_a_24_character_admin_token_is_accepted`
  - pytest: `apps/api/tests/test_admin.py::test_non_ascii_configured_token_is_not_configured`
  - pytest: `apps/api/tests/test_admin.py::test_configured_token_with_a_control_character_is_not_configured`
  - pytest: `apps/api/tests/test_admin.py::test_token_that_differs_only_in_the_last_character_is_rejected`
  - pytest: `apps/api/tests/test_admin.py::test_admin_token_comparison_uses_hmac_compare_digest`
  - pytest: `apps/api/tests/test_admin.py::test_admin_dependency_rejects_a_bad_host_with_a_valid_token`
  - pytest: `apps/api/tests/test_admin.py::test_admin_dependency_rejects_origins_outside_the_http_allowlist`
  - pytest: `apps/api/tests/test_admin.py::test_admin_dependency_accepts_an_allowed_http_origin`
  - pytest: `apps/api/tests/test_admin.py::test_admin_dependency_accepts_a_request_without_an_origin`
  - pytest: `apps/api/tests/test_admin.py::test_origin_is_checked_before_unconfigured_admin_token`
  - pytest: `apps/api/tests/test_admin.py::test_configured_admin_token_is_stripped_before_validation_and_comparison`
  - pytest: `apps/api/tests/test_admin.py::test_non_ascii_configured_token_is_not_configured`
  - pytest: `apps/api/tests/test_admin.py::test_configured_token_with_a_control_character_is_not_configured`
  - pytest: `apps/api/tests/test_admin.py::test_non_ascii_supplied_token_is_rejected`
  - pytest: `apps/api/tests/test_admin.py::test_duplicate_guard_headers_are_rejected`
  - pytest: `apps/api/tests/test_admin.py::test_cross_site_fetch_metadata_is_rejected_only_for_admin`
  - pytest: `apps/api/tests/test_admin.py::test_cross_site_fetch_metadata_is_checked_before_unconfigured_admin_token`

- An unset, empty, whitespace-only, or post-stripping shorter than 24 character admin
  token, and a configured token containing non-ASCII or non-printable characters, fails
  closed with `admin token is not configured`.
  This is a coordinator call, not an owner decision.
  The endpoint has no rate limit; the loopback binding and this minimum are its only
  brakes against guessing.
  - pytest: `apps/api/tests/test_admin.py::test_unconfigured_admin_token_fails_closed`
  - pytest: `apps/api/tests/test_admin.py::test_a_24_character_admin_token_is_accepted`

- A missing or wrong token and a bad Host or Origin return the same `forbidden` detail.
  `Origin: null` is rejected.
  This is a coordinator call, not an owner decision.
  Sharing this detail avoids disclosing which request check rejected the caller.
  The `admin token is not configured` detail is distinct because only requests passing
  Host and Origin checks reach that branch, and it tells the operator to configure the
  credential.
  This is a coordinator call, not an owner decision.
  - pytest: `apps/api/tests/test_admin.py::test_missing_and_wrong_admin_tokens_share_the_forbidden_response`
  - pytest: `apps/api/tests/test_admin.py::test_admin_dependency_rejects_a_bad_host_with_a_valid_token`
  - pytest: `apps/api/tests/test_admin.py::test_admin_dependency_rejects_origins_outside_the_http_allowlist`
  - pytest: `apps/api/tests/test_admin.py::test_admin_failures_never_disclose_token_values`
  - pytest: `apps/api/tests/test_admin.py::test_origin_is_checked_before_unconfigured_admin_token`

- The admin token and supplied token value do not appear in a response or log.
  This is a coordinator call, not an owner decision.
  Revealing either value would let a caller recover a credential from an error path.
  - pytest: `apps/api/tests/test_admin.py::test_admin_failures_never_disclose_token_values`

- Configuration is read from the environment for each dependency call.
  This is a coordinator call, not an owner decision.
  A restarted api or test can change the allowlist and token without stale process-local
  values continuing to authorize requests.
  - pytest: `apps/api/tests/test_admin.py::test_configuration_is_read_again_for_each_request`

- Admin and host failures carry `forbidden` or `admin_token_not_configured` beside their
  unchanged details, including responses from the host middleware.
  The web client will choose a message per locale by code while existing clients read `detail`.
  - pytest: `apps/api/tests/test_admin.py::test_host_guard_precedes_validation_and_covers_options`
  - pytest: `apps/api/tests/test_error_codes.py::test_admin_errors_carry_codes`

## Judgment

- The guard is a minimal defense against requests made by other web pages; it is not
  authentication and does not make exposure beyond localhost safe.
  This is a coordinator call, not an owner decision.
  A browser can reach the local api, while a privileged API
  that is published beyond localhost still needs real authentication.
  - pytest: `apps/api/tests/test_admin.py::test_admin_dependency_rejects_origins_outside_the_http_allowlist`
  - pytest: `apps/api/tests/test_admin.py::test_admin_dependency_accepts_a_request_without_an_origin`

## Unobserved

- Every api route except GET /health has the app-level Host check. It is tested with
  synthetic headers, not a real DNS-rebinding page in a browser. Direction: misses.
  This is a coordinator call, not an owner decision.
  Real browser DNS rebinding through the live gateway has not been exercised.
  - pytest: `apps/api/tests/test_admin.py::test_every_api_route_rejects_foreign_host_before_validation`
  - pytest: `apps/api/tests/test_admin.py::test_host_guard_covers_routes_added_after_app_creation`
  - pytest: `tests/test_compose.py::test_every_api_proxy_location_forwards_browser_host`
- Padded and non-ASCII configured tokens, control characters in configured tokens, and
  non-ASCII supplied token headers are covered at the dependency boundary; environment
  and proxy encoding behavior in deployment is not exercised. Direction: misses.
  - pytest: `apps/api/tests/test_admin.py::test_configured_admin_token_is_stripped_before_validation_and_comparison`
  - pytest: `apps/api/tests/test_admin.py::test_non_ascii_configured_token_is_not_configured`
  - pytest: `apps/api/tests/test_admin.py::test_configured_token_with_a_control_character_is_not_configured`
  - pytest: `apps/api/tests/test_admin.py::test_non_ascii_supplied_token_is_rejected`
- The dependency rejects duplicate Origin and X-Admin-Token fields, but an upstream
  layer may normalize or combine them before ASGI receives them. Direction: misses.
  - pytest: `apps/api/tests/test_admin.py::test_duplicate_guard_headers_are_rejected`
- There is no rate limit on a wrong admin token. Direction: misses.
  - pytest: `apps/api/tests/test_admin.py::test_missing_and_wrong_admin_tokens_share_the_forbidden_response`
