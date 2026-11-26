import copy
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
STACK_PATH = ROOT / "stack.yaml"
COMPOSE_PATH = ROOT / "compose.yaml"
MAKEFILE_PATH = ROOT / "Makefile"


def read_yaml(path: Path) -> dict[str, Any]:
    data = yaml.safe_load(path.read_text())
    assert isinstance(data, dict)
    return data


def services(config: dict[str, Any]) -> dict[str, Any] | None:
    value = config.get("services")
    return value if isinstance(value, dict) else None


def contains_key(value: Any, key: str) -> bool:
    if isinstance(value, dict):
        return key in value or any(contains_key(child, key) for child in value.values())
    if isinstance(value, list):
        return any(contains_key(child, key) for child in value)
    return False


def stack_has_no_build_sections(config: dict[str, Any]) -> bool:
    return not contains_key(config, "build")


def images_use_registry_variables(config: dict[str, Any]) -> bool:
    configured_services = services(config)
    if not configured_services:
        return False
    for name, service in configured_services.items():
        if not isinstance(service, dict):
            return False
        expected = (
            chr(36)
            + "{WAIFU_IMAGE_PREFIX:-waifu-studio}/"
            + name
            + ":"
            + chr(36)
            + "{WAIFU_TAG:-dev}"
        )
        if service.get("image") != expected:
            return False
    return True


def makefile_has_no_push_command(contents: str) -> bool:
    forbidden = (
        "docker push",
        "docker compose push",
        "docker-compose push",
        "compose push",
        "image push",
        "--push",
    )
    return not any(
        line.lstrip().startswith("push:")
        or any(command in " ".join(line.strip().split()) for command in forbidden)
        for line in contents.splitlines()
        if not line.lstrip().startswith("#")
    )


def service_memory_limit(service: Any) -> Any:
    deploy = service.get("deploy") if isinstance(service, dict) else None
    resources = deploy.get("resources") if isinstance(deploy, dict) else None
    limits = resources.get("limits") if isinstance(resources, dict) else None
    return limits.get("memory") if isinstance(limits, dict) else None


def comfyui_gpu_reservation_is_valid(config: dict[str, Any]) -> bool:
    configured_services = services(config)
    comfyui = configured_services.get("comfyui") if configured_services else None
    deploy = comfyui.get("deploy") if isinstance(comfyui, dict) else None
    resources = deploy.get("resources") if isinstance(deploy, dict) else None
    reservations = (
        resources.get("reservations") if isinstance(resources, dict) else None
    )
    if not isinstance(reservations, dict) or "devices" in reservations:
        return False
    generic_resources = reservations.get("generic_resources")
    if not isinstance(generic_resources, list):
        return False
    has_gpu = any(
        isinstance(resource, dict)
        and isinstance(resource.get("discrete_resource_spec"), dict)
        and resource["discrete_resource_spec"].get("kind") == "NVIDIA-GPU"
        and type(resource["discrete_resource_spec"].get("value")) is int
        and resource["discrete_resource_spec"]["value"] >= 1
        for resource in generic_resources
    )
    placement = deploy.get("placement") if isinstance(deploy, dict) else None
    constraints = placement.get("constraints") if isinstance(placement, dict) else None
    return (
        has_gpu
        and isinstance(constraints, list)
        and ("node.labels.waifu.gpu == true" in constraints)
    )


def api_is_single_replica_on_data_node(config: dict[str, Any]) -> bool:
    configured_services = services(config)
    api = configured_services.get("api") if configured_services else None
    deploy = api.get("deploy") if isinstance(api, dict) else None
    placement = deploy.get("placement") if isinstance(deploy, dict) else None
    constraints = placement.get("constraints") if isinstance(placement, dict) else None
    return (
        isinstance(deploy, dict)
        and type(deploy.get("replicas")) is int
        and deploy["replicas"] == 1
        and isinstance(constraints, list)
        and "node.labels.waifu.data == true" in constraints
    )


