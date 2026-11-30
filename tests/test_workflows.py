import json
import shutil
import sys
from collections.abc import Callable
from copy import deepcopy
from math import isfinite
from pathlib import Path

import pytest
import yaml
from pydantic import ValidationError
from waifu_api.lora_chain import LoraSpec, apply_lora_chain
from waifu_api.workflows import (
    LoraChain,
    WorkflowContract,
    _validate_api_workflow,
    _validate_contract_inputs,
    load_registry,
)

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "api" / "tests"))
from fakes.definitions import write_synthetic_workflows

WORKFLOWS_DIR = ROOT / "workflows"
REPOSITORY_WORKFLOWS_DIR = ROOT / "workflows"
INPAINT_TEMPLATE_DIR = ROOT / "docs" / "examples" / "checkpoint"
API_WORKFLOW_PATH = WORKFLOWS_DIR / "txt2img-example-model.api.json"
CONTRACT_PATH = WORKFLOWS_DIR / "txt2img-example-model.contract.yaml"


@pytest.fixture(autouse=True)
def _synthetic_workflow_definitions(
    tmp_path_factory: pytest.TempPathFactory, monkeypatch: pytest.MonkeyPatch
):
    workflows = write_synthetic_workflows(
        tmp_path_factory.mktemp("synthetic-workflows")
    )
    module = sys.modules[__name__]
    monkeypatch.setattr(module, "WORKFLOWS_DIR", workflows)
    monkeypatch.setattr(
        module,
        "API_WORKFLOW_PATH",
        workflows / "txt2img-example-model.api.json",
    )
    monkeypatch.setattr(
        module,
        "CONTRACT_PATH",
        workflows / "txt2img-example-model.contract.yaml",
    )


def read_api_workflow() -> dict[str, object]:
    return json.loads(API_WORKFLOW_PATH.read_text())


def test_workflow_files_have_no_ui_layout_keys() -> None:
    registry = load_registry(WORKFLOWS_DIR)
    assert "txt2img-example-model" in registry
    _validate_api_workflow(read_api_workflow())

    ui_sample = {
        "nodes": [{"id": 1, "pos": [0, 0]}],
        "links": [],
    }
    with pytest.raises(ValueError, match="UI-format key"):
        _validate_api_workflow(ui_sample, source="bad sample")


def test_every_node_has_class_type_and_inputs() -> None:
    registry = load_registry(WORKFLOWS_DIR)
    _validate_api_workflow(registry["txt2img-example-model"].api)

    bad_sample = {"1": {"inputs": {}}}
    with pytest.raises(ValueError, match="missing class_type"):
        _validate_api_workflow(bad_sample, source="bad sample")


def test_contract_inputs_resolve_to_nodes(tmp_path: Path) -> None:
    workflow = load_registry(WORKFLOWS_DIR)["txt2img-example-model"]
    _validate_contract_inputs(workflow.api, workflow.contract)

    missing_node_data = workflow.contract.model_dump()
    missing_node_data["inputs"]["bad_node"] = {
        "node": "missing",
        "field": "text",
        "type": "string",
        "default": "",
    }
    missing_node = WorkflowContract.model_validate(missing_node_data)
    with pytest.raises(ValueError, match="references missing node"):
        _validate_contract_inputs(workflow.api, missing_node, source="bad sample")

    missing_field_data = workflow.contract.model_dump()
    missing_field_data["inputs"]["bad_field"] = {
        "node": "2",
        "field": "missing_field",
        "type": "string",
        "default": "",
    }
    missing_field = WorkflowContract.model_validate(missing_field_data)
    with pytest.raises(ValueError, match="references missing field"):
        _validate_contract_inputs(workflow.api, missing_field, source="bad sample")

    loader_bad_dir = tmp_path / "loader-missing-field"
    loader_bad_dir.mkdir()
    (loader_bad_dir / API_WORKFLOW_PATH.name).write_text(API_WORKFLOW_PATH.read_text())
    loader_bad_contract = yaml.safe_load(CONTRACT_PATH.read_text())
    loader_bad_contract["inputs"]["prompt"]["field"] = "missing_field"
    (loader_bad_dir / CONTRACT_PATH.name).write_text(
        yaml.safe_dump(loader_bad_contract)
    )
    with pytest.raises(ValueError, match="references missing field"):
        load_registry(loader_bad_dir)


def test_contract_requires_version(tmp_path: Path) -> None:
    assert "txt2img-example-model" in load_registry(WORKFLOWS_DIR)
    bad_dir = tmp_path / "bad-version"
    bad_dir.mkdir()
    (bad_dir / API_WORKFLOW_PATH.name).write_text(API_WORKFLOW_PATH.read_text())
    contract_data = yaml.safe_load(CONTRACT_PATH.read_text())
    del contract_data["version"]
    (bad_dir / CONTRACT_PATH.name).write_text(yaml.safe_dump(contract_data))

    with pytest.raises(ValueError, match="version"):
        load_registry(bad_dir)


