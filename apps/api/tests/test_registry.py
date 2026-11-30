import shutil
from pathlib import Path

import pytest
from waifu_api.workflows import load_registry

from apps.api.tests.fakes.definitions import write_synthetic_workflows

FIXTURE_WORKFLOWS_DIR = Path(__file__).parent / "fixtures" / "workflows"


def test_second_workflow_loads_without_code_change(tmp_path: Path) -> None:
    workflows_dir = write_synthetic_workflows(tmp_path / "workflows")
    for fixture in FIXTURE_WORKFLOWS_DIR.iterdir():
        shutil.copy2(fixture, workflows_dir / fixture.name)

    registry = load_registry(workflows_dir)

    expected_names = {
        path.name.removesuffix(".api.json") for path in workflows_dir.glob("*.api.json")
    }
    assert set(registry) == expected_names
    assert "upscale" in registry
    assert {
        "prompt",
        "negative_prompt",
        "seed",
        "steps",
        "cfg",
        "width",
        "height",
    } <= set(registry["txt2img-example-model"].contract.inputs)
    assert set(registry["upscale"].contract.inputs) == {"image"}


def test_contract_bounds_only_on_numeric_inputs(tmp_path: Path) -> None:
    workflows_dir = tmp_path / "workflows"
    workflows_dir.mkdir()
    (workflows_dir / "sample.api.json").write_text(
        '{"1":{"class_type":"Example","inputs":{"value":"hello"}}}'
    )
    (workflows_dir / "sample.contract.yaml").write_text(
        "version: 1\n"
        "inputs:\n"
        "  value:\n"
        "    node: '1'\n"
        "    field: value\n"
        "    type: string\n"
        "    default: hello\n"
        "    min: 1\n"
    )

    with pytest.raises(ValueError, match="min and max are only valid"):
        load_registry(workflows_dir)


def test_contract_accepts_one_image_input(tmp_path: Path) -> None:
    workflows_dir = tmp_path / "workflows"
    workflows_dir.mkdir()
    (workflows_dir / "sample.api.json").write_text(
        '{"1":{"class_type":"LoadImage","inputs":{"image":""}}}'
    )
    (workflows_dir / "sample.contract.yaml").write_text(
        "version: 1\ninputs:\n  source_image:\n"
        "    node: '1'\n    field: image\n    type: image\n    default: null\n"
    )

    workflow = load_registry(workflows_dir)["sample"]

    assert workflow.contract.inputs["source_image"].type == "image"
    assert workflow.contract.inputs["source_image"].default is None


def test_contract_accepts_one_mask_with_an_image_input(tmp_path: Path) -> None:
    workflows_dir = tmp_path / "workflows"
    workflows_dir.mkdir()
    (workflows_dir / "sample.api.json").write_text(
        '{"1":{"class_type":"LoadImage","inputs":{"image":""}},'
        '"2":{"class_type":"LoadImageMask","inputs":{"image":""}}}'
    )
    (workflows_dir / "sample.contract.yaml").write_text(
        "version: 2\ninputs:\n"
        "  source_image:\n"
        "    node: '1'\n    field: image\n    type: image\n    default: null\n"
        "  mask:\n"
        "    node: '2'\n    field: image\n    type: mask\n    default: null\n"
    )

    workflow = load_registry(workflows_dir)["sample"]

    assert workflow.contract.inputs["mask"].type == "mask"
    assert workflow.contract.inputs["mask"].default is None


def test_contract_rejects_mask_without_image_input() -> None:
    from waifu_api.workflows import WorkflowContract

    with pytest.raises(ValueError, match="mask input must declare an image input"):
        WorkflowContract.model_validate(
            {
                "version": 1,
                "inputs": {
                    "mask": {
                        "node": "1",
                        "field": "image",
                        "type": "mask",
                        "default": None,
                    }
                },
            }
        )


def test_contract_rejects_multiple_mask_inputs() -> None:
    from waifu_api.workflows import WorkflowContract

    with pytest.raises(ValueError, match="at most one mask input"):
        WorkflowContract.model_validate(
            {
                "version": 1,
                "inputs": {
                    "source_image": {
                        "node": "1",
                        "field": "image",
                        "type": "image",
                        "default": None,
                    },
                    "mask": {
                        "node": "2",
                        "field": "image",
                        "type": "mask",
                        "default": None,
                    },
                    "second_mask": {
                        "node": "3",
                        "field": "image",
                        "type": "mask",
                        "default": None,
                    },
                },
            }
        )


