# Jobs
format: 1
subject: apps/api/src/waifu_api/jobs.py
subject: apps/api/src/waifu_api/store.py
subject: apps/api/src/waifu_api/backend.py
subject: apps/api/src/waifu_api/comfyui.py
subject: apps/api/src/waifu_api/app.py
subject: apps/api/src/waifu_api/album_routes.py
subject: apps/api/src/waifu_api/job_routes.py
subject: apps/api/src/waifu_api/job_responses.py
subject: apps/api/src/waifu_api/job_requests.py
subject: apps/api/src/waifu_api/gallery_query.py
subject: apps/api/src/waifu_api/dependencies.py
subject: apps/api/src/waifu_api/source_image.py
subject: apps/api/src/waifu_api/regions.py
subject: apps/api/src/waifu_api/detail.py
subject: apps/api/src/waifu_api/errors.py
subject: apps/api/tests/error_bodies.py
subject: apps/api/tests/test_error_codes.py
subject: apps/api/tests/test_error_raise_sites.py

## Commitments

- The owner said 「reuse sessings欄位要分開，而不是通通擠到prompt作為字串，現在setting應該資料結構化，reuse是當初ui狀態的映射，而不是實際prompt，如果group有被變動就讓使用者自己核對，我們送出的prompt一樣作為字串顯示在card」. Reuse restores the saved UI fields, while the submitted prompt remains the string stored in `inputs`.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > submits typed fields and UI settings separately from composed prompt strings`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > restores structured fields and reports edited, deleted, and unchecked groups`
- `POST /jobs` accepts an optional version 1 or version 2 `settings` object containing the typed prompt fields, chip lists, selected tag-group snapshots and rating level or null when the preset has no rating map or reuse suppressed rating additions. Version 1 keeps `character: {id, name} | null` and has no `characters`; version 2 has no `character` and carries ordered character snapshots with `id`, `name` and `tags` and an optional `weight` from 0.5 to 1.5 that means 1 when omitted an optional `extra` string of at most 4096 characters that means empty when omitted, and an optional `tag_groups` list of at most 128 tag-group snapshots, all of kind style, that means empty when omitted, and an optional `draft` boolean, true for a character that was an unsaved draft rather than a saved card, that means false when omitted, each returned only when it was sent. Unknown keys, wrong-version fields and malformed values answer 422. At most 8 character snapshots are accepted; each character tag string is at most 4096 characters and may be empty. The serialized object is capped at 32 KiB; prompt strings use the same length bounds as their inputs, ordinary tag lists contain at most 128 entries with strings bounded to 128 characters, tag-group snapshots contain at most 128 tags with each tag bounded to 256 characters, tag-group snapshot names are 1–128 characters, character names are 1–64 characters, and ids are bounded to 128 characters. Stored version 1 rows remain readable.
  This is a coordinator call, not an owner decision.
  The two tag-group snapshot bounds let a selected pack module travel through storage and reuse while ordinary tag inputs and database tag groups keep their existing bounds.
  A character's groups travel inside that character's positive tags, so a negative group could never apply there and is refused.
  Reuse must know that a recorded character was never a card, so the `draft` flag lets it restore that character instead of reporting a missing card; the flag is optional so older jobs stay valid.
  - pytest: `apps/api/tests/test_jobs_api.py::test_settings_version_2_is_accepted_returned_and_keeps_version_1_rows_readable`
  - pytest: `apps/api/tests/test_jobs_api.py::test_character_snapshot_weight_is_optional_bounded_and_round_trips`
  - pytest: `apps/api/tests/test_jobs_api.py::test_character_snapshot_extra_is_optional_bounded_and_round_trips`
  - pytest: `apps/api/tests/test_jobs_api.py::test_character_snapshot_draft_flag_is_optional_boolean_and_round_trips`
  - pytest: `apps/api/tests/test_jobs_api.py::test_character_snapshot_tag_groups_are_optional_style_only_bounded_and_round_trip`
  - pytest: `apps/api/tests/test_jobs_api.py::test_settings_reject_unknown_malformed_wrong_version_and_oversized_values`
  - pytest: `apps/api/tests/test_jobs_api.py::test_settings_are_recorded_without_changing_generation_inputs_or_prompt`
  - pytest: `apps/api/tests/test_jobs_api.py::test_pack_module_settings_limits_round_trip_and_reuse_through_jobs_route`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > restores a null rating as the reused no-tags state on a mapped preset`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > records a null rating and hides the content controls without a rating map`
- `POST /jobs` accepts an optional `regions` object `{layout: "side_by_side", parts: [left, right]}` with exactly two strings of at most 8192 characters. The api keeps the workflow's prompt node and its text for the whole image, encodes each part with its own text encoder on the same clip, limits the left part to the left 55 percent and the right part to the right 55 percent of the width, and feeds the combination of the whole-image prompt and both areas to every input that read the prompt node. A workflow with an image or mask input, with no prompt input, or whose prompt node is not a text encoder with a connected clip read by another node answers 422 and stores nothing. The record keeps the parts in `inputs.regions`, and they take part in the idempotency hash; requests without regions keep their earlier hashes.
  This is a coordinator call, not an owner decision.
  The owner saw the first character's traits appear on the second, and a single prompt cannot keep two characters apart. Area conditioning built from core nodes does so without installing anything, and rewiring the graph at request time keeps every workflow file unchanged.
  - pytest: `apps/api/tests/test_regions.py::test_adds_one_area_per_part_and_rewires_every_reader_of_the_prompt`
  - pytest: `apps/api/tests/test_regions.py::test_new_nodes_follow_the_highest_numeric_id_and_reuse_the_prompt_clip`
  - pytest: `apps/api/tests/test_regions.py::test_rejects_a_prompt_node_it_cannot_wire`
  - pytest: `apps/api/tests/test_regions.py::test_requires_exactly_two_parts`
  - pytest: `apps/api/tests/test_jobs_api.py::test_regions_add_left_and_right_areas_after_the_lora_chain`
  - pytest: `apps/api/tests/test_jobs_api.py::test_regions_are_rejected_for_image_workflows_and_bad_shapes`
  - pytest: `apps/api/tests/test_jobs_api.py::test_regions_take_part_in_the_idempotency_hash`

- Version 2 settings accept an optional `layout` of `blend` or `side_by_side` that means `blend` when omitted and is returned only when it was sent; version 1 rejects it.
  This is a coordinator call, not an owner decision.
  The layout is part of the UI state that reuse restores, and leaving it out keeps every earlier record unchanged.
  - pytest: `apps/api/tests/test_jobs_api.py::test_settings_layout_is_optional_and_round_trips`

- Job `settings` is nullable structured display and reuse data. The server stores it as JSON, never uses it to build or validate generation inputs, and does not require it to agree with `inputs`; jobs without settings return null. Every route that returns a job includes the field.
  This is a coordinator call, not an owner decision.
  The client records the panel state while the api continues to execute only the submitted workflow inputs.
  - pytest: `apps/api/tests/test_jobs_api.py::test_settings_are_recorded_without_changing_generation_inputs_or_prompt`
  - pytest: `apps/api/tests/test_jobs_api.py::test_settings_are_returned_by_every_job_endpoint`
  - pytest: `apps/api/tests/test_job_store.py::test_job_settings_survive_store_reopen`
- Settings versions 1 and 2 accept optional `mode: "create" | "retouch"`, defaulting to
  `create`; stored settings without the field remain valid and resolve to `create`. Explicit
  `retouch` is returned and retained for reuse.
  This is a coordinator call, not an owner decision.
  The mode records which panel path produced the job without changing the submitted prompt inputs;
  omitting the implicit default preserves the previous response shape for existing settings.
  - pytest: `apps/api/tests/test_jobs_api.py::test_settings_mode_defaults_to_create_and_accepts_retouch`
  - pytest: `apps/api/tests/test_jobs_api.py::test_settings_version_2_is_accepted_returned_and_keeps_version_1_rows_readable`
- Settings participate in the idempotency request hash when present. Replaying the same key and settings returns the original job; different settings conflict. Requests without settings omit that hash member and keep their earlier hashes.
  This is a coordinator call, not an owner decision.
  A replay must identify the same recorded UI state without changing hashes for existing callers.
  - pytest: `apps/api/tests/test_jobs_api.py::test_settings_participate_in_idempotency_without_changing_legacy_hashes`
  - pytest: `apps/api/tests/test_jobs_api.py::test_character_tag_groups_take_part_in_the_idempotency_hash`
  - pytest: `apps/api/tests/test_jobs_api.py::test_presetless_request_hash_matches_pre_p1_digest`

- The owner chose 「取消即刪除 (Recommended)」: cancel a queued or running job,
  then delete it, leaving no cancelled card.
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_open_job_cancels_and_deletes`
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_failed_and_lost_jobs`
- Terminal job states are final: a state update applies only while the stored job is
  queued or running, and a losing writer changes no fields or images and deletes no history.
  This is a coordinator call, not an owner decision.
  A reader can hold an open snapshot after another reader ingests the job and deletes
  history. The SQLite state predicate rejects that stale write; serializing refreshes
  within the service and rereading the record before ingestion prevents stale image writes.
  Only a successful terminal update triggers history cleanup.
  - pytest: `apps/api/tests/test_job_store.py::test_terminal_state_updates_change_nothing`
  - pytest: `apps/api/tests/test_images.py::test_stale_reader_preserves_terminal_job_and_images`
  - pytest: `apps/api/tests/test_images.py::test_stale_success_does_not_overwrite_images`
  - pytest: `apps/api/tests/test_images.py::test_losing_terminal_writer_does_not_delete_history`
- The api lifespan starts a background ingestion loop and stops it, waiting for an active
  pass to finish, before closing the backend. It reconciles open jobs through the same
  guarded refresh path every 3 seconds by default; WAIFU_API_INGEST_INTERVAL_SECONDS
  configures a positive finite interval. An exception in one pass is logged and the next
  tick continues. With no open jobs a tick makes no backend requests.
  This is a coordinator call, not an owner decision.
  PreviewImage files can disappear on a ComfyUI restart, so ingestion must progress
  without a browser read. Running synchronous reconciliation in a worker thread keeps
  the event loop available; a stop event wakes the interval wait for orderly shutdown.
  Background passes skip submissions without a backend reference because they may
  still be in flight; startup retains recovery of unsubmitted records.
  - pytest: `apps/api/tests/test_reconcile.py::test_background_ingests_without_client_reads`
  - pytest: `apps/api/tests/test_reconcile.py::test_background_pass_failure_does_not_stop_next_pass`
  - pytest: `apps/api/tests/test_reconcile.py::test_background_stops_on_shutdown`
  - pytest: `apps/api/tests/test_reconcile.py::test_background_shutdown_waits_for_active_pass_before_closing_backend`
  - pytest: `apps/api/tests/test_reconcile.py::test_background_leaves_inflight_submission_open`
  - pytest: `apps/api/tests/test_reconcile.py::test_background_rejects_invalid_interval`

- The owner chose deleting ComfyUI history after the api ingests every image of a succeeded
  job with 「Do all three (Recommended)」, in response to
  「我從UI上delete，server端會有殘留痕跡嗎」.
  - pytest: `apps/api/tests/test_images.py::test_terminal_job_deletes_history_once_after_storage`
  - pytest: `apps/api/tests/test_images.py::test_history_is_kept_until_every_image_is_stored`
