from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Annotated, Any, Literal

import yaml
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

from waifu_api.layers import (
    layer_label,
    read_layer_file,
    repository_root,
    require_readable_directory,
    user_layer_directory,
)

# A detector as a workflow names it: its type, which is its folder, a slash and its file.
DETECTOR_NAME = re.compile(r"^(bbox|segm)/[A-Za-z0-9][A-Za-z0-9._+-]*\.pt$")
DETECTOR_NODE = "UltralyticsDetectorProvider"
DETECTOR_FIELD = "model_name"
# Nodes that unpickle a model no lock row covers; a workflow may hold none of them.
UNCHECKED_LOADER_NODES = frozenset({"SAMLoader"})
RESERVED_INPUT_NAMES = frozenset({"loras", "regions", "detail", "mask_detail"})
# The two inputs of a variation seed: a workflow declares both or neither.
VARIATION_SEED_INPUT = "variation_seed"
VARIATION_STRENGTH_INPUT = "variation_strength"


class WorkflowInput(BaseModel):
    node: str
    field: str
    type: Literal["string", "integer", "number", "boolean", "image", "mask", "detector"]
    default: Any
    min: int | float | None = None
    max: int | float | None = None

    @model_validator(mode="after")
    def bounds_require_numeric_type(self) -> WorkflowInput:
        if self.type == "detector":
            if self.default is not None and (
                not isinstance(self.default, str)
                or DETECTOR_NAME.fullmatch(self.default) is None
            ):
                raise ValueError(
                    "detector inputs must default to null or a name such as "
                    "bbox/<file>.pt"
                )
            if self.min is not None or self.max is not None:
                raise ValueError("detector inputs cannot have min or max")
            return self
        if self.type in {"image", "mask"}:
            if self.default is not None:
                raise ValueError(f"{self.type} inputs must have default: null")
            if self.min is not None or self.max is not None:
                raise ValueError(f"{self.type} inputs cannot have min or max")
            return self
        if self.type not in {"integer", "number"} and (
            self.min is not None or self.max is not None
        ):
            raise ValueError("min and max are only valid for integer or number inputs")
        return self


class LoraChainTarget(BaseModel):
    model_config = ConfigDict(extra="forbid")

    node: str
    field: str


class LoraChain(BaseModel):
    model_config = ConfigDict(extra="forbid")

    model_source: tuple[str, Annotated[int, Field(strict=True, ge=0)]]
    clip_source: tuple[str, Annotated[int, Field(strict=True, ge=0)]]
    model_targets: list[LoraChainTarget]
    clip_targets: list[LoraChainTarget]


class WorkflowContract(BaseModel):
    version: int = Field(gt=0, strict=True)
    inputs: dict[str, WorkflowInput]
    lora_chain: LoraChain | None = None

    @model_validator(mode="after")
    def image_and_mask_inputs_are_consistent(self) -> WorkflowContract:
        image_inputs = [
            name
            for name, definition in self.inputs.items()
            if definition.type == "image"
        ]
        if len(image_inputs) > 1:
            raise ValueError("workflow contract may declare at most one image input")
        mask_inputs = [
            name
            for name, definition in self.inputs.items()
            if definition.type == "mask"
        ]
        if len(mask_inputs) > 1:
            raise ValueError("workflow contract may declare at most one mask input")
        if mask_inputs and not image_inputs:
            raise ValueError(
                "workflow contract with a mask input must declare an image input"
            )
        detector_inputs = [
            name
            for name, definition in self.inputs.items()
            if definition.type == "detector"
        ]
        if len(detector_inputs) > 1:
            raise ValueError("workflow contract may declare at most one detector input")
        declared = [
            name
            for name in (VARIATION_SEED_INPUT, VARIATION_STRENGTH_INPUT)
            if name in self.inputs
        ]
        if len(declared) == 1:
            missing = (
                VARIATION_STRENGTH_INPUT
                if declared[0] == VARIATION_SEED_INPUT
                else VARIATION_SEED_INPUT
            )
            raise ValueError(
                f"workflow contract declares {declared[0]} without {missing}; "
                f"declare {VARIATION_SEED_INPUT} and {VARIATION_STRENGTH_INPUT} "
                "together or neither"
            )
        if declared:
            if self.inputs[VARIATION_SEED_INPUT].type != "integer":
                raise ValueError(f"{VARIATION_SEED_INPUT} must be an integer input")
            if self.inputs[VARIATION_STRENGTH_INPUT].type != "number":
                raise ValueError(f"{VARIATION_STRENGTH_INPUT} must be a number input")
        return self


class Workflow(BaseModel):
    api: dict[str, Any]
    contract: WorkflowContract


_TOP_LEVEL_UI_KEYS = {"nodes", "links", "groups", "extra", "version"}
_NODE_UI_KEYS = {"pos", "size", "widgets_values"}


