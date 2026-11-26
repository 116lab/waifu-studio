from __future__ import annotations

import base64
import copy
import hashlib
import io
import json
import os
from pathlib import Path

import pytest
import yaml
from fastapi.testclient import TestClient
from PIL import Image
from waifu_api.app import create_app
from waifu_api.comfyui import ComfyUIBackend
from waifu_api.detail import (
    DetectorFiles,
    DetectorUnavailable,
    chain_detail_steps,
    combine_detail,
    registered_detectors,
    step_seed,
)
from waifu_api.images import ImageStore
from waifu_api.jobs import InvalidInputs, JobService
from waifu_api.lora_chain import LoraSpec, apply_lora_chain
from waifu_api.models_lock import (
    DETECTOR_DIRECTORIES,
    ModelLockEntry,
    ModelsLock,
    load_lock,
)
from waifu_api.presets import PresetLora, load_presets
from waifu_api.store import SqliteJobStore
from waifu_api.workflows import Workflow, WorkflowContract, load_registry

from apps.api.tests.fakes.definitions import (
    MODEL_FILENAME,
    PRESET_NAME,
    TXT2IMG_WORKFLOW,
)

TEMPLATES = Path(__file__).resolve().parents[3] / "docs" / "examples" / "checkpoint"
DETAIL_WORKFLOW = "detail-example-model"
DETECTOR = "bbox/boxes.pt"
STEP_KEYS = {"detector", "denoise", "threshold", "crop_factor", "guide_size"}


def _detail_workflow() -> Workflow:
    api = json.loads((TEMPLATES / "detail-my-model.api.json").read_text())
    api["1"]["inputs"]["ckpt_name"] = MODEL_FILENAME
    contract = yaml.safe_load((TEMPLATES / "detail-my-model.contract.yaml").read_text())
    return Workflow(api=api, contract=WorkflowContract.model_validate(contract))


def _detector_bytes(name: str) -> bytes:
    return f"detector {name}".encode()


def _detector_files(tmp_path: Path, detectors) -> DetectorFiles:
    """A checker whose lock pins each named detector, with each file written to match."""
    models = tmp_path / "models"
    entries = []
    for name in detectors:
        detector_type, filename = name.split("/")
        path = models / DETECTOR_DIRECTORIES[detector_type] / filename
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(_detector_bytes(name))
        entries.append(_detector_entry(filename, detector_type, _detector_bytes(name)))
    return DetectorFiles(ModelsLock(models=entries), models)


def _service(tmp_path: Path, fake_comfyui, detectors=(DETECTOR,)) -> JobService:
    registry = load_registry()
    registry[DETAIL_WORKFLOW] = _detail_workflow()
    return JobService(
        registry,
        SqliteJobStore(tmp_path / "api.sqlite"),
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
        history_sleep=lambda _: None,
        detectors=lambda: detectors,
        detector_files=_detector_files(tmp_path, detectors),
    )


def _catalog(
    tmp_path: Path,
    service: JobService,
    lock: ModelsLock | None = None,
    **preset_changes,
):
    presets_dir = tmp_path / "detail-presets"
    presets_dir.mkdir(exist_ok=True)
    (presets_dir / "deploy.yaml").write_text(
        f"enabled: [{PRESET_NAME}]\ndefault: {PRESET_NAME}\n"
    )
    definition = {
        "workflow": TXT2IMG_WORKFLOW,
        "detail_workflow": DETAIL_WORKFLOW,
        "params": {"steps": 25, "cfg": 7.0, "width": 1024, "height": 1024},
        **preset_changes,
    }
    (presets_dir / f"{PRESET_NAME}.preset.yaml").write_text(
        yaml.safe_dump(definition, sort_keys=False)
    )
    return load_presets(workflows=service.registry, presets_dir=presets_dir, lock=lock)


def _png(size=(8, 6)) -> bytes:
    output = io.BytesIO()
    Image.new("RGB", size, (20, 30, 40)).save(output, format="PNG")
    return output.getvalue()


def _settings(mode: str) -> dict:
    return {
        "version": 2,
        "prompt": "a lighthouse",
        "negative_prompt": "blurry",
        "style_tags": [],
        "negative_tags": [],
        "tag_groups": [],
        "rating": None,
        "characters": [],
        "mode": mode,
    }


def _generate(
    client: TestClient, detail: dict | None, headers: dict | None = None, **changes
) -> object:
    payload = {
        "workflow": TXT2IMG_WORKFLOW,
        "preset": PRESET_NAME,
        "inputs": {"prompt": "a lighthouse", "negative_prompt": "blurry", "seed": 7},
        "settings": _settings("create"),
        **({"detail": detail} if detail is not None else {}),
        **changes,
    }
    return client.post("/jobs", json=payload, headers=headers)


def _complete(service, fake_comfyui, job_id: str, node: str, data: bytes) -> None:
    record = service.store.get(job_id)
    fake_comfyui.set_image(f"{job_id}.png", "", "temp", data)
    fake_comfyui.complete(
        record.backend_ref,
        {
            node: {
                "images": [
                    {"filename": f"{job_id}.png", "subfolder": "", "type": "temp"}
                ]
            }
        },
    )


def _class_nodes(prompt: dict, class_type: str) -> list[str]:
    return [
        node_id for node_id, node in prompt.items() if node["class_type"] == class_type
    ]


