import os
import re
import sys
from pathlib import Path

import pytest
import yaml
from pydantic import ValidationError
from waifu_api.models_lock import ModelsLock, load_lock
from waifu_api.workflows import Workflow, load_registry

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "api" / "tests"))

from fakes.definitions import (
    IMG2IMG_WORKFLOW,
    MODEL_FILENAME,
    TXT2IMG_WORKFLOW,
    write_synthetic_workflows,
)


def valid_lock_data() -> dict[str, object]:
    return {
        "models": [
            {
                "filename": MODEL_FILENAME,
                "kind": "checkpoint",
                "size": 4,
                "sha256": None,
                "source_url": "https://models.example.test/card",
                "download_url": "https://models.example.test/model.safetensors",
                "license": "Synthetic test license",
                "min_vram": 1,
                "tested_on": ["synthetic fixture"],
                "required_by": [TXT2IMG_WORKFLOW, IMG2IMG_WORKFLOW],
            }
        ]
    }


def write_lock(tmp_path: Path, data: dict[str, object]) -> Path:
    path = tmp_path / "models.lock.yaml"
    path.write_text(yaml.safe_dump(data, sort_keys=False))
    return path


def test_every_entry_has_license_and_source_url() -> None:
    ModelsLock.model_validate(valid_lock_data())

    empty_license = valid_lock_data()
    empty_license["models"][0]["license"] = ""
    with pytest.raises(ValidationError, match="license"):
        ModelsLock.model_validate(empty_license)

    missing_source_url = valid_lock_data()
    del missing_source_url["models"][0]["source_url"]
    with pytest.raises(ValidationError, match="source_url"):
        ModelsLock.model_validate(missing_source_url)


def test_sha256_is_null_or_hex() -> None:
    valid_sha_data = valid_lock_data()
    valid_sha_data["models"][0]["sha256"] = "a" * 64
    ModelsLock.model_validate(valid_sha_data)

    for invalid_sha in ("abc", "A" * 64, "g" * 64):
        bad_data = valid_lock_data()
        bad_data["models"][0]["sha256"] = invalid_sha
        with pytest.raises(ValidationError, match="sha256"):
            ModelsLock.model_validate(bad_data)


def test_download_url_is_optional() -> None:
    legacy_data = valid_lock_data()
    legacy_data["models"][0].pop("download_url")
    validated = ModelsLock.model_validate(legacy_data).models[0]
    assert validated.download_url is None
    assert validated.download_auth is None

    explicit_data = valid_lock_data()
    explicit_data["models"][0]["download_url"] = "https://example.test/model.bin"
    assert (
        ModelsLock.model_validate(explicit_data).models[0].download_url
        == "https://example.test/model.bin"
    )


@pytest.mark.parametrize(
    "download_url",
    [
        "http://example.test/model.bin",
        "https://",
        "https:///model.bin",
        "https://user:pass@example.test/model.bin",
        "https://@example.test/model.bin",
        "https://[::1/model.bin",
    ],
)
def test_download_url_requires_https_host_without_userinfo(
    tmp_path: Path, download_url: str
) -> None:
    data = valid_lock_data()
    data["models"][0]["download_url"] = download_url
    with pytest.raises(ValueError, match="download_url must be an https:// URL"):
        load_lock(write_lock(tmp_path, data))


def test_download_url_accepts_https_host_without_userinfo() -> None:
    data = valid_lock_data()
    data["models"][0]["download_url"] = "https://downloads.example.test/model.bin"
    assert (
        ModelsLock.model_validate(data).models[0].download_url
        == "https://downloads.example.test/model.bin"
    )


@pytest.mark.parametrize("download_auth", ["", "header", "bearer"])
def test_download_auth_accepts_only_token(download_auth: str) -> None:
    data = valid_lock_data()
    data["models"][0]["download_auth"] = download_auth
    with pytest.raises(ValidationError, match="download_auth"):
        ModelsLock.model_validate(data)


@pytest.mark.parametrize(
    "download_url", [None, "http://example.test/model.bin", "https://"]
)
def test_download_auth_requires_https_download_url_with_host(
    download_url: str | None,
) -> None:
    data = valid_lock_data()
    data["models"][0]["download_url"] = download_url
    data["models"][0]["download_auth"] = "token"
    with pytest.raises(
        ValidationError, match="download_auth: token requires an https:// download_url"
    ):
        ModelsLock.model_validate(data)


