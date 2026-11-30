import ast
import json
import re
import shlex
import subprocess
from pathlib import Path
from typing import Any

import yaml

ROOT = Path(__file__).resolve().parents[1]
INFRA = ROOT / "infra"
COMFYUI_DOCKERFILE = INFRA / "comfyui/Dockerfile"
CONSTRAINTS = INFRA / "comfyui/constraints.txt"
CUSTOM_NODES_LOCK = INFRA / "comfyui/custom_nodes.lock"
CUSTOM_NODE_INSTALLER = INFRA / "comfyui/install_custom_nodes.py"

IMAGE_REF = re.compile(r"^[^\s@]+@sha256:[0-9a-f]{64}$")
COMMIT = re.compile(r"^[0-9a-f]{40}$")
TORCH_PINS = {
    "torch": "2.14.1+cu130",
    "torchvision": "0.29.1+cu130",
    "torchaudio": "2.11.0+cu130",
}


def docker_image_references(dockerfile: str) -> list[str]:
    references = []
    stages: set[str] = set()
    for line in dockerfile.splitlines():
        fields = line.strip().split()
        if fields and fields[0].upper() == "FROM":
            image_index = 1
            while image_index < len(fields) and fields[image_index].startswith("--"):
                image_index += 1
            if image_index >= len(fields):
                continue
            image = fields[image_index]
            if image.lower() != "scratch" and image.lower() not in stages:
                references.append(image)
            if (
                image_index + 2 < len(fields)
                and fields[image_index + 1].upper() == "AS"
            ):
                stages.add(fields[image_index + 2].lower())
        elif fields and fields[0].upper() == "COPY":
            source_image = next(
                (
                    field.removeprefix("--from=")
                    for field in fields[1:]
                    if field.startswith("--from=")
                ),
                None,
            )
            if (
                source_image is not None
                and not source_image.isdigit()
                and source_image.lower() not in stages
            ):
                references.append(source_image)
    return references


def every_base_image_is_digest_pinned(dockerfiles: list[str]) -> bool:
    references = [
        reference
        for dockerfile in dockerfiles
        for reference in docker_image_references(dockerfile)
    ]
    return all(IMAGE_REF.fullmatch(item) for item in references)


def is_dockerfile_path(path: str) -> bool:
    name = Path(path).name
    return (
        name == "Dockerfile"
        or name.startswith("Dockerfile.")
        or name.endswith(".Dockerfile")
    )


def tracked_dockerfile_paths() -> list[Path]:
    result = subprocess.run(
        ["git", "ls-files", "-z"],
        cwd=ROOT,
        capture_output=True,
        check=True,
    )
    tracked_paths = result.stdout.decode().split("\0")
    return [ROOT / path for path in tracked_paths if path and is_dockerfile_path(path)]


def _is_string(node: ast.expr, value: str) -> bool:
    return isinstance(node, ast.Constant) and node.value == value


def _is_constraints_path(node: ast.expr) -> bool:
    return (
        isinstance(node, ast.Call)
        and isinstance(node.func, ast.Name)
        and node.func.id == "str"
        and len(node.args) == 1
        and isinstance(node.args[0], ast.Name)
        and node.args[0].id == "constraints_path"
    )


def _command_token(node: ast.expr) -> str | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if (
        isinstance(node, ast.Attribute)
        and isinstance(node.value, ast.Name)
        and node.value.id == "sys"
        and node.attr == "executable"
    ):
        return "<python>"
    if _is_constraints_path(node):
        return "<constraints_path>"
    return None


def _pip_install_args(arguments: list[ast.expr]) -> int | None:
    tokens = [_command_token(argument) for argument in arguments]
    for index, token in enumerate(tokens):
        if (
            token in {"pip", "pip3"}
            and index + 1 < len(tokens)
            and tokens[index + 1] == "install"
        ):
            return index + 2
        if token in {"python", "python3", "<python>"} and tokens[
            index + 1 : index + 4
        ] == ["-m", "pip", "install"]:
            return index + 4
        if token == "uv" and tokens[index + 1 : index + 3] == ["pip", "install"]:
            return index + 3
    return None


def custom_node_pip_installs_use_constraints(installer: str) -> bool:
    tree = ast.parse(installer)
    pip_invocations = []
    for node in ast.walk(tree):
        if not (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and isinstance(node.func.value, ast.Name)
            and node.func.value.id == "subprocess"
            and node.func.attr == "run"
            and node.args
            and isinstance(node.args[0], ast.List)
        ):
            continue

        arguments = node.args[0].elts
        install_args = _pip_install_args(arguments)
        if install_args is None:
            continue

        tokens = [_command_token(argument) for argument in arguments]
        constraints_option = any(
            token == "-c"
            and index + 1 < len(tokens)
            and tokens[index + 1] == "<constraints_path>"
            for index, token in enumerate(tokens[install_args:], start=install_args)
        )
        pip_invocations.append(constraints_option)

    return bool(pip_invocations) and all(pip_invocations)


