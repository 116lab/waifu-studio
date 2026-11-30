# Workflows
format: 1
subject: workflows/.gitkeep
subject: apps/api/src/waifu_api/workflows.py
subject: apps/api/src/waifu_api/lora_chain.py
subject: apps/api/src/waifu_api/detail.py

## Commitments

- Whole-image img2img is supported by a paired workflow and contract, following the owner's choice
  「先做 img2img (Recommended)」.
  - pytest: `tests/test_workflows.py::test_img2img_workflows_have_source_graph_and_contract`
  - pytest: `tests/test_workflows.py::test_workflows_use_temporary_preview_images`
- Inpainting is a separate mode that preserves existing behavior, following the owner's answer
  to the coordinator's inpainting plan: 「應該是不同模式，不影響之前的功能就直接開工」.
  - pytest: `tests/test_workflows.py::test_inpaint_template_graph_shares_the_mask_for_sampling_and_compositing`
  - pytest: `apps/api/tests/test_jobs_api.py::test_requests_without_masks_keep_txt2img_and_img2img_paths`
- Synthetic workflows use PreviewImage instead of SaveImage with
  「Do all three (Recommended)」, in response to
  「我從UI上delete，server端會有殘留痕跡嗎」.
  - pytest: `tests/test_workflows.py::test_workflows_use_temporary_preview_images`
- The repository workflow directory may contain only `.gitkeep`; the loader ignores it and returns an empty registry, and a truly empty temporary directory also loads.
  This is a coordinator call, not an owner decision.
  An empty deployment must not need a shipped workflow graph, while the loader stays strict about other unexpected files.
  - pytest: `tests/test_workflows.py::test_workflows_dir_holds_only_api_json_and_contracts`
- Adding a workflow with existing contract input types means adding a paired `*.api.json` file
  and contract to either the repository or user `workflows/` directory; the contract names, by
  node and field, each input a caller may set. The registry needs no code change, and a contract
  naming a node or field that does not exist fails `make check`.
  This is a coordinator call, not an owner decision.
  The registry loads paired files generically, while contract validation catches a node or field that the workflow does not actually provide.
  - pytest: `apps/api/tests/test_registry.py::test_second_workflow_loads_without_code_change`
  - pytest: `apps/api/tests/test_config_layers.py::test_user_workflow_files_must_be_paired_within_the_layer`
  - pytest: `tests/test_workflows.py::test_contract_inputs_resolve_to_nodes`
- Contract image and mask input types require code to define and validate their semantics.
  A mask input has a null default and no bounds; a contract can declare at most one image and one
  mask input, and a mask requires an image input.
  This is a coordinator call, not an owner decision.
  A new type can carry rules that a data-only workflow cannot express or enforce, and a mask is
  meaningful only alongside the source image it edits.
  - pytest: `apps/api/tests/test_registry.py::test_contract_accepts_one_image_input`
  - pytest: `apps/api/tests/test_registry.py::test_contract_accepts_one_mask_with_an_image_input`
  - pytest: `apps/api/tests/test_registry.py::test_contract_rejects_mask_without_image_input`
  - pytest: `apps/api/tests/test_registry.py::test_contract_rejects_multiple_mask_inputs`
  - pytest: `apps/api/tests/test_registry.py::test_contract_rejects_mask_default_or_bounds`
  - pytest: `apps/api/tests/test_jobs_api.py::test_image_input_is_rejected_from_request_inputs`
- Every workflow contract declares a `version`, so that a result can be traced to the contract
  revision that produced it.
  This is a coordinator call, not an owner decision.
  Without a contract version, a stored result cannot identify which input contract revision produced it.
  - pytest: `tests/test_workflows.py::test_contract_requires_version`

- The workflow contract input names `loras`, `regions`, `detail` and `mask_detail` are reserved for preset-applied model additions,
  per-job region prompts, the detail added at generate time and the settings a mask detail job records, and the registry rejects a contract that declares any of them.
  This is a coordinator call, not an owner decision.
  Reserving the names prevents a workflow input from colliding with the api's job-record metadata.
  - pytest: `apps/api/tests/test_registry.py::test_contract_rejects_reserved_input_names`

