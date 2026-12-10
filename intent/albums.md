# Albums
format: 1
subject: apps/api/src/waifu_api/albums.py
subject: apps/api/src/waifu_api/app.py
subject: apps/api/src/waifu_api/album_routes.py
subject: apps/api/src/waifu_api/gallery_query.py
subject: apps/api/src/waifu_api/dependencies.py
subject: apps/web/src/components/gallery/GalleryArea.tsx
subject: apps/web/src/components/gallery/galleryNotices.tsx
subject: apps/web/src/components/gallery/galleryKeys.ts
subject: apps/web/src/components/gallery/useGalleryMeasurements.ts
subject: apps/web/src/components/gallery/GalleryViewParts.tsx
subject: apps/web/src/components/gallery/useUndoToast.tsx
subject: apps/web/src/components/gallery/useGalleryTrashActions.ts
subject: apps/web/src/components/gallery/AlbumNavigation.tsx
subject: apps/web/src/components/viewer/ImageAlbums.tsx
subject: apps/web/src/components/Albums.test.tsx

## Commitments

- The owner chose SQLite secure_delete for deleted albums and memberships with
  「Do all three (Recommended)」, in response to
  「我從UI上delete，server端會有殘留痕跡嗎」.
  - pytest: `apps/api/tests/test_albums.py::test_every_connection_enables_secure_delete`
- Every album-store connection, including connections used for migrations, enables
  PRAGMA secure_delete = ON.
  This is a coordinator call, not an owner decision.
  The pragma is a connection setting, so enabling it on each connection covers every
  deletion even when the SQLite build defaults to secure_delete off.
  - pytest: `apps/api/tests/test_albums.py::test_every_connection_enables_secure_delete`
- An image can belong to two albums, following the owner’s 「標籤式 (Recommended)」 choice.
  - pytest: `apps/api/tests/test_albums.py::test_image_can_belong_to_two_albums`
- Album item responses include the image URL and its API thumbnail URL.
  This is a coordinator call, not an owner decision.
  Album grids can request a smaller representation while retaining the full image URL for details.
  - pytest: `apps/api/tests/test_albums.py::test_image_can_belong_to_two_albums`
- Removing an image from one album keeps its other membership and stored image,
  following the owner’s 「標籤式 (Recommended)」 choice.
  - pytest: `apps/api/tests/test_albums.py::test_removing_membership_keeps_other_album_and_image`
- Album counts and item lists include only images whose jobs are not trashed. Membership rows
  stay in the shared database while a job is trashed, so restoring it makes the images visible
  in their previous albums; adding a trashed job answers 404.
  This is a coordinator call, not an owner decision.
  The Trash view must hide album images without discarding the user's tags.
  - pytest: `apps/api/tests/test_albums.py::test_trashing_hides_album_images_and_restore_returns_memberships`
- Deleting a job purges its memberships from every album,
  following the owner’s 「標籤式 (Recommended)」 choice.
  - pytest: `apps/api/tests/test_albums.py::test_job_delete_purges_every_album`
- Deleting an album keeps the jobs and images.
  This is a coordinator call, not an owner decision.
  Deleting a collection must preserve the generated work that its tags organize.
  - pytest: `apps/api/tests/test_albums.py::test_album_delete_keeps_job_and_image`
- Unknown albums and another principal’s albums answer 404 on all individual album routes; lists and creation are scoped to the caller.
  This is a coordinator call, not an owner decision.
  Another principal’s album answers like an unknown one so ids reveal nothing.
  - pytest: `apps/api/tests/test_albums.py::test_cross_principal_and_unknown_albums_are_not_found`
  - pytest: `apps/api/tests/test_albums.py::test_cover_routes_and_sorting_are_scoped_to_the_principal`
- PUT answers 404 for an unknown album, unknown or foreign job, negative index or index at least image_count.
  This is a coordinator call, not an owner decision.
  A tag must refer to an existing image owned by the caller.
  - pytest: `apps/api/tests/test_albums.py::test_put_rejects_unknown_album_job_other_principal_and_invalid_index`
- Names are trimmed, contain 1–64 characters and are unique per principal ignoring Unicode case using NFC normalization plus casefold; invalid names answer 422 and duplicates answer 409.
  This is a coordinator call, not an owner decision.
  ASCII-only case matching allowed duplicate album names in other scripts; NFC normalization plus casefold treats equivalent spellings and case variants as one name.
  - pytest: `apps/api/tests/test_albums.py::test_album_names_are_trimmed_validated_and_unique_per_principal`
  - pytest: `apps/api/tests/test_albums.py::test_round_one_database_gains_case_insensitive_album_names`
  - pytest: `apps/api/tests/test_albums.py::test_unicode_album_names_are_unique_per_principal`
- Migration keeps every album and item, renaming later Unicode name collisions by created_at then id with the first available suffix (2), (3), and so on, truncating the base to keep names within 64 characters. It is atomic and idempotent, and fresh and upgraded databases have the same schema.
  This is a coordinator call, not an owner decision.
  A migration must not delete or refuse an existing album.
  - pytest: `apps/api/tests/test_albums.py::test_unicode_album_migration_preserves_data_and_schema`
  - pytest: `apps/api/tests/test_albums.py::test_unicode_album_migration_rolls_back_on_failure`
- PUT is idempotent and preserves the original added_at.
  This is a coordinator call, not an owner decision.
  PUT is idempotent because tagging is a set operation.
  - pytest: `apps/api/tests/test_albums.py::test_put_is_idempotent`
- Albums share the jobs SQLite database, upgrade it in place and survive restart.
  This is a coordinator call, not an owner decision.
  The tables share the jobs database so a job delete can remove items and the record in one transaction; creating missing tables preserves existing installations.
  - pytest: `apps/api/tests/test_albums.py::test_albums_upgrade_existing_database_and_survive_restart`
  - pytest: `apps/api/tests/test_albums.py::test_pre_album_database_upgrades_keeps_job_and_supports_tagging_and_delete`
- Album items list newest added first.
  This is a coordinator call, not an owner decision.
  Newest-first items show the latest tagging work first.
  - pytest: `apps/api/tests/test_albums.py::test_album_and_item_ordering`
- `GET /albums/{album_id}/items` takes the same optional gallery filters as `GET /jobs`, with
  the same meanings, and keeps its unpaged newest-added order. The owner asked
  「還要做圖庫搜尋(或過濾)」 and, asked where the search applies, answered 「當前檢視內 (Recommended)」.
  An album view searches only that album's images whose jobs are not trashed.
  Searching narrows the album the user is looking at, so a search inside an album never shows
  images from outside it, and filing from that view keeps working on the same items in the
  same newest-added order.
  - pytest: `apps/api/tests/test_gallery_filters.py::test_album_items_search_only_the_album`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_filtered_album_items_keep_newest_added_order`
  - pytest: `apps/api/tests/test_albums.py::test_album_and_item_ordering`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_invalid_filter_values_answer_422_validation_error`