def comfyui_commit_is_verified(dockerfile: str) -> bool:
    declaration = re.search(r"(?m)^ARG COMFYUI_COMMIT=([^\s]+)$", dockerfile)
    version = re.search(r"(?m)^ARG COMFYUI_VERSION=(v[^\s]+)$", dockerfile)
    verification_lines = [
        line
        for line in dockerfile.splitlines()
        if 'test "$(git rev-parse HEAD)"' in line
        or 'test "$(git describe --tags --exact-match)"' in line
    ]
    verification_is_not_masked = bool(verification_lines) and all(
        re.search(r"\|\||;\s*true\b", line) is None for line in verification_lines
    )
    return (
        declaration is not None
        and COMMIT.fullmatch(declaration.group(1)) is not None
        and version is not None
        and 'git checkout --detach "$COMFYUI_COMMIT"' in dockerfile
        and "git rev-parse HEAD" in dockerfile
        and 'test "$(git rev-parse HEAD)" = "$COMFYUI_COMMIT"' in dockerfile
        and 'test "$(git describe --tags --exact-match)" = "$COMFYUI_VERSION"'
        in dockerfile
        and verification_is_not_masked
    )


PIP_INSTALL_COMMAND = re.compile(
    r"(?<![\w.-])(?:pip3?\s+install|python3?\s+-m\s+pip\s+install|uv\s+pip\s+install)\b"
)


def dockerfile_pip_installs_use_constraints(dockerfile: str) -> bool:
    flattened = re.sub(r"\\\s*\n", " ", dockerfile)
    installs = []
    for line in flattened.splitlines():
        for command in re.split(r"&&|\|\||;", line):
            if PIP_INSTALL_COMMAND.search(command):
                installs.append("-c /opt/constraints.txt" in command)
    return bool(installs) and all(installs)


def dockerfile_passes_constraints_to_installer(dockerfile: str) -> bool:
    flattened = re.sub(r"\\\s*\n", " ", dockerfile)
    return (
        re.search(
            r"\bpython3?\s+\S*install_custom_nodes\.py\s+\S+\s+/opt/constraints\.txt(?:\s|$)",
            flattened,
        )
        is not None
    )


def dockerfile_avoids_direct_custom_node_installs(dockerfile: str) -> bool:
    flattened = re.sub(r"\\\s*\n", " ", dockerfile)
    for line in flattened.splitlines():
        for command in re.split(r"&&|\|\||;", line):
            if "custom_nodes/" in command and "install_custom_nodes.py" not in command:
                return False
    return True


def comfyui_installation_policy_is_enforced(dockerfile: str, installer: str) -> bool:
    return (
        dockerfile_pip_installs_use_constraints(dockerfile)
        and dockerfile_passes_constraints_to_installer(dockerfile)
        and custom_node_pip_installs_use_constraints(installer)
        and dockerfile_avoids_direct_custom_node_installs(dockerfile)
    )


def assert_install_policy_rejects_bad_samples(dockerfile: str, installer: str) -> None:
    bad_install_commands = (
        "pip install example",
        "pip3 install example",
        "python -m pip install example",
        "python3 -m pip install example",
        "uv pip install example",
    )
    for command in bad_install_commands:
        assert not dockerfile_pip_installs_use_constraints(f"RUN {command}"), (
            f"unconstrained command was accepted: {command}"
        )

    missing_installer_constraint = dockerfile.replace(
        "python /opt/install_custom_nodes.py /opt/custom_nodes.lock /opt/constraints.txt",
        "python /opt/install_custom_nodes.py /opt/custom_nodes.lock /opt/other.txt",
        1,
    )
    assert not dockerfile_passes_constraints_to_installer(
        missing_installer_constraint
    ), "installer without the constraints path was accepted"
    direct_clone = (
        dockerfile + "\nRUN git clone https://example.invalid/node "
        "/opt/comfyui/custom_nodes/node\n"
    )
    assert not dockerfile_avoids_direct_custom_node_installs(direct_clone), (
        "direct custom-node installation was accepted"
    )

    bad_installer_commands = (
        '["pip", "install", "example"]',
        '["pip3", "install", "example"]',
        '["python", "-m", "pip", "install", "example"]',
        '["python3", "-m", "pip", "install", "example"]',
        '["uv", "pip", "install", "example"]',
    )
    for command in bad_installer_commands:
        bad_installer = f"import subprocess\nsubprocess.run({command})\n"
        assert not custom_node_pip_installs_use_constraints(bad_installer), (
            f"unconstrained installer command was accepted: {command}"
        )


