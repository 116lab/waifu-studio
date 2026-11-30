from waifu_api.presets import Preset, PresetCatalog, PresetLora
from waifu_api.required_models import required_model_filenames


def _preset(name: str, model: str, loras: list[PresetLora] | None = None) -> Preset:
    return Preset(
        name=name,
        workflow="txt2img",
        model=model,
        license="test",
        source_url="https://example.test/model",
        style_tags=[],
        negative_tags=[],
        params={},
        rating={},
        loras=loras or [],
    )


def test_required_model_filenames_deduplicates_shared_checkpoints() -> None:
    catalog = PresetCatalog(
        enabled={
            "first": _preset("first", "shared.safetensors"),
            "second": _preset("second", "shared.safetensors"),
            "third": _preset("third", "unique.safetensors"),
        },
        default="first",
    )

    assert required_model_filenames(catalog) == [
        "shared.safetensors",
        "unique.safetensors",
    ]


def test_required_model_filenames_includes_enabled_loras() -> None:
    shared_lora = PresetLora(
        name="shared-style.safetensors",
        strength_model=0.8,
        strength_clip=0.7,
        sha256=None,
        license="test",
        source_url="https://example.test/lora",
    )
    catalog = PresetCatalog(
        enabled={
            "first": _preset("first", "shared.safetensors", [shared_lora]),
            "second": _preset(
                "second",
                "shared.safetensors",
                [
                    shared_lora,
                    PresetLora(
                        name="unique-style.safetensors",
                        strength_model=1.0,
                        strength_clip=1.0,
                        sha256=None,
                        license="test",
                        source_url="https://example.test/lora",
                    ),
                ],
            ),
        },
        default="first",
    )

    assert required_model_filenames(catalog) == [
        "shared-style.safetensors",
        "shared.safetensors",
        "unique-style.safetensors",
    ]
