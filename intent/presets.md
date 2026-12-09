# Generation presets
format: 1
subject: presets/*.yaml
subject: apps/api/src/waifu_api/presets.py
subject: apps/api/src/waifu_api/required_models.py
subject: apps/api/src/waifu_api/job_responses.py
subject: apps/api/src/waifu_api/job_routes.py
subject: apps/api/tests/test_detail.py
subject: compose.yaml
subject: apps/web/src/components/GeneratePanel.tsx
subject: apps/web/src/components/generate/useReuseRestore.ts
subject: apps/web/src/components/generate/useCreateSubmit.ts
subject: apps/web/src/components/generate/seedPlan.ts
subject: apps/web/src/components/generate/seedPlan.test.ts
subject: apps/web/src/components/generate/useReuseRestore.test.ts
subject: apps/web/src/components/generate/submitHelpers.ts
subject: apps/web/src/components/generate/contentLevel.ts
subject: apps/web/src/components/generate/reuseHelpers.ts
subject: apps/web/src/components/generate/sourceHelpers.ts
subject: apps/web/src/components/queue/useActiveJobs.ts
subject: apps/web/src/components/queue/useQueueCancel.ts
subject: apps/web/src/components/queue/QueueCancelDialogs.tsx
subject: apps/web/src/components/generate/RepeatSubmitDialog.tsx
subject: apps/web/src/components/generate/ModeModelSection.tsx
subject: apps/web/src/components/generate/SettingsSection.tsx
subject: apps/web/src/components/GeneratePanel.test.tsx

## Commitments
- A preset may declare LoRAs with model and CLIP strengths, following the owner adoption
  「照建議」.
  - pytest: `apps/api/tests/test_presets.py::test_preset_loras_load_with_strengths`
  - pytest: `apps/api/tests/test_presets.py::test_preset_lora_preserves_nullable_lock_hash`
- Preset YAML must declare `loras` as a list of entries, and each entry rejects unknown keys.
  Invalid declarations fail startup with the preset path and validation detail.
  This is a coordinator call, not an owner decision.
  - pytest: `apps/api/tests/test_presets.py::test_lora_yaml_rejects_unknown_entry_keys_and_mapping`
- Every LoRA named by a preset is a filename in the effective merged `models.lock.yaml` and its lock row has
  `kind: lora`.
  This is a coordinator call, not an owner decision.
  The preset loader needs the lock's license, source and hash for LoRAs just as it does for
  checkpoints.
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_unlocked_lora`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_non_lora_lock_entry`
  - pytest: `apps/api/tests/test_config_layers.py::test_full_user_layer_flows_through_api_required_models_and_helper_main`
- A preset LoRA lock row lists the preset's txt2img workflow and each configured img2img or
  inpaint workflow in `required_by`.
  This is a coordinator call, not an owner decision.
  Requiring every declared consumer keeps a preset's LoRAs consistent with the lock inventory.
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_lora_missing_required_workflow`
  - pytest: `apps/api/tests/test_presets.py::test_inpaint_preset_loras_require_and_use_the_workflow_chain`
- Every workflow named by a preset that declares LoRAs has a `lora_chain` in its contract.
  This is a coordinator call, not an owner decision.
  The loader can only build the preset's chain where the workflow declares its sources and targets.
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_lora_workflow_without_chain`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_lora_img2img_without_chain`
- A preset may declare at most four LoRAs and may not repeat a LoRA name.
  This is a coordinator call, not an owner decision.
  A small bound limits each generated prompt's added model loaders, and duplicate filenames
  would make their order and recorded strengths ambiguous.
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_more_than_four_loras`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_repeated_lora_name`
- Rating now lives only in per-preset data as an adapter, following
  「Adapter 形式 (Recommended)」. The reason for keeping model tags out of the shared
  level and the ordinary preset tags remains
  「生成內容傾向先擱置，避免破壞模型可抽換的願景，現在動會耦合」.
  - pytest: `apps/api/tests/test_presets.py::test_get_presets_rating_adapter`
  - pytest: `apps/api/tests/test_presets.py::test_synthetic_rating_adapter_variants_load_from_temporary_preset`
- The default content level on first use is Safe, following 「Safe」.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > defaults to Safe with exact caption and tags last without rating chips or job metadata`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > starts at Safe on first use, for an unknown stored level, and when storage is blocked`
- This browser remembers the content level the user last chose in the Content control, and a
  fresh page load starts at that level. With nothing saved, a saved value that is not one of
  the three levels, or blocked storage, it starts at Safe. Structured reuse restores a recorded
  content level, or restores the reused no-tags state when a mapped preset has a null rating;
  reusing a legacy job without settings restores the reused no-tags state, with Safe as the
  level underneath. Reuse does not change the saved level.
  The owner answered 「記住上次的選擇 (Recommended)」 when asked how to change starting at
  Safe each time, which the owner had called 「有點讓人困擾」; first use stays at the earlier
  choice of Safe. Not saving on reuse is a coordinator call: a reused level belongs to that
  job's record. Structured job settings preserve whether rating tags were added and the
  selected level when one was recorded.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > restores the level last chosen in this browser after a remount`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > starts at Safe on first use, for an unknown stored level, and when storage is blocked`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > reuse restores the recorded level without changing the saved choice`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > restores structured fields and reports edited, deleted, and unchecked groups`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > restores a null rating as the reused no-tags state on a mapped preset`
- The shared levels are safe, sensitive and unrestricted; unrestricted implicitly adds no tags
  and cannot be declared in a mapping. A non-empty rating map must declare safe;
  safe: {} is allowed and means no tags. Style and negative lists are optional and contain
  non-empty strings; mapping tags must be absent from both ordinary tag lists. Invalid
  preset data fails startup with the preset path and validation detail.
  This is a coordinator call, not an owner decision.
  A small level vocabulary lets each preset define its own tag language through the adapter.
  Requiring safe makes each mapped preset explicitly define the default level, even
  when it adds no tags.
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_invalid_rating`
  - pytest: `apps/api/tests/test_presets.py::test_rating_fields_are_optional`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_rating_without_safe`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > chooses Sensitive and Unrestricted and lists exactly their additions`
- Reuse of structured settings with a recorded level restores that level with the normal rating caption and additions. A null rating with a mapped preset restores the legacy "reused: no tags added; any rating tags in the reused prompt are kept" caption and suppression. Reuse of a job without settings keeps that same legacy state, resets the underlying level to Safe, and exits suppression at Safe on a preset change or at the chosen level on an explicit level choice.
  This is a coordinator call, not an owner decision.
  A null rating records that the submitted prompt received no rating additions, so reuse must not add them again; an explicit level choice exits suppression using the selected adapter.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > restores structured fields and reports edited, deleted, and unchecked groups`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > restores a null rating as the reused no-tags state on a mapped preset`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel structured settings > records a null rating and hides the content controls without a rating map`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > suppresses additions on both reuse paths and exits on an explicit level or preset choice`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > keeps reuse suppression when presets arrive late`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > clearing an unmapped preset after reuse hides Content and reselecting starts at Safe`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > presets Retry after reuse preserves the no-tags state and recorded prompts`
- The caption lists the exact positive and negative additions and says "adds tags; not a filter".
  This is a coordinator call, not an owner decision.
  Users need to see what text the adapter adds without mistaking it for a guarantee.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > defaults to Safe with exact caption and tags last without rating chips or job metadata`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > chooses Sensitive and Unrestricted and lists exactly their additions`
- Content controls are visible only for selected presets with a rating map; a selected
  preset without a map shows the line below. With no selection, the Content area is hidden,
  and ordinary preset changes keep the chosen level.
  This is a coordinator call, not an owner decision.
  A model without declared tag meanings cannot supply an adapter for the shared level.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > keeps the level across presets and distinguishes mapped, unmapped, and no selection`
- For a selected preset without a rating map, the Content place shows "This model has no
  content control" and adds no tags, following the owner adoption 「照建議」.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > keeps the level across presets and distinguishes mapped, unmapped, and no selection`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > shows the rating controls for a mapped preset`
- After reuse, the line remains visible for an unmapped preset and disappears with that
  preset when it is cleared; with no selected preset, the line is hidden.
  This is a coordinator call, not an owner decision.
  The line belongs to the selected preset, so it follows the preset that reuse selects and
  disappears with it.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > clearing an unmapped preset after reuse hides Content and reselecting starts at Safe`
- Rating style tags follow free text and style chips; rating negatives follow negative chips.
  Comma-space joins skip empty parts, and rating tags are not chips.
  This is a coordinator call, not an owner decision.
  The existing join order gives the user's subject priority, with adapter additions last.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > defaults to Safe with exact caption and tags last without rating chips or job metadata`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > skips empty prompt parts and accepts optional level lists`
- The selected preset's licence, model card link and LoRA details appear in a Preset information popover that switches with the selected preset,
  following the owner's question 「UI是否應該加一個會切換的preset授權提示」.
  This is a coordinator call, not an owner decision.
  The licence belongs to the preset, and grouping details behind an info button leaves the model field compact.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel model licence > shows the selected licence and safe model card link and switches both`
- The licence and model card URL come from `models.lock.yaml` through `GET /presets`.
  This is a coordinator call, not an owner decision.
  One source keeps the notice from drifting from the lock.
  - pytest: `apps/api/tests/test_presets.py::test_get_presets_licence_and_card_match_each_enabled_checkpoint`
  - pytest: `apps/api/tests/test_presets.py::test_get_presets_reflects_changed_lock_licence`
- The preset loader rejects any file in each loaded repository or user `presets/` directory other than `deploy.yaml` and `*.preset.yaml`.
  This is a coordinator call, not an owner decision.
  Ignoring an unexpected file could hide a misspelled preset or admit a file outside the loader's declared format.
  - pytest: `apps/api/tests/test_presets.py::test_loader_rejects_stray_files`
  - pytest: `apps/api/tests/test_config_layers.py::test_unknown_files_at_layer_root_are_ignored_but_preset_files_are_strict`
- Startup accepts an empty enabled list only when `default` is absent; with enabled presets, a default is required and must be enabled. It fails when an enabled preset file is missing,
  a preset names an unknown workflow, preset parameters violate that workflow's contract, a
  preset's workflow does not have exactly one checkpoint loader, or its checkpoint is absent
  from the effective merged `models.lock.yaml`. Preset files reject a model key so the checkpoint always comes from
  the preset's workflow. An optional img2img workflow must exist, have exactly one image input
  and a `denoise` input of type `number` with a finite numeric default, `min` and `max`, use the
  same checkpoint, and define every preset param except `width` and `height`. An optional
  `inpaint_workflow` must use that checkpoint, declare exactly one `source_image` and one `mask`
  input, provide a finite bounded `denoise`, and define every suggested param except `width` and
  `height`.
  This is a coordinator call, not an owner decision.
  An empty deployment is valid without changing validation for non-empty preset deployments.
  The preset advertises img2img only when its paired workflow can accept the shared settings.
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_default_that_is_not_enabled`
  - pytest: `apps/api/tests/test_presets.py::test_empty_deploy_config_is_valid_and_nonempty_requires_default`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_missing_enabled_preset_file`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_unknown_workflow`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_multiple_checkpoint_loaders`
  - pytest: `apps/api/tests/test_presets.py::test_unreferenced_workflow_without_checkpoint_loader_allows_api_startup`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_model_key_in_preset`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_params_outside_workflow_contract`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_unlocked_workflow_checkpoint`
  - pytest: `apps/api/tests/test_config_layers.py::test_full_user_layer_flows_through_api_required_models_and_helper_main`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_unknown_img2img_workflow`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_img2img_workflow_without_one_image_input`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_img2img_workflow_without_denoise_input`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_img2img_denoise_with_non_number_type`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_img2img_denoise_with_non_numeric_default`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_img2img_denoise_without_min`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_img2img_denoise_without_max`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_img2img_checkpoint_mismatch`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_img2img_workflow_missing_preset_params`
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_unknown_inpaint_workflow`
  - pytest: `apps/api/tests/test_presets.py::test_startup_validates_inpaint_workflow_contract_and_checkpoint`
- `GET /presets` returns only enabled presets, derives each model from its workflow checkpoint,
  marks the default, returns each rating map (empty when absent), returns each LoRA's name,
  strengths, license and source URL without its sha256 or filesystem paths, returns `img2img` and
  `inpaint` objects with their workflow, denoise bounds and supported params (null when absent), and returns
  `size` from the txt2img workflow contract when both `width` and `height` are declared: contract
  bounds with preset param defaults when set and contract defaults otherwise. It returns null
  when either dimension is absent; the img2img object has no size metadata.
  This is a coordinator call, not an owner decision.
  Publishing the contract limits and native defaults lets the form expose txt2img dimensions while
  leaving source-image output dimensions to img2img.
  - pytest: `apps/api/tests/test_presets.py::test_get_presets_returns_only_enabled_presets_with_derived_model`
  - pytest: `apps/api/tests/test_presets.py::test_get_presets_includes_lora_metadata_without_hash_or_paths`
  - pytest: `apps/api/tests/test_presets.py::test_get_presets_advertises_inpaint_workflow`
  - pytest: `apps/api/tests/test_presets.py::test_get_presets_size_uses_contract_bounds_and_preset_dimensions`
  - pytest: `apps/api/tests/test_presets.py::test_get_presets_size_uses_contract_defaults_when_preset_omits_dimensions`
  - pytest: `apps/api/tests/test_presets.py::test_get_presets_size_is_null_when_txt2img_contract_has_no_dimensions`
  - pytest: `apps/api/tests/test_presets.py::test_get_presets_size_is_null_when_txt2img_contract_has_one_dimension`
  - pytest: `apps/api/tests/test_user_layer_contract.py::test_empty_deployment_loads_and_serves_api`

- Jobs created with a preset use that preset's LoRAs; the `POST /jobs` API accepts no per-job
  LoRA selection.
  This is a coordinator call, not an owner decision.
  Keeping model composition on the preset makes the preset the single source for the workflow's
  declared model additions.
  - pytest: `apps/api/tests/test_jobs_api.py::test_preset_loras_are_applied_and_recorded`
  - pytest: `apps/api/tests/test_jobs_api.py::test_loras_are_rejected_as_unknown_request_input`

- LoRA trigger words are written in the preset's existing `style_tags` field.
  This is a coordinator call, not an owner decision.
  Using the existing prompt-tag field avoids a second trigger-word mechanism.
  - pytest: `apps/api/tests/test_presets.py::test_preset_loras_load_with_strengths`
  - pytest: `apps/api/tests/test_presets.py::test_get_presets_includes_lora_metadata_without_hash_or_paths`
- The deploy override replaces `deploy.yaml` as one file; enabled names are not merged with
  the repo default.
  This is a coordinator call, not an owner decision.
  One file then states the whole deployment, so what is enabled can be read without merge
  rules.
  - pytest: `apps/api/tests/test_presets.py::test_deploy_config_override_replaces_default_file`
  - pytest: `apps/api/tests/test_presets.py::test_load_presets_honours_deploy_config_environment_variable`

- Several presets can be enabled together; an empty deployment has no default and enables none.
  This is a coordinator call, not an owner decision.
  Temporary deployments cover multiple user-selected presets while the repository starts without a model choice.
  - pytest: `apps/api/tests/test_status.py::test_status_lists_only_enabled_presets_in_order`
  - pytest: `apps/api/tests/test_presets.py::test_empty_deploy_config_is_valid_and_nonempty_requires_default`
- 「我要改成預設沒模型，把模型套用寫在readme或其他教學文件」 A successful empty preset load shows, in the model's place, one empty state: “No model is set up yet” / 「還沒有設定任何模型」 and “To make images, add a model by following https://github.com/116lab/waifu-studio/blob/main/docs/adding-models.md, then restart the api.” / 「要開始生成圖片，請先依照 https://github.com/116lab/waifu-studio/blob/main/docs/adding-models.md 加入模型，然後重新啟動 api 服務。」, which names the guide once in the form; Generate is disabled with “Generate is off until a model is set up.” / 「設定好模型後才能生成。」 visible, and the Retouch switch, disabled, gives no reason of its own. Pending and failed loads remain distinct.
  The guide's wording and address, the shorter reason by Generate and no Retouch reason without a model are a coordinator call, not an owner decision. The form named the guide's file twice, as a developer's path, and said “This model has no retouch workflow” with no model there; the address on GitHub is the guide a fresh install can open, since no docs are hosted elsewhere.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > shows one empty state that says what to do, names the guide once and disables Generate only after presets load successfully`
  - vitest: `apps/web/src/components/GeneratePanelLocale.test.tsx > create form notices and errors in Traditional Chinese > a failed preset load, an empty deployment and the size and retouch reasons are translated`
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel > keeps pending and failed preset loads distinct from the empty deployment state`
- Following the owner adoption 「照建議」, the model compatibility guide tells model
  authors to record quality tags, negative tags, suggested parameters (steps, CFG and size),
  and rating tags, writing "none" explicitly when a field is absent.
  - pytest: `apps/api/tests/test_presets.py::test_model_compatibility_doc_lists_model_addition_checklist`
- In preset YAML these fields map to `style_tags`, `negative_tags`, `params` and `rating`;
  "none" is an empty list or an absent rating map.
  This is a coordinator call, not an owner decision.
  The mapping describes the current preset schema and its empty-value convention.
  - pytest: `apps/api/tests/test_presets.py::test_model_compatibility_doc_lists_model_addition_checklist`
- A preset may name a `detail_workflow`, validated as its img2img workflow is: it must exist,
  use the preset's checkpoint, define the preset's params other than size, and, when the preset
  declares LoRAs, have a LoRA chain and be listed in each LoRA's `required_by`. It must also have
  exactly one image input, `source_image`, on a LoadImage node whose image alone is read, no mask,
  a `detector` input, `denoise` and `threshold` number inputs with finite ordered bounds around
  their defaults and one PreviewImage, which shows an image made from the source; each of its
  `detector`, `denoise`, `threshold`, `crop_factor` and `guide_size` inputs must set a node that
  reads the source or the detector, which each detail step repeats; the preset's text-to-image
  workflow must show its result in exactly one PreviewImage; a detector default must be a
  `detector` row of the merged lock with a sha256. `GET
  /presets` advertises its workflow, denoise and threshold bounds, default detector, params and
  every registered detector, or none when the api has no models folder to check their files in,
  as on Swarm, so the web says no detector is registered rather than offer one that every job
  would refuse; a preset without it has no detail.
  This is a coordinator call, not an owner decision.
  The same rules as img2img keep the redraw on the preset's model and LoRAs; the extra ones are
  what lets the api feed a generated image into the detail graph and find the settings the web
  shows, and let each step set its own.
  - pytest: `apps/api/tests/test_detail.py::test_a_preset_detail_workflow_is_validated_like_img2img_and_more`
  - pytest: `apps/api/tests/test_detail.py::test_a_preset_detail_workflow_needs_a_known_workflow_and_one_generation_preview`
  - pytest: `apps/api/tests/test_detail.py::test_a_registered_default_detector_is_accepted`
  - pytest: `apps/api/tests/test_detail.py::test_presets_list_the_detail_settings_and_the_registered_detectors`
  - pytest: `apps/api/tests/test_detail.py::test_presets_offer_no_detector_without_the_models_folder`
  - pytest: `apps/api/tests/test_detail.py::test_the_detail_stage_reuses_the_generations_lora_chain`
- A preset may name a `mask_detail_workflow`, validated as its detail workflow is for its
  checkpoint, params and LoRAs, and not another of the preset's workflows; the preset must also
  name an `inpaint_workflow`, since the web offers mask detail inside Retouch. It must have exactly
  one image input, `source_image`, on a LoadImage node, exactly one mask input, `mask`, on a
  LoadImageMask node, no `detector` input, `denoise` and `crop_factor` number inputs and a
  `guide_size` integer or number input with finite ordered bounds around their defaults,
  optionally such an integer `feather`, and one PreviewImage, which shows an image made from both
  the source and the mask. `GET /presets` advertises its workflow, the bounds of each setting
  (`feather` null when it has none) and params as `mask_detail`, or null; a preset without it is
  otherwise unchanged and has no mask detail.
  This is a coordinator call, not an owner decision.
  The detail rules keep the redraw on the preset's model and LoRAs; the mask in place of a
  detector is what makes the region the painted one, and one workflow serving both inpaint and
  mask detail could not be told apart in a request. Without an inpaint workflow there is no
  Retouch screen to paint the mask in.
  - pytest: `apps/api/tests/test_mask_detail.py::test_a_preset_mask_detail_workflow_is_validated`
  - pytest: `apps/api/tests/test_mask_detail.py::test_a_preset_mask_detail_workflow_needs_a_known_workflow_of_its_own`
  - pytest: `apps/api/tests/test_mask_detail.py::test_a_mask_detail_workflow_may_leave_out_feather`
  - pytest: `apps/api/tests/test_mask_detail.py::test_a_preset_with_loras_needs_them_required_by_its_mask_detail_workflow`
  - pytest: `apps/api/tests/test_mask_detail.py::test_presets_advertise_the_mask_detail_settings_and_a_preset_without_it_is_unchanged`

- `GET /presets` reports `variation`, the `seed` and `strength` inputs of the preset's workflow with
  their default, minimum and maximum, for a preset whose workflow declares both, and null for any
  other. This is a coordinator call, not an owner decision.
  The form shows its Variation fields only for a preset that reports it, and takes the strength's
  bounds and the variation seed's largest value from it rather than assuming them.
  - pytest: `apps/api/tests/test_variation.py::test_presets_report_variation_with_the_contract_bounds_only_when_both_inputs_are_declared`
  - pytest: `apps/api/tests/test_presets.py::test_get_presets_returns_only_enabled_presets_with_derived_model`
- A preset's `params` may not set `variation_seed` or `variation_strength`; the preset is refused when
  the api loads it, naming the input, and the default the api reports for each is the contract's.
  This is a coordinator call, not an owner decision.
  The two inputs are set for each job by the form's Variation fields, so a preset value would be
  one the form never sends and a second place to look for what a job used.
  - pytest: `apps/api/tests/test_variation.py::test_a_preset_may_not_set_a_variation_input_in_its_params`

## Judgment
- `GET /presets` passes the same principal dependency as `/jobs`, following
  「依照開放設計原則與可擴充性來看」.
  This is a coordinator call, not an owner decision.
  - pytest: `apps/api/tests/test_presets.py::test_get_presets_is_rejected_when_auth_dependency_refuses`
- A preset names its txt2img workflow directly instead of selecting a checkpoint enum, following
  the owner's choice 「A 加 C，再用 D 的」.
  This is a coordinator call, not an owner decision.
  - pytest: `apps/api/tests/test_presets.py::test_preset_model_is_derived_from_temporary_workflow_not_yaml`
- A preset may also name a matching img2img workflow for its model.
  This is a coordinator call, not an owner decision.
  Pairing the workflow by checkpoint keeps the preset's two paths on the same model.
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_img2img_checkpoint_mismatch`
  - pytest: `apps/api/tests/test_jobs_api.py::test_img2img_preset_workflow_passes_preset_workflow_check`
- A preset may name a matching inpaint workflow for its model; `GET /presets` returns its
  workflow, denoise bounds and supported params, or `inpaint: null` when no key is configured.
  This is a coordinator call, not an owner decision.
  The optional key keeps inpainting unavailable to presets that do not configure the paired
  workflow and contract.
  - pytest: `apps/api/tests/test_presets.py::test_get_presets_advertises_inpaint_workflow`
  - pytest: `apps/api/tests/test_presets.py::test_get_presets_returns_only_enabled_presets_with_derived_model`
  - pytest: `apps/api/tests/test_jobs_api.py::test_inpaint_preset_workflow_is_accepted_for_job_creation`

## Unobserved
- After reusing a job without settings, editing the prompt text keeps the legacy no-tags state, so a rewritten prompt
  goes out with no rating tags. A later explicit level choice stacks its tags on the
  recorded prompt's own tags, which can duplicate or mix them.
  This is a coordinator call, not an owner decision.
  Legacy jobs have no separate content-level record to restore.
  Direction: other: deliberate limit.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > suppresses additions on both reuse paths and exits on an explicit level or preset choice`
- Safe adds tags and is best-effort: it is not a filter, and a long prompt can push
  the tags into a second CLIP chunk. Direction: misses.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > defaults to Safe with exact caption and tags last without rating chips or job metadata`
- Jobs without structured settings do not record the level, because their recorded prompt
  already contains the tags.
  This is a coordinator call, not an owner decision.
  Settings were not captured on jobs created before structured settings were added.
  Direction: other: deliberate limit.
  - vitest: `apps/web/src/components/GeneratePanel.test.tsx > GeneratePanel rating > defaults to Safe with exact caption and tags last without rating chips or job metadata`
- The api image does not mount the host models folder; model-file presence is checked by `doctor`.
  This is a coordinator call, not an owner decision.
  Doctor remains the host-side presence check because the api does not mount that folder.
  Direction: misses.
  - pytest: `tests/test_scripts.py::test_doctor_checks_only_enabled_preset_models`

- A deployment whose default preset’s model file is absent starts normally; a job on that
  preset fails at ComfyUI, and `doctor` is the only check. Direction: other: deliberate limit.
  - pytest: `tests/test_scripts.py::test_doctor_reports_missing_or_wrong_size_models`

- Nothing enforces that a model follows the compatibility checklist. Direction: misses.
  - pytest: `apps/api/tests/test_presets.py::test_model_compatibility_doc_lists_model_addition_checklist`

- `required_model_filenames` includes the LoRA names declared by enabled presets from the
  preset and lock data; the api does not read files in the host models folder, so it does
  not verify whether the file that will load is a real LoRA. Direction: misses.
  This is a coordinator call, not an owner decision.
  The api reads lock metadata while ComfyUI reads model bytes from the host folder.
  - pytest: `apps/api/tests/test_jobs_api.py::test_preset_loras_are_applied_and_recorded`
- On 2026-10-24, a locked LoRA absent from the prior ComfyUI model mount failed immediately
  on real ComfyUI with `Prompt outputs failed validation: node 8 (LoraLoader): lora_name: '…'
  not in ['…']`. The same failure from a host bind has not been observed.
  This is a coordinator call, not an owner decision.
  The live error shape remains useful, but that run predates the host bind design.
  Direction: misses.
  - pytest: `apps/api/tests/test_jobs_api.py::test_missing_lora_file_fails_job_with_comfyui_node_detail`
- The four-LoRA limit is an unmeasured guard. Direction: misses.
  - pytest: `apps/api/tests/test_presets.py::test_startup_refuses_more_than_four_loras`
- The user-facing limit is that a user cannot turn off one preset LoRA for an individual job
  in this version. Direction: other: deliberate limit.
  - pytest: `apps/api/tests/test_jobs_api.py::test_preset_loras_are_applied_and_recorded`
  - pytest: `apps/api/tests/test_jobs_api.py::test_loras_are_rejected_as_unknown_request_input`

## Rejected
- A `checkpoint` enum in the workflow contract. The owner chose a separate workflow for each
  model and style-tag presets 「A 加 C，再用 D 的」.
