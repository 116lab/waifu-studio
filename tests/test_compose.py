import copy
import json
import os
import posixpath
import re
import shlex
import shutil
import subprocess
import sys
from pathlib import Path, PurePosixPath
from typing import Any

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[1]
COMPOSE_PATH = ROOT / "compose.yaml"
DEV_COMPOSE_PATH = ROOT / "compose.dev.yaml"
NGINX_PATH = ROOT / "apps/web/nginx.conf"
MAKEFILE_PATH = ROOT / "Makefile"
README_PATH = ROOT / "README.md"
ENV_EXAMPLE_PATH = ROOT / ".env.example"
LOCATION_BLOCK_RE = re.compile(r"\blocation\s+([^{}]+?)\s*\{([^{}]*)\}", re.MULTILINE)
PASS_DIRECTIVE_RE = re.compile(
    r"\b(?P<kind>proxy|fastcgi|uwsgi|scgi|grpc|memcached)_pass\s+"
    r"(?P<target>[^;\s]+)\s*;"
)


def read_yaml(path: Path) -> dict[str, Any]:
    data = yaml.safe_load(path.read_text())
    assert isinstance(data, dict)
    return data


def service_ports(compose: dict[str, Any], name: str) -> list[Any]:
    services = compose.get("services")
    if not isinstance(services, dict):
        return []
    service = services.get(name)
    if not isinstance(service, dict):
        return []
    ports = service.get("ports", [])
    return ports if isinstance(ports, list) else []


def port_host_ip(port: Any) -> str | None:
    if isinstance(port, dict):
        host_ip = port.get("host_ip")
        return host_ip if isinstance(host_ip, str) else None
    if isinstance(port, str):
        fields = port.split(":")
        if len(fields) == 3:
            return fields[0]
    return None


def only_web_gateway_is_published(compose: dict[str, Any]) -> bool:
    services = compose.get("services")
    if not isinstance(services, dict) or not service_ports(compose, "web"):
        return False
    return all(name == "web" or not service_ports(compose, name) for name in services)


def web_gateway_ports_are_localhost_only(compose: dict[str, Any]) -> bool:
    ports = service_ports(compose, "web")
    return bool(ports) and all(port_host_ip(port) == "127.0.0.1" for port in ports)


def api_is_not_published(compose: dict[str, Any]) -> bool:
    return not service_ports(compose, "api")


def comfyui_has_no_published_ports(compose: dict[str, Any]) -> bool:
    services = compose.get("services")
    if not isinstance(services, dict):
        return False
    comfyui = services.get("comfyui")
    return isinstance(comfyui, dict) and "ports" not in comfyui


def dev_ports_are_localhost_only(compose: dict[str, Any]) -> bool:
    ports = service_ports(compose, "comfyui")
    return bool(ports) and all(port_host_ip(port) == "127.0.0.1" for port in ports)


def api_reaches_comfyui_by_service_name(compose: dict[str, Any]) -> bool:
    services = compose.get("services")
    if not isinstance(services, dict) or "comfyui" not in services:
        return False
    api = services.get("api")
    if not isinstance(api, dict):
        return False
    environment = api.get("environment")
    return (
        isinstance(environment, dict)
        and environment.get("COMFYUI_URL") == "http://comfyui:8188"
    )


def path_is_under_named_volume(path_value: Any, compose: dict[str, Any]) -> bool:
    if not isinstance(path_value, str):
        return False
    if ".." in path_value.split("/"):
        return False
    path = PurePosixPath(posixpath.normpath(path_value))
    if not path.is_absolute():
        return False

    volumes = compose.get("volumes")
    services = compose.get("services")
    api = services.get("api") if isinstance(services, dict) else None
    if not isinstance(volumes, dict) or not isinstance(api, dict):
        return False

    mounts = api.get("volumes", [])
    if not isinstance(mounts, list):
        return False
    for mount in mounts:
        if isinstance(mount, str):
            fields = mount.split(":")
            if len(fields) < 2:
                continue
            source, target = fields[0], fields[1]
        elif isinstance(mount, dict):
            source = mount.get("source")
            target = mount.get("target")
        else:
            continue
        if source not in volumes or not isinstance(target, str):
            continue
        if ".." in target.split("/"):
            continue
        target_path = PurePosixPath(posixpath.normpath(target))
        if (
            target_path.is_absolute()
            and path != target_path
            and path.is_relative_to(target_path)
        ):
            return True
    return False


def api_state_uses_named_volume(compose: dict[str, Any]) -> bool:
    services = compose.get("services")
    api = services.get("api") if isinstance(services, dict) else None
    if not isinstance(api, dict):
        return False
    environment = api.get("environment")
    if not isinstance(environment, dict):
        return False
    return all(
        path_is_under_named_volume(environment.get(variable), compose)
        for variable in ("WAIFU_API_DB_PATH", "WAIFU_API_IMAGES_DIR")
    )


def service_memory_limit(service: Any) -> Any:
    deploy = service.get("deploy") if isinstance(service, dict) else None
    resources = deploy.get("resources") if isinstance(deploy, dict) else None
    limits = resources.get("limits") if isinstance(resources, dict) else None
    return limits.get("memory") if isinstance(limits, dict) else None


def comfyui_reserves_gpu(compose: dict[str, Any]) -> bool:
    services = compose.get("services")
    comfyui = services.get("comfyui") if isinstance(services, dict) else None
    deploy = comfyui.get("deploy") if isinstance(comfyui, dict) else None
    resources = deploy.get("resources") if isinstance(deploy, dict) else None
    reservations = (
        resources.get("reservations") if isinstance(resources, dict) else None
    )
    devices = reservations.get("devices") if isinstance(reservations, dict) else None
    if not isinstance(devices, list):
        return False
    return any(
        isinstance(device, dict)
        and device.get("driver") == "nvidia"
        and isinstance(device.get("capabilities"), list)
        and "gpu" in device["capabilities"]
        and (
            device.get("count") == "all"
            or (
                isinstance(device.get("count"), int)
                and not isinstance(device.get("count"), bool)
                and device["count"] > 0
            )
        )
        for device in devices
    )


def proxy_locations(config: str) -> dict[str, str]:
    return {
        match.group(1).strip(): match.group(2)
        for match in LOCATION_BLOCK_RE.finditer(config)
        if PASS_DIRECTIVE_RE.search(match.group(2))
    }


def gateway_proxies_only_api_routes(config: str) -> bool:
    if "comfyui" in config.lower() or "8188" in config:
        return False
    allowed_locations = {
        "= /health",
        "= /jobs",
        "/jobs/",
        "= /presets",
        "= /prompt-modules",
        "= /models",
        "/models/",
        "= /status",
        "= /favorites",
        "= /albums",
        "/albums/",
        "= /characters",
        "/characters/",
        "= /tag-groups",
        "/tag-groups/",
        "= /tags/analyze",
    }
    all_directives = list(PASS_DIRECTIVE_RE.finditer(config))
    location_directives: list[tuple[str, list[re.Match[str]]]] = []
    parsed_directives: list[re.Match[str]] = []
    for match in LOCATION_BLOCK_RE.finditer(config):
        header = match.group(1).strip()
        directives = list(PASS_DIRECTIVE_RE.finditer(match.group(2)))
        if directives:
            location_directives.append((header, directives))
            parsed_directives.extend(directives)
    if len(parsed_directives) != len(all_directives):
        return False
    headers = [header for header, _directives in location_directives]
    if len(headers) != len(allowed_locations) or set(headers) != allowed_locations:
        return False

    variables = dict(re.findall(r"\bset\s+\$(\w+)\s+([^;]+);", config))
    for _header, directives in location_directives:
        if len(directives) != 1 or directives[0].group("kind") != "proxy":
            return False
        target = directives[0].group("target")
        for name, value in variables.items():
            target = target.replace("$" + name, value)
        if target != "http://api:8000":
            return False
    return True