- The optional `lora_chain` key keeps workflow contracts at version 2; with no requested LoRAs,
  the resulting prompt graph equals the workflow file's graph.
  This is a coordinator call, not an owner decision.
  The new key is optional, and keeping the no-LoRA graph unchanged avoids a
  needless contract version change for existing prompts. Each workflow declares its own chain wiring.
  - pytest: `tests/test_workflows.py::test_lora_chain_zero_loras_equals_workflow_graph`
  - pytest: `tests/test_workflows.py::test_lora_chain_membership_is_declared_per_workflow`
  - pytest: `tests/test_workflows.py::test_workflows_use_temporary_preview_images`

- The API's pure chain builder derives added `LoraLoader` nodes from the workflow API file,
  `lora_chain`, and the requested LoRA specs in memory; the workflow files stay unchanged.
  This is a coordinator call, not an owner decision.
  The workflow API files cannot hold an empty loader slot because ComfyUI requires every
  `LoraLoader` to name a real file; deriving the graph at runtime also avoids one workflow file
  for each LoRA set.
  - pytest: `tests/test_workflows.py::test_lora_chain_prompts_are_integral_for_each_workflow_and_size`
  - pytest: `tests/test_workflows.py::test_clip_skip_lora_chain_targets_skip_node_and_feeds_encoders`
  - pytest: `tests/test_workflows.py::test_lora_loaders_are_absent_from_workflow_files`
  - pytest: `tests/test_workflows.py::test_lora_chain_zero_loras_equals_workflow_graph`

- LoRAs are chained from the checkpoint through each loader in declaration order; the final
  model and clip outputs are assigned to every declared target.
  This is a coordinator call, not an owner decision.
  This keeps the prompt graph linked through each requested LoRA before its declared consumers.
  - pytest: `tests/test_workflows.py::test_lora_chain_prompts_are_integral_for_each_workflow_and_size`
  - pytest: `tests/test_workflows.py::test_clip_skip_lora_chain_targets_skip_node_and_feeds_encoders`
  - pytest: `tests/test_workflows.py::test_lora_chain_prompts_are_integral_for_each_workflow_and_size`

- A declared LoRA chain is validated when the registry loads: sources and targets must exist,
  model and clip sources must use CheckpointLoaderSimple output slots 0 and 1, targets must read
  their declared source, and every other consumer of a source slot must be declared.
  This is a coordinator call, not an owner decision.
  The converse check prevents a later sampler from bypassing LoRAs, and load-time validation makes
  invalid workflow wiring fail `make check` even when no preset requests a LoRA.
  - pytest: `tests/test_workflows.py::test_lora_chain_rejects_missing_source_or_target_node`
  - pytest: `tests/test_workflows.py::test_lora_chain_rejects_missing_target_field`
  - pytest: `tests/test_workflows.py::test_lora_chain_rejects_target_that_reads_another_source`
  - pytest: `tests/test_workflows.py::test_lora_chain_rejects_undeclared_source_consumer`
  - pytest: `tests/test_workflows.py::test_lora_chain_rejects_undeclared_clip_source_consumer`
  - pytest: `tests/test_workflows.py::test_lora_chain_requires_checkpoint_source_slots`
  - pytest: `tests/test_workflows.py::test_lora_chain_rejects_empty_target_lists`
  - pytest: `tests/test_workflows.py::test_lora_chain_requires_checkpoint_loader_sources`
  - pytest: `tests/test_workflows.py::test_lora_chain_rejects_extra_nested_contract_keys`

- New LoRA node ids are decimal strings beginning above the highest decimal id already in the
  prompt.
  This is a coordinator call, not an owner decision.
  The rule is deterministic and keeps
  inserted ids clear of sparse workflow node ids.
  - pytest: `tests/test_workflows.py::test_lora_chain_allocates_ids_after_numeric_nodes_and_is_stable`

