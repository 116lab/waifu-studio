from __future__ import annotations

import math
import os
import re
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Annotated, Any, Literal, Self

import yaml
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictStr,
    StringConstraints,
    ValidationError,
    field_validator,
    model_validator,
)

from waifu_api.detail import (
    BOUNDED_INPUTS,
    DETECTOR_INPUT,
    MASK_DETAIL_BOUNDED_INPUTS,
    MASK_DETAIL_FEATHER,
    detail_workflow_problem,
    mask_detail_workflow_problem,
    output_link,
    registered_detectors,
)
from waifu_api.layers import (
    layer_label,
    read_layer_file,
    repository_root,
    require_readable_directory,
    user_layer_directory,
)
from waifu_api.lora_chain import LoraSpec
from waifu_api.models_lock import ModelLockEntry, ModelsLock, load_lock
from waifu_api.workflows import (
    VARIATION_SEED_INPUT,
    VARIATION_STRENGTH_INPUT,
    Workflow,
    load_registry,
)

_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")


class RatingTags(BaseModel):
    model_config = ConfigDict(extra="forbid")

    style: list[
        Annotated[StrictStr, StringConstraints(min_length=1, pattern=r"\S")]
    ] = Field(default_factory=list)
    negative: list[
        Annotated[StrictStr, StringConstraints(min_length=1, pattern=r"\S")]
    ] = Field(default_factory=list)


class PresetDefinition(BaseModel):
    model_config = ConfigDict(extra="forbid")

    workflow: StrictStr
    img2img_workflow: StrictStr | None = None
    inpaint_workflow: StrictStr | None = None
    detail_workflow: StrictStr | None = None
    mask_detail_workflow: StrictStr | None = None
    style_tags: list[StrictStr] = Field(default_factory=list)
    negative_tags: list[StrictStr] = Field(default_factory=list)
    params: dict[str, Any] = Field(default_factory=dict)
    rating: dict[Literal["safe", "sensitive"], RatingTags] = Field(default_factory=dict)
    loras: list[LoraSpec] = Field(default_factory=list, max_length=4)

    @model_validator(mode="after")
    def rating_tags_are_separate(self) -> Self:
        if self.rating and "safe" not in self.rating:
            raise ValueError(
                "non-empty rating map must declare safe (safe: {} is allowed)"
            )
        own_tags = {
            tag.strip().casefold() for tag in self.style_tags + self.negative_tags
        }
        for level, tags in self.rating.items():
            if any(
                tag.strip().casefold() in own_tags for tag in tags.style + tags.negative
            ):
                raise ValueError(
                    f"rating.{level} tags must be absent from style_tags and negative_tags"
                )
        lora_names = [lora.name for lora in self.loras]
        if len(lora_names) != len(set(lora_names)):
            raise ValueError("loras must not repeat a name")
        return self


class DeployConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: list[StrictStr] = Field(default_factory=list)
    default: StrictStr | None = None

    @field_validator("enabled")
    @classmethod
    def enabled_names_are_unique_and_valid(cls, names: list[str]) -> list[str]:
        if len(names) != len(set(names)):
            raise ValueError("enabled preset names must be unique")
        invalid = [name for name in names if _NAME_RE.fullmatch(name) is None]
        if invalid:
            raise ValueError(f"invalid enabled preset name(s): {', '.join(invalid)}")
        return names

    @field_validator("default")
    @classmethod
    def default_name_is_valid(cls, name: str | None) -> str | None:
        if name is None:
            return None
        if _NAME_RE.fullmatch(name) is None:
            raise ValueError("invalid default preset name")
        return name

    @model_validator(mode="after")
    def default_matches_enabled(self) -> Self:
        if not self.enabled and self.default is not None:
            raise ValueError("default must be absent when enabled is empty")
        if self.enabled and self.default is None:
            raise ValueError("default preset is required when presets are enabled")
        return self


@dataclass(frozen=True)
class Img2ImgPreset:
    workflow: str
    denoise: dict[str, float | None]
    params: dict[str, Any]


@dataclass(frozen=True)
class InpaintPreset:
    workflow: str
    denoise: dict[str, float | None]
    params: dict[str, Any]


@dataclass(frozen=True)
class DetailPreset:
    workflow: str
    denoise: dict[str, float | None]
    threshold: dict[str, float | None]
    detector: str | None
    params: dict[str, Any]


