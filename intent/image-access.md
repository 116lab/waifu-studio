# Image access
format: 1
subject: apps/api/src/waifu_api/images.py
subject: apps/api/src/waifu_api/app.py
subject: apps/api/src/waifu_api/job_routes.py
subject: apps/api/src/waifu_api/job_responses.py
subject: apps/api/src/waifu_api/jobs.py
subject: apps/api/src/waifu_api/comfyui.py

## Commitments

- PreviewImage history entries with type=temp are fetched through /view with that same type.
  This is a coordinator call, not an owner decision.
  Temp images must be copied through the existing HTTP path before history is removed.
  - pytest: `apps/api/tests/test_images.py::test_view_request_carries_filename_subfolder_and_type`
  - pytest: `apps/api/tests/test_images.py::test_history_is_kept_until_every_image_is_stored`
- The api stores every output image of a succeeded job in its own storage before it reports
  the job `succeeded`. If fetching an image from ComfyUI fails, the job stays open and a later
  read retries.
  This is a coordinator call, not an owner decision.
  Temporary backend images can disappear on restart, so success must wait until every output is stored durably.
  - pytest: `apps/api/tests/test_images.py::test_succeeded_job_images_are_stored_by_the_api`
  - pytest: `apps/api/tests/test_images.py::test_every_image_of_a_multi_image_job_is_stored`
  - pytest: `apps/api/tests/test_images.py::test_image_fetch_failure_keeps_job_open`
- When the api stores a succeeded job's images, it records each image's width and height,
  read from the PNG header without decoding pixels, in the `job_images` table in the same
  write that records the job's images. An image whose header cannot be read gets no row, so
  its size is null, and does not fail the job. Each entry of a job response's `images` carries
  `width` and `height`, null when the size is unknown.
  The sizes let the web client lay out images by their real proportions before loading them.
  Image sizes are best effort, so an unreadable image costs only its size, not the job.
  - pytest: `apps/api/tests/test_images.py::test_ingestion_records_image_sizes_and_responses_carry_them`
- Stored images are served by the api without contacting ComfyUI, only to the job's
  principal, and only for indexes the job has.
  This is a coordinator call, not an owner decision.
  Serving through the api keeps access tied to the job principal and prevents requests for indexes the job does not own.
  - pytest: `apps/api/tests/test_images.py::test_image_is_served_without_contacting_comfyui`
  - pytest: `apps/api/tests/test_images.py::test_image_of_another_principal_is_not_found`
  - pytest: `apps/api/tests/test_images.py::test_image_index_is_bounded_by_the_job_image_count`
- Job responses link to images by api URL; ComfyUI's file names, folders and raw outputs are
  not exposed. A stored source reference contains metadata but not source bytes: kind, SHA-256,
  byte size and media type; output and prior-source references also carry the origin job id and,
  for outputs, the index.
  The ComfyUI `[temp]` name never appears in a job's inputs or in a normal response.
  ComfyUI's own error text for a failed job may quote it, for example after a ComfyUI restart
  between upload and submit; the api's uploaded name is the content hash plus extension.
  This is a coordinator call, not an owner decision.
  Api links give clients a stable image route without exposing ComfyUI filenames, folders, or uploaded source bytes.
  - pytest: `apps/api/tests/test_images.py::test_job_response_exposes_api_image_links_only`
  - pytest: `apps/api/tests/test_jobs_api.py::test_img2img_upload_is_stored_and_submitted_by_contract_field`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_is_copied_served_and_deleted_with_its_new_job`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_reference_is_copied_and_reusable_after_origin_delete`
- API-generated thumbnails are part of phase one of the gallery redesign. The owner said 「照建議繼續」.
  - pytest: `apps/api/tests/test_images.py::test_thumbnail_sizes_scale_the_long_side_and_return_jpeg`
  - pytest: `apps/api/tests/test_images.py::test_job_response_exposes_api_image_links_only`
- GET /jobs/{job_id}/images/{index}/thumbnail accepts only size 256, 512 or 1024, defaults to 256, and returns a JPEG whose long side does not exceed the selected size. It uses the same principal and image-index 404 rules as the full-image route.
  This is a coordinator call, not an owner decision.
  A closed set of predictable thumbnail sizes lets the gallery select card resolution while keeping image visibility tied to its job.
  - pytest: `apps/api/tests/test_images.py::test_thumbnail_sizes_scale_the_long_side_and_return_jpeg`
  - pytest: `apps/api/tests/test_images.py::test_thumbnail_default_and_small_images_are_not_upscaled`
  - pytest: `apps/api/tests/test_images.py::test_thumbnail_rejects_unsupported_sizes`
  - pytest: `apps/api/tests/test_images.py::test_image_of_another_principal_is_not_found`
