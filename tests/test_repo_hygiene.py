import hashlib
import json
import re
import shutil
import subprocess
import tomllib
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]


def is_ignored(path: str) -> bool:
    result = subprocess.run(
        ["git", "check-ignore", "--no-index", "-q", path],
        cwd=ROOT,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )
    assert result.returncode in (0, 1), (
        f"git check-ignore failed for {path!r}: {result.returncode}"
    )
    return result.returncode == 0


def has_nonempty_secret_values(env_contents: str) -> bool:
    for line in env_contents.splitlines():
        key, separator, value = line.partition("=")
        if (
            separator
            and key.strip().upper().endswith(("TOKEN", "KEY", "SECRET"))
            and value.strip()
        ):
            return True
    return False


def test_env_file_and_weights_are_ignored() -> None:
    ignored_paths = (
        ".env",
        "apps/api/.env",
        "x.safetensors",
        "models/x.safetensors",
        "x.ckpt",
        "apps/api/model.pth",
        "x.pt",
        "x.bin",
        "x.gguf",
        "x.onnx",
        "models/anything",
    )
    for path in ignored_paths:
        assert is_ignored(path), path


def test_env_example_has_no_secret_values() -> None:
    env_example = ROOT / ".env.example"
    assert not has_nonempty_secret_values(env_example.read_text())
    assert has_nonempty_secret_values("API_KEY = abc")
    assert has_nonempty_secret_values("hf_token=abc")
    assert has_nonempty_secret_values("DB_SECRET=abc")


def test_app_lib_dirs_are_not_ignored() -> None:
    assert not is_ignored("apps/web/src/lib/x.ts")
    assert not is_ignored("apps/web/src/outputs/x.ts")


def test_app_build_output_is_ignored() -> None:
    assert is_ignored("apps/web/dist/x.js")


def has_license_path_component(paths: list[str]) -> bool:
    prefixes = ("LICENSE", "LICENCE", "COPYING")
    return any(
        component.upper().startswith(prefixes)
        for path in paths
        for component in path.replace("\\", "/").split("/")
        if component
    )


def test_license_is_apache_2_0() -> None:
    assert has_license_path_component(["license.txt"])
    assert has_license_path_component(["apps/api/LICENSE"])

    license_text = (ROOT / "LICENSE").read_text(encoding="utf-8")
    for line in (
        "Apache License",
        "Version 2.0, January 2004",
        "http://www.apache.org/licenses/",
        "END OF TERMS AND CONDITIONS",
    ):
        assert line in license_text
    # The exact text of the Apache License 2.0, including its appendix placeholder.
    assert (
        hashlib.sha256((ROOT / "LICENSE").read_bytes()).hexdigest()
        == "c71d239df91726fc519c6eb72d318ec65820627232b2f796219e87dcf35d0ab4"
    )

    root_entries = [entry.name for entry in ROOT.iterdir()]
    assert [e for e in root_entries if has_license_path_component([e])] == ["LICENSE"]

    tracked_files = subprocess.run(
        ["git", "ls-files"],
        cwd=ROOT,
        capture_output=True,
        check=True,
        text=True,
    ).stdout.splitlines()
    assert [p for p in tracked_files if has_license_path_component([p])] == ["LICENSE"]

    web = json.loads((ROOT / "apps/web/package.json").read_text(encoding="utf-8"))
    api = tomllib.loads((ROOT / "apps/api/pyproject.toml").read_text(encoding="utf-8"))
    assert web["license"] == "Apache-2.0"
    assert api["project"]["license"] == "Apache-2.0"


def check_recipe_lines(makefile_contents: str) -> list[str]:
    recipe_lines: list[str] = []
    in_check_recipe = False

    for line in makefile_contents.splitlines():
        if not in_check_recipe:
            if line.startswith("check:"):
                in_check_recipe = True
            continue

        # Like make, keep the recipe going past blank and comment-only lines.
        if not line.strip() or line.lstrip(" ").startswith("#"):
            continue
        if not line.startswith("\t"):
            break

        recipe = line[1:].strip()
        if not recipe:
            continue
        if recipe.startswith("@"):
            recipe = recipe[1:].strip()
        if not recipe or recipe.startswith("#"):
            continue
        recipe_lines.append(recipe)

    return recipe_lines


