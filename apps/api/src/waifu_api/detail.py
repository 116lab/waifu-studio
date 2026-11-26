"""Region detail: the detectors a request may name, and the graphs that redraw regions."""

from __future__ import annotations

import hashlib
import math
import os
import stat
import threading
from collections.abc import Callable
from copy import deepcopy
from pathlib import Path
from typing import Any

from waifu_api.layers import repository_root
from waifu_api.models_lock import (
    DETECTOR_DIRECTORIES,
    ModelLockEntry,
    ModelsLock,
    detector_name,
)
from waifu_api.workflows import Workflow

# The inputs a detail workflow names for its source, its detector and the settings the web shows.
SOURCE_INPUT = "source_image"
DETECTOR_INPUT = "detector"
BOUNDED_INPUTS = ("denoise", "threshold")
# The inputs each detail step sets for itself; every other input is the job's, shared by all steps.
STEP_INPUTS = (DETECTOR_INPUT, *BOUNDED_INPUTS, "crop_factor", "guide_size")
# The input whose value each later step offsets by its position, so no two steps reuse one noise.
SEED_INPUT = "seed"
# Steps run one after another in one prompt; four covers a face, the hands, the eyes and one more
# region, and keeps the prompt and the form short.
MAX_DETAIL_STEPS = 4
# The inputs a mask detail workflow names for the mask the user painted and the settings the web
# shows; `feather` is optional.
MASK_INPUT = "mask"
MASK_DETAIL_BOUNDED_INPUTS = ("denoise", "crop_factor", "guide_size")
MASK_DETAIL_FEATHER = "feather"
# The settings a mask detail job records under `inputs.mask_detail` rather than beside its prompts.
MASK_DETAIL_SETTINGS = ("crop_factor", "guide_size", MASK_DETAIL_FEATHER)


def registered_detectors(lock: ModelsLock) -> list[str]:
    """Every detector a workflow may name: each `detector` row of the merged lock that pins its
    file's sha256, as `bbox/<file>` or `segm/<file>`.

    A file in a detector folder without such a row is never offered or accepted: ultralytics
    unpickles a detector in full as it loads it, so only a file the user registered, whose exact
    bytes the lock pins, may run.
    """
    return sorted(
        detector_name(entry)
        for entry in lock.models
        if entry.kind == "detector" and entry.sha256 is not None
    )


def default_models_directory() -> Path:
    """WAIFU_MODELS_DIR, which compose mounts read-only at /models, or the checkout's models."""
    return Path(os.environ.get("WAIFU_MODELS_DIR") or repository_root() / "models")


class DetectorUnavailable(Exception):
    """A detail step's detector whose file the api cannot vouch for."""

    def __init__(self, detector: str, reason: str, step: int | None = None) -> None:
        self.detector = detector
        self.reason = reason
        self.step = step
        prefix = "" if step is None else f"detail step {step}: "
        super().__init__(f"{prefix}detector {detector!r} {reason}")


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _file_key(status: os.stat_result) -> tuple[int, ...]:
    """What says a file is unchanged: its size, mtime, ctime, inode and device. The ctime catches
    a rewrite whose mtime was set back, which a process cannot set back itself."""
    return (
        status.st_size,
        status.st_mtime_ns,
        status.st_ctime_ns,
        status.st_ino,
        status.st_dev,
    )


