# Tag Groups Web UI
format: 1
subject: apps/web/src/components/tags/TagGroupSelector.tsx
subject: apps/web/src/components/tags/TagGroupButtons.tsx
subject: apps/web/src/components/tags/TagGroupCategoriesModal.tsx
subject: apps/web/src/components/tags/promptPackEntries.ts
subject: apps/web/src/components/tags/promptPackEntries.test.ts
subject: apps/web/src/components/tags/loadPromptEntries.ts
subject: apps/web/src/components/tags/PromptPackSelector.test.tsx
subject: apps/web/src/components/tags/TagGroupCategoryMenu.tsx
subject: apps/web/src/components/tags/TagGroupFilters.tsx
subject: apps/web/src/components/tags/TagGroupMoveDialog.tsx
subject: apps/web/src/components/tags/tagGroupCategories.ts
subject: apps/web/src/components/tags/tagGroupCategories.test.ts
subject: apps/web/src/components/tags/TagGroupSelector.v2.test.tsx
subject: apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx
subject: apps/web/src/components/tags/usePickOneSettings.ts
subject: apps/web/src/test-setup.ts
subject: apps/web/src/components/GeneratePanel.tsx
subject: apps/web/src/components/generate/TagsDrawer.tsx
subject: apps/web/src/components/generate/useReuseRestore.ts
subject: apps/web/src/components/generate/useCreateSubmit.ts
subject: apps/web/src/components/generate/useReuseRestore.test.ts
subject: apps/web/src/components/generate/tagFallback.ts
subject: apps/web/src/components/generate/composePrompt.ts
subject: apps/web/src/components/generate/reuseHelpers.ts
subject: apps/web/src/components/generate/CharacterSlot.tsx
subject: apps/web/src/components/generate/CharacterSlotsRow.tsx
subject: apps/web/src/components/generate/StyleNegativeSection.tsx
subject: apps/web/src/components/GeneratePanel.test.tsx
subject: apps/web/src/api/client.ts
subject: README.md

## Commitments

- Tag groups are chosen as several toggles and applied when the job is submitted, not injected into the prompt fields, following the owner’s 「改成多選並直接在送出時套用，而不是注入field」. Selecting or clearing a group never edits the prompt or negative prompt text; the selection survives a submission.
  This is a coordinator call, not an owner decision.
  Keeping selected groups in panel state lets users review and adjust them after submitting a job.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > selected tag groups are merged into the submitted prompts without editing the fields`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > deselected tag groups add nothing to the submitted prompts`

- Reusing structured settings checks the current tag groups. An edited group, one that still exists with the same kind but another name or other tags, is selected with its current definition and shown with recorded and current tags in a dismissible notice. A shared group that no longer exists is not selected: its recorded tags are added back as plain tags to the restored Style tags or Negative tags, by the kind it was recorded with, after the recorded plain tags and in recorded order, and its notice line says which list they went to and lists the tags it added (“• {group} (deleted; its recorded tags were added back as plain tags to Style tags: {tags})”, “… to Negative tags: …” / 「• {group}（已刪除；已將記錄的標籤以一般標籤加回風格標籤：{tags}）」, 「…以一般標籤加回負面標籤…」). The added tags are ordinary chips the user can remove. Where a character's groups go is stated in the character web intent.
  The owner asked 「從圖片重套設定是否應該有fallback，如果沒有當初的group是否應該用prompt」; asked what to do when a recorded group has been deleted, the owner answered 「加回成一般標籤 (Recommended)」, and asked which version to use when a group still exists but was edited, the owner answered 「維持用目前版本 (Recommended)」.
  The recorded tags are the ones the image was made with, so adding them back keeps the next generation closest to the original, and as plain tags they stay visible and editable where a skipped group would silently drop them. They go into the plain fields because those are where the form holds plain tags, where the user sees and removes them, and what a job records as `style_tags` and `negative_tags`, so a later reuse keeps them; the form has no field at a deleted group's place in the prompt. The plain fields compose before every selected group, and a repeated tag keeps the copy already there with its casing, so with only the groups deleted the composed prompts carry the same tags as the original job's within the api's limits, since a tag left out by a limit is not carried, and they are the original's in the same order and text when no surviving group of the same kind came after a deleted one. An edited group is one the user changed on purpose, so its current definition is used and the notice shows what differs.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > adds the recorded tags of deleted style and negative groups to the plain tags of their kind, after the recorded ones and without repeats`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > composes the original job's prompts again when the groups it used were deleted before the reuse`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > restores structured fields and reports edited, deleted, and unchecked groups`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > reports same-count tag replacements and tag reordering during reuse`
  - vitest: `apps/web/src/components/GeneratePanelLocale.test.tsx > create form notices and errors in Traditional Chinese > the reuse notices are translated and keep recorded names and tags as recorded`