def missing_check_commands(makefile_contents: str) -> set[str]:
    required = {
        "uv run ruff check .",
        "uv run ruff format --check .",
        "uv run pytest",
        "plerosis check --run",
    }
    return required - set(check_recipe_lines(makefile_contents))


def makefile_with_plerosis_line(plerosis_line: str) -> str:
    return (
        "check:\n"
        "\tuv run ruff check .\n"
        "\tuv run ruff format --check .\n"
        "\tuv run pytest\n"
        f"\t{plerosis_line}\n"
    )


def test_make_check_runs_lint_tests_and_plerosis() -> None:
    makefile_contents = (ROOT / "Makefile").read_text()
    assert not missing_check_commands(makefile_contents)
    assert check_recipe_lines(
        "check:\n\tuv run pytest\n# comment\n\n  # comment\n\tplerosis check --run\n"
    ) == ["uv run pytest", "plerosis check --run"]

    bad_samples = (
        "-plerosis check --run",
        "plerosis check --run || /bin/true",
        "plerosis check --run; true",
        "# plerosis check --run",
    )
    for bad_command in bad_samples:
        assert "plerosis check --run" in missing_check_commands(
            makefile_with_plerosis_line(bad_command)
        )


def ci_runs_make_check(workflow_contents: str) -> bool:
    workflow = yaml.safe_load(workflow_contents)
    jobs = workflow.get("jobs", {}) if isinstance(workflow, dict) else {}
    for job in jobs.values():
        if not isinstance(job, dict):
            continue
        for step in job.get("steps", []):
            if not isinstance(step, dict):
                continue
            if not isinstance(step.get("run"), str):
                continue
            if step["run"].strip() != "make check":
                continue
            if "if" in step or "continue-on-error" in step:
                continue
            if "if" in job or "continue-on-error" in job:
                continue
            return True
    return False


def test_ci_runs_make_check() -> None:
    ci_contents = (ROOT / ".github/workflows/ci.yml").read_text()
    assert ci_runs_make_check(ci_contents)

    bad_samples = (
        """jobs:
  check:
    steps:
      - name: Check
        if: false
        run: make check
""",
        """jobs:
  check:
    if: false
    steps:
      - name: Check
        run: make check
""",
        """jobs:
  check:
    steps:
      - name: Check
        continue-on-error: true
        run: make check
""",
        """jobs:
  check:
    continue-on-error: true
    steps:
      - name: Check
        run: make check
""",
        """jobs:
  check:
    steps:
      - name: make check
        run: echo before
""",
    )
    for bad_sample in bad_samples:
        assert not ci_runs_make_check(bad_sample)


USES_LINE = re.compile(r"^\s*(?:-\s+)?uses:\s*(\S+)(.*)$")
PINNED_ACTION = re.compile(r"^[\w.-]+/[\w./-]+@[0-9a-f]{40}$")
VERSION_COMMENT = re.compile(r"^\s+#\s*v\d+(\.\d+)*\s*$")
PIPED_INTERPRETER = re.compile(
    r"\|\s*(?:sudo\s+)?(?:(?:ba|z|da)?sh|python[0-9.]*|node|perl|ruby)\b"
)
REGISTRY_WRITE = re.compile(
    r"docker\s+login|docker\s+push|--push\b|type=registry|\bpush:\s*(?:true|'true'|\"true\")"
)
SHA256_CHECK = "sha256sum --check --strict"
CHROMIUM_INSTALL = (
    "npm --prefix apps/web exec -- playwright install --with-deps chromium"
)