def api_updates_stop_first(config: dict[str, Any]) -> bool:
    configured_services = services(config)
    api = configured_services.get("api") if configured_services else None
    deploy = api.get("deploy") if isinstance(api, dict) else None
    update_config = deploy.get("update_config") if isinstance(deploy, dict) else None
    return (
        isinstance(update_config, dict) and update_config.get("order") == "stop-first"
    )


def stack_publishes_no_ports(config: dict[str, Any]) -> bool:
    configured_services = services(config)
    return isinstance(configured_services, dict) and all(
        isinstance(service, dict) and "ports" not in service
        for service in configured_services.values()
    )


def named_volume_sources(service: Any, declared_volumes: set[str]) -> set[str]:
    if not isinstance(service, dict):
        return set()
    mounts = service.get("volumes", [])
    if not isinstance(mounts, list):
        return set()
    sources: set[str] = set()
    for mount in mounts:
        if isinstance(mount, str):
            source = mount.split(":", maxsplit=1)[0]
        elif isinstance(mount, dict):
            source = mount.get("source")
        else:
            continue
        if isinstance(source, str) and source in declared_volumes:
            sources.add(source)
    return sources


def user_layer_mount(service: Any) -> list[str]:
    if not isinstance(service, dict):
        return []
    mounts = service.get("volumes", [])
    if not isinstance(mounts, list):
        return []
    return [
        mount for mount in mounts if isinstance(mount, str) and ":/app/local" in mount
    ]


def stack_matches_compose(stack: dict[str, Any], compose: dict[str, Any]) -> bool:
    stack_services = services(stack)
    compose_services = services(compose)
    stack_volumes = stack.get("volumes")
    compose_volumes = compose.get("volumes")
    if (
        not isinstance(stack_services, dict)
        or not isinstance(compose_services, dict)
        or set(stack_services) != set(compose_services)
        or not isinstance(stack_volumes, dict)
        or not isinstance(compose_volumes, dict)
        or set(stack_volumes) != set(compose_volumes)
    ):
        return False
    stack_api = stack_services.get("api")
    compose_api = compose_services.get("api")
    stack_comfyui = stack_services.get("comfyui")
    compose_comfyui = compose_services.get("comfyui")
    stack_helper = stack_services.get("models-helper")
    compose_helper = compose_services.get("models-helper")
    if (
        not isinstance(stack_api, dict)
        or not isinstance(compose_api, dict)
        or stack_api.get("environment") != compose_api.get("environment")
        or user_layer_mount(stack_api) != user_layer_mount(compose_api)
        or not isinstance(stack_helper, dict)
        or not isinstance(compose_helper, dict)
        or stack_helper.get("environment") != compose_helper.get("environment")
        or user_layer_mount(stack_helper) != user_layer_mount(compose_helper)
        or stack_helper.get("stop_grace_period")
        != compose_helper.get("stop_grace_period")
        or service_memory_limit(stack_helper) != service_memory_limit(compose_helper)
        or not isinstance(stack_comfyui, dict)
        or not isinstance(compose_comfyui, dict)
        or service_memory_limit(stack_comfyui) != service_memory_limit(compose_comfyui)
    ):
        return False
    declared_volumes = set(stack_volumes)
    return all(
        named_volume_sources(stack_services[name], declared_volumes)
        == named_volume_sources(compose_services[name], declared_volumes)
        for name in stack_services
    )


def test_stack_has_no_build_sections() -> None:
    stack = read_yaml(STACK_PATH)
    bad_sample = copy.deepcopy(stack)
    bad_sample["services"]["api"]["build"] = "apps/api"
    bad_helper = copy.deepcopy(stack)
    bad_helper["services"]["models-helper"]["build"] = "apps/api"

    assert not stack_has_no_build_sections(bad_sample), "bad sample was accepted"
    assert not stack_has_no_build_sections(bad_helper), (
        "helper build section was accepted"
    )
    assert stack_has_no_build_sections(stack)


