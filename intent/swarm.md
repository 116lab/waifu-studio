# Swarm stack
format: 1
subject: stack.yaml
subject: Makefile

## Commitments
- `stack.yaml` deploys from registry images alone: it has no `build:` section and every image
  name comes from `WAIFU_IMAGE_PREFIX` and `WAIFU_TAG`. `make images` builds through compose
  with the models profile, `make down` passes that profile, and the Makefile has no command
  that pushes images; pushing stays the owner's action.
  This is a coordinator call, not an owner decision.
  Swarm ignores build directives, so deployment images must already exist; omitting a push command keeps publishing an explicit operator action.
  - pytest: `tests/test_stack.py::test_stack_has_no_build_sections`
  - pytest: `tests/test_stack.py::test_stack_images_come_from_the_registry_variables`
  - pytest: `tests/test_stack.py::test_makefile_has_no_push_target`
  - pytest: `tests/test_stack.py::test_make_images_builds_through_compose`
  - pytest: `tests/test_stack.py::test_make_down_passes_the_models_profile`
- `make up` builds the profiled models-helper image before starting services.
  This is a coordinator call, not an owner decision.
  Compose's default build skips profiled services, so `make up` must explicitly build the helper.
  - pytest: `tests/test_stack.py::test_make_up_builds_the_helper_before_starting_services`
- The api receives the deploy config as a Swarm config at
  `/app/presets/deploy.yaml`, sourced from a non-empty `WAIFU_DEPLOY_CONFIG` host override;
  otherwise the API selects user `deploy.yaml` when present and then the repository default.
  The api and models-helper mount the user-layer directory read-only at `/app/local` and set
  `WAIFU_LOCAL_DIR=/app/local`.
  This is a coordinator call, not an owner decision.
  The selected deploy config and the user layer must be visible inside the services.
  - pytest: `tests/test_stack.py::test_stack_mounts_the_deploy_config`
  - pytest: `tests/test_stack.py::test_stack_matches_compose_services`
- The stack reserves the GPU for ComfyUI as a generic resource and places ComfyUI only on a
  node labelled `waifu.gpu`.
  This is a coordinator call, not an owner decision.
  Only a GPU-labelled node has the required device, and the resource reservation prevents two services from claiming the same GPU.
  - pytest: `tests/test_stack.py::test_stack_reserves_a_gpu_for_comfyui_on_a_gpu_node`
- The api runs one replica, updated stop-first, on a node labelled `waifu.data`, because its
  SQLite database is node-local.
  This is a coordinator call, not an owner decision.
  A node-local SQLite database cannot be shared safely across replicas or moved to another node without its data.
  - pytest: `tests/test_stack.py::test_stack_runs_a_single_api_replica`
  - pytest: `tests/test_stack.py::test_stack_api_updates_stop_first`
- `stack.yaml` and `compose.yaml` agree on service names, api settings, persistent api data,
  and the helper's environment and memory limit; the stack's model bind source is absolute and
  required while Compose defaults to `./models`.
  This is a coordinator call, not an owner decision.
  The two deployment files share one host model folder, but Swarm cannot resolve relative bind paths.
  - pytest: `tests/test_stack.py::test_stack_matches_compose_services`
  - pytest: `tests/test_compose.py::test_deployments_mount_the_host_models_folder_read_only_for_comfyui`
- The api receives the admin token, allowed Host list and models-helper URL in both compose
  and stack, with the same values in each deployment.
  This is a coordinator call, not an owner decision.
  The api guard and helper client read these settings from the environment in either deployment.
  - pytest: `tests/test_stack.py::test_stack_api_model_helper_environment_is_configured`
  - pytest: `tests/test_stack.py::test_stack_matches_compose_services`