def test_only_the_web_gateway_is_published() -> None:
    compose = read_yaml(COMPOSE_PATH)
    bad_sample = copy.deepcopy(compose)
    bad_sample["services"]["api"]["ports"] = ["127.0.0.1:8000:8000"]

    assert not only_web_gateway_is_published(bad_sample), "bad sample was accepted"
    assert only_web_gateway_is_published(compose), (
        "web is not the only published service"
    )


def test_web_gateway_is_published_on_localhost_only() -> None:
    compose = read_yaml(COMPOSE_PATH)
    bad_sample = copy.deepcopy(compose)
    bad_sample["services"]["web"]["ports"] = ["0.0.0.0:8000:8080"]

    assert not web_gateway_ports_are_localhost_only(bad_sample), (
        "bad sample was accepted"
    )
    assert web_gateway_ports_are_localhost_only(compose), (
        "web port is not localhost-only"
    )


def test_api_is_not_published() -> None:
    compose = read_yaml(COMPOSE_PATH)
    bad_sample = copy.deepcopy(compose)
    bad_sample["services"]["api"]["ports"] = ["127.0.0.1:8000:8000"]

    assert not api_is_not_published(bad_sample), "bad sample was accepted"
    assert api_is_not_published(compose), "api publishes a host port"


def test_web_gateway_proxies_api_paths_to_the_api_service() -> None:
    config = NGINX_PATH.read_text()
    bad_sample = config.replace("proxy_pass http://$api;", "proxy_pass http://$api/;")

    assert bad_sample != config
    assert not gateway_proxies_only_api_routes(bad_sample), "bad sample was accepted"
    assert gateway_proxies_only_api_routes(config), (
        "gateway does not preserve /health and /jobs paths to api:8000"
    )


def test_web_gateway_forwards_only_the_allowlisted_api_routes() -> None:
    config = NGINX_PATH.read_text()
    bad_samples = (
        config + "\nlocation = /openapi.json { proxy_pass http://$api; }\n",
        config + "\nlocation ~ ^/openapi { proxy_pass http://$api; }\n",
        config + "\nlocation /grpc { grpc_pass grpc://$api; }\n",
        config + "\nlocation /presets/ { proxy_pass http://$api; }\n",
        config + "\nlocation /prompt-modules/ { proxy_pass http://$api; }\n",
        config.replace("location = /prompt-modules", "location /prompt-modules", 1),
        config.replace("location /jobs/", "location /jobs", 1),
        config.replace("location = /status", "location /status", 1),
        config.replace("location = /models", "location /models", 1),
        config + "\nlocation /favorites/ { proxy_pass http://$api; }\n",
        config.replace("location = /favorites", "location /favorites", 1),
        config.replace("location = /tags/analyze", "location /tags/", 1),
    )

    for bad_sample in bad_samples:
        assert not gateway_proxies_only_api_routes(bad_sample), (
            "bad sample was accepted"
        )
    assert "comfyui" not in config.lower() and "8188" not in config
    assert set(proxy_locations(config)) == {
        "= /health",
        "= /jobs",
        "/jobs/",
        "= /presets",
        "= /prompt-modules",
        "= /models",
        "/models/",
        "= /status",
        "= /favorites",
        "= /albums",
        "/albums/",
        "= /characters",
        "/characters/",
        "= /tag-groups",
        "/tag-groups/",
        "= /tags/analyze",
    }


def nginx_gateway_routes(config: str) -> tuple[set[str], set[str]]:
    """The api paths nginx forwards: those it forwards only exactly, and those it
    also forwards with sub-paths."""
    headers = set(proxy_locations(config))
    exact = {header[2:] for header in headers if header.startswith("= ")}
    prefixes = {header.rstrip("/") for header in headers if header.endswith("/")}
    return exact - prefixes, prefixes


def readme_gateway_routes(readme: str) -> tuple[set[str], set[str]]:
    """The same two lists as the README's sentence on what the gateway forwards."""
    match = re.search(
        r"Its gateway forwards the exact routes(.*?), plus(.*?)\(each exact and sub-paths",
        readme,
        re.DOTALL,
    )
    if match is None:
        return set(), set()
    return (
        set(re.findall(r"`(/[a-z/-]+)`", match.group(1))),
        set(re.findall(r"`(/[a-z/-]+)`", match.group(2))),
    )


def test_readme_lists_the_routes_the_gateway_forwards() -> None:
    config = NGINX_PATH.read_text()
    readme = README_PATH.read_text()
    bad_samples = (
        readme.replace(", `/favorites` and `/tags/analyze`", " and `/favorites`", 1),
        readme.replace("`/tag-groups` and `/models`", "`/models`", 1),
    )

    for bad_sample in bad_samples:
        assert bad_sample != readme
        assert readme_gateway_routes(bad_sample) != nginx_gateway_routes(config), (
            "bad sample was accepted"
        )
    assert readme_gateway_routes(readme) == nginx_gateway_routes(config)


def test_models_gateway_forwards_guard_headers_in_both_locations() -> None:
    config = NGINX_PATH.read_text()
    locations = proxy_locations(config)
    expected_directives = (
        "proxy_set_header Host $http_host;",
        "proxy_set_header Origin $http_origin;",
        "proxy_set_header X-Admin-Token $http_x_admin_token;",
    )
    bad_missing_host = config.replace(
        "    location = /models {\n"
        "        proxy_pass http://$api;\n"
        "        proxy_set_header Host $http_host;\n",
        "    location = /models {\n        proxy_pass http://$api;\n",
        1,
    )
    bad_missing_token = config.replace(
        "        proxy_set_header X-Admin-Token $http_x_admin_token;\n", "", 1
    )
    bad_cleared_fetch_site = config.replace(
        "        proxy_set_header Origin $http_origin;\n",
        "        proxy_set_header Origin $http_origin;\n"
        '        proxy_set_header Sec-Fetch-Site "";\n',
        1,
    )

    def has_required_headers(value: str) -> bool:
        blocks = proxy_locations(value)
        return (
            all(
                location in blocks
                and all(
                    directive in blocks[location] for directive in expected_directives
                )
                for location in ("= /models", "/models/")
            )
            and re.search(r"proxy_set_header\s+Sec-Fetch-Site\b", value, re.IGNORECASE)
            is None
        )

    assert set(locations) >= {"= /models", "/models/"}
    assert not has_required_headers(bad_missing_host), "missing Host was accepted"
    assert not has_required_headers(bad_missing_token), "missing token was accepted"
    assert not has_required_headers(bad_cleared_fetch_site), (
        "cleared Sec-Fetch-Site was accepted"
    )
    assert has_required_headers(config)


def test_every_api_proxy_location_forwards_browser_host() -> None:
    locations = proxy_locations(NGINX_PATH.read_text())
    assert locations
    for location, body in locations.items():
        assert "proxy_set_header Host $http_host;" in body, (
            f"{location} does not forward the browser Host"
        )


