# System status
format: 1
subject: apps/api/src/waifu_api/backend.py
subject: apps/api/src/waifu_api/comfyui.py
subject: apps/api/src/waifu_api/status.py
subject: apps/api/src/waifu_api/app.py
subject: apps/api/tests/fakes/fake_comfyui.py
subject: apps/api/tests/test_status.py
subject: apps/web/src/components/tools/SystemStatus.tsx
subject: apps/web/src/components/SystemStatus.test.tsx

## Commitments

- The owner chose 「只讀的系統狀態頁 (Recommended)」: the api offers a read-only status route; settings stay in deploy.yaml.
  - pytest: `apps/api/tests/test_status.py::test_status_reports_backend_and_deployment_data`
  - pytest: `apps/api/tests/test_status.py::test_status_only_reads_comfyui_and_does_not_write_jobs`
- GET /status always answers 200; an unreachable ComfyUI is status data and does not prevent the page from rendering.
  This is a coordinator call, not an owner decision.
  A backend outage must not turn a read-only status view into an api error page.
  - pytest: `apps/api/tests/test_status.py::test_unreachable_comfyui_is_reported_as_data`
  - pytest: `apps/api/tests/test_status.py::test_status_requires_same_principal_dependency_as_presets`
- The backend is reachable when the system-stats route answered with a JSON object that has a system object or a devices list.
  This is a coordinator call, not an owner decision.
  An invalid response shape must not be reported as a live backend.
  - pytest: `apps/api/tests/test_status.py::test_unreachable_comfyui_is_reported_as_data`
  - pytest: `apps/api/tests/test_status.py::test_wrong_shaped_system_stats_is_unreachable_and_short_circuits`
  - pytest: `apps/api/tests/test_status.py::test_system_stats_with_system_or_devices_is_reachable`
- The status response is a strict whitelist: backend reachability, versions, device names, total and free VRAM values, queue counts, an optional deployment default, enabled preset names and checkpoint names, plus model and LoRA presence. It never exposes argv, OS or RAM fields, Python version, paths, exception text or the ComfyUI URL.
  This is a coordinator call, not an owner decision.
  The page needs only these values to describe this deployment without disclosing process or host details.
  - pytest: `apps/api/tests/test_status.py::test_status_response_is_whitelisted`
- A model or LoRA is present when its filename occurs in ComfyUI's corresponding loader list; presence is null when that list is unknown or ComfyUI is unreachable.
  This is a coordinator call, not an owner decision.
  ComfyUI's loader lists are the available source for whether the configured filename is discoverable.
  - pytest: `apps/api/tests/test_status.py::test_status_reports_backend_and_deployment_data`
  - pytest: `apps/api/tests/test_status.py::test_loader_failures_leave_other_status_data_intact`
  - pytest: `apps/api/tests/test_status.py::test_missing_checkpoint_is_reported_absent`
  - pytest: `apps/api/tests/test_status.py::test_status_reports_declared_lora_presence`
- The status reader calls system stats, queue, checkpoint loader info and LoRA loader info with a 3-second timeout per call.
  This is a coordinator call, not an owner decision.
  The client bounds individual connection and I/O waits, but does not impose an overall deadline for a request.
  - pytest: `apps/api/tests/test_status.py::test_status_uses_three_second_timeouts_for_each_read`
- Version strings and device names from ComfyUI are truncated to at most 200 characters.
  This is a coordinator call, not an owner decision.
  Bounding the passthrough strings limits response size without changing the internal loader filenames.
  - pytest: `apps/api/tests/test_status.py::test_status_truncates_backend_strings_to_200_characters`
- A device without a string name and nonnegative integer VRAM total and free values is skipped.
  This is a coordinator call, not an owner decision.
  A partial or mistyped device record cannot supply a reliable name and memory reading.
  - pytest: `apps/api/tests/test_status.py::test_status_skips_malformed_devices`
- GET /status only makes GET requests to ComfyUI and does not write the job store.
  This is a coordinator call, not an owner decision.
  Showing system state must not submit work or alter job history.
  - pytest: `apps/api/tests/test_status.py::test_status_only_reads_comfyui_and_does_not_write_jobs`
- The deployment section lists enabled presets in catalog order and names the configured default.
  This is a coordinator call, not an owner decision.
  An empty deployment has no default and lists no presets; a populated deployment names its configured default.
  - pytest: `apps/api/tests/test_status.py::test_status_lists_only_enabled_presets_in_order`
  - pytest: `apps/api/tests/test_user_layer_contract.py::test_empty_deployment_loads_and_serves_api`
- With no enabled presets, System Status shows “Default model: none” and “No model is deployed. Follow docs/adding-models.md, then restart the api.” in its right-side drawer.
  This is a coordinator call, not an owner decision.
  An empty deployment has no default to display; the notice points to the setup instructions.
  - vitest: `apps/web/src/components/SystemStatus.test.tsx > System status > opens as a right drawer and explains a deployment without a preset`
- The api does not cache status results or poll ComfyUI for this route.
  This is a coordinator call, not an owner decision.
  A request should reflect a fresh snapshot, and updates are requested by the caller.
  - pytest: `apps/api/tests/test_status.py::test_status_reads_a_fresh_snapshot_on_each_request`

## Judgment

- The backend status dataclass names the engine version `backend_version`, matching the status response.
  This is a coordinator call, not an owner decision.
  The status page describes the backend, which is a replaceable interface that another engine could implement.
  - pytest: `apps/api/tests/test_status.py::test_status_reports_backend_and_deployment_data`

## Unobserved

- The System Status page has not been driven in a browser against a live `GET /status`; the
  direct API read on 2026-10-24 does not exercise browser parsing or rendering.
  This is a coordinator call, not an owner decision.
  The live observation covers the API response, not the page's handling of it.
  Direction: misses.
  - pytest: `apps/api/tests/test_status.py::test_status_reports_backend_and_deployment_data`
- If ComfyUI renames a status field, affected values silently become null or the device list becomes empty. Direction: misses.
  - pytest: `apps/api/tests/test_status.py::test_status_skips_malformed_devices`
- A checkpoint or LoRA listed by ComfyUI but corrupt or otherwise unloadable is still shown as present. Direction: misses.
  - pytest: `apps/api/tests/test_status.py::test_status_reports_backend_and_deployment_data`
- VRAM totals and free memory are ComfyUI's view of each device. Direction: misses.
  - pytest: `apps/api/tests/test_status.py::test_status_reports_backend_and_deployment_data`
- httpx applies each 3-second connect, read, write and pool timeout separately, so one slow-dripping response can take longer than 3 seconds per call. After system stats fails, an unavailable backend costs one timeout; a slow but answering backend can still take four calls. An overall deadline is a cheap fix and is not implemented. Direction: misses.
  - pytest: `apps/api/tests/test_status.py::test_status_uses_three_second_timeouts_for_each_read`
- The all-route Host guard for /status is tested with synthetic headers and nginx text,
  not with a real DNS-rebinding page in a browser. Direction: misses.
  This is a coordinator call, not an owner decision.
  The live browser and gateway path have not been exercised.
  - pytest: `apps/api/tests/test_admin.py::test_every_api_route_rejects_foreign_host_before_validation`
  - pytest: `tests/test_compose.py::test_every_api_proxy_location_forwards_browser_host`
- The passthrough strings are bounded to 200 characters but are not otherwise sanitised; the web must render them as text. Direction: misses.
  - pytest: `apps/api/tests/test_status.py::test_status_truncates_backend_strings_to_200_characters`