def test_generate_time_detail_runs_in_the_same_prompt_and_ends_with_the_detailed_image(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog(tmp_path, service)
    with TestClient(create_app(service, catalog)) as client:
        created = _generate(client, {"detector": DETECTOR, "denoise": 0.35})
        job_id = created.json()["id"]
        prompt = fake_comfyui.prompts[0]["prompt"]
        (detailer,) = _class_nodes(prompt, "DetailerForEach")
        (preview,) = _class_nodes(prompt, "PreviewImage")
        _complete(service, fake_comfyui, job_id, preview, _png())
        finished = client.get(f"/jobs/{job_id}").json()

    assert created.status_code == 201
    assert len(fake_comfyui.prompts) == 1
    # The generated image goes straight into the detail stage, which alone is shown.
    decoded = service.registry[TXT2IMG_WORKFLOW].api["7"]["inputs"]["images"]
    assert prompt[detailer]["inputs"]["image"] == decoded
    assert prompt[preview]["inputs"]["images"] == [detailer, 0]
    assert "7" not in prompt
    (loader,) = _class_nodes(prompt, "CheckpointLoaderSimple")
    assert loader == "1" and prompt[detailer]["inputs"]["model"] == ["1", 0]
    (segs,) = _class_nodes(prompt, "BboxDetectorSEGS")
    assert prompt[segs]["inputs"]["image"] == decoded
    (provider,) = _class_nodes(prompt, "UltralyticsDetectorProvider")
    assert prompt[provider]["inputs"]["model_name"] == DETECTOR
    assert prompt[segs]["inputs"]["threshold"] == 0.5
    assert prompt[detailer]["inputs"]["denoise"] == 0.35
    # The detail stage shares the generation's seed and prompts.
    assert prompt[detailer]["inputs"]["seed"] == 7
    positive = prompt[detailer]["inputs"]["positive"][0]
    assert prompt[positive]["inputs"]["text"] == "a lighthouse"
    assert not _class_nodes(prompt, "LoadImage")

    assert finished["state"] == "succeeded"
    assert len(finished["images"]) == 1
    assert finished["inputs"]["detail"] == {
        "workflow": DETAIL_WORKFLOW,
        "steps": [
            {
                "detector": DETECTOR,
                "denoise": 0.35,
                "threshold": 0.5,
                "crop_factor": 3.0,
                "guide_size": 512,
            }
        ],
    }
    assert finished["settings"]["mode"] == "create"


def test_detail_on_an_existing_image_runs_the_detail_workflow_as_a_new_job(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog(tmp_path, service)
    data = _png()
    with TestClient(create_app(service, catalog)) as client:
        origin_id = _generate(client, None).json()["id"]
        _complete(service, fake_comfyui, origin_id, "7", data)
        assert client.get(f"/jobs/{origin_id}").json()["state"] == "succeeded"
        created = client.post(
            "/jobs",
            json={
                "workflow": DETAIL_WORKFLOW,
                "preset": PRESET_NAME,
                "source": {"kind": "image", "job_id": origin_id, "index": 0},
                "inputs": {
                    "prompt": "a lighthouse",
                    "negative_prompt": "blurry",
                    "detector": DETECTOR,
                    "denoise": 0.45,
                    "threshold": 0.3,
                },
                "settings": _settings("detail"),
            },
        )
        job = created.json()
        detail_jobs = client.get("/jobs", params={"kind": "detail"}).json()
        create_jobs = client.get("/jobs", params={"kind": "create"}).json()

    assert created.status_code == 201
    prompt = fake_comfyui.prompts[1]["prompt"]
    assert prompt["9"]["inputs"]["image"].startswith(
        job["inputs"]["source_image"]["sha256"]
    )
    assert prompt["4"]["inputs"]["model_name"] == DETECTOR
    assert prompt["5"]["inputs"]["threshold"] == 0.3
    assert prompt["6"]["inputs"]["denoise"] == 0.45
    assert job["inputs"]["source_image"]["kind"] == "image"
    assert job["inputs"]["source_image"]["job_id"] == origin_id
    # The single-step request, with its settings in inputs, is recorded as one step.
    assert not STEP_KEYS & set(job["inputs"])
    assert job["inputs"]["detail"] == {
        "workflow": DETAIL_WORKFLOW,
        "steps": [
            {
                "detector": DETECTOR,
                "denoise": 0.45,
                "threshold": 0.3,
                "crop_factor": 3.0,
                "guide_size": 512,
            }
        ],
    }
    assert job["settings"]["mode"] == "detail"
    assert [item["id"] for item in detail_jobs] == [job["id"]]
    assert [item["id"] for item in create_jobs] == [origin_id]


def test_a_preset_without_a_detail_workflow_is_unchanged_and_refuses_detail(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog(tmp_path, service, detail_workflow=None)
    with TestClient(create_app(service, catalog)) as client:
        plain = _generate(client, None)
        at_generate = _generate(client, {"detector": DETECTOR})
        on_image = client.post(
            "/jobs",
            json={
                "workflow": TXT2IMG_WORKFLOW,
                "preset": PRESET_NAME,
                "inputs": {},
                "settings": _settings("detail"),
            },
        )
        without_preset = client.post(
            "/jobs",
            json={"workflow": TXT2IMG_WORKFLOW, "detail": {"detector": DETECTOR}},
        )
        presets = client.get("/presets").json()

    assert plain.status_code == 201
    assert "detail" not in plain.json()["inputs"]
    sent = fake_comfyui.prompts[0]["prompt"]
    assert set(sent) == set(service.registry[TXT2IMG_WORKFLOW].api)
    assert sent["7"] == service.registry[TXT2IMG_WORKFLOW].api["7"]
    for refused in (at_generate, on_image, without_preset):
        assert refused.status_code == 422
        assert refused.json()["code"] == "detail_unavailable"
    assert len(fake_comfyui.prompts) == 1
    assert presets[0]["detail"] is None


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"detail": {"detector": "bbox/missing.pt"}}, "is not a registered detector"),
        ({"detail": {"detector": "boxes.pt"}}, "must name a detector"),
        ({"detail": {"detector": DETECTOR, "denoise": 1.5}}, "denoise must be at most"),
        (
            {"detail": {"detector": DETECTOR, "threshold": 0}},
            "threshold must be at least",
        ),
        (
            {"detail": {"detector": DETECTOR}, "workflow": "img2img-example-model"},
            "runs with the preset's text-to-image workflow",
        ),
        (
            {"settings": _settings("detail")},
            "a detail job runs the preset's detail workflow",
        ),
    ],
)
def test_detail_requests_are_refused_with_their_reason(
    tmp_path, fake_comfyui, change, message
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog(tmp_path, service, img2img_workflow="img2img-example-model")
    with TestClient(create_app(service, catalog)) as client:
        payload = {
            "workflow": TXT2IMG_WORKFLOW,
            "preset": PRESET_NAME,
            "inputs": {},
            **change,
        }
        if payload["workflow"] == "img2img-example-model":
            payload["source"] = {"kind": "upload", "data": ""}
        response = client.post("/jobs", json=payload)

    assert response.status_code == 422
    assert response.json()["code"] == "invalid_inputs"
    assert any(message in error for error in response.json()["detail"]["errors"])
    assert fake_comfyui.prompts == []


def test_a_detail_request_with_an_unknown_setting_fails_validation(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog(tmp_path, service)
    with TestClient(create_app(service, catalog)) as client:
        response = _generate(client, {"detector": DETECTOR, "dilation": 4})

    assert response.status_code == 422
    assert response.json()["code"] == "validation_error"


def test_the_detail_settings_are_part_of_the_idempotent_request(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog(tmp_path, service)
    headers = {"Idempotency-Key": "detail-1"}
    with TestClient(create_app(service, catalog)) as client:
        first = _generate(client, {"detector": DETECTOR}, headers=headers)
        again = _generate(client, {"detector": DETECTOR}, headers=headers)
        other = _generate(
            client, {"detector": DETECTOR, "denoise": 0.6}, headers=headers
        )

    assert first.status_code == 201 and again.status_code == 200
    assert again.json()["id"] == first.json()["id"]
    assert other.status_code == 409
    assert len(fake_comfyui.prompts) == 1


def test_cancel_stops_a_detailed_generation_in_either_stage(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog(tmp_path, service)
    with TestClient(create_app(service, catalog)) as client:
        queued_id = _generate(client, {"detector": DETECTOR}).json()["id"]
        queued_ref = service.store.get(queued_id).backend_ref
        dequeued = client.delete(f"/jobs/{queued_id}?only_if_queued=true")
        running_id = _generate(client, {"detector": DETECTOR}).json()["id"]
        running_ref = service.store.get(running_id).backend_ref
        fake_comfyui.start(running_ref)
        assert client.get(f"/jobs/{running_id}").json()["state"] == "running"
        cancelled = client.delete(f"/jobs/{running_id}")

    # Generation and detail are one ComfyUI prompt, so whichever stage is running, the one
    # prompt is what is dequeued or interrupted.
    for sent in fake_comfyui.prompts:
        assert _class_nodes(sent["prompt"], "KSampler")
        assert _class_nodes(sent["prompt"], "DetailerForEach")
    assert dequeued.status_code == cancelled.status_code == 204
    assert fake_comfyui.dequeues == [queued_ref]
    assert fake_comfyui.cancels == [running_ref]
    assert (
        service.store.get(queued_id) is None and service.store.get(running_id) is None
    )
    assert not (tmp_path / "images" / running_id).exists()


def test_a_failure_in_the_detail_stage_fails_the_job_without_an_image(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog(tmp_path, service)
    with TestClient(create_app(service, catalog)) as client:
        job_id = _generate(client, {"detector": DETECTOR}).json()["id"]
        fake_comfyui.fail(
            service.store.get(job_id).backend_ref, "DetailerForEach: out of memory"
        )
        failed = client.get(f"/jobs/{job_id}").json()

    assert failed["state"] == "failed"
    assert failed["images"] == []
    assert "DetailerForEach: out of memory" in failed["error"]
    assert set(failed["inputs"]["detail"]) == {"workflow", "steps"}
    assert set(failed["inputs"]["detail"]["steps"][0]) == STEP_KEYS


def test_presets_list_the_detail_settings_and_the_registered_detectors(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui, detectors=("segm/b.pt", "bbox/a.pt"))
    catalog = _catalog(tmp_path, service)
    with TestClient(create_app(service, catalog)) as client:
        presets = client.get("/presets").json()

    assert presets[0]["detail"] == {
        "workflow": DETAIL_WORKFLOW,
        "denoise": {"default": 0.4, "min": 0.05, "max": 1.0},
        "threshold": {"default": 0.5, "min": 0.05, "max": 1.0},
        "detector": None,
        "detectors": ["bbox/a.pt", "segm/b.pt"],
        "params": {"steps": 25, "cfg": 7.0},
    }


def test_presets_offer_no_detector_without_the_models_folder(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui, detectors=("segm/b.pt", "bbox/a.pt"))
    catalog = _catalog(tmp_path, service)
    # The api's models folder is not there, as on Swarm: no file could be checked.
    service.detector_files = DetectorFiles(
        ModelsLock(models=[_detector_entry("a.pt", "bbox")]), tmp_path / "absent"
    )
    with TestClient(create_app(service, catalog)) as client:
        detail = client.get("/presets").json()[0]["detail"]

    assert detail["workflow"] == DETAIL_WORKFLOW
    assert detail["detectors"] == []


def _detector_entry(
    filename: str, detector_type: str, data: bytes = b"x"
) -> ModelLockEntry:
    return ModelLockEntry(
        filename=filename,
        kind="detector",
        detector_type=detector_type,
        size=len(data),
        sha256=hashlib.sha256(data).hexdigest(),
        source_url="https://models.example.test/d",
        license="test",
        min_vram=512,
        tested_on=[],
        required_by=[],
    )


def test_only_locked_detectors_are_offered_and_accepted_never_a_folder_file(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    models = tmp_path / "models"
    (models / "ultralytics" / "bbox").mkdir(parents=True, exist_ok=True)
    (models / "ultralytics" / "segm").mkdir(parents=True, exist_ok=True)
    # The registered file, with the bytes its lock row pins.
    (models / "ultralytics" / "segm" / "locked.pt").write_bytes(b"x")
    # Files a user or a process dropped into the folders without registering them.
    (models / "ultralytics" / "bbox" / "stray.pt").write_bytes(b"x")
    (models / "ultralytics" / "segm" / "swapped.pt").write_bytes(b"x")
    lock = ModelsLock(models=[_detector_entry("locked.pt", "segm")])
    assert registered_detectors(lock) == ["segm/locked.pt"]
    assert registered_detectors(ModelsLock(models=[])) == []

    monkeypatch.setenv("WAIFU_MODELS_DIR", str(models))
    local = tmp_path / "local"
    local.mkdir()
    (local / "models.lock.yaml").write_text(
        yaml.safe_dump({"models": [entry.model_dump() for entry in lock.models]})
    )
    monkeypatch.setenv("WAIFU_LOCAL_DIR", str(local))
    service = _service(tmp_path, fake_comfyui)
    service.detectors = None
    service.detector_files = None
    catalog = _catalog(tmp_path, service)
    with TestClient(create_app(service, catalog)) as client:
        offered = client.get("/presets").json()[0]["detail"]["detectors"]
        accepted = _generate(client, {"detector": "segm/locked.pt"})
        stray = _generate(client, {"detector": "bbox/stray.pt"})
        swapped = _generate(client, {"detector": "segm/swapped.pt"})
        # Every step goes through the same lock-only check.
        locked_steps = [{"detector": "segm/locked.pt"}] * 2
        steps_accepted = _generate(client, locked_steps)
        stray_step = _generate(
            client, [{"detector": "segm/locked.pt"}, {"detector": "bbox/stray.pt"}]
        )

    assert offered == ["segm/locked.pt"]
    assert accepted.status_code == 201
    for refused, name in ((stray, "bbox/stray.pt"), (swapped, "segm/swapped.pt")):
        assert refused.status_code == 422
        assert refused.json()["detail"]["errors"] == [
            f"detector {name!r} is not a registered detector"
        ]
    assert steps_accepted.status_code == 201
    assert stray_step.status_code == 422
    assert stray_step.json()["detail"]["errors"] == [
        "detail step 2: detector 'bbox/stray.pt' is not a registered detector"
    ]
    assert len(fake_comfyui.prompts) == 2


def _with_detail_change(service: JobService, change) -> None:
    workflow = service.registry[DETAIL_WORKFLOW]
    api = copy.deepcopy(workflow.api)
    contract = workflow.contract.model_dump()
    change(api, contract)
    service.registry[DETAIL_WORKFLOW] = Workflow(
        api=api, contract=WorkflowContract.model_validate(contract)
    )


@pytest.mark.parametrize(
    ("change", "message"),
    [
        (
            lambda api, contract: api["1"]["inputs"].update(
                ckpt_name="other.safetensors"
            ),
            "uses checkpoint 'other.safetensors'",
        ),
        (
            lambda api, contract: contract["inputs"].pop("detector"),
            "must have a detector input named 'detector'",
        ),
        (
            lambda api, contract: contract["inputs"].update(
                image=contract["inputs"].pop("source_image")
            ),
            "exactly one image input named 'source_image'",
        ),
        (
            lambda api, contract: contract["inputs"]["threshold"].update(min=None),
            "threshold input must have finite, ordered bounds",
        ),
        (
            lambda api, contract: contract["inputs"].pop("steps"),
            "does not define preset params: steps",
        ),
        (
            lambda api, contract: api.update(
                {"8": {"class_type": "PreviewImage", "inputs": {"images": ["6", 0]}}}
            ),
            "must show its result in exactly one PreviewImage",
        ),
        (
            lambda api, contract: api["6"]["inputs"].update(image=["9", 1]),
            "must read only the image of the source_image node",
        ),
        (
            lambda api, contract: contract["inputs"]["detector"].update(
                default="bbox/unregistered.pt"
            ),
            "is not a detector row with a sha256 in models.lock.yaml",
        ),
        (
            lambda api, contract: contract["inputs"]["crop_factor"].update(
                node="1", field="ckpt_name"
            ),
            "crop_factor must set a node that reads the source_image or the detector",
        ),
        (
            lambda api, contract: api["7"]["inputs"].update(images=["2", 0]),
            "must show an image made from the source_image in its PreviewImage",
        ),
    ],
)
def test_a_preset_detail_workflow_is_validated_like_img2img_and_more(
    tmp_path, fake_comfyui, change, message
) -> None:
    service = _service(tmp_path, fake_comfyui)
    _with_detail_change(service, change)
    with pytest.raises(ValueError, match=message):
        _catalog(tmp_path, service)


def test_a_preset_detail_workflow_needs_a_known_workflow_and_one_generation_preview(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with pytest.raises(ValueError, match="names unknown detail workflow 'nope'"):
        _catalog(tmp_path, service, detail_workflow="nope")
    service.registry[TXT2IMG_WORKFLOW].api["9"] = {
        "class_type": "PreviewImage",
        "inputs": {"images": ["6", 0]},
    }
    with pytest.raises(ValueError, match="must show its result in exactly one"):
        _catalog(tmp_path, service)


def test_a_registered_default_detector_is_accepted(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    _with_detail_change(
        service,
        lambda api, contract: contract["inputs"]["detector"].update(default=DETECTOR),
    )
    # A file in the folder is not enough; only the lock registers a detector.
    (tmp_path / "models" / "ultralytics" / "bbox").mkdir(parents=True, exist_ok=True)
    (tmp_path / "models" / "ultralytics" / "bbox" / "boxes.pt").write_bytes(b"x")
    with pytest.raises(ValueError, match="is not a detector row with a sha256"):
        _catalog(tmp_path, service)

    lock = load_lock()
    lock = ModelsLock(models=[*lock.models, _detector_entry("boxes.pt", "bbox")])
    catalog = _catalog(tmp_path, service, lock=lock)

    assert catalog.enabled[PRESET_NAME].detail.detector == DETECTOR


def test_the_detail_stage_reuses_the_generations_lora_chain(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    service = _service(tmp_path, fake_comfyui)
    lora = PresetLora(
        name="style.safetensors",
        strength_model=0.8,
        strength_clip=0.6,
        sha256=None,
        license="test",
        source_url="https://models.example.test/l",
    )
    service.registry[TXT2IMG_WORKFLOW] = _with_lora_chain(
        service.registry[TXT2IMG_WORKFLOW]
    )
    record, _created = service.create(
        "local",
        TXT2IMG_WORKFLOW,
        {"seed": 3},
        preset=PRESET_NAME,
        loras=[lora],
        detail={"workflow": DETAIL_WORKFLOW, "steps": [{"detector": DETECTOR}]},
    )

    prompt = fake_comfyui.prompts[0]["prompt"]
    # The LoRA is loaded once; both stages read the end of the generation's chain.
    (loader,) = _class_nodes(prompt, "LoraLoader")
    assert prompt[loader]["inputs"]["model"] == ["1", 0]
    assert prompt[loader]["inputs"]["clip"] == ["1", 1]
    (sampler,) = _class_nodes(prompt, "KSampler")
    assert prompt[sampler]["inputs"]["model"] == [loader, 0]
    (detailer,) = _class_nodes(prompt, "DetailerForEach")
    assert prompt[detailer]["inputs"]["model"] == [loader, 0]
    assert prompt[detailer]["inputs"]["clip"] == [loader, 1]
    assert prompt[detailer]["inputs"]["vae"] == ["1", 2]
    for encoder in ("positive", "negative"):
        node = prompt[detailer]["inputs"][encoder][0]
        assert prompt[node]["inputs"]["clip"] == [loader, 1]
    assert record.inputs["loras"][0]["name"] == "style.safetensors"

    _with_detail_change(service, lambda api, contract: contract.update(lora_chain=None))
    with pytest.raises(InvalidInputs, match="does not support preset LoRAs"):
        service.create(
            "local",
            TXT2IMG_WORKFLOW,
            {},
            loras=[lora],
            detail={"workflow": DETAIL_WORKFLOW, "steps": [{"detector": DETECTOR}]},
        )


def _with_lora_chain(workflow: Workflow) -> Workflow:
    contract = workflow.contract.model_dump()
    contract["lora_chain"] = {
        "model_source": ["1", 0],
        "clip_source": ["1", 1],
        "model_targets": [{"node": "5", "field": "model"}],
        "clip_targets": [{"node": "8", "field": "clip"}],
    }
    return Workflow(
        api=workflow.api, contract=WorkflowContract.model_validate(contract)
    )


def test_combining_renumbers_the_detail_graph_and_shares_the_checkpoint() -> None:
    base = {
        "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "m"}},
        "5": {"class_type": "KSampler", "inputs": {}},
        "6": {
            "class_type": "VAEDecode",
            "inputs": {"samples": ["5", 0], "vae": ["1", 2]},
        },
        "12": {"class_type": "PreviewImage", "inputs": {"images": ["6", 0]}},
        "x": {"class_type": "Note", "inputs": {}},
    }
    detail = _detail_workflow().api
    loras = [LoraSpec(name="a.safetensors")]
    detail = apply_lora_chain(detail, _detail_workflow().contract.lora_chain, loras)

    combined = combine_detail(base, detail, "9")

    assert set(combined) - set(base) == {str(number) for number in range(13, 20)}
    assert "12" not in combined and "x" in combined
    assert combined["1"] == base["1"]
    assert _class_nodes(combined, "CheckpointLoaderSimple") == ["1"]
    (lora,) = _class_nodes(combined, "LoraLoader")
    assert combined[lora]["inputs"]["model"] == ["1", 0]
    (detailer,) = _class_nodes(combined, "DetailerForEach")
    assert combined[detailer]["inputs"]["image"] == ["6", 0]
    assert combined[detailer]["inputs"]["model"] == [lora, 0]
    assert combined[detailer]["inputs"]["vae"] == ["1", 2]
    (preview,) = _class_nodes(combined, "PreviewImage")
    assert combined[preview]["inputs"]["images"] == [detailer, 0]
    for node in combined.values():
        for value in node["inputs"].values():
            if isinstance(value, list) and len(value) == 2:
                assert value[0] in combined, json.dumps(node)
    # The inputs are left as they were.
    assert base["12"]["class_type"] == "PreviewImage"


SECOND = "segm/masks.pt"
THIRD = "bbox/hands.pt"


def _links_resolve(prompt: dict) -> None:
    for node in prompt.values():
        for value in node["inputs"].values():
            if isinstance(value, list) and len(value) == 2 and type(value[1]) is int:
                assert value[0] in prompt, json.dumps(node)


def _step_chain(prompt: dict) -> list[dict]:
    """Each step's detailer, detector node and provider, in the order the image passes them,
    from the one PreviewImage back to the image the first step read."""
    (preview,) = _class_nodes(prompt, "PreviewImage")
    steps = []
    node = prompt[preview]["inputs"]["images"][0]
    while prompt[node]["class_type"] == "DetailerForEach":
        segs = prompt[node]["inputs"]["segs"][0]
        steps.append(
            {
                "detailer": node,
                "segs": segs,
                "provider": prompt[segs]["inputs"]["bbox_detector"][0],
                "image": prompt[node]["inputs"]["image"],
            }
        )
        node = prompt[node]["inputs"]["image"][0]
    return list(reversed(steps))


def test_detail_steps_run_in_order_in_one_prompt_each_on_the_image_before(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui, detectors=(DETECTOR, SECOND, THIRD))
    catalog = _catalog(tmp_path, service)
    steps = [
        {"detector": DETECTOR, "denoise": 0.35},
        {"detector": SECOND, "threshold": 0.3},
        {"detector": THIRD, "denoise": 0.5, "guide_size": 384},
    ]
    with TestClient(create_app(service, catalog)) as client:
        created = _generate(client, steps)
        job_id = created.json()["id"]
        prompt = fake_comfyui.prompts[0]["prompt"]
        (preview,) = _class_nodes(prompt, "PreviewImage")
        _complete(service, fake_comfyui, job_id, preview, _png())
        finished = client.get(f"/jobs/{job_id}").json()

    assert created.status_code == 201
    assert len(fake_comfyui.prompts) == 1
    chain = _step_chain(prompt)
    assert len(chain) == len(_class_nodes(prompt, "DetailerForEach")) == 3
    assert len(_class_nodes(prompt, "BboxDetectorSEGS")) == 3
    assert len(_class_nodes(prompt, "UltralyticsDetectorProvider")) == 3
    # The first step reads the generated image; each later one the image the step before made,
    # for its detector and its detailer alike. Only the last step is shown.
    decoded = service.registry[TXT2IMG_WORKFLOW].api["7"]["inputs"]["images"]
    expected = [decoded] + [[step["detailer"], 0] for step in chain[:-1]]
    assert [step["image"] for step in chain] == expected
    assert [prompt[step["segs"]]["inputs"]["image"] for step in chain] == expected
    assert prompt[preview]["inputs"]["images"] == [chain[-1]["detailer"], 0]
    detailers = [prompt[step["detailer"]]["inputs"] for step in chain]
    assert [prompt[step["provider"]]["inputs"]["model_name"] for step in chain] == [
        DETECTOR,
        SECOND,
        THIRD,
    ]
    assert [prompt[step["segs"]]["inputs"]["threshold"] for step in chain] == [
        0.5,
        0.3,
        0.5,
    ]
    assert [inputs["denoise"] for inputs in detailers] == [0.35, 0.4, 0.5]
    assert [inputs["guide_size"] for inputs in detailers] == [512, 512, 384]
    # Each step's seed is the job's plus its position.
    assert [inputs["seed"] for inputs in detailers] == [7, 8, 9]
    # The steps share one checkpoint and one pair of prompts.
    (loader,) = _class_nodes(prompt, "CheckpointLoaderSimple")
    assert {tuple(inputs["model"]) for inputs in detailers} == {(loader, 0)}
    assert len({tuple(inputs["positive"]) for inputs in detailers}) == 1
    assert len({tuple(inputs["negative"]) for inputs in detailers}) == 1
    base_encoders = _class_nodes(
        service.registry[TXT2IMG_WORKFLOW].api, "CLIPTextEncode"
    )
    assert len(_class_nodes(prompt, "CLIPTextEncode")) == len(base_encoders) + 2
    _links_resolve(prompt)

    assert finished["state"] == "succeeded"
    assert len(finished["images"]) == 1
    assert finished["inputs"]["detail"] == {
        "workflow": DETAIL_WORKFLOW,
        "steps": [
            {**defaults, **step}
            for defaults, step in zip(
                [
                    {
                        "denoise": 0.4,
                        "threshold": 0.5,
                        "crop_factor": 3.0,
                        "guide_size": 512,
                    }
                ]
                * 3,
                steps,
                strict=True,
            )
        ],
    }


def test_detail_steps_share_the_generations_lora_chain(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui, detectors=(DETECTOR, SECOND))
    lora = PresetLora(
        name="style.safetensors",
        strength_model=0.8,
        strength_clip=0.6,
        sha256=None,
        license="test",
        source_url="https://models.example.test/l",
    )
    service.registry[TXT2IMG_WORKFLOW] = _with_lora_chain(
        service.registry[TXT2IMG_WORKFLOW]
    )
    service.create(
        "local",
        TXT2IMG_WORKFLOW,
        {"seed": 3},
        loras=[lora],
        detail={
            "workflow": DETAIL_WORKFLOW,
            "steps": [{"detector": DETECTOR}, {"detector": SECOND}],
        },
    )

    prompt = fake_comfyui.prompts[0]["prompt"]
    # The LoRA is loaded once, by the generation; every step reads the end of its chain.
    (loader,) = _class_nodes(prompt, "LoraLoader")
    chain = _step_chain(prompt)
    assert len(chain) == 2
    shared = {
        (
            tuple(prompt[step["detailer"]]["inputs"]["model"]),
            tuple(prompt[step["detailer"]]["inputs"]["clip"]),
        )
        for step in chain
    }
    assert len(shared) == 1
    assert shared == {((loader, 0), (loader, 1))}
    _links_resolve(prompt)


def test_detail_steps_on_an_existing_image_chain_from_its_source(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui, detectors=(DETECTOR, SECOND))
    catalog = _catalog(tmp_path, service)
    with TestClient(create_app(service, catalog)) as client:
        origin_id = _generate(client, None).json()["id"]
        _complete(service, fake_comfyui, origin_id, "7", _png())
        assert client.get(f"/jobs/{origin_id}").json()["state"] == "succeeded"
        created = client.post(
            "/jobs",
            json={
                "workflow": DETAIL_WORKFLOW,
                "preset": PRESET_NAME,
                "source": {"kind": "image", "job_id": origin_id, "index": 0},
                "inputs": {"prompt": "a lighthouse", "seed": 41},
                "detail": [
                    {"detector": DETECTOR, "denoise": 0.45},
                    {"detector": SECOND, "threshold": 0.3},
                ],
                "settings": _settings("detail"),
            },
        )
        job = created.json()

    assert created.status_code == 201, created.text
    prompt = fake_comfyui.prompts[1]["prompt"]
    (source,) = _class_nodes(prompt, "LoadImage")
    assert source == "9"
    assert prompt["9"]["inputs"]["image"].startswith(
        job["inputs"]["source_image"]["sha256"]
    )
    chain = _step_chain(prompt)
    # The first step keeps the template's own nodes and reads the source.
    assert chain[0]["detailer"] == "6"
    assert [step["image"] for step in chain] == [["9", 0], ["6", 0]]
    assert [prompt[step["provider"]]["inputs"]["model_name"] for step in chain] == [
        DETECTOR,
        SECOND,
    ]
    assert [prompt[step["detailer"]]["inputs"]["seed"] for step in chain] == [41, 42]
    assert [prompt[step["detailer"]]["inputs"]["denoise"] for step in chain] == [
        0.45,
        0.4,
    ]
    assert [prompt[step["segs"]]["inputs"]["threshold"] for step in chain] == [0.5, 0.3]
    _links_resolve(prompt)
    assert not STEP_KEYS & set(job["inputs"])
    assert job["inputs"]["seed"] == 41
    assert [step["detector"] for step in job["inputs"]["detail"]["steps"]] == [
        DETECTOR,
        SECOND,
    ]


def test_an_empty_detail_list_is_no_detail(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog(tmp_path, service)
    with TestClient(create_app(service, catalog)) as client:
        created = _generate(client, [])

    assert created.status_code == 201
    assert "detail" not in created.json()["inputs"]
    assert set(fake_comfyui.prompts[0]["prompt"]) == set(
        service.registry[TXT2IMG_WORKFLOW].api
    )


@pytest.mark.parametrize(
    ("change", "errors"),
    [
        (
            {"detail": [{"detector": DETECTOR}, {"detector": "bbox/missing.pt"}]},
            ["detail step 2: detector 'bbox/missing.pt' is not a registered detector"],
        ),
        (
            {
                "detail": [
                    {"detector": DETECTOR},
                    {"detector": DETECTOR},
                    {"detector": DETECTOR, "denoise": 1.5},
                ]
            },
            ["detail step 3: denoise must be at most 1.0"],
        ),
        (
            {"detail": [{"detector": DETECTOR, "threshold": 0}] * 2},
            ["threshold must be at least 0.05"],
        ),
        (
            {"detail": [{"detector": DETECTOR}], "inputs": {"seed": -1}},
            ["seed must be at least 0"],
        ),
    ],
)
def test_each_detail_step_is_validated_and_named_in_its_error(
    tmp_path, fake_comfyui, change, errors
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog(tmp_path, service)
    with TestClient(create_app(service, catalog)) as client:
        payload = {"workflow": TXT2IMG_WORKFLOW, "preset": PRESET_NAME, **change}
        response = client.post("/jobs", json=payload)

    assert response.status_code == 422
    assert response.json()["code"] == "invalid_inputs"
    assert response.json()["detail"]["errors"] == errors
    assert fake_comfyui.prompts == []


def test_a_detail_job_takes_its_settings_from_steps_or_inputs_not_both(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog(tmp_path, service)
    with TestClient(create_app(service, catalog)) as client:
        origin_id = _generate(client, None).json()["id"]
        _complete(service, fake_comfyui, origin_id, "7", _png())
        response = client.post(
            "/jobs",
            json={
                "workflow": DETAIL_WORKFLOW,
                "preset": PRESET_NAME,
                "source": {"kind": "image", "job_id": origin_id, "index": 0},
                "inputs": {"threshold": 0.3},
                "detail": [{"detector": DETECTOR}],
                "settings": _settings("detail"),
            },
        )

    assert response.status_code == 422
    assert response.json()["code"] == "invalid_inputs"
    assert response.json()["detail"]["errors"] == [
        "a detail job takes its detail settings from its detail steps"
    ]
    assert len(fake_comfyui.prompts) == 1


def test_more_than_four_detail_steps_fail_validation(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog(tmp_path, service)
    with TestClient(create_app(service, catalog)) as client:
        four = _generate(client, [{"detector": DETECTOR}] * 4)
        five = _generate(client, [{"detector": DETECTOR}] * 5)

    assert four.status_code == 201
    assert five.status_code == 422
    assert five.json()["code"] == "validation_error"
    assert len(fake_comfyui.prompts) == 1
    with pytest.raises(InvalidInputs, match="from 1 to 4 steps, not 5"):
        service.create(
            "local",
            TXT2IMG_WORKFLOW,
            {},
            detail={"workflow": DETAIL_WORKFLOW, "steps": [{"detector": DETECTOR}] * 5},
        )


def test_every_detail_step_is_part_of_the_idempotent_request(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui, detectors=(DETECTOR, SECOND))
    catalog = _catalog(tmp_path, service)
    headers = {"Idempotency-Key": "detail-steps"}
    steps = [{"detector": DETECTOR}, {"detector": SECOND}]
    with TestClient(create_app(service, catalog)) as client:
        first = _generate(client, steps, headers=headers)
        again = _generate(client, steps, headers=headers)
        reordered = _generate(client, steps[::-1], headers=headers)
        changed = _generate(
            client, [steps[0], {**steps[1], "denoise": 0.6}], headers=headers
        )
        shorter = _generate(client, steps[:1], headers=headers)
        single = _generate(
            client, {"detector": DETECTOR}, headers={"Idempotency-Key": "s"}
        )
        as_list = _generate(
            client, [{"detector": DETECTOR}], headers={"Idempotency-Key": "s"}
        )

    assert first.status_code == 201 and again.status_code == 200
    assert again.json()["id"] == first.json()["id"]
    for conflict in (reordered, changed, shorter):
        assert conflict.status_code == 409
    # One step sent as an object is the same request as a list of that one step.
    assert single.status_code == 201 and as_list.status_code == 200
    assert as_list.json()["id"] == single.json()["id"]
    assert len(fake_comfyui.prompts) == 2


def test_cancel_and_failure_cover_every_detail_step(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui, detectors=(DETECTOR, SECOND))
    catalog = _catalog(tmp_path, service)
    steps = [{"detector": DETECTOR}, {"detector": SECOND}]
    with TestClient(create_app(service, catalog)) as client:
        queued_id = _generate(client, steps).json()["id"]
        queued_ref = service.store.get(queued_id).backend_ref
        dequeued = client.delete(f"/jobs/{queued_id}?only_if_queued=true")
        running_id = _generate(client, steps).json()["id"]
        running_ref = service.store.get(running_id).backend_ref
        fake_comfyui.start(running_ref)
        cancelled = client.delete(f"/jobs/{running_id}")
        failing_id = _generate(client, steps).json()["id"]
        fake_comfyui.fail(
            service.store.get(failing_id).backend_ref, "DetailerForEach: step 2 failed"
        )
        failed = client.get(f"/jobs/{failing_id}").json()

    # All steps are in the one prompt that is dequeued, interrupted or failed.
    for sent in fake_comfyui.prompts:
        assert len(_class_nodes(sent["prompt"], "DetailerForEach")) == 2
    assert dequeued.status_code == cancelled.status_code == 204
    assert fake_comfyui.dequeues == [queued_ref]
    assert fake_comfyui.cancels == [running_ref]
    assert failed["state"] == "failed" and failed["images"] == []
    assert len(failed["inputs"]["detail"]["steps"]) == 2


def test_chaining_numbers_each_later_step_above_the_graph_and_keeps_the_first() -> None:
    workflow = _detail_workflow()
    api = apply_lora_chain(
        workflow.api, workflow.contract.lora_chain, [LoraSpec(name="a.safetensors")]
    )
    (lora,) = _class_nodes(api, "LoraLoader")
    resolved = {"detector": DETECTOR, "seed": 5, "denoise": 0.4, "threshold": 0.5}

    chained = chain_detail_steps(
        workflow, api, [resolved, {**resolved, "detector": SECOND}]
    )

    # Steps repeat the provider, detector, detailer and preview (4, 5, 6 and 7); the second
    # step's copies follow the highest id in id order, and the first step's preview is gone.
    top = max(int(node_id) for node_id in api)
    copies = [str(top + offset) for offset in range(1, 5)]
    assert set(chained) == (set(api) - {"7"}) | set(copies)
    provider, segs, detailer, preview = copies
    assert chained[provider]["inputs"]["model_name"] == SECOND
    assert chained[segs]["inputs"]["bbox_detector"] == [provider, 0]
    assert chained[segs]["inputs"]["image"] == ["6", 0]
    assert chained[detailer]["inputs"]["image"] == ["6", 0]
    assert chained[detailer]["inputs"]["segs"] == [segs, 0]
    assert chained[detailer]["inputs"]["model"] == chained["6"]["inputs"]["model"]
    assert chained[detailer]["inputs"]["model"][0] == lora
    assert chained[detailer]["inputs"]["positive"] == ["2", 0]
    assert chained[detailer]["inputs"]["seed"] == 6
    assert chained[preview]["inputs"]["images"] == [detailer, 0]
    assert chained["4"]["inputs"]["model_name"] == DETECTOR
    assert chained["6"]["inputs"]["seed"] == 5
    assert _class_nodes(chained, "LoraLoader") == [lora]
    _links_resolve(chained)
    # One step keeps the graph's nodes as they were.
    assert set(chain_detail_steps(workflow, api, [resolved])) == set(api)


def test_a_step_seed_wraps_within_the_seed_bounds() -> None:
    assert step_seed(7, 0, 0, 2**64 - 1) == 7
    assert step_seed(7, 3, 0, 2**64 - 1) == 10
    assert step_seed(2**64 - 1, 1, 0, 2**64 - 1) == 0
    assert step_seed(5, 2, None, None) == 7


@pytest.mark.parametrize(
    "detail", [{"detector": DETECTOR}, [{"detector": DETECTOR}, {"detector": SECOND}]]
)
def test_a_batch_of_more_than_one_image_is_refused_before_anything_is_sent(
    tmp_path, fake_comfyui, detail
) -> None:
    service = _service(tmp_path, fake_comfyui, detectors=(DETECTOR, SECOND))
    service.registry[TXT2IMG_WORKFLOW].api["4"]["inputs"]["batch_size"] = 2
    catalog = _catalog(tmp_path, service)
    with TestClient(create_app(service, catalog)) as client:
        refused = _generate(client, detail)
        plain = _generate(client, None)

    assert refused.status_code == 422
    assert refused.json()["code"] == "invalid_inputs"
    assert refused.json()["detail"]["errors"] == [
        "detail redraws one generated image at a time; this generation makes a batch of 2"
    ]
    # Without detail the batch generates as before.
    assert plain.status_code == 201
    assert len(fake_comfyui.prompts) == 1
    assert service.store.list("local")[0].id == plain.json()["id"]


@pytest.mark.parametrize("settings", [None, "create", "retouch"])
@pytest.mark.parametrize(
    "steps",
    [
        {"inputs": {"detector": DETECTOR}},
        {"inputs": {}, "detail": [{"detector": DETECTOR}, {"detector": SECOND}]},
    ],
)
def test_a_detail_workflow_runs_only_as_a_detail_job(
    tmp_path, fake_comfyui, settings, steps
) -> None:
    service = _service(tmp_path, fake_comfyui, detectors=(DETECTOR, SECOND))
    catalog = _catalog(tmp_path, service)
    payload = {
        "workflow": DETAIL_WORKFLOW,
        "preset": PRESET_NAME,
        "source": {"kind": "upload", "data": base64.b64encode(_png()).decode("ascii")},
        **steps,
    }
    if settings is not None:
        payload["settings"] = _settings(settings)
    with TestClient(create_app(service, catalog)) as client:
        refused = client.post("/jobs", json=payload)
        without_preset = client.post("/jobs", json={**payload, "preset": None})
        accepted = client.post(
            "/jobs", json={**payload, "settings": _settings("detail")}
        )

    for response in (refused, without_preset):
        assert response.status_code == 422
        assert response.json()["code"] == "invalid_inputs"
        assert response.json()["detail"]["errors"] == [
            (
                f"workflow {DETAIL_WORKFLOW!r} is a detail workflow and runs only with "
                "settings.mode detail"
            )
        ]
    assert accepted.status_code == 201
    assert accepted.json()["settings"]["mode"] == "detail"
    assert len(accepted.json()["inputs"]["detail"]["steps"]) == len(
        steps.get("detail", [None])
    )
    assert len(fake_comfyui.prompts) == 1


def test_the_service_adds_detail_to_text_to_image_workflows_only(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    # A second detail workflow, so that one detail workflow is asked to take another's steps
    # as a generate-time stage; naming its own workflow makes a detail job instead.
    service.registry["detail-other"] = _detail_workflow()
    detail = {"workflow": "detail-other", "steps": [{"detector": DETECTOR}] * 2}
    upload = base64.b64encode(_png()).decode("ascii")

    for workflow in ("img2img-example-model", DETAIL_WORKFLOW):
        with pytest.raises(
            InvalidInputs, match="detail is added to text-to-image workflows only"
        ):
            service.create("local", workflow, {}, source_data=upload, detail=detail)
    assert fake_comfyui.prompts == []
    assert service.store.list("local") == []


def test_region_prompts_shape_the_generation_and_detail_uses_the_global_prompt(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui, detectors=(DETECTOR, SECOND))
    catalog = _catalog(tmp_path, service)
    with TestClient(create_app(service, catalog)) as client:
        created = _generate(
            client,
            [{"detector": DETECTOR}, {"detector": SECOND}],
            regions={"layout": "side_by_side", "parts": ["red hair", "blue hair"]},
        )

    assert created.status_code == 201
    prompt = fake_comfyui.prompts[0]["prompt"]
    detailers = _class_nodes(prompt, "DetailerForEach")
    assert len(detailers) == 2
    # Every step reads the one global prompt, not the region prompts.
    for detailer in detailers:
        positive = prompt[detailer]["inputs"]["positive"][0]
        assert prompt[positive]["inputs"]["text"] == "a lighthouse"
        assert prompt[detailer]["inputs"]["positive"] != ["2", 0]
    texts = json.dumps(prompt)
    assert "red hair" in texts and "blue hair" in texts


def _replace_detector_file(tmp_path: Path, name: str, data: bytes) -> Path:
    detector_type, filename = name.split("/")
    path = tmp_path / "models" / DETECTOR_DIRECTORIES[detector_type] / filename
    path.write_bytes(data)
    return path


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        (lambda tmp_path, service: None, None),
        (
            # Other bytes of the same size under the registered name.
            lambda tmp_path, service: _replace_detector_file(
                tmp_path, DETECTOR, _detector_bytes(DETECTOR).upper()
            ),
            "at ultralytics/bbox/boxes.pt does not have the sha256 its lock row pins",
        ),
        (
            lambda tmp_path, service: _replace_detector_file(
                tmp_path, DETECTOR, _detector_bytes(DETECTOR) + b"!"
            ),
            "is 23 bytes at ultralytics/bbox/boxes.pt, not the 22 its lock row pins",
        ),
        (
            lambda tmp_path, service: (
                tmp_path / "models" / "ultralytics" / "bbox" / "boxes.pt"
            ).unlink(),
            "has no file at ultralytics/bbox/boxes.pt",
        ),
        (
            # The models folder is not mounted: the check refuses rather than being skipped.
            lambda tmp_path, service: setattr(
                service,
                "detector_files",
                DetectorFiles(
                    ModelsLock(
                        models=[
                            _detector_entry(
                                "boxes.pt", "bbox", _detector_bytes(DETECTOR)
                            )
                        ]
                    ),
                    tmp_path / "absent",
                ),
            ),
            "cannot be checked: the models folder is not available to the api",
        ),
    ],
    ids=["matching", "swapped", "wrong-size", "missing", "unmounted"],
)
def test_a_detector_file_must_be_the_one_its_lock_row_pins_before_anything_is_sent(
    tmp_path, fake_comfyui, change, reason
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog(tmp_path, service)
    change(tmp_path, service)
    with TestClient(create_app(service, catalog)) as client:
        response = _generate(client, [{"detector": DETECTOR}])

    if reason is None:
        assert response.status_code == 201
        assert len(fake_comfyui.prompts) == 1
        return
    assert response.status_code == 422
    assert response.json()["code"] == "detector_unavailable"
    assert response.json()["detail"] == f"detail step 1: detector {DETECTOR!r} {reason}"
    assert response.json()["params"] == {"detector": DETECTOR}
    assert fake_comfyui.prompts == []
    assert service.store.list("local") == []


def test_without_a_detector_check_detail_is_refused_not_run(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    service.detector_files = None

    with pytest.raises(DetectorUnavailable, match="no models folder is configured"):
        service.create(
            "local",
            TXT2IMG_WORKFLOW,
            {},
            detail={"workflow": DETAIL_WORKFLOW, "steps": [{"detector": DETECTOR}]},
        )
    assert fake_comfyui.prompts == []
    assert service.store.list("local") == []


def test_an_unchanged_detector_file_is_hashed_once_and_a_changed_one_again(
    tmp_path,
) -> None:
    data = _detector_bytes(DETECTOR)
    _detector_files(tmp_path, (DETECTOR,))
    path = _replace_detector_file(tmp_path, DETECTOR, data)
    hashed: list[Path] = []

    def counting(file: Path) -> str:
        hashed.append(file)
        return hashlib.sha256(file.read_bytes()).hexdigest()

    lock = ModelsLock(models=[_detector_entry("boxes.pt", "bbox", data)])
    files = DetectorFiles(lock, tmp_path / "models", hash_file=counting)
    for _ in range(3):
        files.verify(DETECTOR)
    assert hashed == [path]

    # The same bytes written again with a new mtime are read again, and still match.
    path.write_bytes(data)
    os.utime(path, ns=(10**18, 10**18))
    files.verify(DETECTOR)
    assert len(hashed) == 2
    # Another file of the same size renamed into place with the same mtime: a new inode.
    other = path.with_name("incoming.pt")
    other.write_bytes(data.upper())
    os.utime(other, ns=(10**18, 10**18))
    os.replace(other, path)
    with pytest.raises(DetectorUnavailable, match="does not have the sha256"):
        files.verify(DETECTOR)
    assert len(hashed) == 3
    # A refused file stays refused until it changes, without being read again.
    with pytest.raises(DetectorUnavailable, match="does not have the sha256"):
        files.verify(DETECTOR)
    assert len(hashed) == 3


def test_every_detail_steps_detector_file_is_checked(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui, detectors=(DETECTOR, SECOND))
    catalog = _catalog(tmp_path, service)
    checked: list[tuple[str, int | None]] = []
    verify = service.detector_files.verify

    def recording(name: str, step: int | None = None) -> None:
        checked.append((name, step))
        verify(name, step)

    service.detector_files.verify = recording
    steps = [{"detector": DETECTOR}, {"detector": SECOND}, {"detector": DETECTOR}]
    with TestClient(create_app(service, catalog)) as client:
        accepted = _generate(client, steps)
        origin_id = accepted.json()["id"]
        _complete(service, fake_comfyui, origin_id, "7", _png())
        assert client.get(f"/jobs/{origin_id}").json()["state"] == "succeeded"
        _replace_detector_file(tmp_path, SECOND, _detector_bytes(SECOND).upper())
        refused = _generate(client, steps)
        viewer = client.post(
            "/jobs",
            json={
                "workflow": DETAIL_WORKFLOW,
                "preset": PRESET_NAME,
                "source": {"kind": "image", "job_id": origin_id, "index": 0},
                "inputs": {},
                "detail": [{"detector": DETECTOR}, {"detector": SECOND}],
                "settings": _settings("detail"),
            },
        )

    assert accepted.status_code == 201
    assert checked[:3] == [(DETECTOR, 1), (SECOND, 2), (DETECTOR, 3)]
    for response in (refused, viewer):
        assert response.status_code == 422
        assert response.json()["code"] == "detector_unavailable"
        assert response.json()["detail"].startswith(
            f"detail step 2: detector {SECOND!r} at "
        )
    assert len(fake_comfyui.prompts) == 1


def test_only_detector_rows_are_offered_as_detectors(tmp_path) -> None:
    def row(filename: str, kind: str, **extra) -> ModelLockEntry:
        return ModelLockEntry(
            filename=filename,
            kind=kind,
            size=1,
            sha256="b" * 64,
            source_url="https://models.example.test/m",
            license="test",
            min_vram=512,
            tested_on=[],
            required_by=[],
            **extra,
        )

    lock = ModelsLock(
        models=[
            row("model.safetensors", "checkpoint"),
            row("style.safetensors", "lora"),
            _detector_entry("boxes.pt", "bbox"),
        ]
    )

    # A pinned checkpoint or LoRA is never a detector, whatever its name would read as.
    assert registered_detectors(lock) == ["bbox/boxes.pt"]
    files = DetectorFiles(lock, tmp_path)
    for name in ("None/model.safetensors", "None/style.safetensors"):
        with pytest.raises(DetectorUnavailable, match="is not a detector row"):
            files.verify(name)


def test_a_detector_input_outside_the_detail_steps_is_file_checked(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    # A copy of the detail workflow that no enabled preset uses, posted with no preset: its
    # detector input reaches ComfyUI without any detail step.
    service.registry["detail-copy"] = _detail_workflow()
    catalog = _catalog(tmp_path, service)
    payload = {
        "workflow": "detail-copy",
        "source": {"kind": "upload", "data": base64.b64encode(_png()).decode("ascii")},
        "inputs": {"detector": DETECTOR},
    }
    with TestClient(create_app(service, catalog)) as client:
        intact = client.post("/jobs", json=payload)
        _replace_detector_file(tmp_path, DETECTOR, _detector_bytes(DETECTOR).upper())
        swapped = client.post("/jobs", json=payload)

    assert intact.status_code == 201
    assert swapped.status_code == 422
    assert swapped.json()["code"] == "detector_unavailable"
    assert swapped.json()["detail"] == (
        f"detector {DETECTOR!r} at ultralytics/bbox/boxes.pt does not have the sha256 its "
        "lock row pins"
    )
    assert len(fake_comfyui.prompts) == 1
    assert len(service.store.list("local")) == 1


def test_a_replay_gets_its_job_back_after_the_detector_file_changes(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog(tmp_path, service)
    steps = [{"detector": DETECTOR}]
    with TestClient(create_app(service, catalog)) as client:
        first = _generate(client, steps, headers={"Idempotency-Key": "replayed"})
        _replace_detector_file(tmp_path, DETECTOR, _detector_bytes(DETECTOR).upper())
        replay = _generate(client, steps, headers={"Idempotency-Key": "replayed"})
        fresh = _generate(client, steps, headers={"Idempotency-Key": "fresh"})

    assert first.status_code == 201
    # A replay sends nothing, so the changed file does not stand in its way.
    assert replay.status_code == 200
    assert replay.json()["id"] == first.json()["id"]
    assert fresh.status_code == 422
    assert fresh.json()["code"] == "detector_unavailable"
    assert len(fake_comfyui.prompts) == 1


def test_a_rewrite_with_its_mtime_set_back_is_hashed_again(tmp_path) -> None:
    data = _detector_bytes(DETECTOR)
    _detector_files(tmp_path, (DETECTOR,))
    path = _replace_detector_file(tmp_path, DETECTOR, data)
    hashed: list[Path] = []

    def counting(file: Path) -> str:
        hashed.append(file)
        return hashlib.sha256(file.read_bytes()).hexdigest()

    lock = ModelsLock(models=[_detector_entry("boxes.pt", "bbox", data)])
    files = DetectorFiles(lock, tmp_path / "models", hash_file=counting)
    files.verify(DETECTOR)
    original = path.stat()
    # Other bytes of the same size written in place, the mtime set back each time, until the
    # filesystem's clock has moved on enough to give the file a new ctime.
    while True:
        path.write_bytes(data.upper())
        os.utime(path, ns=(original.st_atime_ns, original.st_mtime_ns))
        if path.stat().st_ctime_ns != original.st_ctime_ns:
            break
    rewritten = path.stat()
    assert (rewritten.st_size, rewritten.st_mtime_ns, rewritten.st_ino) == (
        original.st_size,
        original.st_mtime_ns,
        original.st_ino,
    )

    with pytest.raises(DetectorUnavailable, match="does not have the sha256"):
        files.verify(DETECTOR)
    assert len(hashed) == 2


def test_a_detector_path_that_is_not_a_file_is_refused(tmp_path) -> None:
    data = _detector_bytes(DETECTOR)
    path = tmp_path / "models" / "ultralytics" / "bbox" / "boxes.pt"
    path.mkdir(parents=True)
    lock = ModelsLock(models=[_detector_entry("boxes.pt", "bbox", data)])

    with pytest.raises(DetectorUnavailable) as refused:
        DetectorFiles(lock, tmp_path / "models").verify(DETECTOR)
    assert refused.value.reason == "is not a file at ultralytics/bbox/boxes.pt"


def test_a_file_that_changes_while_it_is_read_is_not_cached(tmp_path) -> None:
    data = _detector_bytes(DETECTOR)
    _detector_files(tmp_path, (DETECTOR,))
    path = _replace_detector_file(tmp_path, DETECTOR, data)
    hashed: list[Path] = []

    def changing(file: Path) -> str:
        # The file is read, then rewritten before the read is over.
        hashed.append(file)
        digest = hashlib.sha256(file.read_bytes()).hexdigest()
        before = file.stat()
        while file.stat().st_ctime_ns == before.st_ctime_ns:
            file.write_bytes(data)
        return digest

    lock = ModelsLock(models=[_detector_entry("boxes.pt", "bbox", data)])
    files = DetectorFiles(lock, tmp_path / "models", hash_file=changing)
    files.verify(DETECTOR)

    # Its digest describes bytes that may no longer be there, so nothing is kept for it.
    assert files._digests == {}
    assert hashed == [path]
