# Character Cards Web Interface
format: 1
subject: apps/web/src/components/character/CharacterDrawer.tsx
subject: apps/web/src/components/character/CharacterDrawerLocale.test.tsx
subject: apps/web/src/components/GeneratePanel.tsx
subject: apps/web/src/components/generate/CreateSurfaces.tsx
subject: apps/web/src/components/generate/useReuseRestore.ts
subject: apps/web/src/components/generate/useCreateSubmit.ts
subject: apps/web/src/components/generate/tagFallback.ts
subject: apps/web/src/components/generate/composePrompt.ts
subject: apps/web/src/components/generate/reuseHelpers.ts
subject: apps/web/src/components/generate/CharacterSlot.tsx
subject: apps/web/src/components/generate/CharacterSlotsRow.tsx
subject: apps/web/src/components/generate/useCharacterCast.ts
subject: apps/web/src/components/character/slots.ts
subject: apps/web/src/components/jobs/promptMarker.ts
subject: apps/web/src/components/character/promptMarker.ts
subject: apps/web/src/components/character/cardTags.ts
subject: apps/web/src/components/character/cardTags.test.ts
subject: apps/web/src/components/character/promptMarker.test.ts
subject: apps/web/src/components/tags/appendTags.ts
subject: apps/web/src/components/jobs/jobRecipe.ts
subject: apps/web/src/components/tags/targetSelection.ts
subject: apps/web/src/components/tags/targetSelection.test.ts
subject: apps/web/src/api/client.ts

## Commitments

- Character card toggles fill their card with left-aligned content in both selected and unselected states. Selection is shown on the card border and tint, plus the Selected badge; the toggle uses a neutral variant. The picker drawer's close button is named Close.
  This is a coordinator call, not an owner decision.
  Keeping the card itself as the selection surface gives each row one clear selected state, while a named close control remains available to assistive technology.
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > renders selectable cards with tag, model, seed, and album badges`

- The Character Drawer lists persistent character cards as selectable toggles with a one-line tag excerpt and model, seed and album badges. The header shows the selected count and Clear selection; each row has Edit, Delete and Use model and seed actions.
  This is a coordinator call, not an owner decision.
  The picker keeps selection visible while showing the saved settings and edit actions beside each card.
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > renders selectable cards with tag, model, seed, and album badges`

- Selecting or clearing a character changes only the ordered selection and leaves prompt, seed and preset unchanged. The drawer stays open after a toggle. Use model and seed applies a card's seed in Fixed mode and applies its preset only when that preset is deployed.
  This is a coordinator call, not an owner decision.
  Keeping character selection separate from form fields makes applying card tags a submit-time choice, while the explicit action preserves access to saved model and seed settings.
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > keeps the drawer open after a toggle and offers Clear selection and model/seed action`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > character toggles leave prompt, seed, and preset untouched and stay selected after submit`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > applies a deployed model and seed only through the explicit row action`

- The owner asked that characters be used like tag groups, saying 「我希望人物也能做成像tag group的用法」. Selected cards are ordered toggles applied only when the job is submitted; selection survives submission and never edits the prompt, seed or preset.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > character toggles leave prompt, seed, and preset untouched and stay selected after submit`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > merges character tags first in selection order and deduplicates the outer typed, preset, group, and rating tags only among themselves`

- Users can persist current prompt and generation settings as a new character card directly from the drawer modal. The new card's tags start from the Prompt without its count tags (`1girl`, `2girls`, `1boy`, `solo`, `multiple girls` and the like, also when one is weighted on its own as in `(1girl:1.2)`) and without the `{characters}` marker; every other tag is kept as typed, and a Prompt with nothing to drop is copied unchanged. The create form says so under the tags field.
  This is a coordinator call, not an owner decision.
  Quickly capturing current working tags and seed into a reusable character card preserves happy accidents. The Prompt starts with `1girl, {characters}`, so a card that kept the count tag would add a second count tag to a two-character job, which is what moving the count tag out of cards was meant to avoid.
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > creates a new character card via modal and updates list, starting from the Prompt without its count tags`
  - vitest: `apps/web/src/components/character/cardTags.test.ts > tags a new character card starts with > recognises count tags and nothing that merely contains one`
  - vitest: `apps/web/src/components/character/cardTags.test.ts > tags a new character card starts with > drops count tags and the character marker and keeps the rest in order`
  - vitest: `apps/web/src/components/character/cardTags.test.ts > tags a new character card starts with > returns a Prompt with nothing to drop exactly as it was typed`

- The character creation and edit modals enforce Unicode NFC codepoints (1-64), non-negative integer seed constraints, and retain server duplicate error messages without closing; the modal's errors are announced as alerts.
  This is a coordinator call, not an owner decision.
  Preventing invalid submissions and surfacing duplicate name conflicts protects user input from being silently lost.
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > validates empty name, 65-character names, and surfaces 409 duplicate errors`
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > announces a failed delete as an alert and keeps the card`
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > validates seed input in modal rejecting negative numbers, non-integers, decimals, and values above MAX_SAFE_INTEGER`

- Existing character cards can be updated in-place via PATCH request through the edit modal and notify active listeners.
  This is a coordinator call, not an owner decision.
  Allowing users to refine tags, change seeds, or update bound albums keeps character cards maintainable.
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > edits an existing character card and sends PATCH with callback notification`