def test_stack_images_come_from_the_registry_variables() -> None:
    stack = read_yaml(STACK_PATH)
    bad_sample = copy.deepcopy(stack)
    bad_sample["services"]["web"]["image"] = "waifu-studio/web:latest"
    bad_helper = copy.deepcopy(stack)
    bad_helper["services"]["models-helper"]["image"] = (
        "waifu-studio/models-helper:latest"
    )

    assert not images_use_registry_variables(bad_sample), "bad sample was accepted"
    assert not images_use_registry_variables(bad_helper), (
        "helper image mutation was accepted"
    )
    assert images_use_registry_variables(stack)


def test_makefile_has_no_push_target() -> None:
    makefile = MAKEFILE_PATH.read_text()
    bad_samples = (
        makefile + "\nimages:\n\ttool --push registry.example/image:tag\n",
        makefile + "\nimages:\n\tdocker image push registry.example/image:tag\n",
        makefile + "\nimages:\n\tdocker push registry.example/image:tag\n",
        makefile + "\npush:\n\t@true\n",
    )

    for bad_sample in bad_samples:
        assert not makefile_has_no_push_command(bad_sample), "bad sample was accepted"
    assert makefile_has_no_push_command(makefile)


def test_make_images_builds_through_compose() -> None:
    result = subprocess.run(
        ["make", "-n", "images"],
        cwd=ROOT,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )

    assert result.returncode == 0, result.stderr
    assert "docker compose --profile models build" in result.stdout.splitlines()


def test_make_up_builds_the_helper_before_starting_services() -> None:
    result = subprocess.run(
        ["make", "--no-print-directory", "-n", "up"],
        cwd=ROOT,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )

    assert result.returncode == 0, result.stderr
    assert result.stdout.splitlines() == [
        'mkdir -p "${WAIFU_LOCAL_DIR:-local}" "${WAIFU_MODELS_DIR:-models}/checkpoints" "${WAIFU_MODELS_DIR:-models}/loras" "${WAIFU_MODELS_DIR:-models}/taggers" "${WAIFU_MODELS_DIR:-models}/ultralytics/bbox" "${WAIFU_MODELS_DIR:-models}/ultralytics/segm"',
        "docker compose --profile models build models-helper",
        "docker compose --profile models run --rm --no-deps models-helper /app/.venv/bin/python -m waifu_api.detector_whitelist /models/impact-subpack",
        "docker compose up -d --build",
    ]