def workflow_steps(workflow: dict, job: str) -> list[dict]:
    steps = workflow.get("jobs", {}).get(job, {}).get("steps", [])
    return [step for step in steps if isinstance(step, dict)]


def plerosis_step_problems(workflow: dict) -> list[str]:
    steps = [
        step
        for step in workflow_steps(workflow, "check")
        if step.get("name") == "Install plerosis"
    ]
    if len(steps) != 1:
        return ["the check job has no single Install plerosis step"]
    step = steps[0]
    problems: list[str] = []
    lines = str(step.get("run", "")).splitlines()
    path_line = next((i for i, line in enumerate(lines) if "GITHUB_PATH" in line), None)
    if path_line is None:
        problems.append("the plerosis step never puts plerosis on the path")
    for variable in ("PLEROSIS_ARCHIVE_SHA256", "PLEROSIS_BINARY_SHA256"):
        if not re.fullmatch(r"[0-9a-f]{64}", str(step.get("env", {}).get(variable))):
            problems.append(f"{variable} is not a recorded 64-hex SHA-256")
        check_line = next(
            (
                i
                for i, line in enumerate(lines)
                if "${" + variable + "}" in line and SHA256_CHECK in line
            ),
            None,
        )
        if check_line is None:
            problems.append(f"the plerosis step does not check {variable}")
        elif path_line is not None and check_line > path_line:
            problems.append(f"{variable} is checked after plerosis is on the path")
    return problems


def workflow_hardening_problems(workflow_contents: str) -> list[str]:
    problems: list[str] = []
    workflow = yaml.safe_load(workflow_contents)
    if not isinstance(workflow, dict):
        return ["the workflow is not a mapping"]

    if workflow.get("permissions") != {"contents": "read"}:
        problems.append("top-level permissions must be exactly contents: read")
    jobs = workflow.get("jobs", {})
    for name, job in jobs.items():
        permissions = job.get("permissions", {}) if isinstance(job, dict) else {}
        if not isinstance(permissions, dict) or "write" in permissions.values():
            problems.append(f"job {name} asks for write permission")

    concurrency = workflow.get("concurrency")
    if not isinstance(concurrency, dict):
        problems.append("no concurrency")
    else:
        group = str(concurrency.get("group"))
        for context in ("github.workflow", "github.ref"):
            if context not in group:
                problems.append(f"the concurrency group must include {context}")
        if concurrency.get("cancel-in-progress") is not True:
            problems.append("concurrency must cancel superseded runs")

    uncommented = [
        line
        for line in workflow_contents.splitlines()
        if not line.lstrip().startswith("#")
    ]
    for line in uncommented:
        match = USES_LINE.match(line)
        if not match:
            continue
        action, rest = match.groups()
        if not PINNED_ACTION.match(action):
            problems.append(f"{action} is not pinned to a full commit SHA")
        elif not VERSION_COMMENT.match(rest):
            problems.append(f"{action} has no trailing # vX.Y.Z comment")
        if action.startswith(("docker/login-action@", "docker/build-push-action@")):
            problems.append(f"{action} logs in to or pushes to a registry")

    for line in uncommented:
        if PIPED_INTERPRETER.search(line):
            problems.append(f"a download is piped into an interpreter: {line.strip()}")
        if REGISTRY_WRITE.search(line):
            problems.append(f"a registry login or push: {line.strip()}")

    problems.extend(plerosis_step_problems(workflow))
    return problems


