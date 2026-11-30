from __future__ import annotations

import base64
import copy
import io
import json
import shutil
from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient
from PIL import Image
from waifu_api.app import create_app
from waifu_api.comfyui import ComfyUIBackend
from waifu_api.images import ImageStore
from waifu_api.jobs import InvalidInputs, JobService
from waifu_api.presets import load_presets
from waifu_api.store import SqliteJobStore
from waifu_api.workflows import Workflow, WorkflowContract, load_registry

from apps.api.tests.fakes.definitions import (
    MODEL_FILENAME,
    PRESET_NAME,
    TXT2IMG_WORKFLOW,
)
from apps.api.tests.test_detail import (
    DETAIL_WORKFLOW,
    _class_nodes,
    _complete,
    _detail_workflow,
    _png,
    _settings,
)

TEMPLATES = Path(__file__).resolve().parents[3] / "docs" / "examples" / "checkpoint"
INPAINT_WORKFLOW = "inpaint-example-model"
MASK_DETAIL_WORKFLOW = "mask-detail-example-model"
OTHER_PRESET = "other-model"


def _template(name: str) -> tuple[dict, dict]:
    api = json.loads((TEMPLATES / f"{name}-my-model.api.json").read_text())
    api["1"]["inputs"]["ckpt_name"] = MODEL_FILENAME
    contract = yaml.safe_load(
        (TEMPLATES / f"{name}-my-model.contract.yaml").read_text()
    )
    return api, contract


def _workflow(api: dict, contract: dict) -> Workflow:
    return Workflow(api=api, contract=WorkflowContract.model_validate(contract))


def _service(tmp_path: Path, fake_comfyui, mask_detail: Workflow | None = None):
    registry = load_registry()
    registry[INPAINT_WORKFLOW] = _workflow(*_template("inpaint"))
    registry[MASK_DETAIL_WORKFLOW] = mask_detail or _workflow(*_template("mask-detail"))
    return JobService(
        registry,
        SqliteJobStore(tmp_path / "api.sqlite"),
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
        history_sleep=lambda _: None,
    )


def _catalog(tmp_path: Path, registry, *, other: dict | None = None, **changes):
    """The example preset with Retouch and mask detail, and `other` as a second preset."""
    presets_dir = tmp_path / "mask-detail-presets"
    presets_dir.mkdir(exist_ok=True)
    enabled = [PRESET_NAME] if other is None else [PRESET_NAME, OTHER_PRESET]
    (presets_dir / "deploy.yaml").write_text(
        f"enabled: [{', '.join(enabled)}]\ndefault: {PRESET_NAME}\n"
    )
    definition = {
        "workflow": TXT2IMG_WORKFLOW,
        "inpaint_workflow": INPAINT_WORKFLOW,
        "mask_detail_workflow": MASK_DETAIL_WORKFLOW,
        "params": {"steps": 25, "cfg": 7.0, "width": 1024, "height": 1024},
        **changes,
    }
    definition = {key: value for key, value in definition.items() if value is not None}
    (presets_dir / f"{PRESET_NAME}.preset.yaml").write_text(
        yaml.safe_dump(definition, sort_keys=False)
    )
    if other is not None:
        (presets_dir / f"{OTHER_PRESET}.preset.yaml").write_text(
            yaml.safe_dump(other, sort_keys=False)
        )
    return load_presets(workflows=registry, presets_dir=presets_dir)