def _validate_api_workflow(
    document: Any, *, source: str = "API workflow"
) -> dict[str, Any]:
    if not isinstance(document, dict):
        raise TypeError(f"{source}: API workflow must be a JSON object")

    ui_keys = _TOP_LEVEL_UI_KEYS.intersection(document)
    if ui_keys:
        names = ", ".join(sorted(ui_keys))
        raise ValueError(f"{source}: UI-format key(s) are not allowed: {names}")

    for node_id, node in document.items():
        if not isinstance(node, dict):
            raise TypeError(f"{source}: node {node_id} must be an object")
        node_ui_keys = _NODE_UI_KEYS.intersection(node)
        if node_ui_keys:
            names = ", ".join(sorted(node_ui_keys))
            raise ValueError(f"{source}: node {node_id} has UI-format key(s): {names}")
        if "class_type" not in node:
            raise ValueError(f"{source}: node {node_id} is missing class_type")
        if not isinstance(node["class_type"], str):
            raise TypeError(f"{source}: node {node_id} class_type must be a string")
        if "inputs" not in node:
            raise ValueError(f"{source}: node {node_id} is missing inputs")
        if not isinstance(node["inputs"], dict):
            raise TypeError(f"{source}: node {node_id} inputs must be an object")

    return document


def _validate_contract_inputs(
    api_workflow: dict[str, Any],
    contract: WorkflowContract,
    *,
    source: str = "workflow contract",
) -> None:
    for input_name, definition in contract.inputs.items():
        if input_name in RESERVED_INPUT_NAMES:
            raise ValueError(f"{source}: input name '{input_name}' is reserved")
        node = api_workflow.get(definition.node)
        if node is None:
            raise ValueError(
                f"{source}: input {input_name} references missing node {definition.node}"
            )
        if definition.field not in node["inputs"]:
            raise ValueError(
                f"{source}: input {input_name} references missing field "
                f"{definition.field} on node {definition.node}"
            )
        if definition.type == "detector" and (
            node["class_type"] != DETECTOR_NODE or definition.field != DETECTOR_FIELD
        ):
            raise ValueError(
                f"{source}: detector input {input_name} must set {DETECTOR_FIELD} of "
                f"a {DETECTOR_NODE} node"
            )
    _validate_model_loaders(api_workflow, contract, source=source)


def _validate_model_loaders(
    api_workflow: dict[str, Any], contract: WorkflowContract, *, source: str
) -> None:
    """Refuse a node that loads a pickled model the api cannot check.

    Each detector provider's model must be set by exactly one `detector` input, so the api's lock
    and file checks see every detector a prompt names; a name fixed in the graph or set by any
    other input would reach ComfyUI unchecked. A SAMLoader unpickles a `.pth` that no lock row
    covers, so no workflow may hold one.
    """
    for node_id, node in api_workflow.items():
        class_type = node["class_type"]
        if class_type in UNCHECKED_LOADER_NODES:
            raise ValueError(
                f"{source}: node {node_id} is a {class_type}, which loads a model the api "
                "cannot check"
            )
        if class_type != DETECTOR_NODE:
            continue
        setters = [
            (input_name, definition.type)
            for input_name, definition in contract.inputs.items()
            if definition.node == node_id and definition.field == DETECTOR_FIELD
        ]
        if [input_type for _name, input_type in setters] != ["detector"]:
            raise ValueError(
                f"{source}: {DETECTOR_NODE} node {node_id} must have its {DETECTOR_FIELD} "
                "set by exactly one detector input, so the api checks the detector it loads"
            )


def _validate_lora_chain(
    api_workflow: dict[str, Any],
    chain: LoraChain | None,
    *,
    source: str,
) -> None:
    if chain is None:
        return

    if not chain.model_targets:
        raise ValueError(f"{source}: lora_chain model_targets must not be empty")
    if not chain.clip_targets:
        raise ValueError(f"{source}: lora_chain clip_targets must not be empty")

    for kind, output, expected_slot in (
        ("model", chain.model_source, 0),
        ("clip", chain.clip_source, 1),
    ):
        node_id, slot = output
        node = api_workflow.get(node_id)
        if node is None:
            raise ValueError(
                f"{source}: lora_chain {kind}_source references missing node {node_id}"
            )
        if node["class_type"] != "CheckpointLoaderSimple":
            raise ValueError(
                f"{source}: lora_chain {kind}_source node {node_id} must be a "
                "CheckpointLoaderSimple"
            )
        if slot != expected_slot:
            raise ValueError(
                f"{source}: lora_chain {kind}_source must use output slot "
                f"{expected_slot}, got slot {slot}"
            )

    for kind, output, targets in (
        ("model", chain.model_source, chain.model_targets),
        ("clip", chain.clip_source, chain.clip_targets),
    ):
        declared = {(target.node, target.field) for target in targets}
        output_link = list(output)
        for target in targets:
            node = api_workflow.get(target.node)
            if node is None:
                raise ValueError(
                    f"{source}: lora_chain {kind}_target references missing node "
                    f"{target.node}"
                )
            inputs = node["inputs"]
            if target.field not in inputs:
                raise ValueError(
                    f"{source}: lora_chain {kind}_target references missing field "
                    f"{target.field} on node {target.node}"
                )
            if inputs[target.field] != output_link:
                raise ValueError(
                    f"{source}: lora_chain {kind}_target {target.node}.{target.field} "
                    f"must read {output_link}"
                )

        for node_id, node in api_workflow.items():
            for field, value in node["inputs"].items():
                if value == output_link and (node_id, field) not in declared:
                    raise ValueError(
                        f"{source}: lora_chain has undeclared {kind} source consumer "
                        f"{node_id}.{field}"
                    )