- LoRA names must be `.safetensors` filenames with no path separator, leading dot, or NUL. The
  path restrictions keep names directed at files in the model folder, and `.safetensors` is a
  conservative format choice for imported files. Strengths are strict numeric values (integers
  are accepted, while strings and booleans are rejected), finite and within 0.0–2.0 inclusive,
  with at least one strength above zero.
  This is a coordinator call, not an owner decision.
  ComfyUI accepts a wider range (-100 to 100); these narrower limits and the one-active-strength
  minimum are unmeasured guards selected for this integration.
  - pytest: `tests/test_workflows.py::test_lora_spec_rejects_invalid_names_and_strengths`
  - pytest: `tests/test_workflows.py::test_lora_spec_accepts_defaults_and_inclusive_strength_bounds`
  - pytest: `tests/test_workflows.py::test_lora_chain_prompts_are_integral_for_each_workflow_and_size`

- A workflow may place CLIPSetLastLayer between the checkpoint CLIP output and both text
  encoders while declaring the LoRA chain target on its clip input.
  This is a coordinator call, not an owner decision.
  A temporary synthetic workflow keeps this graph wiring covered after removing model-specific
  shipped files.
  - pytest: `tests/test_workflows.py::test_clip_skip_lora_chain_targets_skip_node_and_feeds_encoders`
- The img2img workflows scale the source image to about one megapixel in resolution steps of 8.
  This is a coordinator call, not an owner decision.
  Matching the txt2img pixel budget is expected to keep VRAM use in a similar range; this is
  an expectation, not a measurement.
  - pytest: `tests/test_workflows.py::test_img2img_workflows_have_source_graph_and_contract`
- The img2img workflows have no `width` or `height` inputs, so there is no way to choose the
  output size; it follows the source, scaled to about one megapixel.
  This is a coordinator call, not an owner decision.
  The source image determines the output shape after scaling.
  - pytest: `tests/test_workflows.py::test_img2img_workflows_have_source_graph_and_contract`
- Img2img `denoise` defaults to 0.6 and is bounded from 0.05 to 1.0.
  This is a coordinator call, not an owner decision.
  A value of 1.0 ignores the source; below 0.05 is expected to make no visible change, and 0.6
  is an unmeasured middle value. The expectation about visibility is not measured.
  - pytest: `tests/test_workflows.py::test_img2img_workflows_have_source_graph_and_contract`
- The documented inpaint workflow uses one mask tensor for both latent noise masking and final
  compositing, scales the mask with the source, and sends its checkpoint model through
  DifferentialDiffusion before sampling. Its denoise default is 0.7, bounded from 0.05 to 1.0.
  This is a coordinator call, not an owner decision.
  The shared mask wiring keeps the sampled area and composited area aligned; the golden graph
  fixes the selected node ids and socket indices for both the base and LoRA-expanded prompts.
  - pytest: `tests/test_workflows.py::test_inpaint_template_graph_shares_the_mask_for_sampling_and_compositing`
  - pytest: `apps/api/tests/test_docs_examples.py::test_optional_inpaint_template_loads_through_the_real_loaders`
- Region detail is a paired workflow: a detector finds regions of a source image, each region
  is enlarged, redrawn with the preset's checkpoint and pasted back, and the rest of the image is
  left as it was. The owner asked for 「細修（Detailer）：偵測下體，把那一塊放大後重畫，再貼回原圖」;
  it works on whatever region a detector the user chooses finds, and the project names no detector.
  - pytest: `tests/test_workflows.py::test_detail_template_detects_regions_and_details_them_into_a_preview`
  - pytest: `apps/api/tests/test_docs_examples.py::test_optional_detail_template_loads_through_the_real_loaders`
