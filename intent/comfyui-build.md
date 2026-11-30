# ComfyUI build
format: 1
subject: infra/comfyui/Dockerfile
subject: infra/comfyui/constraints.txt
subject: infra/comfyui/custom_nodes.lock
subject: infra/comfyui/install_custom_nodes.py
subject: infra/comfyui/custom_node_requirements.txt
subject: infra/comfyui/custom_node_config/ComfyUI-Impact-Pack/impact-pack.ini
subject: apps/api/src/waifu_api/detector_whitelist.py
subject: apps/api/Dockerfile
subject: apps/web/Dockerfile

## Commitments

- The ComfyUI image starts with --disable-assets, and neither deployment overrides its CMD.
  This is a coordinator call, not an owner decision.
  At the pinned release, main.py cleanup_temp_filesystem() removes the temp directory at
  startup when assets are disabled; the explicit flag preserves that cleanup behaviour.
  - pytest: `tests/test_comfyui_build.py::test_comfyui_disables_assets_at_startup`
- Every base image in the repository's Dockerfiles is pinned by digest.
  This is a coordinator call, not an owner decision.
  A digest pins the exact base image bytes, so a later tag change cannot silently alter the build.
  - pytest: `tests/test_comfyui_build.py::test_base_images_are_pinned_by_digest`
- The api Dockerfile copies `presets/` and `models.lock.yaml` into the api image, and sets
  their in-image directory variables.
  This is a coordinator call, not an owner decision.
  The api image needs these files at the configured in-image paths for preset and lock loading to work.
  - pytest: `tests/test_comfyui_build.py::test_api_image_contains_presets_and_the_model_lock`
- ComfyUI is built by checking out a pinned commit that must be the pinned release tag, and the
  build fails if the checkout differs from either.
  This is a coordinator call, not an owner decision.
  The release tag and source commit must identify the same ComfyUI version so either reference cannot silently move the build.
  - pytest: `tests/test_comfyui_build.py::test_comfyui_is_pinned_to_a_commit`
- torch, torchvision and torchaudio are pinned exactly, and every pip install in the ComfyUI
  image, including the custom-node installer's, applies those constraints, so custom-node
  requirements cannot replace torch.
  This is a coordinator call, not an owner decision.
  Custom-node requirements run during the image build and could otherwise replace the tested torch stack.
  - pytest: `tests/test_comfyui_build.py::test_torch_is_pinned_in_constraints`
- Every custom node is pinned to a commit.
  This is a coordinator call, not an owner decision.
  Pinning each custom-node commit prevents a moving branch from changing node code without a reviewed lock change.
  - pytest: `tests/test_comfyui_build.py::test_custom_nodes_lock_entries_pin_commits`
- `infra/comfyui/` holds the image build only; no workflow JSON lives there.
  This is a coordinator call, not an owner decision.
  Keeping workflow JSON in workflows/ avoids a second workflow source beside the API files.
  - pytest: `tests/test_comfyui_build.py::test_infra_holds_no_workflow_json`
- The image installs ComfyUI Impact Pack and Impact Subpack as custom nodes, each pinned to a
  commit, with the `ultralytics` package pinned to a version that is none of the compromised
  8.3.41, 8.3.42, 8.3.45 and 8.3.46. The owner answered 「同意 (Recommended)」 to these new
  dependencies.
  - pytest: `tests/test_comfyui_build.py::test_custom_nodes_are_impact_pack_subpack_and_inspire_pack`
  - pytest: `tests/test_comfyui_build.py::test_ultralytics_is_pinned_to_a_safe_version`
- The image also installs ComfyUI-Inspire-Pack, pinned to commit
  `d23db9aa544de9a6d4c609cb7005fa9e0d42031d`, and `webcolors==25.10.0`, pinned with its two sha256
  hashes in `custom_node_requirements.txt` and again in `constraints.txt`. The owner answered
  「同意 (Recommended)」 to these new dependencies. Only the pack's `KSampler //Inspire` is used.
  `cachetools` is not added: the pack imports it only inside its cache nodes, and the release
  is under two weeks old.
  The pack is the pinned source of the variation seed (see the workflows intent); webcolors is the
  one package the pack needs that the image lacks. The pack samples through Impact Pack's
  `RegionalSampler` and `separated_sample`, which the pinned Impact Pack 8.30 provides at the
  signature the pack calls, so the two packs are upgraded together.
  - pytest: `tests/test_comfyui_build.py::test_inspire_pack_and_webcolors_are_pinned_as_approved`
  - pytest: `tests/test_comfyui_build.py::test_custom_nodes_are_impact_pack_subpack_and_inspire_pack`
  - pytest: `tests/test_comfyui_build.py::test_custom_node_packages_are_pinned_with_hashes`
