# Character Cards
format: 1
subject: apps/api/src/waifu_api/characters.py
subject: apps/api/src/waifu_api/app.py
subject: apps/api/src/waifu_api/character_routes.py
subject: apps/api/src/waifu_api/dependencies.py
subject: apps/api/src/waifu_api/store.py

## Commitments

- Every character-store connection enables PRAGMA secure_delete = ON.
  This is a coordinator call, not an owner decision.
  Enabling secure_delete ensures deleted character identity tags, seeds, and metadata cannot be recovered from deleted SQLite pages.
  - pytest: `apps/api/tests/test_characters.py::test_every_connection_enables_secure_delete`

- Character cards support full CRUD (create, read, update, delete) scoped to the caller's principal.
  This is a coordinator call, not an owner decision.
  Users need persistent character profiles holding core visual appearance prompt tags, locked seed, preferred preset, and optional bound album.
  - pytest: `apps/api/tests/test_characters.py::test_character_crud_lifecycle`

- Character names are unique per principal ignoring case and Unicode variants using NFC normalization and casefold; race conditions on unique constraint violation surface as 409 conflict instead of 500 error.
  This is a coordinator call, not an owner decision.
  Consistent casing and Unicode equivalence prevent confusing duplicate character cards for the same owner even under concurrent creation.
  - pytest: `apps/api/tests/test_characters.py::test_duplicate_character_names_rejected_case_insensitive`
  - pytest: `apps/api/tests/test_characters.py::test_duplicate_race_integrity_error_is_caught_as_duplicate_character_name`

- Optional character fields (seed, preset, album_id) can be cleared or unbound by passing explicit null in PATCH requests.
  This is a coordinator call, not an owner decision.
  Clients must be able to unbind a card from an album, unlock a seed, or clear a preferred preset without recreating the card.
  - pytest: `apps/api/tests/test_characters.py::test_patch_explicit_null_clears_optional_fields`

- Deleting an album unbinds, in the same transaction, every card of that principal bound to it, and every start of the api on a database at or below this code's schema version unbinds cards whose album is not an album of their own principal; a start on a newer database changes none. Another principal's cards are never touched by a delete.
  This is a coordinator call, not an owner decision.
  A card bound to a deleted album made its jobs name an album that is gone, so the binding is cleared where the album goes, and the start clears what an earlier build or a rollback left, as it does for covers and favorites. Cards are written by hand, so only their binding is changed.
  - pytest: `apps/api/tests/test_albums.py::test_a_deleted_albums_cards_are_unbound_and_a_job_with_its_old_id_files_nothing`
  - pytest: `apps/api/tests/test_albums.py::test_start_unbinds_cards_whose_album_is_not_their_principals`
  - pytest: `apps/api/tests/test_albums.py::test_start_on_a_newer_database_leaves_card_bindings_alone`

- Character names must contain 1–64 characters after trimming whitespace; invalid names are rejected with status 422.
  This is a coordinator call, not an owner decision.
  Enforcing length bounds protects database indexing and prevents empty or excessive names.
  - pytest: `apps/api/tests/test_characters.py::test_invalid_character_name_rejected`

- Character cards are strictly isolated between principals; foreign or non-existent cards return 404 and duplicate names across distinct principals are allowed.
  This is a coordinator call, not an owner decision.
  Multi-tenant privacy requires that one user's character definitions and identifiers are invisible to other users.
  - pytest: `apps/api/tests/test_characters.py::test_cross_principal_character_isolation`

- Character card tables share the existing API SQLite database, upgrade in place, and persist across server restarts.
  This is a coordinator call, not an owner decision.
  Consolidating storage into the existing API database avoids managing multiple files while surviving container restarts.
  - pytest: `apps/api/tests/test_characters.py::test_characters_upgrade_existing_database_and_survive_restart`
  - pytest: `apps/api/tests/test_job_store.py::test_upgrade_backs_up_and_preserves_every_row`

- All character card endpoints require authentication via principal dependency.
  This is a coordinator call, not an owner decision.
  Securing character endpoints guarantees anonymous callers cannot access or mutate character profiles.
  - pytest: `apps/api/tests/test_characters.py::test_character_routes_require_principal`