- The documented detail template loads the checkpoint, gives the detector to
  UltralyticsDetectorProvider, finds regions with BboxDetectorSEGS from its box output, redraws them
  with DetailerForEach on the source at its own size and shows the result in PreviewImage. Its
  inputs: `denoise` 0.4 (0.05–1.0), `threshold` 0.5 (0.05–1.0), `crop_factor` 3.0 (1–10),
  `guide_size` 512 (64–2048), `steps` 20 (1–100), `cfg` 7.0 (1–30), the seed, both prompts, the
  source and a `detector` with no default; `max_size` stays 1024 and its LoRA chain reaches both
  encoders and the detailer.
  This is a coordinator call, not an owner decision.
  The box output serves a bbox and a segm detector alike, so one graph takes either type. 0.4
  redraws a region's detail and keeps its shape; the threshold, crop
  factor and guide size are Impact Pack's own defaults, under which a region with its context is
  redrawn at about 1024 pixels, the size the img2img templates budget; the floors keep a detection
  and a redraw meaningful and the ceilings keep one region's redraw bounded. None is measured.
  - pytest: `tests/test_workflows.py::test_detail_template_detects_regions_and_details_them_into_a_preview`
- A contract `detector` input names a detector as `bbox/<file>.pt` or `segm/<file>.pt`, its type
  being its folder; its default is null or such a name, it has no bounds, a contract has at most
  one, and it must set `model_name` of an UltralyticsDetectorProvider node. Several detail steps
  repeat that one input with its nodes rather than declaring more.
  This is a coordinator call, not an owner decision.
  The name is the one Impact Subpack lists and loads, and tying the type to that node keeps the
  name's meaning fixed. One detector per template keeps a detail workflow simple however many
  steps a request runs.
  - pytest: `apps/api/tests/test_registry.py::test_contract_accepts_one_detector_input`
  - pytest: `apps/api/tests/test_registry.py::test_contract_rejects_a_malformed_or_misplaced_detector_input`
  - pytest: `apps/api/tests/test_detail.py::test_chaining_numbers_each_later_step_above_the_graph_and_keeps_the_first`
- Mask detail uses the area a user paints as the detail region, without a detection model: the
  area is enlarged, redrawn and pasted back onto the image. Offered running detector detail after
  an inpaint or using the painted mask as the detail region, the owner answered 「第二種」.
  - pytest: `tests/test_workflows.py::test_mask_detail_template_redraws_the_masked_area_into_a_preview`
  - pytest: `apps/api/tests/test_docs_examples.py::test_optional_mask_detail_template_loads_through_the_real_loaders`
- Mask detail is a paired workflow beside the preset's others: the painted area is cropped with
  some context and redrawn with the preset's checkpoint, and the rest of the image is left as it
  was.
  This is a coordinator call, not an owner decision.
  A paired workflow is how img2img, inpaint and region detail reach a preset's model, and pasting
  back only the redrawn area keeps what the user did not paint.
  - pytest: `tests/test_workflows.py::test_mask_detail_template_redraws_the_masked_area_into_a_preview`
- The documented mask detail template loads the checkpoint, reads the mask's red channel with
  LoadImageMask, makes regions with MaskToSEGS, one for each separate painted area and none under
  10 pixels, redraws them with DetailerForEach on the source at its own size and shows the result
  in PreviewImage. Its inputs: `denoise` 0.5 (0.05–1.0), `crop_factor` 3.0 (1–10), `guide_size`
  512 (64–2048), `feather` 5 (0–100), `steps` 20 (1–100), `cfg` 7.0 (1–30), the seed, both
  prompts, the source and the mask, and no detector; `max_size` stays 1024 and its LoRA chain
  reaches both encoders and the detailer.
  This is a coordinator call, not an owner decision.
  MaskToSEGS and DetailerForEach, as Impact Pack 8.30 (244e93e) declares them, take the painted
  mask in place of a detector's regions, so the redraw loads no model beyond the checkpoint; the
  red channel is the one the inpaint template reads. A separate area redrawn on its own keeps its
  own enlargement. 0.5 is DetailerForEach's own default, above region detail's 0.4 because the
  user chose the area to change; the other settings are the detail template's. None is measured.
  DetailerForEach fits each area with its context into `max_size`, so at a context of 3.0 an area
  is enlarged to about 341 pixels and `guide_size` changes nothing over most of its range; the
  contract keeps it for a preset author to tune, and the web does not show it. A known limit: a
  painted area smaller than `drop_size`, 10 pixels, is skipped without a word, and a mask of only
  such areas makes a job that redraws nothing.
  - pytest: `tests/test_workflows.py::test_mask_detail_template_redraws_the_masked_area_into_a_preview`