- Deleting a character card requires explicit modal confirmation and sends a DELETE request to securely purge the card. This dialog follows the app's confirm dialog: safe left focused, destructive right red (owner D2, 2026-12-08).
  This is a coordinator call, not an owner decision.
  Requiring confirmation prevents accidental deletion of cherished character identities.
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > deletes a character card after confirmation and notifies callback`
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > announces a failed delete as an alert and keeps the card`

- In Create and in Retouch the Characters section follows Model/preset, in Retouch after the Source & mask section, and stands above Prompt. With no card selected, the section is a header line with "(optional)", the 0/2 count and Add, over slots A and B as two empty rows, "A · empty" and "B · empty", in the bordered style of a filled slot; an empty slot has no action of its own while none is selected, and Add's accessible description keeps the explanation of what a second character unlocks reachable, and once the visible hint shows Add points at it, so the text is read once. After a card is selected, its slot holds the card, weight field and remove control, and the next empty slot offers an unsaved character, along with the hint about a second character and, with one card, what its weight and prompt box do. In Create mode a Blend or Side by side switch, a Swap A and B button and, beside them, a (?) that holds the hint for the chosen layout appear when both slots are filled, with the reason Side by side cannot be used, when it cannot, in sight under them; in Retouch, which has no layout control, the (?) stands beside Swap A and B, named “About Characters” / 「關於角色」. The (?) stays beside the control it explains at every width. The picker disables an unselected card when both slots are filled.
  This is a coordinator call, not an owner decision.
  The owner reported 「你把我選角的地方搞不見了」 and chose 「C 一致化＋三個流程修正 (Recommended)」 for the form's cleanup, whose first step makes the character area easy to find: a one-line header was the quietest row of the form, and two visible places say at once that a second character can be added. About 66 px for the empty slots, two 28 px rows and the 6 px gaps before them less the 2 px the header line gave up, are paid for by a Prompt box that starts at three rows and grows as it is typed in. An empty slot is a marker and not a target: it changes neither where a tag group goes nor what a reused job's tags fall back to nor what is sent. Showing slots after selection keeps their submit-time weights visible and adjustable.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > renders the Characters row and its empty state`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > keeps Add in the Characters header and lists the two slots in their own row below it`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > fills a slot after selecting a card and empties it again when the last is removed`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > draws empty slots A and B that change nothing the form targets or sends`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > adds the recorded tags of deleted style and negative groups to the plain tags of their kind, after the recorded ones and without repeats`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > adds a deleted character group to the extra tags of a slot that was put back, also when the groups load before the cards, and not for a card that is gone`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > words the count tag advice as a change of the tag already there, and says why Side by side is unavailable with an image input`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > caps selection at two slots, removes one, and submits the remaining card`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > says what a second character unlocks until two are selected, and in Create only mentions Side by side`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > keeps the character hint in Retouch free of Side by side, which Retouch does not offer, and still names the marker`

- Character prompt tags are prepended in slot order, followed by typed prompt text, style tags, selected style-group tags and rating tags, unless the Prompt holds the character marker described below, which sets where they go. Typed prompt tokens retain their spelling and order. The order is a coordinator call, not an owner decision.
  The owner reported 「UI有bug，去重機制沒有檢查括號，導致雙人的時候會剝除重複的提示詞，這要最優先處理」 and, asked how far deduplication reaches, chose 「每個角色各自獨立」: each slot's tags are their own scope, deduplicated case-insensitively only among themselves before the slot is weighted, and never dropped because the other slot or the typed prompt, preset, group or content-level tags hold the same tag, whatever the slot's weight; so two characters who share a tag both keep it. The outer tags (typed, preset, groups, content level) are deduplicated case-insensitively only among themselves, the first spelling kept. Prompt text is split into tags only at commas outside brackets, so `(red hair, blue eyes:1.2)` in a card, in a slot's extra tags or in the Prompt is one tag; a bracket that is never closed, as in the tag `:(`, is text and does not join the tags after it.
  Removing a later slot's tag because an earlier slot held it took a trait from the second character, and splitting inside brackets cut a card's weighted group in two.
  The selected card definitions stay out of editable prompt fields while the composed request keeps a stable tag order and preserves the user's spelling for repeated tags.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > merges character tags first in selection order and deduplicates the outer typed, preset, group, and rating tags only among themselves`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > preserves weighted typed tokens and keeps a card's own weighted group whole, whatever the typed prompt repeats`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > keeps a tag a slot shares with the other slot or the typed prompt inside that slot's own weighted group`
  - vitest: `apps/web/src/components/character/promptMarker.test.ts > character marker in the prompt > does not split at a comma inside brackets, so a weighted group stays one item`
  - vitest: `apps/web/src/components/character/promptMarker.test.ts > character marker in the prompt > treats a bracket that is never closed as text, so it does not swallow the items after it`
  - vitest: `apps/web/src/components/character/slots.test.ts > unsaved characters in a slot > keeps a card's bracketed group as one tag`

- Every place the web client splits prompt text into tags uses the same bracket-aware split as composition: adding a deleted character group's recorded tags back to a slot's extra tags, both in judging which tags the extra tags already hold and in appending the rest (`appendTags`, whose only caller this is), the palette, and a job tile's prompt line, which drops a `{characters}` item only when it stands alone and otherwise shows the text as typed.
  This is a coordinator call, not an owner decision.
  A split at every comma judged a tag inside a bracketed group as already there, broke the group apart, or dropped a marker inside a group that composition keeps as text, so each place disagreed with the prompt the job is made from.
  - vitest: `apps/web/src/components/character/promptMarker.test.ts > character marker in the prompt > gives the segments as written at the same commas, so joining them gives the text back`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > treats a bracketed group in a slot's extra tags as one tag when adding a deleted character group back`
  - vitest: `apps/web/src/components/tags/TagGroupSelector.test.tsx > TagGroupSelector > appendTags treats a bracketed group in the prompt as one tag`
  - vitest: `apps/web/src/components/palette/MoePalette.test.tsx > MoePalette unit logic > treats a bracketed group in the prompt as one tag and leaves it whole`
  - vitest: `apps/web/src/components/jobRecipe.test.ts > tilePromptLine > drops only a whole {characters} item, keeping a bracketed group that holds one whole, and leaves other text as typed`

