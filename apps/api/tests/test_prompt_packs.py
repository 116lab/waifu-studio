from __future__ import annotations

import json
import os
from pathlib import Path

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from waifu_api.app import create_app, require_principal
from waifu_api.prompt_packs import PromptPackLoader

from apps.api.tests.test_jobs_api import _service


def _module(
    key: str = "G-01",
    *,
    title: str = "Cotton layer",
    kind: str = "outfit",
    polarity: str = "style",
    tags: list[str] | None = None,
    description: str | None = "Light woven fabric",
    label: str | None = None,
) -> dict[str, object]:
    module: dict[str, object] = {
        "key": key,
        "title": title,
        "kind": kind,
        "tags": tags if tags is not None else ["cotton", "linen"],
    }
    if label is not None:
        module["label"] = label
    if polarity != "style":
        module["polarity"] = polarity
    if description is not None:
        module["description"] = description
    return module


def _document(
    pack: str = "garments",
    *,
    title: str = "Garment set",
    modules: list[dict[str, object]] | None = None,
    group: str = "Layers",
    section_description: str | None = None,
    pick: str | None = "one",
    preface: str | None = None,
    epilogue: str | None = None,
    group_label: str | None = None,
) -> dict[str, object]:
    group_data: dict[str, object] = {
        "group": group,
        "section": "Clothing",
        "pick": pick,
        "description": "Options for a light layer.",
        "modules": modules if modules is not None else [_module()],
    }
    if group_label is not None:
        group_data["label"] = group_label
    if section_description is not None:
        group_data["section_description"] = section_description

    document: dict[str, object] = {
        "format": 1,
        "pack": pack,
        "title": title,
        "description": "Synthetic pack notes",
        "notes": [{"heading": "Handling", "text": "Keep the fabric dry."}],
        "groups": [group_data],
    }
    if preface is not None:
        document["preface"] = preface
    if epilogue is not None:
        document["epilogue"] = epilogue
    return document


def _write(root: Path, relative: str, document: dict[str, object]) -> Path:
    path = root / "prompts" / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(document, ensure_ascii=False), encoding="utf-8")
    return path


def _write_raw(root: Path, relative: str, source: bytes | str) -> Path:
    path = root / "prompts" / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(source.encode("utf-8") if isinstance(source, str) else source)
    return path


def _pad(source: bytes, size: int) -> bytes:
    assert len(source) <= size
    return source + b" " * (size - len(source))


def test_two_pack_response_pins_order_and_kind_polarity_mapping(tmp_path: Path) -> None:
    root = tmp_path / "local"
    _write(
        root,
        "02-weather.pack.json",
        _document(
            "weather",
            title="Weather cards",
            group="Rain",
            group_label="Rainy days",
            section_description="Soft rain and cloudy conditions.",
            pick="one",
            preface="Choose a quiet weather mood.",
            epilogue="Finish with gentle light.",
            modules=[
                _module(
                    "W-01",
                    title="Soft drizzle",
                    label="Light rain",
                    kind="scene",
                    tags=["rain", "overcast"],
                    description="Low cloud",
                )
            ],
        ),
    )
    _write(
        root,
        "01-fruit.pack.json",
        _document(
            "fruit",
            title="Fruit cards",
            group="Citrus",
            pick="many",
            modules=[
                _module(
                    "F-01",
                    title="Orange slice",
                    kind="food",
                    polarity="negative",
                    tags=["orange", "orange"],
                    description=None,
                )
            ],
        ),
    )

    result = PromptPackLoader(root).load()
    assert result.model_dump() == {
        "modules": [
            {
                "id": "pack:fruit:F-01",
                "name": "Orange slice",
                "label": "",
                "description": "",
                "kind": "negative",
                "category": "food",
                "group": "Citrus",
                "group_label": "",
                "pick": "many",
                "pack": "fruit",
                "pack_title": "Fruit cards",
                "tags": ["orange", "orange"],
                "source": "pack",
            },
            {
                "id": "pack:weather:W-01",
                "name": "Soft drizzle",
                "label": "Light rain",
                "description": "Low cloud",
                "kind": "style",
                "category": "scene",
                "group": "Rain",
                "group_label": "Rainy days",
                "pick": "one",
                "pack": "weather",
                "pack_title": "Weather cards",
                "tags": ["rain", "overcast"],
                "source": "pack",
            },
        ],
        "errors": [],
        "error_count": 0,
    }


