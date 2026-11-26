from __future__ import annotations

import copy
import json
import shutil
from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient
from pydantic import ValidationError
from waifu_api.app import create_app
from waifu_api.comfyui import ComfyUIBackend
from waifu_api.images import ImageStore
from waifu_api.jobs import JobService
from waifu_api.models_lock import load_lock
from waifu_api.presets import load_presets
from waifu_api.store import SqliteJobStore
from waifu_api.workflows import Workflow, WorkflowContract, load_registry

from apps.api.tests.fakes.definitions import (
    MODEL_FILENAME,
    TXT2IMG_WORKFLOW,
)
from apps.api.tests.test_detail import (
    DETAIL_WORKFLOW,
    DETECTOR,
    _class_nodes,
    _generate,
)
from apps.api.tests.test_detail import (
    _catalog as _detail_catalog,
)
from apps.api.tests.test_detail import (
    _service as _detail_service,
)

ROOT = Path(__file__).resolve().parents[3]
EXAMPLES = ROOT / "docs" / "examples" / "checkpoint"
TODAY = Path(__file__).parent / "fixtures" / "pre-variation"

INSPIRE = "KSampler //Inspire"
SAMPLER = "5"
UINT64_MAX = 2**64 - 1
# The sampler's inputs the Inspire node needs beyond KSampler's: three fixed by the workflow, two the
# contract exposes.
FIXED = {"noise_mode": "CPU", "batch_seed_mode": "comfy", "variation_method": "slerp"}
EXPOSED = {"variation_seed": 0, "variation_strength": 0.0}
ADDED = {**FIXED, **EXPOSED}
VARIATION_EXAMPLES = ("txt2img",)
WORKFLOW_FILES = tuple(
    f"{kind}-my-model.{suffix}"
    for kind in ("txt2img", "img2img", "inpaint", "detail", "mask-detail")
    for suffix in ("api.json", "contract.yaml")
)
EXAMPLE_PRESET = "my-model"


def _example_workflows(tmp_path: Path) -> Path:
    directory = tmp_path / "example-workflows"
    directory.mkdir()
    for name in WORKFLOW_FILES:
        shutil.copy(EXAMPLES / name, directory / name)
    return directory


def _example_service(tmp_path: Path, fake_comfyui) -> JobService:
    registry = load_registry(_example_workflows(tmp_path))
    return JobService(
        registry,
        SqliteJobStore(tmp_path / "api.sqlite"),
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
        history_sleep=lambda _: None,
    )


def _example_catalog(tmp_path: Path, service: JobService):
    presets = tmp_path / "example-presets"
    presets.mkdir()
    shutil.copy(EXAMPLES / "my-model.preset.yaml", presets)
    shutil.copy(EXAMPLES / "deploy.yaml", presets)
    return load_presets(
        workflows=service.registry,
        lock=load_lock(EXAMPLES / "models.lock.yaml"),
        presets_dir=presets,
    )


def _create(service: JobService, kind: str, inputs: dict):
    record, _created = service.create("local", f"{kind}-my-model", inputs)
    return record


def _contract_text(name: str) -> dict:
    return yaml.safe_load((EXAMPLES / f"{name}.contract.yaml").read_text())


def _write_workflow(directory: Path, name: str, contract: dict) -> Path:
    directory.mkdir(exist_ok=True)
    shutil.copy(EXAMPLES / f"{name}.api.json", directory / f"{name}.api.json")
    (directory / f"{name}.contract.yaml").write_text(
        yaml.safe_dump(contract, sort_keys=False)
    )
    return directory


# --- the shipped examples ------------------------------------------------------------