def test_workflows_dir_holds_only_api_json_and_contracts(tmp_path: Path) -> None:
    repository_entries = list(REPOSITORY_WORKFLOWS_DIR.iterdir())
    assert [path.name for path in repository_entries] == [".gitkeep"]
    assert load_registry(REPOSITORY_WORKFLOWS_DIR) == {}

    empty_dir = tmp_path / "empty-workflows"
    empty_dir.mkdir()
    (empty_dir / ".gitkeep").touch()
    assert load_registry(empty_dir) == {}

    entries = list(WORKFLOWS_DIR.iterdir())
    assert all(
        path.is_file() and path.name.endswith((".api.json", ".contract.yaml"))
        for path in entries
    )
    api_names = {
        path.name.removesuffix(".api.json")
        for path in entries
        if path.name.endswith(".api.json")
    }
    contract_names = {
        path.name.removesuffix(".contract.yaml")
        for path in entries
        if path.name.endswith(".contract.yaml")
    }
    assert api_names == contract_names
    assert "txt2img-example-model" in load_registry(WORKFLOWS_DIR)

    bad_dir = tmp_path / "stray-file"
    bad_dir.mkdir()
    (bad_dir / "foo.json").write_text("{}")
    with pytest.raises(ValueError, match="unsupported workflow file"):
        load_registry(bad_dir)


@pytest.mark.parametrize(
    "name",
    [
        "txt2img-example-model",
        "img2img-example-model",
    ],
)
def test_workflows_use_temporary_preview_images(name) -> None:
    workflow = load_registry(WORKFLOWS_DIR)[name]
    assert workflow.api["7"] == {
        "class_type": "PreviewImage",
        "inputs": {"images": ["6", 0]},
    }, "workflow output must be PreviewImage without filename_prefix"
    assert workflow.contract.version == 2


@pytest.mark.parametrize(
    ("name", "txt2img_name", "checkpoint"),
    [
        (
            "img2img-example-model",
            "txt2img-example-model",
            "example-model.safetensors",
        ),
    ],
)
def test_img2img_workflows_have_source_graph_and_contract(
    name: str, txt2img_name: str, checkpoint: str
) -> None:
    registry = load_registry(WORKFLOWS_DIR)
    workflow = registry[name]
    assert workflow.contract.version == registry[txt2img_name].contract.version == 2
    assert workflow.contract.lora_chain == registry[txt2img_name].contract.lora_chain

    assert set(workflow.contract.inputs) == {
        "prompt",
        "negative_prompt",
        "seed",
        "steps",
        "cfg",
        "denoise",
        "source_image",
    }
    assert "width" not in workflow.contract.inputs
    assert "height" not in workflow.contract.inputs
    denoise = workflow.contract.inputs["denoise"]
    assert (denoise.default, denoise.min, denoise.max) == (0.6, 0.05, 1.0)
    source_image = workflow.contract.inputs["source_image"]
    assert (
        source_image.node,
        source_image.field,
        source_image.type,
        source_image.default,
    ) == (
        "9",
        "image",
        "image",
        None,
    )

    api = workflow.api
    assert api["1"]["inputs"]["ckpt_name"] == checkpoint
    assert api["1"] == registry[txt2img_name].api["1"]
    assert api["2"]["class_type"] == "CLIPTextEncode"
    assert api["3"]["class_type"] == "CLIPTextEncode"
    assert api["5"]["class_type"] == "KSampler"
    assert api["5"]["inputs"]["sampler_name"] == "euler_ancestral"
    assert api["5"]["inputs"]["scheduler"] == "normal"
    assert api["5"]["inputs"]["denoise"] == 0.6
    assert api["5"]["inputs"]["latent_image"] == ["4", 0]
    assert api["6"]["class_type"] == "VAEDecode"
    assert api["6"]["inputs"]["samples"] == ["5", 0]
    assert api["7"] == {
        "class_type": "PreviewImage",
        "inputs": {"images": ["6", 0]},
    }
    assert api["9"] == {"class_type": "LoadImage", "inputs": {"image": ""}}
    assert api["10"] == {
        "class_type": "ImageScaleToTotalPixels",
        "inputs": {
            "image": ["9", 0],
            "upscale_method": "lanczos",
            "megapixels": 1.0,
            "resolution_steps": 8,
        },
    }
    assert api["4"] == {
        "class_type": "VAEEncode",
        "inputs": {"pixels": ["10", 0], "vae": ["1", 2]},
    }
    assert all(node["class_type"] != "EmptyLatentImage" for node in api.values())

    assert api["2"]["inputs"]["clip"] == ["8", 0]
    assert api["3"]["inputs"]["clip"] == ["8", 0]