- An image is filed when it is a member of at least one of its owner's albums; the unfiled
  job list, which answers the owner's 「我還要能瀏覽未被加入相簿的孤兒圖片的功能，不然歸檔困難」,
  shows the rest. A membership row in another principal's album never files an image.
  Albums are per principal, so only the owner's own filing can empty their unfiled list.
  - pytest: `apps/api/tests/test_gallery_filters.py::test_unfiled_counts_only_the_callers_albums_and_jobs`
  - pytest: `apps/api/tests/test_gallery_filters.py::test_filing_an_image_takes_it_out_of_the_next_unfiled_list`
- The owner asked 「我還要能瀏覽未被加入相簿的孤兒圖片的功能，不然歸檔困難」. The gallery's row of views offers “Unfiled” 「未加入相簿」 as its last tab. It lists the job list with `unfiled=true`, a tile for each image in a job's `unfiled_indexes` and none for its other images, in the job list's order, 24 jobs a page with Load more, which keeps asking for `unfiled=true`. Its tiles select by image, and its selection bar offers Add to album for the selected images and Move N jobs to trash for their whole jobs, which takes every tile of those jobs, while Undo brings back only the images that were unfiled; the viewer opened from it steps through the unfiled images and names its trash action Move job to trash. An image added to an album from the bar or from the viewer's album chips leaves the grid at once, without a reload, and a job with no image left leaves the list; the open viewer keeps its entries until it closes. An image taken out of its last album from the viewer comes back to the grid at once, in its job's place: a job that had left the list returns before the job that followed it when it left, so the api's order holds even where creation times tie, since the api breaks those ties by an order the client does not see; while one still in another album stays out. When filing empties the loaded list while more pages remain, the view loads the first page again, which then lists the next unfiled images, saying “Loading jobs…” meanwhile, also in the render before the reload starts, and “Every image is in an album.” only when nothing is left to load. A reload that fails shows its error and is not tried again by itself; Refresh tries again, once per press. The gallery search applies to it like any view. Unfiled is a view beside Trash and never combined with it: choosing either leaves the other, and its request never carries `trashed`, which the api refuses with `unfiled`.
  The view answers the owner; its place as the last tab, filing that removes images at once, unfiling that puts them back, reloading an emptied list and the viewer keeping its entries are coordinator calls.
  Filing is the view's purpose, so an image already filed must go without waiting for a reload, or the user would file it again, and one unfiled again must come back, or it would look filed; taking it out of an open viewer would move the user away from the image they are looking at. Saying every image is filed while unfiled ones wait on the next page would end the filing early, and retrying a failed reload by itself sent about 100 requests in 3 s against a failing api while the error never showed. Trash is not where filing happens.
  - vitest: `apps/web/src/components/GallerySearch.test.tsx > Gallery search > Unfiled shows only the images in no album, and filing one from the selection bar takes it out without a reload`
  - vitest: `apps/web/src/components/GallerySearch.test.tsx > Gallery search > in Unfiled the viewer moves within the unfiled images, and filing from the viewer takes the image out of the grid`
  - vitest: `apps/web/src/components/GallerySearch.test.tsx > Gallery search > in Unfiled a job moved to Trash takes all its tiles, and Undo brings back only its unfiled images`
  - vitest: `apps/web/src/components/GallerySearch.test.tsx > Gallery search after review > in Unfiled, taking an image out of its last album in the viewer puts it back in the grid`
  - vitest: `apps/web/src/components/GallerySearch.test.tsx > Gallery search after review > Unfiled Load more keeps asking for unfiled images`
  - vitest: `apps/web/src/components/GallerySearch.test.tsx > Gallery search after review > in Unfiled, a job unfiled again returns to its own place even when creation times tie`
  - vitest: `apps/web/src/components/GallerySearch.test.tsx > Gallery search after review > filing every loaded Unfiled image loads the next unfiled images, and filing the last one says every image is filed`
  - vitest: `apps/web/src/components/GallerySearch.test.tsx > Gallery search after review > a reload of the remaining Unfiled pages that fails shows its error and is not tried again by itself`
  - vitest: `apps/web/src/components/GallerySearch.test.tsx > Gallery search after review > while the reload of the remaining Unfiled pages is in flight it says Loading jobs…, not that every image is filed`
  - vitest: `apps/web/src/components/GallerySearch.test.tsx > Gallery search > the search stays when switching between All jobs, an album, Unfiled and Trash, and Unfiled is never asked of Trash`
  - vitest: `apps/web/src/components/GallerySearch.test.tsx > Gallery search > an empty filtered view says nothing matches and Clear filters searches again, in All jobs, Unfiled and an album`
- `GET /albums` takes `sort=created|name|updated`. `created`, the default, lists albums oldest
  first, as before; `name` lists them by the stored name key ascending; `updated` lists them by
  `updated_at` newest first, ties by created_at then id. Any other value answers 422.
  This is a coordinator call, not an owner decision.
  The default keeps existing clients and the recorded oldest-first order unchanged; a stable
  album order preserves collection positions. The same key that makes names unique per user
  orders them, so the name order agrees with how names compare. Breaking `updated` ties by
  created_at then id gives a total order, which keeps paging and repeated loads stable.
  - pytest: `apps/api/tests/test_albums.py::test_album_and_item_ordering`
  - pytest: `apps/api/tests/test_albums.py::test_album_list_sorts_by_creation_name_or_latest_membership_change`
- The owner answered 「加入或移除圖片 (Recommended)」 and then 「加一個欄位記錄 (Recommended)」:
  an album is recently updated when an image is added to or removed from it, recorded in a
  column of its own, and renaming it does not count.
  - pytest: `apps/api/tests/test_albums.py::test_album_list_sorts_by_creation_name_or_latest_membership_change`