- The installer never runs a custom node's own `requirements.txt` or install script. The
  packages the nodes need beyond ComfyUI's requirements are listed in
  `custom_node_requirements.txt`, each pinned exactly with its sha256 hashes and pinned again in
  `constraints.txt`, and installed with `--require-hashes --no-deps`; the installer then fails
  the build when a requirement of an installed package is missing or at a version it does not
  accept, counting `opencv-python-headless` for `opencv-python`.
  This is a coordinator call, not an owner decision.
  Impact Pack's requirements name a git source with no pinned revision and packages the detail
  graph never imports; hashes pin the exact files, and `--no-deps` keeps any package the file
  does not list from arriving unreviewed. The headless OpenCV build needs no display libraries,
  which the slim base image lacks.
  - pytest: `tests/test_comfyui_build.py::test_custom_node_packages_are_pinned_with_hashes`
  - pytest: `tests/test_comfyui_build.py::test_installer_installs_only_the_hashed_requirements`
  - pytest: `tests/test_comfyui_build.py::test_installer_checks_the_requirements_of_what_it_installed`
- The download and install paths found in the pinned nodes and libraries are closed at runtime:
  the image sets `PIP_NO_INDEX=1`, `YOLO_OFFLINE=1`, `YOLO_AUTOINSTALL=0`, `HF_HUB_OFFLINE=1` and
  `TRANSFORMERS_OFFLINE=1` after its last install, and the installer leaves the
  `skip_download_model` marker the nodes' install scripts honour. A node that fetched by another
  means would not be stopped.
  This is a coordinator call, not an owner decision.
  Impact Pack installs a missing package with pip when its ONNX detector is used, its
  transformers classifier loads a model from the Hugging Face hub by its repository id, its and
  Subpack's install scripts download models, and ultralytics checks the network, sends usage
  events, looks for updates and installs missing packages unless told otherwise.
  - pytest: `tests/test_comfyui_build.py::test_comfyui_runtime_installs_and_downloads_nothing`
- Impact Subpack's model whitelist lists exactly the file names of the `detector` rows of the
  merged lock. `make up` writes it with `waifu_api.detector_whitelist`, run in the models-helper
  image it has just built, into `models/impact-subpack/model-whitelist.txt` on the host, replacing
  it whole by a rename, before any other container starts, so it needs nothing on the host beyond
  Docker, and both deployments mount that folder read-only over Subpack's
  `user/default/ComfyUI-Impact-Subpack`; the image creates the folder, owned by ComfyUI's user, so
  the mount never makes `user/default` root's. A lock change takes `make up` again; Subpack reads
  the file again when a name is missing, so ComfyUI needs no restart.
  This is a coordinator call, not an owner decision.
  Subpack retries a `torch.load` that its safe attempt (`weights_only=True`) refused for a
  disallowed `getattr` with `weights_only=False`, unpickling the file in full and so running any
  code it holds, when the file's base name is on the list. Only detectors the user registered and
  whose sha256 the lock pins may be listed, and only the lock can say which those are. A host file
  survives container restarts and image rebuilds, a read-only mount keeps ComfyUI from adding to
  it, and the models mount stays read-only. Writing it inside the image cannot see the user
  layer; writing it at ComfyUI's start would change its unchanged `CMD` and mount the lock into
  it; the api reads the models folder read-only and shares no folder with ComfyUI.
  The list is written although, at the pinned versions, it limits no load (see below): Subpack
  expects the file, and a later version may honour it.
  - pytest: `apps/api/tests/test_detector_whitelist.py::test_the_whitelist_lists_exactly_the_locked_detectors`
  - pytest: `apps/api/tests/test_detector_whitelist.py::test_a_detector_file_the_lock_does_not_register_is_never_listed`
  - pytest: `apps/api/tests/test_detector_whitelist.py::test_writing_replaces_the_whole_list_and_leaves_no_temporary_file`
  - pytest: `apps/api/tests/test_detector_whitelist.py::test_the_list_is_replaced_by_a_rename_never_rewritten_in_place`
  - pytest: `apps/api/tests/test_detector_whitelist.py::test_the_module_writes_the_list_from_the_merged_lock`
  - pytest: `apps/api/tests/test_detector_whitelist.py::test_an_invalid_lock_writes_no_list`
  - pytest: `tests/test_compose.py::test_make_up_writes_the_detector_whitelist_comfyui_mounts`
  - pytest: `tests/test_compose.py::test_deployments_mount_the_host_models_folder_read_only_for_comfyui`
  - pytest: `tests/test_comfyui_build.py::test_the_image_puts_node_settings_into_place_and_keeps_subpack_folder_mountable`