- In the same reuse check, an unchanged group is selected again. A deleted pack module is added back as a deleted database group is. A shared group that now has the other kind is not selected; its recorded tags are added back as plain tags of its recorded kind, and its line says it is now of the other kind (“• {group} (now {current}, a {kind} group, so it was not selected; its recorded tags were added back as plain tags to Style tags: {tags})” / 「• {group}（現在是 {current}，屬於{kind}標籤組，所以未選取；已將記錄的標籤以一般標籤加回風格標籤：{tags}）」). A tag the list already holds, regardless of case, is not added again and the line names it (“already there: {tags}” / 「原本已有：{tags}」); when no tag was added the line leaves out the part that says tags were added back. A tag that is blank after trimming counts for nothing, in the line's recorded tags as in the fallback, so a group whose tags were all blank gets the plain deleted line. The tags are added to what the lists hold when the check finishes, including chips the user added while it ran, and the limits and the line follow what was actually added. A tag that the api would refuse is left out and the line says why: one longer than 128 characters (“left out, longer than 128 characters: {tags}” / 「超過 128 個字元，未加入：{tags}」) and one that would take the list past 128 tags (“left out, the list would exceed 128 tags: {tags}” / 「清單會超過 128 個標籤，未加入：{tags}」); the parts of a line are joined with “; ” / 「；」. When the prompt packs fail to load or report errors, a recorded pack module that is not among the loaded ones is not selected and nothing is added for it; it is named as unchecked, in the changed-groups notice as “• {group} (could not be checked; recorded tags: {tags})” / 「• {group}（無法確認；記錄的標籤：{tags}）」, or, when nothing else changed, in the unchecked notice with the recorded groups. Database groups that loaded, and pack modules that did, are checked as usual. If groups cannot be loaded, the notice names the recorded groups, none is selected and no tag is added. A later reuse discards the result of an earlier one's check that is still pending. Each notice message keeps its group entries on separate rendered lines. Reuse from a job without settings keeps the legacy behavior and clears both tag lists and group selection. Generate waits, with its reason shown, until that check has finished.
  This is a coordinator call, not an owner decision.
  A pack module's snapshot records its tags exactly as a group's does, so the owner's fallback applies to it. A group of the other kind cannot be selected as recorded: selected, its tags would move into the opposite prompt, and skipped they would be lost as a deleted group's are, so it falls back the same way. A pack module missing while the packs could not be read may still exist, and adding its tags would apply it twice once the packs load and it is selected again, so, like groups that cannot be loaded, it is only named for the user to check; a database group that did load is known to be deleted. The api rejects with 422 a job whose `style_tags` or `negative_tags` hold more than 128 tags or a tag longer than 128 characters, while a pack tag may be up to 256 characters, so an added tag that would not fit is left out and named instead of making the next submit fail. Listing only the tags added, with those already there, keeps the line true when tags were skipped as repeats. The additions apply on top of the lists, so a superseded reuse must not add to the next one. The fields stay editable while the check runs, so a plan made from the recorded lists would either overwrite what the user typed or report tags that never reached the field. Separate lines keep each group readable in a long notice, the legacy behavior keeps jobs recorded before settings existed reusable as they were, and a job submitted before the definitions are known would leave out the groups it is about to restore, and the later restore would show them as selected for a job that never carried them.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > does not select a shared group that has become the other kind and adds its recorded tags to the plain tags of its recorded kind`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > reuses a present pack module and reports edited and deleted pack modules`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > keeps the pack warning for a drawer opened after a reuse already loaded the groups`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > names recorded pack modules as unchecked when the packs report errors, and still adds back a deleted database group`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > leaves out fallback tags that the api would refuse and says which and why`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > ignores the group check of an earlier reuse that a later one replaced`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > adds fallback tags against the Style chips the user added while the check ran, up to the limit`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > adds the recorded tags of deleted style and negative groups to the plain tags of their kind, after the recorded ones and without repeats`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > restores structured fields and reports edited, deleted, and unchecked groups`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > holds the submit while a reused job's tag groups are loading, then submits the restored slot groups`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > clears an earlier group notice on structured reuse with no groups`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > clears an earlier group notice on legacy reuse`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > reusing a job's settings clears the tag group selection`
  - vitest: `apps/web/src/components/GeneratePanelLocale.test.tsx > create form notices and errors in Traditional Chinese > a group given back as plain tags names the list and the tags already there or left out`
  - vitest: `apps/web/src/components/GeneratePanelLocale.test.tsx > create form notices and errors in Traditional Chinese > empty row summaries and the reports for cards and groups that could not be checked are translated`

- While the lazy tag-group selector is loading, the Tags drawer shows the status “Loading tag groups…” / 「正在載入標籤組…」. It names the list being loaded, rather than reusing the gallery's “Loading jobs…” status. This is a coordinator call, not an owner decision.
  A separate label tells a screen reader user which content is waiting for its module to arrive.
  - vitest: `apps/web/src/components/GeneratePanel.lazyLoading.test.tsx > GeneratePanel tag-group loading > gives the pending selector its own label in both catalogs`

- Each tag group button is a toggle with a pressed state, any number of style and negative groups can be selected at once, and the selected count with a clear action stays visible while the list is collapsed. Selected ids that no longer match a group are not counted, in the form's counts as well once the groups are loaded. In GeneratePanel, group selection lives in the Tags drawer, titled Tag groups, and its selected count remains in the helper row while closed.
  This is a coordinator call, not an owner decision.
  With nothing written into the fields, the selection is the only place the user can see which groups will be applied, so it has to stay visible and reversible.
  - vitest: `apps/web/src/components/tags/TagGroupSelector.test.tsx > TagGroupSelector > selects several groups as toggles and clears the whole selection`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.test.tsx > TagGroupSelector > keeps the selected count visible while the list is collapsed and ignores unknown ids`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > leaves the palette out of the Tags drawer, which holds only tag groups and prompt-pack modules`
  - vitest: `apps/web/src/components/tags/targetSelection.test.ts > tag group selection by target > counts only ids that match a loaded group when the known ids are given`