@dataclass(frozen=True)
class MaskDetailPreset:
    workflow: str
    denoise: dict[str, float | None]
    crop_factor: dict[str, float | None]
    guide_size: dict[str, float | None]
    feather: dict[str, float | None] | None
    params: dict[str, Any]


@dataclass(frozen=True)
class PresetDimension:
    default: int | float
    min: int | float | None
    max: int | float | None


@dataclass(frozen=True)
class PresetSize:
    width: PresetDimension
    height: PresetDimension


@dataclass(frozen=True)
class PresetVariation:
    seed: PresetDimension
    strength: PresetDimension


@dataclass(frozen=True)
class PresetLora:
    name: str
    strength_model: float
    strength_clip: float
    sha256: str | None
    license: str
    source_url: str

    def as_spec(self) -> LoraSpec:
        return LoraSpec(
            name=self.name,
            strength_model=self.strength_model,
            strength_clip=self.strength_clip,
        )


@dataclass(frozen=True)
class Preset:
    name: str
    workflow: str
    model: str
    license: str
    source_url: str
    style_tags: list[str]
    negative_tags: list[str]
    params: dict[str, Any]
    rating: dict[Literal["safe", "sensitive"], RatingTags]
    loras: list[PresetLora] = field(default_factory=list)
    img2img: Img2ImgPreset | None = None
    inpaint: InpaintPreset | None = None
    detail: DetailPreset | None = None
    mask_detail: MaskDetailPreset | None = None
    size: PresetSize | None = None
    variation: PresetVariation | None = None


@dataclass(frozen=True)
class PresetCatalog:
    enabled: dict[str, Preset]
    default: str | None


def _load_yaml(path: Path, kind: str, *, layer: str | None = None) -> Any:
    label = layer_label(layer, path)
    try:
        return yaml.safe_load(read_layer_file(path, layer or kind))
    except ValueError as exc:
        raise ValueError(f"cannot read {kind} {label}: {exc}") from exc
    except yaml.YAMLError as exc:
        raise ValueError(f"invalid {kind} {label}: {exc}") from exc


@dataclass(frozen=True)
class PresetDefinitionFile:
    name: str
    definition: PresetDefinition
    layer: str | None
    path: Path


def _load_preset_definitions(
    root: Path, *, layer: str | None = None
) -> dict[str, PresetDefinitionFile]:
    label = layer_label(layer, root)
    if layer is not None:
        require_readable_directory(root, layer)
    elif not root.is_dir():
        raise FileNotFoundError(f"presets directory does not exist: {root}")

    entries = sorted(root.glob("*"))
    unexpected = [
        path.name
        for path in entries
        if not path.is_file()
        or (path.name != "deploy.yaml" and not path.name.endswith(".preset.yaml"))
    ]
    if unexpected:
        names = ", ".join(unexpected)
        raise ValueError(f"unsupported preset file(s) in {label}: {names}")

    definitions: dict[str, PresetDefinitionFile] = {}
    for path in sorted(root.glob("*.preset.yaml")):
        name = path.name.removesuffix(".preset.yaml")
        if _NAME_RE.fullmatch(name) is None:
            raise ValueError(f"invalid preset filename in {label}: {path.name!r}")
        data = _load_yaml(path, "preset", layer=layer)
        try:
            definition = PresetDefinition.model_validate(data)
        except ValidationError as exc:
            layer_context = f" ({layer} directory {root})" if layer else ""
            raise ValueError(f"invalid preset {path}: {exc}{layer_context}") from exc
        definitions[name] = PresetDefinitionFile(
            name=name,
            definition=definition,
            layer=layer,
            path=path,
        )
    return definitions


def load_effective_preset_definitions() -> dict[str, PresetDefinitionFile]:
    """Read preset definitions from the repository and optional user layer."""
    configured_dir = os.environ.get("WAIFU_PRESETS_DIR")
    repository_dir = (
        Path(configured_dir) if configured_dir else repository_root() / "presets"
    )
    user_directory = user_layer_directory()
    definitions = _load_preset_definitions(repository_dir, layer="repository")
    if user_directory is None:
        return definitions

    user_presets_dir = user_directory / "presets"
    try:
        user_presets_dir.stat()
    except FileNotFoundError:
        return definitions
    except OSError as exc:
        raise ValueError(
            f"cannot read user layer directory {user_presets_dir}: {exc.strerror}"
        ) from exc
    user_definitions = _load_preset_definitions(user_presets_dir, layer="user layer")
    for name in definitions.keys() & user_definitions.keys():
        raise ValueError(
            f"preset collision between repository {definitions[name].path} and "
            f"user layer {user_definitions[name].path}: {name}"
        )
    return {**definitions, **user_definitions}