- The owner asked 「提示詞分前後兩段，角色提示從中間注入」 and, shown a marker inside the one Prompt in place of two fields, answered 「照建議」. A Prompt item that is exactly `{characters}`, ignoring spaces around it and letter case, marks where the selected cards' tags go: the composed prompt holds the typed items before it, then the characters' tags in slot order, then the typed items after it. Without the marker the characters' tags stay first. Only the first marker counts. The marker places the tags the same way in Blend, in Retouch, with one card, and when an image input rules Side by side out. The Blend hint, behind the (?) beside the layout controls, names the marker; with an image input the reason Side by side is unavailable is in sight under them; in Retouch, which has no layout switch, the same hint leaves out Side by side. The Prompt field always shows a one-line help for the marker, “Character tags go at {characters}, or first without it.”, and in Side by side “In Side by side, {characters} has no effect.”; the Side by side hint behind the (?) says why, each character's tags going to its own side. Typing the marker in the Negative prompt shows a note that it only works in Prompt and is removed there.
  - vitest: `apps/web/src/components/character/promptMarker.test.ts > character marker in the prompt > recognises only a whole item spelled {characters}, ignoring outer spaces and letter case`
  - vitest: `apps/web/src/components/character/promptMarker.test.ts > character marker in the prompt > returns the tokens without the marker and the position where the first marker stood`
  - vitest: `apps/web/src/components/character/promptMarker.test.ts > character marker in the prompt > keeps the first marker's position, drops every marker and skips empty items`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > puts the characters' tags where {characters} stands in Prompt, records the typed text with the marker, and leaves a Prompt without it as before`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > keeps typed tags first-come around {characters} and leaves a card tag that the typed prompt repeats in its slot`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > places {characters} as in Blend when an image input rules Side by side out`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > makes the Prompt help follow the layout: Side by side ignores the marker, Blend explains it`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > words the count tag advice as a change of the tag already there, and says why Side by side is unavailable with an image input`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > says that the marker only works in Prompt when it is typed in the negative prompt`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > places the characters' tags where {characters} stands in the retouch prompt and records the typed text`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > keeps the character hint in Retouch free of Side by side, which Retouch does not offer, and still names the marker`

- The marker is never sent to ComfyUI. It is removed from the Prompt, the Negative prompt, card tags, extra tags, group tags and the style and negative tag chips, whichever of them it was typed in or copied into, and with no card selected it marks nothing. In Side by side the scene prompt holds no character tags, so the marker is removed there too and the regions are unchanged. Text that merely contains the marker, such as `1girl {characters}` or `{ characters }`, is an ordinary tag and is sent as typed. A job records the typed fields and the card snapshots as they were, so a marker typed into a field is recorded and put back by Reuse as text, and one held by a card stays in that job's snapshot; it is removed again whenever a prompt is composed, and the composed prompt records none.
  This is a coordinator call, not an owner decision.
  A card saved earlier, or one the marker was typed into, can hold it, and a marker that reached ComfyUI would be read as text. Matching only a whole item keeps ordinary tags unaffected.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > drops {characters} when no card is selected and from the negative prompt`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > never sends {characters} that arrives through a preset tag chip or a shared tag group`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > sends a near-miss marker as plain text and never lets a card or extra tags carry the marker into the prompt`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > keeps {characters} out of the scene prompt and the regions in Side by side, and treats it as Blend once only one card is left`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > restores the typed Prompt with its marker on reuse`
  - vitest: `apps/web/src/components/character/promptMarker.test.ts > character marker in the prompt > reports no position when the text has no marker and leaves near misses as tokens`
  - vitest: `apps/web/src/components/character/slots.test.ts > character slot tags > drops the Prompt marker wherever it came from, including a card made from the Prompt`

- The owner asked 「角色卡placeholder拿掉1girl宣告」 and 「1girl宣告改為預設prompt」, with the reason 「這樣保留可以生成多角色的空間」. The Prompt field started with `1girl`; the owner then said 「還有預設prompt仍然是1girl且剛才說的標籤沒看到任何說明」 about the marker, so it now starts with `1girl, {characters}`: the count tag first and the marker where the selected cards' tags go, which does nothing while no card is selected. The character form's appearance-tag hint names no count tag. A card therefore holds appearance tags only, and the count tag stays in the typed prompt where the user can change it, for example to `2girls`, when both character slots are filled. The default is an ordinary editable value: a cleared Prompt is still rejected as required, and Reuse replaces it with the recorded prompt.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > starts with 1girl and the character marker as the default prompt, explains the marker, and lets the user replace it`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > lets two cards without a count tag be combined under a count tag the user types`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > submits once from either prompt with Ctrl+Enter or Meta+Enter`
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > hints appearance tags without a count tag so cards can be combined`

- The owner asked 「prompt是否能做成兩個角色的slot？每個slot自待提升權重」 and 「有兩個slot角色prompt各自持有」, and chose slots bound to saved character cards and two fixed slots in place of the eight-card selection. The Characters row holds slots A and B. Each holds one card, its own weight from 0.5 to 1.5 in steps of 0.05, starting at 1, and its own extra tags, starting empty; a card added again starts with both reset, and removing a card that had its own weight, extra tags or groups says they are not kept if it is added again. A slot's extra tags follow its card's tags inside the same group. At submit a slot whose weight is not 1 becomes one parenthesised group in the composed prompt, for example `(silver hair, blue eyes:1.2)`, and a slot at 1 leaves its tags as written. In Blend a weight balances the two slots but does not stop their traits from mixing, so the count tag, for example `2girls`, stays in the typed prompt. The request records each slot's weight, and its extra tags when it has any, with its card snapshot.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > weights each slot as one group, records the weights, and resets a weight when the card is added again`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > says when a removed card's weight, extra tags and tag groups will not be kept, and only then`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > shows the removed-card note once in Create and in Retouch`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > keeps a tag a slot shares with the other slot or the typed prompt inside that slot's own weighted group`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > caps selection at two slots, removes one, and submits the remaining card`
  - vitest: `apps/web/src/components/character/slots.test.ts > character slot weights > wraps a slot's tags as one weighted group and leaves a weight of 1 alone`
  - vitest: `apps/web/src/components/character/slots.test.ts > character slot weights > accepts numbers and half-typed text, rounds to hundredths and clamps to 0.5 through 1.5`
  - vitest: `apps/web/src/components/retouch/request.test.ts > buildRetouchRequest > records each character slot's weight and extra tags with its card tags`