@pytest.mark.parametrize("lora_count", [0, 1])
def test_inpaint_template_graph_shares_the_mask_for_sampling_and_compositing(
    tmp_path: Path, lora_count: int
) -> None:
    workflow_dir = tmp_path / "inpaint-workflows"
    workflow_dir.mkdir()
    for suffix in ("api.json", "contract.yaml"):
        shutil.copy(INPAINT_TEMPLATE_DIR / f"inpaint-my-model.{suffix}", workflow_dir)
    workflow = load_registry(workflow_dir)["inpaint-my-model"]
    api = workflow.api
    contract = workflow.contract

    assert contract.version == 2
    assert set(contract.inputs) == {
        "prompt",
        "negative_prompt",
        "seed",
        "steps",
        "cfg",
        "denoise",
        "source_image",
        "mask",
    }
    assert "width" not in contract.inputs and "height" not in contract.inputs
    assert (
        contract.inputs["denoise"].default,
        contract.inputs["denoise"].min,
        contract.inputs["denoise"].max,
    ) == (0.7, 0.05, 1.0)
    assert contract.inputs["source_image"].type == "image"
    assert contract.inputs["mask"].type == "mask"

    assert api["1"]["class_type"] == "CheckpointLoaderSimple"
    assert api["2"]["class_type"] == api["3"]["class_type"] == "CLIPTextEncode"
    assert api["9"]["class_type"] == "LoadImage"
    assert api["10"]["class_type"] == "ImageScaleToTotalPixels"
    assert api["10"]["inputs"]["image"] == ["9", 0]
    assert api["10"]["inputs"]["upscale_method"] == "lanczos"
    assert api["11"]["class_type"] == "LoadImageMask"
    assert api["11"]["inputs"]["channel"] == "red"
    assert api["12"] == {"class_type": "MaskToImage", "inputs": {"mask": ["11", 0]}}
    assert api["13"]["class_type"] == "ImageScaleToTotalPixels"
    assert api["13"]["inputs"]["image"] == ["12", 0]
    assert api["13"]["inputs"]["upscale_method"] == "bilinear"
    assert api["14"] == {
        "class_type": "ImageToMask",
        "inputs": {"image": ["13", 0], "channel": "red"},
    }
    assert api["4"]["inputs"] == {"pixels": ["10", 0], "vae": ["1", 2]}
    assert api["15"]["inputs"] == {"samples": ["4", 0], "mask": ["14", 0]}
    assert api["16"] == {
        "class_type": "DifferentialDiffusion",
        "inputs": {"model": ["1", 0]},
    }
    assert api["5"]["inputs"]["model"] == ["16", 0]
    assert api["5"]["inputs"]["latent_image"] == ["15", 0]
    assert api["5"]["inputs"]["denoise"] == 0.7
    assert api["6"]["inputs"]["samples"] == ["5", 0]
    assert api["17"]["inputs"]["destination"] == ["10", 0]
    assert api["17"]["inputs"]["source"] == ["6", 0]
    assert api["17"]["inputs"]["mask"] == api["15"]["inputs"]["mask"] == ["14", 0]
    assert api["17"]["inputs"]["x"] == api["17"]["inputs"]["y"] == 0
    assert api["7"] == {
        "class_type": "PreviewImage",
        "inputs": {"images": ["17", 0]},
    }

    chain = contract.lora_chain
    assert chain is not None
    assert chain.model_source == ("1", 0)
    assert chain.model_targets[0].node == "16"
    assert chain.model_targets[0].field == "model"
    assert [(target.node, target.field) for target in chain.clip_targets] == [
        ("2", "clip"),
        ("3", "clip"),
    ]
    loras = make_loras(lora_count)
    prompt = apply_lora_chain(api, chain, loras)
    assert_lora_chain_shape(prompt, chain, loras)
    assert_prompt_integrity(prompt)
    if not loras:
        assert prompt == api
    assert prompt["14"]["inputs"]["image"] == ["13", 0]
    assert prompt["15"]["inputs"]["mask"] == prompt["17"]["inputs"]["mask"]
    if loras:
        loader_ids = [
            node_id
            for node_id, node in prompt.items()
            if node["class_type"] == "LoraLoader"
        ]
        assert prompt["16"]["inputs"]["model"] == [loader_ids[-1], 0]
        assert prompt["2"]["inputs"]["clip"] == [loader_ids[-1], 1]


LORA_WORKFLOW_NAMES = (
    "txt2img-example-model",
    "img2img-example-model",
)
LORA_CHAIN_MEMBERSHIP = {
    "txt2img-example-model": True,
    "img2img-example-model": True,
}
LORA_COUNTS = (0, 1, 2, 4)
OUTPUT_COUNTS = {
    "CheckpointLoaderSimple": 3,
    "CLIPSetLastLayer": 1,
    "CLIPTextEncode": 1,
    "EmptyLatentImage": 1,
    "KSampler": 1,
    "LoraLoader": 2,
    "LoadImage": 1,
    "LoadImageMask": 1,
    "MaskToImage": 1,
    "ImageToMask": 1,
    "ImageScaleToTotalPixels": 1,
    "VAEEncode": 1,
    "VAEDecode": 1,
    "DifferentialDiffusion": 1,
    "SetLatentNoiseMask": 1,
    "ImageCompositeMasked": 1,
    "PreviewImage": 0,
    "UltralyticsDetectorProvider": 2,
    "BboxDetectorSEGS": 1,
    "DetailerForEach": 1,
    "MaskToSEGS": 1,
}


