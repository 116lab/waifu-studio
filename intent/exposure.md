# Exposure
format: 1
subject: compose.yaml
subject: stack.yaml
subject: README.md
subject: .env.example
subject: compose.dev.yaml
subject: apps/web/nginx.conf
subject: apps/api/src/waifu_api/app.py
subject: apps/api/src/waifu_api/job_routes.py

## Commitments

- The api keeps its database and images in `api-data`; ComfyUI reads the host `models/` folder
  through a read-only bind mount and the models helper writes to that same folder. ComfyUI also
  reads `models/impact-subpack/` read-only as Impact Subpack's settings folder (intent/comfyui-build.md).
  This is a coordinator call, not an owner decision.
  The host folder is the single model inventory, while api state still needs persistence across
  container replacement. Shipped workflows write only temporary files, so no output mount is needed.
  - pytest: `tests/test_compose.py::test_deployments_mount_the_host_models_folder_read_only_for_comfyui`
  - pytest: `tests/test_compose.py::test_api_state_lives_on_a_named_volume`
- In the default compose file the web gateway is the only published service, and only on
  127.0.0.1; neither ComfyUI nor the api publishes a host port.
  This is a coordinator call, not an owner decision.
  The default host entry point stays local, and clients cannot bypass the gateway to reach the api or ComfyUI directly.
  - pytest: `tests/test_compose.py::test_only_the_web_gateway_is_published`
  - pytest: `tests/test_compose.py::test_web_gateway_is_published_on_localhost_only`
  - pytest: `tests/test_compose.py::test_api_is_not_published`
  - pytest: `tests/test_compose.py::test_comfyui_publishes_no_port_by_default`
- The compose project name is pinned to `waifu-studio` so the api data volume name does not
  depend on the checkout directory.
  This is a coordinator call, not an owner decision.
  The api database and images must remain attached to the project across container replacement.
  - pytest: `tests/test_compose.py::test_compose_project_name_is_pinned`
- The gateway forwards only the api's `/health`, `/jobs` (the exact route and paths under
  `/jobs/`), `/albums` (the exact route and paths under `/albums/`), `/characters` (the exact
  route and paths under `/characters/`), `/tag-groups` (the exact route and paths under
  `/tag-groups/`), the exact `/presets`, `/prompt-modules`, `/status` and `/favorites`
  routes, the exact `/tags/analyze` route, and `/models` (the exact route and paths under `/models/`), to the api by its compose
  service name, and names no ComfyUI address, so ComfyUI and the api's other routes are not reachable
  through it. It applies no method filter to `/jobs/`, `/albums`, `/albums/`, `/characters`,
  `/characters/`, `/tag-groups`, or `/tag-groups/`, so job deletion, album mutation, character
  CRUD, and tag group operations reach the api.
  This is a coordinator call, not an owner decision.
  An allowlist keeps unneeded api and ComfyUI routes out of the browser-facing gateway.
  The favorites list is the one exact route the gallery reads outside those paths, and
  marking an image lies under `/jobs/`; without `= /favorites` the gateway answered
  `GET /favorites` with the web page.
  - pytest: `tests/test_compose.py::test_web_gateway_proxies_api_paths_to_the_api_service`
  - pytest: `tests/test_compose.py::test_web_gateway_forwards_only_the_allowlisted_api_routes`
  - pytest: `tests/test_compose.py::test_web_gateway_does_not_restrict_job_methods`
  - pytest: `tests/test_compose.py::test_web_gateway_does_not_restrict_album_methods`
  - pytest: `tests/test_compose.py::test_web_gateway_does_not_restrict_character_methods`
  - pytest: `tests/test_compose.py::test_web_gateway_does_not_restrict_tag_group_methods`
  - pytest: `tests/test_compose.py::test_models_gateway_forwards_guard_headers_in_both_locations`