class DetectorFiles:
    """Checks that a registered detector's file on the models mount is the file its lock row
    pins: present in `ultralytics/<type>/`, of the pinned size and the pinned sha256.

    ultralytics unpickles a detector in full as it loads it, so a file swapped under a
    registered name must never reach ComfyUI. The job service checks every detector a prompt
    names, a detail step's or any detector input of a workflow, and the registry refuses a
    workflow that could name one another way, so no detector reaches ComfyUI unchecked. Each
    file's digest is cached by its path, size, mtime, ctime, inode and device, so an unchanged
    file is hashed once and a changed one again. The cache lock is held only to read and write
    the cache, never while a file is hashed.
    """

    def __init__(
        self,
        lock: ModelsLock,
        models_dir: Path,
        hash_file: Callable[[Path], str] = _sha256_file,
    ) -> None:
        self._entries: dict[str, ModelLockEntry] = {
            detector_name(entry): entry
            for entry in lock.models
            if entry.kind == "detector" and entry.sha256 is not None
        }
        self._models_dir = models_dir
        self._hash_file = hash_file
        self._digests: dict[Path, tuple[tuple[int, ...], str]] = {}
        self._cache_lock = threading.Lock()

    def available(self) -> bool:
        """Whether the models folder is there to check a detector file in."""
        return self._models_dir.is_dir()

    def verify(self, name: str, step: int | None = None) -> None:
        """Return when `name`'s file matches its lock row; raise DetectorUnavailable if not."""
        entry = self._entries.get(name)
        if entry is None:
            raise DetectorUnavailable(
                name, "is not a detector row with a sha256 in models.lock.yaml", step
            )
        assert entry.detector_type is not None and entry.sha256 is not None
        if not self.available():
            raise DetectorUnavailable(
                name,
                "cannot be checked: the models folder is not available to the api",
                step,
            )
        relative = f"{DETECTOR_DIRECTORIES[entry.detector_type]}/{entry.filename}"
        path = self._models_dir / relative
        try:
            status = path.stat()
        except FileNotFoundError:
            raise DetectorUnavailable(
                name, f"has no file at {relative}", step
            ) from None
        except OSError as exc:
            raise DetectorUnavailable(
                name, f"cannot be read at {relative}: {exc.strerror}", step
            ) from None
        if not stat.S_ISREG(status.st_mode):
            raise DetectorUnavailable(name, f"is not a file at {relative}", step)
        if status.st_size != entry.size:
            raise DetectorUnavailable(
                name,
                f"is {status.st_size} bytes at {relative}, not the {entry.size} its lock "
                "row pins",
                step,
            )
        key = _file_key(status)
        with self._cache_lock:
            cached = self._digests.get(path)
        if cached is not None and cached[0] == key:
            digest = cached[1]
        else:
            try:
                digest = self._hash_file(path)
                after = path.stat()
            except OSError as exc:
                raise DetectorUnavailable(
                    name, f"cannot be read at {relative}: {exc.strerror}", step
                ) from None
            # A file that changed while it was read is not cached; its next use reads it again.
            if _file_key(after) == key:
                with self._cache_lock:
                    self._digests[path] = (key, digest)
        if digest != entry.sha256.lower():
            raise DetectorUnavailable(
                name,
                f"at {relative} does not have the sha256 its lock row pins",
                step,
            )


def _preview_nodes(api: dict[str, Any]) -> list[str]:
    return [
        node_id
        for node_id, node in api.items()
        if node.get("class_type") == "PreviewImage"
    ]


def _is_link(value: Any) -> bool:
    return (
        isinstance(value, list)
        and len(value) == 2
        and isinstance(value[0], str)
        and type(value[1]) is int
    )


def output_link(api: dict[str, Any]) -> list[Any] | None:
    """The link its single PreviewImage shows, which is the image the graph produces."""
    previews = _preview_nodes(api)
    if len(previews) != 1:
        return None
    images = api[previews[0]]["inputs"].get("images")
    return images if _is_link(images) else None