@pytest.mark.parametrize("kind", VARIATION_EXAMPLES)
def test_example_samplers_are_inspire_samplers_with_the_fixed_fields(
    tmp_path: Path, kind: str
) -> None:
    registry = load_registry(_example_workflows(tmp_path))
    workflow = registry[f"{kind}-my-model"]
    today = json.loads((TODAY / f"{kind}-my-model.api.json").read_text())

    assert workflow.api[SAMPLER]["class_type"] == INSPIRE
    assert today[SAMPLER]["class_type"] == "KSampler"
    sampler_inputs = workflow.api[SAMPLER]["inputs"]
    assert {name: sampler_inputs[name] for name in ADDED} == ADDED
    # Nothing else of the sampler changed, and no other node did.
    assert {
        name: value for name, value in sampler_inputs.items() if name not in ADDED
    } == today[SAMPLER]["inputs"]
    assert workflow.api.keys() == today.keys()
    assert {node for node in today if workflow.api[node] != today[node]} == {SAMPLER}

    seed = workflow.contract.inputs["variation_seed"]
    strength = workflow.contract.inputs["variation_strength"]
    assert (seed.node, seed.field, seed.type) == (SAMPLER, "variation_seed", "integer")
    assert (seed.default, seed.min, seed.max) == (0, 0, UINT64_MAX)
    assert seed.max == workflow.contract.inputs["seed"].max
    assert (strength.node, strength.field, strength.type) == (
        SAMPLER,
        "variation_strength",
        "number",
    )
    assert (strength.default, strength.min, strength.max) == (0.0, 0.0, 1.0)


@pytest.mark.parametrize(
    "name",
    [
        "img2img-my-model",
        "inpaint-my-model",
        "detail-my-model",
        "mask-detail-my-model",
    ],
)
def test_examples_other_than_txt2img_keep_their_plain_samplers_and_declare_no_variation(
    tmp_path: Path, name: str
) -> None:
    workflow = load_registry(_example_workflows(tmp_path))[name]

    assert INSPIRE not in {node["class_type"] for node in workflow.api.values()}
    assert (
        not {"variation_seed", "variation_strength"} & workflow.contract.inputs.keys()
    )
    assert not any(
        "variation" in field
        for node in workflow.api.values()
        for field in node["inputs"]
    )


# --- the built workflow --------------------------------------------------------------


def _today_prompt(kind: str, record_inputs: dict, contract) -> dict:
    """What the workflow of the example before variation made for these inputs."""
    prompt = json.loads((TODAY / f"{kind}-my-model.api.json").read_text())
    for name, value in record_inputs.items():
        if name in EXPOSED or name in {"source_image", "mask"}:
            continue
        item = contract.inputs[name]
        prompt[item.node]["inputs"][item.field] = value
    return prompt


def _without_uploads(prompt: dict) -> dict:
    return {
        node_id: node
        for node_id, node in prompt.items()
        if node["class_type"] not in {"LoadImage", "LoadImageMask"}
    }


@pytest.mark.parametrize("kind", VARIATION_EXAMPLES)
@pytest.mark.parametrize(
    "inputs",
    [{}, {"variation_strength": 0}, {"variation_strength": 0.0, "variation_seed": 99}],
    ids=["omitted", "strength 0", "strength 0 with a variation seed"],
)
def test_strength_zero_builds_todays_workflow_but_for_the_sampler_class_and_its_fixed_fields(
    tmp_path: Path, fake_comfyui, kind: str, inputs: dict
) -> None:
    service = _example_service(tmp_path, fake_comfyui)
    record = _create(service, kind, {"seed": 123, "prompt": "a lighthouse", **inputs})
    contract = service.registry[f"{kind}-my-model"].contract
    built = fake_comfyui.prompts[-1]["prompt"]
    today = _today_prompt(kind, record.inputs, contract)

    expected = copy.deepcopy(today)
    expected[SAMPLER]["class_type"] = INSPIRE
    expected[SAMPLER]["inputs"].update(
        {
            **FIXED,
            "variation_seed": inputs.get("variation_seed", 0),
            "variation_strength": 0.0,
        }
    )
    assert _without_uploads(built) == _without_uploads(expected)
    # The whole difference from today's prompt: the class, and the five inputs the node adds.
    changed = {
        node for node in today if _without_uploads(built).get(node) != today[node]
    }
    changed -= {
        node
        for node in today
        if today[node]["class_type"] in {"LoadImage", "LoadImageMask"}
    }
    assert changed == {SAMPLER}
    assert built[SAMPLER]["inputs"]["seed"] == 123
    assert record.inputs["variation_strength"] == 0.0