- The owner reported 「第一個人的特徵會跑到第二個人身上」 and chose area prompts built from core nodes, without a live comparison on the owner's ComfyUI. With both slots filled in Create mode, a Blend or Side by side switch chooses the layout; Blend is the default. Side by side sends slot A's tags as the left region and slot B's as the right region, each with its weight as one group, and the typed prompt, style tags, group tags and rating tags stay in the whole-image prompt without any character tags. A region keeps every tag of its slot, also one the typed prompt holds, and a tag that both slots hold stays in both regions (the owner's 「每個角色各自獨立」 above). A slot's extra tags go to its own region. Swap A and B exchanges the slots, so the characters change sides. Side by side is unavailable while the job has an image input, and then the characters blend with an explanation. The job records the layout and the region prompts, and Reuse restores the layout while both cards still exist and says so in the notice when it could not.
  This is a coordinator call, not an owner decision.
  Keeping each character's tags out of the other's area is what stops their traits from crossing, and the whole-image prompt still carries the count tag and the scene.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > sends each slot's tags as its own region under a scene-only prompt in Side by side`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > blends and sends no regions by default, and when an image input rules Side by side out`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > restores a recorded Side by side layout only while both cards still exist`

- The owner asked 「但這樣我們是否動作也該分組？prompt field與tag group等等也要切開嗎」 and chose a field for extra tags in each slot plus a target for the palette, leaving the Prompt field, tag groups and the negative prompt shared. The target for the palette was later replaced by choosing traits in the character editor, recorded below. A slot's extra tags hold what belongs to one character, such as outfit, expression and pose. The Prompt field keeps what belongs to the whole picture, such as the count tag, the scene and how the characters interact. Tag groups and prompt packs are assigned by the items that follow.
  A slot's extra tags keep what describes one character in a particular picture, such as outfit, expression and pose, with that character, so in Blend and Side by side it does not reach the other character, while the Prompt field keeps what belongs to the whole picture.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > adds a slot's own extra tags to that slot's group, records them, and clears them when the card is added again`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > puts each slot's extra tags in its own region and leaves the shared prompt without them`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > restores recorded extra tags on reuse`

- The owner was offered the palette only in the character editor; the palette only in the character editor plus an unsaved temporary character in a Characters slot, saved into a card when wanted; or the palette in both the character editor and the Tags drawer, and answered 「走B」. The palette is offered in the character editor, so fixed traits are chosen on the character they belong to, and a slot can hold an unsaved character so traits can be tried before a card is saved. This replaces the Apply to target for the palette in the Tags drawer.
  The palette holds only fixed traits that define who a character is, and one owner per tag keeps a choice from being offered in two places; choosing traits on the character they belong to also keeps them from landing in the shared prompt, where in Blend they apply to both characters.
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > shows the palette in the create and edit modals and writes its clicks to the card's tags field`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > leaves the palette out of the Tags drawer, which holds only tag groups and prompt-pack modules`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > offers an unsaved character in a selected character's empty slot and in the picker`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > generates with an unsaved character whose tags reach the composed prompt like a card's and records it as a draft`

- The character create and edit modals show the palette under the tags field with the behavior it has elsewhere: exclusive groups, selected chips, the filter and collapsible sections. Choosing a trait adds its tag to the card's tags field and choosing it again removes it; the modal saves the field as before.
  This is a coordinator call, not an owner decision.
  A character's fixed traits are edited where the character is edited, so the card's tags field is the one place they are written.
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > shows the palette in the create and edit modals and writes its clicks to the card's tags field`