def test_make_dev_allows_native_vite_origins() -> None:
    makefile = MAKEFILE_PATH.read_text()
    assert "\ndev:\n" in makefile
    dev_target = makefile.split("\ndev:\n", maxsplit=1)[1].split(
        "\ndoctor:\n", maxsplit=1
    )[0]

    assert (
        "WAIFU_ADMIN_ALLOWED_HOSTS=127.0.0.1:8000,localhost:8000,"
        "localhost:5173,127.0.0.1:5173"
    ) in dev_target


def test_nondefault_gateway_hosts_are_documented() -> None:
    for path in (README_PATH, ENV_EXAMPLE_PATH):
        content = path.read_text().lower()
        assert "waifu_admin_allowed_hosts" in content
        assert "another port" in content
        assert "lan address" in content
        assert "403" in content


def test_readme_says_a_tls_proxy_in_front_is_refused_on_writes() -> None:
    lan_paragraph = next(
        paragraph
        for paragraph in README_PATH.read_text().split("\n\n")
        if "WAIFU_ADMIN_ALLOWED_HOSTS" in paragraph and "LAN address" in paragraph
    )
    text = " ".join(lan_paragraph.split())

    assert "plain http on a trusted network" in text
    assert "TLS-terminating proxy" in text
    assert "gets 403 on every write" in text


def test_api_has_model_helper_environment() -> None:
    compose = read_yaml(COMPOSE_PATH)
    environment = compose["services"]["api"]["environment"]
    expected = {
        "WAIFU_ADMIN_TOKEN": "${WAIFU_ADMIN_TOKEN:-}",
        "WAIFU_ADMIN_ALLOWED_HOSTS": "${WAIFU_ADMIN_ALLOWED_HOSTS:-}",
        "WAIFU_MODELS_HELPER_URL": "http://models-helper:8001",
    }
    assert {key: environment.get(key) for key in expected} == expected
    env_example = (ROOT / ".env.example").read_text()
    assert "WAIFU_ADMIN_ALLOWED_HOSTS=127.0.0.1:8000,localhost:8000" in env_example


def test_api_mounts_the_deploy_config_read_only() -> None:
    compose = read_yaml(COMPOSE_PATH)
    api = compose["services"]["api"]
    expected_mount = (
        "${WAIFU_DEPLOY_CONFIG:-./presets/deploy.yaml}:/app/presets/deploy.yaml:ro"
    )

    assert expected_mount in api["volumes"]
    assert api["environment"]["WAIFU_PRESETS_DIR"] == "/app/presets"
    assert api["environment"]["WAIFU_MODELS_LOCK"] == "/app/models.lock.yaml"
    assert api["environment"]["WAIFU_LOCAL_DIR"] == "/app/local"
    assert api["environment"]["WAIFU_DEPLOY_CONFIG"] == (
        "${WAIFU_DEPLOY_CONFIG:+/app/presets/deploy.yaml}"
    )
    assert "${WAIFU_LOCAL_DIR:-./local}:/app/local:ro" in api["volumes"]


def test_web_gateway_does_not_restrict_job_methods() -> None:
    config = NGINX_PATH.read_text()
    proxy_method_bad_sample = config.replace(
        "    location /jobs/ {\n",
        "    location /jobs/ {\n        proxy_method GET;\n",
        1,
    )
    server_method_filter_bad_sample = config.replace(
        "    proxy_read_timeout 180s;\n",
        "    proxy_read_timeout 180s;\n"
        "    if ($request_method = DELETE) { return 405; }\n",
        1,
    )

    for bad_sample in (proxy_method_bad_sample, server_method_filter_bad_sample):
        assert bad_sample != config
        assert not jobs_location_has_no_method_filter(bad_sample), (
            "bad sample was accepted"
        )
    assert jobs_location_has_no_method_filter(config), (
        "the /jobs/ location restricts HTTP methods"
    )


def jobs_location_has_no_method_filter(config: str) -> bool:
    jobs_locations = [
        match
        for match in LOCATION_BLOCK_RE.finditer(config)
        if match.group(1).strip() == "/jobs/"
    ]
    if len(jobs_locations) != 1:
        return False
    location = jobs_locations[0].group(2)
    has_location_filter = re.search(
        r"\blimit_except\b|\bproxy_method\b|\$request_method\b",
        location,
        flags=re.IGNORECASE,
    )
    has_server_method_filter = re.search(
        r"\bif\s*\(\s*\$request_method\b",
        config,
        flags=re.IGNORECASE,
    )
    return has_location_filter is None and has_server_method_filter is None


def test_web_gateway_body_limit_is_at_least_1m() -> None:
    config = NGINX_PATH.read_text()
    multiplier = {"": 1, "k": 1024, "m": 1024**2, "g": 1024**3, "t": 1024**4}

    def limits_in(text: str) -> list[int]:
        directives = re.findall(
            r"\bclient_max_body_size\s+([0-9]+)\s*([kmgt]?)\s*;",
            text,
            flags=re.IGNORECASE,
        )
        return [int(value) * multiplier[unit.lower()] for value, unit in directives]

    locations = {
        match.group(1).strip(): (match.start(), match.end(), match.group(2))
        for match in LOCATION_BLOCK_RE.finditer(config)
    }
    server_config = config
    for start, end, _ in sorted(locations.values(), reverse=True):
        server_config = server_config[:start] + server_config[end:]
    defaults = limits_in(server_config)
    assert len(defaults) == 1 and defaults[0] >= 1024**2, (
        "expected a default of at least 1m"
    )

    route_limits = {
        location: limits_in(body) for location, (_, _, body) in locations.items()
    }
    assert route_limits.get("= /jobs") == [16 * 1024**2]
    assert route_limits.get("= /tags/analyze") == [16 * 1024**2]
    larger_locations = [
        location
        for location, values in route_limits.items()
        if any(value > defaults[0] for value in values)
    ]
    assert sorted(larger_locations) == ["= /jobs", "= /tags/analyze"]


def test_comfyui_publishes_no_port_by_default() -> None:
    compose = read_yaml(COMPOSE_PATH)
    bad_sample = copy.deepcopy(compose)
    bad_sample["services"]["comfyui"]["ports"] = ["8188:8188"]

    assert not comfyui_has_no_published_ports(bad_sample), "bad sample was accepted"
    assert comfyui_has_no_published_ports(compose), "compose.yaml publishes ComfyUI"


def test_compose_project_name_is_pinned() -> None:
    compose = read_yaml(COMPOSE_PATH)
    assert compose.get("name") == "waifu-studio"


def test_dev_override_publishes_comfyui_on_localhost_only() -> None:
    override = read_yaml(DEV_COMPOSE_PATH)
    bad_sample = copy.deepcopy(override)
    bad_sample["services"]["comfyui"]["ports"] = ["8188:8188"]

    assert not dev_ports_are_localhost_only(bad_sample), "bad sample was accepted"
    assert dev_ports_are_localhost_only(override), "dev port is not localhost-only"


def test_api_reaches_comfyui_by_service_name() -> None:
    compose = read_yaml(COMPOSE_PATH)
    bad_sample = copy.deepcopy(compose)
    bad_sample["services"]["api"]["environment"]["COMFYUI_URL"] = (
        "http://localhost:8188"
    )

    assert not api_reaches_comfyui_by_service_name(bad_sample), (
        "bad sample was accepted"
    )
    assert api_reaches_comfyui_by_service_name(compose)