@pytest.mark.parametrize("kind", VARIATION_EXAMPLES)
def test_the_variation_inputs_reach_the_sampler_node_of_each_example(
    tmp_path: Path, fake_comfyui, kind: str
) -> None:
    service = _example_service(tmp_path, fake_comfyui)
    record = _create(
        service,
        kind,
        {"seed": 7, "variation_seed": UINT64_MAX, "variation_strength": 0.75},
    )
    sampler = fake_comfyui.prompts[-1]["prompt"][SAMPLER]

    assert sampler["class_type"] == INSPIRE
    assert sampler["inputs"]["variation_seed"] == UINT64_MAX
    assert sampler["inputs"]["variation_strength"] == 0.75
    assert sampler["inputs"]["seed"] == 7
    assert {name: sampler["inputs"][name] for name in FIXED} == FIXED
    assert record.inputs["variation_seed"] == UINT64_MAX
    assert record.inputs["variation_strength"] == 0.75


def test_a_detailed_generation_applies_the_variation_to_the_generation_stage_only(
    tmp_path: Path, fake_comfyui
) -> None:
    service = _detail_service(tmp_path, fake_comfyui)
    workflow = load_registry(_example_workflows(tmp_path))["txt2img-my-model"]
    api = copy.deepcopy(workflow.api)
    api["1"]["inputs"]["ckpt_name"] = MODEL_FILENAME
    service.registry[TXT2IMG_WORKFLOW] = Workflow(
        api=api,
        contract=WorkflowContract.model_validate(workflow.contract.model_dump()),
    )
    catalog = _detail_catalog(tmp_path, service)
    with TestClient(create_app(service, catalog)) as client:
        created = _generate(
            client,
            {"detector": DETECTOR, "denoise": 0.35},
            inputs={
                "prompt": "a lighthouse",
                "seed": 7,
                "variation_seed": 12,
                "variation_strength": 0.4,
            },
        )

    assert created.status_code == 201, created.text
    prompt = fake_comfyui.prompts[0]["prompt"]
    (sampler,) = _class_nodes(prompt, INSPIRE)
    assert prompt[sampler]["inputs"]["variation_seed"] == 12
    assert prompt[sampler]["inputs"]["variation_strength"] == 0.4
    (detailer,) = _class_nodes(prompt, "DetailerForEach")
    # The detail stage keeps its own seed rule: the job's seed, and nothing of the variation.
    assert prompt[detailer]["inputs"]["seed"] == 7
    for node_id, node in prompt.items():
        if node_id != sampler:
            assert not any("variation" in field for field in node["inputs"]), node_id
    assert DETAIL_WORKFLOW in service.registry


# --- the contract --------------------------------------------------------------------


def test_a_contract_with_both_inputs_or_neither_is_valid(tmp_path: Path) -> None:
    both = _contract_text("txt2img-my-model")
    assert {"variation_seed", "variation_strength"} <= both["inputs"].keys()
    WorkflowContract.model_validate(both)

    neither = copy.deepcopy(both)
    del neither["inputs"]["variation_seed"], neither["inputs"]["variation_strength"]
    WorkflowContract.model_validate(neither)


@pytest.mark.parametrize(
    ("kept", "missing"),
    [
        ("variation_seed", "variation_strength"),
        ("variation_strength", "variation_seed"),
    ],
)
def test_a_contract_with_only_one_of_the_inputs_is_a_startup_error_naming_both(
    tmp_path: Path, kept: str, missing: str
) -> None:
    contract = _contract_text("txt2img-my-model")
    del contract["inputs"][missing]

    with pytest.raises(ValidationError, match=f"declares {kept} without {missing}"):
        WorkflowContract.model_validate(contract)
    directory = _write_workflow(tmp_path / "one", "txt2img-my-model", contract)
    with pytest.raises(ValueError, match=f"declares {kept} without {missing}"):
        load_registry(directory)