def _mask(size=(8, 6)) -> bytes:
    """A mask whose left half is painted."""
    output = io.BytesIO()
    image = Image.new("L", size, 0)
    image.paste(255, (0, 0, size[0] // 2, size[1]))
    image.save(output, format="PNG")
    return output.getvalue()


def _encoded(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def _payload(**changes) -> dict:
    return {
        "workflow": MASK_DETAIL_WORKFLOW,
        "preset": PRESET_NAME,
        "source": {"kind": "upload", "data": _encoded(_png())},
        "mask": {"kind": "upload", "data": _encoded(_mask())},
        "inputs": {
            "prompt": "a lighthouse",
            "negative_prompt": "blurry",
            "seed": 7,
            "steps": 25,
            "denoise": 0.45,
            "crop_factor": 2.5,
            "guide_size": 768,
            "feather": 8,
        },
        "settings": _settings("retouch"),
        **changes,
    }


def test_mask_detail_redraws_the_masked_area_of_an_upload_as_a_retouch_job(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog(tmp_path, service.registry)
    with TestClient(create_app(service, catalog)) as client:
        created = client.post("/jobs", json=_payload())
        job = created.json()
        retouch_jobs = client.get("/jobs", params={"kind": "retouch"}).json()

    assert created.status_code == 201, created.text
    source_upload, mask_upload = fake_comfyui.uploads
    prompt = fake_comfyui.prompts[0]["prompt"]
    (segs,) = _class_nodes(prompt, "MaskToSEGS")
    (detailer,) = _class_nodes(prompt, "DetailerForEach")
    (preview,) = _class_nodes(prompt, "PreviewImage")
    (source_node,) = _class_nodes(prompt, "LoadImage")
    (mask_node,) = _class_nodes(prompt, "LoadImageMask")
    # The painted mask is the region and the source is the image redrawn.
    assert prompt[segs]["inputs"]["mask"] == [mask_node, 0]
    assert prompt[mask_node]["inputs"]["image"].startswith(mask_upload["filename"])
    assert prompt[detailer]["inputs"]["image"] == [source_node, 0]
    assert prompt[source_node]["inputs"]["image"].startswith(source_upload["filename"])
    assert prompt[detailer]["inputs"]["segs"] == [segs, 0]
    assert prompt[preview]["inputs"]["images"] == [detailer, 0]
    assert prompt[segs]["inputs"]["crop_factor"] == 2.5
    assert prompt[detailer]["inputs"]["guide_size"] == 768
    assert prompt[detailer]["inputs"]["feather"] == 8
    assert prompt[detailer]["inputs"]["denoise"] == 0.45
    assert prompt[detailer]["inputs"]["seed"] == 7
    assert prompt[prompt[detailer]["inputs"]["positive"][0]]["inputs"]["text"] == (
        "a lighthouse"
    )
    assert not _class_nodes(prompt, "UltralyticsDetectorProvider")

    assert job["workflow"] == MASK_DETAIL_WORKFLOW
    assert job["settings"]["mode"] == "retouch"
    assert job["inputs"]["source_image"]["kind"] == "upload"
    assert job["inputs"]["mask"]["coverage"] == 50.0
    # The recipe records the mask detail settings in one place, beside the redraw's own inputs.
    assert job["inputs"]["mask_detail"] == {
        "workflow": MASK_DETAIL_WORKFLOW,
        "crop_factor": 2.5,
        "guide_size": 768,
        "feather": 8,
    }
    assert not {"crop_factor", "guide_size", "feather"} & set(job["inputs"])
    assert job["inputs"]["denoise"] == 0.45
    assert job["inputs"]["steps"] == 25
    assert [item["id"] for item in retouch_jobs] == [job["id"]]


def test_mask_detail_takes_a_job_image_and_an_earlier_mask_and_fills_in_its_defaults(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog(tmp_path, service.registry)
    with TestClient(create_app(service, catalog)) as client:
        origin = client.post(
            "/jobs",
            json={
                "workflow": TXT2IMG_WORKFLOW,
                "preset": PRESET_NAME,
                "inputs": {"prompt": "a lighthouse"},
            },
        ).json()
        _complete(service, fake_comfyui, origin["id"], "7", _png())
        assert client.get(f"/jobs/{origin['id']}").json()["state"] == "succeeded"
        first = client.post(
            "/jobs",
            json=_payload(source={"kind": "image", "job_id": origin["id"], "index": 0}),
        ).json()
        again = client.post(
            "/jobs",
            json=_payload(
                source={"kind": "source", "job_id": first["id"]},
                mask={"kind": "earlier", "job_id": first["id"]},
                inputs={"prompt": "a lighthouse"},
            ),
        )

    assert again.status_code == 201, again.text
    job = again.json()
    # A referenced source keeps its origin in the record, as without a mask.
    recorded = first["inputs"]["source_image"]
    assert {key: recorded[key] for key in ("kind", "job_id", "index")} == {
        "kind": "image",
        "job_id": origin["id"],
        "index": 0,
    }
    assert job["inputs"]["source_image"] == {
        "kind": "source",
        "job_id": first["id"],
        "sha256": recorded["sha256"],
        "size": recorded["size"],
        "media_type": recorded["media_type"],
    }
    assert job["inputs"]["mask"] == first["inputs"]["mask"]
    assert job["inputs"]["mask_detail"] == {
        "workflow": MASK_DETAIL_WORKFLOW,
        "crop_factor": 3.0,
        "guide_size": 512,
        "feather": 5,
    }
    assert job["inputs"]["denoise"] == 0.5
    prompt = fake_comfyui.prompts[-1]["prompt"]
    assert prompt["5"]["inputs"]["crop_factor"] == 3.0
    assert prompt["6"]["inputs"]["guide_size"] == 512


def test_presets_advertise_the_mask_detail_settings_and_a_preset_without_it_is_unchanged(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with_key = _catalog(tmp_path, service.registry)
    (tmp_path / "plain").mkdir()
    without_key = _catalog(
        tmp_path / "plain", service.registry, mask_detail_workflow=None
    )
    with TestClient(create_app(service, with_key)) as client:
        advertised = client.get("/presets").json()[0]
    with TestClient(create_app(service, without_key)) as client:
        plain = client.get("/presets").json()[0]
        inpaint = client.post(
            "/jobs",
            json=_payload(
                workflow=INPAINT_WORKFLOW,
                inputs={"prompt": "a lighthouse", "denoise": 0.6},
            ),
        )

    assert advertised["mask_detail"] == {
        "workflow": MASK_DETAIL_WORKFLOW,
        "denoise": {"default": 0.5, "min": 0.05, "max": 1.0},
        "crop_factor": {"default": 3.0, "min": 1.0, "max": 10.0},
        "guide_size": {"default": 512, "min": 64, "max": 2048},
        "feather": {"default": 5, "min": 0, "max": 100},
        "params": {"steps": 25, "cfg": 7.0},
    }
    assert advertised["inpaint"]["workflow"] == INPAINT_WORKFLOW
    assert plain["mask_detail"] is None
    assert {key: value for key, value in plain.items() if key != "mask_detail"} == {
        key: value for key, value in advertised.items() if key != "mask_detail"
    }
    assert without_key.enabled[PRESET_NAME].mask_detail is None
    # Retouch on a preset without the key sends its inpaint graph and records nothing more.
    assert inpaint.status_code == 201, inpaint.text
    assert "mask_detail" not in inpaint.json()["inputs"]
    sent = fake_comfyui.prompts[0]["prompt"]
    assert set(sent) == set(service.registry[INPAINT_WORKFLOW].api)
    assert not _class_nodes(sent, "MaskToSEGS")


def _without_feather(api: dict, contract: dict) -> None:
    del contract["inputs"]["feather"]


def _with_detector(api: dict, contract: dict) -> None:
    api["20"] = {
        "class_type": "UltralyticsDetectorProvider",
        "inputs": {"model_name": ""},
    }
    contract["inputs"]["detector"] = {
        "node": "20",
        "field": "model_name",
        "type": "detector",
        "default": None,
    }


def _source_renamed(api: dict, contract: dict) -> None:
    contract["inputs"]["picture"] = contract["inputs"].pop("source_image")


def _source_on_another_node(api: dict, contract: dict) -> None:
    api["9"] = {
        "class_type": "LoadImageMask",
        "inputs": {"image": "", "channel": "red"},
    }


def _mask_on_load_image(api: dict, contract: dict) -> None:
    api["11"] = {"class_type": "LoadImage", "inputs": {"image": ""}}


def _without(name: str):
    def change(api: dict, contract: dict) -> None:
        del contract["inputs"][name]

    return change


def _set(name: str, **fields):
    def change(api: dict, contract: dict) -> None:
        contract["inputs"][name].update(fields)

    return change


def _second_preview(api: dict, contract: dict) -> None:
    api["8"] = {"class_type": "PreviewImage", "inputs": {"images": ["9", 0]}}


def _preview_of_source(api: dict, contract: dict) -> None:
    api["7"]["inputs"]["images"] = ["9", 0]


def _preview_without_the_mask(api: dict, contract: dict) -> None:
    api["8"] = {
        "class_type": "ImageScaleToTotalPixels",
        "inputs": {
            "upscale_method": "lanczos",
            "megapixels": 1.0,
            "resolution_steps": 8,
            "image": ["9", 0],
        },
    }
    api["7"]["inputs"]["images"] = ["8", 0]


def _other_checkpoint(api: dict, contract: dict) -> None:
    api["1"]["inputs"]["ckpt_name"] = "other.safetensors"


def _no_steps_input(api: dict, contract: dict) -> None:
    del contract["inputs"]["steps"]


@pytest.mark.parametrize(
    ("change", "message"),
    [
        (_without("mask"), "must have exactly one mask input named 'mask'"),
        (
            _source_renamed,
            "must have exactly one image input named 'source_image'",
        ),
        (_source_on_another_node, "source_image must set image of a LoadImage node"),
        (_mask_on_load_image, "mask must set image of a LoadImageMask node"),
        (_with_detector, "must not have a detector input"),
        (_without("crop_factor"), "must have a number input named 'crop_factor'"),
        (
            _without("guide_size"),
            "must have an integer or number input named 'guide_size'",
        ),
        (_without("denoise"), "must have a number input named 'denoise'"),
        (
            _set("crop_factor", min=None),
            "crop_factor input must have finite, ordered bounds containing its default",
        ),
        (
            _set("denoise", default=1.5),
            "denoise input must have finite, ordered bounds containing its default",
        ),
        (_set("feather", type="number"), "must have an integer input named 'feather'"),
        (_second_preview, "must show its result in exactly one PreviewImage"),
        (
            _preview_of_source,
            "must show an image made from the source_image and the mask",
        ),
        (
            _preview_without_the_mask,
            "must show an image made from the source_image and the mask",
        ),
        (_other_checkpoint, "uses checkpoint 'other.safetensors'"),
        (_no_steps_input, "does not define preset params: steps"),
    ],
)
def test_a_preset_mask_detail_workflow_is_validated(
    tmp_path, fake_comfyui, change, message
) -> None:
    api, contract = _template("mask-detail")
    change(api, contract)
    service = _service(tmp_path, fake_comfyui, _workflow(api, contract))

    with pytest.raises(ValueError, match=message):
        _catalog(tmp_path, service.registry)


def test_a_mask_detail_workflow_may_leave_out_feather(tmp_path, fake_comfyui) -> None:
    api, contract = _template("mask-detail")
    _without_feather(api, contract)
    service = _service(tmp_path, fake_comfyui, _workflow(api, contract))

    catalog = _catalog(tmp_path, service.registry)

    assert catalog.enabled[PRESET_NAME].mask_detail.feather is None


@pytest.mark.parametrize(
    ("changes", "message"),
    [
        (
            {"mask_detail_workflow": "missing-workflow"},
            "names unknown mask detail workflow 'missing-workflow'",
        ),
        (
            {"mask_detail_workflow": INPAINT_WORKFLOW},
            "must not be another of its workflows",
        ),
        (
            {"inpaint_workflow": None},
            "without an inpaint_workflow: mask detail is an option of Retouch",
        ),
        (
            {"loras": [{"name": "style.safetensors", "strength_model": 1.0}]},
            "LoRA 'style.safetensors' is not in models.lock.yaml",
        ),
    ],
)
def test_a_preset_mask_detail_workflow_needs_a_known_workflow_of_its_own(
    tmp_path, fake_comfyui, changes, message
) -> None:
    service = _service(tmp_path, fake_comfyui)

    with pytest.raises(ValueError, match=message):
        _catalog(tmp_path, service.registry, **changes)


def test_a_preset_with_loras_needs_them_required_by_its_mask_detail_workflow(
    tmp_path, fake_comfyui
) -> None:
    api, contract = _template("mask-detail")
    del contract["lora_chain"]
    service = _service(tmp_path, fake_comfyui, _workflow(api, contract))
    for name in (TXT2IMG_WORKFLOW, INPAINT_WORKFLOW):
        assert service.registry[name].contract.lora_chain is not None

    with pytest.raises(
        ValueError,
        match=f"declares loras but workflow '{MASK_DETAIL_WORKFLOW}' has no lora_chain",
    ):
        _catalog(
            tmp_path,
            service.registry,
            loras=[{"name": "style.safetensors", "strength_model": 1.0}],
        )


def _batch_workflow() -> Workflow:
    """The template with a node whose batch size a request input sets."""
    api, contract = _template("mask-detail")
    api["20"] = {
        "class_type": "RepeatImageBatch",
        "inputs": {"image": ["9", 0], "batch_size": 1},
    }
    contract["inputs"]["batch_size"] = {
        "node": "20",
        "field": "batch_size",
        "type": "integer",
        "default": 1,
        "min": 1,
        "max": 8,
    }
    return _workflow(api, contract)


def test_mask_detail_requests_are_refused_with_their_reason(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui, _batch_workflow())
    catalog = _catalog(
        tmp_path,
        service.registry,
        other={"workflow": TXT2IMG_WORKFLOW, "inpaint_workflow": INPAINT_WORKFLOW},
    )
    settings_without_mode = {
        key: value for key, value in _settings("create").items() if key != "mode"
    }
    with TestClient(create_app(service, catalog)) as client:
        refused = {
            "preset without the key": client.post(
                "/jobs", json=_payload(preset=OTHER_PRESET)
            ),
            "no preset": client.post("/jobs", json=_payload(preset=None)),
            "no mask": client.post("/jobs", json=_payload(mask=None)),
            "batch": client.post(
                "/jobs",
                json=_payload(inputs={"prompt": "a lighthouse", "batch_size": 2}),
            ),
            "create mode": client.post(
                "/jobs", json=_payload(settings=_settings("create"))
            ),
            "detail mode": client.post(
                "/jobs", json=_payload(settings=_settings("detail"))
            ),
            "mode left out": client.post(
                "/jobs", json=_payload(settings=settings_without_mode)
            ),
            "no settings": client.post("/jobs", json=_payload(settings=None)),
            "detail steps": client.post(
                "/jobs", json=_payload(detail={"detector": "bbox/boxes.pt"})
            ),
        }
        accepted = client.post("/jobs", json=_payload())

    codes = {name: response.json()["code"] for name, response in refused.items()}
    assert all(response.status_code == 422 for response in refused.values()), codes
    assert codes == {
        "preset without the key": "mask_detail_unavailable",
        "no preset": "mask_detail_unavailable",
        "no mask": "invalid_inputs",
        "batch": "invalid_inputs",
        "create mode": "invalid_inputs",
        "detail mode": "invalid_inputs",
        "mode left out": "invalid_inputs",
        "no settings": "invalid_inputs",
        "detail steps": "detail_unavailable",
    }
    assert refused["preset without the key"].json()["params"] == {
        "preset": OTHER_PRESET
    }
    assert refused["no mask"].json()["detail"]["errors"] == [
        "mask is required for this workflow"
    ]
    assert refused["batch"].json()["detail"]["errors"] == [
        "mask detail redraws one image at a time; this request makes a batch of 2"
    ]
    outside = f"workflow {MASK_DETAIL_WORKFLOW!r} is a mask detail workflow and runs "
    for name in ("create mode", "detail mode", "mode left out", "no settings"):
        assert refused[name].json()["detail"]["errors"] == [
            outside + "only with settings.mode retouch"
        ], name
    # Nothing refused was recorded or sent; the one accepted request was.
    assert accepted.status_code == 201, accepted.text
    assert [record.id for record in service.store.list("local")] == [
        accepted.json()["id"]
    ]
    assert len(fake_comfyui.prompts) == 1


def test_detail_steps_are_refused_with_a_preset_that_has_detail_too(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    service.registry[DETAIL_WORKFLOW] = _detail_workflow()
    catalog = _catalog(tmp_path, service.registry, detail_workflow=DETAIL_WORKFLOW)
    assert catalog.enabled[PRESET_NAME].detail is not None
    with TestClient(create_app(service, catalog)) as client:
        refused = client.post(
            "/jobs", json=_payload(detail={"detector": "bbox/boxes.pt"})
        )

    assert refused.status_code == 422
    assert refused.json()["code"] == "invalid_inputs"
    assert refused.json()["detail"]["errors"] == [
        (
            "detail at generate time runs with the preset's text-to-image workflow "
            f"{TXT2IMG_WORKFLOW!r}"
        )
    ]
    assert service.store.list("local") == []
    assert fake_comfyui.prompts == []


def test_the_service_runs_mask_detail_only_on_a_mask_and_without_detail(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    source = _encoded(_png())
    mask = _encoded(_mask())

    with pytest.raises(
        InvalidInputs, match="mask detail takes its region from the mask"
    ):
        service.create(
            "local",
            MASK_DETAIL_WORKFLOW,
            {},
            source_data=source,
            mask_data=mask,
            detail={"workflow": MASK_DETAIL_WORKFLOW, "steps": []},
            mask_detail=True,
        )
    with pytest.raises(InvalidInputs, match="mask detail needs a workflow with a mask"):
        service.create(
            "local", TXT2IMG_WORKFLOW, {}, source_data=source, mask_detail=True
        )
    assert service.store.list("local") == []
    assert fake_comfyui.prompts == []


def test_the_mask_detail_settings_are_part_of_the_idempotent_request(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog(tmp_path, service.registry)
    headers = {"Idempotency-Key": "mask-detail-1"}
    changed = copy.deepcopy(_payload())
    changed["inputs"]["crop_factor"] = 4.0
    with TestClient(create_app(service, catalog)) as client:
        first = client.post("/jobs", json=_payload(), headers=headers)
        replay = client.post("/jobs", json=_payload(), headers=headers)
        conflict = client.post("/jobs", json=changed, headers=headers)

    assert first.status_code == 201
    assert replay.status_code == 200 and replay.json()["id"] == first.json()["id"]
    assert conflict.status_code == 409
    assert conflict.json()["code"] == "idempotency_conflict"
    assert len(fake_comfyui.prompts) == 1


@pytest.mark.parametrize(
    ("node", "message"),
    [
        (
            {"class_type": "UltralyticsDetectorProvider", "inputs": {"model_name": ""}},
            "UltralyticsDetectorProvider",
        ),
        ({"class_type": "SAMLoader", "inputs": {"model_name": "sam.pth"}}, "SAMLoader"),
    ],
)
def test_the_registry_rules_hold_for_a_mask_detail_workflow(
    tmp_path, node, message
) -> None:
    workflow_dir = tmp_path / "workflows"
    workflow_dir.mkdir()
    for suffix in ("api.json", "contract.yaml"):
        shutil.copy(TEMPLATES / f"mask-detail-my-model.{suffix}", workflow_dir)
    assert "mask-detail-my-model" in load_registry(workflow_dir)
    path = workflow_dir / "mask-detail-my-model.api.json"
    api = json.loads(path.read_text())
    api["20"] = node
    path.write_text(json.dumps(api))

    with pytest.raises(ValueError, match=message):
        load_registry(workflow_dir)