- The registry refuses a workflow with an UltralyticsDetectorProvider node whose `model_name` is
  not set by exactly one `detector` input: a name fixed in the graph, a node no input sets, or
  another input on that field. It also refuses any workflow that holds a SAMLoader node. The
  refusal names the node, as for any other invalid workflow.
  This is a coordinator call, not an owner decision.
  The api checks a detector's name against the lock and its file against the lock row, but it can
  only check a name it resolves as a `detector` input; any other way to name one would reach
  ComfyUI unchecked, and the detector is unpickled in full as it loads. A SAMLoader unpickles a
  `.pth` from `models/sams` that no lock row covers, and no shipped template uses one. With the
  rule, every detector a prompt names passes both checks by construction.
  - pytest: `apps/api/tests/test_registry.py::test_a_workflow_loading_a_model_the_api_cannot_check_is_refused`
  - pytest: `apps/api/tests/test_mask_detail.py::test_the_registry_rules_hold_for_a_mask_detail_workflow`
  - pytest: `apps/api/tests/test_registry.py::test_contract_accepts_one_detector_input`
  - pytest: `apps/api/tests/test_docs_examples.py::test_optional_detail_template_loads_through_the_real_loaders`

- A workflow can take a true variation seed through a pinned ComfyUI custom node. The owner chose
  「A，排入」: a true variation seed through a pinned ComfyUI custom node, form fields (variation
  seed, strength) and a viewer action "Generate variations".
  - pytest: `apps/api/tests/test_variation.py::test_example_samplers_are_inspire_samplers_with_the_fixed_fields`
- Only the shipped txt2img example samples with the pack's `KSampler //Inspire`; the img2img,
  inpaint, detail and mask detail examples keep their plain samplers and declare no variation input.
  This is a coordinator call, not an owner decision.
  The form offers variation only for a preset's generation workflow, so the other examples would run
  the pack's own start-step path for denoise below 1, which has not been checked against core's, and
  gain nothing.
  - pytest: `apps/api/tests/test_variation.py::test_examples_other_than_txt2img_keep_their_plain_samplers_and_declare_no_variation`
- In the txt2img example the sampler's `noise_mode` is fixed at "CPU", `batch_seed_mode` at "comfy"
  and `variation_method` at "slerp", and the contract exposes `variation_seed` (integer, 0 to 2^64 − 1
  as `seed`, default 0) and `variation_strength` (number, 0 to 1, default 0) as inputs of that node.
  This is a coordinator call, not an owner decision.
  With strength 0 the CPU noise mode makes its noise as core noise preparation does, so a base seed
  is expected to keep its image, while the GPU (A1111-compatible) and internal-seed noise modes make
  different noise and are never used; the three fixed fields are choices the form has no use to
  expose.
  - pytest: `apps/api/tests/test_variation.py::test_example_samplers_are_inspire_samplers_with_the_fixed_fields`
  - pytest: `apps/api/tests/test_variation.py::test_the_variation_inputs_reach_the_sampler_node_of_each_example`