- After storing every image and recording success, the service attempts history deletion
  once through POST /history with {"delete": [ref]}. A failure is logged and ignored,
  preserves the terminal state and is never retried by subsequent reads or reconciliation.
  This is a coordinator call, not an owner decision.
  Waiting for durable images preserves their fetch references until ingestion finishes;
  recording the terminal state first prevents a cleanup failure from reopening the job
  and retrying in a loop. Deleting only that ref preserves other jobs' history.
  - pytest: `apps/api/tests/test_images.py::test_terminal_job_deletes_history_once_after_storage`
  - pytest: `apps/api/tests/test_images.py::test_history_is_kept_until_every_image_is_stored`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_delete_history_removes_only_the_requested_prompt`
- Recording a job as failed or lost also triggers the same single history deletion attempt
  when it has a backend reference.
  This is a coordinator call, not an owner decision.
  Failed and lost jobs no longer need history for ingestion, so terminal cleanup covers
  those jobs too instead of retaining their prompts.
  - pytest: `apps/api/tests/test_images.py::test_terminal_job_deletes_history_once_after_storage`
- The owner chose SQLite secure_delete for deleted job records and album memberships with
  「Do all three (Recommended)」, in response to
  「我從UI上delete，server端會有殘留痕跡嗎」.
  - pytest: `apps/api/tests/test_job_store.py::test_every_connection_enables_secure_delete`
- Every job-store connection, including connections used for migrations, enables
  PRAGMA secure_delete = ON.
  This is a coordinator call, not an owner decision.
  The pragma is a connection setting, so enabling it on each connection covers every
  deletion even when the SQLite build defaults to secure_delete off.
  - pytest: `apps/api/tests/test_job_store.py::test_every_connection_enables_secure_delete`
- Job lists support paging and a `trashed` filter.
  The caller receives only their jobs; the default list hides trashed jobs, live jobs are
  newest first by `created_at`, while
  `trashed=true` returns only trashed jobs newest first by `trashed_at`. The limit defaults
  to 100 and accepts integers 1–100; invalid limits answer 422. A before id selects later
  rows in the selected ordering, including timestamp ties; an unknown or out-of-filter
  cursor answers 404. Each page still reconciles open jobs and returns a list.
  `active=true` keeps live jobs whose stored state is queued or running, chosen before the
  limit so settled jobs fill no page, and each is refreshed as in any other list, so a job that
  settled meanwhile comes back with its final state; its cursor need not be active any more.
  It cannot be combined with `trashed=true` (422).
  This is a coordinator call, not an owner decision.
  Keeping a list response preserves existing clients, and ordering trash by its move time
  makes the newest trash the natural first page. The web restores its queue from the active
  jobs, which outgrow a page of all jobs (see the web intent).
  - pytest: `apps/api/tests/test_jobs_api.py::test_jobs_cursor_pages_cover_jobs_without_overlap`
  - pytest: `apps/api/tests/test_jobs_api.py::test_jobs_limit_bounds`
  - pytest: `apps/api/tests/test_jobs_api.py::test_jobs_default_limit_and_valid_bounds`
  - pytest: `apps/api/tests/test_jobs_api.py::test_jobs_unknown_or_foreign_cursor_is_not_found`
  - pytest: `apps/api/tests/test_jobs_api.py::test_jobs_active_pages_only_queued_and_running_jobs`
  - pytest: `apps/api/tests/test_jobs_api.py::test_jobs_active_reaches_past_the_newest_hundred_jobs`
  - pytest: `apps/api/tests/test_error_raise_sites.py::test_each_raise_site_returns_its_registered_code`
- The owner asked 「還要做圖庫搜尋(或過濾)」 and, asked which conditions, answered
  「關鍵字 (Recommended), 模型／預設集 (Recommended), 日期範圍, 類型（生成／修圖／擴圖）, 提示、負面提示、還有安全分組」;
  asked where it applies, answered 「當前檢視內 (Recommended)」. `GET /jobs`, with or without
  `trashed=true`, takes optional filters that combine with AND, each left out when absent,
  empty or only whitespace: `q`, a case-insensitive substring of the prompt, negative prompt,
  style and negative tags, tag group names and tags, or character names, tags and typed extra
  text, including a character's style groups; `prompt` and `negative_prompt`, the same match
  on that field alone; `preset`, the exact preset name, of any length; `created_from`, an inclusive lower bound, and `created_to`, an exclusive
  upper bound, on `created_at`, each a date standing for its UTC day (so `created_to` includes
  that day) or a timestamp with an offset; `kind`, `create`, `retouch` or `extend`; and `rating`, `safe`,
  `sensitive`, `unrestricted` or `none` for no rating recorded. Text comes from the job's
  settings, or from its inputs for a job without settings, and is matched literally, so `%`
  and `_` are ordinary characters; non-blank search text is kept as typed, while the preset,
  dates, kind and rating are trimmed. A job without a recorded mode, or without settings, is
  `create`, as the settings default it: the web's Create, img2img included, sends no mode, and
  every retouch job has recorded its mode since retouch existed. Filtered pages keep the
  view's order and the cursor must be in the view but need not match the filters. Invalid values answer 422 `validation_error`, and the
  filters only narrow the caller's own view.
  Each view searches only the images it shows, as the owner chose. Filtering in the list query
  keeps paging exact without a new column or index; matching ids, kinds or the rating as
  keywords would make words like `safe` select every job. The api cannot know the browser's
  time zone, so the web sends its local days as offset timestamps.
  - pytest: `apps/api/tests/test_gallery_filters.py::test_keyword_searches_the_recorded_settings_fields`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_keyword_covers_version_1_character_and_unicode_case`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_jobs_without_settings_are_searched_through_their_inputs`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_prompt_and_negative_prompt_match_only_their_own_field`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_like_wildcards_in_search_text_are_literal`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_empty_or_blank_values_mean_no_condition`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_non_blank_search_text_is_kept_as_typed_and_tokens_are_trimmed`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_preset_is_an_exact_name`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_any_preset_name_can_be_filtered`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_kind_uses_the_recorded_mode_and_an_absent_mode_is_create`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_rating_matches_a_level_or_none_recorded`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_created_dates_cover_whole_utc_days_and_timestamps_are_half_open`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_filters_combine_as_and`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_cursor_pages_through_filtered_jobs_once_in_order`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_trash_view_searches_only_trashed_jobs`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_filters_never_reach_another_principals_or_deleted_jobs`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_invalid_filter_values_answer_422_validation_error`
- Asked how to tell a Retouch job whose source came from Extend, which the record could not,
  the owner answered 「之後的工作開始記錄 (Recommended)」: from now on such jobs record it in their settings,
  and the kind filter gains 擴圖; older extended jobs still count as Retouch, with no database
  schema change. Version 2 settings accept an optional `source_origin: "extend"`, only with
  `mode: "retouch"` and a source image; any other value, `null`, a create or unmoded job, a
  job without a source, or version 1 settings answer 422, since the origin describes a kept
  source. It is stored and returned only when sent, so every other job keeps its settings,
  request hash and response shape. `kind=extend` selects jobs that recorded it, in every view,
  and `kind=retouch` still selects every retouch job, extended or not.
  Extend is a kind of retouch, and older extended jobs cannot be told apart, so a `retouch`
  that excluded recorded ones would split one kind of job by when it was made; `retouch`
  stays the whole set and `extend` is the part that can be known.
  - pytest: `apps/api/tests/test_jobs_api.py::test_settings_record_the_extend_origin_only_for_retouch_jobs`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_extend_kind_selects_recorded_extend_origins_within_retouch`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_invalid_filter_values_answer_422_validation_error`
- The owner asked 「我還要能瀏覽未被加入相簿的孤兒圖片的功能，不然歸檔困難」. `GET /jobs` takes
  `unfiled=true`, which lists only live jobs with at least one output image (index below
  the job's image count) that is in none of the caller's albums, and gives each returned job
  `unfiled_indexes`, those images' indexes ascending; without the filter the field is absent.
  It combines with the gallery filters, `before` and `limit` like any other filter, and
  `unfiled=true` with `trashed=true` answers 422 `validation_error`. Membership is read with
  the page, so an image added to an album leaves the next list and a removed one returns.
  Albums file single images, so a job can be half filed and the web needs the indexes to show
  only the images still waiting; a field present only under the filter keeps every other job
  response unchanged. Trash is not where filing happens, and its jobs already leave album
  views, so combining the two is refused rather than given a meaning.
  - pytest: `apps/api/tests/test_gallery_filters.py::test_unfiled_lists_jobs_with_an_image_in_no_album_and_names_those_images`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_filing_an_image_takes_it_out_of_the_next_unfiled_list`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_unfiled_never_lists_trashed_or_deleted_jobs`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_unfiled_counts_only_the_callers_albums_and_jobs`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_a_membership_past_the_jobs_images_files_nothing`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_unfiled_combines_with_filters_and_pages_once_in_order`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_unfiled_rejects_the_trash_view_and_non_boolean_values`
  - pytest: `apps/api/tests/test_error_raise_sites.py::test_each_raise_site_returns_its_registered_code[jobs-unfiled-trashed]`
- The owner chose 「加入垃圾桶」: a succeeded, failed or lost job can be moved to trash; queued
  and running jobs answer 409. Trashed jobs are hidden from the default job list and album
  image lists while their memberships remain and return on restore. Trashing frees its
  idempotency key. The API keeps trash for 30 days by default, reports `trashed_at` and
  `purge_at`, and still supports permanent deletion.
  - pytest: `apps/api/tests/test_jobs_api.py::test_trash_rejects_active_jobs`
  - pytest: `apps/api/tests/test_jobs_api.py::test_trash_refreshes_under_lock_before_checking_job_state`
  - pytest: `apps/api/tests/test_jobs_api.py::test_terminal_failed_and_lost_jobs_can_be_trashed`
  - pytest: `apps/api/tests/test_jobs_api.py::test_trash_restore_routes_lists_order_summary_and_cursors`
  - pytest: `apps/api/tests/test_jobs_api.py::test_idempotency_key_is_freed_when_job_is_trashed`
  - pytest: `apps/api/tests/test_albums.py::test_trashing_hides_album_images_and_restore_returns_memberships`
- `POST /jobs/{id}/trash` and `/restore` require the principal and answer 200 with the current
  job on repeated calls; unknown and foreign ids answer 404. Trash refreshes the job while
  holding the refresh lock before rejecting queued or running work.
  This is a coordinator call, not an owner decision.
  Returning the current representation makes retries safe, while refresh closes the race with
  ingestion completing a job as trash is requested.
  - pytest: `apps/api/tests/test_jobs_api.py::test_trash_restore_routes_lists_order_summary_and_cursors`
  - pytest: `apps/api/tests/test_jobs_api.py::test_trash_and_restore_hide_unknown_and_foreign_jobs`
  - pytest: `apps/api/tests/test_jobs_api.py::test_trash_routes_and_summary_require_principal`
- `GET /jobs/trash/summary` reports the caller's trash count and configured retention days;
  it answers zero retention when automatic purge is disabled.
  This is a coordinator call, not an owner decision.
  The gallery needs the count and retention setting to describe the Trash view.
  - pytest: `apps/api/tests/test_jobs_api.py::test_trash_restore_routes_lists_order_summary_and_cursors`
  - pytest: `apps/api/tests/test_jobs_api.py::test_trash_summary_reports_disabled_retention`
- `DELETE /jobs/{id}?only_if_trashed=true` permanently deletes only a trashed job, answering
  409 `not trashed` for a live job and 404 for an unknown or foreign job. Unqualified DELETE
  remains permanent deletion for jobs in any state.
  This is a coordinator call, not an owner decision.
  A stale tab must not permanently delete a job another tab restored.
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_trashed_guards_permanent_delete`
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_succeeded_job_removes_record_and_images`
- The owner asked 「垃圾桶清空機制是否開優化？還有任務完成的相簿更新也該優化，操作體驗很卡」 and
  answered 「兩個都做，排最前面 (Recommended)」, whose description asked for
  「伺服器端一次清空／批次操作的 API，加上工作完成時只局部更新、合併重新整理」 and said 「不改資料庫結構。」.
  `POST /jobs/trash/empty` permanently deletes the caller's trashed jobs, the most recently
  trashed first, and answers `{deleted, ids, failed, remaining}`: how many it deleted, which, which
  it could not delete, and the caller's trash count afterwards. An optional `limit` from 1 to 500
  deletes at most that many, so a client can empty a large trash in parts and show its progress;
  without it a request deletes at most 500, as many as a batch takes, and a larger trash takes more
  requests. It reads the trashed ids once, then deletes them 50 at a time, each part under the refresh
  lock and the lock let go between parts, and reads each job again under the lock and deletes it
  only while it is still the caller's and still trashed, as `only_if_trashed` does: a job restored
  while the empty runs stays, and a job trashed after it read the ids waits for the next empty.
  Each deletion removes the images, their cached sizes and thumbnails, the album items, the
  favorites and the record as a single delete does. A job whose record cannot be deleted keeps its
  record and its images to be tried again, is answered among `failed`, and the empty goes on with
  the others; a job whose files cannot be removed once its record is gone counts as deleted, as for
  a single delete. `POST /jobs/batch` takes `{action, ids}`, with
  `action` one of `trash`, `restore` and `delete` and from 1 to 500 ids, and answers
  `{results: [{id, status, job?}]}`, one result per id in order. Each id follows its single route's
  rules: `ok`, with the job after a trash or restore; `job_not_found` for an unknown or foreign id;
  `job_active` for a queued or running job moved to the trash; and `job_not_trashed` for a
  permanent delete of a live job, because `delete` is always guarded as `only_if_trashed` is. An
  unexpected failure with one id, as when its record cannot be deleted, answers `internal_error`
  for that id alone, and the ids after it still go. These statuses are registered error codes, and a request outside the
  limits answers 422 `validation_error`. The batch takes its ids 50 at a time under the refresh lock
  as the empty does. Both require the principal and change no schema.
  The routes, their shapes, the parts of 50, the limit of 500, its cap on an empty without a limit
  and the per-id failure are coordinator calls.
  Hundreds of trashed jobs took a request, an album list read and a trash summary read each, one
  at a time, which is what made emptying the trash slow. One lock hold for the whole trash would
  hold generation refresh and every other request back for as long as the empty runs, and one
  hold per job would let a refresh in between every two deletions for no gain. Reading the ids once
  keeps an empty from chasing jobs trashed while it runs, and reading each job again under the lock
  is what keeps a restore made meanwhile, as the single guarded delete does. Answering per id lets a
  client report each job as it did when it sent one request per job. A failure that ended the whole
  request after earlier jobs were deleted answered 500 for jobs that were gone, so the client
  reported them all as failed and kept them on screen; answering the failure for its own id keeps
  what was done and says what was not. No single request should hold work without a bound, so an
  empty without a limit stops at the batch's 500 too.
  - pytest: `apps/api/tests/test_jobs_api.py::test_batch_answers_each_id_by_the_rules_of_its_single_route`
  - pytest: `apps/api/tests/test_jobs_api.py::test_batch_trash_refuses_an_active_job_and_moves_the_others`
  - pytest: `apps/api/tests/test_jobs_api.py::test_batch_takes_at_most_500_ids_and_at_least_one`
  - pytest: `apps/api/tests/test_jobs_api.py::test_empty_trash_deletes_every_trashed_job_of_the_caller_with_its_images`
  - pytest: `apps/api/tests/test_jobs_api.py::test_empty_trash_with_a_limit_deletes_the_most_recently_trashed_first`
  - pytest: `apps/api/tests/test_jobs_api.py::test_empty_trash_keeps_a_job_restored_while_it_runs`
  - pytest: `apps/api/tests/test_jobs_api.py::test_empty_trash_and_batch_take_the_refresh_lock_once_per_chunk`
  - pytest: `apps/api/tests/test_jobs_api.py::test_empty_trash_and_batch_require_the_principal`
  - pytest: `apps/api/tests/test_jobs_api.py::test_batch_answers_internal_error_for_a_job_it_cannot_delete_and_goes_on`
  - pytest: `apps/api/tests/test_jobs_api.py::test_empty_trash_answers_the_jobs_it_cannot_delete_and_deletes_the_others`
  - pytest: `apps/api/tests/test_jobs_api.py::test_empty_trash_without_a_limit_deletes_at_most_500_in_parts_of_50`
- `DELETE /jobs/{id}?only_if_queued=true` cancels and deletes only a job whose prompt still
  waits in ComfyUI's pending queue. Under the refresh lock it reads the stored job. A job recorded
  in any state but `queued` answers 409 `job_not_queued` ("not queued") and nothing is sent to
  ComfyUI. For a queued job with a prompt, the delete itself never uses ComfyUI's cancel route,
  which interrupts a prompt that has started. It reads ComfyUI's queue first. If ComfyUI is
  running the prompt, the job is recorded as `running` and answers 409. If the prompt is in
  neither queue, it left the queue before this delete, because it finished or a ComfyUI restart
  lost it: nothing is dequeued, the job takes the outcome in ComfyUI's history, or becomes `lost`
  without one, and answers 409; it is never purged in this case. A `lost` job records no image
  count, so an image file already stored stays on disk but is not shown in the gallery, and it is
  removed when the job is deleted. If the prompt is pending, it is taken out with
  `POST /queue {"delete": [id]}`, which ComfyUI does under its queue's lock only while the prompt
  is still pending, and which never interrupts. The queue is then read again. If ComfyUI is now
  running the prompt, the job is recorded as `running` and answers 409. If the prompt is still
  pending, the delete answers 503 `backend_unavailable`. If ComfyUI's history holds an outcome,
  the job takes that outcome, read once, and answers 409. Only when the prompt was pending before
  and is in neither queue nor the history afterwards did this delete remove it: its history is
  cleaned and the job is purged.
  If a queue read, the dequeue, the history read or an image fetch fails, the delete answers 503
  `backend_unavailable`. Nothing running is touched and the record is not purged, but when the
  failure comes after the dequeue, the prompt is already out of ComfyUI's queue, and the job's
  next refresh finds it `lost`. The history cleanup before the purge is best effort, as for every
  delete: a failure there is logged and the delete still answers 204. An unknown or foreign job
  answers 404. With `only_if_trashed` too, both guards must hold, and `only_if_trashed` is
  checked first. A trashed job is never queued, because trash refuses queued and running jobs,
  so the two together delete nothing: a live job answers `job_not_trashed` and a trashed one
  `job_not_queued`.
  This is a coordinator call, not an owner decision.
  The queue's batch cancel deletes the queued jobs one after another after a confirmation, and
  the first of them can start generating in between. The owner answered
  「勾選多個 + 取消全部排隊 (Recommended)」, whose description read
  「佇列清單可以勾選多個工作一起取消，另有一顆「取消全部排隊中」，都會先跳確認；正在生成的那個另外處理」
  (see the web intent), so a batch must never stop the job that is generating. The api's lock does
  not hold ComfyUI's scheduler back. A prompt that ComfyUI starts after the api last read the
  queue would be interrupted by the cancel route, while a pending-only removal leaves it running,
  and the read afterwards tells the two apart. Absence from both queues and the history also
  follows a ComfyUI restart, so only a prompt seen pending before the dequeue counts as removed by
  it; otherwise a restart would purge a job and its stored images. A failed read cannot show what
  happened, so the job is not purged; the dequeue cannot be undone, which is why the record may
  turn `lost` afterwards. One window remains and is accepted as a coordinator call: a prompt
  pending at the first read that starts and finishes before the dequeue, after which ComfyUI
  restarts and loses its history between the second queue read and the history read, looks like
  one this delete removed, so the job is purged. No ComfyUI answer at that point tells the two
  apart, the window needs a ComfyUI restart between two consecutive requests, and the job purged
  is one the user asked to cancel. The history cleanup only frees ComfyUI's memory of a prompt
  that no longer runs, so failing it must not keep a job the user cancelled. Rejecting the
  combined flags outright would add a rule no client needs, and requiring both keeps each guard's
  meaning.
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_queued_cancels_and_deletes_a_queued_job`
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_queued_keeps_a_running_job_and_does_not_cancel_it`
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_queued_keeps_a_finished_job`
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_queued_with_only_if_trashed_requires_both_and_deletes_nothing`
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_queued_cancels_a_job_waiting_behind_the_running_one_and_keeps_the_running_one`
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_queued_keeps_a_prompt_that_starts_just_before_the_dequeue`
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_queued_refreshes_a_job_that_finishes_just_before_the_dequeue`
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_queued_answers_503_and_purges_nothing_when_comfyui_fails`
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_queued_sends_nothing_while_comfyui_is_down`
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_queued_deletes_a_queued_job_not_yet_submitted_without_calling_comfyui`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_dequeue_removes_only_a_pending_prompt`
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_queued_answers_503_when_comfyui_keeps_the_prompt_after_the_dequeue`
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_queued_settles_a_job_that_left_the_queue_before_the_delete`
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_queued_marks_a_job_lost_after_a_comfyui_restart_and_keeps_its_cached_image`
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_queued_answers_503_when_a_finished_job_cannot_be_read`
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_queued_answers_503_when_the_history_read_fails`
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_queued_reads_the_outcome_of_a_job_finished_in_the_window_once`
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_queued_still_deletes_when_the_history_cleanup_fails`
  - pytest: `apps/api/tests/test_error_raise_sites.py::test_each_raise_site_returns_its_registered_code`
- A queued job deleted with `only_if_queued` before its submission to ComfyUI returns has no
  prompt yet, so it is purged without calling ComfyUI. When the submission then returns, create
  finds the record gone and cancels the prompt it just submitted through ComfyUI's cancel route,
  as for any job deleted during its submission. That cancel can interrupt the prompt if ComfyUI
  started it at once.
  This is a coordinator call, not an owner decision.
  That prompt belongs to the job the user chose to cancel, so stopping it is what the user asked
  for. The batch's rule protects only the job that was generating when the user confirmed, and
  this prompt was not.
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_queued_deletes_a_queued_job_not_yet_submitted_without_calling_comfyui`
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_during_submit_cancels_orphan_prompt`
- A job delete removes all album items, the favorites of its images, its cover and image sizes
  and the job record together in one SQLite transaction first, and only then its files. A failed
  record delete keeps the record, its memberships and every file, so a retry starts over. The files
  are removed once the refresh lock is let go. A failure to remove them after the record is gone is
  logged, leaves the files and their removal marker until the background pass removes them, and
  the job counts as deleted. The single delete, the batch, the empty and the retention purge share this path.
  This is a coordinator call, not an owner decision.
  The filesystem and SQLite cannot change together. Removing the files first let a removal that
  failed partway leave a record whose images were already gone, which a restore turned into a
  broken live job. With the record first, a failure either changes nothing or leaves only stray
  files, and once the record is gone the job is gone for the user, so reporting it as deleted is
  what the user sees. Removing items and the record in one transaction prevents concurrent tagging
  from leaving dangling items.
  - pytest: `apps/api/tests/test_albums.py::test_job_delete_purges_every_album`
  - pytest: `apps/api/tests/test_albums.py::test_failed_image_removal_after_the_record_is_deleted_still_deletes_the_job`
  - pytest: `apps/api/tests/test_jobs_api.py::test_a_job_whose_files_cannot_be_removed_is_deleted_by_every_delete_and_logged`
  - pytest: `apps/api/tests/test_jobs_api.py::test_failed_record_delete_keeps_the_record_and_its_images`
  - pytest: `apps/api/tests/test_albums.py::test_job_delete_during_tagging_cannot_leave_dangling_item`
  - pytest: `apps/api/tests/test_albums.py::test_tagging_during_job_delete_cannot_leave_dangling_item`
  - pytest: `apps/api/tests/test_albums.py::test_purging_or_deleting_a_job_removes_its_favorites`
  - pytest: `apps/api/tests/test_albums.py::test_failed_job_record_delete_keeps_memberships_and_favorites`
- Before a delete removes a job's record, on every path (the single delete, the batch, the empty
  and the retention purge), it writes a removal marker for the job under the image root,
  `.pending-removal/<id>`, created in one step and synced to disk; once the record is gone and the
  files are removed, it deletes the marker. A failed record delete clears the marker. The background
  loop's hourly pass finishes what markers name, at most 100 a pass, whatever the trash retention: a
  marked job with no record loses its directory and then its marker; a marked job whose record
  exists, in any state, keeps its files and loses only the marker; a marker whose name is not a job
  id is logged and left alone. A removal that fails is logged and keeps its marker for a later pass.
  The pass never scans the image root for directories, so it removes only what a delete marked.
  This is a coordinator call, not an owner decision.
  It follows the owner's choice of 「Do all three (Recommended)」 in response to
  「我從UI上delete，server端會有殘留痕跡嗎」 (see the items above): deleting the record first keeps
  a failed delete from leaving a broken job, and the markers keep a removal that failed, or a crash
  between the record delete and the removal, from leaving traces. The database and the image
  directory are configured apart, so the api can start on an empty, moved-aside or mistyped
  database beside a user's images; a pass that judged directories by a scan would then delete them
  all, a little each hour and beyond undoing, where the same mistake otherwise shows only an empty
  gallery. A marker is written only by a delete, so in that case nothing is marked and nothing is
  removed; a marker another database's delete wrote names a job that database deleted, so removing
  its files is still right. The marker goes down before the commit and the check and the drop run
  under the refresh lock, which a delete holds from marking to commit, so the pass never takes a
  marker of a delete still under way for one whose record survived.
  - pytest: `apps/api/tests/test_jobs_api.py::test_the_sweep_beside_an_empty_or_another_database_removes_nothing`
  - pytest: `apps/api/tests/test_jobs_api.py::test_every_delete_marks_the_job_for_removal_before_deleting_its_record`
  - pytest: `apps/api/tests/test_jobs_api.py::test_a_failed_file_removal_keeps_its_marker_and_the_next_sweep_finishes_it`
  - pytest: `apps/api/tests/test_jobs_api.py::test_a_failed_record_delete_keeps_the_files_and_the_job_and_leaves_no_marker`
  - pytest: `apps/api/tests/test_jobs_api.py::test_a_crash_between_the_record_delete_and_the_file_removal_is_finished_by_the_sweep`
  - pytest: `apps/api/tests/test_jobs_api.py::test_a_marker_whose_record_exists_is_dropped_and_the_files_kept`
  - pytest: `apps/api/tests/test_jobs_api.py::test_a_removal_marker_that_names_no_job_is_ignored_and_logged`
  - pytest: `apps/api/tests/test_jobs_api.py::test_removal_markers_take_only_job_id_names`
  - pytest: `apps/api/tests/test_jobs_api.py::test_a_sweep_waits_for_a_delete_that_has_marked_and_not_yet_committed`
  - pytest: `apps/api/tests/test_jobs_api.py::test_the_sweep_handles_at_most_its_limit_of_markers_each_time`
  - pytest: `apps/api/tests/test_jobs_api.py::test_the_sweep_handles_100_markers_a_time_by_default`
  - pytest: `apps/api/tests/test_reconcile.py::test_marked_files_are_swept_on_the_hourly_tick_also_without_trash_retention`
- Files without a record and without a marker stay where they are: strays an earlier build or a
  crash left before the markers existed, and the files of a job whose id is not one the api makes,
  which is deleted unmarked. Direction: other: deliberate limit.
  This is a coordinator call, not an owner decision.
  Telling such leftovers apart from a user's images would mean guessing from a scan, which risks
  the images whenever the database beside them is not the matching one.
  - pytest: `apps/api/tests/test_jobs_api.py::test_the_sweep_beside_an_empty_or_another_database_removes_nothing`
  - pytest: `apps/api/tests/test_jobs_api.py::test_a_removal_marker_that_names_no_job_is_ignored_and_logged`
- Job ids are generated by the api. ComfyUI's `prompt_id` is kept only as an internal backend
  reference used to follow and reconcile the job and is never exposed as an identifier, so a
  backend swap does not change a job's identity.
  This is a coordinator call, not an owner decision.
  A backend prompt id can change with the engine, while an api-generated id keeps the client's durable job identity stable.
  - pytest: `apps/api/tests/test_jobs_api.py::test_job_ids_are_generated_by_api_not_backend`
- A job record, including the workflow name and contract version it ran with, survives an
  api restart until permanent deletion or expiration from trash.
  This is a coordinator call, not an owner decision.
  Keeping the record until explicit deletion or the configured trash retention expires
  preserves job history across api replacement while allowing eventual cleanup.
  - pytest: `apps/api/tests/test_job_store.py::test_job_survives_api_restart`
  - pytest: `apps/api/tests/test_jobs_api.py::test_create_job_submits_contract_inputs`
  - pytest: `apps/api/tests/test_jobs_api.py::test_default_app_keeps_jobs_across_restart`
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_succeeded_job_removes_record_and_images`
  - pytest: `apps/api/tests/test_reconcile.py::test_trash_sweep_runs_on_first_background_tick_with_hourly_cap`