def make_loras(count: int) -> list[LoraSpec]:
    return [
        LoraSpec(
            name=f"lora-{index}.safetensors",
            strength_model=0.5 + index / 10,
            strength_clip=0.6 + index / 10,
        )
        for index in range(count)
    ]


def is_link(value: object) -> bool:
    return (
        isinstance(value, list)
        and len(value) == 2
        and isinstance(value[0], str)
        and isinstance(value[1], int)
        and not isinstance(value[1], bool)
    )


def assert_prompt_integrity(
    prompt: dict[str, object], sampler: str = "KSampler"
) -> None:
    dependencies: dict[str, list[str]] = {node_id: [] for node_id in prompt}
    for node_id, node in prompt.items():
        assert isinstance(node, dict)
        for value in node["inputs"].values():
            if not is_link(value):
                continue
            source_id, slot = value
            assert source_id in prompt
            assert 0 <= slot < OUTPUT_COUNTS[prompt[source_id]["class_type"]]
            dependencies[node_id].append(source_id)

    state: dict[str, int] = {}

    def visit(node_id: str) -> None:
        if state.get(node_id) == 1:
            raise AssertionError(f"workflow graph has a cycle at node {node_id}")
        if state.get(node_id) == 2:
            return
        state[node_id] = 1
        for source_id in dependencies[node_id]:
            visit(source_id)
        state[node_id] = 2

    for node_id in prompt:
        visit(node_id)

    loader_ids = {
        node_id
        for node_id, node in prompt.items()
        if node["class_type"] == "LoraLoader"
    }
    for node_id in loader_ids:
        inputs = prompt[node_id]["inputs"]
        assert set(inputs) == {
            "model",
            "clip",
            "lora_name",
            "strength_model",
            "strength_clip",
        }
        assert is_link(inputs["model"])
        assert is_link(inputs["clip"])
        assert isinstance(inputs["lora_name"], str)
        assert inputs["lora_name"].endswith(".safetensors")
        for strength_name in ("strength_model", "strength_clip"):
            strength = inputs[strength_name]
            assert isinstance(strength, (int, float)) and not isinstance(strength, bool)
            assert isfinite(strength) and 0 <= strength <= 2
        assert inputs["strength_model"] > 0 or inputs["strength_clip"] > 0

    sampler_ids = [
        node_id for node_id, node in prompt.items() if node["class_type"] == sampler
    ]
    assert len(sampler_ids) == 1
    sampler_model = prompt[sampler_ids[0]]["inputs"]["model"]
    model_path_loaders: set[str] = set()

    def visit_model(link: list[object]) -> None:
        node_id = link[0]
        node = prompt[node_id]
        if node["class_type"] == "LoraLoader":
            model_path_loaders.add(node_id)
            visit_model(node["inputs"]["model"])
        elif node["class_type"] == "DifferentialDiffusion":
            visit_model(node["inputs"]["model"])

    visit_model(sampler_model)
    assert model_path_loaders == loader_ids


def assert_lora_chain_shape(
    prompt: dict[str, object], chain: LoraChain, loras: list[LoraSpec]
) -> None:
    loader_ids = sorted(
        (
            node_id
            for node_id, node in prompt.items()
            if node["class_type"] == "LoraLoader"
        ),
        key=int,
    )
    assert len(loader_ids) == len(loras)
    previous_model = list(chain.model_source)
    previous_clip = list(chain.clip_source)
    for node_id, lora in zip(loader_ids, loras, strict=True):
        assert prompt[node_id] == {
            "class_type": "LoraLoader",
            "inputs": {
                "model": previous_model,
                "clip": previous_clip,
                "lora_name": lora.name,
                "strength_model": lora.strength_model,
                "strength_clip": lora.strength_clip,
            },
        }
        previous_model = [node_id, 0]
        previous_clip = [node_id, 1]

    if loras:
        for target in chain.model_targets:
            assert prompt[target.node]["inputs"][target.field] == previous_model
        for target in chain.clip_targets:
            assert prompt[target.node]["inputs"][target.field] == previous_clip


@pytest.mark.parametrize("name", LORA_WORKFLOW_NAMES)
@pytest.mark.parametrize("count", LORA_COUNTS)
def test_lora_chain_prompts_are_integral_for_each_workflow_and_size(
    name: str, count: int
) -> None:
    workflow = load_registry(WORKFLOWS_DIR)[name]
    assert workflow.contract.lora_chain is not None
    loras = make_loras(count)
    prompt = apply_lora_chain(workflow.api, workflow.contract.lora_chain, loras)
    assert_lora_chain_shape(prompt, workflow.contract.lora_chain, loras)
    assert_prompt_integrity(prompt)


def test_lora_chain_membership_is_declared_per_workflow() -> None:
    registry = load_registry(WORKFLOWS_DIR)
    assert {
        name: registry[name].contract.lora_chain is not None
        for name in LORA_CHAIN_MEMBERSHIP
    } == LORA_CHAIN_MEMBERSHIP