def test_make_down_passes_the_models_profile() -> None:
    result = subprocess.run(
        ["make", "-n", "down"],
        cwd=ROOT,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert "docker compose --profile models down" in result.stdout.splitlines()


def test_stack_comfyui_has_memory_limit() -> None:
    stack = read_yaml(STACK_PATH)
    expected_limit = "${WAIFU_COMFYUI_MEM_LIMIT:-10g}"
    assert service_memory_limit(stack["services"]["comfyui"]) == expected_limit, (
        "Stack ComfyUI memory limit must use WAIFU_COMFYUI_MEM_LIMIT with a 10g default"
    )
    for name in ("api", "web"):
        assert service_memory_limit(stack["services"][name]) is None, (
            f"{name} must not have a memory limit"
        )


def test_stack_reserves_a_gpu_for_comfyui_on_a_gpu_node() -> None:
    stack = read_yaml(STACK_PATH)
    bad_sample = copy.deepcopy(stack)
    bad_sample["services"]["comfyui"]["deploy"]["resources"]["reservations"][
        "generic_resources"
    ][0]["discrete_resource_spec"]["value"] = 0

    assert not comfyui_gpu_reservation_is_valid(bad_sample), "bad sample was accepted"
    assert comfyui_gpu_reservation_is_valid(stack)


def test_stack_runs_a_single_api_replica() -> None:
    stack = read_yaml(STACK_PATH)
    bad_sample = copy.deepcopy(stack)
    bad_sample["services"]["api"]["deploy"]["replicas"] = 2

    assert not api_is_single_replica_on_data_node(bad_sample), "bad sample was accepted"
    assert api_is_single_replica_on_data_node(stack)


def api_reads_no_models_folder(stack: dict[str, Any]) -> bool:
    """The Swarm api names `/models` as its models folder but mounts nothing there, so the
    tagger and the detector file check find no folder and refuse."""
    api = stack["services"]["api"]
    targets = []
    for volume in api.get("volumes", []):
        if isinstance(volume, dict):
            # The long syntax names its target.
            targets.append(str(volume.get("target", "")))
            continue
        # A source such as `${WAIFU_LOCAL_DIR:-./local}` holds colons, so read from the right.
        parts = str(volume).rsplit(":", 2)
        targets.append(parts[-2] if parts[-1] in {"ro", "rw"} else parts[-1])
    return api["environment"].get("WAIFU_MODELS_DIR") == "/models" and not any(
        target == "/models" or target.startswith("/models/") for target in targets
    )


@pytest.mark.parametrize(
    "mount",
    [
        "${WAIFU_MODELS_DIR:-./models}:/models:ro",
        "${WAIFU_MODELS_DIR:-./models}/taggers:/models/taggers",
        {
            "type": "bind",
            "source": "${WAIFU_MODELS_DIR:-./models}",
            "target": "/models",
        },
        {"type": "volume", "source": "models", "target": "/models/ultralytics"},
    ],
    ids=["short", "short-subfolder", "long", "long-subfolder"],
)
def test_stack_api_mounts_no_models_folder(mount: str | dict[str, str]) -> None:
    stack = read_yaml(STACK_PATH)
    bad_sample = copy.deepcopy(stack)
    bad_sample["services"]["api"]["volumes"].append(mount)
    other = copy.deepcopy(stack)
    other["services"]["api"]["volumes"].append(
        {"type": "bind", "source": "./notes", "target": "/app/notes"}
    )

    assert not api_reads_no_models_folder(bad_sample), "bad sample was accepted"
    assert api_reads_no_models_folder(other)
    assert api_reads_no_models_folder(stack)
    assert api_is_single_replica_on_data_node(stack)


def test_stack_api_updates_stop_first() -> None:
    stack = read_yaml(STACK_PATH)
    bad_sample = copy.deepcopy(stack)
    bad_sample["services"]["api"]["deploy"]["update_config"]["order"] = "start-first"

    assert not api_updates_stop_first(bad_sample), "bad sample was accepted"
    assert api_updates_stop_first(stack)


def test_stack_publishes_no_ports() -> None:
    stack = read_yaml(STACK_PATH)
    bad_sample = copy.deepcopy(stack)
    bad_sample["services"]["web"]["ports"] = ["8080:8080"]

    assert not stack_publishes_no_ports(bad_sample), "bad sample was accepted"
    assert stack_publishes_no_ports(stack)


def test_stack_matches_compose_services() -> None:
    stack = read_yaml(STACK_PATH)
    compose = read_yaml(COMPOSE_PATH)
    bad_environment = copy.deepcopy(stack)
    bad_environment["services"]["api"]["environment"]["COMFYUI_URL"] = (
        "http://wrong:8188"
    )
    bad_volume = copy.deepcopy(stack)
    bad_volume["services"]["api"]["volumes"][0] = "other-data:/data"

    assert not stack_matches_compose(bad_environment, compose), (
        "environment mutation was accepted"
    )
    assert not stack_matches_compose(bad_volume, compose), (
        "volume mutation was accepted"
    )
    assert stack_matches_compose(stack, compose)
    bad_memory = copy.deepcopy(stack)
    mismatched_limit = "${WAIFU_COMFYUI_MEM_LIMIT:-9g}"
    bad_memory["services"]["comfyui"]["deploy"]["resources"]["limits"]["memory"] = (
        mismatched_limit
    )
    assert not stack_matches_compose(bad_memory, compose), (
        "memory limit mismatch was accepted"
    )
    bad_helper_environment = copy.deepcopy(stack)
    bad_helper_environment["services"]["models-helper"]["environment"][
        "WAIFU_ADMIN_TOKEN"
    ] = "wrong"
    assert not stack_matches_compose(bad_helper_environment, compose), (
        "helper environment mismatch was accepted"
    )
    bad_helper_volume = copy.deepcopy(stack)
    bad_helper_volume["services"]["models-helper"]["volumes"] = ["api-data:/models"]
    bad_helper_layer = copy.deepcopy(stack)
    bad_helper_layer["services"]["models-helper"]["volumes"][1] = (
        "${WAIFU_LOCAL_DIR:-./local}:/app/local"
    )
    bad_helper_grace = copy.deepcopy(stack)
    bad_helper_grace["services"]["models-helper"]["stop_grace_period"] = "10s"
    assert not stack_matches_compose(bad_helper_volume, compose), (
        "helper volume mismatch was accepted"
    )
    assert not stack_matches_compose(bad_helper_layer, compose), (
        "helper user-layer mount mismatch was accepted"
    )
    assert not stack_matches_compose(bad_helper_grace, compose), (
        "helper stop grace mismatch was accepted"
    )


def test_stack_api_model_helper_environment_is_configured() -> None:
    stack = read_yaml(STACK_PATH)
    environment = stack["services"]["api"]["environment"]
    expected = {
        "WAIFU_ADMIN_TOKEN": "${WAIFU_ADMIN_TOKEN:-}",
        "WAIFU_ADMIN_ALLOWED_HOSTS": "${WAIFU_ADMIN_ALLOWED_HOSTS:-}",
        "WAIFU_MODELS_HELPER_URL": "http://models-helper:8001",
        "WAIFU_LOCAL_DIR": "/app/local",
        "WAIFU_DEPLOY_CONFIG": "${WAIFU_DEPLOY_CONFIG:+/app/presets/deploy.yaml}",
    }
    assert {key: environment.get(key) for key in expected} == expected


def test_stack_api_healthcheck_uses_health_endpoint() -> None:
    stack = read_yaml(STACK_PATH)
    healthcheck = stack["services"]["api"]["healthcheck"]

    assert healthcheck["test"][:5] == ["CMD", "uv", "run", "--no-sync", "python"]
    assert "/health" in healthcheck["test"][-1]


def models_helper_stack_is_scaled_to_zero(stack: dict[str, Any]) -> bool:
    services = stack.get("services")
    helper = services.get("models-helper") if isinstance(services, dict) else None
    if not isinstance(helper, dict):
        return False
    deploy = helper.get("deploy")
    placement = deploy.get("placement") if isinstance(deploy, dict) else None
    constraints = placement.get("constraints") if isinstance(placement, dict) else None
    restart = deploy.get("restart_policy") if isinstance(deploy, dict) else None
    expected_image = (
        chr(36)
        + "{WAIFU_IMAGE_PREFIX:-waifu-studio}/models-helper:"
        + chr(36)
        + "{WAIFU_TAG:-dev}"
    )
    expected_memory = chr(36) + "{WAIFU_HELPER_MEM_LIMIT:-1g}"
    return (
        isinstance(deploy, dict)
        and type(deploy.get("replicas")) is int
        and deploy.get("replicas") == 0
        and isinstance(constraints, list)
        and constraints == ["node.labels.waifu.gpu == true"]
        and restart == {"condition": "none"}
        and helper.get("image") == expected_image
        and helper.get("stop_grace_period") == "30s"
        and helper.get("command")
        == ["/app/.venv/bin/python", "-m", "waifu_api.models_helper"]
        and helper.get("read_only") is True
        and helper.get("cap_drop") == ["ALL"]
        and "cap_add" not in helper
        and helper.get("user") == "${WAIFU_UID:-1000}:${WAIFU_GID:-1000}"
        and helper.get("volumes")
        == [
            {
                "type": "bind",
                "source": "${WAIFU_MODELS_DIR:?set WAIFU_MODELS_DIR to an absolute path that exists on the node}",
                "target": "/models",
            },
            "${WAIFU_LOCAL_DIR:-./local}:/app/local:ro",
        ]
        and service_memory_limit(helper) == expected_memory
        and "ports" not in helper
        and "build" not in helper
        and "security_opt" not in helper
    )


def test_stack_models_helper_is_scaled_to_zero_and_boxed_in() -> None:
    stack = read_yaml(STACK_PATH)
    bad_replicas = copy.deepcopy(stack)
    bad_replicas["services"]["models-helper"]["deploy"]["replicas"] = 1
    bad_placement = copy.deepcopy(stack)
    bad_placement["services"]["models-helper"]["deploy"]["placement"]["constraints"] = [
        "node.labels.waifu.data == true"
    ]
    bad_restart = copy.deepcopy(stack)
    bad_restart["services"]["models-helper"]["deploy"]["restart_policy"][
        "condition"
    ] = "any"
    bad_cap_drop = copy.deepcopy(stack)
    bad_cap_drop["services"]["models-helper"].pop("cap_drop")
    bad_cap_add = copy.deepcopy(stack)
    bad_cap_add["services"]["models-helper"]["cap_add"] = ["SYS_ADMIN"]
    bad_read_only = copy.deepcopy(stack)
    bad_read_only["services"]["models-helper"]["read_only"] = False
    bad_user = copy.deepcopy(stack)
    bad_user["services"]["models-helper"]["user"] = "10001:10001"
    bad_mount = copy.deepcopy(stack)
    bad_mount["services"]["models-helper"]["volumes"] = [
        {
            "type": "bind",
            "source": "${WAIFU_MODELS_DIR:?set WAIFU_MODELS_DIR to an absolute path that exists on the node}",
            "target": "/models",
            "read_only": True,
        },
        "${WAIFU_LOCAL_DIR:-./local}:/app/local:ro",
    ]
    bad_local_mount = copy.deepcopy(stack)
    bad_local_mount["services"]["models-helper"]["volumes"][1] = (
        "${WAIFU_LOCAL_DIR:-./local}:/app/local"
    )
    bad_memory = copy.deepcopy(stack)
    bad_memory["services"]["models-helper"]["deploy"]["resources"]["limits"][
        "memory"
    ] = "2g"
    bad_command = copy.deepcopy(stack)
    bad_command["services"]["models-helper"]["command"] = ["uv", "run", "python"]
    bad_port = copy.deepcopy(stack)
    bad_port["services"]["models-helper"]["ports"] = ["8001:8001"]
    bad_build = copy.deepcopy(stack)
    bad_build["services"]["models-helper"]["build"] = "apps/api"
    bad_stop_grace = copy.deepcopy(stack)
    bad_stop_grace["services"]["models-helper"]["stop_grace_period"] = "10s"
    assert not models_helper_stack_is_scaled_to_zero(bad_replicas), (
        "replicas mutation was accepted"
    )
    assert not models_helper_stack_is_scaled_to_zero(bad_placement), (
        "placement mutation was accepted"
    )
    assert not models_helper_stack_is_scaled_to_zero(bad_restart), (
        "restart mutation was accepted"
    )
    assert not models_helper_stack_is_scaled_to_zero(bad_cap_drop), (
        "capability mutation was accepted"
    )
    assert not models_helper_stack_is_scaled_to_zero(bad_cap_add), (
        "extra capability was accepted"
    )
    assert not models_helper_stack_is_scaled_to_zero(bad_read_only), (
        "read-only mutation was accepted"
    )
    assert not models_helper_stack_is_scaled_to_zero(bad_user), (
        "user mutation was accepted"
    )
    assert not models_helper_stack_is_scaled_to_zero(bad_mount), (
        "read-only mount was accepted"
    )
    assert not models_helper_stack_is_scaled_to_zero(bad_local_mount), (
        "writable user-layer mount was accepted"
    )
    assert not models_helper_stack_is_scaled_to_zero(bad_memory), (
        "memory mutation was accepted"
    )
    assert not models_helper_stack_is_scaled_to_zero(bad_command), (
        "command mutation was accepted"
    )
    assert not models_helper_stack_is_scaled_to_zero(bad_port), (
        "published port was accepted"
    )
    assert not models_helper_stack_is_scaled_to_zero(bad_build), (
        "build section was accepted"
    )
    assert not models_helper_stack_is_scaled_to_zero(bad_stop_grace), (
        "stop grace period mutation was accepted"
    )
    assert models_helper_stack_is_scaled_to_zero(stack)


def test_stack_mounts_the_deploy_config() -> None:
    stack = read_yaml(STACK_PATH)
    bad_sample = copy.deepcopy(stack)
    bad_sample["services"]["api"].pop("configs")

    assert stack["configs"]["deploy-config"]["file"] == (
        "${WAIFU_DEPLOY_CONFIG:-./presets/deploy.yaml}"
    )
    assert stack["services"]["api"]["configs"] == [
        {
            "source": "deploy-config",
            "target": "/app/presets/deploy.yaml",
        }
    ]
    api = stack["services"]["api"]
    assert api["environment"]["WAIFU_LOCAL_DIR"] == "/app/local"
    assert api["environment"]["WAIFU_DEPLOY_CONFIG"] == (
        "${WAIFU_DEPLOY_CONFIG:+/app/presets/deploy.yaml}"
    )
    assert "${WAIFU_LOCAL_DIR:-./local}:/app/local:ro" in api["volumes"]
    assert stack["services"]["comfyui"]["volumes"] == [
        {
            "type": "bind",
            "source": "${WAIFU_MODELS_DIR:?set WAIFU_MODELS_DIR to an absolute path that exists on the node}",
            "target": "/opt/comfyui/models",
            "read_only": True,
        },
        {
            "type": "bind",
            "source": "${WAIFU_MODELS_DIR:?set WAIFU_MODELS_DIR to an absolute path that exists on the node}/impact-subpack",
            "target": "/opt/comfyui/user/default/ComfyUI-Impact-Subpack",
            "read_only": True,
        },
    ]
    assert (
        "${WAIFU_LOCAL_DIR:-./local}:/app/local:ro"
        in stack["services"]["models-helper"]["volumes"]
    )
    assert not bad_sample["services"]["api"].get("configs")


def test_stack_config_is_valid(tmp_path: Path) -> None:
    docker = shutil.which("docker")
    if docker is None:
        pytest.skip("docker is not installed")
    help_result = subprocess.run(
        [docker, "stack", "config", "--help"],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    if help_result.returncode != 0:
        reason = help_result.stderr.strip() or "docker stack config is unavailable"
        pytest.skip(reason)

    bad_sample = tmp_path / "invalid-stack.yaml"
    bad_sample.write_text("services: []\n")
    bad_result = subprocess.run(
        [docker, "stack", "config", "-c", str(bad_sample)],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert bad_result.returncode != 0, "docker stack config accepted the bad sample"

    stack_text = STACK_PATH.read_text()
    required_interpolation = (
        'WAIFU_DEPLOY_CONFIG: "${WAIFU_DEPLOY_CONFIG:+/app/presets/deploy.yaml}"'
    )
    assert required_interpolation in stack_text
    validation_file = tmp_path / "stack-validation.yaml"
    validation_file.write_text(
        stack_text.replace(required_interpolation, 'WAIFU_DEPLOY_CONFIG: ""')
    )
    environment = os.environ.copy()
    environment["WAIFU_MODELS_DIR"] = str(tmp_path / "models")
    result = subprocess.run(
        [docker, "stack", "config", "-c", str(validation_file)],
        cwd=ROOT,
        env=environment,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert result.returncode == 0, result.stderr
