# Tag Groups
format: 1
subject: apps/api/src/waifu_api/tag_groups.py
subject: apps/api/src/waifu_api/app.py
subject: apps/api/src/waifu_api/tag_group_routes.py
subject: apps/api/src/waifu_api/dependencies.py
subject: apps/api/src/waifu_api/store.py

## Commitments

- Every tag-group store connection enables PRAGMA secure_delete = ON.
  This is a coordinator call, not an owner decision.
  Enabling secure_delete ensures deleted custom style and negative prompt tags cannot be recovered from deleted SQLite pages.
  - pytest: `apps/api/tests/test_tag_groups.py::test_every_connection_enables_secure_delete`

- Tag groups support full CRUD lifecycle scoped to caller principal with optional kind filtering.
  This is a coordinator call, not an owner decision.
  Users can define custom bundles of style tags or negative prompt tags with categories to quickly apply them during generation.
  - pytest: `apps/api/tests/test_tag_groups.py::test_tag_group_crud_lifecycle`

- Tag group names are unique per principal and kind, with race conditions caught as 409 conflict.
  This is a coordinator call, not an owner decision.
  Users may use the same group name across different kinds (e.g. style vs negative) but cannot have duplicate names within the same kind; concurrent name collisions return 409 conflict.
  - pytest: `apps/api/tests/test_tag_groups.py::test_duplicate_tag_group_names_scoped_to_kind`
  - pytest: `apps/api/tests/test_tag_groups.py::test_duplicate_race_integrity_error_is_caught_as_duplicate_tag_group_name`

- Tag group names must be 1–64 characters and tag lists must contain at least one non-empty tag.
  This is a coordinator call, not an owner decision.
  Enforcing non-empty tag content and bounded names avoids empty prompt insertions and protects database indexes.
  - pytest: `apps/api/tests/test_tag_groups.py::test_invalid_tag_group_name_and_tags_rejected`

- Tag groups are strictly isolated between principals with cross-principal identical names allowed.
  This is a coordinator call, not an owner decision.
  Multi-tenant privacy requires that one user's tag presets are completely invisible to other users.
  - pytest: `apps/api/tests/test_tag_groups.py::test_cross_principal_tag_group_isolation`

- Tag group tables share the existing API SQLite database, add `group_name` in place, preserve old rows with an empty group, and persist across restarts.
  This is a coordinator call, not an owner decision.
  The additive column keeps existing installations usable while storing the new grouping field with the tag group.
  - pytest: `apps/api/tests/test_tag_groups.py::test_tag_groups_upgrade_existing_database_and_survive_restart`
  - pytest: `apps/api/tests/test_tag_groups.py::test_concurrent_tag_group_upgrade_adds_group_column_once`

- Tag groups carry an optional `group` value of 0–128 characters, trimmed and normalized to NFC, through create, update, get, and list; omitted values are empty.
  This is a coordinator call, not an owner decision.
  The group organizes entries while leaving the existing name, kind, category, and tag fields intact.
  - pytest: `apps/api/tests/test_tag_groups.py::test_tag_group_crud_lifecycle`
  - pytest: `apps/api/tests/test_tag_groups.py::test_tag_group_group_is_trimmed_normalized_and_bounded`

- Tag groups carry an optional `description` of 0–1024 characters, trimmed and normalized to NFC, through create, update, get, and list; omitted values are empty, and an upgrade adds the column in place with old rows empty: 「tag group應該要有description(選填)」.
  - pytest: `apps/api/tests/test_tag_groups.py::test_tag_group_description_is_optional_trimmed_normalized_and_bounded`
  - pytest: `apps/api/tests/test_tag_groups.py::test_tag_groups_upgrade_existing_database_and_survive_restart`
  - pytest: `apps/api/tests/test_tag_groups.py::test_concurrent_tag_group_upgrade_adds_group_column_once`

- Tag group names remain unique per principal and kind independently of `group`, and group has no index or role in the uniqueness key.
  This is a coordinator call, not an owner decision.
  Moving a name into another group must not bypass the existing uniqueness rule.
  - pytest: `apps/api/tests/test_tag_groups.py::test_duplicate_tag_group_names_scoped_to_kind`
  - pytest: `apps/api/tests/test_tag_groups.py::test_concurrent_tag_group_upgrade_adds_group_column_once`

- All tag group endpoints require authentication via principal dependency.
  This is a coordinator call, not an owner decision.
  Securing tag group endpoints guarantees anonymous callers cannot access or mutate custom tag presets.
  - pytest: `apps/api/tests/test_tag_groups.py::test_tag_group_routes_require_principal`

- A duplicate tag group name carries `tag_group_name_conflict` with the group's `kind` in
  `params`; other tag group errors carry `tag_group_not_found`, `invalid_tag_group_name` or
  `invalid_tag_group_tags`. Each sits beside the unchanged detail.
  The web client will choose a message per locale by code while existing clients read `detail`.
  - pytest: `apps/api/tests/test_error_raise_sites.py::test_each_raise_site_returns_its_registered_code`