def test_ci_is_hardened() -> None:
    ci_contents = (ROOT / ".github/workflows/ci.yml").read_text()
    assert workflow_hardening_problems(ci_contents) == []

    def mutated(old: str, new: str) -> str:
        assert old in ci_contents, old
        return ci_contents.replace(old, new, 1)

    checkout = next(
        line.split("uses: ")[1]
        for line in ci_contents.splitlines()
        if "uses: actions/checkout@" in line
    )
    pinned, version_comment = checkout.split(" ", 1)
    archive_check = (
        '          echo "${PLEROSIS_ARCHIVE_SHA256}  $RUNNER_TEMP/$archive"'
        f" | {SHA256_CHECK}\n"
    )
    binary_check = (
        '          echo "${PLEROSIS_BINARY_SHA256}  $HOME/.local/bin/plerosis"'
        f" | {SHA256_CHECK}\n"
    )
    path_line = '          echo "$HOME/.local/bin" >> "$GITHUB_PATH"\n'

    def appended(step_run: str) -> str:
        return ci_contents + f"      - run: {step_run}\n"

    cases: list[tuple[str, str]] = [
        (
            "permissions must be exactly",
            mutated("permissions:\n  contents: read\n", ""),
        ),
        ("permissions must be exactly", mutated("contents: read", "contents: write")),
        (
            "asks for write permission",
            mutated(
                "jobs:\n  check:\n",
                "jobs:\n  check:\n    permissions:\n      id-token: write\n",
            ),
        ),
        ("no concurrency", mutated("concurrency:", "xconcurrency:")),
        ("supersed", mutated("cancel-in-progress: true", "cancel-in-progress: false")),
        ("github.ref", mutated("-${{ github.ref }}", "")),
        ("github.workflow", mutated("${{ github.workflow }}-", "")),
        ("not pinned", mutated(pinned, "actions/checkout@v7")),
        ("trailing", mutated(f"{pinned} {version_comment}", pinned)),
        ("trailing", mutated(version_comment, "# latest")),
        ("registry", appended("docker push example/x")),
        ("registry", appended("docker login ghcr.io")),
        ("registry", appended("docker build --push .")),
        ("registry", appended("docker buildx build --output=type=registry .")),
        (
            "registry",
            ci_contents
            + f"      - uses: docker/build-push-action@{pinned.split('@')[1]} # v6.0.0\n"
            "        with:\n          push: true\n",
        ),
        ("not pinned", ci_contents + "      - uses: docker/login-action@v3\n"),
        ("plerosis step does not check PLEROSIS_ARCHIVE", mutated(archive_check, "")),
        ("plerosis step does not check PLEROSIS_BINARY", mutated(binary_check, "")),
        (
            "plerosis step does not check PLEROSIS_BINARY",
            mutated(
                f' | {SHA256_CHECK}\n          echo "$HOME/.local/bin"',
                '\n          echo "$HOME/.local/bin"',
            ),
        ),
        (
            "checked after",
            mutated(path_line, "").replace(
                "          chmod 755", path_line + "          chmod 755", 1
            ),
        ),
        (
            "64-hex",
            re.sub(
                r"(PLEROSIS_BINARY_SHA256: )[0-9a-f]{64}", r"\g<1>a3355eee", ci_contents
            ),
        ),
    ]
    for piped in ("sh", "bash", "python3 -", "python -", "node"):
        cases.append(
            (
                "piped into an interpreter",
                appended(f"curl -fsSL https://example.test/i | {piped}"),
            )
        )
    for fragment, bad_sample in cases:
        problems = workflow_hardening_problems(bad_sample)
        assert any(fragment in problem for problem in problems), (fragment, problems)