def torch_install_is_constrained(constraints: str, dockerfile: str) -> bool:
    parsed = {}
    for line in constraints.splitlines():
        match = re.fullmatch(r"(torch|torchvision|torchaudio)==([^\s]+)", line.strip())
        if match:
            parsed[match.group(1)] = match.group(2)
    if parsed != TORCH_PINS:
        return False

    return dockerfile_pip_installs_use_constraints(dockerfile)


def custom_node_entries_are_pinned(lock: Any) -> bool:
    if not isinstance(lock, dict) or not isinstance(lock.get("nodes"), list):
        return False
    for node in lock["nodes"]:
        if not isinstance(node, dict):
            return False
        if not isinstance(node.get("name"), str) or not node["name"].strip():
            return False
        if not isinstance(node.get("repo"), str) or not node["repo"].startswith(
            "https://"
        ):
            return False
        if (
            not isinstance(node.get("commit"), str)
            or COMMIT.fullmatch(node["commit"]) is None
        ):
            return False
    return True


def pins_match_tested_combination(
    dockerfile: str, constraints: str, models_lock: Any
) -> bool:
    version = re.search(r"(?m)^ARG COMFYUI_VERSION=(v[^\s]+)$", dockerfile)
    torch = re.search(r"(?m)^torch==([^\s]+)$", constraints)
    if version is None or torch is None or not isinstance(models_lock, dict):
        return False
    models = models_lock.get("models")
    if not isinstance(models, list):
        return False
    checkpoint = next(
        (
            entry
            for entry in models
            if isinstance(entry, dict)
            and entry.get("filename") == "base-example.safetensors"
        ),
        None,
    )
    if not isinstance(checkpoint, dict):
        return False
    tested_on = checkpoint.get("tested_on")
    if not isinstance(tested_on, list):
        return False
    return any(
        isinstance(value, str) and version.group(1) in value and torch.group(1) in value
        for value in tested_on
    )


def contains_workflow_shape(value: Any) -> bool:
    if isinstance(value, dict):
        if "nodes" in value or "class_type" in value:
            return True
        if any(
            isinstance(child, dict) and "class_type" in child
            for child in value.values()
        ):
            return True
        return any(contains_workflow_shape(child) for child in value.values())
    if isinstance(value, list):
        return any(contains_workflow_shape(child) for child in value)
    return False


def workflow_json_files(infra: Path) -> list[Path]:
    matches = []
    for path in infra.rglob("*.json"):
        try:
            value = json.loads(path.read_text())
        except (OSError, json.JSONDecodeError):
            continue
        if contains_workflow_shape(value):
            matches.append(path)
    return matches


def test_api_image_contains_presets_and_the_model_lock() -> None:
    dockerfile = (ROOT / "apps" / "api" / "Dockerfile").read_text()

    assert "COPY presets/ /app/presets/" in dockerfile
    assert "COPY models.lock.yaml /app/models.lock.yaml" in dockerfile
    assert "ENV WAIFU_PRESETS_DIR=/app/presets" in dockerfile
    assert "ENV WAIFU_MODELS_LOCK=/app/models.lock.yaml" in dockerfile


def test_base_images_are_pinned_by_digest() -> None:
    dockerfile_paths = tracked_dockerfile_paths()
    real_dockerfiles = [path.read_text() for path in dockerfile_paths]
    bad_samples = {
        "Dockerfile.dev": "FROM python:3.12-slim\n",
        "Dockerfile.copy": (
            "FROM python:3.12-slim@sha256:" + "a" * 64 + " AS build\n"
            "COPY --from=uv:latest /uv /uv\n"
        ),
    }
    good_samples = {
        "Dockerfile.multi": (
            "FROM python:3.12-slim@sha256:" + "a" * 64 + " AS base\n"
            "FROM base AS app\nCOPY --from=base /usr/local/bin/python /python\n"
        ),
        "Dockerfile.scratch": "FROM scratch\n",
    }

    assert is_dockerfile_path("apps/api/Dockerfile.dev")
    for name, sample in bad_samples.items():
        assert name.startswith("Dockerfile.")
        assert not every_base_image_is_digest_pinned([sample]), (
            f"bad sample {name} was accepted"
        )
    assert every_base_image_is_digest_pinned(list(good_samples.values()))
    assert dockerfile_paths, "no tracked Dockerfiles were discovered"
    assert every_base_image_is_digest_pinned(real_dockerfiles)