@pytest.mark.parametrize("name", LORA_WORKFLOW_NAMES)
def test_lora_chain_zero_loras_equals_workflow_graph(name: str) -> None:
    workflow = load_registry(WORKFLOWS_DIR)[name]
    assert workflow.contract.lora_chain is not None
    original_api = deepcopy(workflow.api)

    prompt = apply_lora_chain(workflow.api, workflow.contract.lora_chain, [])

    assert prompt == original_api
    assert workflow.api == original_api


def write_clip_skip_workflow_fixture(tmp_path: Path) -> Path:
    source_name = "txt2img-example-model"
    api = json.loads((WORKFLOWS_DIR / f"{source_name}.api.json").read_text())
    contract = yaml.safe_load(
        (WORKFLOWS_DIR / f"{source_name}.contract.yaml").read_text()
    )
    api["8"] = {
        "class_type": "CLIPSetLastLayer",
        "inputs": {"stop_at_clip_layer": -2, "clip": ["1", 1]},
    }
    api["2"]["inputs"]["clip"] = ["8", 0]
    api["3"]["inputs"]["clip"] = ["8", 0]
    contract["lora_chain"]["clip_targets"] = [{"node": "8", "field": "clip"}]
    (tmp_path / "synthetic.api.json").write_text(json.dumps(api))
    (tmp_path / "synthetic.contract.yaml").write_text(yaml.safe_dump(contract))
    return tmp_path


def test_clip_skip_lora_chain_targets_skip_node_and_feeds_encoders(
    tmp_path: Path,
) -> None:
    workflow_dir = write_clip_skip_workflow_fixture(tmp_path)
    workflow = load_registry(workflow_dir)["synthetic"]
    assert workflow.api["8"] == {
        "class_type": "CLIPSetLastLayer",
        "inputs": {"stop_at_clip_layer": -2, "clip": ["1", 1]},
    }
    assert workflow.api["2"]["inputs"]["clip"] == ["8", 0]
    assert workflow.api["3"]["inputs"]["clip"] == ["8", 0]
    chain = workflow.contract.lora_chain
    assert chain is not None
    assert [(target.node, target.field) for target in chain.clip_targets] == [
        ("8", "clip")
    ]

    loras = make_loras(2)
    prompt = apply_lora_chain(workflow.api, chain, loras)
    assert_lora_chain_shape(prompt, chain, loras)
    assert_prompt_integrity(prompt)
    assert prompt["8"]["inputs"]["clip"] == ["10", 1]
    assert prompt["2"]["inputs"]["clip"] == ["8", 0]
    assert prompt["3"]["inputs"]["clip"] == ["8", 0]

    mutated_dir = tmp_path / "bypassed-clip-skip"
    mutated_dir.mkdir()
    mutated_api = deepcopy(workflow.api)
    mutated_api["2"]["inputs"]["clip"] = ["1", 1]
    (mutated_dir / "synthetic.api.json").write_text(json.dumps(mutated_api))
    (mutated_dir / "synthetic.contract.yaml").write_text(
        (workflow_dir / "synthetic.contract.yaml").read_text()
    )
    with pytest.raises(ValueError, match="undeclared clip source consumer 2.clip"):
        load_registry(mutated_dir)


def test_lora_chain_allocates_ids_after_numeric_nodes_and_is_stable() -> None:
    workflow = load_registry(WORKFLOWS_DIR)["txt2img-example-model"]
    assert workflow.contract.lora_chain is not None
    api = deepcopy(workflow.api)
    api["11"] = {"class_type": "Detached", "inputs": {}}
    api["12"] = {"class_type": "Detached", "inputs": {}}
    api["²"] = {"class_type": "Detached", "inputs": {}}
    loras = make_loras(2)

    first = apply_lora_chain(api, workflow.contract.lora_chain, loras)
    second = apply_lora_chain(api, workflow.contract.lora_chain, loras)

    assert first == second
    assert first["11"] == api["11"]
    assert first["12"] == api["12"]
    assert first["²"] == api["²"]
    assert first["13"]["class_type"] == "LoraLoader"
    assert first["14"]["class_type"] == "LoraLoader"
    assert "11" not in {"13", "14"} and "12" not in {"13", "14"}


def test_lora_chain_does_not_mutate_api_chain_or_specs() -> None:
    workflow = load_registry(WORKFLOWS_DIR)["txt2img-example-model"]
    assert workflow.contract.lora_chain is not None
    api_before = deepcopy(workflow.api)
    chain_before = workflow.contract.lora_chain.model_dump()
    loras = make_loras(2)
    loras_before = [lora.model_dump() for lora in loras]

    result = apply_lora_chain(workflow.api, workflow.contract.lora_chain, loras)
    result["1"]["inputs"]["ckpt_name"] = "changed.safetensors"

    assert workflow.api == api_before
    assert workflow.contract.lora_chain.model_dump() == chain_before
    assert [lora.model_dump() for lora in loras] == loras_before