- A contract declares `variation_seed` and `variation_strength` together or not at all, the first
  an integer input and the second a number input; one without the other is an error when the
  registry loads, naming the one declared and the one missing. A workflow that declares neither
  works exactly as before. This is a coordinator call, not an owner decision.
  The variation needs both values to mean anything, and a workflow that cannot take them must keep
  loading, so an existing workflow, preset or job needs no change.
  - pytest: `apps/api/tests/test_variation.py::test_a_contract_with_both_inputs_or_neither_is_valid`
  - pytest: `apps/api/tests/test_variation.py::test_a_contract_with_only_one_of_the_inputs_is_a_startup_error_naming_both`
  - pytest: `apps/api/tests/test_variation.py::test_the_variation_inputs_must_have_the_types_the_node_takes`
- With strength 0, or none given, the built prompt of the txt2img example equals the
  prompt of the example before variation, except that node 5 has class `KSampler //Inspire` and
  five more inputs: `noise_mode` "CPU", `batch_seed_mode` "comfy", `variation_method` "slerp",
  `variation_seed` (0, or the one given) and `variation_strength` 0.0. This is a coordinator call,
  not an owner decision.
  The only change a job without variation sees is the sampler node, so a difference anywhere else in
  the graph is a bug in the change rather than in the variation. The snapshot of the earlier
  example beside the test is what it compares with.
  - pytest: `apps/api/tests/test_variation.py::test_strength_zero_builds_todays_workflow_but_for_the_sampler_class_and_its_fixed_fields`
- The variation applies only to the generation stage: the owner chose 「只在生成段套用 (Recommended)」
  for the detail stage. A detailed generation's detail stage keeps its own seed rule, the job's
  seed plus the step's position, and the detail workflows have no variation input.
  - pytest: `apps/api/tests/test_variation.py::test_a_detailed_generation_applies_the_variation_to_the_generation_stage_only`
  - pytest: `apps/api/tests/test_variation.py::test_examples_other_than_txt2img_keep_their_plain_samplers_and_declare_no_variation`

## Judgment
- API format is the canonical workflow source, and `workflows/` holds no UI-format file. For
  workflows with `lora_chain`, the effective graph derives from the API file plus that chain; golden
  tests hold the generated prompt and registry loading validates its declared wiring.
  This is a coordinator call, not an owner decision.
  Its basis is the owner's own structure plan, which names the versioned artifact
  "ComfyUI API workflow JSON". ComfyUI's `/prompt` accepts only API format, and API
  files carry no layout keys.
  - pytest: `tests/test_workflows.py::test_workflow_files_have_no_ui_layout_keys`
  - pytest: `tests/test_workflows.py::test_every_node_has_class_type_and_inputs`
  - pytest: `tests/test_workflows.py::test_workflows_dir_holds_only_api_json_and_contracts`
  - pytest: `tests/test_workflows.py::test_lora_chain_prompts_are_integral_for_each_workflow_and_size`
  - pytest: `tests/test_workflows.py::test_clip_skip_lora_chain_targets_skip_node_and_feeds_encoders`
  - pytest: `tests/test_workflows.py::test_lora_chain_rejects_undeclared_source_consumer`

## Unobserved
- No image has been made with `KSampler //Inspire`: that a strength of 0 reproduces the images the
  plain `KSampler` made from the same seeds, for the txt2img example, is expected from reading the
  pack's code and has not been run on the GPU. Direction: misses.
  - pytest: `apps/api/tests/test_variation.py::test_strength_zero_builds_todays_workflow_but_for_the_sampler_class_and_its_fixed_fields`
- A workflow without a `lora_chain` is not covered by LoRA-chain validation. Direction: misses.
  - pytest: `tests/test_workflows.py::test_lora_chain_membership_is_declared_per_workflow`


## Rejected
- UI-format canonical with a hash-linked API export: ComfyUI's official UI-to-API conversion
  runs only in the browser, and the third-party converters would add another dependency to pin.
- Workflow templates under `infra/comfyui/`: they would create a second workflow source.
- Fixed LoRA slots in each workflow: ComfyUI requires a real `lora_name` for every loader, so
  empty slots cannot represent an unused LoRA and fixed slots would impose arbitrary LoRA choices.
- One workflow API file per LoRA set: each additional set would multiply workflow files and
  duplicate graphs already represented by the chain contract.