def detail_workflow_problem(workflow: Workflow) -> str | None:
    """Why a workflow cannot serve as a preset's detail workflow, or None."""
    inputs = workflow.contract.inputs
    image_inputs = [name for name, item in inputs.items() if item.type == "image"]
    if image_inputs != [SOURCE_INPUT]:
        return f"must have exactly one image input named {SOURCE_INPUT!r}"
    if any(item.type == "mask" for item in inputs.values()):
        return "must not have a mask input"
    source = inputs[SOURCE_INPUT]
    source_node = workflow.api[source.node]
    if source_node["class_type"] != "LoadImage" or source.field != "image":
        return f"{SOURCE_INPUT} must set image of a LoadImage node"
    for node in workflow.api.values():
        for value in node["inputs"].values():
            if _is_link(value) and value[0] == source.node and value[1] != 0:
                return f"must read only the image of the {SOURCE_INPUT} node"
    detector = inputs.get(DETECTOR_INPUT)
    if detector is None or detector.type != "detector":
        return f"must have a detector input named {DETECTOR_INPUT!r}"
    repeated = step_nodes(workflow.api, source.node, detector.node)
    for name in STEP_INPUTS:
        item = inputs.get(name)
        if item is not None and item.node not in repeated:
            return (
                f"{name} must set a node that reads the {SOURCE_INPUT} or the detector, "
                "so that each detail step sets its own"
            )
    for name in BOUNDED_INPUTS:
        item = inputs.get(name)
        if item is None or item.type != "number":
            return f"must have a number input named {name!r}"
        if (
            type(item.default) not in {int, float}
            or item.min is None
            or item.max is None
            or not all(
                math.isfinite(value) for value in (item.default, item.min, item.max)
            )
            or not item.min <= item.default <= item.max
            or item.min >= item.max
        ):
            return (
                f"{name} input must have finite, ordered bounds containing its default"
            )
    output = output_link(workflow.api)
    if output is None:
        return "must show its result in exactly one PreviewImage"
    if output[0] not in repeated:
        return f"must show an image made from the {SOURCE_INPUT} in its PreviewImage"
    return None


def _bounded_problem(item: Any, name: str, types: tuple[str, ...]) -> str | None:
    """Why an input cannot be a bounded setting the web shows, or None."""
    if item is None or item.type not in types:
        kinds = " or ".join(types)
        article = "an" if kinds[0] in "aeiou" else "a"
        return f"must have {article} {kinds} input named {name!r}"
    if (
        type(item.default) not in {int, float}
        or item.min is None
        or item.max is None
        or not all(math.isfinite(value) for value in (item.default, item.min, item.max))
        or not item.min <= item.default <= item.max
        or item.min >= item.max
    ):
        return f"{name} input must have finite, ordered bounds containing its default"
    return None


def _readers(api: dict[str, Any], node: str) -> set[str]:
    """Every node that reads `node`, at any distance."""
    found: set[str] = set()
    changed = True
    while changed:
        changed = False
        for node_id, item in api.items():
            if node_id in found:
                continue
            if any(
                _is_link(value) and (value[0] == node or value[0] in found)
                for value in item["inputs"].values()
            ):
                found.add(node_id)
                changed = True
    return found