- Each album carries `updated_at`: the later of its `items_changed_at` and the latest
  `added_at` of its memberships, or its `created_at` when it has neither. `items_changed_at` is
  set to the current time whenever an image joins the album or leaves it, whether removed from
  that album alone or by deleting or purging its job. Adding an image already in the album,
  trashing or restoring a job, and renaming the album leave it unchanged. The column starts
  null and is not backfilled.
  This is a coordinator call, not an owner decision.
  The migration plan adds the column without a backfill, so an album untouched since the
  upgrade has no recorded change time, and the latest time an image was added is the best
  recency it has; an album with no images falls back to its creation time because nothing
  else dates it. Taking the later of the two also dates images added while the database was
  rolled back to version 2, which adds images without recording a change time.
  - pytest: `apps/api/tests/test_albums.py::test_album_list_sorts_by_creation_name_or_latest_membership_change`
  - pytest: `apps/api/tests/test_albums.py::test_albums_unchanged_since_the_upgrade_derive_updated_at`
  - pytest: `apps/api/tests/test_albums.py::test_updated_at_is_the_later_of_change_time_and_latest_addition`
  - pytest: `apps/api/tests/test_job_store.py::test_upgrade_from_version_2_backs_up_preserves_rows_and_adds_album_columns`
- Each album carries `cover`, `{job_id, image_index, url, thumbnail_url, width, height}` or null.
  The cover is the chosen item while it is still a member whose job is not trashed; otherwise
  the newest-added item whose job is not trashed; otherwise null. A trashed chosen cover falls
  back and returns when the job is restored.
  This is a coordinator call, not an owner decision.
  An album always shows an image when it has one, without the user choosing.
  - pytest: `apps/api/tests/test_albums.py::test_album_cover_is_newest_item_until_one_is_chosen`
  - pytest: `apps/api/tests/test_albums.py::test_trashed_cover_falls_back_and_returns_on_restore`
  - pytest: `apps/api/tests/test_job_store.py::test_upgrade_from_version_2_backs_up_preserves_rows_and_adds_album_columns`
- `PUT /albums/{album_id}/cover` with `{job_id, image_index}` chooses the cover and
  `DELETE /albums/{album_id}/cover` returns it to automatic; both answer the album. The chosen
  item must be a member of that album, or the PUT answers 404 with `album_cover_not_member`.
  Removing the chosen item from the album, or deleting its job, clears the chosen cover.
  This is a coordinator call, not an owner decision.
  The user picks the image that represents an album. Clearing the choice when its image leaves
  the album stops a removed image from returning as the cover when it is added again.
  Answering the album lets the client show the resulting cover without another request.
  - pytest: `apps/api/tests/test_albums.py::test_album_cover_is_newest_item_until_one_is_chosen`
  - pytest: `apps/api/tests/test_albums.py::test_set_cover_requires_a_visible_item_of_the_album`
  - pytest: `apps/api/tests/test_albums.py::test_removing_or_deleting_the_cover_item_clears_the_chosen_cover`
- An item whose job is trashed cannot be chosen as the cover; the PUT answers 404 with
  `album_cover_not_member`.
  This is a coordinator call, not an owner decision.
  Album item lists hide trashed jobs, so the user cannot see what they would be choosing.
  - pytest: `apps/api/tests/test_albums.py::test_set_cover_requires_a_visible_item_of_the_album`
- The cover body's `image_index` is from 0 to 2**31−1; any other value answers 422.
  This is a coordinator call, not an owner decision.
  An index too large for SQLite to store must be refused as invalid input rather than fail
  the request with a server error.
  - pytest: `apps/api/tests/test_albums.py::test_cover_image_index_is_bounded`
- Every start on a database at or below this code's schema version clears a chosen cover whose
  album no longer has that membership; a chosen cover whose membership remains but whose job
  is trashed is kept. A start on a database from a newer build clears nothing.
  This is a coordinator call, not an owner decision.
  A build from before covers removes memberships without clearing the choice, so after a
  rollback and return the removed image would otherwise become the cover again when re-added.
  The api starts on a newer build's database without changing it, so that build's data stays
  as it wrote it.
  - pytest: `apps/api/tests/test_albums.py::test_start_clears_covers_whose_membership_is_gone`
  - pytest: `apps/api/tests/test_job_store.py::test_start_on_newer_database_keeps_stored_covers`
- Each album item carries its image's `width` and `height`, null when the size is unknown.
  The sizes let the web client lay out album images by their real proportions, as it can for
  a job's images.
  - pytest: `apps/api/tests/test_images.py::test_ingestion_records_image_sizes_and_responses_carry_them`
- Tagging checks the album and job and inserts the item within one SQLite write transaction.
  This is a coordinator call, not an owner decision.
  A PUT racing with job deletion must never recreate a membership for a missing job.
  - pytest: `apps/api/tests/test_albums.py::test_job_delete_during_tagging_cannot_leave_dangling_item`
  - pytest: `apps/api/tests/test_albums.py::test_tagging_during_job_delete_cannot_leave_dangling_item`

- Images the api files to a job's target albums when it succeeds are ordinary memberships: they count in the albums' item counts, leave the job out of Unfiled, and can be removed like any other, after which the api does not add them again. This is the api side of a card bound to an album, and the gallery's per-album auto-add switch stays client-side and not persisted, as the owner decided.
  This is a coordinator call, not an owner decision.
  Filing by the api must behave as the user's own tagging does, or an album would show one kind of image the user could not take out again.
  - pytest: `apps/api/tests/test_albums.py::test_a_succeeded_job_is_filed_to_every_album_once_with_no_browser`

