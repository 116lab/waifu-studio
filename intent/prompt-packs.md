# Prompt Packs
format: 1
subject: apps/api/src/waifu_api/prompt_packs.py
subject: apps/api/src/waifu_api/app.py

## Commitments

- 「接下來我想做plugin功能，把prompt模組化用讀取方式使用，不進資料庫，是否可行？」
  - pytest: `apps/api/tests/test_prompt_packs.py::test_two_pack_response_pins_order_and_kind_polarity_mapping`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_prompt_modules_route_requires_principal_and_serves_two_pack_fixture`
- 「這是有title與description的md，是否有工具可以轉換成json？並每個object給個kind，這是要和我們的group對標且等價的，group也應該增加group欄位」
  - pytest: `apps/api/tests/test_prompt_packs.py::test_two_pack_response_pins_order_and_kind_polarity_mapping`
  - pytest: `apps/api/tests/test_tag_groups.py::test_tag_group_crud_lifecycle`
- 「prompt group本身就是模組化的草案」
  - pytest: `apps/api/tests/test_prompt_packs.py::test_two_pack_response_pins_order_and_kind_polarity_mapping`
- 「kind指「場景、服裝、姿勢」那種類型沒錯」
  - pytest: `apps/api/tests/test_prompt_packs.py::test_two_pack_response_pins_order_and_kind_polarity_mapping`
- 「由另一個repo管理」
  - pytest: `apps/api/tests/test_prompt_packs.py::test_empty_roots_hidden_directories_and_other_files_are_ignored`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_prompt_modules_route_requires_principal_and_serves_two_pack_fixture`

- The api reads strict format-1 pack data from the configured user layer on each request. A pack file with any problem contributes no modules and is reported; duplicate pack ids invalidate both files. Pack ids and module keys form module ids, which are never used as file paths.
  This is a coordinator call, not an owner decision.
  Rescanning paths and hashing bytes makes file edits visible without retaining stale module data or treating pack text as executable input.
  - pytest: `apps/api/tests/test_prompt_packs.py::test_contract_rejects_unknown_duplicate_and_malformed_json`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_duplicate_pack_ids_invalidate_both_files_and_error_order_is_stable`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_content_hash_cache_observes_same_size_same_mtime_and_file_changes`
- Format 1 accepts optional pack-level `preface` and `epilogue` strings, and optional group-level `section_description` only when `section` is present. These fields are not returned by `GET /prompt-modules`.
  This is a coordinator call, not an owner decision.
  The converter's descriptive metadata remains valid in the file contract without expanding the module response.
  - pytest: `apps/api/tests/test_prompt_packs.py::test_optional_pack_fields_and_section_description_contract`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_two_pack_response_pins_order_and_kind_polarity_mapping`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_prompt_modules_route_requires_principal_and_serves_two_pack_fixture`
