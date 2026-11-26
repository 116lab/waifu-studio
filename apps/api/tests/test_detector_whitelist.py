from __future__ import annotations

import hashlib
import os
import subprocess
import sys
from pathlib import Path

import pytest
import yaml
from waifu_api.detector_whitelist import WHITELIST_NAME, whitelist_text, write_whitelist
from waifu_api.models_lock import ModelsLock

DIGEST = hashlib.sha256(b"x").hexdigest()


def row(filename: str, kind: str, **changes: object) -> dict[str, object]:
    return {
        "filename": filename,
        "kind": kind,
        "size": 1,
        "sha256": DIGEST,
        "source_url": "https://models.example.test/card",
        "license": "test",
        "min_vram": 512,
        "tested_on": [],
        "required_by": [],
        **changes,
    }


def mixed_lock() -> ModelsLock:
    return ModelsLock.model_validate(
        {
            "models": [
                row("segm-detector.pt", "detector", detector_type="segm"),
                row("checkpoint.safetensors", "checkpoint", sha256=None),
                row("style.safetensors", "lora"),
                row("bbox-detector.pt", "detector", detector_type="bbox"),
                row("tagger.onnx", "tagger", min_vram=None, tags_csv="tags.csv"),
                row("tags.csv", "tagger", min_vram=None),
            ]
        }
    )


def subpack_reads(text: str) -> set[str]:
    """The names Impact Subpack's load_whitelist takes from the file: stripped lines that are not
    comments, by base name."""
    return {
        os.path.basename(line.strip())
        for line in text.splitlines()
        if line.strip() and not line.strip().startswith("#")
    }


def test_the_whitelist_lists_exactly_the_locked_detectors() -> None:
    text = whitelist_text(mixed_lock())

    assert subpack_reads(text) == {"bbox-detector.pt", "segm-detector.pt"}
    assert text.splitlines()[-2:] == ["bbox-detector.pt", "segm-detector.pt"]
    assert subpack_reads(whitelist_text(ModelsLock(models=[]))) == set()


def test_a_detector_file_the_lock_does_not_register_is_never_listed(
    tmp_path: Path,
) -> None:
    models = tmp_path / "models"
    for folder in ("bbox", "segm"):
        (models / "ultralytics" / folder).mkdir(parents=True)
    (models / "ultralytics" / "bbox" / "bbox-detector.pt").write_bytes(b"x")
    (models / "ultralytics" / "bbox" / "dropped-in.pt").write_bytes(b"x")
    (models / "ultralytics" / "segm" / "other.pt").write_bytes(b"x")

    target = write_whitelist(models / "impact-subpack", mixed_lock())

    assert target == models / "impact-subpack" / WHITELIST_NAME
    assert subpack_reads(target.read_text()) == {"bbox-detector.pt", "segm-detector.pt"}
    assert target.stat().st_mode & 0o777 == 0o644


def test_writing_replaces_the_whole_list_and_leaves_no_temporary_file(
    tmp_path: Path,
) -> None:
    folder = tmp_path / "impact-subpack"
    folder.mkdir()
    (folder / WHITELIST_NAME).write_text("stale.pt\nbbox-detector.pt\n")

    write_whitelist(folder, ModelsLock(models=[mixed_lock().models[3]]))

    assert subpack_reads((folder / WHITELIST_NAME).read_text()) == {"bbox-detector.pt"}
    assert sorted(path.name for path in folder.iterdir()) == [WHITELIST_NAME]


def run_module(
    tmp_path: Path, local: Path, *arguments: str
) -> subprocess.CompletedProcess[str]:
    repository_lock = tmp_path / "repository-lock.yaml"
    repository_lock.write_text("models: []\n")
    env = {
        **os.environ,
        "WAIFU_LOCAL_DIR": str(local),
        "WAIFU_MODELS_LOCK": str(repository_lock),
    }
    return subprocess.run(
        [sys.executable, "-m", "waifu_api.detector_whitelist", *arguments],
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )


def test_the_module_writes_the_list_from_the_merged_lock(tmp_path: Path) -> None:
    local = tmp_path / "local"
    local.mkdir()
    (local / "models.lock.yaml").write_text(
        yaml.safe_dump({"models": [m.model_dump() for m in mixed_lock().models]})
    )
    folder = tmp_path / "models" / "impact-subpack"

    result = run_module(tmp_path, local, str(folder))

    assert result.returncode == 0, result.stderr
    assert subpack_reads((folder / WHITELIST_NAME).read_text()) == {
        "bbox-detector.pt",
        "segm-detector.pt",
    }


@pytest.mark.parametrize("arguments", [(), ("a", "b")])
def test_the_module_needs_one_directory(tmp_path: Path, arguments) -> None:
    local = tmp_path / "local"
    local.mkdir()
    assert run_module(tmp_path, local, *arguments).returncode == 2


def test_an_invalid_lock_writes_no_list(tmp_path: Path) -> None:
    local = tmp_path / "local"
    local.mkdir()
    (local / "models.lock.yaml").write_text(
        yaml.safe_dump({"models": [row("broken.pt", "detector")]})
    )
    folder = tmp_path / "impact-subpack"

    result = run_module(tmp_path, local, str(folder))

    assert result.returncode == 1
    assert "cannot write the detector whitelist" in result.stderr
    assert not (folder / WHITELIST_NAME).exists()


def test_the_list_is_replaced_by_a_rename_never_rewritten_in_place(
    tmp_path: Path,
) -> None:
    folder = tmp_path / "impact-subpack"
    folder.mkdir()
    target = folder / WHITELIST_NAME
    target.write_text("old.pt\n")
    # A second name for the old file stands for a reader that opened it: a rename leaves the
    # file it reads whole, while a write in place would change what it reads under it.
    held = tmp_path / "held-open"
    os.link(target, held)
    old_inode = target.stat().st_ino

    write_whitelist(folder, mixed_lock())

    assert held.read_text() == "old.pt\n"
    assert target.stat().st_ino != old_inode
    assert subpack_reads(target.read_text()) == {"bbox-detector.pt", "segm-detector.pt"}
