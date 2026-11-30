import json
import re
from pathlib import Path

from waifu_api.app import create_app

ROOT = Path(__file__).resolve().parents[1]


def test_committed_openapi_matches_the_api() -> None:
    committed_schema = json.loads(
        (ROOT / "apps/web/src/api/openapi.json").read_text(encoding="utf-8")
    )

    assert committed_schema == create_app().openapi()


def test_vite_dev_proxy_forwards_api_host_for_all_api_paths() -> None:
    config = (ROOT / "apps/web/vite.config.ts").read_text(encoding="utf-8")
    paths = (
        "/health",
        "/jobs",
        "/albums",
        "/favorites",
        "/characters",
        "/tag-groups",
        "/presets",
        "/prompt-modules",
        "/tags/analyze",
        "/status",
        "/models",
    )

    for path in paths:
        match = re.search(
            rf'["\x27]{re.escape(path)}["\x27]\s*:\s*\{{([^{{}}]*)\}}',
            config,
        )
        assert match is not None, f"Vite proxy has no entry for {path}"
        assert 'target: "http://127.0.0.1:8000"' in match.group(1)
        assert re.search(r"changeOrigin:\s*true", match.group(1)), (
            f"Vite proxy does not change the origin for {path}"
        )