def effective_deploy_config_path(
    explicit_path: Path | None = None,
    *,
    repository_presets_dir: Path | None = None,
) -> Path:
    """Resolve the deployment file using the documented layer precedence."""
    if explicit_path is not None:
        return Path(explicit_path)
    configured_path = os.environ.get("WAIFU_DEPLOY_CONFIG")
    if configured_path:
        return Path(configured_path)
    user_directory = user_layer_directory()
    if user_directory is not None:
        user_deploy = user_directory / "deploy.yaml"
        try:
            user_deploy.stat()
        except FileNotFoundError:
            pass
        except OSError as exc:
            raise ValueError(
                f"cannot inspect user layer file {user_deploy}: {exc.strerror}"
            ) from exc
        else:
            return user_deploy
    if repository_presets_dir is not None:
        return Path(repository_presets_dir) / "deploy.yaml"
    configured_dir = os.environ.get("WAIFU_PRESETS_DIR")
    repository_dir = (
        Path(configured_dir) if configured_dir else repository_root() / "presets"
    )
    return repository_dir / "deploy.yaml"


def _checkpoint_for_workflow(name: str, workflow: Workflow) -> str:
    loaders = [
        node
        for node in workflow.api.values()
        if isinstance(node, dict) and node.get("class_type") == "CheckpointLoaderSimple"
    ]
    if len(loaders) != 1:
        raise ValueError(
            f"workflow {name!r} must have exactly one CheckpointLoaderSimple node"
        )
    inputs = loaders[0].get("inputs")
    checkpoint = inputs.get("ckpt_name") if isinstance(inputs, dict) else None
    if not isinstance(checkpoint, str) or not checkpoint:
        raise ValueError(
            f"workflow {name!r} CheckpointLoaderSimple.ckpt_name must be a filename"
        )
    return checkpoint


def _validate_params(
    name: str,
    definition: PresetDefinition,
    workflow: Workflow,
    *,
    params: dict[str, Any] | None = None,
    workflow_name: str | None = None,
) -> None:
    values = definition.params if params is None else params
    contract_workflow_name = workflow_name or definition.workflow
    for input_name in (VARIATION_SEED_INPUT, VARIATION_STRENGTH_INPUT):
        if input_name in values:
            raise ValueError(
                f"preset {name!r} params.{input_name} is not allowed: the variation "
                "inputs are set for each job, never by a preset"
            )
    unknown = sorted(values.keys() - workflow.contract.inputs.keys())
    if unknown:
        raise ValueError(
            f"preset {name!r} has params not in workflow "
            f"{contract_workflow_name!r}: {', '.join(unknown)}"
        )

    for input_name, value in values.items():
        contract_input = workflow.contract.inputs[input_name]
        expected = contract_input.type
        valid_type = (
            type(value) is int
            if expected == "integer"
            else type(value) in {int, float}
            if expected == "number"
            else isinstance(value, str)
            if expected == "string"
            else type(value) is bool
            if expected == "boolean"
            else False
        )
        if not valid_type or (type(value) is float and not math.isfinite(value)):
            raise ValueError(f"preset {name!r} params.{input_name} must be {expected}")
        if contract_input.min is not None and value < contract_input.min:
            raise ValueError(
                f"preset {name!r} params.{input_name} must be at least "
                f"{contract_input.min}"
            )
        if contract_input.max is not None and value > contract_input.max:
            raise ValueError(
                f"preset {name!r} params.{input_name} must be at most "
                f"{contract_input.max}"
            )