- Albums remain flat folders with image counts and image-level memberships, answering the owner’s 「web ui是否應該重新設計？queue的位置還有album管理，是否應該做得像目錄操作一般」 and adopting 「照建議繼續」. There is no nesting or drag and drop; the Albums tab lists the albums as cards, apart from the views. Album images can be selected independently, and the selection bar can remove their memberships without removing jobs from All jobs or move each whole job to Trash. A per-album switch can add all images from newly succeeded jobs to the viewed album; it is off by default, resets when leaving, and is not persisted. This supersedes the earlier owner choice 「Job gallery only (Recommended)」 for album views.
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > the tabs name the views, with Trash in the menu, and the Albums page lists a card for each album with its cover, name and count; a card opens the album, whose breadcrumb leads back, and All jobs restores the jobs`
  - vitest: `apps/web/src/components/GalleryBatch.test.tsx > Gallery batch > album selection is per image and offers non-destructive removal plus whole-job trash`
  - vitest: `apps/web/src/components/GalleryBatch.test.tsx > Gallery batch > plain clicks toggle another tile when selection is active outside Select mode in jobs and albums`
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > auto-add sends every image once, shows them in the album without reading its items, and refreshes the album list once`
- The owner asked 「UI是否應該改版 圖片生成不作為首頁 而是其中一個按鈕 首頁為收藏的磚塊頁，讓使用者更有歸屬感 相簿的UI有混亂風險，優化一下相簿選擇的UI」 and answered 「相簿卡片頁 (Recommended)」 for the album UI, whose preview showed the views as tabs with a ⋯ menu beside them holding 垃圾桶 (Trash). The gallery's views are one row of tabs at its top, Favorites, All jobs, Albums and Unfiled, in that order, with Trash in that menu, which is part of the owner's answer, and views and albums stay fully separate: the list that mixed All jobs, Unfiled, Favorites and Trash with the user's own albums is gone. The Albums tab lists every album as a card with its cover, its name and its image count, “3 images” / 「3 張圖片」, and New album is the first card, so the cards after it never push it out of reach. A card opens its album, and an open album shows “Albums › name” above its grid, whose Albums goes back to the cards, with that album's own menu of Rename and Delete album beside it. The Albums tab is the current one while an album is open, and deleting the open album returns to the cards. The cards follow the order `GET /albums` gives, oldest first, as recorded below; the cover is the album's `cover`, asked for as a thumbnail, with a placeholder where it is null; a card's menu holds Rename and Delete album, and no action chooses a cover, since the web client has no request for it. This replaces the earlier owner decisions on the album column, the album row and the list of views, which stay below and in the web intent as history: 「維持左側欄 (Recommended)」 (the album column), 「照建議」 (the phone's album row with an edge fade) and 「垃圾桶要最末頁才點得到 操作體驗不好」 (Trash among the views), whose aim, Trash reached without scrolling to the gallery's end, the sticky row of tabs keeps with Trash in its menu. The generate panel's place was not this decision's to change; the owner's later 「側邊滑出，可釘住 (Recommended)」 answer replaced the column on the left with a sheet and a pinned panel on the right, and the owner's answer after that made it one panel on the right (see the web intent).
  The menu's name, “More views”, and its place beside the tabs, the tab names, the row being navigation with `aria-current` rather than a tab list, the cards' order, content and menu, the breadcrumb, the open album's menu, deleting it returning to the cards and the album list's load failure showing on the Albums page are coordinator calls, not owner decisions.
  A list of views and albums together made the user pick between what they look at and what they made, and a column of albums grew with every album; a card shows what an album holds, its cover and count, before it is opened. A tab list needs a panel for each tab, while the views share one grid and each is a place, so the row is navigation whose current place is announced by `aria-current`. Cards after New album would push it down with every album, and the cover choice has no web request to stand on, so no card offers it.
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > the tabs name the views, with Trash in the menu, and the Albums page lists a card for each album with its cover, name and count; a card opens the album, whose breadcrumb leads back, and All jobs restores the jobs`
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > lists thirty albums as cards after New album in the api's order, a long name whole in its title and in its menu's name`
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > rename refreshes counts and delete requires confirmation and preserves failures`
  - vitest: `apps/web/src/components/smallScreens.test.ts > small screens > lays the album cards out two to a row below 48em and as many as fit, at least 11rem each, from it`
- Obsolete: “Album navigation lists each album with its image count in a sidebar beside the gallery grid, and All jobs restores the job gallery.” Counts made collections identifiable while placing their controls next to the content they organize, and All jobs preserved access to untagged generations; this was a coordinator call, not an owner decision. The sidebar is gone with the cards decision above: the Albums tab lists each album as a card with its count, apart from the views, and All jobs is a tab that restores the job gallery.
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > the tabs name the views, with Trash in the menu, and the Albums page lists a card for each album with its cover, name and count; a card opens the album, whose breadcrumb leads back, and All jobs restores the jobs`
- Trash is a view of jobs like All jobs, Unfiled and Favorites, not an album, and sits in a menu beside the tabs, “More views” / 「其他檢視」, whose one item is “Trash (3)” / 「垃圾桶（3）」, with its count. The item has `aria-current` while Trash shows, no tab is current then, and the menu's button is drawn as the current one. Trash shows a way back above its note, “Back to Favorites” / 「回到收藏」, naming the tab it was opened from, an album meaning Albums, which returns to that tab. A chosen tab is scrolled into view, to the nearest edge on each axis, since a phone's row of tabs can show only part of it.
  The owner asked 「垃圾桶要最末頁才點得到 操作體驗不好」, and Trash was placed among the views, after Favorites; the cards decision above replaces that list, and Trash moves into the menu. The menu, its name, the way back, the tab it names and scrolling a chosen tab into view are coordinator calls, not owner decisions.
  Four tabs already fill a phone's row, and Trash is used far less than they are; the menu keeps it one press from every view, in a row that sticks to the top of what scrolls the gallery, so it never moved with the grid as the old column's last entry did. The way back says where the user was, since no tab is current while Trash shows.
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > Trash is in the menu beside the tabs, shows its count, opens the Trash view, and its way back returns to the view it came from`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites > Trash sits in the menu beside the tabs, not among them, with its count, and choosing it opens the Trash view`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites > a tab chosen is brought wholly into view, as the phone's row of tabs can show only part of it`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery home > Trash's way back names the tab it came from, also an album's, whose Albums page it returns to`
- The phone's album row is gone, and with it the album row's edge fade: below 48em the tabs are a row of their own that scrolls sideways inside itself, with no album row for a fade to follow. The row's own padding of 0.25rem stays, for a focus ring that scrolling would clip, and a tab scrolled into view stops after that padding, not at the row's edge (`scroll-padding-inline`), so the last tab clears the fade and its ring is whole. The tab row itself fades, with a mask of 1.75rem, only at an edge where tabs are out of sight: the end while more tabs follow, the start once it has scrolled, and neither when the row fits. The mask is a drawing only, so a tap goes through it to the tab beneath, and the tab order is the same four tabs and then the menu. Below 48em each tab's padding is 10 px a side, so the empty run between two labels, two paddings and the 4 px gap, is 24 px, less than the fade's 28 px, and a label always lies under the fade wherever the row's edge falls; with the wider padding the edge could fall in the empty run and the fade drew nothing at 390 px in English. A tab that takes keyboard focus is scrolled wholly into the row, as a pressed one is, and with the last tab focused the row no longer fades at its end. That the tabs stand in one row, scroll inside it where they do not fit, keep the menu beside them whole in view and never scroll the page sideways, at 390×844 by touch and 1440×900, in English and Traditional Chinese, is measured only by the browser layout check (see the browser-check intent).
  This is a coordinator call, not an owner decision.
  The album row's fade, its 2.5rem mask, its following of the row's scroll and size and the tap through it answered the owner's 「照建議」, given to a UI review that found Trash cut to “T” at the row's edge at 390×844 in English, and it was removed because the row held four tabs and a menu and the albums had a page of their own. A later walkthrough of the same screen found that at 390 px in English the last tab, Unfiled, lay wholly out of sight behind the menu, with the row's scrollbar hidden and no sign that it scrolled, so the user could not tell that a tab was missing. The fade comes back for the tab row alone, and only where it has something to say; the row's own scrollbar stays hidden, since touch screens draw none. A review measured the fade over only empty padding at 390 px in English, which is why the padding is narrower there.
  - vitest: `apps/web/src/components/smallScreens.test.ts > small screens > scrolls the tabs sideways inside their own row, keeps the menu beside them, fades only the edge where tabs are out of sight, and has no album row or column left`
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > the row of tabs fades at the edge where tabs are out of sight, so a tab pushed out of a phone's row can be found`
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > a tab that takes keyboard focus is scrolled wholly into the row, as a pressed one is`
- New album is the first card of the Albums page, so the albums that follow, one just created included, never push it out of the page's view; the dialog it opens gives focus back to it when it is cancelled. A saved album's card is appended after the others, which can be far down the page, so once the reloaded list holds it the Albums page focuses the card's open button and scrolls it into view, clear of the views band; a failed reload drops that, shows the list's error, and a later refresh of the list lists the album without moving focus. The earlier reveal of New album by scrolling, which brought it back into view of the album column once the reloaded list held the new album, is obsolete: no column or row holds it, and no reveal waits to fire late.
  This is a coordinator call, not an owner decision.
  The new album's row was added above New album and pushed it out of the column's view, so keyboard focus sat on a button the user could not see; as the first card it cannot be pushed, and a reveal left waiting after a failed reload, which fired on a later refresh for another reason, no longer exists; the new card, appended off screen with thirty albums, had no focus or sight of its own until the page brought it in. That the page keeps where it was while the card is created is measured only by the browser layout check (see the browser-check intent).
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > New album is the first card, so a new album never pushes it out of reach, and its dialog gives focus back to it when cancelled, and a saved album's card takes it`
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > a failed reload after New album shows the list's error on the Albums page, and a later refresh lists the album without moving focus`
- Selecting an album renders its image items through the configured api base, independently of the recent jobs list.
  This is a coordinator call, not an owner decision.
  An album holds images and can include jobs older than the gallery's 100-job limit.
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > the tabs name the views, with Trash in the menu, and the Albums page lists a card for each album with its cover, name and count; a card opens the album, whose breadcrumb leads back, and All jobs restores the jobs`
- An album tile opens the image viewer, which fetches the job for its settings; a missing job shows a 404 error in the viewer.
  This is a coordinator call, not an owner decision.
  Album items carry image identity but not settings, and a deleted job must not leave an unexplained empty viewer.
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > album viewer fetches each job once per opening and shows a deleted job error`
- Creating an album validates 1–64 characters after trimming, shows the api's 409 or 422 message, retains the modal on failure and refreshes counts on success.
  This is a coordinator call, not an owner decision.
  Inline errors let the user correct a name without losing their entry.
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > create validates trimmed names and retains 409 and 422 errors before retry`
- Rename and delete refresh the album list, retain errors for retry, and delete requires confirmation titled “Delete album?” whose body says only “Images stay in the gallery.” (the owner dropped the repeated question from the body, 2026-12-10, 「相簿確認框內文改掉重複」) Deleting the album that is open returns to the Albums page. This dialog follows the app's confirm dialog: safe left focused, destructive right red (owner D2, 2026-12-08). Delete album is red, as it destroys the album.
  This is a coordinator call, not an owner decision.
  Confirmation explains that deleting a collection preserves the generated images.
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > rename refreshes counts and delete requires confirmation and preserves failures`
- Each album's options button opens a menu of Rename and Delete album that renders in a portal outside the album cards and stays inside the viewport; Enter on the button opens it, it takes focus as it opens, and Escape closes it with focus back on the button. A card's button lies over its cover's corner, a sibling of the card's own open button, never inside it, and the open album's header holds the same menu. When the Rename or Delete dialog that an item opens closes, focus goes back to that album's options button if it is still there. That the menu lies inside the viewport, the keyboard opening and closing, and that its items are reached at their centre, edges and corners, for the first album and for the last one, far down the cards, at 390×844 and 1440×900, is measured only by the browser layout check (see the browser-check intent).
  This is a coordinator call, not an owner decision.
  A scrolling box clips what lies outside it, as the phone's album row once did to a menu drawn inside it, so the menu is drawn in a portal; a card's own box could clip it as well. The menu's item is gone by the time its dialog closes, so without a hand-back focus fell to the page's body and a keyboard user lost their place.
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > album options open a menu outside the album cards, and Rename and Delete give focus back to the options button`
- Tab and Shift+Tab in the album options menu close it and move focus to the control after or before its options button among the album cards, as in the WAI-ARIA menu button pattern, instead of the menu keeping focus inside it. After Delete album succeeds, its options button is gone and focus moves to New album, the first card, which a delete of the open album also lands on, since it returns to the cards.
  This is a coordinator call, not an owner decision.
  A keyboard user keeps a defined place and is never trapped: Tab goes on from where the menu was opened, and a deleted album leaves focus on the page's first card rather than on the page's body.
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > Tab and Shift+Tab close the album menu and move to the next or previous control of the album cards`
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > after Delete album succeeds, focus moves to New album, the first card`
- The album options menu closes when a scroll of the page or of the album cards moves its options button, and on any resize of the window; its button then reports `aria-expanded="false"` and focus stays where it was, with no move back to the button. A scroll that has not moved the button by 2 px or more since the menu opened, such as one inside the menu or the late event of the scroll that brought the button into view before it was pressed, leaves the menu open. That a wheel scroll of the page, a further scroll of it and a resize from 390 to 430 px each close it at 390×844 without moving focus to the button or scrolling the page back, and that after a tap the menu stays open through scroll events that do not move the button and closes on a scroll of the page, are measured only by the browser layout check (see the browser-check intent).
  This is a coordinator call, not an owner decision.
  The menu is drawn in a portal, so once its button moves it is detached from it, and the button would go on announcing an open menu that is gone or misplaced. Giving focus back on such a close would scroll the page back to the button against the user's scroll. Chromium delivers a scroll event a frame after the scroll, so closing on every scroll event closed the menu as it opened when the button had just been scrolled into view. A tap opens the menu while the button is still pressed and Mantine's :active style shifts it down by 1 px, so with a 1 px limit any scroll event after a tap closed the menu; 2 px absorbs that shift while a scroll that moves the button further still closes it.
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > a scroll of the page or the album cards, or a resize, closes the album menu and leaves focus where it was`
- The image viewer shows the active image's existing album memberships and can add or remove a membership with the matching endpoint; album chips remain scoped to one image and successful changes refresh counts and the open album's items.
  This is a coordinator call, not an owner decision.
  Per-image controls expose the owner's tagging model without conflating images from the same job when the filmstrip selection changes.
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > viewer chips show the active image membership and album tiles preselect each image`
- An image's album chip is unavailable while the image's memberships load and while one of its changes is under way. It says so by `aria-disabled` and Mantine's disabled look, not the `disabled` attribute, and ignores a press meanwhile, so a chip that holds keyboard focus keeps it through the request.
  This is a coordinator call, not an owner decision.
  A browser drops focus from a control that becomes disabled, so a keyboard user who filed an image with Space found focus on the page body and the viewer's keys dead until Tab; Load more keeps its focus the same way. `aria-disabled` keeps the chip exposed as unavailable to assistive technology, as the disabled attribute did.
  - vitest: `apps/web/src/components/GalleryImageViewer.shortcuts.test.tsx > GalleryImageViewer shortcuts > filing from the chip A focused keeps focus on the chip through the request, marked unavailable, and ignores another press meanwhile`
- A failed membership change reverts locally and shows its error; a remove 404 instead drops the stale membership silently and refreshes counts.
  This is a coordinator call, not an owner decision.
  The selection should reflect stored tags and tolerate another client having already removed one.
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > membership failures revert add and remove while a stale remove 404 drops locally`
- Moving a job to Trash from the album viewer or the job grid refreshes album counts and the open album's items and notifies the generate panel through onJobDeleted.
  This is a coordinator call, not an owner decision.
  The gallery trash callback keeps trashed images out of albums while retaining their memberships.
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > moving jobs to Trash from the album viewer or the job grid refreshes counts and notifies the panel`

- A failure loading job memberships keeps the error visible and enables the image's chips so the user can still add and remove memberships.
  This is a coordinator call, not an owner decision.
  A failed initial lookup must not leave tagging disabled after the request finishes.
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > a membership load failure shows its error and leaves chips usable for add and remove`

- Album list load failures show "Albums unavailable: <api message>" with Retry above the cards of the Albums page and above the open album's grid, in the header with its breadcrumb, since an open album's name and menu come from that list; a successful retry restores them and clears the error while jobs remain usable. An open album that the list does not hold, while it loads or after it was deleted elsewhere, is named “…” and has no menu, never its id.
  This is a coordinator call, not an owner decision.
  A transient api failure must not leave albums unreachable until a page reload, and the failure showed only on the Albums page while an open album's breadcrumb fell back to the album's raw id.
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > album list failure shows the api message and retry restores navigation while jobs stay usable`
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > an album list that fails to load shows its error and Retry in an open album too, whose breadcrumb never shows an id for a name`
- Album item load failures show the api message and Retry in the album view, keeping the album selected; a successful retry shows items and still filters session-deleted job ids. List and item errors recover independently.
  This is a coordinator call, not an owner decision.
  A transient failure must not leave an album's images hidden until the page reloads.
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > album items failure keeps the album open and retry shows items without clearing the list error`
  - vitest: `apps/web/src/components/Albums.test.tsx > Albums > album item retry filters session deleted images from stale responses`

- Album errors carry `album_not_found`, `album_item_not_found`, `album_cover_not_member`,
  `album_name_conflict` or `invalid_album_name`; a missing job or image in an album request carries `job_not_found` or
  `image_not_found`. Each sits beside the unchanged detail.
  The web client will choose a message per locale by code while existing clients read `detail`.
  - pytest: `apps/api/tests/test_albums.py::test_album_domain_errors_map_to_http`
  - pytest: `apps/api/tests/test_error_raise_sites.py::test_each_raise_site_returns_its_registered_code`

- The owner answered 「y」 to 「以單張圖為單位的收藏標記；側欄的「收藏」是一個篩選檢視，不是一本相簿」:
  a favorite is a mark on one image, per principal, and Favorites is a filtered view of
  marked images rather than an album. A mark cannot collide with a user's own album named
  Favorites, needs no album that cannot be deleted, and one click toggles it.
  - pytest: `apps/api/tests/test_albums.py::test_favorite_put_and_delete_are_idempotent`
  - pytest: `apps/api/tests/test_albums.py::test_favorites_are_scoped_to_the_principal`
- `PUT /jobs/{job_id}/images/{image_index}/favorite` marks an image and `DELETE` on the same
  path unmarks it. Both are idempotent and answer 200 with `{job_id, image_index, favorite}`;
  marking again keeps the first favorited time, also after the image's job is trashed.
  This is a coordinator call, not an owner decision.
  One toggle per image is safe for the client to repeat, and a repeat must answer as the first
  call did even when the job was trashed in between.
  - pytest: `apps/api/tests/test_albums.py::test_favorite_put_and_delete_are_idempotent`
  - pytest: `apps/api/tests/test_albums.py::test_favorite_rejects_unknown_job_and_image_and_marking_a_trashed_job`
- Favorites are scoped to the principal: an unknown job or another principal's job answers
  404 `job_not_found` on both routes, and an image index at or past the job's image count
  answers 404 `image_not_found`. Each principal lists and sees only their own marks.
  This is a coordinator call, not an owner decision.
  The codes are the ones adding an image to an album already uses for the same requests, and
  another principal's job answers like an unknown one so ids reveal nothing.
  - pytest: `apps/api/tests/test_albums.py::test_favorites_are_scoped_to_the_principal`
  - pytest: `apps/api/tests/test_albums.py::test_favorite_rejects_unknown_job_and_image_and_marking_a_trashed_job`
  - pytest: `apps/api/tests/test_error_raise_sites.py::test_each_raise_site_returns_its_registered_code`
- The owner answered 「保留但先隱藏 (Recommended)」: a favorited image whose job is trashed keeps
  its favorite, which is hidden from Favorites while the job is trashed and back on restore.
  Purging or deleting the job removes it.
  Trash is reversible, so a restore brings back everything the job had, its favorites
  included, the same as its album memberships.
  - pytest: `apps/api/tests/test_albums.py::test_trashing_hides_favorites_and_restore_returns_them`
  - pytest: `apps/api/tests/test_albums.py::test_purging_or_deleting_a_job_removes_its_favorites`
- A trashed job's image that is not marked cannot be marked; the PUT answers 404
  `job_not_found`, as adding a trashed job's image to an album does. It can still be unmarked.
  This is a coordinator call, not an owner decision.
  Favorites of trashed jobs are hidden, so marking one would have no visible effect.
  - pytest: `apps/api/tests/test_albums.py::test_favorite_rejects_unknown_job_and_image_and_marking_a_trashed_job`
- Each image in job responses and each album item carries `favorite`, true when the requesting
  principal marked it, including for a trashed job's images read through the job routes.
  This is a coordinator call, not an owner decision.
  The client shows the mark without a second request.
  - pytest: `apps/api/tests/test_albums.py::test_job_images_and_album_items_carry_favorite`
  - pytest: `apps/api/tests/test_albums.py::test_trashing_hides_favorites_and_restore_returns_them`
- `GET /favorites` lists the caller's marked images whose job is not trashed, newest favorited
  first with ties ordered by job id and then image index, both descending, each in the album
  item shape with `favorite: true` and `favorited_at` in place of `added_at`. `limit`
  defaults to 100 and accepts 1–100. The cursor is a position, the last listed item's
  `before_favorited_at`, `before_job_id` and `before_image_index`, all three or none (422
  otherwise); the page holds the favorites after that position, whether or not that favorite
  is still marked or its job still listed, so a cursor never answers 404.
  `before_favorited_at` must be a time that Python's `datetime.fromisoformat` reads, with a
  UTC offset: ISO 8601 with `T` or a space between date and time, and an offset such as `Z`,
  `+00`, `+0000` or `+08:00`, but not a lowercase `z`. It is normalized to the stored UTC form,
  so any offset names the same instant; any other value answers 422 with `validation_error`
  and “before_favorited_at must be an ISO 8601 time with a UTC offset”.
  This is a coordinator call, not an owner decision.
  The Favorites view is a filter over images shown like an album. Album items have
  no paging, so it pages like the job list, by a limit and the last row seen. Unmarking is the
  main action in a Favorites view, so the next page must not depend on the last row still
  being there; a position does not. The tie-break uses the image's identity rather than
  rowid, which can change when a backup made with VACUUM INTO is restored, so the order is
  total and stable across ties at a page boundary. The stored times are compared as text, so
  a cursor time that was not normalized to the stored UTC form, or was no time at all,
  answered a wrong page instead of an error.
  - pytest: `apps/api/tests/test_albums.py::test_favorites_list_order_pagination_and_trash_exclusion`
  - pytest: `apps/api/tests/test_albums.py::test_favorites_cursor_survives_removing_its_anchor`
  - pytest: `apps/api/tests/test_albums.py::test_favorites_cursor_time_needs_an_offset_and_names_an_instant`
  - pytest: `apps/api/tests/test_error_raise_sites.py::test_each_raise_site_returns_its_registered_code`
- The favorite routes' `image_index` and the `before_image_index` cursor are from 0 to
  2**31−1; any other value answers 422.
  This is a coordinator call, not an owner decision.
  An index too large for SQLite to store must be refused as invalid input rather than fail
  the request with a server error, as for an album cover.
  - pytest: `apps/api/tests/test_albums.py::test_favorite_image_index_is_bounded`
- The owner answered 「y」 to 「以單張圖為單位的收藏標記；側欄的「收藏」是一個篩選檢視，不是一本相簿」. The
  gallery's first tab is “Favorites” 「收藏」, its home (see the web intent), with no count. It
  lists `GET /favorites` as image tiles, 24 a page, with Load more and loading at the end of the
  grid as the job lists have, paging by the position of the last image the api listed, in date
  sections by the local day each image was marked (`favorited_at`); empty, it says “No favorites
  yet.” 「還沒有收藏的圖片。」 and how to mark an image, above the recent images the web intent describes. Its tiles select by image. A tile's
  More actions offers Remove from favorites, Add to album… for that image, and Move job to
  trash; the selection bar offers Remove from favorites, Add to album and Move N jobs to trash,
  its Remove from favorites unavailable while a change of a selected image is under way.
  Removing from favorites, from a tile or the bar, takes the tiles out at once, focus following
  the rule after a tile's action, and shows the Undo toast, “1 image removed from favorites”
  「已取消收藏 1 張圖片」; removals made while it shows are added to it, as moves to the trash are
  (see the web intent), “2 images removed from favorites” 「已取消收藏 2 張圖片」, and its Undo
  marks them all again, puts their tiles back in their places and
  gives focus to the first, a second press while those marks are on their way doing nothing; an
  unmark the api refuses puts its tile back and shows its error. A tile put back, by Undo or a
  refused unmark, goes to its place in the api's order, times compared to the microsecond. The
  viewer opened from Favorites steps through its loaded images, names its trash action Move job
  to trash, and keeps its entries when the image shown is unmarked, whose tile leaves the grid
  behind it and comes back if it is marked again. An image marked while Favorites is open that
  it did not list, as another image of the shown job in the viewer's filmstrip, gets its tile first,
  as the newest favorite, placed there rather than by a time, and a later page that lists it adds
  no second tile; the next load lists it at the api's own time. A job moved to the trash takes its images out
  of Favorites, Undo brings them back, and a job restored from Trash shows its favorites on the
  next load. Opening Favorites and Refresh load its first page in place of the pages loaded; a
  settled generation does not reload it.
  The view answers the owner; its place, no count, paging by the listed position, the entries of
  the menu and the bar, Undo and its single run, the viewer keeping its entries, a new mark's tile
  at the top and not reloading on a settled generation are coordinator calls. Of the toast the
  owner said 「將東西移到垃圾桶的通知toast很會遮擋相簿畫面 使用者連續操作篩選圖片的時候體驗不好 重新評估所有toast機制」;
  adding removals to the toast shown is a coordinator call.
  Favorites is a view like Unfiled, not an album, so it is a tab beside the other views, apart from
  the albums the user made. The api reports no count, and a count of the loaded pages would read as the total.
  Unmarking is the main action there, so the next page must not depend on the unmarked image
  still being listed, and a tile left behind would look still marked; Undo is how the gallery's
  other removals are taken back. Taking an image out of an open viewer would move the user away
  from the image they are looking at, as in Unfiled. A new job has no favorites, so reloading on
  every settled generation would only throw away the pages the user has loaded. An image marked
  there is the newest favorite, which the next page, older than the cursor, would never bring, so
  without its tile the mark could not be seen until a reload. The PUT answers no time, and the
  browser's clock, in milliseconds and possibly behind the api's, could date the new tile below an
  older mark. A bar button that ignored the press while a selected image was still changing read
  as broken, as the tile's entry did. The api times carry microseconds,
  and comparing them to the millisecond reordered two marks of one millisecond by job id. A second
  Undo while the first was sending its marks sent some of them again. A new toast for each
  removal replaced the one before, so in a quick run only the last removal could be marked again. An
  image taken out, marked again elsewhere and taken out again while the toast showed was held twice,
  and Undo sent two marks for it; each image is held once.
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites > Favorites is the first tab, with no count, and lists the marked images of jobs not in the trash by the day they were marked`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites > Load more and the end of the grid page by the position of the last item listed, also after that item is unmarked`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites > Remove from favorites takes the tile out at once, gives focus to the next tile, and Undo marks it again in its place with focus on it`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites > an unmark the api refuses puts the tile back in its place and shows the error`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites > the selection bar in Favorites offers Remove from favorites, Add to album and Move to trash, and its Undo marks every image again`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites > a job moved to the trash takes its images out of Favorites, Undo brings them back, and a restore from Trash shows them on the next load`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites > the viewer opened from Favorites steps through its images, names its trash action Move job to trash, and unmarking there keeps its entries`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites > an empty Favorites says so and how to mark an image`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites after review > an image marked from the viewer while Favorites is open gets its tile at the top, and a later page that lists it adds no second tile`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites after the second review > the selection bar's Remove from favorites is unavailable while a selected image's change is under way, and sends nothing`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites after the second review > a mark made in Favorites puts its tile first, even when an existing mark's time is later than the browser's clock`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites after review > Refresh lists only the first page again, in place of the pages loaded, and a settled generation does not reload Favorites`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites after review > a second press of Undo while the marks are on their way sends nothing more`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites in quick succession > removals from Favorites while the toast shows add to it, and its Undo marks every image again in its place`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites in quick succession > a move to the trash and a removal from Favorites share one toast, whose Undo brings the job back and marks the image again`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites in quick succession > an image taken out of Favorites, marked again and taken out again while the toast shows is held once, and its Undo marks it once`
  - vitest: `apps/web/src/components/useGalleryFavorites.test.tsx > favorites order > compares the api's microsecond times in full, so two marks within one millisecond keep the api's order`
  - vitest: `apps/web/src/components/useGalleryFavorites.test.tsx > favorites order > reads the same instant in any offset or form, and breaks a true tie by job id and then image index, both descending`
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites in Traditional Chinese > name the entry, the heart, the menus, the picker, the bar and the toast in Traditional Chinese, each name starting with its visible text`
- The owner answered 「保留但先隱藏 (Recommended)」, and the gallery follows the api: a trashed
  job's marked image can be unmarked in Trash, from the tile's More actions, the Favorites…
  picker, which then lists only its marked images, or the viewer's heart, while an unmarked one
  offers no way to mark it, neither entry nor heart nor F.
  Leaving the add out rather than disabling it is a coordinator call.
  The api refuses that mark with 404 `job_not_found`, so a control for it could only fail, and
  an entry that can never apply only lengthens a small menu.
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites > a trashed job's image can be unmarked but not marked: Trash offers only Remove from favorites, and the viewer only the pressed heart`

## Judgment
- Album services raise domain errors, which the app maps to 404 and 409.
  Invalid names sent through the real routes are rejected by request validation with
  FastAPI’s list-shaped 422 body.
  This is a coordinator call, not an owner decision.
  Domain failures must remain usable without depending on an HTTP framework.
  - pytest: `apps/api/tests/test_albums.py::test_album_service_raises_domain_errors`
  - pytest: `apps/api/tests/test_albums.py::test_album_domain_errors_map_to_http`
  - pytest: `apps/api/tests/test_albums.py::test_invalid_album_name_real_routes_return_validation_list`
- Every `/albums` route, the job membership route and the favorite routes depend on
  `require_principal`.
  This is a coordinator call, not an owner decision.
  The basis is 「依照開放設計原則與可擴充性來看」: authentication can be replaced without changing routes.
  - pytest: `apps/api/tests/test_albums.py::test_every_album_route_requires_principal`

## Unobserved
- Only `SqliteJobStore` purges album items on job delete; another job-store implementation
  would have to do the same.
  Direction: other: deliberate limit.
  - pytest: `apps/api/tests/test_albums.py::test_job_delete_purges_every_album`
- An image removed while the database was rolled back to version 2 is not dated. After
  returning to version 3 the album's `updated_at` may stay where it was, or fall back to an
  earlier addition when the album has no change time or the removed image was its latest
  addition; it never moves forward for that removal.
  This is a coordinator call, not an owner decision.
  Version 2 removes the membership row without recording a change time, so nothing is left
  to date the removal by.
  Direction: other: deliberate limit.
  - pytest: `apps/api/tests/test_albums.py::test_updated_at_is_the_later_of_change_time_and_latest_addition`
- A chosen cover whose image is removed and then added again while the database is rolled
  back to version 2 stays the chosen cover after returning to version 3.
  This is a coordinator call, not an owner decision.
  The startup cleanup sees only memberships that are gone, and by then the membership exists
  again.
  Direction: other: deliberate limit.
  - pytest: `apps/api/tests/test_albums.py::test_start_clears_covers_whose_membership_is_gone`
- A job tile in All jobs and Trash shows a heart beside its id when any of its images is a favorite, as an image tile does, and its open button's name ends “, favorite”. Removing an image from favorites outside the Favorites view's own actions, from a tile's Remove from favorites, from the Favorites… picker or from the viewer's heart, offers the same Undo toast as Favorites does, “1 image removed from favorites”, whose Undo marks the image again; adding a favorite offers none.
  This is a coordinator call, not an owner decision.
  The mark is per image and the views disagreed: a marked image drew a heart on an image tile and none on its job tile, and Favorites gave Undo for the removal where All jobs gave none, so the same action was safe in one view and not in another. The toast already merges removals, so a run of them shares one Undo.
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites > a job tile in All jobs shows the heart of a favorite image, and removing it from favorites there or in the viewer offers Undo, as Favorites does`
- Undo after removing an image from Favorites marks it again with `PUT`, and the api dates a mark
  made after an unmark anew: the tile is back in its place for the session, but the next load of
  Favorites lists the image as marked at the time of the Undo, at the top, under that day.
  This is a coordinator call, not an owner decision.
  Keeping the first time would need the api to keep or take it on a new mark, which the
  favorites routes do not offer; the web client does not change the api's contract.
  Direction: other: deliberate limit.
  - vitest: `apps/web/src/components/GalleryFavorites.test.tsx > Gallery favorites > Remove from favorites takes the tile out at once, gives focus to the next tile, and Undo marks it again in its place with focus on it`
  - pytest: `apps/api/tests/test_albums.py::test_favorite_put_and_delete_are_idempotent`