@pytest.mark.parametrize(
    "values",
    [
        {"name": ""},
        {"name": "folder/lora.safetensors"},
        {"name": "folder\\lora.safetensors"},
        {"name": ".hidden.safetensors"},
        {"name": "bad\0name.safetensors"},
        {"name": "lora.ckpt"},
        {"name": "lora.safetensors", "strength_model": True},
        {"name": "lora.safetensors", "strength_model": "1.0"},
        {"name": "lora.safetensors", "strength_model": float("nan")},
        {"name": "lora.safetensors", "strength_model": 2.01},
        {"name": "lora.safetensors", "strength_model": 0, "strength_clip": 0},
        {"name": "lora.safetensors", "strength_model": -0.01},
    ],
)
def test_lora_spec_rejects_invalid_names_and_strengths(
    values: dict[str, object],
) -> None:
    with pytest.raises(ValidationError):
        LoraSpec(**values)


def test_lora_spec_rejects_extra_fields() -> None:
    with pytest.raises(ValidationError, match="Extra inputs are not permitted"):
        LoraSpec(name="lora.safetensors", unexpected=True)


def test_lora_spec_accepts_defaults_and_inclusive_strength_bounds() -> None:
    assert LoraSpec(name="default.safetensors").strength_model == 1.0
    assert (
        LoraSpec(
            name="integer-strength.safetensors", strength_model=1, strength_clip=0
        ).strength_model
        == 1.0
    )
    assert (
        LoraSpec(
            name="bounds.safetensors", strength_model=0.0, strength_clip=2.0
        ).strength_clip
        == 2.0
    )
    assert (
        LoraSpec(
            name="bounds.safetensors", strength_model=2.0, strength_clip=0.0
        ).strength_model
        == 2.0
    )


def write_mutated_chain_fixture(
    tmp_path: Path,
    *,
    contract_mutation: Callable[[dict[str, object]], None] | None = None,
    api_mutation: Callable[[dict[str, object]], None] | None = None,
) -> Path:
    api_name = "txt2img-example-model.api.json"
    contract_name = "txt2img-example-model.contract.yaml"
    api = json.loads((WORKFLOWS_DIR / api_name).read_text())
    contract = yaml.safe_load((WORKFLOWS_DIR / contract_name).read_text())
    if contract_mutation is not None:
        contract_mutation(contract)
    if api_mutation is not None:
        api_mutation(api)
    (tmp_path / api_name).write_text(json.dumps(api))
    (tmp_path / contract_name).write_text(yaml.safe_dump(contract))
    return tmp_path


@pytest.mark.parametrize("kind", ["source", "target"])
def test_lora_chain_rejects_missing_source_or_target_node(
    tmp_path: Path, kind: str
) -> None:
    def mutate(contract: dict[str, object]) -> None:
        chain = contract["lora_chain"]
        if kind == "source":
            chain["model_source"] = ["missing", 0]
        else:
            chain["model_targets"][0]["node"] = "missing"

    write_mutated_chain_fixture(tmp_path, contract_mutation=mutate)
    with pytest.raises(ValueError, match="lora_chain.*missing node"):
        load_registry(tmp_path)


def test_lora_chain_rejects_missing_target_field(tmp_path: Path) -> None:
    def mutate(contract: dict[str, object]) -> None:
        contract["lora_chain"]["model_targets"][0]["field"] = "missing"

    write_mutated_chain_fixture(tmp_path, contract_mutation=mutate)
    with pytest.raises(ValueError, match="lora_chain.*missing field"):
        load_registry(tmp_path)


def test_lora_chain_rejects_target_that_reads_another_source(tmp_path: Path) -> None:
    def mutate(api: dict[str, object]) -> None:
        api["5"]["inputs"]["model"] = ["2", 0]

    write_mutated_chain_fixture(tmp_path, api_mutation=mutate)
    with pytest.raises(ValueError, match="lora_chain model_target.*must read"):
        load_registry(tmp_path)


def test_lora_chain_rejects_undeclared_source_consumer(tmp_path: Path) -> None:
    def mutate(api: dict[str, object]) -> None:
        api["11"] = {"class_type": "KSampler", "inputs": {"model": ["1", 0]}}

    write_mutated_chain_fixture(tmp_path, api_mutation=mutate)
    with pytest.raises(ValueError, match="undeclared model source consumer 11.model"):
        load_registry(tmp_path)


def test_lora_chain_rejects_undeclared_clip_source_consumer(tmp_path: Path) -> None:
    def mutate(api: dict[str, object]) -> None:
        api["11"] = {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": "extra", "clip": ["1", 1]},
        }

    write_mutated_chain_fixture(tmp_path, api_mutation=mutate)
    with pytest.raises(ValueError, match="undeclared clip source consumer 11.clip"):
        load_registry(tmp_path)