def _detail_preset(
    name: str,
    definition: PresetDefinition,
    registry: dict[str, Workflow],
    checkpoint: str,
    detectors: Callable[[], list[str]],
) -> DetailPreset:
    """Validate a preset's detail workflow as its img2img workflow is validated, and more: it
    must also be combinable with the preset's text-to-image workflow at generate time."""
    workflow_name = definition.detail_workflow
    assert workflow_name is not None
    workflow = registry.get(workflow_name)
    if workflow is None:
        raise ValueError(
            f"preset {name!r} names unknown detail workflow {workflow_name!r}"
        )
    problem = detail_workflow_problem(workflow)
    if problem is not None:
        raise ValueError(f"preset {name!r} detail workflow {workflow_name!r} {problem}")
    if output_link(registry[definition.workflow].api) is None:
        raise ValueError(
            f"preset {name!r} workflow {definition.workflow!r} must show its result in "
            "exactly one PreviewImage to be detailed"
        )
    detail_checkpoint = _checkpoint_for_workflow(workflow_name, workflow)
    if detail_checkpoint != checkpoint:
        raise ValueError(
            f"preset {name!r} detail workflow {workflow_name!r} uses checkpoint "
            f"{detail_checkpoint!r}, not {checkpoint!r}"
        )
    param_names = definition.params.keys() - {"width", "height"}
    missing = sorted(param_names - workflow.contract.inputs.keys())
    if missing:
        raise ValueError(
            f"preset {name!r} detail workflow {workflow_name!r} does not define preset "
            f"params: {', '.join(missing)}"
        )
    params = {
        input_name: value
        for input_name, value in definition.params.items()
        if input_name in param_names
    }
    _validate_params(
        name, definition, workflow, params=params, workflow_name=workflow_name
    )
    detector = workflow.contract.inputs[DETECTOR_INPUT].default
    if detector is not None and detector not in detectors():
        raise ValueError(
            f"preset {name!r} detail workflow {workflow_name!r} detector {detector!r} "
            "is not a detector row with a sha256 in models.lock.yaml from the effective "
            "layers"
        )
    bounds = {
        input_name: {
            "default": workflow.contract.inputs[input_name].default,
            "min": workflow.contract.inputs[input_name].min,
            "max": workflow.contract.inputs[input_name].max,
        }
        for input_name in BOUNDED_INPUTS
    }
    return DetailPreset(
        workflow=workflow_name,
        denoise=bounds["denoise"],
        threshold=bounds["threshold"],
        detector=detector,
        params=params,
    )


def _mask_detail_preset(
    name: str,
    definition: PresetDefinition,
    registry: dict[str, Workflow],
    checkpoint: str,
) -> MaskDetailPreset:
    """Validate a preset's mask detail workflow as its detail workflow is validated, with the
    painted mask in place of the detector."""
    workflow_name = definition.mask_detail_workflow
    assert workflow_name is not None
    if definition.inpaint_workflow is None:
        raise ValueError(
            f"preset {name!r} names mask detail workflow {workflow_name!r} without an "
            "inpaint_workflow: mask detail is an option of Retouch"
        )
    if workflow_name in {
        definition.workflow,
        definition.img2img_workflow,
        definition.inpaint_workflow,
        definition.detail_workflow,
    }:
        raise ValueError(
            f"preset {name!r} mask detail workflow {workflow_name!r} must not be another "
            "of its workflows"
        )
    workflow = registry.get(workflow_name)
    if workflow is None:
        raise ValueError(
            f"preset {name!r} names unknown mask detail workflow {workflow_name!r}"
        )
    problem = mask_detail_workflow_problem(workflow)
    if problem is not None:
        raise ValueError(
            f"preset {name!r} mask detail workflow {workflow_name!r} {problem}"
        )
    mask_detail_checkpoint = _checkpoint_for_workflow(workflow_name, workflow)
    if mask_detail_checkpoint != checkpoint:
        raise ValueError(
            f"preset {name!r} mask detail workflow {workflow_name!r} uses checkpoint "
            f"{mask_detail_checkpoint!r}, not {checkpoint!r}"
        )
    param_names = definition.params.keys() - {"width", "height"}
    missing = sorted(param_names - workflow.contract.inputs.keys())
    if missing:
        raise ValueError(
            f"preset {name!r} mask detail workflow {workflow_name!r} does not define "
            f"preset params: {', '.join(missing)}"
        )
    params = {
        input_name: value
        for input_name, value in definition.params.items()
        if input_name in param_names
    }
    _validate_params(
        name, definition, workflow, params=params, workflow_name=workflow_name
    )

    def bounds(input_name: str) -> dict[str, float | None]:
        item = workflow.contract.inputs[input_name]
        return {"default": item.default, "min": item.min, "max": item.max}

    return MaskDetailPreset(
        workflow=workflow_name,
        denoise=bounds(MASK_DETAIL_BOUNDED_INPUTS[0]),
        crop_factor=bounds(MASK_DETAIL_BOUNDED_INPUTS[1]),
        guide_size=bounds(MASK_DETAIL_BOUNDED_INPUTS[2]),
        feather=(
            bounds(MASK_DETAIL_FEATHER)
            if MASK_DETAIL_FEATHER in workflow.contract.inputs
            else None
        ),
        params=params,
    )


