import re
import shutil
import subprocess
import sys
from importlib import metadata
from pathlib import Path

import yaml

# ultralytics declares opencv-python, the build of OpenCV that needs display libraries; the
# image installs opencv-python-headless of the same version in its place, as Impact Pack does.
SUBSTITUTES = {"opencv-python": "opencv-python-headless"}

PINNED_LINE = re.compile(r"^([A-Za-z0-9][A-Za-z0-9._-]*)==\S+")


def canonical_name(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def pinned_names(requirements: str) -> list[str]:
    """The distributions a hashed requirements file pins, in file order."""
    return [
        match.group(1)
        for line in requirements.splitlines()
        if (match := PINNED_LINE.match(line))
    ]


def unmet_requirements(
    names: list[str], distribution=metadata.distribution
) -> list[str]:
    """Each requirement of the named distributions that the environment does not satisfy.

    The packages are installed without their dependencies, so this stands in for pip's own
    resolution: a dependency must be installed, by the base image or by the file, at a version
    its dependant accepts, and a substituted dependency is checked through its substitute.
    """
    from packaging.requirements import Requirement

    problems = []
    for name in names:
        for raw in distribution(name).requires or []:
            requirement = Requirement(raw)
            if requirement.marker is not None and not requirement.marker.evaluate(
                {"extra": ""}
            ):
                continue
            needed = SUBSTITUTES.get(canonical_name(requirement.name), requirement.name)
            try:
                installed = distribution(needed).version
            except metadata.PackageNotFoundError:
                problems.append(
                    f"{name} requires {requirement}, which is not installed"
                )
                continue
            if not requirement.specifier.contains(installed, prereleases=True):
                problems.append(
                    f"{name} requires {requirement}, but {needed} {installed} is installed"
                )
    return problems


def main() -> None:
    lock_path = Path(sys.argv[1])
    constraints_path = Path(sys.argv[2])
    requirements_path = Path(sys.argv[3])
    # Files the image puts into a node's directory, by node name, such as a node's settings file.
    config_root = Path(sys.argv[4])
    lock = yaml.safe_load(lock_path.read_text())
    nodes = lock.get("nodes", [])
    if not nodes:
        return

    custom_nodes = Path("/opt/comfyui/custom_nodes")
    for node in nodes:
        destination = custom_nodes / node["name"]
        subprocess.run(["git", "clone", node["repo"], str(destination)], check=True)
        subprocess.run(
            ["git", "-C", str(destination), "checkout", "--detach", node["commit"]],
            check=True,
        )
        actual_commit = subprocess.run(
            ["git", "-C", str(destination), "rev-parse", "HEAD"],
            check=True,
            capture_output=True,
            text=True,
        ).stdout.strip()
        if actual_commit != node["commit"]:
            raise RuntimeError(f"{node['name']} checkout did not match its lock")
        node_config = config_root / node["name"]
        if node_config.is_dir():
            for source in sorted(node_config.iterdir()):
                shutil.copyfile(source, destination / source.name)

    # The nodes' own install scripts download models unless this file exists. The image never
    # runs them; the marker keeps a manual run from fetching anything.
    (custom_nodes / "skip_download_model").touch()

    subprocess.run(
        [
            sys.executable,
            "-m",
            "pip",
            "install",
            "--no-cache-dir",
            "--require-hashes",
            "--no-deps",
            "-c",
            str(constraints_path),
            "-r",
            str(requirements_path),
        ],
        check=True,
    )
    problems = unmet_requirements(pinned_names(requirements_path.read_text()))
    if problems:
        raise RuntimeError("; ".join(problems))


if __name__ == "__main__":
    main()