def test_empty_roots_hidden_directories_and_other_files_are_ignored(
    tmp_path: Path,
) -> None:
    assert PromptPackLoader(None).load().model_dump() == {
        "modules": [],
        "errors": [],
        "error_count": 0,
    }
    root = tmp_path / "missing-layer"
    assert PromptPackLoader(root).load().modules == []

    hidden_root = tmp_path / "hidden-layer"
    _write(hidden_root, ".hidden/not-a-pack.pack.json", {"not": "valid"})
    visible_dir = hidden_root / "prompts"
    (visible_dir / "readme.json").write_text("{", encoding="utf-8")
    (visible_dir / "notes.txt").write_text("not a pack", encoding="utf-8")
    assert PromptPackLoader(hidden_root).load().model_dump() == {
        "modules": [],
        "errors": [],
        "error_count": 0,
    }


def test_contract_rejects_unknown_duplicate_and_malformed_json(tmp_path: Path) -> None:
    root = tmp_path / "local"
    loader = PromptPackLoader(root)
    valid = json.dumps(_document(), ensure_ascii=False)
    unknown_group = _document()
    unknown_group["groups"] = [
        {**unknown_group["groups"][0], "extra": True}  # type: ignore[index]
    ]
    unknown_note = _document()
    unknown_note["notes"] = [{"heading": "Storage", "text": "Keep dry.", "extra": True}]
    cases = [
        ("unknown-top-level-key", json.dumps({**_document(), "extra": True})),
        (
            "unknown-module-key",
            json.dumps(
                _document(modules=[{**_module(), "extra": True}]),
                ensure_ascii=False,
            ),
        ),
        ("unknown-group-key", json.dumps(unknown_group, ensure_ascii=False)),
        ("unknown-note-key", json.dumps(unknown_note, ensure_ascii=False)),
        ("duplicate-module-key", json.dumps(_document(modules=[_module(), _module()]))),
        ("duplicate-json-key", valid[:-1] + ',"title":"Second title"}'),
        ("malformed", '{"format": 1, "pack": '),
        ("nan", valid.replace('"title": "Garment set"', '"title": NaN', 1)),
    ]
    for filename, source in cases:
        _write_raw(root, f"{filename}.pack.json", source)
        result = loader.load()
        error = next(
            item for item in result.errors if item.path == f"{filename}.pack.json"
        )
        assert error.message
        assert all(module.pack != "garments" for module in result.modules)


def test_optional_pack_fields_and_section_description_contract(tmp_path: Path) -> None:
    root = tmp_path / "accepted"
    _write(
        root,
        "metadata.pack.json",
        _document(
            preface="Set the scene.",
            epilogue="Keep the result cohesive.",
            section_description="Light layers and outer garments.",
        ),
    )
    accepted = PromptPackLoader(root).load()
    assert accepted.error_count == 0
    assert [module.name for module in accepted.modules] == ["Cotton layer"]

    bad_documents: list[tuple[str, dict[str, object]]] = []
    bad = _document()
    bad["preface"] = 7
    bad_documents.append(("wrong-preface-type", bad))
    bad = _document()
    bad["epilogue"] = ["not", "text"]
    bad_documents.append(("wrong-epilogue-type", bad))
    bad = _document()
    group = dict(bad["groups"][0])  # type: ignore[index]
    group["section_description"] = 7
    bad["groups"] = [group]
    bad_documents.append(("wrong-section-description-type", bad))
    bad = _document()
    group = dict(bad["groups"][0])  # type: ignore[index]
    group.pop("section")
    group["section_description"] = "Requires a section."
    bad["groups"] = [group]
    bad_documents.append(("section-description-without-section", bad))

    for filename, document in bad_documents:
        invalid_root = tmp_path / filename
        _write(invalid_root, f"{filename}.pack.json", document)
        rejected = PromptPackLoader(invalid_root).load()
        assert rejected.modules == [], filename
        assert rejected.error_count == 1, filename