@pytest.mark.parametrize(
    ("name", "field", "value", "message"),
    [
        ("variation_seed", "type", "number", "variation_seed must be an integer input"),
        (
            "variation_strength",
            "type",
            "integer",
            "variation_strength must be a number input",
        ),
    ],
)
def test_the_variation_inputs_must_have_the_types_the_node_takes(
    name: str, field: str, value: str, message: str
) -> None:
    contract = _contract_text("txt2img-my-model")
    contract["inputs"][name][field] = value

    with pytest.raises(ValidationError, match=message):
        WorkflowContract.model_validate(contract)


# --- the job request -----------------------------------------------------------------


def _post(client: TestClient, inputs: dict, workflow: str = "txt2img-my-model"):
    return client.post(
        "/jobs",
        json={"workflow": workflow, "preset": EXAMPLE_PRESET, "inputs": inputs},
    )


def test_a_job_accepts_the_variation_inputs_a_workflow_declares_and_records_them(
    tmp_path: Path, fake_comfyui
) -> None:
    service = _example_service(tmp_path, fake_comfyui)
    catalog = _example_catalog(tmp_path, service)
    with TestClient(create_app(service, catalog)) as client:
        created = _post(
            client, {"prompt": "p", "variation_seed": 5, "variation_strength": 0.25}
        )
        strength_only = _post(client, {"prompt": "p", "variation_strength": 1})
        omitted = _post(client, {"prompt": "p"})
        recorded = client.get(f"/jobs/{created.json()['id']}").json()

    assert (
        created.status_code == strength_only.status_code == omitted.status_code == 201
    )
    assert recorded["inputs"]["variation_seed"] == 5
    assert recorded["inputs"]["variation_strength"] == 0.25
    sent = [entry["prompt"][SAMPLER]["inputs"] for entry in fake_comfyui.prompts]
    assert [
        (inputs["variation_seed"], inputs["variation_strength"]) for inputs in sent
    ] == [
        (5, 0.25),
        (0, 1),
        (0, 0.0),
    ]
    # An omitted strength is no variation, and the job records it so.
    assert omitted.json()["inputs"]["variation_strength"] == 0.0


@pytest.mark.parametrize(
    ("inputs", "message"),
    [
        ({"variation_strength": 1.01}, "variation_strength must be at most 1.0"),
        ({"variation_strength": -0.01}, "variation_strength must be at least 0.0"),
        ({"variation_strength": "0.5"}, "variation_strength must be number"),
        ({"variation_seed": -1}, "variation_seed must be at least 0"),
        (
            {"variation_seed": UINT64_MAX + 1},
            f"variation_seed must be at most {UINT64_MAX}",
        ),
        ({"variation_seed": 1.5}, "variation_seed must be integer"),
        ({"variation_seed": True}, "variation_seed must be integer"),
    ],
)
def test_a_variation_input_outside_the_contract_is_refused_with_its_name(
    tmp_path: Path, fake_comfyui, inputs: dict, message: str
) -> None:
    service = _example_service(tmp_path, fake_comfyui)
    catalog = _example_catalog(tmp_path, service)
    with TestClient(create_app(service, catalog)) as client:
        response = _post(client, {"prompt": "p", **inputs})

    assert response.status_code == 422
    assert message in response.json()["detail"]["errors"]
    assert fake_comfyui.prompts == []


def test_a_preset_whose_workflow_declares_neither_input_refuses_both_by_name(
    tmp_path: Path, fake_comfyui
) -> None:
    # The synthetic repository of the suite is workflows with no variation inputs, as every workflow was.
    service = JobService(
        load_registry(),
        SqliteJobStore(tmp_path / "api.sqlite"),
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
        history_sleep=lambda _: None,
    )
    with TestClient(create_app(service)) as client:
        both = client.post(
            "/jobs",
            json={
                "workflow": "txt2img-example-model",
                "preset": "example-model",
                "inputs": {"variation_seed": 1, "variation_strength": 0.5},
            },
        )
        one = client.post(
            "/jobs",
            json={
                "workflow": "txt2img-example-model",
                "inputs": {"variation_strength": 0.5},
            },
        )
        plain = client.post(
            "/jobs",
            json={
                "workflow": "txt2img-example-model",
                "preset": "example-model",
                "inputs": {"seed": 3},
            },
        )
        presets = client.get("/presets").json()

    assert both.status_code == one.status_code == 422
    assert both.json()["detail"]["errors"] == [
        "unknown input: variation_seed",
        "unknown input: variation_strength",
    ]
    assert one.json()["detail"]["errors"] == ["unknown input: variation_strength"]
    assert plain.status_code == 201
    assert fake_comfyui.prompts[0]["prompt"][SAMPLER]["class_type"] == "KSampler"
    assert presets[0]["variation"] is None