@pytest.mark.parametrize(
    "filename",
    [
        "",
        "nested/model.safetensors",
        r"nested\model.safetensors",
        "bad\nname.safetensors",
        ".hidden.safetensors",
        "has space.safetensors",
        "semi;colon.safetensors",
        "$(touch marker).safetensors",
    ],
)
def test_load_lock_rejects_non_bare_filenames(tmp_path: Path, filename: str) -> None:
    data = valid_lock_data()
    data["models"][0]["filename"] = filename
    with pytest.raises(ValueError, match=r"invalid models lock.*(?s:.*)pattern"):
        load_lock(write_lock(tmp_path, data))


def test_lock_filenames_match_ascii_safe_pattern() -> None:
    pattern = r"^[A-Za-z0-9][A-Za-z0-9._+-]*$"
    data = valid_lock_data()
    assert re.fullmatch(pattern, data["models"][0]["filename"])


def assert_model_entries_are_unique(lock: ModelsLock) -> None:
    seen_pairs: set[tuple[str, str]] = set()
    seen_filenames: set[str] = set()
    for entry in lock.models:
        pair = (entry.filename, entry.kind)
        assert pair not in seen_pairs, f"duplicate model entry {pair}"
        assert entry.filename not in seen_filenames, (
            f"duplicate model filename {entry.filename} across kinds"
        )
        seen_pairs.add(pair)
        seen_filenames.add(entry.filename)


def test_model_lock_entries_have_unique_filenames_and_kinds() -> None:
    lock = ModelsLock.model_validate(valid_lock_data())
    assert_model_entries_are_unique(lock)

    duplicated_entry = lock.models[0].model_copy(deep=True)
    duplicated_lock = lock.model_copy(
        update={"models": [*lock.models, duplicated_entry]}
    )
    with pytest.raises(AssertionError, match="duplicate model entry"):
        assert_model_entries_are_unique(duplicated_lock)

    same_filename_other_kind = lock.models[0].model_copy(update={"kind": "lora"})
    cross_kind_lock = lock.model_copy(
        update={"models": [*lock.models, same_filename_other_kind]}
    )
    with pytest.raises(AssertionError, match="duplicate model filename"):
        assert_model_entries_are_unique(cross_kind_lock)


def test_lora_required_by_names_known_workflows_without_a_workflow_loader(
    tmp_path: Path,
) -> None:
    workflows_dir = write_synthetic_workflows(tmp_path / "workflows")
    workflows = load_registry(workflows_dir)
    lock = ModelsLock.model_validate(valid_lock_data())
    lora = lock.models[0].model_copy(
        update={
            "filename": "style.safetensors",
            "kind": "lora",
            "required_by": [TXT2IMG_WORKFLOW],
        }
    )
    lora_lock = ModelsLock(models=[lock.models[0], lora])

    assert all(
        "style.safetensors" not in str(node["inputs"])
        for workflow in workflows.values()
        for node in workflow.api.values()
    )
    assert_workflow_models_are_locked(workflows, lora_lock)

    unknown_lora = lora.model_copy(update={"required_by": ["missing-workflow"]})
    with pytest.raises(AssertionError, match="unknown workflows"):
        assert_workflow_models_are_locked(
            workflows, ModelsLock(models=[lock.models[0], unknown_lora])
        )


def test_lora_docs_explain_path_cache_versioning() -> None:
    guide = (ROOT / "docs/adding-models.md").read_text(encoding="utf-8")
    assert (
        "Give each LoRA version a new filename because ComfyUI caches a LoRA by path."
        in guide
    )


def test_every_entry_has_min_vram_and_tested_on() -> None:
    ModelsLock.model_validate(valid_lock_data())
    missing_min_vram = valid_lock_data()
    del missing_min_vram["models"][0]["min_vram"]
    with pytest.raises(ValidationError, match="min_vram"):
        ModelsLock.model_validate(missing_min_vram)

    zero_min_vram = valid_lock_data()
    zero_min_vram["models"][0]["min_vram"] = 0
    with pytest.raises(ValidationError, match="min_vram"):
        ModelsLock.model_validate(zero_min_vram)

    missing_tested_on = valid_lock_data()
    del missing_tested_on["models"][0]["tested_on"]
    with pytest.raises(ValidationError, match="tested_on"):
        ModelsLock.model_validate(missing_tested_on)


