# Contributing

Thanks for helping. Please read the [Code of Conduct](CODE_OF_CONDUCT.md) first. To report a vulnerability, follow [SECURITY.md](SECURITY.md) and do not open a public issue.

## Set up

The README lists the requirements and how to install plerosis. In short:

- Use [uv](https://docs.astral.sh/uv/) for every Python command. Never use bare `python` or `pip`: run `uv sync`, `uv run pytest`, and so on.
- The web app needs Node 24 (see `.nvmrc`).
- Install plerosis as the README describes; it checks the decisions in `intent/`.

## Decisions live in `intent/`

Each decision is a file in `intent/`, and each cites the tests that hold it. Before you change code:

1. Run `plerosis which <paths>` on the files you will touch, and read the intents it names.
2. Change the intent together with the code and the tests. A change that contradicts an intent needs the intent updated in the same pull request, with the reason.
3. Run `plerosis check --run`. It fails when a cited test no longer resolves.

## Before every commit

Run:

```sh
make check
```

It runs the linter, the format check, the Python tests, the web install, typecheck and unit tests, and `plerosis check --run`. CI runs `make check` and `make smoke-stub`, the Chromium layout check in four shards, the production-preview budget check, and builds the api and web images without pushing them. The protected branch requires green CI.

If you change the UI, also run the layout check locally for UI changes (CI runs it too; it is not part of `make check`):

```sh
npm --prefix apps/web run e2e:layout
```

If you change the api's contract, `make api-types` regenerates the web client's types.

## Pull requests

- Keep a pull request to one change, and describe what changed and why.
- Fill in the pull request template's checklist.
- The maintainer reviews and merges pull requests; the protected branch requires a pull request and green CI. Only the maintainer pushes to the repository; contributors open pull requests.

## Ground rules

- Do not commit secrets, `.env` files, model weights, or your own files in `local/` or anything in `models/` (they are git-ignored on purpose).
- Add no new dependency without saying why in the pull request.
- Keep documentation plain, short and in English; the README is the place for user-facing docs.
- Do not weaken the security checks described in [SECURITY.md](SECURITY.md) without real authentication in their place.