def mask_detail_workflow_problem(workflow: Workflow) -> str | None:
    """Why a workflow cannot serve as a preset's mask detail workflow, or None.

    It redraws the region a user painted: one source image on a LoadImage node and one mask on a
    LoadImageMask node, both read by the image its single PreviewImage shows, bounded `denoise`,
    `crop_factor` and `guide_size` settings, an optional bounded `feather`, and no detector.
    """
    inputs = workflow.contract.inputs
    image_inputs = [name for name, item in inputs.items() if item.type == "image"]
    if image_inputs != [SOURCE_INPUT]:
        return f"must have exactly one image input named {SOURCE_INPUT!r}"
    mask_inputs = [name for name, item in inputs.items() if item.type == "mask"]
    if mask_inputs != [MASK_INPUT]:
        return f"must have exactly one mask input named {MASK_INPUT!r}"
    if any(item.type == "detector" for item in inputs.values()):
        return "must not have a detector input: the painted mask is its region"
    source = inputs[SOURCE_INPUT]
    if (
        workflow.api[source.node]["class_type"] != "LoadImage"
        or source.field != "image"
    ):
        return f"{SOURCE_INPUT} must set image of a LoadImage node"
    mask = inputs[MASK_INPUT]
    if (
        workflow.api[mask.node]["class_type"] != "LoadImageMask"
        or mask.field != "image"
    ):
        return f"{MASK_INPUT} must set image of a LoadImageMask node"
    for name in MASK_DETAIL_BOUNDED_INPUTS:
        types = ("number",) if name != "guide_size" else ("integer", "number")
        problem = _bounded_problem(inputs.get(name), name, types)
        if problem is not None:
            return problem
    if MASK_DETAIL_FEATHER in inputs:
        problem = _bounded_problem(
            inputs[MASK_DETAIL_FEATHER], MASK_DETAIL_FEATHER, ("integer",)
        )
        if problem is not None:
            return problem
    output = output_link(workflow.api)
    if output is None:
        return "must show its result in exactly one PreviewImage"
    shown = output[0]
    if shown not in _readers(workflow.api, source.node) or shown not in _readers(
        workflow.api, mask.node
    ):
        return (
            f"must show an image made from the {SOURCE_INPUT} and the {MASK_INPUT} "
            "in its PreviewImage"
        )
    return None


def step_nodes(api: dict[str, Any], source_node: str, detector_node: str) -> set[str]:
    """The nodes each detail step repeats: the detector node and every node that reads, at any
    distance, the source image or the detector. The others, such as the checkpoint loader, the
    prompts and a LoRA chain, are shared by all steps."""
    repeated = {detector_node}
    changed = True
    while changed:
        changed = False
        for node_id, node in api.items():
            if node_id in repeated or node_id == source_node:
                continue
            if any(
                _is_link(value) and (value[0] in repeated or value[0] == source_node)
                for value in node["inputs"].values()
            ):
                repeated.add(node_id)
                changed = True
    return repeated


def step_seed(seed: int, index: int, minimum: Any, maximum: Any) -> int:
    """The seed of step `index`: the job's seed plus the step's position, wrapped within the
    seed input's bounds, so the first step keeps the job's seed."""
    if type(minimum) is int and type(maximum) is int and minimum <= seed <= maximum:
        return minimum + (seed - minimum + index) % (maximum - minimum + 1)
    return seed + index


def chain_detail_steps(
    workflow: Workflow, api: dict[str, Any], steps: list[dict[str, Any]]
) -> dict[str, Any]:
    """The detail graph `api`, built from `workflow`, with its step nodes repeated once per step.

    `steps` holds each step's resolved inputs. The first step keeps the template's node ids;
    each later step's copies are numbered above the highest decimal id, in id order, and read
    the image the previous step showed where the template read the source image. Every copy
    links to the same shared nodes, so the steps share the checkpoint, the prompts and the LoRA
    chain. Each step sets its own inputs on its copies, its seed being the job's plus its
    position, and only the last step's PreviewImage is kept.
    """
    inputs = workflow.contract.inputs
    source_node = inputs[SOURCE_INPUT].node
    repeated = step_nodes(api, source_node, inputs[DETECTOR_INPUT].node)
    output = output_link(api)
    if output is None or output[0] not in repeated:
        raise ValueError("the detail workflow must show one detailed image")
    (preview,) = _preview_nodes(api)

    def id_order(node_id: str) -> tuple[int, int | str]:
        return (0, int(node_id)) if node_id.isdecimal() else (1, node_id)

    def set_step_inputs(
        graph: dict[str, Any],
        renamed: dict[str, str],
        resolved: dict[str, Any],
        index: int,
    ) -> None:
        for name, item in inputs.items():
            if item.node not in repeated or name not in resolved:
                continue
            value = resolved[name]
            if name == SEED_INPUT and type(value) is int:
                value = step_seed(value, index, item.min, item.max)
            graph[renamed[item.node]]["inputs"][item.field] = value

    chained = deepcopy(api)
    identity = {node_id: node_id for node_id in repeated}
    if steps:
        set_step_inputs(chained, identity, steps[0], 0)
    next_id = 1 + max(
        (int(node_id) for node_id in api if node_id.isdecimal()), default=0
    )
    previous = identity
    for index, resolved in enumerate(steps[1:], start=1):
        renamed: dict[str, str] = {}
        for node_id in sorted(repeated, key=id_order):
            renamed[node_id] = str(next_id)
            next_id += 1
        for node_id in sorted(repeated, key=id_order):
            copied = deepcopy(api[node_id])
            for field, value in copied["inputs"].items():
                if not _is_link(value):
                    continue
                if value[0] == source_node:
                    copied["inputs"][field] = [previous[output[0]], output[1]]
                elif value[0] in repeated:
                    copied["inputs"][field] = [renamed[value[0]], value[1]]
            chained[renamed[node_id]] = copied
        set_step_inputs(chained, renamed, resolved, index)
        del chained[previous[preview]]
        previous = renamed
    return chained