- The README's sentence on what the gateway forwards names the same api paths as `nginx.conf`,
  with the routes forwarded only exactly apart from those forwarded with their sub-paths.
  This is a coordinator call, not an owner decision.
  An operator reads the README to know what the gateway exposes, and it had fallen behind the
  gateway, naming fewer routes than it forwards; a check that reads both keeps them together.
  - pytest: `tests/test_compose.py::test_readme_lists_the_routes_the_gateway_forwards`
- The gateway forwards the exact `/status` route (`= /status` in nginx) to the api.
  This is a coordinator call, not an owner decision.
  The status reader needs same-origin access through the gateway, and an exact route keeps it inside the narrow forwarding allowlist.
  - pytest: `tests/test_compose.py::test_web_gateway_forwards_only_the_allowlisted_api_routes`
- The gateway forwards exact `/models` and `/models/` sub-paths to the api. Each location
  explicitly forwards Host, Origin and X-Admin-Token, and does not override Sec-Fetch-Site.
  This is a coordinator call, not an owner decision.
  The model guard must receive the browser's host and origin while the fetch-site header
  passes through nginx's default proxy behavior.
  - pytest: `tests/test_compose.py::test_web_gateway_forwards_only_the_allowlisted_api_routes`
  - pytest: `tests/test_compose.py::test_models_gateway_forwards_guard_headers_in_both_locations`
- The api checks Host on every HTTP route before dispatch, including OPTIONS and routes
  excluded from OpenAPI; only GET /health is exempt. The /models route dependencies keep
  their own Host checks.
  This is a coordinator call, not an owner decision.
  A DNS-rebinding page can resolve its own name to loopback and make same-origin reads and
  writes while presenting that foreign Host, so the api rejects it before validation.
  GET /health carries no protected data and stays open for internal health checks.
  - pytest: `apps/api/tests/test_admin.py::test_every_api_route_rejects_foreign_host_before_validation`
  - pytest: `apps/api/tests/test_admin.py::test_host_guard_precedes_validation_and_covers_options`
  - pytest: `apps/api/tests/test_admin.py::test_health_is_open_for_a_foreign_host`
  - pytest: `apps/api/tests/test_admin.py::test_host_guard_covers_routes_added_after_app_creation`
- The api refuses every POST, PUT, PATCH and DELETE, on every route and whether it comes
  through the gateway or directly, with 403 `forbidden` when `Sec-Fetch-Site` is
  `cross-site`, or when an Origin header is present and is not `http://` followed by an
  allowed Host, or when it carries more than one Origin; the /models routes keep their own
  checks. A write from the app's own page, a write without Origin or Sec-Fetch-Site (curl, the
  tests, the stub smoke), and every GET and HEAD pass as before. The app makes its writes
  with fetch's default `cors` mode, which sends the page's own Origin; under the gateway's
  `Referrer-Policy: no-referrer` a write in `same-origin` or `no-cors` mode, a native form post
  or `sendBeacon` sends `Origin: null` and is refused, so the client sets no request mode and has
  no other way to post. An `https://` Origin is refused too, so a TLS-terminating proxy in front
  of the gateway gets 403 on every write; the README's LAN paragraph says so, the app being
  served over plain http on a trusted network.
  This is a coordinator call, not an owner decision.
  The api has no login, so the browser's cross-site requests are the remaining way in: any
  page the user opens could auto-submit a form that empties the trash, which needs no body,
  or posts an upload, since such requests need no preflight; checking only Host let them
  through because the browser sends the user's own Host.
  - pytest: `apps/api/tests/test_admin.py::test_every_unsafe_api_route_refuses_a_cross_site_request`
  - pytest: `apps/api/tests/test_admin.py::test_each_unsafe_method_is_refused_cross_site`
  - pytest: `apps/api/tests/test_admin.py::test_each_unsafe_method_is_allowed_from_the_app_and_without_browser_headers`
  - pytest: `apps/api/tests/test_admin.py::test_reads_are_not_refused_cross_site`
  - pytest: `apps/api/tests/test_admin.py::test_a_write_with_two_origins_is_refused`
  - pytest: `apps/api/tests/test_admin.py::test_a_write_from_a_null_or_https_origin_is_refused`
  - pytest: `tests/test_compose.py::test_readme_says_a_tls_proxy_in_front_is_refused_on_writes`
  - vitest: `apps/web/src/api/fetchMode.test.ts > api requests keep the page's own Origin > are made by one fetch call, in the api client, and nothing in the app sets a request mode or posts another way`
  - vitest: `apps/web/src/api/fetchMode.test.ts > api requests keep the page's own Origin > send writes without a mode, so the browser uses the default`
  - pytest: `apps/api/tests/test_jobs_api.py::test_another_site_cannot_empty_or_restore_the_trash`
  - pytest: `apps/api/tests/test_models_routes.py::test_every_models_write_guard_rejects_before_helper_request`
