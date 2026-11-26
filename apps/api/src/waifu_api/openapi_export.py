from __future__ import annotations

import json
import sys
from pathlib import Path

from waifu_api.app import create_app


def export_openapi(path: Path) -> None:
    # OpenAPI generation does not enter the FastAPI lifespan, where services are built.
    schema = create_app().openapi()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(schema, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    if len(args) != 1:
        print("usage: python -m waifu_api.openapi_export <path>", file=sys.stderr)
        return 2
    export_openapi(Path(args[0]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