- A saved card whose tags include tags the palette does not offer, such as hat, messy hair or collar after the palette dropped them, or a tag typed by hand, keeps them. The card's tags are one text, the editor shows all of it in the tags field, the palette changes only the tags it offers (an exclusive choice replaces its predecessor in place) and leaves every other tag where it was, so the user can edit or delete one there; the card's list entry shows the whole text, and a slot sends it into the prompt as it is stored. Stored cards are not migrated and the database is unchanged.
  This is a coordinator call, not an owner decision.
  Taking a tag out of the palette must not change what a saved card generates, and the field a tag is stored in is the one place a person can see and remove it.
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > keeps a saved card's tags that the palette no longer offers through load, edit and save, in the tags field where they can be removed`
  - vitest: `apps/web/src/components/character/slots.test.ts > character slot tags > passes on a card's tags that the palette no longer offers, as they are stored`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > sends a saved card's tags that the palette no longer offers in the prompt as they are stored`

- Each slot can hold one unsaved character instead of a card. The picker offers Unsaved character, and once a card is selected the next empty slot does too; either puts a new one in the next empty slot and opens it in the same editor with the palette; the picker disables it while both slots are filled. Its name is optional and it reads Unsaved character until named; it has no album, model, seed or preset. Its tags, weight, extra tags and groups behave like a card's in Blend, Side by side, Retouch and with the `{characters}` marker. It lives in the form's state like the rest of the slot state and is not persisted: removing it from its slot or clearing the selection discards it, and removing one that held tags or slot settings says it is not kept.
  This is a coordinator call, not an owner decision.
  An unsaved character lets traits be tried in a generation before they are committed to a card. It is not persisted because saved cards are the persistent form, and it has no album, model, seed or preset because those are card-level settings that only a saved card carries.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > offers an unsaved character in a selected character's empty slot and in the picker`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > generates with an unsaved character whose tags reach the composed prompt like a card's and records it as a draft`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > keeps an unsaved character's tags in its own region in Side by side`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > puts an unsaved character's tags in the retouch prompt like a card's and records it as a draft`
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > offers an unsaved character in the picker only while a slot is free`
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > edits an unsaved character with the palette, keeps its name optional and leaves out seed, model and album`
  - vitest: `apps/web/src/components/character/slots.test.ts > unsaved characters in a slot > starts a draft with no album, model or seed and names an unnamed one Unsaved character`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > shows an unsaved character's tags in its slot and discards it when the selection is cleared`

- A slot shows an unsaved character as an edit control holding its name on one line, cut with an ellipsis when it does not fit, then an Unsaved badge that keeps its full width once the character is named, and under them a one-line excerpt of its tags, or No appearance tags.
  This is a coordinator call, not an owner decision.
  A draft is only otherwise visible by opening its editor.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > shows an unsaved character's tags in its slot and discards it when the selection is cleared`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > offers an unsaved character in a selected character's empty slot and in the picker`

- Cancelling the editor of an unsaved character that was just added, while the slot's draft holds nothing saved yet (no name or tags kept with Done, no weight other than 1, no extra tags and no groups), takes it out of its slot again, without a removal note. Traits picked in the editor before Cancel are discarded with it and do not count. Cancelling a later edit leaves it in place.
  This is a coordinator call, not an owner decision.
  An empty draft adds nothing to the prompt and would only occupy the slot.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > takes a just-added unsaved character that holds nothing out of its slot when its editor is cancelled`

- Save as card in the unsaved character's editor creates a card under the create rules: the name is required, 1 to 64 characters and unique, and a refused name keeps the editor open with its error. On success the slot holds the new card and keeps the weight, extra tags and groups it had. A card saved while the card list could not be loaded is added to the form without counting the list as loaded, so the next use loads the whole list.
  This is a coordinator call, not an owner decision.
  The same create rules keep card names unique, and keeping the weight, extra tags and groups means saving does not change the next generation. A partial list taken as the whole one would make a later Reuse report existing cards as deleted.
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > saves an unsaved character as a card with the create rules and hands the card to its slot`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > saves an unsaved character as a card and keeps its slot weight, extra tags and groups`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > does not treat the cards as loaded after saving an unsaved character as a card while they could not be loaded`

- A job records an unsaved character like a card, with `draft: true`, the id the client gave it and its name or Unsaved character; a card's snapshot carries no draft flag. Reuse puts a recorded unsaved character back from its snapshot as an unsaved character, with its weight, extra tags and groups, instead of the notice for a card that no longer exists. When the cards load it keeps the recorded slot order, skipping only cards that are gone. When the cards cannot be loaded the unsaved characters are still restored but the recorded cards are dropped, so an unsaved character recorded in slot B can land in slot A; the notice lists the recorded cards, and a recorded Side by side layout is restored when both recorded characters were unsaved and is otherwise named as not restored on its own line of the notice, after the list of recorded cards.
  This is a coordinator call, not an owner decision.
  Reuse must know that a recorded character was never a card, so it restores it instead of reporting a missing card; the field is optional so older jobs stay valid.
  - vitest: `apps/web/src/components/character/slots.test.ts > unsaved characters in a slot > records a draft like a card with a draft flag and its label, and leaves the flag off a card`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > restores a recorded unsaved character as a draft in the same slot on reuse`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > restores a recorded unsaved character even when the cards of the reused job cannot be loaded`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > restores Side by side for two recorded unsaved characters when the cards cannot be loaded, and says so when it cannot`
  - pytest: `apps/api/tests/test_jobs_api.py::test_character_snapshot_draft_flag_is_optional_boolean_and_round_trips`

- Saving the current prompt as a new card from the picker, Use model and seed on cards, and the album binding of saved cards stay as they were; an unsaved character has none of them, so it adds no image to an album.
  This is a coordinator call, not an owner decision.
  An unsaved character has no stored card to bind to an album or to take a model and seed from.
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > creates a new character card via modal and updates list, starting from the Prompt without its count tags`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > applies a deployed model and seed only through the explicit row action`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > sends each selected card's bound albums with the job, files nothing itself, and reports each image the api filed, also of a restored job`