- Thumbnail generation uses HPND-licensed Pillow to decode PNGs and write JPEGs. Browser-side scaling still downloads full PNGs, a hand-written PNG scaler would be an image-processing rewrite, and libvips or ImageMagick would add system packages.
  This is a coordinator call, not an owner decision.
  Pillow provides the required decoding and resizing in the existing Python runtime without adding an operating-system image package.
  - pytest: `apps/api/tests/test_images.py::test_thumbnail_sizes_scale_the_long_side_and_return_jpeg`
  - pytest: `apps/api/tests/test_images.py::test_thumbnail_refuses_non_png_bytes_under_png_name`
- Thumbnail decoding is restricted to PNG, rejects images above 64,000,000 pixels before loading pixels, retains Pillow's MAX_IMAGE_PIXELS guard, and answers 404 for corrupt or oversized stored images. Failure logs contain only the exception class name.
  This is a coordinator call, not an owner decision.
  Restricting the decoder and checking dimensions before decode bounds the accepted image work and avoids exposing local paths or exception text.
  - pytest: `apps/api/tests/test_images.py::test_thumbnail_refuses_non_png_bytes_under_png_name`
  - pytest: `apps/api/tests/test_images.py::test_thumbnail_over_limit_png_is_refused_before_decode`
  - pytest: `apps/api/tests/test_images.py::test_thumbnail_corrupt_png_is_404_and_logs_only_exception_class`
- Generated thumbnails are cached at <job>/thumbs/<size>/<index>.jpg through a temporary file in the same directory and atomic replace. Thumbnail requests do not recreate a missing job directory, job deletion removes the cache with the job, and the cache does not change ImageStore.count.
  This is a coordinator call, not an owner decision.
  A per-job cache reuses resized outputs and shares the existing job purge boundary; same-directory replace makes concurrent writes complete atomically without a lock.
  - pytest: `apps/api/tests/test_images.py::test_thumbnail_cache_is_atomic_and_does_not_change_image_count`
  - pytest: `apps/api/tests/test_images.py::test_late_thumbnail_request_does_not_recreate_a_purged_job_directory`
  - pytest: `apps/api/tests/test_images.py::test_deleting_job_removes_its_thumbnail_cache`
- Full-image and thumbnail responses use private, no-cache responses with strong ETags. A matching If-None-Match answers 304; thumbnail validation happens before decoding or reading the cached JPEG. Responses do not use immutable caching.
  This is a coordinator call, not an owner decision.
  Browsers must revalidate cached copies, so a later request can learn that a permanently deleted job is no longer available.
  - pytest: `apps/api/tests/test_images.py::test_image_responses_use_private_revalidating_etags`
- Thumbnail visual quality at device pixel ratio 2 and decode time for an 832 by 1216 PNG on this machine remain unjudged. Direction: misses.
  This is a coordinator call, not an owner decision.
  Deterministic tests verify output dimensions and format but do not measure browser appearance or local decode latency.
  - pytest: `apps/api/tests/test_images.py::test_thumbnail_sizes_scale_the_long_side_and_return_jpeg`
- A browser may retain a thumbnail after permanent job deletion until it revalidates the URL. Direction: misses.
  This is a coordinator call, not an owner decision.
  The api requires revalidation, but the suite does not exercise a real browser cache after deletion.
  - pytest: `apps/api/tests/test_images.py::test_image_responses_use_private_revalidating_etags`
  - pytest: `apps/api/tests/test_images.py::test_deleting_job_removes_its_thumbnail_cache`
- A corrupt PNG stored on a live deployment has not been observed; the deterministic route test returns 404. Direction: misses.
  This is a coordinator call, not an owner decision.
  Tests cover a corrupt file in a temporary image store, not a live deployment's persistent storage.
  - pytest: `apps/api/tests/test_images.py::test_thumbnail_corrupt_png_is_404_and_logs_only_exception_class`
