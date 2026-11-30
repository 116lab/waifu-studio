import subprocess
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ARCHITECTURE_FIRST_LINE = (
    "This document describes the current state. It binds nothing; constraints live in "
    "`intent/` and its tests, which win on any conflict."
)


def _uncovered_top_level_paths(groups: dict[str, list[str]]) -> list[str]:
    uncovered = []
    for top_level, paths in groups.items():
        result = subprocess.run(
            ["plerosis", "which", "-"],
            cwd=ROOT,
            input="\n".join(paths) + "\n",
            capture_output=True,
            check=False,
            text=True,
            timeout=30,
        )
        assert result.returncode == 0, result.stderr
        if not result.stdout.splitlines():
            uncovered.append(top_level)
    return uncovered


def test_every_top_level_path_has_an_intent() -> None:
    tracked = subprocess.run(
        ["git", "ls-files"],
        cwd=ROOT,
        capture_output=True,
        check=True,
        text=True,
    ).stdout.splitlines()
    groups: dict[str, list[str]] = defaultdict(list)
    for path in tracked:
        groups[path.split("/", 1)[0]].append(path)

    sample = "w5-uncovered-top-level-sample.txt"
    assert _uncovered_top_level_paths({sample: [sample]}) == [sample]

    uncovered = _uncovered_top_level_paths(groups)
    assert not uncovered, (
        f"tracked top-level paths without an intent: {', '.join(uncovered)}"
    )


def test_architecture_doc_disclaims_authority() -> None:
    first_line = (ROOT / "docs" / "architecture.md").read_text().splitlines()[0]
    assert first_line == ARCHITECTURE_FIRST_LINE