def test_comfyui_is_pinned_to_a_commit() -> None:
    dockerfile = COMFYUI_DOCKERFILE.read_text()
    bad_sample = "ARG COMFYUI_COMMIT=main\nRUN git rev-parse HEAD\n"

    assert not comfyui_commit_is_verified(bad_sample), "bad sample was accepted"
    masked_sample = dockerfile.replace(
        'test "$(git rev-parse HEAD)" = "$COMFYUI_COMMIT"',
        'test "$(git rev-parse HEAD)" = "$COMFYUI_COMMIT" || true',
        1,
    )
    assert not comfyui_commit_is_verified(masked_sample), (
        "masked verification sample was accepted"
    )
    semicolon_sample = dockerfile.replace(
        'test "$(git rev-parse HEAD)" = "$COMFYUI_COMMIT"',
        'test "$(git rev-parse HEAD)" = "$COMFYUI_COMMIT"; true',
        1,
    )
    assert not comfyui_commit_is_verified(semicolon_sample), (
        "semicolon-masked verification sample was accepted"
    )
    assert comfyui_commit_is_verified(dockerfile)


def test_torch_is_pinned_in_constraints() -> None:
    constraints = CONSTRAINTS.read_text()
    dockerfile = COMFYUI_DOCKERFILE.read_text()
    installer = CUSTOM_NODE_INSTALLER.read_text()
    bad_constraints = constraints.replace("torch==", "torch>=", 1)
    bad_dockerfile = dockerfile.replace(
        "-c /opt/constraints.txt torch torchvision torchaudio",
        "torch torchvision torchaudio",
        1,
    )

    assert not torch_install_is_constrained(bad_constraints, dockerfile), (
        "bad pin sample was accepted"
    )
    assert not torch_install_is_constrained(constraints, bad_dockerfile), (
        "bad install sample was accepted"
    )
    assert torch_install_is_constrained(constraints, dockerfile)
    assert_install_policy_rejects_bad_samples(dockerfile, installer)
    assert comfyui_installation_policy_is_enforced(dockerfile, installer)


def test_custom_nodes_lock_entries_pin_commits() -> None:
    lock = yaml.safe_load(CUSTOM_NODES_LOCK.read_text())
    dockerfile = COMFYUI_DOCKERFILE.read_text()
    installer = CUSTOM_NODE_INSTALLER.read_text()
    bad_sample = {
        "nodes": [
            {
                "name": "example-node",
                "repo": "https://github.com/example/example-node.git",
                "commit": "main",
            }
        ]
    }

    assert not custom_node_entries_are_pinned(bad_sample), "bad sample was accepted"
    assert_install_policy_rejects_bad_samples(dockerfile, installer)
    assert custom_node_entries_are_pinned(lock)
    assert comfyui_installation_policy_is_enforced(dockerfile, installer)


def test_pins_match_the_tested_combination() -> None:
    dockerfile = COMFYUI_DOCKERFILE.read_text()
    constraints = CONSTRAINTS.read_text()
    models_lock = {
        "models": [
            {
                "filename": "base-example.safetensors",
                "tested_on": ["ComfyUI v0.42.4, torch 2.14.1+cu130"],
            }
        ]
    }
    bad_constraints = constraints.replace(
        "torch==2.14.1+cu130", "torch==2.14.2+cu130", 1
    )

    assert not pins_match_tested_combination(
        dockerfile, bad_constraints, models_lock
    ), "bad tested-combination sample was accepted"
    assert pins_match_tested_combination(dockerfile, constraints, models_lock)


def test_infra_holds_no_workflow_json() -> None:
    bad_sample = {"nodes": [{"id": 1, "type": "KSampler"}]}

    assert contains_workflow_shape(bad_sample), "bad sample was not recognized"
    assert workflow_json_files(INFRA) == []


def test_comfyui_disables_assets_at_startup() -> None:
    command = next(
        json.loads(line.removeprefix("CMD "))
        for line in COMFYUI_DOCKERFILE.read_text().splitlines()
        if line.startswith("CMD ")
    )
    assert "--disable-assets" in command, "ComfyUI must start with --disable-assets"
    assert "--enable-assets" not in command
    assert command[:2] == ["python", "main.py"]
    for name in ("compose.yaml", "stack.yaml"):
        comfyui = yaml.safe_load((ROOT / name).read_text())["services"]["comfyui"]
        assert "command" not in comfyui and "entrypoint" not in comfyui


def dockerfile_instructions(dockerfile: str) -> list[str]:
    instructions = []
    pending = ""
    for line in dockerfile.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        continued = stripped.endswith("\\")
        piece = stripped[:-1].rstrip() if continued else stripped
        pending = f"{pending} {piece}".strip()
        if not continued:
            instructions.append(pending)
            pending = ""
    if pending:
        instructions.append(pending)
    return instructions