@pytest.mark.parametrize(
    ("extra", "expected"),
    [
        ({"default": "mask.png"}, "mask inputs must have default: null"),
        ({"min": 0}, "mask inputs cannot have min or max"),
        ({"max": 1}, "mask inputs cannot have min or max"),
    ],
)
def test_contract_rejects_mask_default_or_bounds(extra, expected: str) -> None:
    from waifu_api.workflows import WorkflowContract

    mask = {"node": "2", "field": "image", "type": "mask", "default": None}
    mask.update(extra)
    with pytest.raises(ValueError, match=expected):
        WorkflowContract.model_validate(
            {
                "version": 1,
                "inputs": {
                    "source_image": {
                        "node": "1",
                        "field": "image",
                        "type": "image",
                        "default": None,
                    },
                    "mask": mask,
                },
            }
        )


@pytest.mark.parametrize("name", ["loras", "regions", "detail", "mask_detail"])
def test_contract_rejects_reserved_input_names(tmp_path: Path, name: str) -> None:
    workflows_dir = tmp_path / "workflows"
    workflows_dir.mkdir()
    (workflows_dir / "sample.api.json").write_text(
        '{"1":{"class_type":"Example","inputs":{"value":"hello"}}}'
    )
    (workflows_dir / "sample.contract.yaml").write_text(
        f"version: 1\ninputs:\n  {name}:\n"
        "    node: '1'\n    field: value\n    type: string\n    default: hello\n"
    )

    with pytest.raises(ValueError, match=f"input name '{name}' is reserved"):
        load_registry(workflows_dir)


def test_contract_rejects_two_image_inputs(tmp_path: Path) -> None:
    workflows_dir = tmp_path / "workflows"
    workflows_dir.mkdir()
    (workflows_dir / "sample.api.json").write_text(
        '{"1":{"class_type":"LoadImage","inputs":{"image":""}},'
        '"2":{"class_type":"LoadImage","inputs":{"image":""}}}'
    )
    (workflows_dir / "sample.contract.yaml").write_text(
        "version: 1\ninputs:\n  source_image:\n"
        "    node: '1'\n    field: image\n    type: image\n    default: null\n"
        "  mask_image:\n    node: '2'\n    field: image\n    type: image\n    default: null\n"
    )

    with pytest.raises(ValueError, match="at most one image input"):
        load_registry(workflows_dir)


@pytest.mark.parametrize(
    ("default", "bounds", "expected"),
    [
        ("input.png", "", "image inputs must have default: null"),
        ("null", "    min: 0\n", "image inputs cannot have min or max"),
        ("null", "    max: 1\n", "image inputs cannot have min or max"),
    ],
)
def test_contract_rejects_image_default_or_bounds(
    tmp_path: Path, default: str, bounds: str, expected: str
) -> None:
    workflows_dir = tmp_path / "workflows"
    workflows_dir.mkdir()
    (workflows_dir / "sample.api.json").write_text(
        '{"1":{"class_type":"LoadImage","inputs":{"image":""}}}'
    )
    (workflows_dir / "sample.contract.yaml").write_text(
        "version: 1\ninputs:\n  source_image:\n"
        "    node: '1'\n    field: image\n    type: image\n"
        f"    default: {default}\n{bounds}"
    )

    with pytest.raises(ValueError, match=expected):
        load_registry(workflows_dir)


def _detector_workflow(
    tmp_path: Path, contract: str, class_type: str, second: str = "Note"
) -> Path:
    workflows_dir = tmp_path / "workflows"
    workflows_dir.mkdir()
    (workflows_dir / "sample.api.json").write_text(
        f'{{"1":{{"class_type":"{class_type}","inputs":{{"model_name":""}}}},'
        f'"2":{{"class_type":"{second}","inputs":{{"model_name":""}}}}}}'
    )
    (workflows_dir / "sample.contract.yaml").write_text(contract)
    return workflows_dir