def test_validation_errors_name_locations_without_echoing_file_values(
    tmp_path: Path,
) -> None:
    too_long_secret = "SECRET_TOO_LONG_" + "x" * (257 - len("SECRET_TOO_LONG_"))
    cases = [
        (
            "unknown-key",
            {**_document(), "converter_extension": "SECRET_UNKNOWN_VALUE"},
            "converter_extension: extra_forbidden",
            "SECRET_UNKNOWN_VALUE",
        ),
        (
            "wrong-type",
            {**_document(), "description": {"value": "SECRET_WRONG_TYPE"}},
            "description: string_type",
            "SECRET_WRONG_TYPE",
        ),
        (
            "too-long-title",
            {**_document(), "title": too_long_secret},
            "title: string_too_long",
            "SECRET_TOO_LONG_",
        ),
    ]

    for filename, document, expected_message, secret in cases:
        root = tmp_path / filename
        _write(root, f"{filename}.pack.json", document)
        result = PromptPackLoader(root).load()
        assert result.error_count == 1
        message = result.errors[0].message
        assert secret not in message
        assert message == expected_message

    many_errors = {
        **_document(),
        "unknown_a": "SECRET_A",
        "unknown_b": "SECRET_B",
        "unknown_c": "SECRET_C",
        "unknown_d": "SECRET_D",
    }
    root = tmp_path / "many-errors"
    _write(root, "many-errors.pack.json", many_errors)
    message = PromptPackLoader(root).load().errors[0].message
    assert message == (
        "unknown_a: extra_forbidden; unknown_b: extra_forbidden; "
        "unknown_c: extra_forbidden; (+1 more)"
    )
    assert all(
        secret not in message
        for secret in ("SECRET_A", "SECRET_B", "SECRET_C", "SECRET_D")
    )


def test_contract_rejects_invalid_values_and_each_string_boundary(
    tmp_path: Path,
) -> None:
    root = tmp_path / "local"
    loader = PromptPackLoader(root)
    valid = _document(
        "a" * 32,
        title="t" * 256,
        group="g" * 128,
        modules=[
            _module(
                "K" * 64,
                title="m" * 128,
                kind="k" * 32,
                tags=["v" * 256] + ["x"] * 127,
            )
        ],
    )
    path = _write(root, "limits.pack.json", valid)
    accepted = loader.load()
    assert accepted.error_count == 0
    assert len(accepted.modules[0].id) == 5 + 32 + 1 + 64

    bad_documents: list[dict[str, object]] = []
    bad = _document("a" * 33)
    bad_documents.append(bad)
    bad = _document(title="t" * 257)
    bad_documents.append(bad)
    bad = _document(group="g" * 129)
    bad_documents.append(bad)
    bad = _document(modules=[_module("K" * 65)])
    bad_documents.append(bad)
    bad = _document(modules=[_module(title="m" * 129)])
    bad_documents.append(bad)
    bad = _document(modules=[_module(kind="k" * 33)])
    bad_documents.append(bad)
    bad = _document(modules=[_module(tags=["v" * 257])])
    bad_documents.append(bad)
    bad = _document(modules=[_module(tags=["x"] * 129)])
    bad_documents.append(bad)
    bad = _document(modules=[_module(tags=[])])
    bad_documents.append(bad)
    bad = _document(modules=[_module(tags=[""])])
    bad_documents.append(bad)
    bad = _document(pack="Bad-id")
    bad_documents.append(bad)
    bad = _document(pack="")
    bad_documents.append(bad)
    bad = _document(title="")
    bad_documents.append(bad)
    bad = _document(group="")
    bad_documents.append(bad)
    bad = _document(modules=[_module("")])
    bad_documents.append(bad)
    bad = _document(modules=[_module(title="")])
    bad_documents.append(bad)
    bad = _document(modules=[_module(kind="")])
    bad_documents.append(bad)
    bad = _document(modules=[_module("bad/key")])
    bad_documents.append(bad)
    bad = _document(modules=[_module(tags=["comma,inside"])])
    bad_documents.append(bad)
    bad = _document(modules=[_module(tags=["line\nbreak"])])
    bad_documents.append(bad)
    bad = _document(pick="sometimes")
    bad_documents.append(bad)
    bad = _document(modules=[_module(polarity="other")])
    bad_documents.append(bad)
    bad = _document()
    bad["format"] = 2
    bad_documents.append(bad)

    for index, document in enumerate(bad_documents):
        _write(root, "limits.pack.json", document)
        result = loader.load()
        assert result.modules == [], f"invalid case {index} contributed modules"
        assert result.error_count == 1, f"invalid case {index} was not reported"
    assert path.exists()