- The tags of the selected groups are merged into the submitted text after the typed text and the preset tags and before the content-level tags, skipping tokens already present case-insensitively, including repeats between groups. A bracketed group such as `(red hair, long hair:1.2)` is one token, so a tag inside it does not count as present and the group is not split.
  This is a coordinator call, not an owner decision.
  Clean token merging prevents redundant repeated tags in the prompt and negative prompt when several overlapping groups are selected. Splitting inside brackets judged a tag inside a weighted group as present and broke the group apart, which the owner reported for composition as 「去重機制沒有檢查括號」.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > selected tag groups are merged into the submitted prompts without editing the fields`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > merges a selected group's tags after a typed bracketed group that holds them, which stays whole`

- Style and Negative groups use separate tabs; every group button shows its category text and uses that category's theme color, with a check mark and pressed state for selection.
  This is a coordinator call, not an owner decision.
  Kind tabs separate prompt destinations while category names and colors keep each group's purpose visible in the list.
  - vitest: `apps/web/src/components/tags/TagGroupSelector.test.tsx > TagGroupSelector > renders positive style groups and negative groups with category badges`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > shows kind tabs and counts, keeps restored selections across tabs, and clears both kinds`

- The owner asked whether Scene, Outfit and Pose categories, separate Style and Negative tabs, category colors and a filter were feasible for tag groups: 「tag group有一些非常駐的抽換內容，比如場景、服裝、姿勢，如果要好用的話類型應該也要有這些可以選，然後tag group本身style和negative應該要用tab分，這藥就可以用類型分色，然後加上filter，評估是否可行」.
  - vitest: `apps/web/src/components/tags/tagGroupCategories.test.ts > tag group categories > uses one normalized identity rule and resolves standard and in-use names`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > shows kind tabs and counts, keeps restored selections across tabs, and clears both kinds`

- The owner asked whether this could be implemented without changing the database: 「不改資料庫能實現嗎」.
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > creates normalized categories, blocks overlong input, and PATCHes only category from the menu`

- The owner asked whether users could change categories from the UI: 「改的話是否使用者自己可以從UI改」.
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > creates normalized categories, blocks overlong input, and PATCHes only category from the menu`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > previews a merge, moves sequentially after a failure, refetches, retries, and keeps the target switch`

- The owner accepted the recommendation and asked to proceed: 「照建議執行」.
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > previews a merge, moves sequentially after a failure, refetches, retries, and keeps the target switch`

- Style and Negative have separate tabs with per-kind group counts and selected counts. The text filter persists between tabs, category choices are kept separately by kind, a category choice that no group in the tab uses any more is ignored, and results require both the text match and any selected category match.
  This is a coordinator call, not an owner decision.
  Separate tabs make each prompt destination clear, and combining the active filters narrows results predictably.
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > shows kind tabs and counts, keeps restored selections across tabs, and clears both kinds`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > filters by name and tag with category AND logic, keeps option counts stable, and clears filters`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > drops a category filter once no group in the tab uses that category`

- Category identity trims whitespace, normalizes Unicode to NFC and compares lowercase keys for suggestions, filters, colors, pick-one settings and bulk moves. Standard labels resolve to their stored values, in-use custom categories resolve to their existing spelling, and new values are limited to 32 Unicode codepoints.
  This is a coordinator call, not an owner decision.
  A shared identity rule prevents case, spacing and composed-character variants from creating duplicate categories.
  - vitest: `apps/web/src/components/tags/tagGroupCategories.test.ts > tag group categories > uses one normalized identity rule and resolves standard and in-use names`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > creates normalized categories, blocks overlong input, and PATCHes only category from the menu`