- The owner asked 「單人和多人是否應該分tab，因為tag group預設都是套單人」 and the form keeps one mode: the Apply to switch sits at the top of the Tags drawer, and Style tag groups and prompt-pack modules can be assigned to Shared or to one slot. Shared and each slot keep their own selection, so a pick-one rule holds inside one list and A and B can each wear a different outfit; the same group may be in Shared and in a slot, and each choice of the switch shows its selected count. Negative groups are always shared. A slot's selection starts empty each time its card is added. The Clear selection button beside the Tag groups button empties every list, while the one inside the selector empties only what the chosen target shows, which includes the shared negative groups.
  This is a coordinator call, not an owner decision.
  Outfit, pose and expression groups describe one person, so one shared selection would give both characters the same one. The number of selected cards already decides single or multi, so a separate tab could disagree with the slots and would double the state to restore.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > keeps a separate Style group selection for Shared and each slot, one outfit per target, and shares negatives`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > puts a slot's groups inside that slot's weighted tags and records them on that character only`
  - vitest: `apps/web/src/components/tags/targetSelection.test.ts > tag group selection by target > shows the shared list as it is and gives a slot its own ids plus the shared negatives`
  - vitest: `apps/web/src/components/tags/targetSelection.test.ts > tag group selection by target > writes a slot's style ids to that slot and keeps every shared style id`
  - vitest: `apps/web/src/components/tags/targetSelection.test.ts > tag group selection by target > keeps ids whose entries are not loaded in the list they came from`
  - vitest: `apps/web/src/components/tags/targetSelection.test.ts > tag group selection by target > counts the shared ids and the ids of cards that are in a slot`
  - vitest: `apps/web/src/components/tags/targetSelection.test.ts > tag group selection by target > clears only the view when the selector clears its selection`

- A slot's groups follow its card tags and extra tags inside its weight group, and in Side by side they go into that slot's own area prompt while the whole-picture prompt carries only the shared groups. Only groups that are still loaded and still Style are applied and recorded, and a job records them with the character they were chosen for, only when that character has any; Retouch records them the same way.
  This is a coordinator call, not an owner decision.
  A group that was deleted or changed to Negative after it was picked must not reach a positive prompt, and the api accepts only Style groups under a character.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > puts a slot's groups inside that slot's weighted tags and records them on that character only`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > puts each slot's groups in its own region and keeps only shared groups in the scene prompt`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > records no slot groups when every group stays on Shared`
  - vitest: `apps/web/src/components/tags/targetSelection.test.ts > tag group selection by target > resolves a slot's groups to loaded Style entries in list order`
  - vitest: `apps/web/src/components/character/slots.test.ts > character slot tags > puts the card tags first, then the extra tags, then the tags of the slot's groups`
  - vitest: `apps/web/src/components/retouch/request.test.ts > buildRetouchRequest > records a slot's own tag groups inside that character only when it has any`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > adds a slot's tag groups to the retouch prompt and records them on that character`

- Reuse puts each recorded group back on the character it was recorded for, names that character in the notice for an edited, deleted or unloadable group, names the recorded groups in the card notice for a card that no longer exists or does not fit, clears the previous job's slot groups whatever settings the new job has, and does not select a character's recorded group that has become a negative group because a slot can only apply Style groups.
  This is a coordinator call, not an owner decision.
  The notices name the character instead of a slot letter, so the independent card and group loads cannot disagree about who a line is for, and a slot group left over from an earlier reuse would otherwise be submitted under the new job's record.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > restores each character's own tag groups, names the character in the change notice and clears them on the next reuse`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > names every recorded character group in the notice when the groups cannot be loaded`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > names the recorded groups of a character card that no longer exists in the card notice`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > does not select a character's recorded group that has since become a negative group`