- A stored source path uses only a 64-character lowercase SHA-256 and one of the `png`, `jpg`
  or `webp` extensions; invalid names are rejected before a source file is read or written.
  This is a coordinator call, not an owner decision.
  Stored metadata must not choose a path
  outside the image store.
  - pytest: `apps/api/tests/test_images.py::test_get_source_rejects_invalid_sha256_or_extension`
  - pytest: `apps/api/tests/test_images.py::test_put_source_rejects_invalid_sha256_or_extension`
  - pytest: `apps/api/tests/test_jobs_api.py::test_tampered_source_sha256_is_rejected_without_reading_a_path`
- A stored mask path uses its normalized 64-character lowercase SHA-256 as a PNG filename
  under the job's mask directory. `GET /jobs/{id}/mask` uses the source route's principal 404
  rule; trash keeps the file, and permanent job deletion removes it with the source and outputs.
  This is a coordinator call, not an owner decision.
  The stored digest, fixed extension and per-job directory prevent record metadata from choosing
  an arbitrary path while keeping the mask artifact with its job.
  - pytest: `apps/api/tests/test_jobs_api.py::test_inpaint_upload_is_normalized_stored_submitted_and_served`
  - pytest: `apps/api/tests/test_jobs_api.py::test_earlier_mask_is_hidden_when_unknown_or_owned_by_another_principal`
  - pytest: `apps/api/tests/test_jobs_api.py::test_mask_hash_participates_in_idempotency_and_delete_removes_mask`
- Deleting a job deletes its own stored images and source copy, and neither is served afterward.
  A copy made from another job belongs to the new job and stays available if the origin is
  deleted; deleting the new job removes that copy without deleting the origin.
  This is a coordinator call, not an owner decision.
  A reference copy belongs to the new job so it remains usable after the origin is deleted and is removed with its new job.
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_succeeded_job_removes_record_and_images`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_and_n_output_images_share_job_directory_without_counting_source`
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_open_source_job_cancels_and_removes_source`
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_during_source_upload_removes_api_source_and_cleans_prompt`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_copy_survives_origin_delete`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_reference_is_copied_served_and_deleted_with_its_new_job`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_reference_is_copied_and_reusable_after_origin_delete`
- A job delete removes the record first and the images last. If the record delete fails, the api
  answers 5xx and the record and every image stay; a retry completes the delete, including when
  some images are already gone. If image removal fails after the record is gone, the delete
  succeeds, the failure is logged and the files are left on disk until the background pass removes
  them by the delete's removal marker (see the jobs intent).
  This is a coordinator call, not an owner decision.
  Filesystem deletion and SQLite deletion are separate operations. Keeping the record and its
  images together after a failure leaves a retry path that never shows a job without its images.
  - pytest: `apps/api/tests/test_jobs_api.py::test_failed_record_delete_keeps_the_record_and_its_images`
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_retry_succeeds_when_some_images_are_already_gone`
  - pytest: `apps/api/tests/test_images.py::test_delete_removes_job_directory_and_treats_missing_directory_as_success`
- Images are fetched through ComfyUI's `/view` endpoint by filename, subfolder and type, and
  extra keys ComfyUI adds to an image entry are ignored.
  This is a coordinator call, not an owner decision.
  Fetching through the backend API avoids coupling the api to ComfyUI's filesystem layout.
  - pytest: `apps/api/tests/test_images.py::test_view_request_carries_filename_subfolder_and_type`

## Judgment
- Images are deleted after the job record because a filesystem and SQLite cannot be deleted
  atomically.
  This is a coordinator call, not an owner decision.
  Deleting images first let a removal that failed partway keep a record whose images were gone,
  which a restore from the trash turned into a broken job. Orphan files that nothing cleans up
  are the lesser cost: they take disk space but show the user nothing broken.
  - pytest: `apps/api/tests/test_jobs_api.py::test_failed_record_delete_keeps_the_record_and_its_images`
- Images are fetched over ComfyUI's HTTP API instead of being read from a filesystem shared
  with ComfyUI, so the api does not depend on ComfyUI's disk layout and the backend can run
  elsewhere.
  This is a coordinator call, not an owner decision.
  The stated basis is
  「依照開放設計原則與可擴充性來看」.
  - pytest: `apps/api/tests/test_images.py::test_view_request_carries_filename_subfolder_and_type`
  - pytest: `apps/api/tests/test_images.py::test_image_is_served_without_contacting_comfyui`

## Unobserved