- The image ships Impact Pack's `impact-pack.ini` with every key its 8.30 reader reads:
  `sam_editor_cpu = False`, `sam_editor_model = sam_vit_b_01ec64.pth`, `custom_wildcards` set to
  the pack's own `custom_wildcards` folder, `disable_gpu_opencv = True`, `gpu_gaussian_blur =
  False` and `wildcard_cache_limit_mb = 50`. The installer copies each locked node's files from
  `custom_node_config/<node name>/` into its checkout.
  This is a coordinator call, not an owner decision.
  The values are the reader's own defaults, written down so the file loads instead of failing;
  none of the reader's keys downloads or installs anything, the SAM editor model being read only
  from `models/sams`. What does download or install, the install script and the ONNX detector's
  pip, stays off by the marker and `PIP_NO_INDEX`. Only the install script writes the file, and
  the image never runs it.
  - pytest: `tests/test_comfyui_build.py::test_impact_pack_ini_sets_every_key_its_reader_reads`
  - pytest: `tests/test_comfyui_build.py::test_the_image_puts_node_settings_into_place_and_keeps_subpack_folder_mountable`

## Judgment
- The pin matcher rejects a ComfyUI or torch version that disagrees with its synthetic tested
  model record; the repository lock itself may be empty.
  This is a coordinator call, not an owner decision.
  - pytest: `tests/test_comfyui_build.py::test_pins_match_the_tested_combination`

## Unobserved
- The Inspire Pack has not been imported under the pinned image's Python 3.12 and torch cu130, so
  that its nodes register, that `KSampler //Inspire` appears in `/object_info` with the inputs the
  examples set, and that the longer scheduler list it adds does not break the validation of the
  other workflows are expected from reading the pack at the pinned commit. The `webcolors` pin was
  added by running only the last step of the regeneration in `infra/comfyui/README.md`
  (`uv pip compile --no-deps --generate-hashes`, which gave the hashes of the approved pin
  unchanged); ComfyUI's requirements were not resolved again with the pack's package added.
  Direction: misses.
  - pytest: `tests/test_comfyui_build.py::test_inspire_pack_and_webcolors_are_pinned_as_approved`
- The suite builds and runs none of the repository's images. The ComfyUI build and a CPU-mode
  start, a GPU smoke job through compose (after nvidia-container-toolkit was installed) and the
  web gateway image were verified by hand. Direction: misses.
  - pytest: `tests/test_comfyui_build.py::test_base_images_are_pinned_by_digest`
- The suite neither resolves the custom nodes' pins against ComfyUI's requirements nor installs
  them. The coordinator built the image once, on 2026-11-10 (13.4 GB against 12.1 GB), and started
  it on the CPU without a network: `/object_info` listed every node of the detail template with
  the required inputs it sets. No detail job has run, and no image has started with the
  whitelist mount or the shipped `impact-pack.ini`. Direction: misses.
  - pytest: `tests/test_comfyui_build.py::test_custom_node_packages_are_pinned_with_hashes`
- At the pinned versions the whitelist is never reached for a detector: ultralytics 8.4.189's
  `torch_load` passes `weights_only=False` itself, and Subpack's wrapper hands the caller's
  arguments to its first attempt, so every `.pt` the detector provider loads, listed or not, is
  unpickled in full. The list governs only a `torch.load` that asks for, or leaves the default
  of, `weights_only=True` in the ComfyUI process, matched by base name. What holds instead is the
  api: it names only locked detectors, refuses a workflow that names one other than through a
  `detector` input or holds a SAMLoader, and checks the file of every detector a job names
  against its row's size and sha256 before it sends the job, so a stray or swapped file reaches the
  detector provider only through ComfyUI's own interface, another caller, or a swap after the
  check. No running image has read the mounted list. Direction: misses.
  - pytest: `apps/api/tests/test_detector_whitelist.py::test_a_detector_file_the_lock_does_not_register_is_never_listed`

## Rejected
- Turning on ultralytics' `ULTRALYTICS_SAFE_LOAD`: its `weights_only` load would make Subpack's
  whitelist the gate for every detector, but a refusal that does not name `getattr` is re-raised
  with no whitelist retry, so a registered detector could fail to load, and no real detector
  file has been tried against it.
- Pushing the ComfyUI image to a public registry: it bundles GPL-3.0 ComfyUI, and the
  distribution obligations have not been reviewed.
- Installing custom-node requirements without the torch constraints: a node's requirements
  could silently replace torch.
- Installing each node's own `requirements.txt`: Impact Pack's names an unpinned git source.
- The `opencv-python` build ultralytics declares: it needs display libraries the slim image
  lacks, and two OpenCV builds would overwrite each other's module.