- Clicking a database group or a pack entry with `pick: null` applies the category-wide pick-one setting only among database groups and null-pick entries of the same kind and category. Clicking a pack entry with `pick: "one"` removes selected entries from the same pack, group and kind; `pick: "many"` keeps every selection. A pack entry with an explicit pick rule neither evicts nor is evicted by the category-wide rule. Deselecting removes only that entry, and restoring recorded ids does not evict selections. These rules act on the list the selector is given, so with characters selected the shared prompt and each slot are separate lists and every one of them holds its own pick-one choice.
  This is a coordinator call, not an owner decision.
  Separate pack rules preserve their declared group behavior while category settings continue to govern database and unruled entries.
  - vitest: `apps/web/src/components/tags/promptPackEntries.test.ts > prompt pack entry mapping and selection > pick one evicts only selected entries from the same pack group and polarity`
  - vitest: `apps/web/src/components/tags/promptPackEntries.test.ts > prompt pack entry mapping and selection > many never evicts and explicit pack rules stay outside the category rule`
  - vitest: `apps/web/src/components/tags/promptPackEntries.test.ts > prompt pack entry mapping and selection > a stackable entry keeps the other selected entries of its own group`
  - vitest: `apps/web/src/components/tags/promptPackEntries.test.ts > prompt pack entry mapping and selection > the category-wide rule never reaches across polarity`
  - vitest: `apps/web/src/components/tags/promptPackEntries.test.ts > prompt pack entry mapping and selection > keeps database and null-pick entries together under the category-wide rule`
  - vitest: `apps/web/src/components/tags/promptPackEntries.test.ts > prompt pack entry mapping and selection > restores ids without applying click rules and deselects only the requested entry`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > keeps a separate Style group selection for Shared and each slot, one outfit per target, and shares negatives`

- The selector combines database groups and pack modules for selection, submission snapshots and reuse. It shows grouped entries under collapsible headings with counts and pack rule text and shows every selected entry, in category order, with its group and a deselect action. The text filter matches names, labels, tags, groups, group labels, descriptions and pack titles; active filters show and open only matching groups. Pack buttons show a text marker, the readable label before the heading when a pack provides one, and a tooltip with the heading and the pack title; keep the category and pack badges at their full width beside a long name, and their categories determine the same colors used for database groups. A pack request failure or response errors produce a dismissible warning while database groups remain available; a successful empty module response leaves database groups visible without a warning.
  This is a coordinator call, not an owner decision.
  Keeping both sources in one selector lets reuse and submission resolve the same entry ids while preserving database management boundaries.
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > shows pack markers, tooltip titles, category colors, counts, rule badges, collapse state, and selected entries`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > shows the effective category rule for a pack group with no explicit rule`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > matches group, description, and pack title, and opens only matching filtered groups`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > filters by category and keeps only matching groups open`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > shows a dismissible warning when the module request fails and keeps database entries visible`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > shows the first module errors and the total count while retaining database groups`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > names three module errors and counts one more in the singular`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > adds no count of further errors when all of them are named`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > shows no rule badge on a database group and names an ungrouped entry in the selected line`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > keeps the category and pack badges at full width beside a long name`
  - vitest: `apps/web/src/components/tags/promptPackEntries.test.ts > prompt pack entry mapping and selection > keys a group by source, pack, polarity and name`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > keeps database groups visible when a successful module response is empty`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > submits a pack entry snapshot with its long name and tag unchanged`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > reuses a present pack module and reports edited and deleted pack modules`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > keeps the pack warning for a drawer opened after a reuse already loaded the groups`

- Entries are organized by category, and a tree of category, group and entries is the presentation: 「同時你應該依照類別整理排序」 and 「同時評估是否該以樹狀呈現」.
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > orders categories by assembly order and puts ungrouped entries ahead of groups inside a category`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > collapses and expands a category, all categories at once, and lets a filter reopen them`
- Each Style or Negative panel lists one section per category in the order anatomy, action, effect, pose, outfit, modifier, scene, composition, lighting, expression, somatic, art style, quality, general, then any other category alphabetically; the category filter lists its options in the same order. Inside a section, entries without a group come first, then the group cards. A category heading is a disclosure button showing the category, its entry count and its selected count; every category starts open, "Collapse all" and "Expand all" change them together, and an active filter keeps the matching categories open. The tree uses disclosure buttons and a thin left rule rather than the tree widget role, so touch use and keyboard focus stay ordinary. Cards of the same group name in different categories keep separate open state.
  This is a coordinator call, not an owner decision.
  The order follows the sequence in which a prompt is assembled, and plain disclosure keeps the list short at phone width with several hundred entries.
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > orders categories by assembly order and puts ungrouped entries ahead of groups inside a category`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > collapses and expands a category, all categories at once, and lets a filter reopen them`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > lists the selected entries in category order`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > keeps the open state of a group name apart in each category`
  - vitest: `apps/web/src/components/tags/promptPackEntries.test.ts > prompt pack entry mapping and selection > organizes entries into categories in assembly order, unknown ones last and alphabetical`
  - vitest: `apps/web/src/components/tags/promptPackEntries.test.ts > prompt pack entry mapping and selection > keeps ungrouped entries and groups inside their own category section`
  - vitest: `apps/web/src/components/tags/tagGroupCategories.test.ts > tag group categories > ranks categories in assembly order by value or label, with unknown ones last and alphabetical`
  - vitest: `apps/web/src/components/tags/tagGroupCategories.test.ts > tag group categories > lists the category filter options in assembly order`
  - vitest: `apps/web/src/components/tags/tagGroupCategories.test.ts > tag group categories > capitalises the first letter of a category heading and leaves other scripts alone`
- Readable titles inferred from the prompt content: 「你能依據提示詞的內容反推標題語意以增加標題可讀性嗎？」 and 「重點是標題太多隱喻，不是格式問題」.
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > shows the readable label first, keeps the heading in the tooltip, and filters by both`
- When a pack provides a label or a group label the selector shows it in place of the heading on buttons, group headings and the selected line, with the heading in the tooltip, and the filter matches both; without a label the heading is shown. Submitted snapshots keep the heading as the name.
  This is a coordinator call, not an owner decision.
  The headings stay the stored and submitted name so recorded jobs and reuse notices do not depend on a later label edit.
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > shows the readable label first, keeps the heading in the tooltip, and filters by both`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > shows the heading itself when a pack entry has no label`
  - vitest: `apps/web/src/components/tags/promptPackEntries.test.ts > prompt pack entry mapping and selection > keeps the heading and the readable label apart and shows the label first`
  - vitest: `apps/web/src/components/tags/promptPackEntries.test.ts > prompt pack entry mapping and selection > filters by the heading, the label, the group heading and the group label`
- A description, from a database group or a pack module, states what an entry is for and its known limitations: 「這樣注入的模組也能說明已知限制」. It appears as text under the entry's button, in the entry's tooltip and, once the entry is selected, under the Selected list; a database group's description is edited in the management form and shown in its management row. It is not part of a submitted snapshot, and editing it does not mark a group as edited on reuse.
  This is a coordinator call, not an owner decision.
  A tooltip does not open on touch, and choosing a pick-one entry can already evict another, so a limitation or conflict has to be readable before the tap; only described entries add a line, and groups stay collapsed until opened.
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > shows a description beside an unselected entry so it can be read before choosing`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > shows a pack module description in its tooltip and under the Selected list`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > saves, shows, filters and clears a database group description, and refuses an overlong one`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > keeps a group description out of the snapshot and does not report it as an edit on reuse`