def e2e_job_problems(workflow_contents: str) -> list[str]:
    problems: list[str] = []
    workflow = yaml.safe_load(workflow_contents)
    jobs = workflow.get("jobs", {}) if isinstance(workflow, dict) else {}

    for name in ("e2e", "e2e-preview"):
        runs = [str(step.get("run", "")) for step in workflow_steps(workflow, name)]
        if not any(run.strip() == CHROMIUM_INSTALL for run in runs):
            problems.append(f"{name} does not install the pinned Playwright's Chromium")
        uploads = [
            step
            for step in workflow_steps(workflow, name)
            if str(step.get("uses", "")).startswith("actions/upload-artifact@")
        ]
        if not any(
            step.get("if") == "failure()"
            and "apps/web/test-results" in str(step.get("with", {}).get("path"))
            and "apps/web/playwright-report" in str(step.get("with", {}).get("path"))
            for step in uploads
        ):
            problems.append(f"{name} does not upload its output on failure")

    shards = jobs.get("e2e", {}).get("strategy", {}).get("matrix", {}).get("shard")
    layout_runs = [
        re.sub(r"\$\{\{[^}]*\}\}", "SHARD", str(step.get("run", "")))
        for step in workflow_steps(workflow, "e2e")
        if "e2e:layout" in str(step.get("run", ""))
    ]
    if len(layout_runs) != 1:
        problems.append("e2e does not run the layout check exactly once")
    else:
        command, _, arguments = layout_runs[0].partition("e2e:layout")
        if command.strip() != "npm --prefix apps/web run":
            problems.append("e2e does not run npm --prefix apps/web run e2e:layout")
        # Only these arguments: a filter, project or spec file could run zero tests.
        allowed = (
            r"--",
            r"--shard=SHARD/(\d+)",
            r"--workers=\d+",
            r"--reporter=[a-z,]+",
        )
        tokens = arguments.split()
        for token in tokens:
            if not any(re.fullmatch(pattern, token) for pattern in allowed):
                problems.append(f"e2e passes {token} to the layout check")
        flags = [re.fullmatch(allowed[1], token) for token in tokens]
        flags = [flag for flag in flags if flag]
        if len(flags) != 1:
            problems.append("e2e does not run the layout check once with --shard")
        elif shards != list(range(1, int(flags[0].group(1)) + 1)):
            problems.append("the e2e matrix does not cover every shard of the total")

    preview_steps = workflow_steps(workflow, "e2e-preview")
    build = [
        i
        for i, step in enumerate(preview_steps)
        if str(step.get("run", "")).strip() == "npm --prefix apps/web run build"
    ]
    budget = [
        i
        for i, step in enumerate(preview_steps)
        if "e2e:layout" in str(step.get("run", ""))
        and "e2e/lazy-load.spec.ts" in str(step.get("run", ""))
        and step.get("env", {}).get("WAIFU_E2E_PREVIEW_DIR") == "dist"
    ]
    if not build or not budget or build[0] > budget[0]:
        problems.append("e2e-preview does not build dist before the lazy-load run")
    return problems


def test_ci_runs_the_chromium_layout_check_and_the_preview_budget() -> None:
    ci_contents = (ROOT / ".github/workflows/ci.yml").read_text()
    assert e2e_job_problems(ci_contents) == []

    workflow = yaml.safe_load(ci_contents)
    jobs = workflow["jobs"]
    assert jobs["e2e"]["strategy"]["matrix"]["shard"] == [1, 2, 3, 4]

    def mutated(old: str, new: str) -> str:
        assert old in ci_contents, old
        return ci_contents.replace(old, new, 1)

    shard_args = "--shard=${{ matrix.shard }}/4 --workers=2"
    cases = (
        ("cover every shard", mutated("shard: [1, 2, 3, 4]", "shard: [1, 2, 3]")),
        ("once with --shard", mutated("--shard=${{ matrix.shard }}/4", "--shard=1/4")),
        ("once with --shard", mutated(f"-- {shard_args}", "-- --workers=2")),
        (
            "pinned Playwright's Chromium",
            mutated(CHROMIUM_INSTALL, "npx playwright install --with-deps chromium"),
        ),
        (
            "pinned Playwright's Chromium",
            mutated(
                CHROMIUM_INSTALL, "npm --prefix apps/web exec -- playwright install"
            ),
        ),
        ("upload its output", mutated("if: failure()", "if: always()")),
        (
            "build dist",
            mutated("WAIFU_E2E_PREVIEW_DIR: dist", "WAIFU_E2E_PREVIEW_DIR: build"),
        ),
        (
            "build dist",
            mutated("run: npm --prefix apps/web run build", "run: echo build"),
        ),
        ("passes --grep", mutated(shard_args, f"{shard_args} --grep layout")),
        (
            "passes --grep-invert",
            mutated(shard_args, f"{shard_args} --grep-invert layout"),
        ),
        ("passes -g", mutated(shard_args, f"{shard_args} -g layout")),
        (
            "passes --project=chromium",
            mutated(shard_args, f"{shard_args} --project=chromium"),
        ),
        (
            "passes e2e/queue.spec.ts",
            mutated(shard_args, f"{shard_args} e2e/queue.spec.ts"),
        ),
    )
    for fragment, bad_sample in cases:
        problems = e2e_job_problems(bad_sample)
        assert any(fragment in problem for problem in problems), (fragment, problems)