def _load_registry_directory(
    root: Path, *, layer: str | None = None
) -> dict[str, Workflow]:
    label = layer_label(layer, root)
    if layer is not None:
        require_readable_directory(root, layer)
    elif not root.is_dir():
        raise FileNotFoundError(f"workflows directory does not exist: {root}")

    entries = sorted(root.glob("*"))
    unexpected = [
        path.name
        for path in entries
        if path.name != ".gitkeep"
        and (
            not path.is_file()
            or not path.name.endswith((".api.json", ".contract.yaml"))
        )
    ]
    if unexpected:
        names = ", ".join(unexpected)
        raise ValueError(f"unsupported workflow file(s) in {label}: {names}")

    api_files = sorted(root.glob("*.api.json"))
    contract_files = sorted(root.glob("*.contract.yaml"))
    api_by_name = {path.name.removesuffix(".api.json"): path for path in api_files}
    contract_by_name = {
        path.name.removesuffix(".contract.yaml"): path for path in contract_files
    }
    missing_contracts = sorted(api_by_name.keys() - contract_by_name.keys())
    missing_apis = sorted(contract_by_name.keys() - api_by_name.keys())
    if missing_contracts or missing_apis:
        details = [
            *(f"{name}.api.json has no partner contract" for name in missing_contracts),
            *(
                f"{name}.contract.yaml has no partner API workflow"
                for name in missing_apis
            ),
        ]
        details_text = "; ".join(details)
        raise ValueError(f"unpaired workflow files in {label}: {details_text}")

    registry: dict[str, Workflow] = {}
    for name in sorted(api_by_name):
        api_path = api_by_name[name]
        contract_path = contract_by_name[name]
        try:
            document = json.loads(read_layer_file(api_path, layer or "workflow"))
        except (ValueError, json.JSONDecodeError) as exc:
            raise ValueError(f"invalid API workflow {label} {api_path}: {exc}") from exc
        api_workflow = _validate_api_workflow(document, source=f"{label} {api_path}")

        try:
            contract_data = yaml.safe_load(
                read_layer_file(contract_path, layer or "workflow contract")
            )
        except (ValueError, yaml.YAMLError) as exc:
            raise ValueError(
                f"invalid workflow contract {label} {contract_path}: {exc}"
            ) from exc
        try:
            contract = WorkflowContract.model_validate(contract_data)
        except ValidationError as exc:
            raise ValueError(
                f"invalid workflow contract {label} {contract_path}: {exc}"
            ) from exc

        contract_source = f"{label} {contract_path}"
        _validate_contract_inputs(api_workflow, contract, source=contract_source)
        _validate_lora_chain(api_workflow, contract.lora_chain, source=contract_source)
        registry[name] = Workflow(api=api_workflow, contract=contract)

    return registry


def load_effective_registry() -> dict[str, Workflow]:
    """Load repository workflows and merge the optional user workflow directory."""
    configured_dir = os.environ.get("WAIFU_WORKFLOWS_DIR")
    repository_dir = (
        Path(configured_dir) if configured_dir else repository_root() / "workflows"
    )
    user_directory = user_layer_directory()
    repository_registry = _load_registry_directory(repository_dir, layer="repository")
    if user_directory is None:
        return repository_registry

    user_workflows_dir = user_directory / "workflows"
    try:
        user_workflows_dir.stat()
    except FileNotFoundError:
        return repository_registry
    except OSError as exc:
        raise ValueError(
            f"cannot read user layer directory {user_workflows_dir}: {exc.strerror}"
        ) from exc

    user_registry = _load_registry_directory(user_workflows_dir, layer="user layer")
    repository_files = {
        path.name.removesuffix(".api.json")
        for path in repository_dir.glob("*.api.json")
    }
    for name in repository_files.intersection(user_registry):
        raise ValueError(
            "workflow collision between repository "
            f"{repository_dir / (name + '.api.json')} and user layer "
            f"{user_workflows_dir / (name + '.api.json')}: {name}"
        )
    return {**repository_registry, **user_registry}


def load_registry(workflows_dir: Path | None = None) -> dict[str, Workflow]:
    if workflows_dir is None:
        return load_effective_registry()
    return _load_registry_directory(Path(workflows_dir))
