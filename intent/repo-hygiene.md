# Repository hygiene
format: 1
subject: .gitignore
subject: .env.example
subject: local/.gitignore
subject: Makefile
subject: .github/workflows/ci.yml
subject: .github/dependabot.yml
subject: LICENSE

## Commitments
- The `_write_lock_entries` helper creates sparse files.
  This is a coordinator call, not an owner decision.
  A real multi-gigabyte fixture can exhaust a 16 GB machine's memory when `/tmp` is RAM-backed.
  - pytest: `tests/test_scripts.py::test_write_lock_entries_creates_sparse_model_fixture`
- `.env` files at any depth and model weight files (`*.safetensors`, `*.ckpt`, `*.pt`,
  `*.pth`, `*.bin`, `*.gguf`, `*.onnx`, and everything under `/models/`) stay git-ignored, so
  secrets and multi-gigabyte weights are not committed by accident.
  This is a coordinator call, not an owner decision.
  Credential files and large model artifacts are local state and should not be included in ordinary commits.
  - pytest: `tests/test_repo_hygiene.py::test_env_file_and_weights_are_ignored`
- `.env.example` carries no value for a key ending in `TOKEN`, `KEY` or `SECRET`, compared
  case-insensitively with surrounding whitespace ignored.
  This is a coordinator call, not an owner decision.
  The example must remain safe to copy and commit without publishing a credential value.
  - pytest: `tests/test_repo_hygiene.py::test_env_example_has_no_secret_values`
- `apps/web/src/lib/` and `apps/web/src/outputs/` are not git-ignored, although the Python
  template's `lib/` pattern and an unanchored `outputs/` pattern would match directories of
  those names at any depth; build output such as `apps/web/dist/` stays ignored.
  This is a coordinator call, not an owner decision.
  Broad ignore patterns must not silently omit web source directories, while generated build output should stay ignored.
  - pytest: `tests/test_repo_hygiene.py::test_app_lib_dirs_are_not_ignored`
  - pytest: `tests/test_repo_hygiene.py::test_app_build_output_is_ignored`
- `make check` runs, as exact recipe lines, the linter (`uv run ruff check .`), the formatter
  check (`uv run ruff format --check .`), the tests (`uv run pytest`) and
  `plerosis check --run`. CI runs a step whose `run` is exactly `make check`, with no `if:` or
  `continue-on-error:` key on that step or its job. So an intent that stops resolving fails
  the build.
  This is a coordinator call, not an owner decision.
  Exact recipe and CI checks prevent wrappers or conditional steps from silently skipping the repository gates.
  - pytest: `tests/test_repo_hygiene.py::test_make_check_runs_lint_tests_and_plerosis`
  - pytest: `tests/test_repo_hygiene.py::test_ci_runs_make_check`

- The CI workflow runs with `permissions: contents: read` at the top and no job asking for write
  access. A `concurrency` group built from `github.workflow` and `github.ref`
  cancels superseded runs. Every `uses:` is pinned to a full 40-character commit SHA with the
  version in a trailing `# vX.Y.Z` comment. No step pipes a download into an interpreter (`sh`,
  `bash`, `python`, `node` and the like), and none logs in to or pushes to a registry (`docker
  login`, `docker push`, `--push`, `type=registry`, `push: true`, or a login or build-push
  action). The plerosis step downloads the pinned v0.1.1 release archive and checks it, and the
  binary inside it, with `sha256sum --check --strict` against 64-hex SHA-256 values recorded in
  the workflow, both before plerosis is put on the path.
  This is a coordinator call, not an owner decision.
  A token that can only read, pinned actions and a verified binary keep a compromised dependency from writing to the repository, and the owner's decision is that no image is pushed to a registry.
  - pytest: `tests/test_repo_hygiene.py::test_ci_is_hardened`

- CI runs the Chromium layout check in an `e2e` job that installs Chromium through the web package,
  with `npm --prefix apps/web exec -- playwright install --with-deps chromium`, so the browser
  is the one the pinned `@playwright/test` drives. It runs `npm --prefix apps/web run e2e:layout`
  in four shards, with a matrix that covers every shard of the total and with no argument other
  than `--shard`, `--workers` and `--reporter`, so a filter, project or spec file cannot make a
  shard run no tests. An `e2e-preview` job builds the web bundle and runs
  `e2e/lazy-load.spec.ts` against it with `WAIFU_E2E_PREVIEW_DIR=dist`, so the production
  first-load JavaScript budget is checked. Both jobs upload `apps/web/test-results` and
  `apps/web/playwright-report` as artifacts when they fail.
  This is a coordinator call, not an owner decision.
  The layout and budget checks are the only measure of browser geometry and bundle size, and a full run takes about 20 minutes with two workers on a 2-core runner, so four runners bring each shard to about a quarter of that; a matrix that dropped a shard would silently skip a quarter of the tests.
  - pytest: `tests/test_repo_hygiene.py::test_ci_runs_the_chromium_layout_check_and_the_preview_budget`