def _img2img_preset(
    name: str,
    definition: PresetDefinition,
    registry: dict[str, Workflow],
    source_label: str,
    checkpoint: str,
) -> Img2ImgPreset:
    """Validate a preset's img2img workflow against the preset's text-to-image checkpoint."""
    assert definition.img2img_workflow is not None
    img2img_workflow_name = definition.img2img_workflow
    img2img_workflow = registry.get(img2img_workflow_name)
    if img2img_workflow is None:
        raise ValueError(
            f"{source_label}: preset {name!r} names unknown img2img workflow "
            f"{img2img_workflow_name!r}"
        )

    image_inputs = [
        input_name
        for input_name, input_definition in img2img_workflow.contract.inputs.items()
        if input_definition.type == "image"
    ]
    if len(image_inputs) != 1:
        raise ValueError(
            f"{source_label}: preset {name!r} img2img workflow "
            f"{img2img_workflow_name!r} must have exactly one image input"
        )
    if "denoise" not in img2img_workflow.contract.inputs:
        raise ValueError(
            f"{source_label}: preset {name!r} img2img workflow "
            f"{img2img_workflow_name!r} must have a denoise input"
        )
    denoise_input = img2img_workflow.contract.inputs["denoise"]
    if denoise_input.type != "number":
        raise ValueError(
            f"{source_label}: preset {name!r} img2img workflow "
            f"{img2img_workflow_name!r} denoise input must have type 'number'"
        )
    if type(denoise_input.default) not in {int, float} or not math.isfinite(
        denoise_input.default
    ):
        raise ValueError(
            f"{source_label}: preset {name!r} img2img workflow "
            f"{img2img_workflow_name!r} denoise input must have a finite "
            "numeric default"
        )
    if denoise_input.min is None:
        raise ValueError(
            f"{source_label}: preset {name!r} img2img workflow "
            f"{img2img_workflow_name!r} denoise input must define min"
        )
    if denoise_input.max is None:
        raise ValueError(
            f"{source_label}: preset {name!r} img2img workflow "
            f"{img2img_workflow_name!r} denoise input must define max"
        )

    try:
        img2img_checkpoint = _checkpoint_for_workflow(
            img2img_workflow_name, img2img_workflow
        )
    except ValueError as exc:
        raise ValueError(f"{source_label}: {exc}") from exc
    if img2img_checkpoint != checkpoint:
        raise ValueError(
            f"{source_label}: preset {name!r} img2img workflow "
            f"{img2img_workflow_name!r} uses checkpoint "
            f"{img2img_checkpoint!r}, not "
            f"{checkpoint!r}"
        )
    img2img_param_names = definition.params.keys() - {"width", "height"}
    missing_img2img_params = sorted(
        img2img_param_names - img2img_workflow.contract.inputs.keys()
    )
    if missing_img2img_params:
        raise ValueError(
            f"{source_label}: preset {name!r} img2img workflow "
            f"{img2img_workflow_name!r} does not define preset params: "
            f"{', '.join(missing_img2img_params)}"
        )

    img2img_params = {
        input_name: value
        for input_name, value in definition.params.items()
        if input_name in img2img_workflow.contract.inputs
        and input_name not in {"width", "height"}
    }
    try:
        _validate_params(
            name,
            definition,
            img2img_workflow,
            params=img2img_params,
            workflow_name=img2img_workflow_name,
        )
    except ValueError as exc:
        raise ValueError(f"{source_label}: {exc}") from exc
    return Img2ImgPreset(
        workflow=img2img_workflow_name,
        denoise={
            "default": denoise_input.default,
            "min": denoise_input.min,
            "max": denoise_input.max,
        },
        params=img2img_params,
    )


