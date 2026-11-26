from __future__ import annotations

import sys

from waifu_api.models_lock import load_effective_lock
from waifu_api.presets import PresetCatalog, load_presets


def required_model_filenames(catalog: PresetCatalog) -> list[str]:
    """Return the model filenames needed by enabled presets."""
    filenames = {preset.model for preset in catalog.enabled.values()}
    filenames.update(
        lora.name for preset in catalog.enabled.values() for lora in preset.loras
    )
    return sorted(filenames)


def main() -> int:
    if sys.argv[1:] == ["--count-lock-rows"]:
        try:
            lock, _digest = load_effective_lock()
        except (OSError, TypeError, ValueError) as exc:
            print(f"cannot load effective lock: {exc}", file=sys.stderr)
            return 1
        print(len(lock.models))
        return 0
    if len(sys.argv) != 1:
        print(
            "usage: python -m waifu_api.required_models [--count-lock-rows]",
            file=sys.stderr,
        )
        return 2
    try:
        filenames = required_model_filenames(load_presets())
    except (OSError, TypeError, ValueError) as exc:
        print(f"cannot load enabled presets: {exc}", file=sys.stderr)
        return 1
    if filenames:
        print("\n".join(f"model\t{filename}" for filename in filenames))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