def test_presets_report_variation_with_the_contract_bounds_only_when_both_inputs_are_declared(
    tmp_path: Path, fake_comfyui
) -> None:
    service = _example_service(tmp_path, fake_comfyui)
    catalog = _example_catalog(tmp_path, service)
    with TestClient(create_app(service, catalog)) as client:
        (preset,) = client.get("/presets").json()

    assert preset["variation"] == {
        "seed": {"default": 0, "min": 0, "max": UINT64_MAX},
        "strength": {"default": 0.0, "min": 0.0, "max": 1.0},
    }
    assert catalog.enabled[EXAMPLE_PRESET].variation is not None


@pytest.mark.parametrize("name", ["variation_strength", "cfg"])
@pytest.mark.parametrize("literal", ["NaN", "Infinity", "-Infinity"])
def test_a_number_input_that_is_not_finite_is_refused_with_its_name(
    tmp_path: Path, fake_comfyui, name: str, literal: str
) -> None:
    service = _example_service(tmp_path, fake_comfyui)
    catalog = _example_catalog(tmp_path, service)
    body = (
        '{"workflow": "txt2img-my-model", "preset": "my-model", '
        f'"inputs": {{"prompt": "p", "{name}": {literal}}}}}'
    )
    with TestClient(create_app(service, catalog)) as client:
        response = client.post(
            "/jobs", content=body, headers={"Content-Type": "application/json"}
        )

    assert response.status_code == 422
    assert f"{name} must be number" in response.json()["detail"]["errors"]
    assert fake_comfyui.prompts == []


@pytest.mark.parametrize(
    ("name", "maximum"), [("variation_strength", "1.0"), ("cfg", "30.0")]
)
def test_a_very_large_integer_in_a_number_input_is_refused_by_its_bound_not_an_error(
    tmp_path: Path, fake_comfyui, name: str, maximum: str
) -> None:
    service = _example_service(tmp_path, fake_comfyui)
    catalog = _example_catalog(tmp_path, service)
    body = (
        '{"workflow": "txt2img-my-model", "preset": "my-model", '
        f'"inputs": {{"prompt": "p", "{name}": {"9" * 400}}}}}'
    )
    with TestClient(create_app(service, catalog)) as client:
        response = client.post(
            "/jobs", content=body, headers={"Content-Type": "application/json"}
        )

    assert response.status_code == 422
    assert f"{name} must be at most {maximum}" in response.json()["detail"]["errors"]
    assert fake_comfyui.prompts == []


@pytest.mark.parametrize("name", ["variation_seed", "variation_strength"])
def test_a_preset_may_not_set_a_variation_input_in_its_params(
    tmp_path: Path, fake_comfyui, name: str
) -> None:
    service = _example_service(tmp_path, fake_comfyui)
    presets = tmp_path / "param-presets"
    presets.mkdir()
    shutil.copy(EXAMPLES / "deploy.yaml", presets)
    definition = yaml.safe_load((EXAMPLES / "my-model.preset.yaml").read_text())
    definition["params"][name] = 1
    (presets / "my-model.preset.yaml").write_text(yaml.safe_dump(definition))

    with pytest.raises(ValueError, match=f"params.{name} is not allowed"):
        load_presets(
            workflows=service.registry,
            lock=load_lock(EXAMPLES / "models.lock.yaml"),
            presets_dir=presets,
        )