def image_job_problems(workflow_contents: str) -> list[str]:
    problems: list[str] = []
    workflow = yaml.safe_load(workflow_contents)
    job = (
        workflow.get("jobs", {}).get("images", {}) if isinstance(workflow, dict) else {}
    )
    if job.get("strategy", {}).get("matrix", {}).get("image") != ["api", "web"]:
        problems.append("the images job does not build exactly the api and web images")
    builds = [
        str(step.get("run", ""))
        for step in workflow_steps(workflow, "images")
        if "docker build" in str(step.get("run", ""))
    ]
    if len(builds) != 1 or "apps/${{ matrix.image }}/Dockerfile" not in builds[0]:
        problems.append("the images job does not docker build apps/<image>/Dockerfile")
    for name, other in workflow.get("jobs", {}).items():
        text = yaml.safe_dump(other)
        if "comfyui" in text.lower() or "infra/" in text:
            problems.append(f"job {name} mentions ComfyUI or infra/")
        if "docker/login-action" in text or "docker/build-push-action" in text:
            problems.append(f"job {name} uses a registry action")
    return problems


def test_ci_builds_the_api_and_web_images_without_pushing() -> None:
    ci_contents = (ROOT / ".github/workflows/ci.yml").read_text()
    assert image_job_problems(ci_contents) == []

    def mutated(old: str, new: str) -> str:
        assert old in ci_contents, old
        return ci_contents.replace(old, new)

    bad_samples = (
        mutated("image: [api, web]", "image: [api, web, comfyui]"),
        mutated("image: [api, web]", "image: [api]"),
        mutated("apps/${{ matrix.image }}/Dockerfile", "infra/comfyui/Dockerfile"),
        mutated(
            "      - name: Build the ${{ matrix.image }} image\n",
            "      - uses: docker/login-action@v3\n      - name: Build\n",
        ),
    )
    for bad_sample in bad_samples:
        assert image_job_problems(bad_sample), bad_sample


def dependabot_problems(dependabot_contents: str) -> list[str]:
    config = yaml.safe_load(dependabot_contents)
    updates = config.get("updates", []) if isinstance(config, dict) else []
    found = {
        (update.get("package-ecosystem"), update.get("directory")): update
        for update in updates
        if isinstance(update, dict)
    }
    problems: list[str] = []
    for key in (
        ("uv", "/"),
        ("npm", "/apps/web"),
        ("github-actions", "/"),
        ("docker", "/apps/api"),
        ("docker", "/apps/web"),
    ):
        update = found.get(key)
        if update is None:
            problems.append(f"no {key[0]} update at {key[1]}")
            continue
        if update.get("schedule", {}).get("interval") != "weekly":
            problems.append(f"{key[0]} updates are not weekly")
        if not 1 <= update.get("open-pull-requests-limit", 5) <= 3:
            problems.append(f"{key[0]} has no small open-PR limit")
    return problems