- When a character's recorded group no longer exists, or has become a negative group, and that character was put back in a slot, Reuse adds the group's recorded tags back to that slot's extra tags, after the recorded extra tags and in recorded order. This holds for an unsaved character that is restored from the job while the cards cannot be loaded. The notice line, which names the character, lists the tags it added: “• {group} (deleted; its recorded tags were added back to the character's extra tags: {tags})” / 「• {group}（已刪除；已將記錄的標籤加回該角色的額外標籤：{tags}）」, and for a group now of the other kind “… so it was not selected; its recorded tags were added back to the character's extra tags: {tags})” / 「…所以未選取；已將記錄的標籤加回該角色的額外標籤：{tags}）」. A tag already in the extra tags, regardless of case, is not added again and is named as already there, the tags are added to what the extra tags hold when the check finishes, including text the user typed while it ran, and a tag that would take the extra tags past 4096 characters is left out and named (“left out, the extra tags would exceed 4096 characters: {tags}” / 「額外標籤會超過 4096 個字元，未加入：{tags}」). For a card that was not put back, because it no longer exists or did not fit, or that is no longer in a slot when the check finishes because the user removed or replaced it meanwhile, nothing is added and the line lists the recorded tags as before. When no tag was added, because every recorded tag was already there, the line leaves out the part that says tags were added back and names only those. When the groups cannot be loaded nothing is added. The group check waits for the card check before it adds anything. The added tags sit in the slot's weight group and, in Side by side, in its region.
  The owner answered 「加回成一般標籤 (Recommended)」 when asked what to do when a recorded group has been deleted; using the slot's extra tags for a character's group, treating a group now of the other kind the same way, and the limit are coordinator calls, not owner decisions.
  A slot has its own plain tag field, its extra tags, which sits inside the character's weight group and, in Side by side, in its own region, as the group's tags did, so the tags keep describing that character only; the shared Style tags would give them to every character. A group that became negative was recorded as Style tags for this character, so its tags would be lost exactly as a deleted group's are, and moving them to the negative prompt would invert them. A card that was not put back has no slot and its own tags are not restored either, so its group's tags would describe a character who is not there, and a card the user took out of its slot during the check would get tags nothing shows or submits while the notice said they were added; an unsaved character comes from the job itself, so it has its slot even when the cards cannot be checked. The api rejects with 422 a character whose extra tags exceed 4096 characters, so a tag that would not fit is left out and named instead of making the next submit fail. The card check sets each slot's extra tags from the record, and adding before it would have the record overwrite the added tags; the field stays editable while the check runs, so the tags go onto its value at that moment, and the notice is computed from what was added then so that it and the field agree.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > adds a deleted character group to the extra tags of a slot that was put back, also when the groups load before the cards, and not for a card that is gone`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > adds a restored unsaved character's deleted group to its extra tags when the cards cannot be loaded`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > adds a character's fallback tags onto the extra tags the user typed while the check ran, and says what it added`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > adds nothing for a character removed from its slot while the check ran, and lists its group's recorded tags`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > adds nothing for a deleted group of a card that did not fit in the two slots`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > keeps a character's added-back tags inside its weight group and its Side by side region`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > leaves out fallback tags that the api would refuse and says which and why`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > restores each character's own tag groups, names the character in the change notice and clears them on the next reuse`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > does not select a character's recorded group that has since become a negative group`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > names every recorded character group in the notice when the groups cannot be loaded`
  - vitest: `apps/web/src/components/GeneratePanelLocale.test.tsx > create form notices and errors in Traditional Chinese > the reuse notices are translated and keep recorded names and tags as recorded`
  - vitest: `apps/web/src/components/GeneratePanelLocale.test.tsx > create form notices and errors in Traditional Chinese > a tag group kind the catalogs do not know is shown as the API sent it`

- Successful jobs submitted with selected cards are filed by the api: the create request carries each unique album bound to the selected cards as `album_ids`, on every submit path and for every job of a batch, and the api adds every image of the job to each of them when the job succeeds, whether or not any browser is connected, so a job the page restores after a reload, or whose page was closed, is filed too (see the jobs intent). Cards without a bound album send no `album_ids`. A target album that is gone never stops a job: the api drops it, and deleting an album unbinds the cards bound to it (see the character cards intent), so a card bound to an album that the drawer's loaded albums lack makes the drawer read the albums once more when it opens, because the album may have been made in another tab, and shows the card as unbound, not as an id, only when the albums read again still lack it; until then, when nothing is loaded and when that read fails, the id stands. The panel adds no image to an album itself; when it sees a job succeed it reports each image the job's `album_ids` say was filed, and the gallery shows it there and out of Unfiled without reloading the album (see the web intent).
  This is a coordinator call, not an owner decision.
  The owner reported 「相簿會因為前端斷線而加入失敗」. The target albums were kept only in the page and the page added the images when it saw the job succeed, so a reload, a closed tab or a dropped connection before then lost them for good, and restored jobs had been left out on purpose. Review found that a card bound to a deleted album would otherwise make every job 404, so generating must never fail because of a target album. Capturing album ids at submit time still applies the selected cards' bindings to only that job's results, and the api, which sees the job succeed whoever is watching, is the one place that can file it once.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > sends each selected card's bound albums with the job, files nothing itself, and reports each image the api filed, also of a restored job`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > sends no albums for cards without a bound album and reports nothing for a job that filed nowhere`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > sends the bound album with every job of a batch, each reported once`
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > reads the albums once more for a card bound to an album the loaded list lacks, and names an album made since`
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > shows a card as unbound only when the albums read again still lack its album, and reads them once`
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > keeps showing the id when the albums cannot be read again`

- Editing a selected card updates its chip and submitted snapshot; deleting a selected card removes it from the selection.
  This is a coordinator call, not an owner decision.
  The form uses the current card definition and cannot submit a deleted card.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > updates a selected card's chip and settings copy, then removes a deleted card from selection`

- Reusing version 2 settings restores current cards in recorded order, with their recorded weights and a weight of 1 where none was recorded; edited cards use their current definition and deleted cards are skipped. Cards beyond the first two that exist are not selected, because only two slots exist. A dismissible notice lists changed, deleted or unselected cards on separate lines; the line for a deleted or unselected card also gives its recorded weight when that was not 1 and its recorded extra tags, and a card whose tags changed under the same name is marked edited instead of now. If cards cannot be loaded, none is selected and the notice names every recorded card. Generate waits, with its reason shown, until the cards have been checked. Version 1 reuse selects its character by id when it still exists and lists it as deleted when it does not; jobs without settings clear selection.
  This is a coordinator call, not an owner decision.
  Reuse preserves the old single-character record while making changes to newer card snapshots visible before the next submit.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > reuses version 2 character snapshots in order and reports edited and deleted cards`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > lists recorded version 2 cards when the current cards cannot be loaded`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > restores recorded slot weights on reuse and lists cards that no longer fit in two slots`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > marks a reused card whose tags changed under the same name as edited`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > holds the submit while the characters of a reused job are loading`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > lists the card of a reused version 1 job as deleted when it no longer exists`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > restores structured fields and reports edited, deleted, and unchecked groups`

- The drawer gracefully handles fetch failures with an inline retry that is announced as an alert, and displays an empty state when no cards exist.
  This is a coordinator call, not an owner decision.
  Surfacing error states with retry ensures resilience against transient backend failures without falsely presenting empty state.
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > displays error with retry button when list fetching fails`
  - vitest: `apps/web/src/components/character/CharacterDrawer.test.tsx > CharacterDrawer component > displays empty state when character list is empty`