- A module and a group can carry a readable label inferred from the prompt content: 「你能依據提示詞的內容反推標題語意以增加標題可讀性嗎？」 and 「重點是標題太多隱喻，不是格式問題」.
  - pytest: `apps/api/tests/test_prompt_packs.py::test_labels_are_optional_bounded_and_never_replace_the_title`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_invalid_labels_invalidate_only_their_file`
- The label is an optional field of 1–128 characters on a module and on a group; the heading text stays in `title` and `group` unchanged, and `GET /prompt-modules` returns `label` and `group_label` beside `name` and `group`, as empty strings when absent. A label that is empty, too long or not a string invalidates only its own file.
  This is a coordinator call, not an owner decision.
  The headings are the owner's own words and the conversion proof depends on them staying exact, so readable names live in a separate optional field that a caller can show first while keeping the heading available.
  - pytest: `apps/api/tests/test_prompt_packs.py::test_labels_are_optional_bounded_and_never_replace_the_title`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_invalid_labels_invalidate_only_their_file`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_two_pack_response_pins_order_and_kind_polarity_mapping`
- Strict-contract errors list up to three dotted field locations with Pydantic error types, then `(+N more)` when truncated; they do not echo values from the file.
  This is a coordinator call, not an owner decision.
  Field paths identify the invalid data while excluding user-authored values from the response.
  - pytest: `apps/api/tests/test_prompt_packs.py::test_validation_errors_name_locations_without_echoing_file_values`
- `GET /prompt-modules` requires the principal and returns modules in pack-path order and file order with `id`, `name`, `label`, `description`, `kind`, `category`, `group`, `group_label`, `pick`, `pack`, `pack_title`, `tags` and `source`; it also returns sorted errors and the uncapped `error_count`.
  This is a coordinator call, not an owner decision.
  Stable ordering and an explicit error count let a caller display partial results without hiding invalid pack files.
  - pytest: `apps/api/tests/test_prompt_packs.py::test_two_pack_response_pins_order_and_kind_polarity_mapping`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_error_count_is_total_and_only_first_50_are_returned`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_prompt_modules_route_requires_principal_and_serves_two_pack_fixture`
- The loader uses `WAIFU_LOCAL_DIR` through the existing user-layer resolver. An unset or empty value leaves packs off, a missing `prompts/` directory answers empty, and a configured unreadable or invalid user layer continues to fail startup.
  This is a coordinator call, not an owner decision.
  Keeping path configuration in the existing resolver preserves the user-layer boundary and its startup failure behavior.
  - pytest: `apps/api/tests/test_prompt_packs.py::test_empty_roots_hidden_directories_and_other_files_are_ignored`
  - pytest: `apps/api/tests/test_config_layers.py::test_user_layer_is_off_by_default_and_explicit_directory_is_read`
  - pytest: `apps/api/tests/test_config_layers.py::test_bad_waifu_local_dir_fails_closed`
- The loader skips dot-directories, ignores files without the `.pack.json` suffix, rejects symlink files and directories, and caches parsed content by SHA-256 of file bytes.
  This is a coordinator call, not an owner decision.
  Content identity rather than file metadata detects replacement even when size and modification time stay equal.
  - pytest: `apps/api/tests/test_prompt_packs.py::test_empty_roots_hidden_directories_and_other_files_are_ignored`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_symlink_files_and_directories_are_reported`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_content_hash_cache_observes_same_size_same_mtime_and_file_changes`
- The format and loader enforce the limits in the table below. Database tag groups retain their existing name and tag bounds; the larger name and tag values apply only to job snapshots.
  This is a coordinator call, not an owner decision.
  Separate limits keep pack input bounded while allowing a selected module snapshot to pass through job storage and reuse.

  | Surface | Accepted limit |
  | --- | --- |
  | File format and pack id | Format `1`; id is 1–32 characters matching `[a-z0-9][a-z0-9-]*` and unique among loaded files |
  | Pack title and text | Title is 1–256 characters; descriptions are optional text; `preface` and `epilogue` are optional strings |
  | Notes | Optional heading and text pairs |
  | Group | Name is 1–128 characters; optional label of 1–128 characters; optional section and description; `section_description` requires `section`; `pick` is `one`, `many` or null |
  | Module key, title and label | Key is 1–64 characters matching `[A-Za-z0-9][A-Za-z0-9._-]*`; title is 1–128 characters; optional label is 1–128 characters |
  | Module type and polarity | Type is 1–32 characters after trim and NFC; polarity is `style` or `negative`, defaulting to `style` |
  | Module tags | 1–128 tags; each is 1–256 characters and contains no ASCII comma or line break |
  | Composed module id | `pack:<pack>:<key>`, at most 128 characters |
  | Pack files | At most 200 `.pack.json` files, 1 MiB per file, and 16 MiB total |
  | Loaded modules and JSON | At most 5000 modules and JSON nesting depth 32 |
  | Error response | At most 50 error entries; `error_count` reports the full count |
  | Database tag groups | Name remains 1–64 characters; each stored tag remains 1–128 characters |
  | Job tag-group snapshot | Name is 1–128 characters; 1–128 tags, each at most 256 characters |

  - pytest: `apps/api/tests/test_prompt_packs.py::test_contract_rejects_invalid_values_and_each_string_boundary`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_optional_pack_fields_and_section_description_contract`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_file_count_limit_accepts_200_and_rejects_the_201st`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_file_size_and_total_size_accept_limit_and_reject_one_over`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_module_count_limit_accepts_5000_and_rejects_5001`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_json_depth_limit_is_32_and_one_over_is_rejected`
  - pytest: `apps/api/tests/test_prompt_packs.py::test_error_count_is_total_and_only_first_50_are_returned`
  - pytest: `apps/api/tests/test_tag_groups.py::test_invalid_tag_group_name_and_tags_rejected`
  - pytest: `apps/api/tests/test_jobs_api.py::test_pack_module_settings_limits_round_trip_and_reuse_through_jobs_route`
  - pytest: `apps/api/tests/test_jobs_api.py::test_settings_reject_unknown_malformed_wrong_version_and_oversized_values`

## Unobserved

- The loader has been exercised with synthetic files in temporary directories; its behavior with a user's separately managed pack collection has not been observed.
  This is a coordinator call, not an owner decision.
  The tests verify the file contract and route without relying on private pack contents.
  Direction: misses.
  - pytest: `apps/api/tests/test_prompt_packs.py::test_prompt_modules_route_requires_principal_and_serves_two_pack_fixture`