def test_api_state_lives_on_a_named_volume() -> None:
    compose = read_yaml(COMPOSE_PATH)
    bad_sample = copy.deepcopy(compose)
    bad_sample["services"]["api"]["environment"]["WAIFU_API_DB_PATH"] = (
        "/data/../outside/api.sqlite"
    )
    traversal_within_mount = copy.deepcopy(compose)
    traversal_within_mount["services"]["api"]["environment"]["WAIFU_API_DB_PATH"] = (
        "/data/../data/api.sqlite"
    )

    assert not api_state_uses_named_volume(bad_sample), "bad sample was accepted"
    assert not api_state_uses_named_volume(traversal_within_mount), (
        "path containing '..' was accepted"
    )
    assert api_state_uses_named_volume(compose)


def test_comfyui_has_memory_limit() -> None:
    compose = read_yaml(COMPOSE_PATH)
    expected_limit = "${WAIFU_COMFYUI_MEM_LIMIT:-10g}"
    assert service_memory_limit(compose["services"]["comfyui"]) == expected_limit, (
        "ComfyUI memory limit must use WAIFU_COMFYUI_MEM_LIMIT with a 10g default"
    )
    for name in ("api", "web"):
        assert service_memory_limit(compose["services"][name]) is None, (
            f"{name} must not have a memory limit"
        )


def test_comfyui_reserves_the_gpu() -> None:
    compose = read_yaml(COMPOSE_PATH)
    bad_sample = {
        "services": {
            "comfyui": {
                "deploy": {
                    "resources": {
                        "reservations": {
                            "devices": [
                                {
                                    "driver": "nvidia",
                                    "capabilities": ["compute"],
                                }
                            ]
                        }
                    }
                }
            }
        }
    }
    bad_count_sample = copy.deepcopy(compose)
    bad_count_sample["services"]["comfyui"]["deploy"]["resources"]["reservations"][
        "devices"
    ][0]["count"] = 0

    assert not comfyui_reserves_gpu(bad_sample), "bad sample was accepted"
    assert not comfyui_reserves_gpu(bad_count_sample), "zero GPU count was accepted"
    assert comfyui_reserves_gpu(compose), "ComfyUI does not reserve the NVIDIA GPU"