def assert_workflow_models_are_locked(
    workflows: dict[str, Workflow], lock: ModelsLock
) -> None:
    workflow_names = set(workflows)
    checkpoint_entries = {
        entry.filename: entry for entry in lock.models if entry.kind == "checkpoint"
    }
    for workflow_name, workflow in workflows.items():
        for node in workflow.api.values():
            if "ckpt_name" in node["inputs"]:
                checkpoint = node["inputs"]["ckpt_name"]
                assert checkpoint in checkpoint_entries, (
                    f"{workflow_name} loads unlocked checkpoint {checkpoint}"
                )
                assert workflow_name in checkpoint_entries[checkpoint].required_by, (
                    f"{checkpoint} does not list workflow {workflow_name} in required_by"
                )
    for entry in lock.models:
        unknown_workflows = set(entry.required_by) - workflow_names
        assert not unknown_workflows, (
            f"{entry.filename} requires unknown workflows {sorted(unknown_workflows)}"
        )


def test_workflow_checkpoints_are_locked(tmp_path: Path) -> None:
    workflows = load_registry(write_synthetic_workflows(tmp_path / "workflows"))
    lock = ModelsLock.model_validate(valid_lock_data())
    assert_workflow_models_are_locked(workflows, lock)

    bad_workflows = dict(workflows)
    bad_txt2img = workflows[TXT2IMG_WORKFLOW].model_copy(deep=True)
    bad_txt2img.api["1"]["inputs"]["ckpt_name"] = "missing.safetensors"
    bad_workflows[TXT2IMG_WORKFLOW] = bad_txt2img
    with pytest.raises(AssertionError, match="missing.safetensors"):
        assert_workflow_models_are_locked(bad_workflows, lock)

    bad_lock = lock.model_copy(
        update={
            "models": [
                lock.models[0].model_copy(update={"required_by": [TXT2IMG_WORKFLOW]})
            ]
        }
    )
    with pytest.raises(
        AssertionError,
        match=f"does not list workflow {IMG2IMG_WORKFLOW} in required_by",
    ):
        assert_workflow_models_are_locked(workflows, bad_lock)


@pytest.mark.parametrize("workflow_name", [TXT2IMG_WORKFLOW, IMG2IMG_WORKFLOW])
def test_checkpoint_required_by_must_list_each_workflow(
    tmp_path: Path, workflow_name: str
) -> None:
    workflows = load_registry(write_synthetic_workflows(tmp_path / "workflows"))
    lock = ModelsLock.model_validate(valid_lock_data())
    checkpoint = workflows[workflow_name].api["1"]["inputs"]["ckpt_name"]
    bad_models = [
        entry.model_copy(
            update={
                "required_by": [
                    required_workflow
                    for required_workflow in entry.required_by
                    if required_workflow != workflow_name
                ]
            }
        )
        if entry.filename == checkpoint
        else entry
        for entry in lock.models
    ]
    with pytest.raises(
        AssertionError,
        match=f"does not list workflow {workflow_name} in required_by",
    ):
        assert_workflow_models_are_locked(workflows, ModelsLock(models=bad_models))


@pytest.mark.parametrize(
    "source_url",
    [
        "javascript:alert(1)",
        "data:text/html,<script>alert(1)</script>",
        "ftp://example.test/model",
        "//example.test/model",
        "/model-card",
        " https://example.test/model",
        "https:example.test/model",
        "http://",
        "https://",
        "http:///model",
        "https://?model=card",
        "https://#model",
    ],
)
def test_load_lock_rejects_non_http_source_urls(
    tmp_path: Path, source_url: str
) -> None:
    data = valid_lock_data()
    data["models"][0]["source_url"] = source_url
    with pytest.raises(
        ValueError,
        match=(
            r"invalid models lock.*(?s:.*)"
            r"source_url must start with http:// or https:// and include a host"
        ),
    ):
        load_lock(write_lock(tmp_path, data))


@pytest.mark.parametrize(
    "source_url", ["http://example.test/model", "https://example.test/model"]
)
def test_load_lock_accepts_http_source_urls(tmp_path: Path, source_url: str) -> None:
    data = valid_lock_data()
    data["models"][0]["source_url"] = source_url
    assert load_lock(write_lock(tmp_path, data)).models[0].source_url == source_url


def tagger_rows() -> list[dict[str, object]]:
    common = {
        "kind": "tagger",
        "size": 4,
        "sha256": "a" * 64,
        "source_url": "https://models.example.test/tagger-card",
        "license": "Synthetic test license",
        "tested_on": [],
        "required_by": [],
    }
    return [
        {"filename": "tagger.onnx", **common, "tags_csv": "tagger-tags.csv"},
        {"filename": "tagger-tags.csv", **common},
    ]