def _inpaint_preset(
    name: str,
    definition: PresetDefinition,
    registry: dict[str, Workflow],
    source_label: str,
    checkpoint: str,
) -> InpaintPreset:
    """Validate a preset's inpaint workflow against the preset's text-to-image checkpoint."""
    assert definition.inpaint_workflow is not None
    inpaint_workflow_name = definition.inpaint_workflow
    inpaint_workflow = registry.get(inpaint_workflow_name)
    if inpaint_workflow is None:
        raise ValueError(
            f"{source_label}: preset {name!r} names unknown inpaint workflow "
            f"{inpaint_workflow_name!r}"
        )

    image_inputs = [
        input_name
        for input_name, input_definition in inpaint_workflow.contract.inputs.items()
        if input_definition.type == "image"
    ]
    mask_inputs = [
        input_name
        for input_name, input_definition in inpaint_workflow.contract.inputs.items()
        if input_definition.type == "mask"
    ]
    if image_inputs != ["source_image"]:
        raise ValueError(
            f"{source_label}: preset {name!r} inpaint workflow "
            f"{inpaint_workflow_name!r} must have exactly one image input "
            "named 'source_image'"
        )
    if mask_inputs != ["mask"]:
        raise ValueError(
            f"{source_label}: preset {name!r} inpaint workflow "
            f"{inpaint_workflow_name!r} must have exactly one mask input "
            "named 'mask'"
        )
    if "denoise" not in inpaint_workflow.contract.inputs:
        raise ValueError(
            f"{source_label}: preset {name!r} inpaint workflow "
            f"{inpaint_workflow_name!r} must have a denoise input"
        )
    denoise_input = inpaint_workflow.contract.inputs["denoise"]
    if denoise_input.type != "number":
        raise ValueError(
            f"{source_label}: preset {name!r} inpaint workflow "
            f"{inpaint_workflow_name!r} denoise input must have type 'number'"
        )
    if type(denoise_input.default) not in {int, float} or not math.isfinite(
        denoise_input.default
    ):
        raise ValueError(
            f"{source_label}: preset {name!r} inpaint workflow "
            f"{inpaint_workflow_name!r} denoise input must have a finite "
            "numeric default"
        )
    if denoise_input.min is None:
        raise ValueError(
            f"{source_label}: preset {name!r} inpaint workflow "
            f"{inpaint_workflow_name!r} denoise input must define min"
        )
    if denoise_input.max is None:
        raise ValueError(
            f"{source_label}: preset {name!r} inpaint workflow "
            f"{inpaint_workflow_name!r} denoise input must define max"
        )
    if (
        not math.isfinite(denoise_input.min)
        or not math.isfinite(denoise_input.max)
        or denoise_input.min >= denoise_input.max
        or not denoise_input.min <= denoise_input.default <= denoise_input.max
    ):
        raise ValueError(
            f"{source_label}: preset {name!r} inpaint workflow "
            f"{inpaint_workflow_name!r} denoise input must have finite, "
            "ordered bounds containing its default"
        )

    try:
        inpaint_checkpoint = _checkpoint_for_workflow(
            inpaint_workflow_name, inpaint_workflow
        )
    except ValueError as exc:
        raise ValueError(f"{source_label}: {exc}") from exc
    if inpaint_checkpoint != checkpoint:
        raise ValueError(
            f"{source_label}: preset {name!r} inpaint workflow "
            f"{inpaint_workflow_name!r} uses checkpoint "
            f"{inpaint_checkpoint!r}, not "
            f"{checkpoint!r}"
        )
    inpaint_param_names = definition.params.keys() - {"width", "height"}
    missing_inpaint_params = sorted(
        inpaint_param_names - inpaint_workflow.contract.inputs.keys()
    )
    if missing_inpaint_params:
        raise ValueError(
            f"{source_label}: preset {name!r} inpaint workflow "
            f"{inpaint_workflow_name!r} does not define preset params: "
            f"{', '.join(missing_inpaint_params)}"
        )

    inpaint_params = {
        input_name: value
        for input_name, value in definition.params.items()
        if input_name in inpaint_workflow.contract.inputs
        and input_name not in {"width", "height"}
    }
    try:
        _validate_params(
            name,
            definition,
            inpaint_workflow,
            params=inpaint_params,
            workflow_name=inpaint_workflow_name,
        )
    except ValueError as exc:
        raise ValueError(f"{source_label}: {exc}") from exc
    return InpaintPreset(
        workflow=inpaint_workflow_name,
        denoise={
            "default": denoise_input.default,
            "min": denoise_input.min,
            "max": denoise_input.max,
        },
        params=inpaint_params,
    )