def dockerfile_context_sources(dockerfile: str) -> list[tuple[str, str]]:
    context_sources = []
    value_flags = {"--from", "--chown", "--chmod", "--exclude"}
    for instruction in dockerfile_instructions(dockerfile):
        match = re.match(r"^(COPY|ADD)\s+(.*)$", instruction, re.IGNORECASE)
        if match is None:
            continue
        payload = match.group(2).strip()
        json_match = re.search(r"(?<!\S)\[.*\]\s*$", payload)
        if json_match is not None:
            try:
                sources_and_destination = json.loads(json_match.group(0).strip())
            except json.JSONDecodeError:
                continue
            if not isinstance(sources_and_destination, list) or not all(
                isinstance(argument, str) for argument in sources_and_destination
            ):
                continue
            flag_arguments = shlex.split(payload[: json_match.start()])
            from_stage = False
            index = 0
            while index < len(flag_arguments) and flag_arguments[index].startswith(
                "--"
            ):
                flag = flag_arguments[index]
                name = flag.partition("=")[0]
                if name == "--from":
                    from_stage = True
                index += 1
                if "=" not in flag and name in value_flags:
                    index += 1
            if not from_stage and len(sources_and_destination) >= 2:
                context_sources.extend(
                    (match.group(1).upper(), source)
                    for source in sources_and_destination[:-1]
                )
            continue

        arguments = shlex.split(payload)
        index = 0
        from_stage = False
        while index < len(arguments) and arguments[index].startswith("--"):
            flag = arguments[index]
            name = flag.partition("=")[0]
            if name == "--from":
                from_stage = True
            index += 1
            if "=" not in flag and name in value_flags:
                index += 1
        if from_stage:
            continue
        sources = arguments[index:-1]
        context_sources.extend((match.group(1).upper(), source) for source in sources)
    return context_sources


def is_user_layer_source(source: str) -> bool:
    while source.startswith("./"):
        source = source[2:]
    source = source.rstrip("/")
    return source in {"", ".", "local"} or source.startswith("local/")


def build_dockerfile_paths() -> list[Path]:
    dockerfiles = []
    for build_root in (ROOT / "apps", ROOT / "infra"):
        dockerfiles.extend(
            path
            for path in build_root.rglob("*")
            if path.is_file() and is_dockerfile_path(str(path))
        )
    return sorted(dockerfiles)


def dockerfile_copies_user_layer(dockerfile: str) -> bool:
    return any(
        is_user_layer_source(source)
        for _, source in dockerfile_context_sources(dockerfile)
    )


def test_user_layer_is_excluded_from_image_context_and_copy_sources() -> None:
    dockerignore_lines = (ROOT / ".dockerignore").read_text().splitlines()
    assert any(line.strip() == "local" for line in dockerignore_lines), (
        ".dockerignore must exclude local"
    )

    dockerfiles = build_dockerfile_paths()
    assert dockerfiles, "no Dockerfiles were found under apps/ and infra/"
    violations = []
    for path in dockerfiles:
        dockerfile = path.read_text()
        for instruction, source in dockerfile_context_sources(dockerfile):
            if is_user_layer_source(source):
                violations.append(f"{path.relative_to(ROOT)}: {instruction} {source}")
    assert not violations, (
        "Dockerfile sources include the repository root or local/: "
        + ", ".join(violations)
    )

    bad_samples = (
        "COPY . /app",
        "COPY ./ /app",
        "COPY local /app/local",
        "COPY --chown=1000:1000 local/ /app/local",
        "ADD --chmod=0644 ./local/private.json /app/",
        'COPY --chown=1000:1000 ["local/private.json", "/app/private.json"]',
    )
    for sample in bad_samples:
        assert dockerfile_copies_user_layer(sample), (
            f"user-layer source was missed: {sample}"
        )
    assert not dockerfile_copies_user_layer("COPY --from=build . /app")
    assert not dockerfile_copies_user_layer(
        'COPY --from=build ["local/private.json", "/app/private.json"]'
    )
    assert not dockerfile_copies_user_layer(
        "COPY --from build local/private.json /app/private.json"
    )


CUSTOM_NODE_REQUIREMENTS = INFRA / "comfyui/custom_node_requirements.txt"
COMPROMISED_ULTRALYTICS = {"8.3.41", "8.3.42", "8.3.45", "8.3.46"}
EXACT_PIN = re.compile(r"^([A-Za-z0-9][A-Za-z0-9._-]*)==(\S+)$")
HASH_OPTION = re.compile(r"^--hash=sha256:[0-9a-f]{64}$")


def hashed_requirement_pins(requirements: str) -> dict[str, str] | None:
    """The pins of a hashed requirements file, or None when an entry lacks an exact
    pin or a sha256 hash."""
    pins = {}
    for line in re.sub(r"\\\s*\n", " ", requirements).splitlines():
        tokens = line.split("#", 1)[0].split()
        if not tokens:
            continue
        match = EXACT_PIN.fullmatch(tokens[0])
        hashes = tokens[1:]
        if match is None or not hashes or not all(map(HASH_OPTION.fullmatch, hashes)):
            return None
        pins[match.group(1).lower()] = match.group(2)
    return pins or None