- The character drawer (its title and close button, New character, Unsaved character and its hint, the selected count, Clear selection, the note that both slots are full, the load error and Retry, the empty state, each card's Selected badge, its tag excerpt's fallback, the Model, Seed and Album badges with their “none” and “random” values, Edit, Delete and Use model and seed) and the character editor (its titles, field labels, descriptions and placeholders, the palette's heading and hint, the validation errors, Cancel, Save as card, Done, Save character card, Save changes and the delete confirmation) take every built-in string from the en and zh-Hant catalogs. Card names and tags, seeds, preset and album names and the prompt a new card starts from are shown and saved as they were typed; the example tags in the tags placeholder and the `{characters}` marker stay as written. The drawer's load error and the editor's errors are kept as notices and formatted when they render, so a language switch changes them on screen; an API error is shown by its code as the web intent's item on API error codes states, and an error with nothing to show shows “Character request failed.” / 「角色卡操作失敗。」. A job still records an unnamed unsaved character under the name “Unsaved character” in every language, while the drawer and the editor show that name translated.
  The owner approved a plan that translates the screens one by one, with the characters, the palette and the tags after Models and System, and answered 「y」 to never translating user data such as character card names, tags and prompt text.
  Built-in labels are interface text and follow the language, while what the user typed is data. Reuse recognises an unsaved character by the recorded name, so a recorded name that changed with the language would turn it into a missing card.
  - vitest: `apps/web/src/components/character/CharacterDrawerLocale.test.tsx > character drawer in Traditional Chinese > translates the card list and keeps card names, tags, presets and albums as saved`
  - vitest: `apps/web/src/components/character/CharacterDrawerLocale.test.tsx > character drawer in Traditional Chinese > says when both slots are full and when there are no cards`
  - vitest: `apps/web/src/components/character/CharacterDrawerLocale.test.tsx > character drawer in Traditional Chinese > translates the editor, its fields and its palette, and saves the name and tags as typed`
  - vitest: `apps/web/src/components/character/CharacterDrawerLocale.test.tsx > character drawer in Traditional Chinese > translates the unsaved character editor and the delete confirmation`
  - vitest: `apps/web/src/components/character/CharacterDrawerLocale.test.tsx > character drawer in Traditional Chinese > translates validation errors and a name conflict by its code, shows an unknown code's text as returned, with a translated fallback when there is none`
  - vitest: `apps/web/src/components/character/CharacterDrawerLocale.test.tsx > character drawer in Traditional Chinese > a load error with a fallback and an editor error already on screen follow a language switch`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > composes the same prompt from palette traits, tag groups and a pack entry in English and in Traditional Chinese`

- A selected card's Selected badge keeps its full width beside a long card name, and the name sets `white-space: normal` and wraps anywhere inside its own box, because the card's toggle button keeps its label on one line and would otherwise run the name under the badge.
  This is a coordinator call, not an owner decision.
  The browser check found 「已選取」 cut off beside a 48-character name at 1440 and 390 pixels wide, and after the badge stopped shrinking, the name still ran under it at 1440 pixels (intent/browser-check.md); the English “Selected” is affected the same way. jsdom cannot measure the widths, so the test holds the styles that do it.
  - vitest: `apps/web/src/components/character/CharacterDrawerLocale.test.tsx > a selected card with a long name > keeps the Selected badge at full width and lets the name wrap inside its own box`

- The character editor's Default preset and Bound album option lists use fixed floating positioning in the viewport.
  This is a coordinator call, not an owner decision.
  Page-relative coordinates in the phone's nested Create and character drawers placed either list at x=54–636 and expanded the page from 390 to 637 px for one sampled frame; the field then moved and the list disappeared. Fixed positioning holds both Select lists in the viewport.
  - vitest: `apps/web/src/components/character/CharacterDrawerLocale.test.tsx > character editor Select positioning > keeps the preset and album option lists fixed to the viewport`

- Leaving a Create surface returns focus to the control that opened it: Done, Escape and Cancel in the unsaved character's editor to the Unsaved character button of the drawer, or to the slot's own button when it was opened from the slot; closing the character drawer to Add, and closing the tag-group drawer to the Tag groups button, on a desktop and on a phone, where the Create form is itself a drawer. Mantine hands the focus back one to two frames after the surface has left the page, which was measured at 15 ms on a desktop and 24 ms on a phone, so for that moment `document.activeElement` is `body`; the walkthrough of 2026-12-08 read it in that moment and reported the focus as lost, so no code was added, and these tests wait for the focus where a read in the same frame would not.
  This is a coordinator call, not an owner decision.
  The same read on the walkthrough's phone run showed `body` after both drawers and after Done, and a read 300 ms later showed the opener each time, for the editor opened from the drawer and from a slot, so the behaviour that was asked for was already there and a second focus call of the project's own would only race Mantine's.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > gives focus back to the control that opened the draft editor, the character drawer and the tag-group drawer when each closes`