- Database group create and edit forms save the Group field, offer existing database group names, and show the group in management. Pack entries do not appear in management. Duplicate-name errors explain that names are unique per kind regardless of group. In category settings, explicit pack rules are described as independent of the category switch.
  This is a coordinator call, not an owner decision.
  The Group field organizes editable database entries while pack entries remain read-only.
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > creates and edits database groups with the Group field and omits pack entries from management`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > sends a 128-character group and refuses a longer one`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > explains that duplicate names are unique per kind regardless of group`
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > explains that explicit pack rules override the category setting`

- Pick-one settings store only user overrides as version 1 in this browser, default Scene, Outfit and Pose to on, and treat other categories as off. Missing or unavailable storage does not prevent the page session from using changes, and storage events reload settings from another tab.
  This is a coordinator call, not an owner decision.
  Browser-local settings keep category behavior personal without adding server state.
  - vitest: `apps/web/src/components/tags/tagGroupCategories.test.ts > tag group categories > loads defaults and overrides safely and saves only deviations`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > uses pick-one only for clicks, persists switch changes, tolerates storage failure, and reloads storage events`

- Web tests use an in-memory localStorage stub that is cleared before each test.
  This is a coordinator call, not an owner decision.
  Isolating browser preferences keeps test runs independent and avoids reading or writing a real browser profile.
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > uses pick-one only for clicks, persists switch changes, tolerates storage failure, and reloads storage events`

- A group can change category from its management menu through one PATCH containing only the category field; the group stays selected when its category changes.
  This is a coordinator call, not an owner decision.
  The existing group update endpoint already supports changing the stored category field.
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > creates normalized categories, blocks overlong input, and PATCHes only category from the menu`

- Bulk category moves patch groups sequentially, continue after individual failures, refetch at the end of each attempt, report the moved count and failed names, and allow retrying only failed groups. Empty custom source categories drop their pick-one override while the target setting remains in effect. The Move category dialog follows the app's confirm dialog: safe left focused, the confirm on the right in the primary colour, as it does not destroy anything (owner D2, 2026-12-08).
  This is a coordinator call, not an owner decision.
  Partial progress stays visible and retryable without overwriting the target category's behavior.
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > previews a merge, moves sequentially after a failure, refetches, retries, and keeps the target switch`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > blocks a move into the same category`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > blocks a move into the same category`

- Standard categories use their assigned Mantine theme colors; custom categories use a stable FNV-1a color choice from the approved theme palette. Red and gray are excluded for custom categories, and color is accompanied by category text and selected-state cues.
  This is a coordinator call, not an owner decision.
  Stable theme colors provide a quick category cue while text and a check mark keep the state understandable without color alone.
  - vitest: `apps/web/src/components/tags/tagGroupCategories.test.ts > tag group categories > assigns stable theme colors and excludes red and gray for custom categories`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > shows kind tabs and counts, keeps restored selections across tabs, and clears both kinds`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > colours group buttons by their category`

- Categories are stored through the existing category field only; this web code does not change the API, database, or generated API descriptions.
  This is a coordinator call, not an owner decision.
  Using the existing field keeps this change within the current tag group contract.
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector v2 > creates normalized categories, blocks overlong input, and PATCHes only category from the menu`

- Tag groups selector provides collapsible expansion to keep generation panel compact and uncluttered.
  This is a coordinator call, not an owner decision.
  Collapsible sections preserve screen real estate on mobile and desktop viewports while keeping tag groups easily accessible.
  - vitest: `apps/web/src/components/tags/TagGroupSelector.test.tsx > TagGroupSelector > toggles collapse and expand of tag groups list`

- Tag groups management modal supports CRUD creation, editing, and deletion with confirmation and actionable error formatting, and reports the current groups to the generate panel after each change so that an edited group applies its new tags and a deleted group applies nothing. The delete confirmation follows the app's confirm dialog: safe left focused, destructive right red (owner D2, 2026-12-08).
  This is a coordinator call, not an owner decision.
  In-app tag management allows users to create custom style shortcuts, update tag bundles, and securely delete presets after explicit confirmation.
  - vitest: `apps/web/src/components/tags/TagGroupSelector.test.tsx > TagGroupSelector > manages tag groups: creates, edits, and deletes with confirmation`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.test.tsx > TagGroupSelector > formats error messages via tagGroupError`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.test.tsx > TagGroupSelector > manages tag groups: creates, edits, and deletes with confirmation`

- The tag group selector (its header and counts, the Style and Negative tabs, the category headings, the group headings with their entry counts, the pick one and stackable badges, the Selected list with its Ungrouped fallback, the description line, the filter, the category filter, Clear filters, Collapse all and Expand all, the empty states, each entry's tooltip and the pack badge, and the search with its label, its options' kind badges and its lines for no match and for more matches), the management modal, the categories modal, the Change category menu, the move dialog and the delete confirmation take every built-in string from the en and zh-Hant catalogs. The nine standard categories are shown by their name in the active language (畫風, 光影, 構圖, 畫質, 人體結構, 一般, 場景, 服裝, 姿勢) wherever the value comes from, a database group, a pack module or the form's default, and stored by their value as before; the form's category field shows that name too. Any other category, typed by a user or supplied by a pack, is shown as stored. Group names, group headings and labels, descriptions, tags and pack titles are shown as the user or the pack gave them, and “Saved as” shows the value that is stored. English names one group in the singular in the move dialog (“Move 1 group”).
  The owner approved a plan that translates the screens one by one, with the characters, the palette and the tags after Models and System, and answered 「y」 to never translating user data such as tag group names and tags or the prompt-pack entries supplied by files.
  Built-in labels follow the language, while what the user or a pack supplies is data, and the tags a group sends do not change with the language. A standard value means the same category whoever stored it, so it reads the same everywhere.
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > the move dialog in English > names a single group in the singular`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > tag groups in Traditional Chinese > translates the selector, its tabs, headings, rules and selected list and keeps names and tags as supplied`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > tag groups in Traditional Chinese > says how to create the first group of each kind`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > tag groups in Traditional Chinese > names the search, each option's kind and category, and the lines for no match and for more matches`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > tag groups in Traditional Chinese > translates group management, saves a translated category name as its stored value, and shows a duplicate name by its code with the note`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > tag groups in Traditional Chinese > translates the categories dialog and the move dialog, and moves to a category picked by its translated name`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > composes the same prompt from palette traits, tag groups and a pack entry in English and in Traditional Chinese`

