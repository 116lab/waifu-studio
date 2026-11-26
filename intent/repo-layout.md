# Repository layout
format: 1
subject: README.md
subject: AGENTS.md
subject: docs/*.md
subject: pyproject.toml
subject: uv.lock
subject: plerosis.toml
subject: .python-version
subject: .nvmrc
subject: .dockerignore
subject: tests/test_repo_layout.py

## Commitments
- Every tracked top-level path is a subject of at least one intent, so `plerosis which` routes
  a change in it to at least one intent; a new top-level path without an intent fails
  `make check`.
  This is a coordinator call, not an owner decision.
  A new uncovered top-level path could bypass the intent routing that the repository check relies on.
  - pytest: `tests/test_repo_layout.py::test_every_top_level_path_has_an_intent`
- `docs/architecture.md` opens by stating that it describes the current state and binds
  nothing, so decisions stay in `intent/` and its tests.
  This is a coordinator call, not an owner decision.
  The architecture page describes current structure, so it must not look like a second source of binding decisions.
  - pytest: `tests/test_repo_layout.py::test_architecture_doc_disclaims_authority`

## Unobserved
- Coverage is checked per top-level path. A new file deep inside an already covered
  directory may match no intent's subject. Direction: misses.
  - pytest: `tests/test_repo_layout.py::test_every_top_level_path_has_an_intent`