- Every nginx location that proxies an api route explicitly forwards the browser Host
  with `proxy_set_header Host $http_host;`.
  This is a coordinator call, not an owner decision.
  The api needs the public Host, including its port, to compare the request with its allowlist.
  - pytest: `tests/test_compose.py::test_every_api_proxy_location_forwards_browser_host`
- The gateway sends `X-Frame-Options: DENY`, `Content-Security-Policy: frame-ancestors 'none'`,
  `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer` with every answer, error
  pages and the api's answers included; a block with an `add_header` of its own, `/assets/`
  and the SPA fallback `/`, repeats all four, since nginx then inherits none from the server. It sends no fuller Content Security
  Policy.
  This is a coordinator call, not an owner decision.
  With no login, a page that framed the app could trick the user's clicks into its writes, and
  a sniffed type or a leaked address would serve no purpose here; a full policy would need its
  own review of every script and style the app loads.
  - pytest: `tests/test_compose.py::test_the_gateway_sends_security_headers_on_every_response`
- The gateway compresses text, CSS, JavaScript (as `application/javascript` and as
  `text/javascript`, which newer nginx `mime.types` give `.js`), JSON (the api's too) and SVG
  with gzip, and lets a browser keep the hashed files under `/assets/` for a year as immutable;
  a missing asset is a 404. `index.html`, and anything else the SPA fallback serves, carries
  `Cache-Control: no-cache`, and the api's answers carry neither.
  This is a coordinator call, not an owner decision.
  Vite names each file under `/assets/` by its content's hash, so a changed file gets a new
  name, while `index.html` must be read again to learn the new names: a stale copy kept after an
  upgrade would ask for asset names the upgrade removed.
  - pytest: `tests/test_compose.py::test_the_gateway_compresses_text_responses`
  - pytest: `tests/test_compose.py::test_only_the_hashed_assets_are_cached_for_good`
  - pytest: `tests/test_compose.py::test_index_html_is_revalidated_on_every_load`
- The README and .env.example tell operators to add the browser-visible Host:port to
  WAIFU_ADMIN_ALLOWED_HOSTS when the gateway uses another port or name.
  This is a coordinator call, not an owner decision.
  Operators need to configure every public name or otherwise valid requests are rejected.
  - pytest: `tests/test_compose.py::test_nondefault_gateway_hosts_are_documented`
- The gateway keeps a default request body limit of at least 1 MiB and raises it to 16 MiB
  only in the exact `= /jobs` and `= /tags/analyze` locations. `= /tags/analyze` also allows
  at most 2 connections at once, counted in one zone declared in the http context, and
  answers more with 429 and the api's own busy body, `{"detail": "another image is being
  analyzed", "code": "tagger_busy"}`, as JSON.
  This is a coordinator call, not an owner decision.
  An 8 MiB image encodes to about 11 MB of base64 in the JSON request, and tag analysis takes
  the same upload as a job. The api analyzes one image at a time, so a second connection is
  enough to learn it is busy, and the gateway never buffers many 16 MiB bodies for requests
  the api would refuse; answering as the api does lets the client treat both refusals alike.
  - pytest: `tests/test_compose.py::test_the_gateway_limits_concurrent_tag_analyses`
  - pytest: `tests/test_compose.py::test_the_gateway_answers_its_own_busy_refusal_as_the_api_does`
  - pytest: `tests/test_compose.py::test_web_gateway_body_limit_is_at_least_1m`
- The opt-in `compose.dev.yaml` override publishes ComfyUI on 127.0.0.1 only, so its native UI
  is reachable for local development and never from another host.
  This is a coordinator call, not an owner decision.
  The native ComfyUI UI is for local development, so its opt-in port must not be reachable from another host.
  - pytest: `tests/test_compose.py::test_dev_override_publishes_comfyui_on_localhost_only`
- The api reaches ComfyUI by its compose service name over the compose network.
  This is a coordinator call, not an owner decision.
  The api and ComfyUI share the Compose network, which lets the api use the backend without publishing a host port.
  - pytest: `tests/test_compose.py::test_api_reaches_comfyui_by_service_name`
- The api's database and images live under a named volume, so they survive replacing the
  api container.
  This is a coordinator call, not an owner decision.
  Replacing the api container removes its writable layer; the named volume preserves its database and images.
  - pytest: `tests/test_compose.py::test_api_state_lives_on_a_named_volume`
- Compose mounts the selected deploy config read-only at `/app/presets/deploy.yaml` and the
  user-layer directory read-only at `/app/local`; the api gets `WAIFU_LOCAL_DIR=/app/local`.
  A non-empty host `WAIFU_DEPLOY_CONFIG` selects the mounted override, while an empty value
  leaves API precedence to user deploy.yaml and then the repository deploy.yaml.
  This is a coordinator call, not an owner decision.
  - pytest: `tests/test_compose.py::test_api_mounts_the_deploy_config_read_only`
  - pytest: `tests/test_stack.py::test_stack_mounts_the_deploy_config`
- Compose mounts the host `models/` folder read-only at `/models` in the api and gives it
  `WAIFU_MODELS_DIR=/models`, from which the tagger reads `taggers/`; every other api mount but
  `api-data` stays read-only. Swarm passes the same environment but mounts no models folder.
  This is a coordinator call, not an owner decision.
  Mounting the whole folder, as for ComfyUI, uses a directory `make up` creates, with its
  `taggers/` beside `checkpoints/` and `loras/`, and
  the helper already owns; mounting only `taggers/` would let Docker create a missing one as
  root, where the helper could not write a tagger. The Swarm api runs on the data node, which
  need not hold the models folder; there the tagger answers that the models folder is not available.
  - pytest: `tests/test_compose.py::test_api_reads_the_models_folder_read_only_for_the_tagger`
  - pytest: `tests/test_stack.py::test_stack_matches_compose_services`
  - pytest: `tests/test_stack.py::test_stack_api_mounts_no_models_folder`
  - pytest: `tests/test_compose.py::test_make_up_prepares_host_model_directories_and_exports_host_ids`
- Asked how region detail should be handled on Swarm, where the api has no models folder, the
  owner answered 「先只支援 Compose (Recommended)」: region detail is Compose-only for now. On
  Swarm the api cannot read a detector's file, so every job with a detector answers 422
  `detector_unavailable`, and `GET /presets` offers no detector, so the web shows Detail with its
  “no detector is registered” reason instead of a detector every submit would refuse.
  It fails closed rather than skip the check, since a detector is unpickled in full as ComfyUI
  loads it and only the file check holds the bytes to the ones the lock pins.
  - pytest: `tests/test_stack.py::test_stack_api_mounts_no_models_folder`
  - pytest: `apps/api/tests/test_detail.py::test_a_detector_file_must_be_the_one_its_lock_row_pins_before_anything_is_sent`
  - pytest: `apps/api/tests/test_detail.py::test_presets_offer_no_detector_without_the_models_folder`
- ComfyUI, the api and the web gateway restart `unless-stopped`, each keeps at most three
  10 MB json-file logs, and each has a healthcheck from its own image: the api reads its
  `/health` with `/app/.venv/bin/python`, the environment `uv sync` built in the image, as
  `make up` runs the helper, rather than starting `uv run` every 30 seconds, the gateway its
  root with busybox `wget`, and ComfyUI its
  `/system_stats`, the address the api reads to learn it is up, with five minutes to start.
  The one-shot models helper keeps `restart: "no"` and gets none of these.
  This is a coordinator call, not an owner decision.
  Without a restart policy the app stayed down after a Windows or WSL reboot until the user ran
  `make up` again, and Docker's default log driver grows without a limit; the checks use
  only what the images already hold, and ComfyUI loads its custom nodes before it answers.
  - pytest: `tests/test_compose.py::test_long_running_services_come_back_after_a_reboot_with_bounded_logs`
  - pytest: `tests/test_compose.py::test_long_running_services_have_healthchecks_using_their_own_images`
- `make up` creates the user-layer folder (`WAIFU_LOCAL_DIR`, by default `local/`) as the user
  before compose starts, with the model folders, so every host folder compose bind-mounts
  exists first; the helper writes `models/impact-subpack/` itself as the user.
  This is a coordinator call, not an owner decision.
  The repository tracks `local/` (its README and `.gitignore`), so a fresh clone already has
  the default folder; the line matters for a `WAIFU_LOCAL_DIR` exported in the shell that names
  a folder not yet there, which Docker would otherwise create as root, so the user could not
  write their presets into it.
  - pytest: `tests/test_compose.py::test_make_up_creates_every_host_folder_compose_mounts`
  - pytest: `tests/test_stack.py::test_make_up_builds_the_helper_before_starting_services`
- The ComfyUI service reserves the GPU through the compose device reservation.
  This is a coordinator call, not an owner decision.
  Generation needs the host GPU, and the device reservation exposes that device to the ComfyUI service.
  - pytest: `tests/test_compose.py::test_comfyui_reserves_the_gpu`

- The profiled models-helper publishes no port, the api does not depend on it, and it mounts
  the host `models/` folder read-write at `/models` as the configured host UID/GID, plus the
  user-layer directory read-only at `/app/local`.
  This is a coordinator call, not an owner decision.
  Sharing the host folder removes the second model copy; using its owner lets the helper write
  without DAC_OVERRIDE while keeping it off public entry points.
  - pytest: `tests/test_compose.py::test_models_helper_compose_profile_and_internal_boundary`
  - pytest: `tests/test_compose.py::test_models_helper_compose_mount_and_capability_mutations_are_rejected`

- The ComfyUI service has a memory limit, following 「加記憶體上限」.
  - pytest: `tests/test_compose.py::test_comfyui_has_memory_limit`
- The default ComfyUI memory limit is 10g.
  This is a coordinator call, not an owner decision.
  The measured 8.9 GiB RSS on a 15.5 GiB host leaves about 5 GiB for the host.
  - pytest: `tests/test_compose.py::test_comfyui_has_memory_limit`
- The ComfyUI limit is configurable with `WAIFU_COMFYUI_MEM_LIMIT`.
  This is a coordinator call, not an owner decision.
  Operators can tune the cap for different loaded models without editing deployment files.
  - pytest: `tests/test_compose.py::test_comfyui_has_memory_limit`
- Only ComfyUI receives this memory limit; the api and web do not.
  This is a coordinator call, not an owner decision.
  The measured memory pressure came from ComfyUI, so the limit targets its model runtime while leaving the api and web independently sized.
  - pytest: `tests/test_compose.py::test_comfyui_has_memory_limit`

- ComfyUI and the models helper reach the host `models/` folder through a bind mount instead
  of a second copy in a Docker volume. After the coordinator recommended this arrangement, the
  owner answered 「做」.
  - pytest: `tests/test_compose.py::test_deployments_mount_the_host_models_folder_read_only_for_comfyui`
  - pytest: `tests/test_compose.py::test_models_helper_compose_profile_and_internal_boundary`
  - pytest: `tests/test_stack.py::test_stack_models_helper_is_scaled_to_zero_and_boxed_in`

## Judgment
- The gateway forwards exact `/albums` and `/albums/` sub-paths to the api.
  This is a coordinator call, not an owner decision.
  The owner said 「我很想要album」; the browser must reach its album api through the one gateway.
  - pytest: `tests/test_compose.py::test_web_gateway_forwards_only_the_allowlisted_api_routes`
  - pytest: `tests/test_compose.py::test_web_gateway_does_not_restrict_album_methods`
- v1 authenticates no one; its only access boundary is the 127.0.0.1 binding of the web
  gateway, which is stated and tested here instead of assumed. Publishing any service beyond
  localhost, in compose or on Swarm, requires real authentication first.
  This is a coordinator call, not an owner decision.
  The stated basis is
  「依照開放設計原則與可擴充性來看」, read as the open-design principle that a boundary must not
  rely on being hidden.
  - pytest: `tests/test_compose.py::test_web_gateway_is_published_on_localhost_only`
  - pytest: `tests/test_compose.py::test_api_is_not_published`
  - pytest: `tests/test_compose.py::test_comfyui_publishes_no_port_by_default`
  - pytest: `apps/api/tests/test_jobs_api.py::test_v1_admits_requests_without_credentials`
  - pytest: `tests/test_stack.py::test_stack_publishes_no_ports`
- The web gateway, not the api, is the published entry point, so the browser and the api
  share one origin and the api needs no host port.
  This is a coordinator call, not an owner decision.
  This follows the owner's wish to run the whole stack with compose
  「我想用compose，好管理，也容易改成swarm」.
  - pytest: `tests/test_compose.py::test_only_the_web_gateway_is_published`
  - pytest: `tests/test_compose.py::test_api_is_not_published`

- The exact `/presets` gateway route is part of the browser's configuration discovery path.
  This follows the owner's question 「這是否可以config化？契約說明部屬有哪些可選」.
  This is a coordinator call, not an owner decision.
  - pytest: `tests/test_compose.py::test_web_gateway_forwards_only_the_allowlisted_api_routes`
  - pytest: `apps/api/tests/test_presets.py::test_get_presets_is_rejected_when_auth_dependency_refuses`

## Unobserved
- The Host guard has not been exercised with a real DNS-rebinding page or browser through
  the gateway; the tests use synthetic headers and nginx text. Direction: misses.
  This is a coordinator call, not an owner decision.
  DNS resolution, browser origin behavior and the live gateway are not part of the suite.
  - pytest: `apps/api/tests/test_admin.py::test_every_api_route_rejects_foreign_host_before_validation`
  - pytest: `tests/test_compose.py::test_every_api_proxy_location_forwards_browser_host`
- A deployment reached by another name or port needs that browser-visible Host:port in
  WAIFU_ADMIN_ALLOWED_HOSTS. Direction: misses.
  This is a coordinator call, not an owner decision.
  The allowlist behavior and documentation are tested, but no deployment using another name
  or port has been exercised.
  - pytest: `apps/api/tests/test_admin.py::test_default_allowlist_rejects_unlisted_full_hosts`
  - pytest: `tests/test_compose.py::test_nondefault_gateway_hosts_are_documented`
- The Swarm and Compose api healthchecks call GET /health from inside the container, and the
  Compose gateway and ComfyUI checks read their own addresses; no healthcheck, restart policy
  or log limit runs in a container in the suite, and none was tried after a reboot.
  Direction: misses.
  This is a coordinator call, not an owner decision.
  Runtime healthcheck behavior is not exercised.
  - pytest: `tests/test_stack.py::test_stack_api_healthcheck_uses_health_endpoint`
  - pytest: `tests/test_compose.py::test_long_running_services_have_healthchecks_using_their_own_images`
  - pytest: `apps/api/tests/test_admin.py::test_health_is_open_for_a_foreign_host`
- Host is client-controlled, so a non-browser client can send an allowed Host to the
  loopback api; this check stops browsers from forging that header and is not authentication.
  Direction: other: deliberate limit.
  This is a coordinator call, not an owner decision.
  The v1 api has no authentication.
  - pytest: `apps/api/tests/test_admin.py::test_every_api_route_rejects_foreign_host_before_validation`
  - pytest: `apps/api/tests/test_jobs_api.py::test_v1_admits_requests_without_credentials`

- `make` reads no `.env`, while compose does: a `WAIFU_LOCAL_DIR` or `WAIFU_MODELS_DIR` set only
  in `.env`, where `.env.example` suggests setting them, is used by compose but never seen by
  `make up`'s `mkdir`, so a folder it names that does not exist yet is still created by Docker
  as root. Direction: misses.
  This is a coordinator call, not an owner decision.
  `make`'s handling of `.env` is left as it is; exporting the variable in the shell, or creating
  the folder first, avoids it.
  - pytest: `tests/test_compose.py::test_make_up_creates_every_host_folder_compose_mounts`
  - pytest: `tests/test_compose.py::test_make_up_prepares_host_model_directories_and_exports_host_ids`
- Only the compose files are checked: whether Docker honours the bindings at runtime, the
  host firewall, and WSL2 forwarding of localhost ports to Windows are not. A service that
  publishes no port is still reachable from the Docker host by its container address.
  Direction: misses.
  - pytest: `tests/test_compose.py::test_web_gateway_is_published_on_localhost_only`
  - pytest: `tests/test_compose.py::test_api_is_not_published`
- `nginx.conf` is checked as text, never loaded by nginx; a syntax error or an upstream that
  cannot be resolved shows only when the stack starts, and the headers, gzip and asset caching
  were never seen in a real answer, since no nginx was at hand. Direction: misses.
  - pytest: `tests/test_compose.py::test_web_gateway_proxies_api_paths_to_the_api_service`
  - pytest: `tests/test_compose.py::test_the_gateway_sends_security_headers_on_every_response`
- The suite does not exercise the GPU reservation in a container. It was verified by hand:
  with nvidia-container-toolkit installed, the compose ComfyUI used the RTX 4060 and a smoke
  job succeeded. Direction: misses.
  - pytest: `tests/test_compose.py::test_comfyui_reserves_the_gpu`

- ComfyUI 0.42.4 reads the cgroup limit, logs "RAM limited by cgroup", and its RAM-pressure cache evicts under it. This was read from source; the coordinator observed it live once on 2026-10-23: ComfyUI logged "RAM limited by cgroup to 10240 MB (host has 15856 MB)", and the cache stayed under the limit while ComfyUI peaked at 8.18 GiB during checkpoint switching with no OOM kill. The suite still does not run ComfyUI.
  This is a coordinator call, not an owner decision.
  The live observation covers one memory-limited checkpoint-switching run; it does not establish behavior across other workloads. Direction: misses.
  - pytest: `tests/test_compose.py::test_comfyui_has_memory_limit`
  - pytest: `tests/test_stack.py::test_stack_comfyui_has_memory_limit`
- A limit set too low can get ComfyUI OOM-killed, and its open jobs then become `lost`. Direction: misses.
  - pytest: `tests/test_compose.py::test_comfyui_has_memory_limit`
  - pytest: `tests/test_stack.py::test_stack_comfyui_has_memory_limit`
  - pytest: `apps/api/tests/test_reconcile.py::test_job_lost_when_comfyui_restarts_while_api_stays_up`

## Rejected
- Exposing ComfyUI's native UI to end users: it can run arbitrary workflows and has no
  authentication; users go through the api.
- A second published entry point beside the gateway (the api): each published service needs
  its own authentication review, and one entry point keeps that to one.