- A custom category spelled like a standard category's name in the active language is shown with a mark, 「場景（自訂）」 / “{name} (custom)”, wherever categories are named: the section headings, the group badges, the category filter, the Change category menu, the categories dialog, the category field and the move dialog's suggestions. Every category in use is shown with a name no other category has: a custom category keeps its own stored name, and a marked name that is already another category's name is numbered, so beside a category stored as 「場景（自訂）」 the custom 「場景」 reads 「場景（自訂 2）」. Stored values are unchanged.
  The category field and the move dialog resolve what is typed or picked first by the names categories are shown with, so 「場景」 saves `scene` and 「場景（自訂）」 saves the custom 「場景」; then by a standard category's value or English name; then by a category already in use, matched exactly; then by a standard category's name in either language, so 「場景」 saves `scene` as “Scene” does. While the field shows the edited group's stored category, by its shown name, the form saves that stored value unchanged. A category already stored is recognised only by its value or its English name, so a custom category spelled like a translated name stays separate from the standard one.
  This is a coordinator call, not an owner decision.
  Two entries with the same name would be told apart only by colour, and one of them could be picked only by typing its stored value, or by its name only to land in the other; the name the user typed is kept, because the marked one is the client's own. Editing a group's tags must not move it to another category, and a category in use must stay reachable for new groups and moves.
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > tag groups in Traditional Chinese > translates group management, saves a translated category name as its stored value, and shows a duplicate name by its code with the note`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > tag groups in Traditional Chinese > translates the categories dialog and the move dialog, and moves to a category picked by its translated name`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a custom category spelled like a translated standard name, in zh-Hant > keeps the stored category when only a group's tags are edited`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a custom category spelled like a translated standard name, in zh-Hant > keeps a standard category when a group in it is edited, whatever the custom one is called`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a custom category spelled like a translated standard name, in zh-Hant > creates a group in the existing custom category when its name is typed`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a custom category spelled like a translated standard name, in zh-Hant > saves the standard category when its own name is typed`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a custom category spelled like a translated standard name, in zh-Hant > moves groups into the existing custom category when its name is typed`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a custom category spelled like a translated standard name, in zh-Hant > moves groups into the standard category when its own name is typed`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a custom category spelled like a translated standard name, in zh-Hant > names the custom category apart from the standard one in the headings, the menu and the categories dialog`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a custom category spelled like a translated standard name, in en > keeps the stored category when only a group's tags are edited`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a custom category spelled like a translated standard name, in en > keeps a standard category when a group in it is edited, whatever the custom one is called`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a custom category spelled like a translated standard name, in en > creates a group in the existing custom category when its name is typed`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a custom category spelled like a translated standard name, in en > saves the standard category when its own name is typed`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a custom category spelled like a translated standard name, in en > moves groups into the existing custom category when its name is typed`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a custom category spelled like a translated standard name, in en > moves groups into the standard category when its own name is typed`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a custom category spelled like a translated standard name, in en > names the custom category apart from the standard one in the headings, the menu and the categories dialog`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a category stored as a marked name beside the custom one it marks, in zh-Hant > names the standard, the custom and the literal category apart in the headings, badges, menu and categories dialog`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a category stored as a marked name beside the custom one it marks, in zh-Hant > creates a group in each of them by the name it is shown with`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a category stored as a marked name beside the custom one it marks, in zh-Hant > moves groups into the literal category by its own name`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a category stored as a marked name beside the custom one it marks, in en > names the standard, the custom and the literal category apart in the headings, badges, menu and categories dialog`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a category stored as a marked name beside the custom one it marks, in en > creates a group in each of them by the name it is shown with`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > a category stored as a marked name beside the custom one it marks, in en > moves groups into the literal category by its own name`

- The selector's errors and the prompt-pack warning are kept as notices and formatted when they render, so a language switch changes them on screen. An API error is shown by its code as the web intent's item on API error codes states, and each pack error's path and message are shown as given; a duplicate-name error, which the client knows by its code `tag_group_name_conflict` rather than by the words of the API's text, gains the translated note that names are unique per kind regardless of group, after the translated conflict that names the kind (“a style tag group with this name already exists; names are unique per kind regardless of group.” / 「已有同名的「風格」標籤組；同一種類的名稱不可重複，與群組無關。」); a tag group error without text shows “Tag group request failed.” / 「標籤組操作失敗。」, a module request that the api answered with an error without text shows “Request failed.” / 「操作失敗。」, and one that never reached the api, where fetch rejects with a TypeError, shows “Unable to reach the API.” / 「無法連線到 api 服務。」 instead of the browser's own English text. The count of further pack errors uses the plural forms, so English reads “1 more error” in both warnings.
  This is a coordinator call, not an owner decision.
  A message formatted once would stay in the old language after a switch; the client builds the message of an API error that has no text, so it is not the API's words, and an answered request did reach the api. The code stays the same when the API's English is reworded or the message is translated, while a match on English words would silently drop the note.
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > tag groups in Traditional Chinese > a prompt-pack warning on screen follows a language switch and keeps the pack errors as given`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > tag groups in Traditional Chinese > names a failed pack request with the API error by its code or its words, or a translated fallback when it has none`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > tag groups in Traditional Chinese > translates group management, saves a translated category name as its stored value, and shows a duplicate name by its code with the note`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.test.tsx > TagGroupSelector > formats error messages via tagGroupError`

- An entry in the Selected list shows “{group}: {name}” and an x icon and is named “{group}: {name}, deselect” / 「{group}：{name}，取消選取」; it was named “Deselect {heading}” beside the visible text “{group}: {name} ×”.
  This is a coordinator call, not an owner decision.
  On the translated screens an accessible name that differs from the visible text starts with the visible text, so a speech-input user can say what they see.
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > tag groups in Traditional Chinese > translates the selector, its tabs, headings, rules and selected list and keeps names and tags as supplied`