def _preset_loras(
    name: str,
    definition: PresetDefinition,
    registry: dict[str, Workflow],
    source_label: str,
    locked_models: dict[str, ModelLockEntry],
) -> list[PresetLora]:
    """Check a preset's LoRAs against the effective lock and the workflows it names."""
    preset_loras: list[PresetLora] = []
    if definition.loras:
        preset_workflow_names = [definition.workflow]
        if definition.img2img_workflow is not None:
            preset_workflow_names.append(definition.img2img_workflow)
        if definition.inpaint_workflow is not None:
            preset_workflow_names.append(definition.inpaint_workflow)
        if definition.detail_workflow is not None:
            preset_workflow_names.append(definition.detail_workflow)
        if definition.mask_detail_workflow is not None:
            preset_workflow_names.append(definition.mask_detail_workflow)
        for workflow_name in preset_workflow_names:
            selected_workflow = registry[workflow_name]
            if selected_workflow.contract.lora_chain is None:
                raise ValueError(
                    f"{source_label}: preset {name!r} declares loras but workflow "
                    f"{workflow_name!r} has no lora_chain"
                )

    for spec in definition.loras:
        locked_model = locked_models.get(spec.name)
        if locked_model is None:
            raise ValueError(
                f"{source_label}: preset {name!r} LoRA {spec.name!r} is not "
                "in models.lock.yaml from the effective layers"
            )
        if locked_model.kind != "lora":
            raise ValueError(
                f"{source_label}: preset {name!r} LoRA {spec.name!r} must "
                "have kind 'lora' in models.lock.yaml from the effective layers"
            )
        missing_workflows = [
            workflow_name
            for workflow_name in preset_workflow_names
            if workflow_name not in locked_model.required_by
        ]
        if missing_workflows:
            raise ValueError(
                f"{source_label}: preset {name!r} LoRA {spec.name!r} "
                "required_by must list "
                f"workflow(s): {', '.join(missing_workflows)}"
            )
        preset_loras.append(
            PresetLora(
                name=spec.name,
                strength_model=spec.strength_model,
                strength_clip=spec.strength_clip,
                sha256=locked_model.sha256,
                license=locked_model.license,
                source_url=locked_model.source_url,
            )
        )
    return preset_loras


def _preset_size(definition: PresetDefinition, workflow: Workflow) -> PresetSize | None:
    width_input = workflow.contract.inputs.get("width")
    height_input = workflow.contract.inputs.get("height")
    size = None
    if width_input is not None and height_input is not None:
        size = PresetSize(
            width=PresetDimension(
                default=definition.params.get("width", width_input.default),
                min=width_input.min,
                max=width_input.max,
            ),
            height=PresetDimension(
                default=definition.params.get("height", height_input.default),
                min=height_input.min,
                max=height_input.max,
            ),
        )
    return size


def _preset_variation(workflow: Workflow) -> PresetVariation | None:
    variation = None
    variation_seed = workflow.contract.inputs.get(VARIATION_SEED_INPUT)
    variation_strength = workflow.contract.inputs.get(VARIATION_STRENGTH_INPUT)
    if variation_seed is not None and variation_strength is not None:
        variation = PresetVariation(
            seed=PresetDimension(
                default=variation_seed.default,
                min=variation_seed.min,
                max=variation_seed.max,
            ),
            strength=PresetDimension(
                default=variation_strength.default,
                min=variation_strength.min,
                max=variation_strength.max,
            ),
        )
    return variation