DETECTOR_INPUT = (
    "  detector:\n    node: '1'\n    field: model_name\n    type: detector\n"
    "    default: {default}\n"
)


@pytest.mark.parametrize("default", ["null", "bbox/boxes.pt", "segm/masks-v2.pt"])
def test_contract_accepts_one_detector_input(tmp_path: Path, default: str) -> None:
    workflows_dir = _detector_workflow(
        tmp_path,
        "version: 1\ninputs:\n" + DETECTOR_INPUT.format(default=default),
        "UltralyticsDetectorProvider",
    )

    contract = load_registry(workflows_dir)["sample"].contract
    assert contract.inputs["detector"].type == "detector"


@pytest.mark.parametrize(
    ("contract", "class_type", "expected"),
    [
        (
            "version: 1\ninputs:\n" + DETECTOR_INPUT.format(default="boxes.pt"),
            "UltralyticsDetectorProvider",
            "must default to null or a name such as bbox/<file>.pt",
        ),
        (
            "version: 1\ninputs:\n" + DETECTOR_INPUT.format(default="bbox/../x.pt"),
            "UltralyticsDetectorProvider",
            "must default to null or a name",
        ),
        (
            "version: 1\ninputs:\n"
            + DETECTOR_INPUT.format(default="null")
            + "    min: 1\n",
            "UltralyticsDetectorProvider",
            "detector inputs cannot have min or max",
        ),
        (
            "version: 1\ninputs:\n"
            + DETECTOR_INPUT.format(default="null")
            + DETECTOR_INPUT.format(default="null")
            .replace("detector:", "other:")
            .replace("'1'", "'2'"),
            "UltralyticsDetectorProvider",
            "at most one detector input",
        ),
        (
            "version: 1\ninputs:\n" + DETECTOR_INPUT.format(default="null"),
            "CheckpointLoaderSimple",
            "must set model_name of a UltralyticsDetectorProvider node",
        ),
    ],
)
def test_contract_rejects_a_malformed_or_misplaced_detector_input(
    tmp_path: Path, contract: str, class_type: str, expected: str
) -> None:
    workflows_dir = _detector_workflow(tmp_path, contract, class_type)

    with pytest.raises(ValueError, match=expected):
        load_registry(workflows_dir)


UNBOUND = "must have its model_name set by exactly one detector input"


@pytest.mark.parametrize(
    ("contract", "second", "expected"),
    [
        (
            # A string input on model_name lets a caller name any file.
            (
                "version: 1\ninputs:\n  name:\n    node: '1'\n    field: model_name\n"
                "    type: string\n    default: ''\n"
            ),
            "Note",
            f"UltralyticsDetectorProvider node 1 {UNBOUND}",
        ),
        (
            # model_name fixed in the graph, with no input at all.
            "version: 1\ninputs: {}\n",
            "Note",
            f"UltralyticsDetectorProvider node 1 {UNBOUND}",
        ),
        (
            # A second detector node beside the one the detector input sets.
            "version: 1\ninputs:\n" + DETECTOR_INPUT.format(default="null"),
            "UltralyticsDetectorProvider",
            f"UltralyticsDetectorProvider node 2 {UNBOUND}",
        ),
        (
            # A detector input and a string input both on the same model_name.
            "version: 1\ninputs:\n"
            + DETECTOR_INPUT.format(default="null")
            + "  name:\n    node: '1'\n    field: model_name\n    type: string\n"
            "    default: ''\n",
            "Note",
            f"UltralyticsDetectorProvider node 1 {UNBOUND}",
        ),
        (
            "version: 1\ninputs:\n" + DETECTOR_INPUT.format(default="null"),
            "SAMLoader",
            "node 2 is a SAMLoader, which loads a model the api cannot check",
        ),
    ],
    ids=["string-input", "hard-coded", "second-node", "two-setters", "sam-loader"],
)
def test_a_workflow_loading_a_model_the_api_cannot_check_is_refused(
    tmp_path: Path, contract: str, second: str, expected: str
) -> None:
    workflows_dir = _detector_workflow(
        tmp_path, contract, "UltralyticsDetectorProvider", second
    )

    with pytest.raises(ValueError, match=expected):
        load_registry(workflows_dir)