- Every job record carries the principal that created it (`local` in v1), and an idempotency
  key is unique per principal, so per-user ownership can be added without a data migration.
  This is a coordinator call, not an owner decision.
  Per-principal keys prevent one user's idempotency key from colliding with another user's key when authentication is added.
  - pytest: `apps/api/tests/test_job_store.py::test_job_records_its_principal`
  - pytest: `apps/api/tests/test_jobs_api.py::test_idempotency_key_is_scoped_per_principal`
  - pytest: `apps/api/tests/test_jobs_api.py::test_create_job_submits_contract_inputs`
- The workflow contract is the allowlist of what a caller can change. Inputs are validated
  against it before anything reaches ComfyUI: an unknown input, a wrong type or an
  out-of-bounds value is rejected with 422 and nothing is stored, uploaded or submitted, and
  the rest of the submitted prompt is the workflow file unchanged except for the LoRA chain the
  api inserts for the preset's LoRAs. Contracts may declare an `image` input and, alongside it,
  at most one `mask` input; neither image value is accepted in request `inputs`. A mask-bearing
  workflow requires a mask, and a mask sent to a workflow without one is rejected with 422.
  This is a coordinator call, not an owner decision.
  If callers could pass filenames here, a name such as `x [output]` or `x [input]` could make
  `LoadImage` read any file in ComfyUI's other directories, so image inputs are never taken
  from `inputs`. The selected preset carries LoRA choices, and the api inserts their chain using
  the workflow contract after setting the caller's allowed inputs.
  A workflow with an image input is refused with 422 ("workflow requires a source image") when
  no source image is supplied; a mask workflow without its mask is refused with 422 ("mask is
  required for this workflow"). Image and mask inputs are never accepted in `inputs`.
  - pytest: `apps/api/tests/test_jobs_api.py::test_invalid_input_is_rejected_without_submission`
  - pytest: `apps/api/tests/test_jobs_api.py::test_create_job_submits_contract_inputs`
  - pytest: `apps/api/tests/test_jobs_api.py::test_preset_loras_are_applied_and_recorded`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_input_is_rejected_from_request_inputs`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_workflow_requires_a_source_image`
  - pytest: `apps/api/tests/test_jobs_api.py::test_mask_required_for_mask_workflow_and_rejected_by_other_workflow`
  - pytest: `apps/api/tests/test_jobs_api.py::test_missing_workflow_422_does_not_echo_source_data`
  - pytest: `apps/api/tests/test_jobs_api.py::test_txt2img_rejects_a_source_without_side_effects`
  - pytest: `apps/api/tests/test_jobs_api.py::test_overlong_source_data_maps_to_413_without_echoing_base64`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_signature_error_happens_before_storage`
- An uploaded source follows its job and is removed with it, following
  「跟著 job 走 (Recommended)」.
  - pytest: `apps/api/tests/test_jobs_api.py::test_img2img_upload_is_stored_and_submitted_by_contract_field`
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_open_source_job_cancels_and_removes_source`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_and_n_output_images_share_job_directory_without_counting_source`
- A copy made for an `image` or `source` reference follows its new job and is removed with it.
  This is a coordinator call, not an owner decision.
  The new job stays self-contained and its
  source remains reusable.
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_is_copied_served_and_deleted_with_its_new_job`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_reference_is_copied_and_reusable_after_origin_delete`
- A mask upload or same-principal earlier-mask reference is normalized to an 8-bit grayscale PNG
  at the EXIF-corrected source dimensions, stored by SHA-256 beside the source, copied to a new
  job, uploaded to ComfyUI as a temporary content-addressed image, and recorded with its
  dimensions and coverage. `GET /jobs/{id}/mask` serves it only to that job's principal; trash
  keeps it and permanent deletion removes it.
  This is a coordinator call, not an owner decision.
  The mask is a job input artifact and must stay paired with the source through reuse and deletion.
  - pytest: `apps/api/tests/test_mask_image.py::test_quadrant_mask_keeps_grayscale_values_and_records_rounded_coverage`
  - pytest: `apps/api/tests/test_mask_image.py::test_exif_rotated_source_uses_corrected_dimensions`
  - pytest: `apps/api/tests/test_jobs_api.py::test_inpaint_upload_is_normalized_stored_submitted_and_served`
  - pytest: `apps/api/tests/test_jobs_api.py::test_earlier_mask_is_copied_and_reused_by_the_same_principal`
  - pytest: `apps/api/tests/test_jobs_api.py::test_earlier_mask_is_hidden_when_unknown_or_owned_by_another_principal`
  - pytest: `apps/api/tests/test_jobs_api.py::test_mask_hash_participates_in_idempotency_and_delete_removes_mask`
- The api stores each source under its new job's image directory and serves it from
  `GET /jobs/{id}/source` only to that job's principal.
  This is a coordinator call, not an owner decision.
  The `source` subdirectory keeps the output image count unchanged. The route serves any stored
  source kind through its SHA-256 and media type from the new job's copy; it lets the web show
  the source only for the caller's own job.
  - pytest: `apps/api/tests/test_jobs_api.py::test_img2img_upload_is_stored_and_submitted_by_contract_field`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_is_copied_served_and_deleted_with_its_new_job`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_reference_is_copied_and_reusable_after_origin_delete`
  - pytest: `apps/api/tests/test_jobs_api.py::test_job_source_is_private_and_absent_source_is_not_found`
  - pytest: `apps/api/tests/test_jobs_api.py::test_tampered_source_sha256_is_rejected_without_reading_a_path`
- A `GET /jobs/{id}/source` request for an existing job without a stored source answers 404.
  This is a coordinator call, not an owner decision.
  - pytest: `apps/api/tests/test_jobs_api.py::test_job_source_is_private_and_absent_source_is_not_found`
- `POST /jobs` accepts an optional JSON source with kind `upload` and base64 data. The api
  derives its media type from the signature; no 422 echoes request values.
  This is a coordinator call, not an owner decision.
  One JSON request keeps submission and idempotency on one endpoint without adding a multipart
  dependency or leaving an upload before its job exists.
  - pytest: `apps/api/tests/test_jobs_api.py::test_img2img_upload_is_stored_and_submitted_by_contract_field`
  - pytest: `apps/api/tests/test_jobs_api.py::test_missing_workflow_422_does_not_echo_source_data`
  - pytest: `apps/api/tests/test_jobs_api.py::test_overlong_source_data_maps_to_413_without_echoing_base64`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_base64_field_limit_is_pinned_without_a_python_validator`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_signature_error_happens_before_storage`
- The api uploads a source to ComfyUI with file field `image`, `type=temp` and
  `overwrite=true`, then uses ComfyUI's returned name with `[temp]` for the workflow image
  input.
  This is a coordinator call, not an owner decision.
  - pytest: `apps/api/tests/test_comfyui_client.py::test_upload_posts_temp_image_and_returns_comfyui_name`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_upload_uses_name_returned_by_comfyui`
  - pytest: `apps/api/tests/test_jobs_api.py::test_img2img_upload_is_stored_and_submitted_by_contract_field`
- Source uploads and resolved references are limited to 8 MiB, 24 megapixels and 8192 pixels
  per side, and animation is rejected for PNG and WebP. For WebP, the api uses the larger width
  and height from the
  VP8X canvas and VP8 or VP8L bitstream. The field-length cap maps to 413 with a fixed 8 MiB
  message. The api checks dimensions and animation from the file header without decoding image
  pixels.
  This is a coordinator call, not an owner decision.
  ComfyUI 0.42.4 decodes every frame through PyAV as float32 before scaling, so a signature
  check alone does not bound its memory use.
  - pytest: `apps/api/tests/test_source_image.py::test_side_limit_is_exactly_8192_for_each_format`
  - pytest: `apps/api/tests/test_source_image.py::test_pixel_limit_accepts_24_million_and_rejects_more`
  - pytest: `apps/api/tests/test_source_image.py::test_twenty_five_megapixels_exceeds_source_cap`
  - pytest: `apps/api/tests/test_source_image.py::test_animated_source_images_are_rejected`
  - pytest: `apps/api/tests/test_source_image.py::test_webp_caps_use_the_larger_canvas_or_bitstream_dimensions`
  - pytest: `apps/api/tests/test_source_image.py::test_decoded_source_size_accepts_exactly_8_mib`
  - pytest: `apps/api/tests/test_source_image.py::test_decoded_source_size_rejects_one_byte_over_8_mib`
  - pytest: `apps/api/tests/test_jobs_api.py::test_overlong_source_data_maps_to_413_without_echoing_base64`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_uses_the_upload_image_parser`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_uses_the_upload_dimension_caps`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_over_source_size_limit_returns_413_without_side_effects`
- Source creation validates the request before side effects, checks an idempotency key before
  storing or uploading, creates the job record, then rechecks it under the refresh lock before
  storing the source. A missing record stops creation; otherwise the api uploads the source
  and submits the prompt. For references, workflow and input validation precede the key lookup,
  which precedes resolving the origin.
  This is a coordinator call, not an owner decision.
  This order avoids orphan uploads on invalid requests and retries, and prevents source files
  from being written for a job deleted before storage. Deferring reference resolution also lets
  an idempotent retry succeed after the origin is gone.
  - pytest: `apps/api/tests/test_jobs_api.py::test_store_record_precedes_source_upload`
  - pytest: `apps/api/tests/test_jobs_api.py::test_deleted_record_before_source_storage_skips_write_and_upload`
  - pytest: `apps/api/tests/test_jobs_api.py::test_reference_record_precedes_copy_and_comfyui_upload`
  - pytest: `apps/api/tests/test_jobs_api.py::test_deleted_reference_record_skips_copy_and_upload`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_retry_is_idempotent_and_a_different_source_conflicts`
  - pytest: `apps/api/tests/test_jobs_api.py::test_overlong_source_data_maps_to_413_without_echoing_base64`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_idempotency_hashes_reference_and_checks_key_first`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_reference_idempotency_hashes_origin_and_checks_key_first`
  - pytest: `apps/api/tests/test_jobs_api.py::test_unknown_workflow_is_rejected_before_source_reference_resolution`
  - pytest: `apps/api/tests/test_jobs_api.py::test_txt2img_rejects_a_reference_without_side_effects`
- A source contributes its decoded-byte SHA-256 for uploads, its kind and origin job id for
  prior-source references, or its kind, origin job id and index for output references to the
  idempotency request hash. A present mask contributes the SHA-256 of its normalized PNG. When
  no source or mask is sent, the corresponding keys are omitted, preserving hashes for existing
  requests; reusing a key with a different body answers 409.
  This is a coordinator call, not an owner decision.
  A different source or normalized mask must conflict on a reused key without changing hashes
  for existing requests that have neither; a source reference hashes its identity, not the bytes
  it resolves to.
  - pytest: `apps/api/tests/test_jobs_api.py::test_duplicate_idempotency_key_submits_once`
  - pytest: `apps/api/tests/test_jobs_api.py::test_idempotency_key_reuse_with_different_body_conflicts`
  - pytest: `apps/api/tests/test_jobs_api.py::test_concurrent_duplicate_idempotency_key_returns_the_same_job`
  - pytest: `apps/api/tests/test_jobs_api.py::test_idempotency_key_is_free_after_delete`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_retry_is_idempotent_and_a_different_source_conflicts`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_idempotency_hashes_reference_and_checks_key_first`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_reference_idempotency_hashes_origin_and_checks_key_first`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_request_hash_uses_origin_identity`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_reference_request_hash_uses_origin_identity`
  - pytest: `apps/api/tests/test_jobs_api.py::test_presetless_request_hash_matches_pre_p1_digest`
- A request without a mask keeps its earlier idempotency hash, and a mask's normalized-byte hash
  participates only when the request carries one.
  This is a coordinator call, not an owner decision.
  Adding mask identity without a conditional field would change hashes for existing callers.
  - pytest: `apps/api/tests/test_jobs_api.py::test_mask_hash_participates_in_idempotency_and_delete_removes_mask`
  - pytest: `apps/api/tests/test_jobs_api.py::test_requests_without_masks_keep_txt2img_and_img2img_paths`
- When `POST /jobs` includes a preset, it must name an enabled preset whose txt2img, img2img or
  inpaint workflow matches the requested workflow; a disabled or mismatched preset answers 422, the job
  records the preset name, and the preset's LoRAs are applied while its tags and params are not
  applied to the submitted inputs.
  This is a coordinator call, not an owner decision.
  A mismatched preset would make the job's recorded preset name untrue about the
  workflow that ran. Its LoRAs change the graph while preset tags and params remain outside the
  caller's effective inputs.
  - pytest: `apps/api/tests/test_jobs_api.py::test_disabled_preset_is_rejected`
  - pytest: `apps/api/tests/test_jobs_api.py::test_mismatched_preset_and_workflow_is_rejected`
  - pytest: `apps/api/tests/test_jobs_api.py::test_preset_is_recorded_without_applying_params_or_tags`
  - pytest: `apps/api/tests/test_jobs_api.py::test_preset_loras_are_applied_and_recorded`
  - pytest: `apps/api/tests/test_jobs_api.py::test_img2img_preset_workflow_passes_preset_workflow_check`
  - pytest: `apps/api/tests/test_jobs_api.py::test_inpaint_preset_workflow_is_accepted_for_job_creation`
- When `POST /jobs` has no preset and the deployment has no default, it answers 422 with `no model is deployed` and does not submit a job.
  This is a coordinator call, not an owner decision.
  An empty deployment remains a valid API state and must not become a server error when a caller submits without a preset.
  - pytest: `apps/api/tests/test_user_layer_contract.py::test_empty_deployment_loads_and_serves_api`
- When a preset supplies LoRAs, the job record's `inputs.loras` lists each name, lock sha256,
  model strength and CLIP strength after contract inputs and any source image reference. Jobs
  without applied LoRAs have no `inputs.loras` entry.
  This is a coordinator call, not an owner decision.
  The record states which lock entries and strengths produced its prompt; a missing hash remains
  null rather than being recomputed from the model file.
  - pytest: `apps/api/tests/test_jobs_api.py::test_preset_loras_are_applied_and_recorded`
  - pytest: `apps/api/tests/test_jobs_api.py::test_txt2img_only_preset_builds_chain_and_records_nullable_hash`
  - pytest: `apps/api/tests/test_jobs_api.py::test_img2img_lora_record_follows_source_reference`
  - pytest: `apps/api/tests/test_jobs_api.py::test_request_without_preset_does_not_apply_catalog_loras`
- `GET /jobs/{id}` returns `inputs.loras` exactly as stored on the job record.
  This is a coordinator call, not an owner decision.
  Keeping the job response aligned with the record lets clients recover the preset's applied
  LoRAs from the same route that returns other recorded inputs.
  - pytest: `apps/api/tests/test_jobs_api.py::test_txt2img_only_preset_builds_chain_and_records_nullable_hash`
- Preset LoRAs do not enter the idempotency request hash. A retry with the same request key and
  body returns the original job and its original recorded LoRAs after the catalog changes.
  This is a coordinator call, not an owner decision.
  Presets are baked into the api image, so a preset change between a request and retry requires a
  redeploy; the retry therefore returns the original job.
  - pytest: `apps/api/tests/test_jobs_api.py::test_preset_lora_retry_keeps_original_record_when_catalog_changes`
- `loras` is not an accepted request input. A request that puts it in `inputs` receives the
  existing 422 unknown-input response, and a reused job's recorded `inputs.loras` cannot be sent
  back as a caller choice.
  This is a coordinator call, not an owner decision.
  The job service derives LoRA metadata from the selected preset, while the contract is the
  allowlist of fields a caller may set.
  - pytest: `apps/api/tests/test_jobs_api.py::test_loras_are_rejected_as_unknown_request_input`
- The api applies a preset's LoRA chain after setting contract inputs and before `store.create`.
  A chain-building failure leaves no job record.
  This is a coordinator call, not an owner decision.
  A pure prompt transformation can fail before any durable state is written.
  - pytest: `apps/api/tests/test_jobs_api.py::test_lora_chain_failure_leaves_no_job_record`
- If LoRAs reach job creation for a workflow without a chain, the api refuses the request with
  422 rather than dropping them.
  This is a coordinator call, not an owner decision.
  Ignoring the requested model additions would make the recorded preset differ from the prompt.
  - pytest: `apps/api/tests/test_jobs_api.py::test_loras_for_workflow_without_chain_are_rejected_before_storage`
- Deleting a job with preset LoRAs, including deletion during submission, removes its job record
  and cleans any submitted ComfyUI prompt.
  This is a coordinator call, not an owner decision.
  The inserted chain exists only in the prompt, while the LoRA metadata follows the job record.
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_open_lora_job_cancels_and_deletes_record`
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_during_lora_submit_cleans_record_and_prompt`
- A missing LoRA file causes ComfyUI's `/prompt` rejection to record the job as failed with its
  validation message, including the internal node id.
  This is a coordinator call, not an owner decision.
  The api preserves the backend validation detail so the missing filename is visible.
  - pytest: `apps/api/tests/test_jobs_api.py::test_missing_lora_file_fails_job_with_comfyui_node_detail`
- A non-null preset name is included in a job's idempotency request hash; a null preset is
  omitted to preserve pre-preset hashes, and reusing a key with a different preset answers
  409.
  This is a coordinator call, not an owner decision.
  - pytest: `apps/api/tests/test_jobs_api.py::test_idempotency_key_reuse_with_different_preset_conflicts`
  - pytest: `apps/api/tests/test_jobs_api.py::test_presetless_request_hash_matches_pre_p1_digest`
- Existing job databases gain nullable `preset`, `trashed_at` and `settings` columns through
  idempotent SQLite migrations, and stored preset names and settings remain on jobs after the
  preset is disabled.
  This is a coordinator call, not an owner decision.
  This lets existing databases keep their jobs and add the new record without a separate migration step.
  - pytest: `apps/api/tests/test_job_store.py::test_existing_job_database_adds_image_count_and_preset`
  - pytest: `apps/api/tests/test_jobs_api.py::test_job_keeps_preset_name_after_preset_is_disabled`
- Permanent deletion removes a job's album rows, image size rows and record in one SQLite
  transaction first, then its output images and source copy, so a failed record delete keeps the
  whole job for retry and a failed file removal leaves only stray files. Retention purge uses the
  same path.
  It works for any state and includes cancellation and the mid-create race. Only the job's own
  principal can delete it; another principal's job and an unknown id answer 404.
  This is a coordinator call, not an owner decision.
  The filesystem and database cannot be deleted atomically, so ordered cleanup keeps a failed delete retryable without a record that has lost its images, and principal checks protect other users' jobs.
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_succeeded_job_removes_record_and_images`
  - pytest: `apps/api/tests/test_jobs_api.py::test_failed_record_delete_keeps_the_record_and_its_images`
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_failed_and_lost_jobs`
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_unknown_or_other_principals_job_is_not_found`
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_retry_succeeds_when_some_images_are_already_gone`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_and_n_output_images_share_job_directory_without_counting_source`
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_open_source_job_cancels_and_removes_source`
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_during_source_upload_removes_api_source_and_cleans_prompt`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_is_copied_served_and_deleted_with_its_new_job`
  - pytest: `apps/api/tests/test_images.py::test_deleting_or_purging_a_job_removes_its_image_sizes`
- Trashing nulls the job's idempotency key while keeping its record, so a retry with that key
  creates a new live job; permanent deletion also frees the key.
  This is a coordinator call, not an owner decision.
  A retry must not return a hidden trashed job.
  - pytest: `apps/api/tests/test_jobs_api.py::test_idempotency_key_is_freed_when_job_is_trashed`
  - pytest: `apps/api/tests/test_jobs_api.py::test_idempotency_key_is_free_after_delete`
- A job's state follows what ComfyUI reports. A job is `queued` until ComfyUI starts it,
  including while it waits in ComfyUI's pending queue, and `running` while ComfyUI runs it, that
  is while its prompt is in ComfyUI's `queue_running`. It is `succeeded` or `failed` once
  ComfyUI's history holds an outcome, and `failed` with the error recorded when the source upload
  or prompt submission fails, whether ComfyUI rejects it or cannot be reached. The backend reads
  `queue_running` and `queue_pending` from one `/queue` answer and reports them apart. A job never
  moves from `running` back to `queued`. ComfyUI does not put a started prompt back in its
  pending queue, so only a snapshot read before a newer refresh, which took the lock first, can
  still list a running job as pending.
  The owner was asked whether the api should tell a job that ComfyUI is running from one waiting
  in its pending queue, and answered 「分辨排隊與生成 (Recommended)」, whose description read
  「改 API：只有 ComfyUI 正在跑的那個是「生成中」，後面排隊的維持「排隊中」。佇列條、頂端列的狀態都會變正確，批次取消才真正可用。不改資料庫結構。」.
  Reading both queues from one answer, and never moving a state backwards, are coordinator
  calls, not owner decisions.
  Recording queue, history, and submission outcomes keeps the stored state aligned with what
  ComfyUI actually reports. A waiting job reported as `running` made the queue show every job as
  generating and left a queued-only cancel nothing to act on. One `/queue` answer cannot list a
  prompt in both queues or in neither while it moves between them. Refreshes read their snapshot
  before taking the lock, so an older snapshot can be applied after a newer one, and it must not
  undo it.
  - pytest: `apps/api/tests/test_jobs_api.py::test_job_state_follows_comfyui_queue_and_history`
  - pytest: `apps/api/tests/test_jobs_api.py::test_job_state_is_queued_while_pending_in_comfyui_and_running_once_started`
  - pytest: `apps/api/tests/test_jobs_api.py::test_a_running_job_listed_as_pending_by_an_older_snapshot_stays_running`
  - pytest: `apps/api/tests/test_jobs_api.py::test_jobs_cursor_pages_cover_jobs_without_overlap`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_queue_and_history_are_read_from_comfyui`
  - pytest: `apps/api/tests/test_jobs_api.py::test_failed_comfyui_job_is_recorded_as_failed`
  - pytest: `apps/api/tests/test_jobs_api.py::test_submit_error_marks_job_failed`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_upload_failure_records_failed_job_with_backend_message`
  - pytest: `apps/api/tests/test_jobs_api.py::test_comfyui_rejection_of_corrupt_body_is_recorded_on_job`
- A non-backend exception after job creation is logged with its traceback and recorded with a
  fixed error message, so implementation and storage details are not returned in the job.
  This is a coordinator call, not an owner decision.
  - pytest: `apps/api/tests/test_jobs_api.py::test_non_backend_source_storage_error_is_logged_and_hidden`
- The api reconciles open jobs with ComfyUI at startup and whenever jobs are read. A job
  still in ComfyUI's queue is not lost, a job in ComfyUI's history takes that outcome, and a
  job that ComfyUI answers it does not know becomes `lost`. A job is never marked `lost`
  because ComfyUI could not be reached.
  This is a coordinator call, not an owner decision.
  Open jobs outlive an api restart, so reconciliation recovers completed outcomes and detects jobs that disappeared from ComfyUI.
  - pytest: `apps/api/tests/test_reconcile.py::test_reconcile_runs_on_startup`
  - pytest: `apps/api/tests/test_reconcile.py::test_job_still_queued_in_backend_stays_queued`
  - pytest: `apps/api/tests/test_reconcile.py::test_reconcile_marks_only_the_job_comfyui_runs_as_running`
  - pytest: `apps/api/tests/test_reconcile.py::test_finished_job_takes_outcome_from_history`
  - pytest: `apps/api/tests/test_reconcile.py::test_job_missing_from_backend_after_restart_becomes_lost`
  - pytest: `apps/api/tests/test_reconcile.py::test_job_lost_when_comfyui_restarts_while_api_stays_up`
  - pytest: `apps/api/tests/test_reconcile.py::test_unreachable_backend_does_not_lose_jobs`
  - pytest: `apps/api/tests/test_reconcile.py::test_unreachable_history_does_not_lose_jobs`
  - pytest: `apps/api/tests/test_reconcile.py::test_job_list_read_reconciles_jobs`

- Trash and restore run under the refresh lock; trash refreshes before checking for an active
  state. Permanent deletion and each retention purge hold the lock through cancellation and the
  transactional record removal, and remove the files after letting it go. A retention pass rechecks that each candidate is still
  trashed and older than the cutoff after acquiring the lock, and handles at most 50 jobs.
  This is a coordinator call, not an owner decision.
  The shared lock prevents refresh, restore and purge from racing over one job; the in-lock
  recheck keeps a restored job safe after candidate listing. Once the record is gone no request
  reaches the files, as every reader and writer checks the record first, so a long removal need
  not hold generation refresh back.
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_refresh_lock_is_reentrant`
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_holds_refresh_lock_through_cancel_and_lets_it_go_before_removing_files`
  - pytest: `apps/api/tests/test_jobs_api.py::test_trash_rejects_active_jobs`
  - pytest: `apps/api/tests/test_reconcile.py::test_sweep_keeps_job_restored_after_candidate_listing`
  - pytest: `apps/api/tests/test_reconcile.py::test_trash_sweep_runs_on_first_background_tick_with_hourly_cap`
  - pytest: `apps/api/tests/test_jobs_api.py::test_every_delete_removes_files_after_letting_the_refresh_lock_go`
- `WAIFU_TRASH_DAYS` defaults to 30; zero disables automatic purge, and invalid or negative
  values prevent startup without echoing the supplied value. The background loop sweeps on its
  first tick and then at most once per hour, purging up to 50 expired jobs through the same
  record-first permanent-delete path.
  This is a coordinator call, not an owner decision.
  Configurable retention bounds stored data while keeping the sweep out of synchronous startup
  and reconciliation.
  - pytest: `apps/api/tests/test_reconcile.py::test_trash_sweep_runs_on_first_background_tick_with_hourly_cap`
  - pytest: `apps/api/tests/test_reconcile.py::test_zero_trash_retention_disables_automatic_purge`
  - pytest: `apps/api/tests/test_reconcile.py::test_invalid_trash_retention_refuses_start_without_echoing_value`
- Reads of a trashed job remain available through GET job, image, source and album-membership
  routes, and a new job may use a trashed job's image or source as a reference.
  This is a coordinator call, not an owner decision.
  The Trash view and image viewer need access to the retained job data until restore or purge.
  - pytest: `apps/api/tests/test_jobs_api.py::test_trashed_job_images_and_source_remain_readable_and_reusable`
- Existing job databases gain the nullable `trashed_at` column without losing stored jobs.
  This is a coordinator call, not an owner decision.
  The startup migration preserves installations created before trash was added.
  - pytest: `apps/api/tests/test_job_store.py::test_existing_job_database_adds_image_count_and_preset`
- The api database records its schema version in PRAGMA user_version, and `SCHEMA_VERSION`
  in `store.py` is the one version this code expects (5; databases from before versioning
  read 0, version 1 added the backup-removal record, version 2 the image sizes, version 3
  the album covers, version 4 the favorites and version 5 the jobs' album targets).
  At startup, a database that holds data at a lower version is first copied with
  `VACUUM INTO` to the temporary name
  `<database file name>.partial-pre-v<expected version>-<UTC timestamp>` next to it, synced,
  and renamed to `<database file name>.pre-v<expected version>-<UTC timestamp>` only after the
  copy succeeds; then the upgrade steps run and the version is set. A fresh or empty
  database gets no copy and is set to the expected version. If the copy cannot be written,
  or the backup or temporary name is already taken, the api does not start, says why, and
  runs no upgrade step and leaves the version unchanged; it removes the temporary copy and
  its journal that the failed attempt created, and only those.
  The backup lets an operator restore the pre-upgrade database if the new version fails to
  start. Giving the backup name only to a complete copy means an interrupted or killed copy
  can never be restored as a good one. The documented restore deletes the database's `-journal`, `-wal` and `-shm` files
  before copying the backup over it, because SQLite would apply stale ones to the restored
  file. With several backups it restores the newest: schema changes are additive, so a newer
  backup still opens on the previous version, and an older one lacks rows written after it.
  - pytest: `apps/api/tests/test_job_store.py::test_upgrade_backs_up_and_preserves_every_row`
  - pytest: `apps/api/tests/test_job_store.py::test_backup_is_written_before_upgrade_steps`
  - pytest: `apps/api/tests/test_job_store.py::test_backup_failure_refuses_start_and_changes_nothing`
  - pytest: `apps/api/tests/test_job_store.py::test_interrupted_backup_never_carries_the_backup_name`
  - pytest: `apps/api/tests/test_job_store.py::test_backup_refuses_a_taken_temporary_name`
  - pytest: `apps/api/tests/test_job_store.py::test_documented_restore_ignores_stale_side_files`
  - pytest: `apps/api/tests/test_job_store.py::test_fresh_database_gets_version_without_backup`
  - pytest: `apps/api/tests/test_job_store.py::test_upgrade_from_version_3_backs_up_preserves_rows_and_adds_favorites`
- A database whose version is higher than the code expects starts normally with a warning
  log and keeps its version.
  Schema changes are additive, so reverting a deploy keeps working on the newer database.
  - pytest: `apps/api/tests/test_job_store.py::test_newer_database_starts_without_changing_version`
- The upgrade to version 2 adds the `job_images` table (job id, image index, width, height)
  and changes no existing table. After the pre-upgrade backup, and only as part of that
  upgrade, it records the size of every existing image of a job that has images and no size
  rows, read from the PNG header in the images directory. An image that is missing or whose
  header cannot be read is left without a size, so its size is null; the pass logs at most one
  summary warning, and nothing in it stops startup. A start on a database already at version 2
  records no sizes for existing images. Rows are committed in batches, each in its own
  transaction and closed after the job that brings it to 500 rows, and a repeated pass changes
  nothing. Every existing row of every table, character cards row for row, is kept, except that, as on every start, a card bound to an album that is not its principal's is unbound (see the character cards intent).
  Sizes let the web client lay out existing images by their real proportions too. Images are
  low value next to character cards, so their sizes are best effort and startup never depends
  on them, while the cards must survive the upgrade unchanged. Batching keeps a large library
  from holding one long write transaction.
  - pytest: `apps/api/tests/test_job_store.py::test_upgrade_from_version_1_backs_up_preserves_rows_and_records_image_sizes`
  - pytest: `apps/api/tests/test_job_store.py::test_every_upgrade_unbinds_a_card_whose_album_is_gone_and_the_backup_keeps_it`
  - pytest: `apps/api/tests/test_job_store.py::test_image_size_backfill_is_batched_and_idempotent`
  - pytest: `apps/api/tests/test_job_store.py::test_image_size_backfill_failure_never_stops_startup`
  - pytest: `apps/api/tests/test_job_store.py::test_start_on_version_2_database_records_no_image_sizes`
  - pytest: `apps/api/tests/test_job_store.py::test_upgrade_backs_up_and_preserves_every_row`
- Every schema change is additive (new tables and nullable columns; no renames, drops or
  table rebuilds) and upgrades run at startup. Albums gain nullable cover columns, and no
  cover is backfilled.
  Additive changes made at startup let the previous build still open the upgraded database
  after a deploy is reverted. Covers need no backfill because an album without a chosen cover
  falls back to its newest item that is not trashed.
  - pytest: `apps/api/tests/test_job_store.py::test_upgrade_from_version_2_backs_up_preserves_rows_and_adds_album_columns`
- On data, the owner answered 「角色卡還在就好」: keeping the character cards is the hard
  requirement of a schema upgrade.
  - pytest: `apps/api/tests/test_job_store.py::test_upgrade_from_version_2_backs_up_preserves_rows_and_adds_album_columns`
- The upgrade to version 3 adds the nullable `cover_job_id TEXT`, `cover_image_index INTEGER`
  and `items_changed_at TEXT` columns to `albums` after the pre-upgrade backup and changes
  nothing else; it fills in none of them, since a null cover means automatic and a null
  change time falls back to the album's memberships. Album ids never change and every existing
  row of every table, character cards row for row with their `album_id`, is kept, except that, as on every start, a card bound to an album that is not its principal's is unbound (see the character cards intent). Fresh and
  upgraded databases have the same columns.
  This is a coordinator call, not an owner decision.
  Character cards refer to albums by id, so the cards must survive the upgrade unchanged and
  still name their albums.
  - pytest: `apps/api/tests/test_job_store.py::test_upgrade_from_version_2_backs_up_preserves_rows_and_adds_album_columns`
  - pytest: `apps/api/tests/test_job_store.py::test_every_upgrade_unbinds_a_card_whose_album_is_gone_and_the_backup_keeps_it`
- On data for version 4, the owner answered 「圖片不用留無所謂，角色卡還在就好」: keeping the
  character cards, and every existing row, is the hard requirement of that upgrade.
  Character cards are written by hand and cannot be regenerated from anything else, while
  images can be generated again.
  - pytest: `apps/api/tests/test_job_store.py::test_upgrade_from_version_3_backs_up_preserves_rows_and_adds_favorites`
- The upgrade to version 4 adds the `favorites` table (`principal`, `job_id`, `image_index`,
  `created_at`, primary key `principal, job_id, image_index`) and its index `favorites_job` on
  `job_id` after the pre-upgrade backup and changes nothing else; it writes no favorite.
  Every existing row of every table, character cards row for row with their `album_id`, stays
  identical, except that, as on every start, a card bound to an album that is not its principal's is unbound (see the character cards intent), a second start changes nothing, and fresh and upgraded databases have the same
  columns and the same favorites table and indexes.
  This follows the migration plan the owner approved: additive, run at startup, no backfill.
  No image was marked before version 4, so there is nothing to backfill, and a new table
  leaves every table the previous build reads as it was. Every job delete and each job of a
  purge batch removes favorites by job id, which the primary key cannot serve, so without the
  index each delete scans the whole table.
  - pytest: `apps/api/tests/test_job_store.py::test_upgrade_from_version_3_backs_up_preserves_rows_and_adds_favorites`
  - pytest: `apps/api/tests/test_job_store.py::test_every_upgrade_unbinds_a_card_whose_album_is_gone_and_the_backup_keeps_it`
- The upgrade to version 5 adds the nullable `album_ids TEXT` column to `jobs`, a JSON list of
  album ids, after the pre-upgrade backup and changes nothing else but that unbinding; it fills it for no job, and a
  null column reads as no target albums. Every existing row of every table, character cards row
  for row with their `album_id`, stays identical but for the new column, except that, as on every start, a card bound to an album that is not its principal's is unbound (see the character cards intent), a second start changes
  nothing, and fresh and upgraded databases have the same columns.
  This is a coordinator call, not an owner decision.
  The owner reported 「相簿會因為前端斷線而加入失敗」, and the api files a job's images when it
  succeeds, so it has to keep the target albums with the job. A nullable column is additive, so
  the previous build still opens the upgraded database, and jobs made before it have no target
  to backfill.
  - pytest: `apps/api/tests/test_job_store.py::test_upgrade_from_version_4_adds_album_ids_and_keeps_every_job`
  - pytest: `apps/api/tests/test_job_store.py::test_every_upgrade_unbinds_a_card_whose_album_is_gone_and_the_backup_keeps_it`
- A job create request may carry `album_ids`, up to 8 ids and empty when omitted; a longer list,
  an empty id or one that is not a string answers 422. Only the ids that are albums of the caller
  are kept, in order and without duplicates: an unknown or deleted album, or another caller's,
  is dropped without an error and the job is created, so a target album never stops a job, and
  another caller's album is never filed into. The job and every response about it, in the list
  too, carry the kept `album_ids`. The ids as requested are part of the request an
  Idempotency-Key stands for, so the same key with other ids answers 409, and a replay of the
  same request gives the first job back without looking at the albums again.
  This is a coordinator call, not an owner decision.
  The owner reported 「相簿會因為前端斷線而加入失敗」, so the targets must be known to the api at
  submit for it to file the images with no browser connected. Review found that a card bound to
  an album that had been deleted then made every job 404 and generate nothing, where before only
  the filing failed; generating must never fail because of a target album, which also covers a
  card list that is stale in the browser. A retry of a request must not turn into a different
  request because an album went away in between.
  - pytest: `apps/api/tests/test_albums.py::test_job_create_takes_album_ids_and_reports_them`
  - pytest: `apps/api/tests/test_albums.py::test_job_create_drops_unknown_and_foreign_albums_and_never_files_into_them`
  - pytest: `apps/api/tests/test_albums.py::test_a_deleted_albums_cards_are_unbound_and_a_job_with_its_old_id_files_nothing`
  - pytest: `apps/api/tests/test_albums.py::test_album_ids_are_part_of_the_idempotent_request`
- When a job becomes `succeeded`, the api adds every image of the job to each of its target
  albums in the same SQLite transaction that records the success, whichever read or background
  pass discovered it, so the job is filed exactly once: only the writer that moves the job out of
  queued or running files it, and a later read, pass or restart finds it already succeeded and
  files nothing, so an image the user then removes from an album is not added again. A job is
  found succeeded by the background pass every few seconds, by the pass at startup and by any
  read of it or of the active list, so it is filed with no browser connected, and the first
  read after a reconnect or restart files it if no pass has. A target album that was deleted
  before then is skipped and the job still succeeds; afterwards `album_ids` lists the albums the
  images were filed to. A job that fails, is lost or is cancelled files nothing.
  This is a coordinator call, not an owner decision.
  The owner reported 「相簿會因為前端斷線而加入失敗」. Success is only ever found by reading
  ComfyUI's queue and history, never pushed to the api, so the transition is the one place
  that every path crosses, and doing the filing inside its transaction means a crash cannot
  leave a succeeded job that was never filed, nor file it twice.
  - pytest: `apps/api/tests/test_albums.py::test_a_succeeded_job_is_filed_to_every_album_once_with_no_browser`
  - pytest: `apps/api/tests/test_albums.py::test_two_threads_settling_one_job_file_it_exactly_once`
  - pytest: `apps/api/tests/test_albums.py::test_a_job_the_browser_reads_is_filed_in_that_read`
  - pytest: `apps/api/tests/test_albums.py::test_a_failed_or_cancelled_job_files_nothing`
  - pytest: `apps/api/tests/test_albums.py::test_an_album_deleted_before_success_is_skipped_without_failing_the_job`
- Every start on a database at or below this code's schema version removes favorites whose
  job no longer exists; favorites of trashed jobs are kept. A start on a database from a newer
  build removes none.
  This is a coordinator call, not an owner decision.
  A build from before favorites deletes and purges jobs without removing their favorites, so
  after a rollback and return those rows would otherwise stay in the database for good. The
  api starts on a newer build's database without changing it, so that build's data stays as
  it wrote it.
  - pytest: `apps/api/tests/test_job_store.py::test_start_removes_favorites_whose_job_is_gone`
- When a start upgrades a database that holds data, it records in the database's
  `upgrade_backups_pending` table, in the same transaction that sets user_version, that the
  database's backups are pending removal. A fresh or empty database never gets the record.
  A successful start (upgrade steps done, version set and lifespan startup completed) at or
  below `SCHEMA_VERSION` acts only while the record is present: it removes that
  database's backups for versions up to `SCHEMA_VERSION`, then clears the record once every
  one is removed. The backups are regular files named exactly
  `<database file name>.pre-v<digits>-<YYYYMMDDTHHMMSSZ>`, the unfinished copies named
  `<database file name>.partial-pre-v<digits>-<YYYYMMDDTHHMMSSZ>` that a killed attempt
  leaves, and their `-journal` files. Any number of starts on a database that was missing
  or empty, and a start on a newer database, remove nothing and leave the record as it is;
  other names, directories and newer versions' backups are kept. A start that fails before
  that point keeps the backups and the record, and a later successful start removes them.
  A file that cannot be removed is logged as a warning and
  does not stop the start. The copy is compact and holds no deleted rows.
  Removing the backup once the new version has started, and writing it without free pages,
  keeps deleted character data from persisting in old copies while this code or a later
  version runs. A previous build without this mechanism never removes the backup, so after
  rolling back to it without restoring, the backup keeps rows deleted after it was written
  until the operator deletes it, as the restore documentation says. Keeping newer versions'
  backups preserves a newer build's restore point when that build is reverted, and matching
  only exact backup files keeps operators' own files and a stray name from blocking startup.
  A start on a missing or empty database keeps the backups because one of them may be the
  only remaining copy of the data; recording the pending removal in the upgraded database
  keeps that protection across later starts, which see a database holding schema.
  - pytest: `apps/api/tests/test_job_store.py::test_successful_app_start_removes_upgrade_backup`
  - pytest: `apps/api/tests/test_job_store.py::test_failed_app_start_keeps_upgrade_backup`
  - pytest: `apps/api/tests/test_job_store.py::test_start_on_newer_database_removes_no_backup`
  - pytest: `apps/api/tests/test_job_store.py::test_start_on_missing_or_empty_database_removes_no_backup`
  - pytest: `apps/api/tests/test_job_store.py::test_upgraded_database_removes_backups_once_and_clears_record`
  - pytest: `apps/api/tests/test_job_store.py::test_killed_versioning_step_sets_version_and_record_together`
  - pytest: `apps/api/tests/test_job_store.py::test_start_at_current_version_keeps_newer_versions_backups`
  - pytest: `apps/api/tests/test_job_store.py::test_backup_removal_matches_only_backup_files`
  - pytest: `apps/api/tests/test_job_store.py::test_backup_removal_failure_logs_and_starts`
  - pytest: `apps/api/tests/test_job_store.py::test_backup_holds_no_deleted_character_card`
- After a successful cancel the service polls GET /api/jobs/{ref} up to eleven times
  at 0.2-second intervals, waiting only while the status is pending or in_progress.
  Unknown jobs (404, represented as None) stop immediately without a warning;
  completed, failed or cancelled also stop because history exists. Only exhausting
  the bound while still pending or in_progress logs a warning. The service then
  attempts history deletion, including when cancel returns false or the bound
  expires; a false cancel skips status polling. A status transport failure returns
  503 and keeps the job and images. Tests inject the wait without sleeping.
  This is a coordinator call, not an owner decision.
  A pending dequeue never writes history, so polling history alone stalls all reads
  and warns unnecessarily. ComfyUI's current job status distinguishes that dequeue
  from an asynchronous running interrupt whose history is not ready yet, including
  when execution races with cancellation. A false cancel may mean execution just
  finished and still needs history cleanup.
  - pytest: `apps/api/tests/test_jobs_api.py::test_dequeued_pending_cancel_does_not_wait_or_warn`
  - pytest: `apps/api/tests/test_jobs_api.py::test_running_cancel_polls_late_history_before_purge`
  - pytest: `apps/api/tests/test_jobs_api.py::test_cancel_terminal_status_stops_polling`
  - pytest: `apps/api/tests/test_jobs_api.py::test_cancel_false_still_deletes_history`
  - pytest: `apps/api/tests/test_jobs_api.py::test_cancel_missing_late_history_is_bounded_and_logged`
  - pytest: `apps/api/tests/test_jobs_api.py::test_cancel_job_status_unavailable_keeps_job_and_images`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_cancel_uses_job_route_and_is_idempotent`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_cancel_rejects_invalid_response`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_job_status_returns_backend_status_or_none_for_unknown`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_job_status_uses_get_job_route`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_job_status_transport_failure_is_unavailable`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_job_status_rejects_invalid_response`
- An unavailable cancel or job-status read returns 503 with the fixed plain-string
  detail "backend unavailable; the job was kept" and keeps the job and images.
  This is a coordinator call, not an owner decision.
  A prompt may still execute, so deletion must remain retryable. A fixed message
  stays visible for empty timeout errors and does not expose transport details.
  - pytest: `apps/api/tests/test_jobs_api.py::test_cancel_unavailable_keeps_job_and_images`
  - pytest: `apps/api/tests/test_jobs_api.py::test_cancel_job_status_unavailable_keeps_job_and_images`
  - pytest: `apps/api/tests/test_jobs_api.py::test_cancel_unavailable_uses_fixed_detail`
- When a successful submit cannot attach its backend reference because its job was deleted,
  create cancels the submitted prompt and cleans its history under the same refresh lock.
  This is a coordinator call, not an owner decision.
  Submission runs outside the lock so an unsubmitted record can be deleted; checking the
  update result closes that race without leaving an untracked generation running.
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_during_submit_cancels_orphan_prompt`

- `POST /jobs` accepts `{"kind":"image","job_id":...,"index":n}` for an output image and
  `{"kind":"source","job_id":...}` for an earlier img2img source.
  This is a coordinator call, not an owner decision.
  The owner's question 「我們是否少了以圖生圖的功能？包含使用者上傳與用album生成過的來改圖」
  prompted this item but is not an adoption. References need no new dependency, avoid orphan
  uploads, use one endpoint, keep idempotency keys working, and send a small request body.
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_is_copied_served_and_deleted_with_its_new_job`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_reference_is_copied_and_reusable_after_origin_delete`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_index_requires_a_strict_integer`
  - pytest: `apps/api/tests/test_jobs_api.py::test_reference_record_precedes_copy_and_comfyui_upload`
  - pytest: `apps/api/tests/test_jobs_api.py::test_deleted_reference_record_skips_copy_and_upload`
- Reference resolution checks that the origin job belongs to the caller before reading an image
  path. A missing or foreign job, invalid or unavailable output, absent stored source, or
  disappeared file answers exactly 422 with `{"detail":{"errors":["source image not found"]}}`.
  This is a coordinator call, not an owner decision.
  A single response prevents disclosing whether another job or image exists.
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_rejects_a_foreign_job_without_leaking_existence`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_reference_rejects_a_foreign_job_without_leaking_existence`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_rejects_index_equal_to_image_count`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_rejects_a_negative_index`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_cannot_read_a_failed_jobs_leftover_file`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_missing_output_file_uses_the_generic_422`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_reference_without_a_stored_source_uses_the_generic_422`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_reference_missing_stored_file_uses_the_generic_422`
  - pytest: `apps/api/tests/test_jobs_api.py::test_tampered_source_sha256_is_rejected_without_reading_a_path`
- Every accepted reference is parsed with the upload signature, size, dimensions and animation
  checks, then copied under the new job id. Deleting the new job removes its copy without
  deleting the origin.
  This is a coordinator call, not an owner decision.
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_is_copied_served_and_deleted_with_its_new_job`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_reference_is_copied_and_reusable_after_origin_delete`
- For a reference request, the idempotency key is checked before the origin is resolved or its
  file is read.
  This is a coordinator call, not an owner decision.
  A retry must return its existing job after the origin has been deleted.
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_idempotency_hashes_reference_and_checks_key_first`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_reference_idempotency_hashes_origin_and_checks_key_first`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_request_hash_uses_origin_identity`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_reference_request_hash_uses_origin_identity`
  - pytest: `apps/api/tests/test_jobs_api.py::test_unknown_workflow_is_rejected_before_source_reference_resolution`

- Every api error body carries a top-level snake_case `code` from the one `ErrorCode`
  registry in `errors.py`, stable for its error kind, and, when a message needs values, a
  `params` object, beside a `detail` whose value and shape are unchanged. Request-validation
  422s carry `validation_error`, and Starlette's own 404 and 405 carry `not_found` and
  `method_not_allowed`. `params` repeats only values the detail already shows, such as a
  preset or workflow name, so a hidden or mapped error reveals nothing more through its code.
  The OpenAPI schema documents this body as `ErrorResponse` for 4XX and 5XX responses.
  The web client will choose a message per locale by code while existing clients read `detail`.
  - pytest: `apps/api/tests/test_error_codes.py::test_registry_codes_are_unique_snake_case`
  - pytest: `apps/api/tests/test_error_codes.py::test_app_route_errors_carry_codes_beside_the_unchanged_detail`
  - pytest: `apps/api/tests/test_error_codes.py::test_openapi_documents_the_error_body`
  - pytest: `apps/api/tests/test_jobs_api.py::test_unknown_workflow_is_rejected_before_source_reference_resolution`
  - pytest: `apps/api/tests/test_jobs_api.py::test_overlong_source_data_maps_to_413_without_echoing_base64`
  - pytest: `apps/api/tests/test_jobs_api.py::test_trash_rejects_active_jobs`
  - pytest: `apps/api/tests/test_error_raise_sites.py::test_each_raise_site_returns_its_registered_code`
  - pytest: `apps/api/tests/test_error_raise_sites.py::test_every_registered_code_is_asserted_at_a_raise_site`
- An exception no handler catches, in the api or the models helper, returns status 500 with
  `{"detail": "Internal Server Error", "code": "internal_error"}`: Starlette's former text,
  with no exception text or path.
  Every error carries a code so the client can choose a message, and the body stays opaque
  so nothing internal leaks.
  - pytest: `apps/api/tests/test_error_raise_sites.py::test_each_raise_site_returns_its_registered_code`
  - pytest: `apps/api/tests/test_jobs_api.py::test_failed_record_delete_keeps_the_record_and_its_images`
- Every registry value is unique, and an api test fails when it observes an error response
  whose code is missing or not in the registry, from the api, the models helper or a test app
  standing in for them.
  Raise sites cannot drift into free-text codes unnoticed.
  - pytest: `apps/api/tests/test_error_codes.py::test_registry_codes_are_unique_snake_case`
  - pytest: `apps/api/tests/test_error_codes.py::test_error_observer_fixture_fails_a_test_that_sees_an_uncoded_error`
  - pytest: `apps/api/tests/test_error_codes.py::test_an_unregistered_code_breaks_the_error_contract`
- Detail runs in two ways, following the owner's answer 「兩種都要 (Recommended)」: at generate
  time, a request's `detail` (detector, and optionally denoise, threshold, crop factor and guide
  size) makes the same job end with the detailed image; on an existing image, a new job runs the
  preset's detail workflow on a job image or upload through the source path Retouch uses, with
  `settings.mode` `detail`. A detail job records its source in `inputs`, both record
  `inputs.detail` with the detail workflow and every detail setting each step ran with, and both
  are in the request's idempotency hash; the gallery's
  `kind=detail` selects jobs that detailed an existing image. No column changes.
  The fields and the filter are a coordinator call, not an owner decision.
  - pytest: `apps/api/tests/test_detail.py::test_generate_time_detail_runs_in_the_same_prompt_and_ends_with_the_detailed_image`
  - pytest: `apps/api/tests/test_detail.py::test_detail_on_an_existing_image_runs_the_detail_workflow_as_a_new_job`
  - pytest: `apps/api/tests/test_detail.py::test_the_detail_settings_are_part_of_the_idempotent_request`
- Detail at generate time is one ComfyUI prompt: the api drops the generation's PreviewImage,
  feeds the image it showed to every detail node that read the source, shares the checkpoint
  loader and the end of the generation's LoRA chain, loading the preset's LoRAs once for both
  stages, renumbers the detail nodes above the
  generation's and gives the detail stage the generation's prompts, seed, steps and cfg. A cancel
  dequeues or interrupts that prompt in either stage, and a failure in the detail stage fails the
  job with ComfyUI's error and no image; the undetailed image is not kept.
  This is a coordinator call, not an owner decision.
  One prompt is one job to the existing states, queue, cancel, `only_if_queued`, batch, deletion
  markers and stray sweep, which a second prompt chained by the api would each have to learn. A
  failed prompt's partial outputs are never kept for any job; the recorded seed and settings
  regenerate the undetailed image with detail off.
  - pytest: `apps/api/tests/test_detail.py::test_cancel_stops_a_detailed_generation_in_either_stage`
  - pytest: `apps/api/tests/test_detail.py::test_a_failure_in_the_detail_stage_fails_the_job_without_an_image`
  - pytest: `apps/api/tests/test_detail.py::test_combining_renumbers_the_detail_graph_and_shares_the_checkpoint`
- The detail stage of a generation reads the generation's model and clip at the end of its LoRA
  chain instead of loading the preset's LoRAs a second time. Every detail step reads those
  same ends.
  This is a coordinator call, not an owner decision.
  Both chains would apply the same LoRAs in the same order to the same checkpoint, and the LoRA
  chain rules make every reader of the checkpoint's model and clip a declared target, so the
  shared ends give the detail stage the model it would have built, at half the loading.
  - pytest: `apps/api/tests/test_detail.py::test_the_detail_stage_reuses_the_generations_lora_chain`
  - pytest: `apps/api/tests/test_detail.py::test_detail_steps_share_the_generations_lora_chain`
- A preset's detail workflow runs only as a detail job: a request naming it without
  `settings.mode` `detail`, with any other mode, no settings or no preset, answers 422
  `invalid_inputs`, whether its steps come in `detail` or one in `inputs`, so such a job is never
  recorded as another kind.
  This is a coordinator call, not an owner decision.
  The gallery's kind and Copy settings read the recorded mode; a detail run recorded as create
  would be found and copied as a generation.
  - pytest: `apps/api/tests/test_detail.py::test_a_detail_workflow_runs_only_as_a_detail_job`
- Detail at generate time is refused with 422 `invalid_inputs` before anything is recorded or sent
  when the generation's prompt sets a `batch_size` other than 1, whether the workflow fixes it or
  a request input sets it, saying the batch it found, for one step or several; without detail the
  batch generates as before.
  The service also refuses detail for a workflow with a source image or a mask.
  This is a coordinator call, not an owner decision.
  The detailer takes one image at a time and would fail only after the whole generation ran. The
  check is at request time, not at preset loading, since a contract input can set the batch per
  request and a preset with a batch can still generate without detail.
  - pytest: `apps/api/tests/test_detail.py::test_a_batch_of_more_than_one_image_is_refused_before_anything_is_sent`
  - pytest: `apps/api/tests/test_detail.py::test_the_service_adds_detail_to_text_to_image_workflows_only`
- A detail request against a preset without a `detail_workflow`, or without a preset, answers 422
  `detail_unavailable`; generate-time detail with another workflow or a source, a detail job with
  another workflow, an out-of-bounds setting and a detector of any step that is not a
  `detector` row of the merged lock with a sha256 answer 422 `invalid_inputs`; an unknown detail
  setting answers 422 `validation_error`. A preset without a detail workflow submits exactly as before.
  This is a coordinator call, not an owner decision.
  A `.pt` file is unpickled in full as ultralytics loads it, so a file in a detector folder without
  a lock row, a stray one, is never offered or accepted: only the lock registers a detector and
  pins its bytes, as the owner chose detectors registered in `local/`. A registered name whose
  file has other bytes is refused by the file check below, not by this name check.
  - pytest: `apps/api/tests/test_detail.py::test_only_detector_rows_are_offered_as_detectors`
  - pytest: `apps/api/tests/test_detail.py::test_a_preset_without_a_detail_workflow_is_unchanged_and_refuses_detail`
  - pytest: `apps/api/tests/test_detail.py::test_detail_requests_are_refused_with_their_reason`
  - pytest: `apps/api/tests/test_detail.py::test_a_detail_request_with_an_unknown_setting_fails_validation`
  - pytest: `apps/api/tests/test_detail.py::test_only_locked_detectors_are_offered_and_accepted_never_a_folder_file`
  - pytest: `apps/api/tests/test_detail.py::test_a_registered_default_detector_is_accepted`
  - pytest: `apps/api/tests/test_error_raise_sites.py::test_every_registered_code_is_asserted_at_a_raise_site`
- Before a job is recorded or sent, the api checks the file of every detector its prompt names,
  each detail step's and any detector input of the job's own workflow, whatever preset or none
  reaches it, on its read-only models mount; the registry refuses a workflow that could name a
  detector any other way, so no detector skips the check: it must be a file in `ultralytics/<type>/` with the
  size and sha256 its lock row pins. A missing file or one that is not a file, another size, other
  bytes under the same name, an unmounted models folder or no configured check answers 422
  `detector_unavailable`, naming the step when there is one, the detector and the reason; the
  check is never skipped. It runs after the idempotency lookup, so a replay gets its job back
  without it. Each file's digest is cached by its path, size, mtime, ctime, inode and device, so
  an unchanged file is hashed once and a changed one again, even one rewritten with its mtime set
  back; a file that changes while it is read is not cached. Hashing runs in the job-creation
  route, which FastAPI runs off the event loop, and holds no lock while it reads.
  This is a coordinator call, not an owner decision.
  The pinned ultralytics loads a detector with `weights_only=False`, and Impact Subpack passes
  that through, so the name check alone would let a file swapped under a registered name run as
  code. A replay sends nothing, so it needs no check. The check covers the time up to
  submission; a file swapped after it is the user's own folder, which the user trusts by
  registering it.
  - pytest: `apps/api/tests/test_detail.py::test_a_detector_file_must_be_the_one_its_lock_row_pins_before_anything_is_sent`
  - pytest: `apps/api/tests/test_detail.py::test_a_detector_input_outside_the_detail_steps_is_file_checked`
  - pytest: `apps/api/tests/test_registry.py::test_a_workflow_loading_a_model_the_api_cannot_check_is_refused`
  - pytest: `apps/api/tests/test_detail.py::test_a_replay_gets_its_job_back_after_the_detector_file_changes`
  - pytest: `apps/api/tests/test_detail.py::test_without_a_detector_check_detail_is_refused_not_run`
  - pytest: `apps/api/tests/test_detail.py::test_an_unchanged_detector_file_is_hashed_once_and_a_changed_one_again`
  - pytest: `apps/api/tests/test_detail.py::test_a_rewrite_with_its_mtime_set_back_is_hashed_again`
  - pytest: `apps/api/tests/test_detail.py::test_a_detector_path_that_is_not_a_file_is_refused`
  - pytest: `apps/api/tests/test_detail.py::test_a_file_that_changes_while_it_is_read_is_not_cached`
  - pytest: `apps/api/tests/test_detail.py::test_every_detail_steps_detector_file_is_checked`
  - pytest: `apps/api/tests/test_error_raise_sites.py::test_every_registered_code_is_asserted_at_a_raise_site`
  - vitest: `apps/web/src/components/requestError.test.ts > API errors in English > keep the API's own words wherever they were already good English`
- Detail runs as ordered steps, each with its own detector and settings and each on the image the
  step before made. Asked whether several detail steps should be built into region detail now,
  the owner answered 「併進…一起做」. A request's `detail` is a list of at most four steps, each
  with a detector and optionally denoise, threshold, crop factor and guide size; one step sent as
  an object is the same request as a list of that step, and an empty list is no detail. A detail
  job takes its steps from `detail`, or without it its one step's settings from `inputs`, as
  before, and refuses both at once. `inputs.detail` records `{workflow, steps}` with every setting
  each step ran with, and a detail job's own inputs keep no step setting; a record from before
  steps keeps its shape. No column changes.
  The limit, the shapes and the record are a coordinator call, not an owner decision.
  Four covers a face, the hands, the eyes and one more region, and keeps one prompt and the form
  short. Taking one object as one step keeps every single-step request valid and its hash.
  - pytest: `apps/api/tests/test_detail.py::test_detail_steps_run_in_order_in_one_prompt_each_on_the_image_before`
  - pytest: `apps/api/tests/test_detail.py::test_detail_steps_on_an_existing_image_chain_from_its_source`
  - pytest: `apps/api/tests/test_detail.py::test_detail_on_an_existing_image_runs_the_detail_workflow_as_a_new_job`
  - pytest: `apps/api/tests/test_detail.py::test_a_detail_job_takes_its_settings_from_steps_or_inputs_not_both`
  - pytest: `apps/api/tests/test_detail.py::test_an_empty_detail_list_is_no_detail`
  - pytest: `apps/api/tests/test_detail.py::test_more_than_four_detail_steps_fail_validation`
- The api builds every step from the preset's one detail workflow: it repeats the detector node
  and every node that reads the source image or the detector, at any distance, once per step. The
  first step keeps the template's ids; each later step's copies are numbered above the graph's
  highest id in id order, read the image the step before showed where the template read the
  source, and link to the same checkpoint loader, prompts and LoRA chain. Each step's seed is the
  job's plus the step's position, wrapped within the seed input's bounds, and only the last step's
  PreviewImage is kept. At generate time the chained steps join the generation as one detail stage
  did; a detail job runs them on its source. All steps are in the one prompt that a cancel,
  `only_if_queued` and a failure act on, and in the idempotency hash in order.
  This is a coordinator call, not an owner decision.
  Repeating one template keeps one simple detail workflow per preset rather than a contract with
  step slots, and a single step builds the graph it built before. A step's own seed keeps a second
  pass with the same detector from repeating the first one's noise, while the first step keeps the
  seed the job records.
  - pytest: `apps/api/tests/test_detail.py::test_chaining_numbers_each_later_step_above_the_graph_and_keeps_the_first`
  - pytest: `apps/api/tests/test_detail.py::test_detail_steps_run_in_order_in_one_prompt_each_on_the_image_before`
  - pytest: `apps/api/tests/test_detail.py::test_detail_steps_share_the_generations_lora_chain`
  - pytest: `apps/api/tests/test_detail.py::test_a_step_seed_wraps_within_the_seed_bounds`
  - pytest: `apps/api/tests/test_detail.py::test_cancel_and_failure_cover_every_detail_step`
  - pytest: `apps/api/tests/test_detail.py::test_every_detail_step_is_part_of_the_idempotent_request`
- Each step is resolved and checked as one job's inputs are, its detector registered and its
  settings within the detail workflow's bounds. A problem only some steps have is named
  `detail step N:` for each, one every step has is given once, and both answer 422
  `invalid_inputs`; a fifth step answers 422 `validation_error`.
  This is a coordinator call, not an owner decision.
  The step number says which step to fix, and a shared input's problem is not repeated per step.
  - pytest: `apps/api/tests/test_detail.py::test_each_detail_step_is_validated_and_named_in_its_error`
  - pytest: `apps/api/tests/test_detail.py::test_more_than_four_detail_steps_fail_validation`
- Mask detail, which redraws the area of an image the user painted, runs as a retouch job: a request naming its preset's mask detail workflow with
  `settings.mode` `retouch`, a source (a job image, an earlier source or an upload) and a mask (an
  upload or an earlier one) makes a new job, whose prompt feeds the mask to MaskToSEGS and the
  source to DetailerForEach. The job records `inputs.mask_detail` with its workflow and the crop
  factor, guide size and feather it ran with, keeps no such setting beside its prompts, and keeps
  its denoise in `inputs.denoise` as a retouch does; `kind=retouch` lists it. No column changes.
  This is a coordinator call, not an owner decision.
  The retouch path already takes the source and mask the painted area needs, and recording the
  job as Retouch keeps the gallery's kinds unchanged, so its kind and Copy settings read it as a
  retouch, while the record names the mask detail as `inputs.detail` names detail, so the recipe
  and Reuse can tell it from an inpaint. The owner's choice of the painted mask as the detail
  region is recorded in the workflows intent.
  - pytest: `apps/api/tests/test_mask_detail.py::test_mask_detail_redraws_the_masked_area_of_an_upload_as_a_retouch_job`
  - pytest: `apps/api/tests/test_mask_detail.py::test_mask_detail_takes_a_job_image_and_an_earlier_mask_and_fills_in_its_defaults`
  - pytest: `apps/api/tests/test_mask_detail.py::test_the_mask_detail_settings_are_part_of_the_idempotent_request`
- A request naming an enabled preset's mask detail workflow, against a preset without a
  `mask_detail_workflow` or without a preset, answers 422 `mask_detail_unavailable`. One without a
  mask, with a batch of more than one image, or with any mode but `retouch` or no settings answers
  422 `invalid_inputs`, and one with `detail` steps is refused as generate-time detail on another
  workflow is, all before anything is recorded or sent. The service also refuses mask detail with
  detail steps or on a workflow without a mask input. A preset whose own path names the workflow,
  and a request on any other workflow, are checked as before.
  This is a coordinator call, not an owner decision.
  As for detail, a mask detail workflow run outside its mode would be recorded as another kind,
  and the detailer takes one image at a time; a code of its own tells a client that the preset
  lacks mask detail rather than detail.
  - pytest: `apps/api/tests/test_mask_detail.py::test_mask_detail_requests_are_refused_with_their_reason`
  - pytest: `apps/api/tests/test_mask_detail.py::test_detail_steps_are_refused_with_a_preset_that_has_detail_too`
  - pytest: `apps/api/tests/test_mask_detail.py::test_the_service_runs_mask_detail_only_on_a_mask_and_without_detail`
  - pytest: `apps/api/tests/test_error_raise_sites.py::test_each_raise_site_returns_its_registered_code`
- A source reference sent with a mask keeps its kind, origin job and index in the job's record,
  as one sent without a mask does.
  This is a coordinator call, not an owner decision.
  The recipe and Copy settings of a retouch or mask detail job then say which image it redrew.
  - pytest: `apps/api/tests/test_mask_detail.py::test_mask_detail_takes_a_job_image_and_an_earlier_mask_and_fills_in_its_defaults`

- A job request takes `variation_seed` and `variation_strength` in `inputs` when the job's workflow
  declares them, checks them against the contract's type, minimum and maximum as it checks every
  other input, and records them with the job's inputs; a workflow that declares neither refuses
  them as unknown inputs, with a 422 naming each. A strength left out is 0, which is no variation,
  and a variation seed left out is 0, and the job records the defaults. This is a coordinator call,
  not an owner decision.
  The inputs are ordinary contract inputs, so the registry's checks and the job record need no code of
  their own, and a preset without them behaves exactly as before.
  - pytest: `apps/api/tests/test_variation.py::test_a_job_accepts_the_variation_inputs_a_workflow_declares_and_records_them`
  - pytest: `apps/api/tests/test_variation.py::test_a_variation_input_outside_the_contract_is_refused_with_its_name`
  - pytest: `apps/api/tests/test_variation.py::test_a_preset_whose_workflow_declares_neither_input_refuses_both_by_name`
  - pytest: `apps/api/tests/test_variation.py::test_the_variation_inputs_reach_the_sampler_node_of_each_example`
- A number input must be a finite number: NaN and the infinities, which Python reads from JSON, are
  refused with a 422 naming the input, like any other value of the wrong type; an integer of any size
  is finite and is checked against the input's bounds like any other number. This is a coordinator
  call, not an owner decision.
  ComfyUI's sampler fails a job given one, after the api has answered 201 and recorded it, so the
  request is the place to refuse it.
  - pytest: `apps/api/tests/test_variation.py::test_a_number_input_that_is_not_finite_is_refused_with_its_name`
  - pytest: `apps/api/tests/test_variation.py::test_a_very_large_integer_in_a_number_input_is_refused_by_its_bound_not_an_error`

## Judgment
- Authority is split: ComfyUI owns the execution queue and the api owns the durable job
  record and the job's output images, reached through a backend interface that the job
  service depends on instead of ComfyUI itself.
  This is a coordinator call, not an owner decision.
  The stated basis is
  「依照開放設計原則與可擴充性來看」, read as an api that is not a thin proxy and whose backend
  can be replaced.
  - pytest: `apps/api/tests/test_reconcile.py::test_job_missing_from_backend_after_restart_becomes_lost`
  - pytest: `apps/api/tests/test_jobs_api.py::test_job_ids_are_generated_by_api_not_backend`
  - pytest: `apps/api/tests/test_jobs_api.py::test_job_service_works_with_any_backend_implementation`
  - pytest: `apps/api/tests/test_images.py::test_succeeded_job_images_are_stored_by_the_api`
- A `lost` job is terminal: it is never refreshed again and never resubmitted automatically.
  This is a coordinator call, not an owner decision.
  Resubmitting lost jobs automatically
  could repeat an expensive generation the user did not ask for again.
  - pytest: `apps/api/tests/test_reconcile.py::test_lost_job_is_not_resubmitted`
  - pytest: `apps/api/tests/test_reconcile.py::test_lost_job_stays_lost_when_history_appears`
- A job that has no backend reference (the api stopped between recording it and submitting
  it) is marked `lost` at the next api start, whether or not ComfyUI can be reached, and is
  skipped by reads, because a read may race with a create still in flight. A delete may
  remove a job without a backend reference. For uploads and references, create rechecks the
  record under the refresh lock before writing a source or reference copy and before uploading;
  deletion during the later upload also removes the api's stored source with the job.
  This is a coordinator call, not an owner decision.
  - pytest: `apps/api/tests/test_reconcile.py::test_job_without_backend_ref_becomes_lost_at_startup`
  - pytest: `apps/api/tests/test_reconcile.py::test_job_without_backend_ref_is_lost_even_if_backend_is_down`
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_during_submit_cancels_orphan_prompt`
  - pytest: `apps/api/tests/test_jobs_api.py::test_deleted_record_before_source_storage_skips_write_and_upload`
  - pytest: `apps/api/tests/test_jobs_api.py::test_deleted_reference_record_skips_copy_and_upload`
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_during_source_upload_removes_api_source_and_cleans_prompt`
- Permanently deleting a job frees its `Idempotency-Key` and keeps no tombstone, following
  the owner's 「刪整個 job (Recommended)」 choice. Trashing instead clears the key while
  retaining the record, so the same key can create a new live job before the trashed job is
  permanently deleted.
  This is a coordinator call, not an owner decision.
  Reusing a key must not return a hidden job from the Trash view.
  - pytest: `apps/api/tests/test_jobs_api.py::test_idempotency_key_is_free_after_delete`
  - pytest: `apps/api/tests/test_job_store.py::test_delete_removes_job_record_and_frees_idempotency_key`
  - pytest: `apps/api/tests/test_jobs_api.py::test_idempotency_key_is_freed_when_job_is_trashed`
- Every `/jobs` route passes an authentication dependency that admits the local user in v1,
  so multi-user authentication can be added without changing the routes; v1 itself
  authenticates no one.
  This is a coordinator call, not an owner decision.
  This follows
  「依照開放設計原則與可擴充性來看」.
  - pytest: `apps/api/tests/test_jobs_api.py::test_auth_dependency_can_reject_requests`
  - pytest: `apps/api/tests/test_jobs_api.py::test_auth_dependency_rejects_delete`

- Side-by-side region prompts shape only the generation; the detail stage of such a job redraws
  each detected region with the job's global prompt and negative prompt.
  This is a coordinator call, not an owner decision, accepted as a limit.
  The detailer gives every detected region the same conditioning, and a region found anywhere in
  the image does not say which half's prompt it belongs to; carrying the halves into the detail
  graph would need a conditioning per area that neither the template nor the detailer has.
  - pytest: `apps/api/tests/test_detail.py::test_region_prompts_shape_the_generation_and_detail_uses_the_global_prompt`

## Unobserved

- A new reference job retains the origin job id and, for an output reference, its index after
  the origin is deleted. That leaves an origin trail in the new job's source metadata, a privacy
  consequence in light of the owner's question 「我從UI上delete，server端會有殘留痕跡嗎」.
  Direction: other: deliberate limit.
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_reference_is_copied_and_reusable_after_origin_delete`

- If ComfyUI is unreachable when create must cancel an orphan prompt after deletion
  during submission, the error propagates and the prompt may stay. After successful
  orphan cleanup, create can answer 201 with a stale record for the job deleted
  mid-submit; its first poll then answers 404. Direction: other: deliberate limit.
  - pytest: `apps/api/tests/test_jobs_api.py::test_create_orphan_cancel_unavailable_propagates`
  - pytest: `apps/api/tests/test_jobs_api.py::test_create_deleted_mid_submit_returns_stale_201_then_404`

- secure_delete applies only to deletions after this change; rows deleted earlier can
  remain in SQLite free pages until a VACUUM. Direction: other: deliberate limit.
  - pytest: `apps/api/tests/test_job_store.py::test_every_connection_enables_secure_delete`
  - pytest: `apps/api/tests/test_albums.py::test_every_connection_enables_secure_delete`
- Api and gateway logs keep job ids, and the history-cleanup warning log includes the ref.
  Direction: other: deliberate limit.
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_succeeded_job_removes_record_and_images`
  - pytest: `apps/api/tests/test_images.py::test_terminal_job_deletes_history_once_after_storage`

- A failed history deletion may leave its entry in ComfyUI memory until restart or eviction.
  Direction: other: deliberate limit.
  - pytest: `apps/api/tests/test_images.py::test_terminal_job_deletes_history_once_after_storage`
- An output image larger than 8 MiB is refused as a source with a 413; typical one-megapixel
  outputs are well below that, which has not been measured. Direction: other: deliberate limit.
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_over_source_size_limit_returns_413_without_side_effects`
- On 2026-10-23, img2img by upload through the api's upload route and the resulting
  `LoadImage` `[temp]` reference succeeded on real ComfyUI. Gallery references and reuse of
  an earlier source also succeeded. The existing tests still exercise the fake backend only.
  This is a coordinator call, not an owner decision.
  The live check establishes these paths for that run; repeatability remains unobserved.
  Direction: misses.
  - pytest: `apps/api/tests/test_comfyui_client.py::test_upload_posts_temp_image_and_returns_comfyui_name`
  - pytest: `apps/api/tests/test_jobs_api.py::test_img2img_upload_is_stored_and_submitted_by_contract_field`
- Mask upload through ComfyUI's temporary-image route and execution of the paired inpaint graph
  have only been exercised with the fake backend, not on a live ComfyUI instance.
  This is a coordinator call, not an owner decision.
  The work item excludes live generation, so the fake verifies upload fields, names and graph
  wiring without measuring real node behavior.
  Direction: misses.
  - pytest: `apps/api/tests/test_jobs_api.py::test_inpaint_upload_is_normalized_stored_submitted_and_served`
  - pytest: `tests/test_workflows.py::test_inpaint_template_graph_shares_the_mask_for_sampling_and_compositing`
- A well-formed header over a corrupt body passes api validation and fails in ComfyUI, whose
  message is recorded on the job. This path has only been exercised with the fake ComfyUI.
  Direction: misses.
  - pytest: `apps/api/tests/test_jobs_api.py::test_comfyui_rejection_of_corrupt_body_is_recorded_on_job`
- Serializing refreshes with the service lock is not exercised by a threaded test;
  correctness rests on the store's open-state predicate and the re-read before ingestion,
  which are tested. Direction: misses.
  - pytest: `apps/api/tests/test_images.py::test_stale_success_does_not_overwrite_images`
- The ComfyUI client is tested against an in-process fake that encodes the /prompt,
  /queue, /history, POST /api/jobs/{id}/cancel and GET /api/jobs/{id} shapes as this
  repository understands them; drift in real ComfyUI responses is not caught by
  the suite. Direction: misses.
  - pytest: `apps/api/tests/test_comfyui_client.py::test_submit_posts_api_prompt_and_returns_prompt_id`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_queue_and_history_are_read_from_comfyui`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_cancel_uses_job_route_and_is_idempotent`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_job_status_returns_backend_status_or_none_for_unknown`
- Reconciliation assumes a single api process per database; several api instances sharing
  one database are not coordinated. Direction: out of reach.
  - pytest: `apps/api/tests/test_reconcile.py::test_reconcile_runs_on_startup`
- The api talks to one ComfyUI backend; routing jobs across several ComfyUI workers and
  reconciling each of them is not implemented. Direction: other: not implemented, the
  backend interface is the extension point.
  - pytest: `apps/api/tests/test_jobs_api.py::test_job_service_works_with_any_backend_implementation`
- A job marked `lost` may in fact have finished: when ComfyUI restarts, or its history entry is
  cleared or evicted before the api observes the outcome, the outputs are not recovered.
  Direction: misses.
  - pytest: `apps/api/tests/test_reconcile.py::test_job_missing_from_backend_after_restart_becomes_lost`
- A queued or running job whose cancellation cannot reach ComfyUI answers 503 with
  a plain-string detail and stays available for retry. Direction: other: deliberate limit.
  - pytest: `apps/api/tests/test_jobs_api.py::test_cancel_unavailable_keeps_job_and_images`
- A delete of queued or running work cancels the backend job before the SQLite delete, so if that
  delete then fails, the record and files remain while the backend job is already cancelled, and a
  later refresh may mark it lost. Direction: other: deliberate limit.
  This is a coordinator call, not an owner decision.
  The failed delete can be retried, and the job was being deleted anyway.
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_holds_refresh_lock_through_cancel_and_lets_it_go_before_removing_files`
- The global refresh lock stalls job reads during cancellation network calls (up to
  the client timeout per call) and a running job's bounded interrupt wait. A dequeued
  pending job adds no polling sleep. Direction: other: deliberate limit.
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_holds_refresh_lock_through_cancel_and_lets_it_go_before_removing_files`
  - pytest: `apps/api/tests/test_jobs_api.py::test_dequeued_pending_cancel_does_not_wait_or_warn`
  - pytest: `apps/api/tests/test_jobs_api.py::test_running_cancel_polls_late_history_before_purge`
- A running interrupt's history may appear after the bounded polling window and remain
  in ComfyUI until restart; exhausting the bound while the job is still pending or
  in_progress is logged. Direction: other: deliberate limit.
  - pytest: `apps/api/tests/test_jobs_api.py::test_cancel_missing_late_history_is_bounded_and_logged`
- The retention sweep has not run across real days or against a large production trash; its
  batch limit and clock are tested with injected data and time. Direction: misses.
  This is a coordinator call, not an owner decision.
  The deterministic tests do not measure storage or runtime behavior across days.
  - pytest: `apps/api/tests/test_reconcile.py::test_trash_sweep_runs_on_first_background_tick_with_hourly_cap`
- A forward system-clock jump can make trash appear older than its configured retention and
  purge it early. Direction: misses.
  This is a coordinator call, not an owner decision.
  Retention compares persisted timestamps with the system clock and does not compensate for
  clock changes.
  - pytest: `apps/api/tests/test_reconcile.py::test_trash_sweep_runs_on_first_background_tick_with_hourly_cap`
- A multi-tab restore versus Empty trash race is mitigated by `only_if_trashed` and the
  per-job refresh lock, but has not been exercised across multiple api processes. Direction:
  misses.
  This is a coordinator call, not an owner decision.
  The service lock coordinates one api process and the guarded delete avoids stale-tab deletion.
  - pytest: `apps/api/tests/test_jobs_api.py::test_only_if_trashed_guards_permanent_delete`
  - pytest: `apps/api/tests/test_reconcile.py::test_sweep_keeps_job_restored_after_candidate_listing`
- Retrying an existing job after its preset has been disabled answers 422 instead of returning
  the original job. Direction: other: deliberate limit.
  This is a coordinator call, not an owner decision.
  A retry cannot silently reuse a preset that is no longer part of the active deployment.
  - pytest: `apps/api/tests/test_jobs_api.py::test_retry_with_disabled_preset_is_rejected`

## Rejected
- A `cancelled` state that keeps the record: the owner chose 「取消即刪除 (Recommended)」.
- A second job queue inside the api in front of ComfyUI: the two queues would disagree after
  any restart of either side.
- Using ComfyUI's `prompt_id` as the job id: a backend swap or a second worker would change job
  identity.
- Resubmitting `lost` jobs automatically: it could repeat an expensive generation the user did
  not ask for again.