def test_compose_config_is_valid() -> None:
    docker = shutil.which("docker")
    if docker is None:
        pytest.skip("docker is not installed")

    bad_sample = "services: []\n"
    assert yaml.safe_load(bad_sample) == {"services": []}
    bad_result = subprocess.run(
        [docker, "compose", "-f", "-", "config", "-q"],
        cwd=ROOT,
        input=bad_sample,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert bad_result.returncode != 0, "docker compose accepted the bad sample"

    assert isinstance(read_yaml(COMPOSE_PATH), dict)
    assert isinstance(read_yaml(DEV_COMPOSE_PATH), dict)
    base_result = subprocess.run(
        [docker, "compose", "-f", "compose.yaml", "config", "-q"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert base_result.returncode == 0, base_result.stderr
    dev_result = subprocess.run(
        [
            docker,
            "compose",
            "-f",
            "compose.yaml",
            "-f",
            "compose.dev.yaml",
            "config",
            "-q",
        ],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert dev_result.returncode == 0, dev_result.stderr


def compose_images_use_registry_variables(compose: dict[str, Any]) -> bool:
    services = compose.get("services")
    if not isinstance(services, dict) or not services:
        return False
    for name, service in services.items():
        if not isinstance(service, dict):
            return False
        image = service.get("image")
        expected = (
            chr(36)
            + "{WAIFU_IMAGE_PREFIX:-waifu-studio}/"
            + name
            + ":"
            + chr(36)
            + "{WAIFU_TAG:-dev}"
        )
        if image != expected:
            return False
    return True


def test_compose_images_come_from_the_registry_variables() -> None:
    compose = read_yaml(COMPOSE_PATH)
    bad_sample = copy.deepcopy(compose)
    bad_sample["services"]["api"]["image"] = "waifu-studio/api:latest"

    assert not compose_images_use_registry_variables(bad_sample), (
        "bad sample was accepted"
    )
    assert compose_images_use_registry_variables(compose)


def albums_locations_have_no_method_filter(config: str) -> bool:
    # Reuse the job route check for both album locations, including server filters.
    without_jobs = config.replace("location /jobs/", "location /ignored/")
    return all(
        jobs_location_has_no_method_filter(
            without_jobs.replace(f"location {location}", "location /jobs/")
        )
        for location in ("= /albums", "/albums/")
    )


def test_web_gateway_does_not_restrict_album_methods() -> None:
    config = NGINX_PATH.read_text()
    assert albums_locations_have_no_method_filter(config)
    for location in ("= /albums", "/albums/"):
        for directive in (
            "limit_except GET { deny all; }",
            "proxy_method GET;",
            "if ($request_method = PUT) { return 405; }",
            "if ($request_method = PATCH) { return 405; }",
            "if ($request_method = DELETE) { return 405; }",
        ):
            bad = config.replace(
                f"location {location} {{", f"location {location} {{ {directive}"
            )
            assert bad != config
            assert not albums_locations_have_no_method_filter(bad)


def characters_locations_have_no_method_filter(config: str) -> bool:
    without_jobs = config.replace("location /jobs/", "location /ignored/")
    return all(
        jobs_location_has_no_method_filter(
            without_jobs.replace(f"location {location}", "location /jobs/")
        )
        for location in ("= /characters", "/characters/")
    )


def test_web_gateway_does_not_restrict_character_methods() -> None:
    config = NGINX_PATH.read_text()
    assert characters_locations_have_no_method_filter(config)
    for location in ("= /characters", "/characters/"):
        for directive in (
            "limit_except GET { deny all; }",
            "proxy_method GET;",
            "if ($request_method = POST) { return 405; }",
            "if ($request_method = PATCH) { return 405; }",
            "if ($request_method = DELETE) { return 405; }",
        ):
            bad = config.replace(
                f"location {location} {{", f"location {location} {{ {directive}"
            )
            assert bad != config
            assert not characters_locations_have_no_method_filter(bad)


def tag_groups_locations_have_no_method_filter(config: str) -> bool:
    without_jobs = config.replace("location /jobs/", "location /ignored/")
    return all(
        jobs_location_has_no_method_filter(
            without_jobs.replace(f"location {location}", "location /jobs/")
        )
        for location in ("= /tag-groups", "/tag-groups/")
    )


def test_web_gateway_does_not_restrict_tag_group_methods() -> None:
    config = NGINX_PATH.read_text()
    assert tag_groups_locations_have_no_method_filter(config)
    for location in ("= /tag-groups", "/tag-groups/"):
        for directive in (
            "limit_except GET { deny all; }",
            "proxy_method GET;",
            "if ($request_method = POST) { return 405; }",
            "if ($request_method = PATCH) { return 405; }",
            "if ($request_method = DELETE) { return 405; }",
        ):
            bad = config.replace(
                f"location {location} {{", f"location {location} {{ {directive}"
            )
            assert bad != config
            assert not tag_groups_locations_have_no_method_filter(bad)


def test_deployments_mount_the_host_models_folder_read_only_for_comfyui() -> None:
    compose = read_yaml(COMPOSE_PATH)
    stack = read_yaml(ROOT / "stack.yaml")
    assert set(compose["volumes"]) == {"api-data"}
    assert set(stack["volumes"]) == {"api-data"}
    assert compose["services"]["comfyui"]["volumes"] == [
        "${WAIFU_MODELS_DIR:-./models}:/opt/comfyui/models:ro",
        "${WAIFU_MODELS_DIR:-./models}/impact-subpack:/opt/comfyui/user/default/ComfyUI-Impact-Subpack:ro",
    ]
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
    api_mounts = compose["services"]["api"]["volumes"]
    assert all("comfyui" not in mount for mount in api_mounts)


def models_helper_compose_is_internal(compose: dict[str, Any]) -> bool:
    services = compose.get("services")
    if not isinstance(services, dict):
        return False
    helper = services.get("models-helper")
    api = services.get("api")
    if not isinstance(helper, dict) or not isinstance(api, dict):
        return False
    dollar = chr(36)
    expected_environment = {
        "WAIFU_MODELS_DIR": "/models",
        "WAIFU_MODELS_LOCK": "/app/models.lock.yaml",
        "WAIFU_LOCAL_DIR": "/app/local",
        "WAIFU_MODELS_DOWNLOAD_TOKEN": dollar + "{WAIFU_MODELS_DOWNLOAD_TOKEN:-}",
        "WAIFU_ADMIN_TOKEN": dollar + "{WAIFU_ADMIN_TOKEN:-}",
        "WAIFU_HELPER_IDLE_MINUTES": dollar + "{WAIFU_HELPER_IDLE_MINUTES:-30}",
    }
    expected_memory = dollar + "{WAIFU_HELPER_MEM_LIMIT:-1g}"
    expected_image = (
        dollar
        + "{WAIFU_IMAGE_PREFIX:-waifu-studio}/models-helper:"
        + dollar
        + "{WAIFU_TAG:-dev}"
    )
    memory_limit = service_memory_limit(helper)
    return (
        helper.get("image") == expected_image
        and helper.get("build") == {"context": ".", "dockerfile": "apps/api/Dockerfile"}
        and helper.get("profiles") == ["models"]
        and helper.get("restart") == "no"
        and helper.get("stop_grace_period") == "30s"
        and helper.get("command")
        == ["/app/.venv/bin/python", "-m", "waifu_api.models_helper"]
        and helper.get("user") == "${WAIFU_UID:-1000}:${WAIFU_GID:-1000}"
        and helper.get("read_only") is True
        and helper.get("tmpfs") == ["/tmp"]
        and helper.get("cap_drop") == ["ALL"]
        and "cap_add" not in helper
        and helper.get("security_opt") == ["no-new-privileges:true"]
        and memory_limit == expected_memory
        and helper.get("volumes")
        == [
            "${WAIFU_MODELS_DIR:-./models}:/models",
            "${WAIFU_LOCAL_DIR:-./local}:/app/local:ro",
        ]
        and helper.get("environment") == expected_environment
        and "ports" not in helper
        and "models-helper" not in api.get("depends_on", [])
    )


def test_models_helper_compose_profile_and_internal_boundary() -> None:
    compose = read_yaml(COMPOSE_PATH)
    bad_port = copy.deepcopy(compose)
    bad_port["services"]["models-helper"]["ports"] = ["8001:8001"]
    bad_dependency = copy.deepcopy(compose)
    bad_dependency["services"]["api"]["depends_on"].append("models-helper")
    bad_profile = copy.deepcopy(compose)
    bad_profile["services"]["models-helper"]["profiles"] = ["default"]
    bad_restart = copy.deepcopy(compose)
    bad_restart["services"]["models-helper"]["restart"] = "always"
    bad_stop_grace = copy.deepcopy(compose)
    bad_stop_grace["services"]["models-helper"]["stop_grace_period"] = "10s"
    bad_image = copy.deepcopy(compose)
    bad_image["services"]["models-helper"]["image"] = "example/models-helper:latest"
    bad_build = copy.deepcopy(compose)
    bad_build["services"]["models-helper"]["build"]["dockerfile"] = "other/Dockerfile"
    bad_environment = copy.deepcopy(compose)
    bad_environment["services"]["models-helper"]["environment"]["WAIFU_ADMIN_TOKEN"] = (
        "wrong"
    )
    bad_user = copy.deepcopy(compose)
    bad_user["services"]["models-helper"]["user"] = "10001:10001"
    bad_read_only = copy.deepcopy(compose)
    bad_read_only["services"]["models-helper"]["read_only"] = False
    bad_tmpfs = copy.deepcopy(compose)
    bad_tmpfs["services"]["models-helper"]["tmpfs"] = ["/var/tmp"]
    bad_security = copy.deepcopy(compose)
    bad_security["services"]["models-helper"]["security_opt"] = []
    bad_memory = copy.deepcopy(compose)
    bad_memory["services"]["models-helper"]["deploy"]["resources"]["limits"][
        "memory"
    ] = "2g"
    bad_command = copy.deepcopy(compose)
    bad_command["services"]["models-helper"]["command"] = ["uv", "run", "python"]

    assert not models_helper_compose_is_internal(bad_port), (
        "published port was accepted"
    )
    assert not models_helper_compose_is_internal(bad_dependency), (
        "api dependency was accepted"
    )
    assert not models_helper_compose_is_internal(bad_profile), (
        "wrong profile was accepted"
    )
    assert not models_helper_compose_is_internal(bad_restart), (
        "restart mutation was accepted"
    )
    assert not models_helper_compose_is_internal(bad_stop_grace), (
        "stop grace period mutation was accepted"
    )
    assert not models_helper_compose_is_internal(bad_image), (
        "image mutation was accepted"
    )
    assert not models_helper_compose_is_internal(bad_build), (
        "build mutation was accepted"
    )
    assert not models_helper_compose_is_internal(bad_environment), (
        "environment mutation was accepted"
    )
    assert not models_helper_compose_is_internal(bad_user), (
        "wrong host user was accepted"
    )
    assert not models_helper_compose_is_internal(bad_read_only), (
        "writable root filesystem was accepted"
    )
    assert not models_helper_compose_is_internal(bad_tmpfs), "wrong tmpfs was accepted"
    assert not models_helper_compose_is_internal(bad_security), (
        "missing security option was accepted"
    )
    assert not models_helper_compose_is_internal(bad_memory), (
        "wrong memory limit was accepted"
    )
    assert not models_helper_compose_is_internal(bad_command), (
        "wrong command was accepted"
    )
    assert models_helper_compose_is_internal(compose)


def test_models_helper_compose_mount_and_capability_mutations_are_rejected() -> None:
    compose = read_yaml(COMPOSE_PATH)
    bad_read_only = copy.deepcopy(compose)
    bad_read_only["services"]["models-helper"]["volumes"] = [
        "${WAIFU_MODELS_DIR:-./models}:/models:ro",
        "${WAIFU_LOCAL_DIR:-./local}:/app/local:ro",
    ]
    bad_second_volume = copy.deepcopy(compose)
    bad_second_volume["services"]["models-helper"]["volumes"].append("api-data:/data")
    bad_user_layer_mount = copy.deepcopy(compose)
    bad_user_layer_mount["services"]["models-helper"]["volumes"][1] = (
        "${WAIFU_LOCAL_DIR:-./local}:/app/local"
    )
    bad_cap_drop = copy.deepcopy(compose)
    bad_cap_drop["services"]["models-helper"].pop("cap_drop", None)
    bad_cap_add = copy.deepcopy(compose)
    bad_cap_add["services"]["models-helper"]["cap_add"] = ["DAC_OVERRIDE"]
    bad_read_only_root = copy.deepcopy(compose)
    bad_read_only_root["services"]["models-helper"]["read_only"] = False

    assert not models_helper_compose_is_internal(bad_read_only), (
        "read-only model mount was accepted"
    )
    assert not models_helper_compose_is_internal(bad_second_volume), (
        "second volume was accepted"
    )
    assert not models_helper_compose_is_internal(bad_user_layer_mount), (
        "writable user-layer mount was accepted"
    )
    assert not models_helper_compose_is_internal(bad_cap_drop), (
        "missing cap_drop was accepted"
    )
    assert not models_helper_compose_is_internal(bad_cap_add), (
        "extra capability was accepted"
    )
    assert not models_helper_compose_is_internal(bad_read_only_root), (
        "read-only mutation was accepted"
    )
    assert set(compose["volumes"]) == {"api-data"}
    assert models_helper_compose_is_internal(compose)


def test_make_up_prepares_host_model_directories_and_exports_host_ids(
    tmp_path: Path,
) -> None:
    makefile = MAKEFILE_PATH.read_text()
    assert "export WAIFU_UID ?= $(shell id -u)" in makefile
    assert "export WAIFU_GID ?= $(shell id -g)" in makefile
    recipe = makefile.split("up:\n", maxsplit=1)[1].split("\n\ndown:", maxsplit=1)[0]
    mkdir_line = recipe.splitlines()[0]
    assert mkdir_line.startswith("\tmkdir -p ")

    # The folders follow WAIFU_MODELS_DIR, so Docker never creates them as root.
    shell_line = mkdir_line.removeprefix("\t").replace("$$", "$")
    custom = tmp_path / "custom-models"
    subprocess.run(
        ["sh", "-c", shell_line],
        cwd=tmp_path,
        env={**os.environ, "WAIFU_MODELS_DIR": str(custom)},
        stdin=subprocess.DEVNULL,
        check=True,
        timeout=15,
    )
    assert (custom / "checkpoints").is_dir()
    assert (custom / "loras").is_dir()
    assert (custom / "taggers").is_dir()
    assert (custom / "ultralytics" / "bbox").is_dir()
    assert (custom / "ultralytics" / "segm").is_dir()
    environment = {k: v for k, v in os.environ.items() if k != "WAIFU_MODELS_DIR"}
    subprocess.run(
        ["sh", "-c", shell_line],
        cwd=tmp_path,
        env=environment,
        stdin=subprocess.DEVNULL,
        check=True,
        timeout=15,
    )
    assert (tmp_path / "models" / "checkpoints").is_dir()
    assert (tmp_path / "models" / "loras").is_dir()
    assert (tmp_path / "models" / "taggers").is_dir()

    wrong_uid = makefile.replace("id -u", "id -g", 1)
    assert "export WAIFU_UID ?= $(shell id -u)" not in wrong_uid


def test_compose_config_without_models_profile_omits_the_helper() -> None:
    docker = shutil.which("docker")
    if docker is None:
        pytest.skip("docker is not installed")
    environment = os.environ.copy()
    environment.pop("COMPOSE_PROFILES", None)
    result = subprocess.run(
        [docker, "compose", "-f", "compose.yaml", "config", "--services"],
        cwd=ROOT,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
        env=environment,
    )
    assert result.returncode == 0, result.stderr
    assert "models-helper" not in result.stdout.splitlines()


def api_reads_the_models_folder_read_only(compose: dict[str, Any]) -> bool:
    api = compose["services"]["api"]
    volumes = api.get("volumes", [])
    models_mounts = [
        volume
        for volume in volumes
        if re.sub(r"\$\{[^}]*\}", "source", volume).split(":")[1:2] == ["/models"]
    ]
    # Apart from its own state, every api mount is read-only.
    writable = [
        volume
        for volume in volumes
        if not volume.endswith(":ro") and volume != "api-data:/data"
    ]
    return (
        api.get("environment", {}).get("WAIFU_MODELS_DIR") == "/models"
        and models_mounts == ["${WAIFU_MODELS_DIR:-./models}:/models:ro"]
        and writable == []
    )


def test_api_reads_the_models_folder_read_only_for_the_tagger() -> None:
    compose = read_yaml(COMPOSE_PATH)
    writable = copy.deepcopy(compose)
    writable["services"]["api"]["volumes"] = [
        volume.replace("/models:ro", "/models")
        for volume in writable["services"]["api"]["volumes"]
    ]
    unmounted = copy.deepcopy(compose)
    unmounted["services"]["api"]["volumes"] = [
        volume
        for volume in unmounted["services"]["api"]["volumes"]
        if "/models" not in volume
    ]
    elsewhere = copy.deepcopy(compose)
    elsewhere["services"]["api"]["environment"]["WAIFU_MODELS_DIR"] = "/data/models"
    writable_layer = copy.deepcopy(compose)
    writable_layer["services"]["api"]["volumes"][1] = (
        "${WAIFU_LOCAL_DIR:-./local}:/app/local"
    )

    for bad_sample in (writable, unmounted, elsewhere, writable_layer):
        assert not api_reads_the_models_folder_read_only(bad_sample), (
            "bad sample was accepted"
        )
    assert api_reads_the_models_folder_read_only(compose)
    stack = read_yaml(ROOT / "stack.yaml")
    assert stack["services"]["api"]["environment"]["WAIFU_MODELS_DIR"] == "/models"


def tag_analysis_connections(config: str) -> int | None:
    """The connection limit on the analyze location, if its zone is declared at the top."""
    location = proxy_locations(config).get("= /tags/analyze", "")
    limit = re.search(r"\blimit_conn\s+(\w+)\s+(\d+)\s*;", location)
    status = re.search(r"\blimit_conn_status\s+429\s*;", location)
    if limit is None or status is None:
        return None
    outside_server = config.split("server {", 1)[0]
    zone = re.search(
        rf"^limit_conn_zone\s+\$\w+\s+zone={limit.group(1)}:\d+[km]\s*;",
        outside_server,
        re.MULTILINE,
    )
    return int(limit.group(2)) if zone is not None else None


def test_the_gateway_limits_concurrent_tag_analyses() -> None:
    config = NGINX_PATH.read_text()
    bad_samples = (
        re.sub(r"\n\s*limit_conn tag_analysis 2;", "", config),
        re.sub(r"\n\s*limit_conn_status 429;", "", config),
        re.sub(r"^limit_conn_zone[^\n]*\n", "", config, flags=re.MULTILINE),
    )
    for bad_sample in bad_samples:
        assert bad_sample != config
        assert tag_analysis_connections(bad_sample) is None, "bad sample was accepted"
    assert tag_analysis_connections(config) == 2


def tag_analysis_busy_body(config: str) -> dict[str, object] | None:
    """The JSON the gateway answers when it refuses an analyze connection itself."""
    locations = {
        match.group(1).strip(): match.group(2)
        for match in LOCATION_BLOCK_RE.finditer(config)
    }
    analyze = locations.get("= /tags/analyze", "")
    page = re.search(r"\berror_page\s+429\s+(@\w+)\s*;", analyze)
    if page is None:
        return None
    # The JSON holds braces, so the named location is read up to its closing line.
    named_block = re.search(
        rf"location\s+{re.escape(page.group(1))}\s*\{{\n(.*?)\n\s*\}}\n",
        config,
        re.DOTALL,
    )
    named = named_block.group(1) if named_block is not None else ""
    if re.search(r"\bdefault_type\s+application/json\s*;", named) is None:
        return None
    answer = re.search(r"\breturn\s+429\s+'([^']*)'\s*;", named)
    return json.loads(answer.group(1)) if answer is not None else None


def test_the_gateway_answers_its_own_busy_refusal_as_the_api_does() -> None:
    config = NGINX_PATH.read_text()
    bad_samples = (
        re.sub(r"\n\s*error_page 429 @tagger_busy;", "", config),
        config.replace("default_type application/json;", "default_type text/html;"),
        config.replace("return 429 '", "return 503 '"),
    )
    for bad_sample in bad_samples:
        assert bad_sample != config
        assert tag_analysis_busy_body(bad_sample) is None, "bad sample was accepted"
    assert tag_analysis_busy_body(config) == {
        "detail": "another image is being analyzed",
        "code": "tagger_busy",
    }


def test_make_up_writes_the_detector_whitelist_comfyui_mounts(tmp_path: Path) -> None:
    makefile = MAKEFILE_PATH.read_text()
    recipe = makefile.split("up:\n", maxsplit=1)[1].split("\n\ndown:", maxsplit=1)[0]
    lines = [line.removeprefix("\t") for line in recipe.splitlines()]
    # No host tool beyond Docker: the helper image, which make up has just built, writes the list.
    assert not any(re.search(r"(^|\s)uv(\s|$)", line) for line in lines)
    whitelist_line = next(line for line in lines if "detector_whitelist" in line)
    prefix = "docker compose --profile models run --rm --no-deps models-helper "
    assert whitelist_line.startswith(prefix)
    order = [
        "docker compose --profile models build models-helper",
        whitelist_line,
        "docker compose up -d --build",
    ]
    assert [lines.index(line) for line in order] == sorted(
        lines.index(line) for line in order
    )

    compose = read_yaml(COMPOSE_PATH)
    helper = compose["services"]["models-helper"]
    assert "${WAIFU_MODELS_DIR:-./models}:/models" in helper["volumes"]
    mount = next(
        volume
        for volume in compose["services"]["comfyui"]["volumes"]
        if "ComfyUI-Impact-Subpack" in volume
    )
    source, target, mode = mount.rsplit(":", 2)
    assert (target, mode) == ("/opt/comfyui/user/default/ComfyUI-Impact-Subpack", "ro")
    command = shlex.split(whitelist_line.removeprefix(prefix))
    assert command[:3] == [
        "/app/.venv/bin/python",
        "-m",
        "waifu_api.detector_whitelist",
    ]
    # The helper's /models is the host folder whose impact-subpack ComfyUI mounts.
    assert source == "${WAIFU_MODELS_DIR:-./models}/" + command[3].removeprefix(
        "/models/"
    )

    # The command, run with the helper's environment and its mounts mapped to temporary folders,
    # writes the list from the merged lock, without the file it holds no row for.
    models = tmp_path / "models"
    (models / "ultralytics" / "bbox").mkdir(parents=True)
    (models / "ultralytics" / "bbox" / "unregistered.pt").write_bytes(b"x")
    local = tmp_path / "local"
    local.mkdir()
    digest = "a" * 64
    (local / "models.lock.yaml").write_text(
        "models:\n"
        "  - filename: registered.pt\n    kind: detector\n    detector_type: bbox\n"
        f"    size: 1\n    sha256: {digest}\n    source_url: https://e.test/d\n"
        "    license: test\n    min_vram: 512\n    tested_on: []\n    required_by: []\n"
    )
    repository_lock = tmp_path / "repository-lock.yaml"
    repository_lock.write_text("models: []\n")
    paths = {
        "/models": str(models),
        "/app/local": str(local),
        "/app/models.lock.yaml": str(repository_lock),
    }
    environment = {
        name: paths.get(str(value), str(value))
        for name, value in helper["environment"].items()
        if name in {"WAIFU_LOCAL_DIR", "WAIFU_MODELS_LOCK"}
    }
    assert set(environment) == {"WAIFU_LOCAL_DIR", "WAIFU_MODELS_LOCK"}
    result = subprocess.run(
        [
            sys.executable,
            *command[1:3],
            str(models / command[3].removeprefix("/models/")),
        ],
        cwd=ROOT,
        env={**os.environ, **environment},
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    written = (models / "impact-subpack" / "model-whitelist.txt").read_text()
    names = [line for line in written.splitlines() if line and not line.startswith("#")]
    assert names == ["registered.pt"]


SECURITY_HEADERS = {
    "X-Frame-Options": "DENY",
    "Content-Security-Policy": "\"frame-ancestors 'none'\"",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
}
ADD_HEADER_RE = re.compile(
    r"\badd_header\s+([\w-]+)\s+(\"[^\"]*\"|[^\s;]+)(\s+always)?\s*;"
)


def server_level_config(config: str) -> str:
    for match in sorted(
        LOCATION_BLOCK_RE.finditer(config), key=lambda m: m.start(), reverse=True
    ):
        config = config[: match.start()] + config[match.end() :]
    return config


def sends_security_headers_everywhere(config: str) -> bool:
    """Server-level headers reach a location only if it has no add_header of its own."""

    def complete(text: str) -> bool:
        found = {
            name: (value, bool(always))
            for name, value, always in ADD_HEADER_RE.findall(text)
        }
        return all(
            found.get(name) == (value, True) for name, value in SECURITY_HEADERS.items()
        )

    if not complete(server_level_config(config)):
        return False
    return all(
        complete(match.group(2))
        for match in LOCATION_BLOCK_RE.finditer(config)
        if ADD_HEADER_RE.search(match.group(2))
    )


def test_the_gateway_sends_security_headers_on_every_response() -> None:
    config = NGINX_PATH.read_text()
    assets = re.search(r"location /assets/ \{[^{}]*\}", config)
    assert assets is not None
    dropped_in_assets = config.replace(
        assets.group(0),
        assets.group(0).replace(
            "        add_header Referrer-Policy no-referrer always;\n", ""
        ),
    )
    dropped_in_server = config.replace(
        "    add_header X-Frame-Options DENY always;\n", "", 1
    )
    without_always = config.replace(
        "    add_header X-Content-Type-Options nosniff always;\n",
        "    add_header X-Content-Type-Options nosniff;\n",
        1,
    )
    new_location_header = config.replace(
        "    location = /health {\n",
        "    location = /health {\n        add_header X-Extra yes;\n",
        1,
    )

    assert dropped_in_assets != config and dropped_in_server != config
    assert without_always != config and new_location_header != config
    for mutated in (
        dropped_in_assets,
        dropped_in_server,
        without_always,
        new_location_header,
    ):
        assert not sends_security_headers_everywhere(mutated)
    assert sends_security_headers_everywhere(config)
    assert "Content-Security-Policy \"frame-ancestors 'none'\"" in config
    assert len(re.findall(r"Content-Security-Policy", config)) == len(
        re.findall(r"X-Frame-Options", config)
    ), "the policy carries only frame-ancestors, wherever the frame header is sent"


def test_the_gateway_compresses_text_responses() -> None:
    server = server_level_config(NGINX_PATH.read_text())

    assert re.search(r"^\s*gzip\s+on\s*;", server, re.MULTILINE)
    assert re.search(r"^\s*gzip_proxied\s+any\s*;", server, re.MULTILINE), (
        "the api's JSON comes through the proxy"
    )
    types = re.search(r"^\s*gzip_types\s+([^;]+);", server, re.MULTILINE)
    assert types is not None
    assert {
        "text/plain",
        "text/css",
        "application/javascript",
        # Newer nginx mime.types map .js to text/javascript.
        "text/javascript",
        "application/json",
        "image/svg+xml",
    } <= set(types.group(1).split())


def test_only_the_hashed_assets_are_cached_for_good() -> None:
    config = NGINX_PATH.read_text()
    vite_config = (ROOT / "apps/web/vite.config.ts").read_text()
    cached = {
        match.group(1).strip(): match.group(2)
        for match in LOCATION_BLOCK_RE.finditer(config)
        if "Cache-Control" in match.group(2)
    }

    assert "assetsDir" not in vite_config, "Vite writes its hashed files to /assets/"
    assert sorted(cached) == ["/", "/assets/"]
    assert [location for location, body in cached.items() if "immutable" in body] == [
        "/assets/"
    ]
    assert (
        'add_header Cache-Control "public, max-age=31536000, immutable";'
        in (cached["/assets/"])
    )
    # A missing asset is a 404, never index.html kept for a year.
    assert re.search(r"try_files\s+\$uri\s+=404\s*;", cached["/assets/"])
    assert "Cache-Control" not in server_level_config(config)


LONG_RUNNING_SERVICES = ("comfyui", "api", "web")


def restarts_and_bounds_logs(compose: dict[str, Any]) -> bool:
    services = compose.get("services", {})
    return all(
        services.get(name, {}).get("restart") == "unless-stopped"
        and services[name].get("logging")
        == {"driver": "json-file", "options": {"max-size": "10m", "max-file": "3"}}
        for name in LONG_RUNNING_SERVICES
    )


def test_long_running_services_come_back_after_a_reboot_with_bounded_logs() -> None:
    compose = read_yaml(COMPOSE_PATH)
    no_restart = copy.deepcopy(compose)
    del no_restart["services"]["api"]["restart"]
    always_down = copy.deepcopy(compose)
    always_down["services"]["web"]["restart"] = "no"
    unbounded = copy.deepcopy(compose)
    del unbounded["services"]["comfyui"]["logging"]["options"]["max-size"]

    for mutated in (no_restart, always_down, unbounded):
        assert not restarts_and_bounds_logs(mutated)
    assert restarts_and_bounds_logs(compose)
    # The one-shot helper is left alone: it runs once and exits.
    assert compose["services"]["models-helper"]["restart"] == "no"
    assert "healthcheck" not in compose["services"]["models-helper"]


def test_long_running_services_have_healthchecks_using_their_own_images() -> None:
    services = read_yaml(COMPOSE_PATH)["services"]
    api = services["api"]["healthcheck"]
    web = services["web"]["healthcheck"]
    comfyui = services["comfyui"]["healthcheck"]

    # The api image's virtual environment, the web image's busybox wget, ComfyUI's Python.
    assert api["test"][:3] == ["CMD", "/app/.venv/bin/python", "-c"]
    assert "'http://127.0.0.1:8000/health'" in api["test"][-1]
    assert web["test"] == [
        "CMD",
        "wget",
        "--quiet",
        "--tries=1",
        "--spider",
        "http://127.0.0.1:8080/",
    ]
    assert comfyui["test"][:3] == ["CMD", "python", "-c"]
    # The address the api itself reads to learn ComfyUI is up.
    assert "'http://127.0.0.1:8188/system_stats'" in comfyui["test"][-1]

    def seconds(value: str) -> int:
        assert re.fullmatch(r"\d+s", value), value
        return int(value[:-1])

    assert seconds(comfyui["start_period"]) >= 120
    for check in (api, web, comfyui):
        assert seconds(check["timeout"]) < seconds(check["interval"])
        assert check["retries"] >= 3


def test_make_up_creates_every_host_folder_compose_mounts(tmp_path: Path) -> None:
    compose = read_yaml(COMPOSE_PATH)
    makefile = MAKEFILE_PATH.read_text()
    recipe = makefile.split("up:\n", maxsplit=1)[1].split("\n\ndown:", maxsplit=1)[0]
    shell_line = recipe.splitlines()[0].removeprefix("\t").replace("$$", "$")
    environment = {
        k: v
        for k, v in os.environ.items()
        if k not in {"WAIFU_MODELS_DIR", "WAIFU_LOCAL_DIR"}
    }

    def bind_sources() -> set[str]:
        sources = set()
        for service in compose["services"].values():
            for volume in service.get("volumes", []):
                source = volume.split(":/", maxsplit=1)[0]
                if source in compose.get("volumes", {}):
                    continue
                sources.add(re.sub(r"\$\{\w+:-([^}]*)\}", r"\1", source))
        return sources

    def missing_after(line: str) -> list[str]:
        root = tmp_path / str(len(list(tmp_path.iterdir())))
        root.mkdir()
        subprocess.run(
            ["sh", "-c", line],
            cwd=root,
            env=environment,
            stdin=subprocess.DEVNULL,
            check=True,
            timeout=15,
        )
        return sorted(
            source
            for source in bind_sources()
            # A checked-in file, and the folder the helper writes as the user in `make up`.
            if source not in {"./presets/deploy.yaml", "./models/impact-subpack"}
            and not (root / source).is_dir()
        )

    assert bind_sources() >= {"./local", "./models", "./presets/deploy.yaml"}
    assert missing_after(shell_line.replace('"${WAIFU_LOCAL_DIR:-local}" ', "")) == [
        "./local"
    ]
    assert missing_after(shell_line) == []
    custom = tmp_path / "custom-local"
    subprocess.run(
        ["sh", "-c", shell_line],
        cwd=tmp_path,
        env={**environment, "WAIFU_LOCAL_DIR": str(custom)},
        stdin=subprocess.DEVNULL,
        check=True,
        timeout=15,
    )
    assert custom.is_dir()


def test_index_html_is_revalidated_on_every_load() -> None:
    config = NGINX_PATH.read_text()
    blocks = {
        match.group(1).strip(): match.group(2)
        for match in LOCATION_BLOCK_RE.finditer(config)
    }
    spa = blocks["/"]

    # The fallback that serves index.html, and the request for / that index resolves to it.
    assert re.search(r"try_files\s+\$uri\s+/index\.html\s*;", spa)
    assert re.search(
        r"^\s*add_header\s+Cache-Control\s+no-cache\s*;", spa, re.MULTILINE
    )
    assert "immutable" not in spa and "max-age" not in spa
    # Its own add_header drops the server's headers there, so it repeats them.
    assert sends_security_headers_everywhere(config)
    without_repeats = config.replace(
        spa, spa.replace("        add_header X-Frame-Options DENY always;\n", "")
    )
    assert without_repeats != config
    assert not sends_security_headers_everywhere(without_repeats)