def batch_sizes(api: dict[str, Any]) -> list[Any]:
    """Each `batch_size` a graph sets other than 1: a detailer takes one image at a time."""
    return [
        node["inputs"]["batch_size"]
        for node in api.values()
        if "batch_size" in node["inputs"] and node["inputs"]["batch_size"] != 1
    ]


def combine_detail(
    base: dict[str, Any],
    detail: dict[str, Any],
    source_node: str,
    *,
    model: list[Any] | None = None,
    clip: list[Any] | None = None,
) -> dict[str, Any]:
    """One prompt that generates with `base` and details its image with `detail`.

    The base graph's PreviewImage is dropped, and every detail node that read the source image
    node reads the image that preview showed instead. The detail graph's checkpoint loader is
    the base graph's, which a preset requires to load the same checkpoint; `model` and `clip`,
    the ends of the base graph's LoRA chain when it has one, stand for the loader's model and
    clip outputs, so the detail stage reuses the LoRAs the generation loaded. The detail nodes
    are renumbered above the highest decimal id of the base graph, in their own id order.
    """
    image = output_link(base)
    if image is None:
        raise ValueError("the generation workflow must show one image to detail")
    (base_preview,) = _preview_nodes(base)
    loaders = [
        node_id
        for graph in (base, detail)
        for node_id, node in graph.items()
        if node["class_type"] == "CheckpointLoaderSimple"
    ]
    if len(loaders) != 2:
        raise ValueError("each workflow must have exactly one CheckpointLoaderSimple")
    base_loader, detail_loader = loaders

    def id_order(node_id: str) -> tuple[int, int | str]:
        return (0, int(node_id)) if node_id.isdecimal() else (1, node_id)

    next_id = 1 + max(
        (int(node_id) for node_id in base if node_id.isdecimal()), default=0
    )
    renamed = {detail_loader: base_loader}
    for node_id in sorted(detail, key=id_order):
        if node_id not in {detail_loader, source_node}:
            renamed[node_id] = str(next_id)
            next_id += 1

    combined = {node_id: deepcopy(node) for node_id, node in base.items()}
    del combined[base_preview]
    for node_id, node in sorted(detail.items(), key=lambda item: id_order(item[0])):
        if node_id in {detail_loader, source_node}:
            continue
        copied = deepcopy(node)
        for field, value in copied["inputs"].items():
            if not _is_link(value):
                continue
            if value[0] == source_node:
                copied["inputs"][field] = list(image)
            elif value[0] == detail_loader and value[1] == 0 and model is not None:
                copied["inputs"][field] = list(model)
            elif value[0] == detail_loader and value[1] == 1 and clip is not None:
                copied["inputs"][field] = list(clip)
            else:
                copied["inputs"][field] = [renamed[value[0]], value[1]]
        combined[renamed[node_id]] = copied
    return combined