def constraint_pins(constraints: str) -> dict[str, str]:
    return {
        match.group(1).lower(): match.group(2)
        for line in constraints.splitlines()
        if (match := EXACT_PIN.fullmatch(line.strip()))
    }


def custom_node_packages_are_hash_pinned(requirements: str, constraints: str) -> bool:
    pins = hashed_requirement_pins(requirements)
    constrained = constraint_pins(constraints)
    return pins is not None and all(
        constrained.get(name) == version for name, version in pins.items()
    )


def ultralytics_pin_is_safe(*pin_sets: dict[str, str]) -> bool:
    versions = [pins.get("ultralytics") for pins in pin_sets]
    return all(
        version is not None and version not in COMPROMISED_ULTRALYTICS
        for version in versions
    )


def _string_constants(tree: ast.AST) -> list[str]:
    return [
        node.value
        for node in ast.walk(tree)
        if isinstance(node, ast.Constant) and isinstance(node.value, str)
    ]


def installer_installs_only_hashed_requirements(installer: str) -> bool:
    tree = ast.parse(installer)
    installs = []
    for node in ast.walk(tree):
        if (
            isinstance(node, ast.Call)
            and isinstance(node.func, ast.Attribute)
            and isinstance(node.func.value, ast.Name)
            and node.func.value.id == "subprocess"
            and node.args
            and isinstance(node.args[0], ast.List)
            and _pip_install_args(node.args[0].elts) is not None
        ):
            tokens = [_command_token(argument) for argument in node.args[0].elts]
            installs.append(
                {"--require-hashes", "--no-deps", "-r"}.issubset(set(tokens))
            )
    # A node's own requirements file or install script is never named.
    names_node_files = any(
        value.endswith(("requirements.txt", "install.py"))
        for value in _string_constants(tree)
    )
    return bool(installs) and all(installs) and not names_node_files


def runtime_installs_and_downloads_nothing(dockerfile: str, installer: str) -> bool:
    instructions = dockerfile_instructions(dockerfile)
    last_install = max(
        index
        for index, instruction in enumerate(instructions)
        if instruction.startswith("RUN") and PIP_INSTALL_COMMAND.search(instruction)
    )
    environment = {}
    for instruction in instructions[last_install + 1 :]:
        if instruction.startswith("ENV "):
            environment.update(
                item.split("=", 1) for item in shlex.split(instruction[4:])
            )
    return (
        environment.get("PIP_NO_INDEX") == "1"
        and environment.get("YOLO_OFFLINE") == "1"
        and environment.get("YOLO_AUTOINSTALL") == "0"
        and environment.get("HF_HUB_OFFLINE") == "1"
        and environment.get("TRANSFORMERS_OFFLINE") == "1"
        and "skip_download_model" in _string_constants(ast.parse(installer))
    )


def load_installer() -> Any:
    import importlib.util

    spec = importlib.util.spec_from_file_location(
        "install_custom_nodes", CUSTOM_NODE_INSTALLER
    )
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_custom_nodes_are_impact_pack_subpack_and_inspire_pack() -> None:
    lock = yaml.safe_load(CUSTOM_NODES_LOCK.read_text())

    assert [node["repo"] for node in lock["nodes"]] == [
        "https://github.com/ltdrdata/ComfyUI-Impact-Pack.git",
        "https://github.com/ltdrdata/ComfyUI-Impact-Subpack.git",
        "https://github.com/ltdrdata/ComfyUI-Inspire-Pack.git",
    ]
    assert custom_node_entries_are_pinned(lock)


INSPIRE_COMMIT = "d23db9aa544de9a6d4c609cb7005fa9e0d42031d"
WEBCOLORS_HASHES = (
    "032c727334856fc0b968f63daa252a1ac93d33db2f5267756623c210e57a4f1d",
    "62abae86504f66d0f6364c2a8520de4a0c47b80c03fc3a5f1815fedbef7c19bf",
)


def test_inspire_pack_and_webcolors_are_pinned_as_approved() -> None:
    lock = yaml.safe_load(CUSTOM_NODES_LOCK.read_text())
    (inspire,) = [
        node for node in lock["nodes"] if node["name"] == "ComfyUI-Inspire-Pack"
    ]
    requirements = CUSTOM_NODE_REQUIREMENTS.read_text()
    entry = re.sub(r"\\\s*\n", " ", requirements)
    (webcolors,) = [
        line for line in entry.splitlines() if line.startswith("webcolors==")
    ]

    assert inspire["commit"] == INSPIRE_COMMIT
    assert inspire["repo"] == "https://github.com/ltdrdata/ComfyUI-Inspire-Pack.git"
    assert webcolors.split()[0] == "webcolors==25.10.0"
    assert (
        tuple(re.findall(r"--hash=sha256:([0-9a-f]{64})", webcolors))
        == WEBCOLORS_HASHES
    )
    assert hashed_requirement_pins(requirements)["webcolors"] == "25.10.0"
    assert constraint_pins(CONSTRAINTS.read_text())["webcolors"] == "25.10.0"
    # cachetools is imported lazily by the pack's cache nodes only, and is not installed.
    assert "cachetools" not in hashed_requirement_pins(requirements)


