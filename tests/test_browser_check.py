import importlib.util
import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _load_check_recipe_lines():
    # pytest imports test modules with importlib, so load the shared parser by path.
    spec = importlib.util.spec_from_file_location(
        "repo_hygiene_recipe_parser", Path(__file__).with_name("test_repo_hygiene.py")
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.check_recipe_lines


check_recipe_lines = _load_check_recipe_lines()

# Every command the check recipe may run, mapped to the web npm script it invokes.
# Changing the `make check` recipe means updating this allow-list, and the expected
# commands in tests/test_repo_hygiene.py, in the same change.
ALLOWED_CHECK_COMMANDS: dict[str, str | None] = {
    "uv run ruff check .": None,
    "uv run ruff format --check .": None,
    "uv run pytest": None,
    "npm --prefix apps/web ci --ignore-scripts --no-audit --no-fund": None,
    "npm --prefix apps/web run typecheck": "typecheck",
    "npm --prefix apps/web test": "test",
    "plerosis check --run": None,
}
# $(shell ...) runs when make parses the file, so only these exact calls are allowed.
ALLOWED_SHELL_CALLS = {"$(shell id -u)", "$(shell id -g)"}
SHELL_CALL = re.compile(r"[$][({]\s*shell\b[^)}]*[)}]")
RULE_LINE = re.compile(r"^(?P<targets>[^\t#=:][^#=:]*?)\s*::?(?!=)")
INCLUDE_LINE = re.compile(r"^\s*-?(?:include|sinclude)\b")
SHELL_SETTING = re.compile(
    r"^\s*(?:export\s+|override\s+)*(?:SHELL|\.SHELLFLAGS)\s*[:?+!]*="
)
# Metaprogramming constructs that could build commands the allow-list never sees.
METAPROGRAMMING = re.compile(
    r"[$][({]\s*(?:eval|call)\b"
    r"|^(?:export\s+|override\s+)*define\b"
    r"|^(?!\t)\s*(?:export\s+|override\s+)*[\w.-]+\s*!=",
    re.MULTILINE,
)
# Make reads these before Makefile, so their presence would bypass the guarded file.
OTHER_MAKEFILES = ("GNUmakefile", "makefile")
BROWSER_CHECK_WORDS = re.compile(r"playwright|e2e", re.IGNORECASE)
PACKAGE_RUNNERS = re.compile(r"\b(?:npm|npx|pnpm|yarn)\b")


def browser_check_violations(
    makefile_contents: str, scripts: dict[str, str]
) -> list[str]:
    """Return why `make check` could run the browser check, reading files only.

    The check recipe and the web scripts it calls must match an allow-list; anything the
    allow-list does not recognise counts as a violation, so the guard fails closed against
    accidental regressions. Deliberate Make metaprogramming beyond the constructs refused
    here is out of its reach.
    """
    violations: list[str] = []
    lines = makefile_contents.splitlines()

    for line in lines:
        if INCLUDE_LINE.match(line):
            violations.append(f"include directive: {line}")
        if ".RECIPEPREFIX" in line:
            violations.append(f"recipe prefix changed: {line}")
        if SHELL_SETTING.match(line):
            violations.append(f"shell replaced: {line}")
    for construct in METAPROGRAMMING.finditer(makefile_contents):
        violations.append(f"make metaprogramming: {construct.group(0).strip()}")
    for call in SHELL_CALL.findall(makefile_contents):
        if call not in ALLOWED_SHELL_CALLS:
            violations.append(f"$(shell) call: {call}")

    check_rules = [
        line
        for line in lines
        if (match := RULE_LINE.match(line)) and "check" in match["targets"].split()
    ]
    if check_rules != ["check:"]:
        violations.append(f"check rule must be exactly 'check:': {check_rules}")

    called_scripts: list[str] = []
    for recipe in check_recipe_lines(makefile_contents):
        if recipe not in ALLOWED_CHECK_COMMANDS:
            violations.append(f"check recipe line not allowed: {recipe}")
        elif (script := ALLOWED_CHECK_COMMANDS[recipe]) is not None:
            called_scripts.append(script)

    for name in called_scripts:
        if name not in scripts:
            violations.append(f"web script {name!r} is missing")
        for script in (f"pre{name}", name, f"post{name}"):
            text = scripts.get(script)
            if text is None:
                continue
            if BROWSER_CHECK_WORDS.search(text):
                violations.append(f"web script {script!r} mentions the browser check")
            if PACKAGE_RUNNERS.search(text):
                violations.append(f"web script {script!r} calls a package runner")
    return violations


def directory_violations(directory: Path) -> list[str]:
    scripts = json.loads((directory / "apps/web/package.json").read_text())["scripts"]
    violations = browser_check_violations((directory / "Makefile").read_text(), scripts)
    names = {entry.name for entry in directory.iterdir()}
    violations += [
        f"{name} shadows Makefile" for name in OTHER_MAKEFILES if name in names
    ]
    return violations


def is_ignored(path: str) -> bool:
    result = subprocess.run(
        ["git", "check-ignore", "--no-index", "-q", "--", path],
        cwd=ROOT,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    assert result.returncode in (0, 1), (
        f"git check-ignore failed for {path!r}: {result.returncode}"
    )
    return result.returncode == 0


def test_make_check_runs_only_allow_listed_commands(tmp_path: Path) -> None:
    assert directory_violations(ROOT) == []

    makefile = (ROOT / "Makefile").read_text()
    package = json.loads((ROOT / "apps/web/package.json").read_text())
    pytest_line = "\tuv run pytest\n"
    assert pytest_line in makefile
    layout_target = "\nlayout:\n\tnpm --prefix apps/web run e2e:layout\n"
    bad_makefiles = {
        "prerequisite": makefile.replace("check:\n", "check: layout\n") + layout_target,
        "$(MAKE) line": makefile.replace(
            pytest_line, pytest_line + "\t$(MAKE) layout\n"
        )
        + layout_target,
        "literal make line": makefile.replace(
            pytest_line, pytest_line + "\tmake layout\n"
        )
        + layout_target,
        "include": "include browser.mk\n" + makefile,
        "$(shell)": "PLAYWRIGHT := $(shell npx playwright test)\n" + makefile,
        "inline recipe": makefile.replace(
            "check:\n", "check: ; +npx playwright test\n"
        ),
        "npx playwright line": makefile.replace(
            pytest_line, pytest_line + "\tcd apps/web && npx playwright test\n"
        ),
        "command after a comment": makefile.replace(
            pytest_line,
            pytest_line + "# comment\n\tnpm --prefix apps/web run e2e:layout\n",
        ),
        "eval": "$(eval PLAYWRIGHT := 1)\n" + makefile,
        "brace eval": "${eval PLAYWRIGHT := 1}\n" + makefile,
        "call": "run = $(1)\nX := $(call run,1)\n" + makefile,
        "brace call": "run = $(1)\nX := ${call run,1}\n" + makefile,
        "define": "define browser\nnpx playwright test\nendef\n" + makefile,
        "shell assignment": "PLAYWRIGHT != npx playwright test\n" + makefile,
    }
    bad_scripts = {
        "chained npm script": {"test": "vitest run && npm run browser"},
        "npx playwright script": {"test": "npx playwright test"},
        "post script": {"posttest": "playwright test"},
    }
    samples = [
        (name, contents, package["scripts"]) for name, contents in bad_makefiles.items()
    ]
    samples += [
        (name, makefile, {**package["scripts"], **override})
        for name, override in bad_scripts.items()
    ]
    for name, contents, scripts in samples:
        sample = tmp_path / name.replace(" ", "-").replace("$", "").replace(
            "(", ""
        ).replace(")", "")
        (sample / "apps/web").mkdir(parents=True)
        (sample / "Makefile").write_text(contents)
        (sample / "apps/web/package.json").write_text(
            json.dumps({**package, "scripts": scripts})
        )
        assert directory_violations(sample), name

    for other in OTHER_MAKEFILES:
        sample = tmp_path / f"with-{other}"
        (sample / "apps/web").mkdir(parents=True)
        (sample / "Makefile").write_text(makefile)
        (sample / "apps/web/package.json").write_text(json.dumps(package))
        assert directory_violations(sample) == [], other
        (sample / other).write_text("check:\n\tnpx playwright test\n")
        assert directory_violations(sample) == [f"{other} shadows Makefile"], other


def test_browser_check_output_is_ignored() -> None:
    assert is_ignored("apps/web/test-results/layout-390x844.png")
    assert is_ignored("apps/web/playwright-report/index.html")
    assert not is_ignored("apps/web/e2e/layout.spec.ts")
    assert not is_ignored("apps/web/playwright.config.ts")