- The owner asked 「我想改變tag group form形式 能用一個combobox直接透過key或語言label選取」 and, asked where it goes, answered 「樹上方加 combobox (Recommended)」; then asked 「導入combobox的話，反向是否不要拆成tab更好」 and, asked how the Style and Negative tabs should be handled, answered 「搜尋不分頁、樹保留分頁 (Recommended)」. So one combobox sits above the tabs and finds an entry of either kind by its key or its readable label, and choosing it adds it to the selection, while the tree below keeps its tabs, its filter and its rules unchanged.
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector search by key or label > sits above the tabs with its own label, lists nothing for an empty query and leaves the tree filter alone`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector search by key or label > offers both kinds with their kind, category, key and group, and choosing a negative one keeps the Style tab`
  - vitest: `apps/web/src/components/tags/promptPackEntries.test.ts > prompt entry search > finds an entry by its key, its label, its heading without a label, its group label and a database group's name, but not by a tag`

- Each selector, the shared prompt's and each character slot's, has one search above its Style and Negative tabs, named “Find by key or label” / 「依 key 或名稱搜尋」. It matches, ignoring case and comparing NFC forms of the trimmed query, a pack entry's key (its id after `pack:<pack>:`), the shown label (the label, or the heading when there is none), the heading, and the group label or group; a database group has no key and is found by its name. Tags are not matched. The coordinator reads the owner's 「語言label」 as the readable label a pack supplies beside its heading, as the label item above describes: it is pack data and does not change with the interface language. An exact match on the key, label or heading ranks first, then a prefix match, then a substring match, then a match on the group alone; ties go Style before Negative, then in the tree's category order, then by shown name with numbers compared by value, so “Look 27” comes before “Look 231”. An empty query lists nothing and does not open: an arrow key, a click or focus leaves the search collapsed, `aria-expanded` false. At most 50 options are listed, and when more match the dropdown says so (“Showing 50 of 213. Type more to narrow.” / 「共 213 個符合，只顯示前 50 個；輸入更多文字以縮小範圍。」); with none it says “No tag groups match.” / 「沒有符合的標籤組。」. An option shows its kind as a badge with the catalog's Style / 風格 and Negative / 負面, the category badge with the tree's names and colours, custom marks and their numbers included, and the shown label; under it, muted, the heading when the entry has a label that differs from it, the key in monospace for a pack entry, and the group label or group when there is one. Its `title` holds the shown label, that heading, the key and the group label, each on its own line; the badges are not in it. Long text wraps inside the option. A selected option has a check mark and `aria-selected`, and the list is `aria-multiselectable`; a selected option is not otherwise marked, so it draws no arrow key to itself. Choosing an option toggles it as a click in the tree does, through the same pick-one rules, so a second entry of a pick-one pack group evicts the first and a selected option is deselected; it leaves the active tab as it is, clears the query and keeps focus in the search. Whenever the list opens with a query, after typing, a click, focus or an arrow key, including after Escape closed it, and whenever its options change, the best match is marked; arrow keys move the mark, Enter chooses the marked option, Escape closes the list, a key pressed while an input method is composing, as when typing Chinese, is left to the input method, and the input's `aria-activedescendant` names the marked option while the list is open and is absent otherwise. The search's query is its own: it neither sets nor follows the tree's filter. Traditional Chinese keeps `key`, the owner's own word, beside the catalog's 名稱, and each option's key line shows the code-like key itself, so the word names what the user sees there.
  This is a coordinator call, not an owner decision.
  The owner asked for key or label, and the tree's filter already finds entries by tag, so leaving tags out keeps the list to the entries the user named. Ranking exact before prefix before substring puts the entry the user typed first among the 1,200 the live packs hold, a match on the group alone is the loosest, and the kind and category tie-breaks follow the tree's own order, with numbered names in the order a reader counts them. Fifty options keep the dropdown quick to render and to scan on a phone, and the line tells the user to type more rather than letting them think the list is complete. A query can match the heading of an entry shown by its label, as a Traditional Chinese user typing 特寫 finds “Close-up”, so the heading is shown to say why the option is there. Going through the pick-one rules means the search can never build a selection the tree could not, keeping the tab avoids moving the tree under the user, and clearing the query with focus kept lets several entries be added in a row. A kind badge on each option replaces the tabs the search does not have. A screen reader hears the option that Enter will choose only if the active descendant names it, so the mark and the name move together; an empty search that reported itself expanded would show nothing and take an extra Escape before the drawer closes.
  - vitest: `apps/web/src/components/tags/promptPackEntries.test.ts > prompt entry search > finds an entry by its key, its label, its heading without a label, its group label and a database group's name, but not by a tag`
  - vitest: `apps/web/src/components/tags/promptPackEntries.test.ts > prompt entry search > ranks an exact match before a prefix and a prefix before a substring, then Style before Negative, category order and name`
  - vitest: `apps/web/src/components/tags/promptPackEntries.test.ts > prompt entry search > returns at most the limit and the number found`
  - vitest: `apps/web/src/components/tags/promptPackEntries.test.ts > prompt entry search > orders names that differ by a number by its value`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector search by key or label > does not open or report itself expanded for an arrow key while the query is empty`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector search by key or label > shows the heading a query matched beside a label that differs from it, and puts it in the title`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector search by key or label > names the option Enter chooses as the active descendant, after typing and after an arrow key and more typing`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector search by key or label > marks the best match again when the list reopens after Escape, by click or by an arrow key, not a selected entry`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector search by key or label > ignores Enter, the arrow keys and Escape while an input method is composing`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector search by key or label > sits above the tabs with its own label, lists nothing for an empty query and leaves the tree filter alone`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector search by key or label > offers both kinds with their kind, category, key and group, and choosing a negative one keeps the Style tab`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector search by key or label > finds a database group by its name and shows no key for it`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector search by key or label > chooses through the pick-one rule, so a second entry of a pick-one pack group evicts the first`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector search by key or label > marks a selected option and choosing it again deselects it`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector search by key or label > moves with the arrow keys, chooses with Enter, then clears the query and keeps focus for the next one`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.v2.test.tsx > TagGroupSelector search by key or label > lists at most 50 options and says how many it found`
  - vitest: `apps/web/src/components/tags/TagGroupSelectorLocale.test.tsx > tag groups in Traditional Chinese > names the search, each option's kind and category, and the lines for no match and for more matches`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > finds and chooses a group by name into the target shown, keeping Shared and each slot apart`
- A failed load of the tag groups shows its message in an alert above the selector with a “Retry” / 「重試」 button beside it, so the user asks again without closing and reopening the selector; Retry loads the groups again and the alert goes with a successful load. A failed rename, move or category change shows its message in the same place without Retry, because loading again would not repeat it. The management modal keeps its own error alert.
  This is a coordinator call, not an owner decision.
  A load that failed left the user no way to ask again but to close the selector and open it again, and an error with no role was not announced. The status block that shows it is the one the intent for shared conventions in the web client names.
  - vitest: `apps/web/src/components/tags/TagGroupSelector.test.tsx > TagGroupSelector > says a failed load of the groups in an alert with Retry, and loads them when Retry is pressed`

## Unobserved

- A headless Chromium run on stubbed API answers (a script outside the repository, run on 2026-10-27) served a prompt-module answer of 172 modules in 43 groups, produced by the loader from a pack collection with 68-character names and 189-character tags, beside five database groups, and opened the groups panel at 1440 and 390 pixels wide. With all 45 headings open at once (177 entry buttons) the page and the panel had no horizontal overflow and no entry button was wider than the panel; there was no console error. Entry and heading buttons were 22 pixels high at 1440 and 36 at 390 (up to 52 where a long name wrapped). Pick one replaced the earlier selection of the same pack group, a stackable group kept both, a database Scene group did not evict a pack entry with an explicit rule, the text filter opened only the matching group, and a 68-character name with a 189-character tag reached the submitted job unchanged. At 390 pixels the category and pack badges were cut to a few letters beside a 68-character name until they were kept from shrinking, after which both read in full. The application is dark only, so contrast was looked at in that scheme only. Real phones, other browsers, separate browser profiles, the deployed gateway and the live api remain unobserved, and jsdom does not measure rendered widths or colours.
  This is a coordinator call, not an owner decision.
  The browser run covers layout and input paths that DOM assertions do not measure, and the answer was served by a stub, not by the running stack.
  Direction: misses; repeat on a real phone against the deployed stack.
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > shows pack markers, tooltip titles, category colors, counts, rule badges, collapse state, and selected entries`

- A second headless Chromium run on stubbed API answers (a script outside the repository, run on 2026-10-27) served 218 prompt modules in 50 groups with 11 categories beside six database groups and opened the groups panel at 1440 and 390 pixels wide. The Style panel listed 12 category sections in the intended order, all open at the start; "Collapse all" left no entry button visible and "Expand all" reopened all 12; with every one of the 51 group headings open (222 entry buttons) the page and the panel had no horizontal overflow and no entry button was wider than the panel; an active filter kept the matching category open and removed the two bulk buttons; pick one replaced the earlier choice and the category heading showed its selected count; category headings were 26 pixels high at 1440 and 36 at 390; there was no console error. Screenshots of a copy of the data with placeholder titles and labels were looked at: the headings were readable, the group card text centred when it wrapped at 390 pixels. Real phones, other browsers and the running stack were not observed in this run.
  This is a coordinator call, not an owner decision.
  The run covers layout paths that DOM assertions do not measure, and the answers came from a stub.
  Direction: misses; repeat on a real phone against the deployed stack.
  - vitest: `apps/web/src/components/tags/PromptPackSelector.test.tsx > prompt pack entries in the tag group selector > collapses and expands a category, all categories at once, and lets a filter reopen them`