def test_custom_node_packages_are_pinned_with_hashes() -> None:
    requirements = CUSTOM_NODE_REQUIREMENTS.read_text()
    constraints = CONSTRAINTS.read_text()
    digest = "a" * 64
    unhashed = "piexif==1.1.3\n"
    ranged = f"piexif>=1.1.3 --hash=sha256:{digest}\n"
    hashed = f"piexif==1.1.3 \\\n    --hash=sha256:{digest}\n"

    assert hashed_requirement_pins(unhashed) is None, "unhashed sample was accepted"
    assert hashed_requirement_pins(ranged) is None, "ranged sample was accepted"
    assert not custom_node_packages_are_hash_pinned(hashed, "piexif==1.1.2\n"), (
        "constraints disagreeing with the hashed pin were accepted"
    )
    assert custom_node_packages_are_hash_pinned(hashed, "piexif==1.1.3\n")
    assert custom_node_packages_are_hash_pinned(requirements, constraints)
    assert "opencv-python" not in hashed_requirement_pins(requirements)


def test_ultralytics_is_pinned_to_a_safe_version() -> None:
    requirements = hashed_requirement_pins(CUSTOM_NODE_REQUIREMENTS.read_text())
    constraints = constraint_pins(CONSTRAINTS.read_text())
    assert requirements is not None

    for version in COMPROMISED_ULTRALYTICS:
        assert not ultralytics_pin_is_safe({"ultralytics": version}), (
            f"compromised ultralytics {version} was accepted"
        )
    assert not ultralytics_pin_is_safe({}), "a missing pin was accepted"
    assert ultralytics_pin_is_safe(requirements, constraints)


def test_installer_installs_only_the_hashed_requirements() -> None:
    installer = CUSTOM_NODE_INSTALLER.read_text()
    dockerfile = COMFYUI_DOCKERFILE.read_text()
    unhashed = installer.replace('"--require-hashes",\n', "", 1)
    with_dependencies = installer.replace('"--no-deps",\n', "", 1)
    node_requirements = (
        installer + '\nsubprocess.run(["pip", "install", "-c", str(constraints_path),'
        ' "-r", "requirements.txt"])\n'
    )

    for sample in (unhashed, with_dependencies, node_requirements):
        assert sample != installer
        assert not installer_installs_only_hashed_requirements(sample), (
            "an installer that installs unhashed or unlisted packages was accepted"
        )
    assert installer_installs_only_hashed_requirements(installer)
    assert (
        "/opt/install_custom_nodes.py /opt/custom_nodes.lock /opt/constraints.txt "
        "/opt/custom_node_requirements.txt" in dockerfile
    )
    assert "COPY custom_node_requirements.txt /opt/custom_node_requirements.txt" in (
        dockerfile
    )


def test_installer_checks_the_requirements_of_what_it_installed() -> None:
    installer = load_installer()

    class Distribution:
        def __init__(self, version: str, requires: list[str]) -> None:
            self.version = version
            self.requires = requires

    installed = {
        "ultralytics": Distribution(
            "8.4.189",
            [
                "numpy>=1.23.0",
                "opencv-python>=4.7.0",
                'pytest; extra == "dev"',
                'torch!=2.4.0,>=1.8.0; sys_platform == "win32"',
            ],
        ),
        "numpy": Distribution("2.5.4", []),
        "opencv-python-headless": Distribution("5.0.0.93", []),
    }

    def distribution(name: str) -> Distribution:
        try:
            return installed[installer.canonical_name(name)]
        except KeyError:
            raise installer.metadata.PackageNotFoundError(name) from None

    assert installer.unmet_requirements(["ultralytics"], distribution) == []
    installed["numpy"] = Distribution("1.22.0", [])
    assert installer.unmet_requirements(["ultralytics"], distribution) == [
        "ultralytics requires numpy>=1.23.0, but numpy 1.22.0 is installed"
    ]
    del installed["opencv-python-headless"]
    assert len(installer.unmet_requirements(["ultralytics"], distribution)) == 2
    assert installer.pinned_names(
        "# comment\npiexif==1.1.3 \\\n    --hash=sha256:" + "a" * 64 + "\n"
    ) == ["piexif"]