@pytest.mark.parametrize(
    ("source_kind", "wrong_slot", "expected_slot"),
    [("model", 3, 0), ("clip", 3, 1)],
)
def test_lora_chain_requires_checkpoint_source_slots(
    tmp_path: Path, source_kind: str, wrong_slot: int, expected_slot: int
) -> None:
    def mutate(contract: dict[str, object]) -> None:
        contract["lora_chain"][f"{source_kind}_source"][1] = wrong_slot

    def mutate_targets(api: dict[str, object]) -> None:
        chain = yaml.safe_load(
            (WORKFLOWS_DIR / "txt2img-example-model.contract.yaml").read_text()
        )["lora_chain"]
        for target in chain[f"{source_kind}_targets"]:
            api[target["node"]]["inputs"][target["field"]] = ["1", wrong_slot]

    write_mutated_chain_fixture(
        tmp_path, contract_mutation=mutate, api_mutation=mutate_targets
    )
    contract_path = tmp_path / "txt2img-example-model.contract.yaml"
    with pytest.raises(ValueError) as exc_info:
        load_registry(tmp_path)

    message = str(exc_info.value)
    assert str(contract_path) in message
    assert f"{source_kind}_source" in message
    assert f"output slot {expected_slot}" in message
    assert f"got slot {wrong_slot}" in message


@pytest.mark.parametrize("target_kind", ["model_targets", "clip_targets"])
def test_lora_chain_rejects_empty_target_lists(
    tmp_path: Path, target_kind: str
) -> None:
    def mutate(contract: dict[str, object]) -> None:
        contract["lora_chain"][target_kind] = []

    write_mutated_chain_fixture(tmp_path, contract_mutation=mutate)
    with pytest.raises(ValueError, match=f"lora_chain {target_kind} must not be empty"):
        load_registry(tmp_path)


def test_lora_chain_requires_checkpoint_loader_sources(tmp_path: Path) -> None:
    def mutate(api: dict[str, object]) -> None:
        api["1"]["class_type"] = "OtherLoader"

    write_mutated_chain_fixture(tmp_path, api_mutation=mutate)
    with pytest.raises(
        ValueError, match="lora_chain model_source.*CheckpointLoaderSimple"
    ):
        load_registry(tmp_path)


def test_lora_chain_rejects_extra_nested_contract_keys(tmp_path: Path) -> None:
    def mutate(contract: dict[str, object]) -> None:
        contract["lora_chain"]["model_targtes"] = []

    write_mutated_chain_fixture(tmp_path, contract_mutation=mutate)
    with pytest.raises(ValueError, match="Extra inputs are not permitted"):
        load_registry(tmp_path)


def test_lora_loaders_are_absent_from_workflow_files() -> None:
    for path in WORKFLOWS_DIR.glob("*.api.json"):
        workflow = json.loads(path.read_text())
        assert all(
            node["class_type"] != "LoraLoader" and "lora_name" not in node["inputs"]
            for node in workflow.values()
        ), path.name


@pytest.mark.parametrize("lora_count", [0, 1])
def test_detail_template_detects_regions_and_details_them_into_a_preview(
    tmp_path: Path, lora_count: int
) -> None:
    workflow_dir = tmp_path / "detail-workflows"
    workflow_dir.mkdir()
    for suffix in ("api.json", "contract.yaml"):
        shutil.copy(INPAINT_TEMPLATE_DIR / f"detail-my-model.{suffix}", workflow_dir)
    workflow = load_registry(workflow_dir)["detail-my-model"]
    api = workflow.api
    contract = workflow.contract

    assert contract.version == 2
    assert {
        name: (item.node, item.field, item.type, item.default, item.min, item.max)
        for name, item in contract.inputs.items()
    } == {
        "prompt": ("2", "text", "string", "", None, None),
        "negative_prompt": ("3", "text", "string", "", None, None),
        "seed": ("6", "seed", "integer", 0, 0, 18446744073709551615),
        "steps": ("6", "steps", "integer", 20, 1, 100),
        "cfg": ("6", "cfg", "number", 7.0, 1.0, 30.0),
        "denoise": ("6", "denoise", "number", 0.4, 0.05, 1.0),
        "source_image": ("9", "image", "image", None, None, None),
        "detector": ("4", "model_name", "detector", None, None, None),
        "threshold": ("5", "threshold", "number", 0.5, 0.05, 1.0),
        "crop_factor": ("5", "crop_factor", "number", 3.0, 1.0, 10.0),
        "guide_size": ("6", "guide_size", "integer", 512, 64, 2048),
    }
    _validate_contract_inputs(api, contract)

    assert api["1"]["class_type"] == "CheckpointLoaderSimple"
    assert api["2"]["class_type"] == api["3"]["class_type"] == "CLIPTextEncode"
    assert api["9"] == {"class_type": "LoadImage", "inputs": {"image": ""}}
    assert api["4"] == {
        "class_type": "UltralyticsDetectorProvider",
        "inputs": {"model_name": ""},
    }
    assert api["5"]["class_type"] == "BboxDetectorSEGS"
    assert api["5"]["inputs"]["bbox_detector"] == ["4", 0]
    assert api["5"]["inputs"]["image"] == ["9", 0]
    detailer = api["6"]
    assert detailer["class_type"] == "DetailerForEach"
    assert detailer["inputs"]["image"] == ["9", 0]
    assert detailer["inputs"]["segs"] == ["5", 0]
    assert detailer["inputs"]["model"] == ["1", 0]
    assert detailer["inputs"]["clip"] == ["1", 1]
    assert detailer["inputs"]["vae"] == ["1", 2]
    assert detailer["inputs"]["positive"] == ["2", 0]
    assert detailer["inputs"]["negative"] == ["3", 0]
    assert detailer["inputs"]["max_size"] == 1024
    assert detailer["inputs"]["guide_size_for"] is True
    assert api["7"] == {"class_type": "PreviewImage", "inputs": {"images": ["6", 0]}}
    assert sorted(api) == ["1", "2", "3", "4", "5", "6", "7", "9"]

    chain = contract.lora_chain
    assert chain is not None
    assert [(t.node, t.field) for t in chain.model_targets] == [("6", "model")]
    assert [(t.node, t.field) for t in chain.clip_targets] == [
        ("2", "clip"),
        ("3", "clip"),
        ("6", "clip"),
    ]
    loras = make_loras(lora_count)
    prompt = apply_lora_chain(api, chain, loras)
    assert_lora_chain_shape(prompt, chain, loras)
    assert_prompt_integrity(prompt, sampler="DetailerForEach")
    if not loras:
        assert prompt == api