def load_presets(
    workflows: dict[str, Workflow] | None = None,
    lock: ModelsLock | None = None,
    presets_dir: Path | None = None,
    deploy_config_path: Path | None = None,
) -> PresetCatalog:
    explicit_presets_dir = Path(presets_dir) if presets_dir is not None else None
    definition_files = (
        _load_preset_definitions(explicit_presets_dir)
        if explicit_presets_dir is not None
        else load_effective_preset_definitions()
    )
    definitions = {name: source.definition for name, source in definition_files.items()}

    deploy_path = effective_deploy_config_path(
        deploy_config_path, repository_presets_dir=explicit_presets_dir
    )
    if deploy_config_path is not None:
        deploy_layer = None
    else:
        user_directory = user_layer_directory()
        if user_directory is not None and deploy_path == user_directory / "deploy.yaml":
            deploy_layer = "user layer"
        elif explicit_presets_dir is not None:
            deploy_layer = None
        else:
            deploy_layer = "repository"
    deploy_data = _load_yaml(deploy_path, "deploy config", layer=deploy_layer)
    try:
        deploy = DeployConfig.model_validate(deploy_data)
    except ValidationError as exc:
        raise ValueError(
            f"invalid deploy config {layer_label(deploy_layer, deploy_path)}: {exc}"
        ) from exc

    missing = sorted(set(deploy.enabled) - definitions.keys())
    if missing:
        raise ValueError(
            f"enabled preset file(s) are missing from the loaded definitions at "
            f"{deploy_path}: {', '.join(missing)}"
        )
    if deploy.default is not None and deploy.default not in deploy.enabled:
        raise ValueError(
            f"default preset {deploy.default!r} is not enabled in {deploy_path}"
        )

    registry = workflows if workflows is not None else load_registry()
    models_lock = lock if lock is not None else load_lock()
    locked_checkpoints = {
        model.filename: model
        for model in models_lock.models
        if model.kind == "checkpoint"
    }
    locked_models = {model.filename: model for model in models_lock.models}
    workflow_names = set(registry)
    workflow_models: dict[str, str] = {}
    validated: dict[str, Preset] = {}
    for name, definition in definitions.items():
        source = definition_files[name]
        source_label = layer_label(source.layer, source.path)
        workflow = registry.get(definition.workflow)
        if workflow is None:
            raise ValueError(
                f"{source_label}: preset {name!r} names unknown workflow "
                f"{definition.workflow!r}"
            )
        if definition.workflow not in workflow_models:
            try:
                checkpoint = _checkpoint_for_workflow(definition.workflow, workflow)
            except ValueError as exc:
                raise ValueError(f"{source_label}: {exc}") from exc
            if checkpoint not in locked_checkpoints:
                raise ValueError(
                    f"{source_label}: preset {name!r} workflow "
                    f"{definition.workflow!r} checkpoint {checkpoint!r} is not in "
                    "models.lock.yaml from the effective layers"
                )
            workflow_models[definition.workflow] = checkpoint
        try:
            _validate_params(name, definition, workflow)
        except ValueError as exc:
            raise ValueError(f"{source_label}: {exc}") from exc
        img2img = None
        if definition.img2img_workflow is not None:
            img2img = _img2img_preset(
                name,
                definition,
                registry,
                source_label,
                workflow_models[definition.workflow],
            )

        inpaint = None
        if definition.inpaint_workflow is not None:
            inpaint = _inpaint_preset(
                name,
                definition,
                registry,
                source_label,
                workflow_models[definition.workflow],
            )

        detail = None
        if definition.detail_workflow is not None:
            try:
                detail = _detail_preset(
                    name,
                    definition,
                    registry,
                    workflow_models[definition.workflow],
                    lambda: registered_detectors(models_lock),
                )
            except ValueError as exc:
                raise ValueError(f"{source_label}: {exc}") from exc

        mask_detail = None
        if definition.mask_detail_workflow is not None:
            try:
                mask_detail = _mask_detail_preset(
                    name, definition, registry, workflow_models[definition.workflow]
                )
            except ValueError as exc:
                raise ValueError(f"{source_label}: {exc}") from exc

        preset_loras = _preset_loras(
            name, definition, registry, source_label, locked_models
        )
        size = _preset_size(definition, workflow)
        variation = _preset_variation(workflow)
        validated[name] = Preset(
            name=name,
            workflow=definition.workflow,
            model=workflow_models[definition.workflow],
            license=locked_checkpoints[workflow_models[definition.workflow]].license,
            source_url=locked_checkpoints[
                workflow_models[definition.workflow]
            ].source_url,
            style_tags=list(definition.style_tags),
            negative_tags=list(definition.negative_tags),
            params=dict(definition.params),
            size=size,
            rating=dict(definition.rating),
            loras=preset_loras,
            img2img=img2img,
            inpaint=inpaint,
            detail=detail,
            mask_detail=mask_detail,
            variation=variation,
        )

    for model in models_lock.models:
        unknown_workflows = set(model.required_by) - workflow_names
        if unknown_workflows:
            raise ValueError(
                f"effective models.lock.yaml entry {model.filename!r} names unknown "
                f"workflow(s): {', '.join(sorted(unknown_workflows))}"
            )
    return PresetCatalog(
        enabled={name: validated[name] for name in deploy.enabled},
        default=deploy.default,
    )