def test_tagger_kind_needs_sha256_and_no_min_vram_while_others_need_min_vram() -> None:
    lock = ModelsLock.model_validate({"models": tagger_rows()})
    assert [entry.min_vram for entry in lock.models] == [None, None]

    without_sha256 = tagger_rows()
    without_sha256[1]["sha256"] = None
    with pytest.raises(ValidationError, match="sha256: the api checks a tagger file"):
        ModelsLock.model_validate({"models": without_sha256})

    with_min_vram = tagger_rows()
    with_min_vram[0]["min_vram"] = 1
    with pytest.raises(ValidationError, match="min_vram: a tagger runs on the CPU"):
        ModelsLock.model_validate({"models": with_min_vram})

    for kind in ("checkpoint", "vae", "lora", "upscaler", "other"):
        missing = valid_lock_data()
        missing["models"][0]["kind"] = kind
        del missing["models"][0]["min_vram"]
        with pytest.raises(ValidationError, match="min_vram"):
            ModelsLock.model_validate(missing)
        explicit_null = valid_lock_data()
        explicit_null["models"][0]["kind"] = kind
        explicit_null["models"][0]["min_vram"] = None
        with pytest.raises(ValidationError, match="min_vram"):
            ModelsLock.model_validate(explicit_null)


@pytest.mark.parametrize(
    ("change", "message"),
    [
        (lambda rows: rows[0].pop("tags_csv"), "names its tags CSV row"),
        (lambda rows: rows[0].update(tags_csv="other.csv"), "is not a tagger .csv"),
        (lambda rows: rows[1].update(tags_csv="tagger.onnx"), "only a tagger model"),
        (lambda rows: rows[1].update(filename="tagger-tags.txt"), "ends in .onnx"),
        (lambda rows: rows[0].update(tags_csv="tagger.onnx"), "is not a tagger .csv"),
        (lambda rows: rows.pop(0), "named by no tagger model"),
        (
            lambda rows: rows.extend(
                [
                    {**rows[0], "filename": "second.onnx", "tags_csv": "second.csv"},
                    {**rows[1], "filename": "second.csv"},
                ]
            ),
            "at most one tagger model",
        ),
    ],
)
def test_tagger_model_names_a_tags_csv_row_of_the_same_lock(change, message) -> None:
    rows = tagger_rows()
    change(rows)
    with pytest.raises(ValidationError, match=message):
        ModelsLock.model_validate({"models": rows})


def test_tags_csv_belongs_to_tagger_models_only() -> None:
    data = valid_lock_data()
    data["models"][0]["tags_csv"] = "tagger-tags.csv"
    with pytest.raises(ValidationError, match="only a tagger model"):
        ModelsLock.model_validate(data)

    not_a_tagger = tagger_rows()
    not_a_tagger[1].update(kind="other", min_vram=1)
    with pytest.raises(ValidationError, match="is not a tagger .csv"):
        ModelsLock.model_validate({"models": not_a_tagger})


def test_effective_lock_loads_a_user_tagger_pair(tmp_path: Path) -> None:
    from waifu_api.models_lock import load_effective_lock, tagger_pairs

    user_dir = Path(os.environ["WAIFU_LOCAL_DIR"])
    (user_dir / "models.lock.yaml").write_text(
        yaml.safe_dump({"models": tagger_rows()}, sort_keys=False)
    )
    lock, _digest = load_effective_lock()
    pairs = tagger_pairs(lock.models)
    assert [(model.filename, tags.filename) for model, tags in pairs] == [
        ("tagger.onnx", "tagger-tags.csv")
    ]

    orphan = tagger_rows()[1:]
    (user_dir / "models.lock.yaml").write_text(yaml.safe_dump({"models": orphan}))
    with pytest.raises(ValueError, match="(?s)user layer models lock .*named by no"):
        load_effective_lock()


def test_repository_lock_names_no_tagger() -> None:
    assert [
        e for e in load_lock(ROOT / "models.lock.yaml").models if e.kind == "tagger"
    ] == []


def readme_tagger_section() -> str:
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    start = readme.index("## Reverse tags (WD14 tagger)")
    return readme[start : readme.index("\n## ", start + 1)]


def test_readme_documents_the_tagger_format_and_a_row_template_that_loads() -> None:
    section = readme_tagger_section()
    for fact in (
        "`tag_id,name,category,count`",
        "Category `0` is a",
        "`4` a character tag and `9` a rating",
        "`general`,\n  `sensitive`, `questionable` and `explicit`",
        "`models/taggers/`",
        "`kind: tagger`",
        "`tags_csv`",
        "no `min_vram`",
        "[batch, size, size, 3]",
        "BGR",
    ):
        assert fact in section, fact
    # The project names no model, source or address.
    assert "http://" not in section and "https://" not in section
    assert set(re.findall(r"[\w.-]+\.onnx", section)) == {"my-tagger.onnx"}

    template = re.search(r"```yaml\n(.*?)```", section, re.DOTALL).group(1)
    filled = (
        template.replace("<size in bytes>", "4")
        .replace("<sha256>", "a" * 64)
        .replace("<the http(s) page the file came from>", "https://example.test/t")
        .replace("<the licence you accepted>", "test")
    )
    assert "<" not in filled
    lock = ModelsLock.model_validate(yaml.safe_load(filled))
    assert [(entry.kind, entry.tags_csv) for entry in lock.models] == [
        ("tagger", "my-tagger-tags.csv"),
        ("tagger", None),
    ]
    guide = (ROOT / "docs" / "adding-models.md").read_text(encoding="utf-8")
    assert "The README section “Reverse tags (WD14\ntagger)”" in guide


