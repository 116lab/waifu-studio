# Working in this repository

## Decisions

Decisions live in `intent/`, each citing the tests that hold it; `plerosis check --run` checks that those citations still resolve. Before changing code, run `plerosis which <paths>` and read the named intents. Update the intent together with the code and tests.

## Development

Use `uv` for Python commands; never use bare `python` or `pip`. Run `make check` before every commit.

## Coordination

Coordinate work through Symm handoffs and Fornax skills.