@pytest.mark.parametrize("lora_count", [0, 1])
def test_mask_detail_template_redraws_the_masked_area_into_a_preview(
    tmp_path: Path, lora_count: int
) -> None:
    workflow_dir = tmp_path / "mask-detail-workflows"
    workflow_dir.mkdir()
    for suffix in ("api.json", "contract.yaml"):
        shutil.copy(
            INPAINT_TEMPLATE_DIR / f"mask-detail-my-model.{suffix}", workflow_dir
        )
    workflow = load_registry(workflow_dir)["mask-detail-my-model"]
    api = workflow.api
    contract = workflow.contract

    assert contract.version == 2
    assert {
        name: (item.node, item.field, item.type, item.default, item.min, item.max)
        for name, item in contract.inputs.items()
    } == {
        "prompt": ("2", "text", "string", "", None, None),
        "negative_prompt": ("3", "text", "string", "", None, None),
        "seed": ("6", "seed", "integer", 0, 0, 18446744073709551615),
        "steps": ("6", "steps", "integer", 20, 1, 100),
        "cfg": ("6", "cfg", "number", 7.0, 1.0, 30.0),
        "denoise": ("6", "denoise", "number", 0.5, 0.05, 1.0),
        "source_image": ("9", "image", "image", None, None, None),
        "mask": ("11", "image", "mask", None, None, None),
        "crop_factor": ("5", "crop_factor", "number", 3.0, 1.0, 10.0),
        "guide_size": ("6", "guide_size", "integer", 512, 64, 2048),
        "feather": ("6", "feather", "integer", 5, 0, 100),
    }
    _validate_contract_inputs(api, contract)

    assert api["1"]["class_type"] == "CheckpointLoaderSimple"
    assert api["2"]["class_type"] == api["3"]["class_type"] == "CLIPTextEncode"
    assert api["9"] == {"class_type": "LoadImage", "inputs": {"image": ""}}
    assert api["11"] == {
        "class_type": "LoadImageMask",
        "inputs": {"image": "", "channel": "red"},
    }
    # The painted mask is the region: each separate area is its own segment, with its context.
    assert api["5"] == {
        "class_type": "MaskToSEGS",
        "inputs": {
            "mask": ["11", 0],
            "combined": False,
            "crop_factor": 3.0,
            "bbox_fill": False,
            "drop_size": 10,
            "contour_fill": False,
        },
    }
    detailer = api["6"]
    assert detailer["class_type"] == "DetailerForEach"
    assert detailer["inputs"]["image"] == ["9", 0]
    assert detailer["inputs"]["segs"] == ["5", 0]
    assert detailer["inputs"]["model"] == ["1", 0]
    assert detailer["inputs"]["clip"] == ["1", 1]
    assert detailer["inputs"]["vae"] == ["1", 2]
    assert detailer["inputs"]["positive"] == ["2", 0]
    assert detailer["inputs"]["negative"] == ["3", 0]
    assert detailer["inputs"]["max_size"] == 1024
    assert detailer["inputs"]["guide_size_for"] is True
    assert api["7"] == {"class_type": "PreviewImage", "inputs": {"images": ["6", 0]}}
    assert sorted(api) == ["1", "11", "2", "3", "5", "6", "7", "9"]
    assert not any(
        node["class_type"] == "UltralyticsDetectorProvider" for node in api.values()
    )

    chain = contract.lora_chain
    assert chain is not None
    assert [(t.node, t.field) for t in chain.model_targets] == [("6", "model")]
    assert [(t.node, t.field) for t in chain.clip_targets] == [
        ("2", "clip"),
        ("3", "clip"),
        ("6", "clip"),
    ]
    loras = make_loras(lora_count)
    prompt = apply_lora_chain(api, chain, loras)
    assert_lora_chain_shape(prompt, chain, loras)
    assert_prompt_integrity(prompt, sampler="DetailerForEach")
    if not loras:
        assert prompt == api