- CI builds the api and web images with `docker build` in an `images` job, from
  `apps/api/Dockerfile` and `apps/web/Dockerfile`, and nothing else: it makes no registry login
  and pushes nothing, and it does not build the ComfyUI image.
  This is a coordinator call, not an owner decision.
  The owner has decided that no image is pushed to a registry. The ComfyUI build fetches GPL and AGPL code and CUDA wheels and is very large, so CI proves only that the two images that carry Waifu Studio's own code still build.
  - pytest: `tests/test_repo_hygiene.py::test_ci_builds_the_api_and_web_images_without_pushing`

- Dependabot opens weekly update pull requests for the Python packages through `uv` at `/`, the
  web packages through `npm` at `/apps/web`, the workflow actions through `github-actions` at
  `/`, and the digest-pinned base images of `apps/api/Dockerfile` and `apps/web/Dockerfile`
  through `docker` at `/apps/api` and `/apps/web`, with at most three pull requests open for
  each.
  This is a coordinator call, not an owner decision.
  The actions and base images are pinned to commit SHAs and digests, which no longer move on their own, and the lock files pin every package, so updates arrive as reviewable pull requests that CI gates; a small limit keeps them from burying the owner.
  - pytest: `tests/test_repo_hygiene.py::test_dependabot_covers_uv_npm_actions_and_docker_weekly`

- The user-layer path is documented as ./local, with its Compose read-only mount into the api and models-helper containers and no token value in the example.
  This is a coordinator call, not an owner decision.
  Users need to know which host directory the containers read without placing credentials in the example.
  - pytest: `tests/test_repo_hygiene.py::test_env_example_documents_user_layer_directory`
  - pytest: `tests/test_repo_hygiene.py::test_env_example_has_no_secret_values`
- The user-layer tracking and ignore boundary is maintained by the configuration-layers intent and exercised by the privacy tests in this file.
  This is a coordinator call, not an owner decision.
  Keeping the user-specific privacy contract with that layer avoids a second description that could drift.
  - pytest: `tests/test_repo_hygiene.py::test_local_directory_tracks_only_scaffolding`
  - pytest: `tests/test_repo_hygiene.py::test_local_user_content_is_ignored_except_scaffolding`
  - pytest: `tests/test_repo_hygiene.py::test_root_gitignore_leaves_local_directory_visible`
- The repository root has exactly one licence file, `LICENSE`, holding the Apache License 2.0 text,
  and no other tracked file is a LICENSE, LICENCE or COPYING file. The web package
  (`apps/web/package.json`) and the api package (`apps/api/pyproject.toml`) both declare
  `Apache-2.0`.
  This is an owner decision: the owner chose Apache-2.0 for the public release (2026-11-20,
  「授權你照建議」), which reverses the private-stage decision to leave the file out.
  Waifu Studio's own source needs one licence file that says what it is published under, and a
  second licence file, or a package that declares another licence, would contradict it.
  - pytest: `tests/test_repo_hygiene.py::test_license_is_apache_2_0`

## Unobserved
- A secret placed in `.env.example` under a key that does not end in `TOKEN`, `KEY` or
  `SECRET` is not caught. Direction: misses.
  - pytest: `tests/test_repo_hygiene.py::test_env_example_has_no_secret_values`
- Python-template patterns other than `lib/` and `lib64/` (for example `var/`, `parts/`,
  `downloads/`, `env/`, `target/`) still match a directory of that name at any depth, so an
  application source directory so named would be ignored silently. Direction: misses.
  - pytest: `tests/test_repo_hygiene.py::test_app_lib_dirs_are_not_ignored`
- Whether the CI workflow actually triggers (its `on:` events), and gate-neutralising
  constructs outside the checked recipe and step lines (for example a Makefile variable or a
  wrapper script), are not checked. Direction: misses.
  - pytest: `tests/test_repo_hygiene.py::test_make_check_runs_lint_tests_and_plerosis`
  - pytest: `tests/test_repo_hygiene.py::test_ci_runs_make_check`