def test_pick_and_kind_normalize_while_tags_remain_verbatim(tmp_path: Path) -> None:
    root = tmp_path / "local"
    _write(
        root,
        "normalization.pack.json",
        _document(
            modules=[
                _module(
                    kind="  e\u0301  ",
                    tags=[" linen ", "linen", "linen", "camera，angle"],
                )
            ],
            pick=None,
        ),
    )
    result = PromptPackLoader(root).load()
    assert result.error_count == 0
    assert result.modules[0].category == "é"
    assert result.modules[0].pick is None
    assert result.modules[0].tags == [" linen ", "linen", "linen", "camera，angle"]


def test_duplicate_pack_ids_invalidate_both_files_and_error_order_is_stable(
    tmp_path: Path,
) -> None:
    root = tmp_path / "local"
    _write(root, "z/second.pack.json", _document("same", title="Second"))
    _write(root, "a/first.pack.json", _document("same", title="First"))
    _write(root, "b/independent.pack.json", _document("separate", title="Separate"))

    result = PromptPackLoader(root).load()
    assert [module.pack for module in result.modules] == ["separate"]
    assert [error.path for error in result.errors] == [
        "a/first.pack.json",
        "z/second.pack.json",
    ]
    assert "a/first.pack.json" in result.errors[0].message
    assert "z/second.pack.json" in result.errors[1].message


def test_symlink_files_and_directories_are_reported(tmp_path: Path) -> None:
    root = tmp_path / "local"
    prompts = root / "prompts"
    prompts.mkdir(parents=True)
    target_file = tmp_path / "target.pack.json"
    target_file.write_text(json.dumps(_document()), encoding="utf-8")
    target_dir = tmp_path / "target-dir"
    target_dir.mkdir()
    (prompts / "file-link.pack.json").symlink_to(target_file)
    (prompts / "directory-link").symlink_to(target_dir, target_is_directory=True)

    result = PromptPackLoader(root).load()
    assert result.modules == []
    assert [(item.path, item.message) for item in result.errors] == [
        ("directory-link", "symlinks are not allowed"),
        ("file-link.pack.json", "symlinks are not allowed"),
    ]


def test_file_count_limit_accepts_200_and_rejects_the_201st(tmp_path: Path) -> None:
    root = tmp_path / "local"
    for index in range(200):
        _write(root, f"{index:03}.pack.json", _document(f"p{index:03}"))
    result = PromptPackLoader(root).load()
    assert len(result.modules) == 200
    assert result.error_count == 0

    _write(root, "200.pack.json", _document("p200"))
    result = PromptPackLoader(root).load()
    assert len(result.modules) == 200
    assert result.error_count == 1
    assert result.errors[0].path == "200.pack.json"