- The Swarm models-helper uses the GPU-node placement constraint as ComfyUI, has zero
  replicas on stack deploy, does not restart automatically, and agrees with Compose on its
  environment, memory limit, host models bind, and `stop_grace_period: 30s`.
  This is a coordinator call, not an owner decision.
  Scaling it is an explicit operator action because the helper should run only during a model
  operation. The shared host path must exist on the GPU node; the stop grace lets Uvicorn drain
  and the helper's bounded 10-second cancellation wait finish.
  - pytest: `tests/test_stack.py::test_stack_models_helper_is_scaled_to_zero_and_boxed_in`
  - pytest: `tests/test_stack.py::test_stack_matches_compose_services`

- The Swarm stack also limits ComfyUI memory, following 「加記憶體上限」.
  - pytest: `tests/test_stack.py::test_stack_comfyui_has_memory_limit`
  - pytest: `tests/test_stack.py::test_stack_matches_compose_services`

## Judgment
- `stack.yaml` publishes no port: Swarm's routing mesh and host-mode publishing cannot bind
  127.0.0.1, so any published port would be reachable beyond localhost, which needs real
  authentication first. A deployed stack is therefore not reachable from outside the
  cluster until that authentication exists.
  This is a coordinator call, not an owner decision.
  Its basis is 「依照開放設計原則與可擴充性來看」, applied to the owner's wish to be able to
  move to Swarm 「我想用compose，好管理，也容易改成swarm」.
  - pytest: `tests/test_stack.py::test_stack_publishes_no_ports`

- Swarm requires an existing absolute `WAIFU_MODELS_DIR` on the GPU node; Compose creates the
  local directories before `make up`, and exports host UID/GID defaults for the helper.
  This is a coordinator call, not an owner decision.
  Host ownership and the bind source need to be explicit for the helper to write one shared model inventory.
  - pytest: `tests/test_compose.py::test_make_up_prepares_host_model_directories_and_exports_host_ids`
  - pytest: `tests/test_stack.py::test_stack_models_helper_is_scaled_to_zero_and_boxed_in`

## Unobserved
- `stack.yaml` has never been deployed on a Swarm; only its structure is tested. The GPU
  generic-resource path and host bind paths are unexercised.
  This is a coordinator call, not an owner decision.
  Structure tests cannot observe GPU placement or bind behavior on a live node.
  Direction: out of reach.
  - pytest: `tests/test_stack.py::test_stack_reserves_a_gpu_for_comfyui_on_a_gpu_node`
- A port published by an override file or by `docker service update` is not caught; the
  guard covers `stack.yaml` only. Direction: misses.
  - pytest: `tests/test_stack.py::test_stack_publishes_no_ports`
- Swarm configs are immutable, so changing the deploy override's content requires a new
  config name. The stack has never been deployed. Direction: out of reach.
  - pytest: `tests/test_stack.py::test_stack_mounts_the_deploy_config`
- The stack has never been deployed, so Swarm's handling of the helper's cap_add and
  read_only settings is unobserved. Direction: misses.
  - pytest: `tests/test_stack.py::test_stack_models_helper_is_scaled_to_zero_and_boxed_in`
- The installed `docker stack config` parser rejects the required `:+` interpolation for
  `WAIFU_DEPLOY_CONFIG`; its validity test substitutes an empty value for that one field while
  checking the remaining stack syntax. Direction: out of reach.
  - pytest: `tests/test_stack.py::test_stack_config_is_valid`
- The Swarm models bind source is not created by stack deployment; its absolute path and
  `checkpoints/` and `loras/` directories must already exist on the GPU node. Direction: out of reach.
  This is a coordinator call, not an owner decision.
  Stack structure tests cannot prove the host path exists at deployment time.
  - pytest: `tests/test_stack.py::test_stack_matches_compose_services`
- security_opt is not expressible in the stack file. Direction: misses.
  - pytest: `tests/test_stack.py::test_stack_models_helper_is_scaled_to_zero_and_boxed_in`

## Rejected
- `build:` sections in the stack: `docker stack deploy` ignores them, so a built-in build
  would hide a missing image.
- More than one api replica on SQLite: concurrent writers on one database are not
  coordinated.
- Publishing the gateway on Swarm before authentication exists: the boundary would rest on
  the cluster's network instead of the api.