def test_dependabot_covers_uv_npm_actions_and_docker_weekly() -> None:
    contents = (ROOT / ".github/dependabot.yml").read_text()
    assert dependabot_problems(contents) == []

    def mutated(old: str, new: str) -> str:
        assert old in contents, old
        return contents.replace(old, new, 1)

    bad_samples = (
        mutated("package-ecosystem: uv", "package-ecosystem: pip"),
        mutated("directory: /apps/web", "directory: /"),
        mutated("package-ecosystem: github-actions", "package-ecosystem: cargo"),
        mutated("package-ecosystem: docker", "package-ecosystem: cargo"),
        mutated("directory: /apps/api", "directory: /infra/comfyui"),
        mutated("interval: weekly", "interval: daily"),
        mutated("open-pull-requests-limit: 3", "open-pull-requests-limit: 10"),
        mutated("    open-pull-requests-limit: 3\n", ""),
    )
    for bad_sample in bad_samples:
        assert dependabot_problems(bad_sample), bad_sample


LOCAL_TRACKED_PATHS = ["local/.gitignore", "local/README.md"]
LOCAL_PRIVATE_PATHS = (
    "local/deploy.yaml",
    "local/models.lock.yaml",
    "local/presets/x.preset.yaml",
    "local/workflows/x.api.json",
    "local/anything-else.txt",
)
LOCAL_PUBLIC_PATHS = ("local/README.md", "local/.gitignore")


def is_ignored_at(root: Path, path: str) -> bool:
    result = subprocess.run(
        ["git", "check-ignore", "--no-index", "-q", "--", path],
        cwd=root,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
        timeout=30,
    )
    assert result.returncode in (0, 1), (
        f"git check-ignore failed for {path!r}: {result.returncode}"
    )
    return result.returncode == 0


def is_git_work_tree(root: Path) -> bool:
    result = subprocess.run(
        ["git", "rev-parse", "--is-inside-work-tree"],
        cwd=root,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        check=False,
        text=True,
        timeout=30,
    )
    return result.returncode == 0 and result.stdout.strip() == "true"


def require_git_work_tree() -> None:
    if not is_git_work_tree(ROOT):
        pytest.skip("privacy guards require the test tree to be a Git work tree")


def tracked_local_paths(root: Path) -> list[str]:
    result = subprocess.run(
        ["git", "ls-files", "local"],
        cwd=root,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        check=False,
        text=True,
        timeout=30,
    )
    assert result.returncode == 0, f"git ls-files failed: {result.stderr}"
    return result.stdout.splitlines()


def local_scaffold_is_only_tracked(root: Path) -> bool:
    return tracked_local_paths(root) == LOCAL_TRACKED_PATHS


def make_ignore_test_repository(
    tmp_path: Path, root_gitignore: str, local_gitignore: str
) -> Path:
    repository = tmp_path / "ignore-mutation"
    local_directory = repository / "local"
    local_directory.mkdir(parents=True)
    (repository / ".gitignore").write_text(root_gitignore)
    (local_directory / ".gitignore").write_text(local_gitignore)
    (local_directory / "README.md").write_text("README")
    for relative_path in LOCAL_PRIVATE_PATHS:
        path = repository / relative_path
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("private")
    result = subprocess.run(
        ["git", "init", "--quiet"],
        cwd=repository,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        check=False,
        text=True,
        timeout=30,
    )
    assert result.returncode == 0, f"git init failed: {result.stderr}"
    return repository


def local_ignore_policy_holds(root: Path) -> bool:
    return all(is_ignored_at(root, path) for path in LOCAL_PRIVATE_PATHS) and all(
        not is_ignored_at(root, path) for path in LOCAL_PUBLIC_PATHS
    )