def test_readme_says_the_tool_needs_the_models_folder_mounted_and_swarm_has_none() -> (
    None
):
    section = readme_tagger_section()
    assert "the tool needs that mount" in section
    assert "The Swarm stack does not mount the models folder into the api" in section


def detector_row(**changes: object) -> dict[str, object]:
    return {
        "filename": "detector.pt",
        "kind": "detector",
        "detector_type": "bbox",
        "size": 4,
        "sha256": "a" * 64,
        "source_url": "https://models.example.test/detector-card",
        "license": "Synthetic test license",
        "min_vram": 512,
        "tested_on": [],
        "required_by": [],
        **changes,
    }


@pytest.mark.parametrize(
    ("changes", "message"),
    [
        ({"detector_type": None}, "detector_type: a detector is bbox or segm"),
        ({"detector_type": "pose"}, "detector_type"),
        ({"sha256": None}, "sha256: a detector file is a pickle"),
        ({"filename": "detector.safetensors"}, "filename: a detector file ends in .pt"),
        ({"min_vram": None}, "min_vram: required for this kind"),
        ({"tags_csv": "tags.csv"}, "only a tagger model"),
    ],
)
def test_detector_kind_names_its_type_a_pt_file_a_sha256_and_min_vram(
    changes: dict[str, object], message: str
) -> None:
    for detector_type in ("bbox", "segm"):
        lock = ModelsLock.model_validate(
            {"models": [detector_row(detector_type=detector_type)]}
        )
        assert lock.models[0].detector_type == detector_type
    with pytest.raises(ValidationError, match=message):
        ModelsLock.model_validate({"models": [detector_row(**changes)]})


def test_detector_type_belongs_to_detectors_only() -> None:
    data = valid_lock_data()
    data["models"][0]["detector_type"] = "bbox"
    with pytest.raises(ValidationError, match="only a detector has one"):
        ModelsLock.model_validate(data)


def test_effective_lock_loads_a_user_detector() -> None:
    from waifu_api.models_lock import detector_name, load_effective_lock

    user_dir = Path(os.environ["WAIFU_LOCAL_DIR"])
    (user_dir / "models.lock.yaml").write_text(
        yaml.safe_dump(
            {"models": [detector_row(filename="segm.pt", detector_type="segm")]}
        )
    )
    lock, _digest = load_effective_lock()
    assert [detector_name(entry) for entry in lock.models] == ["segm/segm.pt"]


def test_repository_lock_names_no_detector() -> None:
    assert [
        e for e in load_lock(ROOT / "models.lock.yaml").models if e.kind == "detector"
    ] == []


def readme_detector_section() -> str:
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    start = readme.index("## Region detail (detectors)")
    return readme[start : readme.index("\n## ", start + 1)]


def test_readme_documents_the_detector_format_and_a_row_template_that_loads() -> None:
    section = readme_detector_section()
    for fact in (
        "`kind: detector`",
        "`detector_type`",
        "`models/ultralytics/bbox/`",
        "`models/ultralytics/segm/`",
        "`.pt`",
        "`sha256`",
        "`min_vram`",
        "`detail_workflow`",
    ):
        assert fact in section, fact
    # The project names no model, source or address.
    assert "http://" not in section and "https://" not in section
    assert set(re.findall(r"[\w.-]+\.pt\b", section)) == {"my-detector.pt"}

    template = re.search(r"```yaml\n(.*?)```", section, re.DOTALL).group(1)
    filled = (
        template.replace("<size in bytes>", "4")
        .replace("<sha256>", "a" * 64)
        .replace("<MiB>", "512")
        .replace("<the http(s) page the file came from>", "https://example.test/d")
        .replace("<the licence you accepted>", "test")
    )
    assert "<" not in filled
    lock = ModelsLock.model_validate(yaml.safe_load(filled))
    assert [(entry.kind, entry.detector_type) for entry in lock.models] == [
        ("detector", "bbox")
    ]