- Startup temp cleanup with assets off, PreviewImage writing type=temp, `/view?type=temp`,
  POST /history delete and GET /api/jobs/{id} are exercised with the fake; the temp-cleanup
  behavior is also checked against pinned ComfyUI source. On 2026-10-23, an img2img source
  uploaded through the api and submitted as a `LoadImage` `[temp]` reference succeeded on real
  ComfyUI. Gallery and reused-source references and job cancellation also succeeded.
  This is a coordinator call, not an owner decision.
  The live check covers upload submission and cancellation, not the other temp-image lifecycle paths.
  Direction: misses.
  - pytest: `tests/test_comfyui_build.py::test_comfyui_disables_assets_at_startup`
  - pytest: `tests/test_workflows.py::test_workflows_use_temporary_preview_images`
  - pytest: `apps/api/tests/test_images.py::test_view_request_carries_filename_subfolder_and_type`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_delete_history_removes_only_the_requested_prompt`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_cancel_uses_job_route_and_is_idempotent`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_job_status_returns_backend_status_or_none_for_unknown`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_upload_posts_temp_image_and_returns_comfyui_name`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_fake_comfyui_restart_clears_uploaded_temp_images`
  - pytest: `apps/api/tests/test_jobs_api.py::test_img2img_upload_is_stored_and_submitted_by_contract_field`

- A UI delete of a terminal job does not reach ComfyUI, so the temp PNG, which embeds the prompt,
  and the uploaded source stay in the container until ComfyUI restarts or is recreated; ComfyUI
  exposes no per-file delete. The fake retains the uploaded copy after job deletion and clears it
  on restart. Direction: other: deliberate limit.
  - pytest: `apps/api/tests/test_jobs_api.py::test_delete_succeeded_job_removes_record_and_images`
  - pytest: `apps/api/tests/test_jobs_api.py::test_source_and_n_output_images_share_job_directory_without_counting_source`
  - pytest: `apps/api/tests/test_comfyui_client.py::test_fake_comfyui_restart_clears_uploaded_temp_images`
  - pytest: `tests/test_workflows.py::test_workflows_use_temporary_preview_images`
  - pytest: `tests/test_comfyui_build.py::test_comfyui_disables_assets_at_startup`
- Header parsing is linear in the file size, up to 8 MiB of tiny chunks. This is accepted for
  a single-user app and has not been measured. Direction: misses.
  - pytest: `apps/api/tests/test_source_image.py::test_well_formed_png_header_does_not_decode_or_validate_its_body`
- Stored images are kept until permanent deletion; trashed jobs are purged after the configured
  retention unless `WAIFU_TRASH_DAYS=0`. Jobs that remain outside the trash have no automatic
  age-based cleanup. Direction: other: deliberate limit.
  This is a coordinator call, not an owner decision.
  Automatic cleanup applies only to trashed jobs; untrashed jobs remain until the user deletes them.
  - pytest: `apps/api/tests/test_images.py::test_succeeded_job_images_are_stored_by_the_api`
  - pytest: `apps/api/tests/test_reconcile.py::test_trash_sweep_runs_on_first_background_tick_with_hourly_cap`
- After a delete whose image removal failed once the record was gone, or a crash between the two,
  the files stay on disk with no record until the background loop's hourly pass removes them, as
  the delete's removal marker names them. They cannot be served meanwhile, because every reader
  checks the record first. Files no delete marked, as strays from before the markers, stay.
  Direction: other: deliberate limit.
  This is a coordinator call, not an owner decision.
  The owner chose 「Do all three (Recommended)」 in response to
  「我從UI上delete，server端會有殘留痕跡嗎」 (see the jobs intent), so a delete must leave no traces,
  and the markers let the pass remove them. Only what a delete marked is removed, never what a scan
  finds, because the database beside the images may not be the matching one (see the jobs intent).
  - pytest: `apps/api/tests/test_albums.py::test_failed_image_removal_after_the_record_is_deleted_still_deletes_the_job`
  - pytest: `apps/api/tests/test_jobs_api.py::test_a_failed_file_removal_keeps_its_marker_and_the_next_sweep_finishes_it`
  - pytest: `apps/api/tests/test_jobs_api.py::test_the_sweep_beside_an_empty_or_another_database_removes_nothing`
  - pytest: `apps/api/tests/test_reconcile.py::test_marked_files_are_swept_on_the_hourly_tick_also_without_trash_retention`

## Rejected
- Deleting a single image of a job. The owner chose 「刪整個 job (Recommended)」.
- A shared output volume read directly by the api: it would couple the api to ComfyUI's
  on-disk layout and to running on the same host.