def test_comfyui_runtime_installs_and_downloads_nothing() -> None:
    dockerfile = COMFYUI_DOCKERFILE.read_text()
    installer = CUSTOM_NODE_INSTALLER.read_text()
    online = dockerfile.replace("YOLO_OFFLINE=1", "YOLO_OFFLINE=0", 1)
    with_index = dockerfile.replace("PIP_NO_INDEX=1 ", "", 1)
    without_marker = installer.replace('"skip_download_model"', '"marker"', 1)
    hub_online = dockerfile.replace("HF_HUB_OFFLINE=1", "HF_HUB_OFFLINE=0", 1)
    transformers_online = dockerfile.replace("TRANSFORMERS_OFFLINE=1 ", "", 1)

    for sample_dockerfile, sample_installer in (
        (online, installer),
        (with_index, installer),
        (dockerfile, without_marker),
        (hub_online, installer),
        (transformers_online, installer),
    ):
        assert (sample_dockerfile, sample_installer) != (dockerfile, installer)
        assert not runtime_installs_and_downloads_nothing(
            sample_dockerfile, sample_installer
        ), "a runtime that may install or download was accepted"
    assert runtime_installs_and_downloads_nothing(dockerfile, installer)


CUSTOM_NODE_CONFIG = INFRA / "comfyui/custom_node_config"
IMPACT_PACK_INI = CUSTOM_NODE_CONFIG / "ComfyUI-Impact-Pack/impact-pack.ini"
# The keys Impact Pack 8.30's config.read_config reads, with the values the image sets.
IMPACT_PACK_SETTINGS = {
    "sam_editor_cpu": "False",
    "sam_editor_model": "sam_vit_b_01ec64.pth",
    "custom_wildcards": "/opt/comfyui/custom_nodes/ComfyUI-Impact-Pack/custom_wildcards",
    "disable_gpu_opencv": "True",
    "gpu_gaussian_blur": "False",
    "wildcard_cache_limit_mb": "50",
}


def impact_pack_settings(text: str) -> dict[str, str] | None:
    import configparser

    parser = configparser.ConfigParser()
    try:
        parser.read_string(text)
    except configparser.Error:
        return None
    return dict(parser["default"]) if parser.has_section("default") else None


def installer_copies_node_config(installer: str) -> bool:
    tree = ast.parse(installer)
    reads_fourth_argument = any(
        isinstance(node, ast.Subscript)
        and isinstance(node.value, ast.Attribute)
        and node.value.attr == "argv"
        and isinstance(node.slice, ast.Constant)
        and node.slice.value == 4
        for node in ast.walk(tree)
    )
    copies = any(
        isinstance(node, ast.Call)
        and isinstance(node.func, ast.Attribute)
        and node.func.attr == "copyfile"
        for node in ast.walk(tree)
    )
    return reads_fourth_argument and copies


def test_impact_pack_ini_sets_every_key_its_reader_reads() -> None:
    lock = yaml.safe_load(CUSTOM_NODES_LOCK.read_text())
    settings = impact_pack_settings(IMPACT_PACK_INI.read_text())

    # Each folder of node settings is named after a locked node, whose directory it is copied into.
    assert {path.name for path in CUSTOM_NODE_CONFIG.iterdir()} <= {
        node["name"] for node in lock["nodes"]
    }
    assert impact_pack_settings("default\nsam_editor_cpu = False\n") is None
    assert impact_pack_settings("[other]\nsam_editor_cpu = False\n") is None
    assert settings == IMPACT_PACK_SETTINGS


def test_the_image_puts_node_settings_into_place_and_keeps_subpack_folder_mountable() -> (
    None
):
    dockerfile = COMFYUI_DOCKERFILE.read_text()
    installer = CUSTOM_NODE_INSTALLER.read_text()
    flattened = re.sub(r"\\\s*\n", " ", dockerfile)

    assert installer_copies_node_config(installer)
    assert not installer_copies_node_config(
        installer.replace("shutil.copyfile(", "print(", 1)
    ), "an installer that copies no node settings was accepted"
    assert "COPY custom_node_config /opt/custom_node_config" in dockerfile
    assert "/opt/custom_node_requirements.txt /opt/custom_node_config" in flattened, (
        "the installer is not given the node settings"
    )
    # The folder Subpack's whitelist is mounted over exists in the image, owned by ComfyUI's user,
    # so Docker does not create user/default as root and ComfyUI can still write its settings.
    mkdir = next(line for line in flattened.splitlines() if "useradd" in line)
    assert "/opt/comfyui/user/default/ComfyUI-Impact-Subpack" in mkdir
    assert mkdir.index("ComfyUI-Impact-Subpack") < mkdir.index(
        "chown -R comfyui:comfyui"
    )
