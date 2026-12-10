# Retouch web mode
format: 1
subject: apps/web/src/api/client.ts
subject: apps/web/src/App.tsx
subject: apps/web/src/components/CreateDrawerContext.ts
subject: apps/web/src/components/gallery/GalleryArea.tsx
subject: apps/web/src/components/gallery/galleryNotices.tsx
subject: apps/web/src/components/gallery/galleryKeys.ts
subject: apps/web/src/components/gallery/useGalleryMeasurements.ts
subject: apps/web/src/components/gallery/GalleryViewParts.tsx
subject: apps/web/src/components/gallery/useUndoToast.tsx
subject: apps/web/src/components/gallery/useGalleryTrashActions.ts
subject: apps/web/src/components/viewer/GalleryImageViewer.tsx
subject: apps/web/src/components/jobs/viewerDetails.tsx
subject: apps/web/src/components/viewer/viewerGestures.ts
subject: apps/web/src/components/viewer/useInfoSheet.ts
subject: apps/web/src/components/viewer/useViewerZoom.ts
subject: apps/web/src/components/GeneratePanel.tsx
subject: apps/web/src/components/generate/CreateSurfaces.tsx
subject: apps/web/src/components/generate/useReuseRestore.ts
subject: apps/web/src/components/generate/useCreateSubmit.ts
subject: apps/web/src/components/generate/submitHelpers.ts
subject: apps/web/src/components/generate/contentLevel.ts
subject: apps/web/src/components/generate/sourceHelpers.ts
subject: apps/web/src/components/queue/useActiveJobs.ts
subject: apps/web/src/components/queue/useQueueCancel.ts
subject: apps/web/src/components/queue/QueueCancelDialogs.tsx
subject: apps/web/src/components/generate/RepeatSubmitDialog.tsx
subject: apps/web/src/components/generate/ModeModelSection.tsx
subject: apps/web/src/components/generate/SettingsSection.tsx
subject: apps/web/src/components/shell/Layout.tsx
subject: apps/web/src/components/retouch/MaskEditor.tsx
subject: apps/web/src/components/retouch/MaskEditor.css
subject: apps/web/src/components/retouch/ExtendDialog.tsx
subject: apps/web/src/components/retouch/ExtendDialog.css
subject: apps/web/src/components/retouch/ExtendDialog.test.tsx
subject: apps/web/src/components/retouch/RetouchEntryDialog.tsx
subject: apps/web/src/components/retouch/RetouchBlock.tsx
subject: apps/web/src/components/retouch/RetouchBlock.css
subject: apps/web/src/components/retouch/extendGeometry.ts
subject: apps/web/src/components/retouch/extendGeometry.test.ts
subject: apps/web/src/components/retouch/request.ts
subject: apps/web/src/components/retouch/useRetouchState.ts
subject: apps/web/src/components/retouch/maskModel.ts
subject: apps/web/src/api/client.retouch.test.ts
subject: apps/web/src/components/GalleryImageViewer.retouch.test.tsx
subject: apps/web/src/components/GeneratePanel.retouch.test.tsx
subject: apps/web/src/components/detail/*
subject: apps/web/src/components/GalleryImageViewer.detail.test.tsx
subject: apps/web/src/components/retouch/MaskEditor.test.tsx
subject: apps/web/src/components/retouch/maskModel.test.ts
subject: apps/web/src/components/retouch/RetouchLocale.test.tsx

## Commitments

- The owner said 「應該是不同模式，不影響之前的功能就直接開工」 in response to the inpainting plan; Retouch is a separate mode and preserves the existing Create behavior.
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > starts in Create and keeps shared prompt state while switching modes`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > leaves a Create request without a mode key and with the existing create workflow`

- Create is the default mode, and Create requests omit `mode`. Switching to Retouch keeps shared form values and uses independent source, mask and strength state.
  This is a coordinator call, not an owner decision.
  Keeping the current request path free of a mode field protects existing Create jobs while the separate Retouch state preserves unsent img2img choices.
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > starts in Create and keeps shared prompt state while switching modes`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > leaves a Create request without a mode key and with the existing create workflow`

- Retouch is disabled while presets load and when the selected preset has no inpaint workflow, with a visible reason; with no model deployed it is disabled with no reason of its own, the form's empty state saying what to do instead (intent/presets.md); a viewer request with an unsupported preset leaves the selected source and mode unchanged.
  This is a coordinator call, not an owner decision.
  The preset capability controls whether the form can submit a retouch workflow, and the visible reason explains the disabled switch.
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > disables Retouch with its reason when the selected preset has no inpaint workflow`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > shows one empty state that says what to do, names the guide once and disables Generate only after presets load successfully`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > keeps Retouch disabled with a visible reason while presets are loading`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > uses a viewer source, asks, and Paint mask opens the editor only when the selected preset supports retouch`

- Retouch provides an upload or earlier source, a painted mask with a coverage status and, once a mask exists, a line saying that changing or removing the source image clears it, and denoise presets plus a numeric value bounded by the selected inpaint workflow. The file picker is visually hidden behind one keyboard-operable Choose image button, which sits beside the selected filename.
  This is a coordinator call, not an owner decision.
  The inpaint workflow supplies the allowed strength range, while the mask and source stay separate from Create's img2img state.
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > requires a source and mask, then submits the editor blob as base64 with retouch settings`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > starts in Create and keeps shared prompt state while switching modes`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > shows one Choose image control beside the uploaded source name`

- A Retouch request uses the selected inpaint workflow and params, the same prompt composition rules as Create, an upload or earlier source, an upload or earlier mask, the chosen strength, and `settings.mode: "retouch"`.
  This is a coordinator call, not an owner decision.
  The request records the distinct workflow and mask while preserving the user's shared prompt, character, group and rating choices.
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > requires a source and mask, then submits the editor blob as base64 with retouch settings`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > restores retouch mode, earlier source and mask, and recorded strength from reuse`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > places the characters' tags where {characters} stands in the retouch prompt and records the typed text`

- Reusing a Retouch job restores Retouch mode, its enabled preset, earlier source and mask references, stored mask preview, and recorded denoise. Ordinary job reuse retains its existing Create behavior.
  This is a coordinator call, not an owner decision.
  Reusing a stored mask by reference avoids requiring a repaint and keeps older jobs on their existing reuse path.
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > restores retouch mode, earlier source and mask, and recorded strength from reuse`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > leaves a Create request without a mode key and with the existing create workflow`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel img2img > reuses img2img settings and submits its stored source by reference`

- The gallery viewer's Retouch action sends the active image to the panel; below 64em the panel opens the create drawer, and from 64em the Create panel, puts the form in Retouch mode with that image as its source, and asks whether to paint a mask or extend the image. Paint mask opens the mask editor, Extend… opens the Extend dialog, and Cancel, Escape, the close button or a press outside leaves the form as it is, the source kept, with focus on the form's Paint mask button; nothing opens before the question is answered, and it is asked once for a request, so a re-render, a preset change or a resize does not ask again. Reuse settings and Use as source image open the create drawer, or the panel, the same way. When the preset selected in the Create form is known to have no retouch workflow (its presets are read and it has no inpaint workflow; while they load, or if they failed to, Retouch stays offered and the form says what is wrong), the viewer's Retouch is unavailable instead: it carries `aria-disabled` and stays focusable, has a `title` and `aria-describedby` naming the visible reason “Retouch needs a preset with a retouch workflow; the one chosen in Create has none.” / 「修圖需要設有修圖工作流的預設集，「建立」裡目前選的預設集沒有。」, which shows as text under the buttons from 48em; below it the collapsed strip has no room for a line and stays as tall as the handle (under 80 px, as the gallery's sheet check holds), so there the reason is only described, by a visually hidden element in the strip that the button's `aria-describedby` names, and titled, and the expanded sheet shows it as text at the top of the details (hidden from assistive technology there, so it is not read twice); and a press neither sends the image to the panel nor closes the viewer, so the source image is not dropped. The panel keeps its own refusal for a request that reaches it anyway; a refused request never asks, not then and not when the user later switches to Retouch by hand, and a question flag that is set while the form is not in Retouch mode is dropped. The panel tells the viewer through a context that the app provides (`RetouchOfferedContext`), which the viewer reads without a prop passing through the gallery.
  This is a coordinator call, not an owner decision, for passing the selected image through the panel; the unavailable Retouch with its reason, instead of a viewer that closed and dropped the image, implements the owner's 2026-12-08 decision D5. The question implements the owner's 2026-12-08 decision D8 (the Retouch entry asks “paint a mask” or “extend” before opening the full-screen editor). Its layout is a coordinator call under D8: Cancel on the left in the default variant, Extend… in the light variant, and Paint mask on the right filled; it carries the app's touch-target class. Paint mask has the initial focus, which departs from the confirm dialogs' rule of focusing the safe action on purpose: nothing is destroyed here, Cancel keeps the form as it is, and Enter keeps the path Retouch had before the question.
  Before the question, extending an image took seven steps from the viewer and painting a mask five, because Extend… sat behind the editor that opened first and had to be dismissed; with it, painting takes six (open the image, Retouch, Paint mask, paint, Done, Generate) and extending five (open the image, Retouch, Extend…, set the side, Apply, Generate). The form is put in Retouch mode with the source before the question, so cancelling loses nothing, as D5 keeps the source when Retouch is refused.
  Passing the selected image through the panel keeps viewer navigation separate from the editor. With a preset that cannot retouch, the old path closed the viewer and left only a line of text about docs/adding-models.md, the image lost, so the button now says why it cannot act before it is pressed, as the viewer's Detail does.
  - vitest: `apps/web/src/components/GalleryImageViewer.retouch.test.tsx > GalleryImageViewer Retouch action > hands the selected generated image to the Retouch action`
  - vitest: `apps/web/src/components/GalleryImageViewer.retouch.test.tsx > GalleryImageViewer Retouch when the selected preset cannot retouch > leaves the button unavailable with its reason visible, titled and described, and a press neither retouches nor closes`
  - vitest: `apps/web/src/components/GalleryImageViewer.retouch.test.tsx > GalleryImageViewer Retouch when the selected preset cannot retouch > on a phone describes the reason without a line in the collapsed strip, and shows it in the expanded sheet`
  - vitest: `apps/web/src/components/GalleryImageViewer.retouch.test.tsx > GalleryImageViewer Retouch when the selected preset cannot retouch > offers it as before when the preset can, and shows no reason`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > tells the viewer whether the selected preset can retouch: yes while loading, no for one without a workflow, and again on a change`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > uses a viewer source, asks, and Paint mask opens the editor only when the selected preset supports retouch`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > asks before opening anything: Extend… opens the Extend dialog with the source kept, and the mask editor never opens`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > Cancel on the question keeps Retouch mode and the source, opens nothing, and leaves the focus on Paint mask`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > asks once per viewer request: not again on a re-render or a preset change, nor after an answer`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > opens the Create surface before acting on an answer given while the form is out of sight, such as after the window narrowed`
  - vitest: `apps/web/src/components/retouch/RetouchEntryDialog.test.tsx > RetouchEntryDialog > asks to paint a mask or extend, with Cancel on the left, Extend in the middle and Paint mask on the right with the initial focus`
  - vitest: `apps/web/src/components/retouch/RetouchEntryDialog.test.tsx > RetouchEntryDialog > Paint mask and Extend… each call their own handler only`
  - vitest: `apps/web/src/components/retouch/RetouchEntryDialog.test.tsx > RetouchEntryDialog > Cancel, the close button and Escape all close it without choosing`
  - vitest: `apps/web/src/components/retouch/RetouchEntryDialog.test.tsx > RetouchEntryDialog > says it in Traditional Chinese`
  - vitest: `apps/web/src/components/GeneratePanelLocale.test.tsx > create form notices and errors in Traditional Chinese > a failed preset load, an empty deployment and the size and retouch reasons are translated`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > opens the Create drawer when a job is reused, a source image is used, or a viewer Retouch is refused`
  - vitest: `apps/web/src/components/CreateSheet.test.tsx > Create panel > opens for Reuse settings and for Use as source image from the viewer`

- Below 48em the viewer's Retouch stands in the details sheet's strip, after the handle, so it is in view and does what the details' Retouch did with the sheet collapsed: it sends the image shown to the panel and closes the viewer, and the panel opens the create drawer and the question as above. It keeps the details' rules: it is offered for a succeeded job's image only, its name says which image, “Retouch image 2” / 「修圖（第 2 張）」, and while an action is under way it is unavailable by `aria-disabled` and ignores a press. The details leave their own Retouch out below 48em, so the viewer has one; from 48em it stays in the details beside the image and there is no strip. The strip is as tall as the handle alone, so the image keeps its space: at 390×844 the image canvas measured 358 × 588.4 px from y = 187.6 with the strip, as without Retouch. That the button lies inside the strip and the viewport, that the strip is as tall as the handle, and the canvas's size are measured only by the browser layout check (see the browser-check intent).
  The owner, told that a UI review found that Retouch sat inside the phone viewer's collapsed Details sheet, one tap more to reach the editor, and that a persistent Retouch changes the phone sheet that showed only the Details handle when collapsed, answered 「照建議」. It replaces that strip of the handle alone, which followed the owner's 「y」 to a sheet that normally shows only a small strip (see the web intent's sheet item).
  This is a coordinator call, not an owner decision: the strip as Retouch's place, its look as the details' light button, one Retouch per viewer, and keeping Use as source and Detail in the details.
  The strip is the only part of the sheet in view while it is collapsed, and placing Retouch in it adds no row, where a bar of its own under the sheet would take height from the image. Two Retouch buttons of one name in an expanded sheet would be heard twice and could not be told apart. Retouch is the action the review found one tap too far; Use as source and Detail open the form or a dialog of their own and still need the details' context, so a strip that held them all would crowd the handle at 390 px.
  - vitest: `apps/web/src/components/GalleryImageViewer.phoneRetouch.test.tsx > the phone viewer's Retouch > stands beside the collapsed sheet's handle and asks what to do with the image shown, then Paint mask opens the mask editor for it`
  - vitest: `apps/web/src/components/GalleryImageViewer.retouch.test.tsx > GalleryImageViewer Retouch on a phone > stands beside the collapsed sheet's handle, does what the details' Retouch did, and the expanded details hold no second one`
  - vitest: `apps/web/src/components/GalleryImageViewer.retouch.test.tsx > GalleryImageViewer Retouch on a phone > is not offered for a job that did not succeed, on a phone as in the details`
  - vitest: `apps/web/src/components/GalleryImageViewer.retouch.test.tsx > GalleryImageViewer Retouch on a phone > stays in the details beside the image from 48em, with no strip`
- A viewer Retouch request is handled once: after presets load if needed, and not again when the selected preset or reused job changes. Reuse after opening or cancelling the viewer editor restores the reused job's own mode, source, mask and strength.
  This is a coordinator call, not an owner decision.
  The viewer request is a one-shot action; unrelated form state updates must not replay it over newer user choices. Changing presets while Retouch is active preserves its source, mask and chosen strength.
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > keeps the viewer retouch source, mask, strength, and closed editor when the preset changes`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > restores a reused Retouch job after cancelling the viewer mask editor`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > applies a viewer Retouch request once after presets finish loading`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > restores Create mode, source, and size when reusing an ordinary job after viewer Retouch`

- Closing the lazy-loaded mask editor returns focus to the Paint mask button that opened it, on every path:
  a viewer Retouch opens the editor from the entry question's Paint mask, which first puts focus on the
  form's own Paint mask button, so there is one rule and not a second one for the viewer's tile (owner D8
  made the question the way in; this focus rule follows it as a coordinator call). If the window crossed 64em while the question was open, so that the form's surface closed, answering it first opens the Create surface and, once the drawer has put its own focus on its Close button, focuses Paint mask, so focus never falls to the page body. OpenAfterMount
  focuses the current opener before the lazy modal opens so Mantine records its return-focus target;
  the phone top-bar drawer case needs this generic setup after its lazy mount. The mask editor has no
  surface-specific pre-open focus callback or app-specific exit handler. This is a coordinator call,
  not an owner decision. The browser layout check in `intent/browser-check.md` holds both Paint mask
  close methods and the viewer-Retouch path through the question, including the slowed-CPU Retouch case. Its unit focus test
  uses a real React.lazy modal to exercise the generic pre-open focus setup, but does not exercise
  the mask editor itself.
  - vitest: `apps/web/src/components/LazySurface.test.tsx > lazy surface focus > opens the real lazy modal with focus inside on its first and second open`

- The pure mask buffer paints radial hardness falloff, erases proportionally, spaces interpolated stamps no farther than one quarter radius, reports coverage from a running pixel sum, returns the dirty rectangle for edits, supports invert and clear, and keeps undo and redo history to thirty touched-tile actions.
  This is a coordinator call, not an owner decision.
  A running sum avoids rescanning the image, dirty bounds isolate overlay updates, and per-action tile snapshots bound history storage to touched areas.
  - vitest: `apps/web/src/components/retouch/maskModel.test.ts > MaskBuffer > applies linear, soft, and hard brush falloff`
  - vitest: `apps/web/src/components/retouch/maskModel.test.ts > MaskBuffer > erases proportionally to the brush falloff`
  - vitest: `apps/web/src/components/retouch/maskModel.test.ts > MaskBuffer > spaces interpolated brush stamps closely enough to leave no gaps`
  - vitest: `apps/web/src/components/retouch/maskModel.test.ts > MaskBuffer > keeps a pointer drag as one dirty-rectangle history action`
  - vitest: `apps/web/src/components/retouch/maskModel.test.ts > MaskBuffer > inverts and clears while reporting painted coverage`
  - vitest: `apps/web/src/components/retouch/maskModel.test.ts > MaskBuffer > undoes and redoes edits, drops the redo branch, and caps history at thirty patches`
  - vitest: `apps/web/src/components/retouch/maskModel.test.ts > MaskBuffer > reports a tight dirty rectangle for a stamp`
  - vitest: `apps/web/src/components/retouch/maskModel.test.ts > MaskBuffer > keeps running coverage equal to a full sum through edits and history`
  - vitest: `apps/web/src/components/retouch/maskModel.test.ts > MaskBuffer > stores largest-brush long-stroke history as touched tiles and restores exact pixels`

- The full-screen mask editor uses a native canvas, caps the working image at 2048 pixels on its long side without upscaling, loads an earlier mask, supports pointer painting and toolbar edits, blocks empty masks, and exports a grayscale PNG through `toBlob`. Its drawing surface sets `touch-action: none`, so a finger paints instead of scrolling or zooming the page. It retains one overlay image, redraws only the changed rectangle during a stroke, and batches coverage and history status by animation frame and at pointer up. A brush outline tracks mouse and pen at the displayed brush diameter and hides for touch, panning and pointer leave. Toolbar slider labels stay grouped with their sliders; wrapped controls have 36-pixel minimum targets.
  This is a coordinator call, not an owner decision.
  Partial overlay work keeps pointer movement proportional to the edited area, while grouped controls remain usable on narrow screens.
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor canvas interaction > paints through pointer events and exports a PNG blob with coverage`
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor canvas interaction > undoes a drag and blocks export while the mask is empty`
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor canvas interaction > loads an initial mask onto the working canvas`
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor canvas interaction > caps the working size at 2048 pixels and never upscales`
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor canvas interaction > updates only a stroke segment's dirty overlay and batches status until animation frame or pointer up`
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor canvas interaction > sizes the brush cursor from brush size and zoom and hides it for touch, pan, and leave`
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor canvas interaction > keeps toolbar sliders grouped and actions marked for wrapped touch targets`
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor canvas interaction > keeps the drawing surface free of browser touch gestures so a finger paints instead of scrolling`

- The mask editor asks before it throws strokes away. Escape, its close button and Cancel, when the mask has been edited since the editor opened (its history is not empty, or a stroke is under way), open a confirmation instead of closing: “Discard this mask?” / 「要捨棄這個遮罩嗎？」, saying that strokes not saved with Done will be lost, with “Keep editing” / 「繼續編輯」 on the left, the default style and the initial focus (`data-autofocus`), and “Discard mask” / 「捨棄遮罩」 on the right, in red. Keep editing, Escape and the question's close button return to the editor, with focus on its Cancel button, not on the page; Discard mask closes the editor as Cancel did. Escape is handled by the editor alone and neither Mantine modal listens for it, because both listen on the window and the question, mounted inside the editor, saw the editor's Escape after the state it set and closed at once, so in a browser Escape did nothing; one key press now either asks, or closes the question and keeps editing, never both, and the repeats of a held Escape are not new presses, so the question does not flicker. That in a browser Escape asks and a second Escape keeps editing with focus inside the editor is measured only by the browser layout check (see the browser-check intent). A mask that was not edited, or whose strokes were all undone, closes at once as before. Ctrl/⌘+Z undoes and Ctrl/⌘+Shift+Z and Ctrl+Y redo, as the Undo and Redo buttons do; they do nothing while typing in a field, while a stroke is under way or while the question is open.
  This is a coordinator call, not an owner decision, under the owner's 2026-12-08 decision D2; the dialog is the app's confirm dialog: safe left focused, destructive right red.
  Escape threw the mask away with no way back and a mask is minutes of careful brushing; a confirmation only where something would be lost leaves the common open-and-close cheap, and the question follows the layout of the queue's confirmations.
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor leaving and keyboard history > Escape, the close button and Cancel leave an untouched mask at once`
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor leaving and keyboard history > with strokes drawn, Escape, the close button and Cancel ask first, keeping the mask is the default and discarding closes`
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor leaving and keyboard history > a held Escape, whose repeats are not new presses, asks once and leaves the question open`
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor leaving and keyboard history > a mask whose strokes were all undone closes without asking`
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor leaving and keyboard history > Ctrl+Z and Cmd+Z undo, Ctrl+Shift+Z, Cmd+Shift+Z and Ctrl+Y redo`
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor leaving and keyboard history > the history shortcuts leave a field's own undo alone, wait for a stroke to end and stand still under the question`
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor leaving and keyboard history > asks in Traditional Chinese when the language is`

- The client exposes the upload and earlier mask request type and builds the configured API URL for a job mask.
  This is a coordinator call, not an owner decision.
  Reuse loads the stored mask from the API's own origin, like the stored source image.
  - vitest: `apps/web/src/api/client.retouch.test.ts > retouch api client > types mask uploads and builds an encoded mask URL at the configured api base`

- The owner answered the coordinator's proposal for an Extend dialog that enlarges a Retouch image and prepares a mask to make room for a second character with 「加」.
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > extends a Retouch source into uploads, replaces its mask, and selects Replace strength`

- The owner answered 「之後的工作開始記錄 (Recommended)」 for recording that a Retouch source came from
  Extend. The create form sends `settings.source_origin: "extend"` only while the current
  Retouch source is the image the Extend dialog handed over: choosing another file, removing
  the source, a viewer Retouch or a reuse that brings another source clears it. Reusing a job
  that recorded it restores it with that job's own stored source, which is the extended image;
  reusing any other job does not. Without an Extend source the request is unchanged, and the
  field does not depend on the language.
  The origin belongs to one source image, so it must end when that image is no longer the one
  being sent.
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > records the Extend origin while the extended image is the source and drops it once the source is replaced or removed`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > drops the Extend origin when a viewer Retouch replaces the extended source`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > reuse restores the Extend origin with that job's own extended source, and only for a job that recorded it`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > a reuse in the same panel restores the Extend origin of a job that recorded it`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > a reuse in the same panel that brings another source clears an Extend origin`
  - vitest: `apps/web/src/components/retouch/request.test.ts > buildRetouchRequest > adds source_origin last only for an Extend source and otherwise leaves the settings unchanged`
  - vitest: `apps/web/src/components/GeneratePanelRetouchLocale.test.tsx > job requests in each language > an extended Retouch source records the same Extend origin in English and in Traditional Chinese`

- Extension geometry adds the requested width or height on the selected side, offsets the original only for Left and Top, and reports the source and extended sizes against the 8192-pixel side and 24-megapixel limits; amounts are bounded from 8 to 4096 pixels.
  This is a coordinator call, not an owner decision.
  Keeping the geometry independent of canvas drawing makes side placement and API size limits deterministic.
  - vitest: `apps/web/src/components/retouch/extendGeometry.test.ts > extensionGeometry > positions the original for every side and percent or pixel amount`
  - vitest: `apps/web/src/components/retouch/extendGeometry.test.ts > extensionGeometry > accepts exact side and pixel boundaries and explains every overflow`

- An extension mask is opaque across the new strip and fades linearly from 255 to 0 through the selected overlap band of 0 to 128 pixels inside the original; a zero-pixel blend leaves a hard edge, and coverage is the mean grayscale value.
  This is a coordinator call, not an owner decision.
  The mask marks new pixels for repaint and tapers its boundary into the original for blending.
  - vitest: `apps/web/src/components/retouch/extendGeometry.test.ts > extensionGeometry > paints each new strip and a linear overlap band, with hard-edge and coverage results`
  - vitest: `apps/web/src/components/retouch/extendGeometry.test.ts > extensionGeometry > accepts a blend from 0 to 128 and rejects anything else`

- The Extend dialog previews a stretched edge continuation, draws that edge plainly before its blurred copy and draws the original last, keeps side, percentage and pixel controls synchronized, shows output dimensions and live limit reasons, exports an extended PNG and grayscale mask, rejects an encoded image over 8 MiB, and closes without applying on Cancel or Escape. An existing mask is replaced when the result is applied.
  This is a coordinator call, not an owner decision.
  The fake-context draw-order test holds this sequence; an opaque base fills the blur's fading border, and drawing the original last preserves its pixels.
  - vitest: `apps/web/src/components/retouch/ExtendDialog.test.tsx > ExtendDialog > shows defaults and keeps side, percentage buttons, pixels, blend, and size in sync`
  - vitest: `apps/web/src/components/retouch/ExtendDialog.test.tsx > ExtendDialog > disables Apply with a visible reason for side and megapixel limits`
  - vitest: `apps/web/src/components/retouch/ExtendDialog.test.tsx > ExtendDialog > exports the original last, an extended PNG File, and a grayscale mask with coverage`
  - vitest: `apps/web/src/components/retouch/ExtendDialog.test.tsx > ExtendDialog > draws the stretched edge and original without filter support`
  - vitest: `apps/web/src/components/retouch/ExtendDialog.test.tsx > ExtendDialog > draws the original at the new offset for Left and Top`
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > tells the Extend dialog whether a mask already exists`
  - vitest: `apps/web/src/components/retouch/ExtendDialog.test.tsx > ExtendDialog > reports an oversized PNG and lets Cancel or Escape close without applying`

- Applying Extend makes the generated PNG the Retouch upload source, replaces the mask with its upload and coverage, selects strength 1.0, and submits both uploads through the existing Retouch request.
  This is a coordinator call, not an owner decision.
  The empty strip needs full repaint, while keeping the result in the existing upload path avoids changing request handling.
  - vitest: `apps/web/src/components/GeneratePanel.retouch.test.tsx > GeneratePanel Retouch mode > extends a Retouch source into uploads, replaces its mask, and selects Replace strength`

- The Retouch block (the “Source & mask” / 「來源與遮罩」 heading of its section, its source picker, Choose image, Extend…, the source line, Remove source, Paint mask, the mask line and note, Strength with its choices, the strength value and its allowed range, the mask detail option, its (?) and its settings, and the errors), the mask editor (its title and close button, the tools, the brush size and hardness, Undo, Redo, Clear, Invert, the zoom controls, Overlay, the status lines, the load errors, Cancel and Done) and the Extend dialog (its title and close button, the sides, the amount presets, Pixels, Blend, the size line, the preview's name, the notes, the limit reasons, the export errors, Cancel and Apply) take every built-in string, including aria-labels and alt text, from the en and zh-Hant catalogs. A chosen file's name is shown as it is, and limits keep their digits (8192 px, 24 MP). Load errors, limit reasons and export errors are kept as catalog keys and formatted when they render, so a language switch changes them on screen. The editor's and the dialog's close buttons are named “Close” / 「關閉」 where they had no name before, and an unexpected export failure shows “Unable to export the extended image.” / 「無法匯出擴圖後的圖片。」 instead of the error's own English text. The pixel amount field is named with its visible label first, “Pixels to extend” / 「像素（擴展量）」, where it was named “Extension amount”, because speech-input users say the label they see (WCAG 2.5.3, label in name); every other English string is unchanged.
  The owner approved a plan that translates the screens one by one, with the create form and the retouch screens as the last of them, and answered 「y」 to a table of UX recommendations that included translating built-in labels and never translating user-given names.
  Built-in labels are interface text and follow the language, while a file the user chose keeps its name; a message formatted once would stay in the old language after a switch.
  - vitest: `apps/web/src/components/retouch/RetouchLocale.test.tsx > retouch screens in Traditional Chinese > the Retouch block without a source is translated`
  - vitest: `apps/web/src/components/GeneratePanelLocale.test.tsx > create form notices and errors in Traditional Chinese > a failed preset load, an empty deployment and the size and retouch reasons are translated`
  - vitest: `apps/web/src/components/GeneratePanel.maskDetail.test.tsx > GeneratePanel mask detail > names the option and its settings in Traditional Chinese and sends the same request`
  - vitest: `apps/web/src/components/retouch/RetouchLocale.test.tsx > retouch screens in Traditional Chinese > the Retouch block with a source and a mask is translated and keeps the file name`
  - vitest: `apps/web/src/components/retouch/RetouchLocale.test.tsx > retouch screens in Traditional Chinese > the mask editor's tools, status and actions are translated`
  - vitest: `apps/web/src/components/retouch/RetouchLocale.test.tsx > retouch screens in Traditional Chinese > the Extend dialog's sides, amounts, size line and notes are translated`
  - vitest: `apps/web/src/components/retouch/RetouchLocale.test.tsx > retouch screens in Traditional Chinese > the Extend dialog's limit reasons and export error are translated and limits keep their digits`
  - vitest: `apps/web/src/components/retouch/RetouchLocale.test.tsx > retouch messages across a language switch > a mask editor load error and Extend limit reasons already on screen follow a language switch`
  - vitest: `apps/web/src/components/retouch/RetouchLocale.test.tsx > Extend export failures in each language > an unexpected export failure shows the translated fallback, not the error's own text`
  - vitest: `apps/web/src/components/retouch/extendGeometry.test.ts > extensionGeometry > accepts exact side and pixel boundaries and explains every overflow`
- The image viewer offers “Detail” / 「細修」 beside Retouch for the image shown of a succeeded
  job, following the owner's answer 「兩種都要 (Recommended)」 that detail runs on an existing image
  as a new job, as Retouch does. It opens a small form with the detector, denoise and threshold at
  the job's preset's settings; its Detail posts `POST /jobs` with the preset's detail workflow, the
  image as the source reference, the job's recorded prompts, seed, steps and cfg, the preset's
  detail params for steps and cfg the job did not record, the chosen detail steps and the job's
  settings with `mode: detail`, or plain ones when it recorded
  none. The created job joins the Generate panel's queue and the viewer closes; a refused request
  keeps the form open with the api's reason.
  The form, its request and what follows it are a coordinator call, not an owner decision.
  Taking the steps and cfg the image was made with redraws its regions as it was sampled; the
  preset's values are only the fallback for a job that did not record them.
  - vitest: `apps/web/src/components/GalleryImageViewer.detail.test.tsx > GalleryImageViewer Detail action > opens a form with the preset's settings and submits a detail job for the shown image`
  - vitest: `apps/web/src/components/GalleryImageViewer.detail.test.tsx > GalleryImageViewer Detail action > takes the preset's steps and cfg for a job that recorded none`
  - vitest: `apps/web/src/components/GalleryImageViewer.detail.test.tsx > GalleryImageViewer Detail action > keeps the form open with the api's reason when the job is refused`
  - vitest: `apps/web/src/components/GeneratePanel.detail.test.tsx > GeneratePanel Detail switch > follows a job created elsewhere, such as the viewer's detail job, in its queue`
- The viewer's Detail form edits its steps as the Generate panel does, starting from one step, and
  posts them in order as the request's `detail`, with no step setting in `inputs`.
  This is a coordinator call, not an owner decision, beyond the steps themselves: asked whether
  several detail steps should be built into region detail now, the owner answered 「併進…一起做」.
  - vitest: `apps/web/src/components/GalleryImageViewer.detail.test.tsx > GalleryImageViewer detail steps > submits every step of the form in order as the detail job's steps`
  - vitest: `apps/web/src/components/GalleryImageViewer.detail.test.tsx > GalleryImageViewer Detail action > opens a form with the preset's settings and submits a detail job for the shown image`
- The Detail action is hidden until some enabled preset has a detail workflow; for a job whose
  preset has none, it is marked unavailable with `aria-disabled`, as the viewer's busy actions are,
  stays focusable and names the reason under the actions as its description, and a press does
  nothing.
  This is a coordinator call, not an owner decision.
  A studio without detail set up shows nothing new, while a studio with it says why one job
  cannot be detailed instead of leaving the user to guess; a disabled button would drop out of the
  keyboard order and take its reason with it.
  - vitest: `apps/web/src/components/GalleryImageViewer.detail.test.tsx > GalleryImageViewer Detail action > is hidden until some preset has a detail workflow`
  - vitest: `apps/web/src/components/GalleryImageViewer.detail.test.tsx > GalleryImageViewer Detail action > is disabled with its reason for a job whose preset has no detail workflow`
- Retouch, where the mask is painted in the Generate panel and where the viewer's Retouch hands
  its image, offers “Enlarge and redraw the masked area” / 「放大重畫遮罩區」 when the selected
  preset has a mask detail workflow, and only then; switched on, Generate sends a mask detail job
  that redraws the painted area enlarged instead of an inpaint. Offered running detector detail
  after an inpaint or using the painted mask as the detail region, the owner answered 「第二種」.
  - vitest: `apps/web/src/components/GeneratePanel.maskDetail.test.tsx > GeneratePanel mask detail > offers the option in Retouch only for a preset with a mask detail workflow, off by default`
  - vitest: `apps/web/src/components/GeneratePanel.maskDetail.test.tsx > GeneratePanel mask detail > submits a mask detail job with its workflow, params and settings instead of an inpaint`
  - vitest: `apps/web/src/components/GeneratePanel.maskDetail.test.tsx > GeneratePanel mask detail > names the option and its settings in Traditional Chinese and sends the same request`
- The option is a switch under the mask lines, off by default, named by its label and
  described by one line. Switched on, it shows the preset's “Denoise” / 「重繪幅度」, “Context” /
  「周邊範圍」 (the crop factor) and, when the workflow has one, “Edge blend” / 「邊緣融合」 (the
  feather) as sliders at the preset's defaults and bounds, in place of the inpaint strength. Each
  value is in its label, and each thumb is named for a screen reader, described by the line under
  its slider through `aria-describedby` and 24 px tall. Context's line says that the area and its
  context are enlarged within a size limit, about 1024 px in the template, so a larger context
  leaves less room to enlarge the area. Generate
  then sends the preset's mask detail workflow with its params and those settings, a feather only
  to a workflow that has one and no guide size, and the source, mask, prompts and
  `settings.mode: "retouch"` an inpaint sends; switched off, the request is the inpaint as before.
  A viewer Retouch starts with it off at the preset's settings. While the source is the image
  Extend handed over, the option is off and disabled, its line naming why, and a mask detail
  request never records `source_origin`. A preset change keeps it on with the new preset's
  settings, and a preset without mask detail turns it off. Reuse settings of a mask detail job
  turns it on with its recorded settings, each within the preset's bounds, and that job's source
  and mask.
  This is a coordinator call, not an owner decision.
  Off by default keeps Retouch an inpaint unless asked. Mask detail has its own denoise, so the
  inpaint strength beside it would mislead. DetailerForEach fits the area with its context into
  the template's `max_size` of 1024, so the guide size changes nothing over most of its range and
  is left to the workflow, as region detail leaves it. Sliders as Detail's move by arrow keys,
  mouse and touch alike, and Mantine reads a slider's name from its thumb, which is what takes
  focus; 24 px is WCAG 2.5.8's minimum target. Extend's new strip needs a full repaint, which an
  enlarged redraw of it would not give, and a disabled switch says so rather than flipping off
  unexplained. A preset without mask detail turning it off keeps it from coming back on unasked.
  The setting names say what each does rather than Impact Pack's terms.
  - vitest: `apps/web/src/components/GeneratePanel.maskDetail.test.tsx > GeneratePanel mask detail > shows the preset's settings when on, in place of the inpaint strength`
  - vitest: `apps/web/src/components/GeneratePanel.maskDetail.test.tsx > GeneratePanel mask detail > leaves out Edge blend for a workflow without feather`
  - vitest: `apps/web/src/components/GeneratePanel.maskDetail.test.tsx > GeneratePanel mask detail > submits a mask detail job with its workflow, params and settings instead of an inpaint`
  - vitest: `apps/web/src/components/GeneratePanel.maskDetail.test.tsx > GeneratePanel mask detail > sends the inpaint exactly as before while the option is off or turned off again`
  - vitest: `apps/web/src/components/GeneratePanel.maskDetail.test.tsx > GeneratePanel mask detail > reuse turns the option back on with a mask detail job's settings, source and mask, and leaves it off for an inpaint`
  - vitest: `apps/web/src/components/GeneratePanel.maskDetail.test.tsx > GeneratePanel mask detail > a viewer Retouch starts with the option off and the preset's settings`
  - vitest: `apps/web/src/components/GeneratePanel.maskDetail.test.tsx > GeneratePanel mask detail > is off and unavailable, with its reason, while the source is an extended image`
  - vitest: `apps/web/src/components/GeneratePanel.maskDetail.test.tsx > GeneratePanel mask detail > keeps the option on across a preset change and takes the new preset's settings`
  - vitest: `apps/web/src/components/GeneratePanel.maskDetail.test.tsx > GeneratePanel mask detail > is turned off by a preset without mask detail, so it never comes back already on`
  - vitest: `apps/web/src/components/retouch/request.test.ts > mask detail requests > never records the Extend origin for a mask detail job`
  - vitest: `apps/web/src/components/retouch/request.test.ts > mask detail requests > runs the mask detail workflow with its own params and settings, and the inpaint without them`
  - vitest: `apps/web/src/components/retouch/request.test.ts > mask detail requests > sends no feather for a workflow without one, and refuses mask detail for a preset without it`
  - vitest: `apps/web/src/components/retouch/request.test.ts > mask detail requests > restores a recorded mask detail within the preset's bounds, and none for another workflow or no record`

## Unobserved

- A headless Chromium run on stubbed API answers and a synthetic opaque image (a script outside the repository, run on 2026-10-26) applied four chained extensions (Right, Left, Top and Bottom, with different amounts and blends) and decoded every exported PNG and mask: each extended image was opaque in every pixel, every pixel of the image being extended was kept exactly, the new strip and the overlap band matched the stated geometry, the masks were grayscale and opaque, and each request carried an upload source and an upload mask with strength 1 in Retouch mode; the preview fitted inside a 390-pixel viewport and Escape closed the dialog. Other browsers (including any without `CanvasRenderingContext2D.filter`), source images that are themselves transparent, extensions near the 8192-pixel and 24-megapixel limits and how a real model fills the new strip remain unobserved, and the fake canvas context checks draw ordering and grayscale mask pixels without establishing browser canvas output.
  This is a coordinator call, not an owner decision.
  The browser check covers canvas output and encoded bytes that jsdom does not produce.
  Direction: misses; repeat in other browsers and with a real model on a running stack.
  - vitest: `apps/web/src/components/retouch/ExtendDialog.test.tsx > ExtendDialog > exports the original last, an extended PNG File, and a grayscale mask with coverage`
  - vitest: `apps/web/src/components/retouch/ExtendDialog.test.tsx > ExtendDialog > draws the stretched edge and original without filter support`

- A headless Chromium run on stubbed API answers (a script outside the repository, run on 2026-10-26) decoded the exported gray PNG, found the stroke and dot pixels at the expected places after zoom and pan, exercised undo, redo, the empty-mask block and the stored-mask load, and painted with simulated touch events without scrolling the page. Real touch devices, other browsers and other zoom levels remain unobserved, and the fake-context tests here do not independently establish those native results.
  This is a coordinator call, not an owner decision.
  The browser check covers rendering and input paths that jsdom does not implement.
  Direction: misses.
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor canvas interaction > paints through pointer events and exports a PNG blob with coverage`
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor canvas interaction > loads an initial mask onto the working canvas`

- Pointer-move cost and the phone toolbar layout were measured once in headless Chromium without a GPU on 2026-10-26: the model and handler work for 60 moves took 4 to 9 milliseconds in the page, drawing added about 1 millisecond per move over the harness's own mouse-move cost at 832×1216 and about 25 milliseconds per move at 2048×1536 (software painting), and the 390-pixel toolbar wrapped without horizontal scroll; hardware-accelerated browsers, real devices and other widths remain unobserved.
  This is a coordinator call, not an owner decision.
  jsdom tests do not measure browser event timing or compute the phone layout.
  Direction: misses; repeat the measurement on a GPU-backed browser and on a phone.
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor canvas interaction > paints through pointer events and exports a PNG blob with coverage`
  - vitest: `apps/web/src/components/retouch/MaskEditor.test.tsx > MaskEditor canvas interaction > keeps toolbar sliders grouped and actions marked for wrapped touch targets`