def test_local_directory_tracks_only_scaffolding(tmp_path: Path) -> None:
    require_git_work_tree()
    assert local_scaffold_is_only_tracked(ROOT), (
        f"tracked files under local/: {tracked_local_paths(ROOT)}"
    )

    repository = tmp_path / "forced-tracking-mutation"
    local_directory = repository / "local"
    local_directory.mkdir(parents=True)
    shutil.copyfile(ROOT / ".gitignore", repository / ".gitignore")
    shutil.copyfile(ROOT / "local/.gitignore", local_directory / ".gitignore")
    (local_directory / "README.md").write_text("README")
    (local_directory / "extra.txt").write_text("forced")
    initialized = subprocess.run(
        ["git", "init", "--quiet"],
        cwd=repository,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        check=False,
        text=True,
        timeout=30,
    )
    assert initialized.returncode == 0, f"git init failed: {initialized.stderr}"
    added_scaffold = subprocess.run(
        ["git", "add", "local/.gitignore", "local/README.md"],
        cwd=repository,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        check=False,
        text=True,
        timeout=30,
    )
    assert added_scaffold.returncode == 0, (
        f"git add scaffold failed: {added_scaffold.stderr}"
    )
    forced = subprocess.run(
        ["git", "add", "-f", "local/extra.txt"],
        cwd=repository,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        check=False,
        text=True,
        timeout=30,
    )
    assert forced.returncode == 0, f"forced git add failed: {forced.stderr}"
    assert not local_scaffold_is_only_tracked(repository), (
        "tracked-files guard accepted a force-tracked local file"
    )


def test_local_user_content_is_ignored_except_scaffolding(tmp_path: Path) -> None:
    require_git_work_tree()
    for path in LOCAL_PRIVATE_PATHS:
        assert is_ignored_at(ROOT, path), path
    for path in LOCAL_PUBLIC_PATHS:
        assert not is_ignored_at(ROOT, path), path

    mutated_local_ignore = (
        (ROOT / "local/.gitignore").read_text().replace("!README.md\n", "")
    )
    assert "!README.md" not in mutated_local_ignore
    mutation_repository = make_ignore_test_repository(
        tmp_path, (ROOT / ".gitignore").read_text(), mutated_local_ignore
    )
    assert not local_ignore_policy_holds(mutation_repository), (
        "ignore-policy guard accepted a local/.gitignore without !README.md"
    )


def make_root_ignore_test_repository(
    tmp_path: Path, root_gitignore: str, name: str
) -> Path:
    repository = tmp_path / name
    (repository / "local").mkdir(parents=True)
    (repository / ".gitignore").write_text(root_gitignore)
    result = subprocess.run(
        ["git", "init", "--quiet"],
        cwd=repository,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        check=False,
        text=True,
        timeout=30,
    )
    assert result.returncode == 0, f"git init failed: {result.stderr}"
    return repository


def root_gitignore_ignores_local_directory(root: Path) -> bool:
    return is_ignored_at(root, "local/")


def test_root_gitignore_leaves_local_directory_visible(tmp_path: Path) -> None:
    require_git_work_tree()
    root_gitignore = (ROOT / ".gitignore").read_text()
    repository = make_root_ignore_test_repository(
        tmp_path, root_gitignore, "current-root-rules"
    )
    assert not root_gitignore_ignores_local_directory(repository), (
        "root .gitignore must not ignore local/"
    )

    mutated_root_gitignore = root_gitignore + "\nlocal/\n"
    mutation_repository = make_root_ignore_test_repository(
        tmp_path, mutated_root_gitignore, "mutated-root-rules"
    )
    assert root_gitignore_ignores_local_directory(mutation_repository), (
        "root-ignore guard did not detect a local/ rule"
    )


def test_local_readme_keeps_download_token_outside_layer() -> None:
    readme = (ROOT / "local/README.md").read_text()
    assert "The user layer is for your own definitions" in readme
    assert "files placed here have no effect yet" not in readme
    assert "WAIFU_MODELS_DOWNLOAD_TOKEN never lives in this directory." in readme


def test_env_example_documents_user_layer_directory() -> None:
    env_contents = (ROOT / ".env.example").read_text()
    comment_lines = [
        line for line in env_contents.splitlines() if line.lstrip().startswith("#")
    ]
    assert any(
        "WAIFU_LOCAL_DIR" in line
        and "./local" in line
        and "Compose" in line
        and "api container" in line
        for line in comment_lines
    ), "document the user-layer host path and its planned Compose mount"