def test_file_size_and_total_size_accept_limit_and_reject_one_over(
    tmp_path: Path,
) -> None:
    file_bytes = 1024 * 1024
    total_bytes = 16 * 1024 * 1024
    root = tmp_path / "single"
    exact = _pad(json.dumps(_document(), separators=(",", ":")).encode(), file_bytes)
    path = _write_raw(root, "one.pack.json", exact)
    assert len(PromptPackLoader(root).load().modules) == 1
    path.write_bytes(exact + b" ")
    over = PromptPackLoader(root).load()
    assert over.modules == []
    assert over.error_count == 1
    assert "exceeds" in over.errors[0].message

    total_root = tmp_path / "total"
    for index in range(total_bytes // file_bytes):
        one_pack = json.dumps(_document(f"p{index}"), separators=(",", ":")).encode()
        exact_total = _pad(one_pack, file_bytes)
        _write_raw(total_root, f"{index:02}.pack.json", exact_total)
    total = PromptPackLoader(total_root).load()
    assert len(total.modules) == total_bytes // file_bytes
    assert total.error_count == 0

    _write(total_root, "16.pack.json", _document("p16"))
    total_over = PromptPackLoader(total_root).load()
    assert len(total_over.modules) == total_bytes // file_bytes
    assert total_over.error_count == 1
    assert total_over.errors[0].path == "16.pack.json"
    assert "in total" in total_over.errors[0].message


def test_module_count_limit_accepts_5000_and_rejects_5001(tmp_path: Path) -> None:
    root = tmp_path / "local"

    def many_modules(count: int) -> dict[str, object]:
        return _document(
            modules=[
                _module(f"M{index:04}", title="Module", tags=["pear"], description=None)
                for index in range(count)
            ]
        )

    path = _write(root, "many.pack.json", many_modules(5000))
    assert path.stat().st_size <= 1024 * 1024
    result = PromptPackLoader(root).load()
    assert len(result.modules) == 5000
    assert result.error_count == 0

    _write(root, "many.pack.json", many_modules(5001))
    result = PromptPackLoader(root).load()
    assert result.modules == []
    assert result.error_count == 1
    assert "exceed 5000" in result.errors[0].message


def test_json_depth_limit_is_32_and_one_over_is_rejected(tmp_path: Path) -> None:
    root = tmp_path / "local"
    valid = json.dumps(_document(), separators=(",", ":"))[:-1]

    def with_depth(depth: int) -> str:
        nested = "[" * (depth - 1) + "0" + "]" * (depth - 1)
        return valid + ',"unknown":' + nested + "}"

    _write_raw(root, "depth.pack.json", with_depth(32))
    at_limit = PromptPackLoader(root).load()
    assert at_limit.error_count == 1
    assert "nesting" not in at_limit.errors[0].message

    _write_raw(root, "depth.pack.json", with_depth(33))
    over = PromptPackLoader(root).load()
    assert over.error_count == 1
    assert "nesting exceeds 32" in over.errors[0].message


def test_error_count_is_total_and_only_first_50_are_returned(tmp_path: Path) -> None:
    root = tmp_path / "local"
    for index in range(50):
        _write(root, f"bad-{index:02}.pack.json", {"unknown": True})
    at_limit = PromptPackLoader(root).load()
    assert at_limit.error_count == 50
    assert len(at_limit.errors) == 50

    _write(root, "bad-50.pack.json", {"unknown": True})
    over = PromptPackLoader(root).load()
    assert over.error_count == 51
    assert len(over.errors) == 50
    assert over.errors[0].path == "bad-00.pack.json"
    assert over.errors[-1].path == "bad-49.pack.json"


def test_content_hash_cache_observes_same_size_same_mtime_and_file_changes(
    tmp_path: Path,
) -> None:
    root = tmp_path / "local"
    path = _write(root, "weather.pack.json", _document("weather", title="Weather set"))
    loader = PromptPackLoader(root)
    assert loader.load().modules[0].pack_title == "Weather set"
    old_stat = path.stat()

    changed = json.dumps(
        _document("weather", title="Weather kit"), ensure_ascii=False
    ).encode("utf-8")
    assert len(changed) == old_stat.st_size
    path.write_bytes(changed)
    os.utime(path, ns=(old_stat.st_atime_ns, old_stat.st_mtime_ns))
    changed_stat = path.stat()
    assert changed_stat.st_size == old_stat.st_size
    assert changed_stat.st_mtime_ns == old_stat.st_mtime_ns
    assert loader.load().modules[0].pack_title == "Weather kit"

    _write_raw(path.parent.parent, "weather.pack.json", b"{bad json")
    invalidated = loader.load()
    assert invalidated.modules == []
    assert invalidated.error_count == 1

    path.unlink()
    assert loader.load().modules == []
    _write(root, "fruit.pack.json", _document("fruit", title="Citrus fruit"))
    assert [module.pack for module in loader.load().modules] == ["fruit"]


def test_prompt_modules_route_requires_principal_and_serves_two_pack_fixture(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = tmp_path / "local"
    _write(
        root,
        "weather.pack.json",
        _document(
            "weather",
            title="Weather cards",
            group="Rain",
            group_label="Rainy days",
            section_description="Soft rain and cloudy conditions.",
            pick="one",
            preface="Choose a quiet weather mood.",
            epilogue="Finish with gentle light.",
            modules=[
                _module(
                    "W-01",
                    title="Soft drizzle",
                    label="Light rain",
                    kind="scene",
                    tags=["rain", "overcast"],
                    description="Low cloud",
                )
            ],
        ),
    )
    _write(
        root,
        "fruit.pack.json",
        _document(
            "fruit",
            title="Fruit cards",
            group="Citrus",
            pick="many",
            modules=[
                _module(
                    "F-01",
                    title="Orange slice",
                    kind="food",
                    polarity="negative",
                    tags=["orange", "orange"],
                    description=None,
                )
            ],
        ),
    )
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(root))
    app = create_app(_service(tmp_path, fake_comfyui))
    with TestClient(app) as client:
        response = client.get("/prompt-modules")
        assert response.status_code == 200
        assert response.json() == {
            "modules": [
                {
                    "id": "pack:fruit:F-01",
                    "name": "Orange slice",
                    "label": "",
                    "description": "",
                    "kind": "negative",
                    "category": "food",
                    "group": "Citrus",
                    "group_label": "",
                    "pick": "many",
                    "pack": "fruit",
                    "pack_title": "Fruit cards",
                    "tags": ["orange", "orange"],
                    "source": "pack",
                },
                {
                    "id": "pack:weather:W-01",
                    "name": "Soft drizzle",
                    "label": "Light rain",
                    "description": "Low cloud",
                    "kind": "style",
                    "category": "scene",
                    "group": "Rain",
                    "group_label": "Rainy days",
                    "pick": "one",
                    "pack": "weather",
                    "pack_title": "Weather cards",
                    "tags": ["rain", "overcast"],
                    "source": "pack",
                },
            ],
            "errors": [],
            "error_count": 0,
        }

        def refuse() -> None:
            raise HTTPException(status_code=401, detail="unauthorized")

        app.dependency_overrides[require_principal] = refuse
        assert client.get("/prompt-modules").status_code == 401


def test_errors_are_sorted_by_path_whatever_order_they_are_found(
    tmp_path: Path,
) -> None:
    root = tmp_path / "local"
    _write_raw(root, "a-bad.pack.json", "{")
    target = tmp_path / "target.pack.json"
    target.write_text(json.dumps(_document()), encoding="utf-8")
    (root / "prompts" / "z-link.pack.json").symlink_to(target)

    result = PromptPackLoader(root).load()
    assert [item.path for item in result.errors] == [
        "a-bad.pack.json",
        "z-link.pack.json",
    ]


def test_a_symlinked_prompts_directory_is_rejected(tmp_path: Path) -> None:
    real = tmp_path / "real"
    real.mkdir()
    (real / "ok.pack.json").write_text(json.dumps(_document()), encoding="utf-8")
    root = tmp_path / "local"
    root.mkdir()
    (root / "prompts").symlink_to(real, target_is_directory=True)

    result = PromptPackLoader(root).load()
    assert result.modules == []
    assert [(item.path, item.message) for item in result.errors] == [
        (".", "symlinks are not allowed")
    ]


def test_json_constants_are_named_in_the_error(tmp_path: Path) -> None:
    root = tmp_path / "local"
    _write_raw(root, "nan.pack.json", '{"format": 1, "pack": NaN}')
    result = PromptPackLoader(root).load()
    assert result.modules == []
    assert "invalid JSON constant NaN" in result.errors[0].message


def test_labels_are_optional_bounded_and_never_replace_the_title(
    tmp_path: Path,
) -> None:
    root = tmp_path / "local"
    _write(
        root,
        "ok.pack.json",
        _document(
            "ok",
            group="Layers",
            group_label="L" * 128,
            modules=[
                _module("A-01", title="Original heading", label="M" * 128),
                _module("A-02", title="Second heading"),
            ],
        ),
    )
    result = PromptPackLoader(root).load()
    assert result.errors == []
    first, second = result.modules
    assert (first.name, first.label, first.group_label) == (
        "Original heading",
        "M" * 128,
        "L" * 128,
    )
    assert (second.name, second.label) == ("Second heading", "")


@pytest.mark.parametrize(
    "mutate",
    [
        lambda d: d["groups"][0]["modules"][0].update(label=""),
        lambda d: d["groups"][0]["modules"][0].update(label="M" * 129),
        lambda d: d["groups"][0]["modules"][0].update(label=3),
        lambda d: d["groups"][0].update(label=""),
        lambda d: d["groups"][0].update(label="G" * 129),
    ],
)
def test_invalid_labels_invalidate_only_their_file(tmp_path: Path, mutate) -> None:
    root = tmp_path / "local"
    bad = _document("bad")
    mutate(bad)
    _write(root, "bad.pack.json", bad)
    _write(root, "good.pack.json", _document("good"))
    result = PromptPackLoader(root).load()
    assert [module.pack for module in result.modules] == ["good"]
    assert result.error_count == 1
    assert result.errors[0].path == "bad.pack.json"
