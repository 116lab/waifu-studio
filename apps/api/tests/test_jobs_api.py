from __future__ import annotations

import base64
import copy
import hashlib
import io
import json
import logging
import shutil
import sqlite3
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import Event, RLock, Thread

import pytest
import yaml
from fastapi import HTTPException
from fastapi.testclient import TestClient
from PIL import Image
from waifu_api.app import (
    Principal,
    UploadSource,
    create_app,
    job_settings_adapter,
    require_principal,
)
from waifu_api.backend import (
    BackendRejected,
    BackendUnavailable,
    Outcome,
    QueueSnapshot,
)
from waifu_api.comfyui import ComfyUIBackend
from waifu_api.errors import ErrorCode
from waifu_api.images import ImageStore
from waifu_api.jobs import JobService
from waifu_api.mask_image import parse_mask_image
from waifu_api.models_lock import ModelLockEntry, load_lock
from waifu_api.presets import PresetCatalog, PresetLora, load_presets
from waifu_api.source_image import MAX_SOURCE_BYTES
from waifu_api.store import ImageSize, JobRecord, SqliteJobStore
from waifu_api.workflows import Workflow, load_registry

WORKFLOWS = Path(__file__).resolve().parents[3] / "workflows"
ROOT = Path(__file__).resolve().parents[3]
INPAINT_TEMPLATE = ROOT / "docs" / "examples" / "checkpoint"
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def _png_header(width: int, height: int) -> bytes:
    return (
        PNG_SIGNATURE
        + b"\x00\x00\x00\x0dIHDR"
        + width.to_bytes(4, "big")
        + height.to_bytes(4, "big")
        + b"\x08\x06\x00\x00\x00"
        + b"\x00\x00\x00\x00"
    )


def _png_with_idat_body(byte_count: int) -> bytes:
    header = _png_header(1, 1)
    body_size = byte_count - len(header) - 8
    assert body_size >= 0
    return header + body_size.to_bytes(4, "big") + b"IDAT" + b"\x00" * body_size


def _source_payload(data: bytes, *, workflow: str = "img2img-example-model") -> dict:
    return {
        "workflow": workflow,
        "inputs": {"prompt": "a little witch"},
        "source": {
            "kind": "upload",
            "data": base64.b64encode(data).decode("ascii"),
        },
    }


def _valid_png(size: tuple[int, int] = (4, 4), color=(25, 30, 35)) -> bytes:
    output = io.BytesIO()
    Image.new("RGB", size, color).save(output, format="PNG")
    return output.getvalue()


def _mask_png(size: tuple[int, int], pixels: list[int]) -> bytes:
    output = io.BytesIO()
    image = Image.new("L", size)
    image.putdata(pixels)
    image.save(output, format="PNG")
    return output.getvalue()


def _inpaint_service(tmp_path, fake_comfyui) -> JobService:
    service = _service(tmp_path, fake_comfyui)
    workflow_dir = tmp_path / "inpaint-workflows"
    workflow_dir.mkdir()
    for suffix in ("api.json", "contract.yaml"):
        shutil.copy(INPAINT_TEMPLATE / f"inpaint-my-model.{suffix}", workflow_dir)
    workflow = load_registry(workflow_dir)["inpaint-my-model"]
    api = copy.deepcopy(workflow.api)
    api["1"]["inputs"]["ckpt_name"] = service.registry["txt2img-example-model"].api[
        "1"
    ]["inputs"]["ckpt_name"]
    service.registry["inpaint-example-model"] = Workflow(
        api=api, contract=workflow.contract
    )
    return service


def _inpaint_catalog(tmp_path: Path, service: JobService):
    presets_dir = tmp_path / "inpaint-presets"
    presets_dir.mkdir()
    (presets_dir / "deploy.yaml").write_text(
        "enabled: [example-model]\ndefault: example-model\n"
    )
    (presets_dir / "example-model.preset.yaml").write_text(
        yaml.safe_dump(
            {
                "workflow": "txt2img-example-model",
                "img2img_workflow": "img2img-example-model",
                "inpaint_workflow": "inpaint-example-model",
                "style_tags": [],
                "negative_tags": [],
                "params": {
                    "steps": 25,
                    "cfg": 7.0,
                    "width": 1024,
                    "height": 1024,
                },
            },
            sort_keys=False,
        )
    )
    return load_presets(workflows=service.registry, presets_dir=presets_dir)


def _inpaint_payload(
    source: bytes,
    mask: bytes,
    *,
    workflow: str = "inpaint-example-model",
    source_reference: dict | None = None,
    mask_reference: dict | None = None,
) -> dict:
    return {
        "workflow": workflow,
        "inputs": {"prompt": "a little witch"},
        "source": (
            source_reference
            if source_reference is not None
            else {"kind": "upload", "data": base64.b64encode(source).decode("ascii")}
        ),
        "mask": (
            mask_reference
            if mask_reference is not None
            else {"kind": "upload", "data": base64.b64encode(mask).decode("ascii")}
        ),
    }


def _reference_payload(
    reference: dict, *, workflow: str = "img2img-example-model"
) -> dict:
    return {
        "workflow": workflow,
        "inputs": {"prompt": "a little witch"},
        "source": reference,
    }


def _example_catalog(tmp_path: Path):
    deploy = tmp_path / "example-deploy.yaml"
    deploy.write_text("enabled: [example-model]\ndefault: example-model\n")
    return load_presets(deploy_config_path=deploy)


def _test_lora(
    name: str = "test-style.safetensors",
    *,
    strength_model: float = 0.75,
    strength_clip: float = 1.25,
    sha256: str | None = "a" * 64,
) -> PresetLora:
    return PresetLora(
        name=name,
        strength_model=strength_model,
        strength_clip=strength_clip,
        sha256=sha256,
        license="Test LoRA License",
        source_url="https://models.example/test-style",
    )


def _catalog_with_loras(*, preset_name: str = "example-model", loras=None):
    catalog = load_presets()
    preset = catalog.enabled[preset_name]
    applied_loras = loras if loras is not None else [_test_lora()]
    return PresetCatalog(
        enabled={
            **catalog.enabled,
            preset_name: replace(preset, loras=applied_loras),
        },
        default=catalog.default,
    )


def _loaded_lora_catalog(
    tmp_path: Path, *, include_img2img: bool = True, sha256: str | None = "a" * 64
):
    presets_dir = tmp_path / "lora-presets"
    presets_dir.mkdir()
    (presets_dir / "deploy.yaml").write_text(
        "enabled: [example-model]\ndefault: example-model\n"
    )
    definition = {
        "workflow": "txt2img-example-model",
        "style_tags": ["trigger-word"],
        "negative_tags": [],
        "params": {"steps": 28, "cfg": 5.0, "width": 832, "height": 1216},
        "loras": [
            {
                "name": "test-style.safetensors",
                "strength_model": 0.75,
                "strength_clip": 1.25,
            }
        ],
    }
    required_by = ["txt2img-example-model"]
    if include_img2img:
        definition["img2img_workflow"] = "img2img-example-model"
        required_by.append("img2img-example-model")
    (presets_dir / "example-model.preset.yaml").write_text(
        yaml.safe_dump(definition, sort_keys=False)
    )

    lock = load_lock()
    lock.models.append(
        ModelLockEntry(
            filename="test-style.safetensors",
            kind="lora",
            size=1,
            sha256=sha256,
            source_url="https://models.example/test-style",
            license="Test LoRA License",
            min_vram=1,
            tested_on=[],
            required_by=required_by,
        )
    )
    return load_presets(presets_dir=presets_dir, lock=lock)


def _service(tmp_path, fake_comfyui) -> JobService:
    return JobService(
        load_registry(),
        SqliteJobStore(tmp_path / "api.sqlite"),
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
        history_sleep=lambda _: None,
    )


def _create_output_job(client, service, fake_comfyui, data: bytes) -> str:
    created = _post(client, workflow="txt2img")
    job_id = created.json()["id"]
    record = service.store.get(job_id)
    assert record is not None and record.backend_ref is not None
    fake_comfyui.set_image(f"{job_id}.png", "", "output", data)
    fake_comfyui.complete(
        record.backend_ref,
        {
            "7": {
                "images": [
                    {
                        "filename": f"{job_id}.png",
                        "subfolder": "",
                        "type": "output",
                    }
                ]
            }
        },
    )
    completed = client.get(f"/jobs/{job_id}")
    assert completed.status_code == 200
    assert completed.json()["state"] == "succeeded"
    return job_id


def _store_output_job(service: JobService, images: list[bytes]) -> str:
    record, _ = service.create("local", "txt2img", {})
    for index, data in enumerate(images):
        service.images.put(record.id, index, data)
    updated = service.store.update(
        record.id, state="succeeded", image_count=len(images)
    )
    assert updated is not None
    return record.id


def _post(
    client: TestClient,
    inputs: dict | None = None,
    *,
    preset: str | None = None,
    workflow: str = "txt2img",
    settings: dict | None = None,
    **kwargs,
):
    payload = {"workflow": workflow, "inputs": inputs or {}}
    if preset is not None:
        payload["preset"] = preset
    if settings is not None:
        payload["settings"] = settings
    return client.post("/jobs", json=payload, **kwargs)


def _job_settings(**overrides) -> dict:
    return {
        "version": 1,
        "prompt": "typed prompt",
        "negative_prompt": "typed negative",
        "style_tags": ["saved style"],
        "negative_tags": ["saved negative"],
        "tag_groups": [
            {
                "id": "group-1",
                "name": "Saved group",
                "kind": "style",
                "tags": ["group tag"],
            }
        ],
        "rating": "sensitive",
        "character": {"id": "character-1", "name": "Saved character"},
        **overrides,
    }


def _job_settings_v2(**overrides) -> dict:
    settings = _job_settings()
    settings.pop("character")
    return {
        **settings,
        "version": 2,
        "characters": [
            {"id": "character-1", "name": "Saved character", "tags": "silver hair"}
        ],
        **overrides,
    }


def _succeed_job(
    client: TestClient,
    service: JobService,
    fake_comfyui,
    *,
    inputs: dict | None = None,
    idempotency_key: str | None = None,
):
    headers = (
        {"Idempotency-Key": idempotency_key} if idempotency_key is not None else None
    )
    created = (
        _post(client, inputs or {}, headers=headers)
        if headers
        else _post(client, inputs or {})
    )
    job_id = created.json()["id"]
    backend_ref = service.store.get(job_id).backend_ref
    assert backend_ref is not None
    fake_comfyui.set_image("delete.png", "", "output", b"delete image")
    fake_comfyui.complete(
        backend_ref,
        {
            "7": {
                "images": [
                    {
                        "filename": "delete.png",
                        "subfolder": "",
                        "type": "output",
                    }
                ]
            }
        },
    )
    succeeded = client.get(f"/jobs/{job_id}")
    assert succeeded.status_code == 200
    assert succeeded.json()["state"] == "succeeded"
    return created


def test_create_job_submits_contract_inputs(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        response = _post(
            client,
            {"prompt": "a little witch", "steps": 31, "seed": 42},
        )

    assert response.status_code == 201
    body = response.json()
    assert body["workflow"] == "txt2img"
    assert body["contract_version"] == service.registry["txt2img"].contract.version
    assert service.store.get(body["id"]).principal == "local"

    workflow = service.registry["txt2img"]
    expected_graph = copy.deepcopy(workflow.api)
    resolved = {
        name: definition.default
        for name, definition in workflow.contract.inputs.items()
    }
    resolved.update({"prompt": "a little witch", "steps": 31, "seed": 42})
    for name, value in resolved.items():
        definition = workflow.contract.inputs[name]
        expected_graph[definition.node]["inputs"][definition.field] = value
    assert body["inputs"] == resolved
    assert fake_comfyui.prompts == [
        {"prompt": expected_graph, "client_id": "waifu-api"}
    ]


def test_settings_are_recorded_without_changing_generation_inputs_or_prompt(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    settings = _job_settings()
    with TestClient(create_app(service)) as client:
        response = _post(
            client,
            {"prompt": "composed prompt", "steps": 31},
            settings=settings,
        )

    assert response.status_code == 201
    assert response.json()["settings"] == settings
    assert response.json()["inputs"]["prompt"] == "composed prompt"
    assert service.store.get(response.json()["id"]).settings == settings
    prompt = fake_comfyui.prompts[0]["prompt"]
    prompt_input = service.registry["txt2img"].contract.inputs["prompt"]
    assert prompt[prompt_input.node]["inputs"][prompt_input.field] == "composed prompt"


def test_settings_mode_defaults_to_create_and_accepts_retouch(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    default_settings = _job_settings()
    retouch_settings = _job_settings(mode="retouch")
    retouch_settings_v2 = _job_settings_v2(mode="retouch")

    with TestClient(create_app(service)) as client:
        default_job = _post(
            client, {"prompt": "default mode"}, settings=default_settings
        )
        retouch_job = _post(
            client, {"prompt": "retouch mode"}, settings=retouch_settings
        )
        retouch_job_v2 = _post(
            client, {"prompt": "retouch mode v2"}, settings=retouch_settings_v2
        )
        invalid_mode = _post(
            client,
            {"prompt": "invalid mode"},
            settings=_job_settings(mode="draw"),
        )

    assert default_job.status_code == 201
    assert (
        job_settings_adapter.validate_python(
            service.store.get(default_job.json()["id"]).settings
        ).mode
        == "create"
    )
    assert default_job.json()["settings"] == default_settings
    assert retouch_job.status_code == 201
    assert retouch_job.json()["settings"]["mode"] == "retouch"
    assert service.store.get(retouch_job.json()["id"]).settings["mode"] == "retouch"
    assert retouch_job_v2.status_code == 201
    assert retouch_job_v2.json()["settings"]["mode"] == "retouch"
    assert invalid_mode.status_code == 422


def test_settings_record_the_extend_origin_only_for_retouch_jobs(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    extended = _job_settings_v2(mode="retouch", source_origin="extend")

    def post_with_source(settings: dict, seed: int):
        payload = _source_payload(_valid_png(color=(seed, 0, 0)))
        return client.post("/jobs", json={**payload, "settings": settings})

    with TestClient(create_app(service)) as client:
        created = post_with_source(extended, 1)
        plain = _post(
            client, {"prompt": "plain"}, settings=_job_settings_v2(mode="retouch")
        )
        rejected = [
            post_with_source(settings, 2 + index).status_code
            for index, settings in enumerate(
                (
                    _job_settings_v2(source_origin="extend"),
                    _job_settings_v2(mode="create", source_origin="extend"),
                    _job_settings_v2(mode="retouch", source_origin="upload"),
                    _job_settings_v2(mode="retouch", source_origin=None),
                    _job_settings(mode="retouch", source_origin="extend"),
                )
            )
        ]
        sourceless = _post(client, {"prompt": "no source"}, settings=extended)
        listed = {job["id"]: job["settings"] for job in client.get("/jobs").json()}

    assert created.status_code == 201
    assert created.json()["settings"] == extended
    assert service.store.get(created.json()["id"]).settings == extended
    assert listed[created.json()["id"]]["source_origin"] == "extend"
    assert plain.status_code == 201
    assert "source_origin" not in plain.json()["settings"]
    assert "source_origin" not in service.store.get(plain.json()["id"]).settings
    assert rejected == [422] * 5
    # The origin describes a kept source, so a job without one cannot record it.
    assert sourceless.status_code == 422
    assert sourceless.json()["code"] == "validation_error"
    assert "settings.source_origin needs a source image" in sourceless.text


def test_settings_are_returned_by_every_job_endpoint(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    settings = _job_settings()
    with TestClient(create_app(service)) as client:
        created = _post(client, {"prompt": "composed prompt"}, settings=settings)
        job_id = created.json()["id"]
        service.store.update(job_id, state="succeeded")

        assert created.status_code == 201
        assert created.json()["settings"] == settings
        assert client.get(f"/jobs/{job_id}").json()["settings"] == settings
        assert client.get("/jobs").json()[0]["settings"] == settings
        trashed = client.post(f"/jobs/{job_id}/trash")
        assert trashed.status_code == 200
        assert trashed.json()["settings"] == settings
        assert (
            client.get("/jobs", params={"trashed": True}).json()[0]["settings"]
            == settings
        )
        restored = client.post(f"/jobs/{job_id}/restore")
        assert restored.status_code == 200
        assert restored.json()["settings"] == settings

        legacy = _post(client, {"prompt": "without settings"})
        assert legacy.status_code == 201
        assert legacy.json()["settings"] is None


def test_settings_version_2_is_accepted_returned_and_keeps_version_1_rows_readable(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    version_1 = _job_settings()
    version_2 = _job_settings_v2(
        characters=[
            {"id": "character-1", "name": "Saved character", "tags": "silver hair"},
            {"id": "character-empty", "name": "Empty tags", "tags": ""},
        ]
    )
    with TestClient(create_app(service)) as client:
        old = _post(client, {"prompt": "old settings"}, settings=version_1)
        new = _post(client, {"prompt": "new settings"}, settings=version_2)

        assert old.status_code == 201
        assert client.get(f"/jobs/{old.json()['id']}").json()["settings"] == version_1
        assert new.status_code == 201
        assert new.json()["settings"] == version_2
        assert "character" not in new.json()["settings"]
        assert client.get(f"/jobs/{new.json()['id']}").json()["settings"] == version_2


def test_character_snapshot_weight_is_optional_bounded_and_round_trips(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    weighted = _job_settings_v2(
        characters=[
            {
                "id": "character-1",
                "name": "Saved",
                "tags": "silver hair",
                "weight": 1.2,
            },
            {"id": "character-2", "name": "Other", "tags": "red eyes", "weight": 1},
            {"id": "character-3", "name": "Plain", "tags": "maid"},
        ]
    )
    with TestClient(create_app(service)) as client:
        accepted = _post(client, {"prompt": "weighted"}, settings=weighted)
        assert accepted.status_code == 201
        stored = client.get(f"/jobs/{accepted.json()['id']}").json()["settings"]
        assert stored == weighted
        assert "weight" not in stored["characters"][2]

        for weight in (0.49, 1.51, "1.2", True, None):
            rejected = client.post(
                "/jobs",
                json={
                    "workflow": "txt2img",
                    "inputs": {},
                    "settings": _job_settings_v2(
                        characters=[
                            {
                                "id": "character-1",
                                "name": "Saved",
                                "tags": "x",
                                "weight": weight,
                            }
                        ]
                    ),
                },
            )
            assert rejected.status_code == 422, weight


def test_character_snapshot_extra_is_optional_bounded_and_round_trips(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with_extra = _job_settings_v2(
        characters=[
            {"id": "c-1", "name": "Saved", "tags": "silver hair", "extra": "sitting"},
            {"id": "c-2", "name": "Plain", "tags": "maid"},
        ]
    )
    with TestClient(create_app(service)) as client:
        accepted = _post(client, {"prompt": "extra"}, settings=with_extra)
        stored = client.get(f"/jobs/{accepted.json()['id']}").json()["settings"]
        rejected = [
            _post(
                client,
                {"prompt": "bad"},
                settings=_job_settings_v2(
                    characters=[{"id": "c-1", "name": "S", "tags": "x", "extra": extra}]
                ),
            )
            for extra in ("x" * 4097, 3, None)
        ]

    assert accepted.status_code == 201
    assert stored == with_extra
    assert "extra" not in stored["characters"][1]
    assert [response.status_code for response in rejected] == [422] * 3


def test_character_snapshot_draft_flag_is_optional_boolean_and_round_trips(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with_draft = _job_settings_v2(
        characters=[
            {
                "id": "draft-1",
                "name": "Unsaved character",
                "tags": "pink hair",
                "extra": "sitting",
                "draft": True,
            },
            {"id": "c-2", "name": "Plain", "tags": "maid"},
            {"id": "c-3", "name": "Sent false", "tags": "", "draft": False},
        ]
    )
    with TestClient(create_app(service)) as client:
        accepted = _post(client, {"prompt": "draft"}, settings=with_draft)
        stored = client.get(f"/jobs/{accepted.json()['id']}").json()["settings"]
        without_flag = _post(client, {"prompt": "plain"}, settings=_job_settings_v2())
        rejected = [
            _post(
                client,
                {"prompt": "bad"},
                settings=_job_settings_v2(
                    characters=[{"id": "d", "name": "D", "tags": "x", "draft": draft}]
                ),
            )
            for draft in ("true", 1, None)
        ]

    assert accepted.status_code == 201
    assert stored == with_draft
    assert stored["characters"][0]["draft"] is True
    assert "draft" not in stored["characters"][1]
    assert without_flag.status_code == 201
    assert [response.status_code for response in rejected] == [422] * 3


def _style_group(index: int = 1, kind: str = "style") -> dict:
    return {
        "id": f"group-{index}",
        "name": f"Group {index}",
        "kind": kind,
        "tags": [f"tag {index}"],
    }


def test_character_snapshot_tag_groups_are_optional_style_only_bounded_and_round_trip(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with_groups = _job_settings_v2(
        characters=[
            {
                "id": "c-1",
                "name": "Saved",
                "tags": "silver hair",
                "tag_groups": [_style_group(1), _style_group(2)],
            },
            {"id": "c-2", "name": "Plain", "tags": "maid"},
        ]
    )

    def post(groups):
        return _post(
            client,
            {"prompt": "bad"},
            settings=_job_settings_v2(
                characters=[
                    {"id": "c-1", "name": "S", "tags": "x", "tag_groups": groups}
                ]
            ),
        )

    with TestClient(create_app(service)) as client:
        accepted = _post(client, {"prompt": "groups"}, settings=with_groups)
        stored = client.get(f"/jobs/{accepted.json()['id']}").json()["settings"]
        at_bound = post([_style_group(index) for index in range(128)])
        negative = post([_style_group(1, kind="negative")])
        over_bound = post([_style_group(index) for index in range(129)])
        malformed = [post("group-1"), post([{"id": "g", "name": "G"}]), post(None)]

    assert accepted.status_code == 201
    assert stored == with_groups
    assert "tag_groups" not in stored["characters"][1]
    assert at_bound.status_code == 201
    assert negative.status_code == 422
    assert over_bound.status_code == 422
    assert [response.status_code for response in malformed] == [422] * 3


def test_character_tag_groups_take_part_in_the_idempotency_hash(
    tmp_path, fake_comfyui
) -> None:
    def settings(groups=None):
        card = {"id": "c-1", "name": "Saved", "tags": "silver hair"}
        if groups is not None:
            card["tag_groups"] = groups
        return _job_settings_v2(characters=[card])

    with TestClient(create_app(_service(tmp_path, fake_comfyui))) as client:

        def post(settings_body):
            return _post(
                client,
                {"prompt": "same"},
                settings=settings_body,
                headers={"Idempotency-Key": "slot-groups-key"},
            )

        first = post(settings())
        replay = post(settings())
        with_groups = post(settings([_style_group(1)]))

    assert first.status_code == 201
    assert replay.status_code == 200 and replay.json()["id"] == first.json()["id"]
    assert with_groups.status_code == 409
    assert len(fake_comfyui.prompts) == 1


def test_settings_reject_unknown_malformed_wrong_version_and_oversized_values(
    tmp_path, fake_comfyui
) -> None:
    base = _job_settings()
    invalid_settings = [
        {**base, "unknown": "value"},
        {**base, "version": 3},
        {**base, "prompt": 42},
        {**base, "style_tags": ["x" * 129]},
        {
            **base,
            "tag_groups": [
                {
                    "id": "pack:garments:B-01",
                    "name": "x" * 129,
                    "kind": "style",
                    "tags": ["cloth"],
                }
            ],
        },
        {
            **base,
            "tag_groups": [
                {
                    "id": "pack:garments:B-01",
                    "name": "Outer layer",
                    "kind": "style",
                    "tags": ["x" * 257],
                }
            ],
        },
        {**base, "prompt": "x" * (32 * 1024)},
        {**base, "characters": []},
        {**_job_settings_v2(), "character": None},
        {
            **_job_settings_v2(),
            "characters": [{"id": "character-1", "name": "Saved", "tags": "x" * 4097}],
        },
        {
            **_job_settings_v2(),
            "characters": [
                {"id": f"character-{index}", "name": "Saved", "tags": "x"}
                for index in range(9)
            ],
        },
        {
            **_job_settings_v2(),
            "characters": [
                {"id": "character-1", "name": "Saved", "tags": "x", "unknown": True}
            ],
        },
    ]
    with TestClient(create_app(_service(tmp_path, fake_comfyui))) as client:
        responses = [
            client.post(
                "/jobs",
                json={"workflow": "txt2img", "inputs": {}, "settings": value},
            )
            for value in invalid_settings
        ]

    assert [response.status_code for response in responses] == [422] * len(
        invalid_settings
    )
    messages = [response.text for response in responses]
    assert "extra_forbidden" in messages[0]
    assert "literal_error" in messages[1]
    assert "string_type" in messages[2]
    assert "128" in messages[3]
    assert "128" in messages[4]
    assert "256" in messages[5]
    assert "32 KiB or less" in messages[6]
    assert fake_comfyui.prompts == []


def test_pack_module_settings_limits_round_trip_and_reuse_through_jobs_route(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    settings = _job_settings(
        tag_groups=[
            {
                "id": "pack:garments:B-01",
                "name": "Light cotton outer layer".ljust(68, " "),
                "kind": "style",
                "tags": ["woven fabric".ljust(189, " ")],
            }
        ]
    )
    boundary_settings = _job_settings(
        tag_groups=[
            {
                "id": "pack:garments:B-02",
                "name": "n" * 128,
                "kind": "negative",
                "tags": ["t" * 256],
            }
        ]
    )

    with TestClient(create_app(service)) as client:
        created = _post(client, {"prompt": "woven fabric"}, settings=settings)
        maximum = _post(client, {"prompt": "camera angle"}, settings=boundary_settings)
        assert created.status_code == 201
        assert maximum.status_code == 201

        job_id = created.json()["id"]
        stored = service.store.get(job_id)
        assert stored is not None and stored.settings == settings
        assert client.get(f"/jobs/{job_id}").json()["settings"] == settings
        assert (
            next(job for job in client.get("/jobs").json() if job["id"] == job_id)[
                "settings"
            ]
            == settings
        )

        reused_settings = client.get(f"/jobs/{job_id}").json()["settings"]
        reused = _post(client, {"prompt": "reused prompt"}, settings=reused_settings)
        assert reused.status_code == 201
        assert reused.json()["settings"] == settings
        reused_record = service.store.get(reused.json()["id"])
        assert reused_record is not None and reused_record.settings == settings


def test_settings_participate_in_idempotency_without_changing_legacy_hashes(
    tmp_path, fake_comfyui
) -> None:
    with TestClient(create_app(_service(tmp_path, fake_comfyui))) as client:
        first = _post(
            client,
            {"prompt": "composed"},
            settings=_job_settings(),
            headers={"Idempotency-Key": "settings-key"},
        )
        replay = _post(
            client,
            {"prompt": "composed"},
            settings=_job_settings(),
            headers={"Idempotency-Key": "settings-key"},
        )
        conflict = _post(
            client,
            {"prompt": "composed"},
            settings=_job_settings(prompt="different typed prompt"),
            headers={"Idempotency-Key": "settings-key"},
        )
        characters = _post(
            client,
            {"prompt": "characters composed"},
            settings=_job_settings_v2(),
            headers={"Idempotency-Key": "characters-key"},
        )
        same_characters = _post(
            client,
            {"prompt": "characters composed"},
            settings=_job_settings_v2(),
            headers={"Idempotency-Key": "characters-key"},
        )
        changed_characters = _post(
            client,
            {"prompt": "characters composed"},
            settings=_job_settings_v2(
                characters=[
                    {
                        "id": "character-1",
                        "name": "Saved character",
                        "tags": "blue hair",
                    }
                ]
            ),
            headers={"Idempotency-Key": "characters-key"},
        )

    assert first.status_code == 201
    assert replay.status_code == 200
    assert replay.json()["id"] == first.json()["id"]
    assert conflict.status_code == 409
    assert characters.status_code == 201
    assert same_characters.status_code == 200
    assert same_characters.json()["id"] == characters.json()["id"]
    assert changed_characters.status_code == 409
    assert len(fake_comfyui.prompts) == 2


def test_invalid_input_is_rejected_without_submission(tmp_path, fake_comfyui) -> None:
    with TestClient(create_app(_service(tmp_path, fake_comfyui))) as client:
        responses = [
            _post(client, {"not_a_contract_input": 1}),
            _post(client, {"steps": 2.5}),
            _post(client, {"steps": True}),
            _post(client, {"steps": 0}),
            _post(client, {"steps": 101}),
            client.post("/jobs", json={"workflow": "missing", "inputs": {}}),
        ]

    assert [response.status_code for response in responses] == [422] * 6
    assert all(response.json()["detail"]["errors"] for response in responses)
    assert fake_comfyui.prompts == []


def test_image_workflow_requires_a_source_image(tmp_path, fake_comfyui) -> None:
    with TestClient(create_app(_service(tmp_path, fake_comfyui))) as client:
        response = _post(
            client,
            {"prompt": "a little witch"},
            workflow="img2img-example-model",
        )

    assert response.status_code == 422
    assert response.json()["detail"]["errors"] == ["workflow requires a source image"]
    assert fake_comfyui.prompts == []


def test_missing_workflow_422_does_not_echo_source_data(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    encoded = base64.b64encode(_png_header(10, 10)).decode("ascii")

    with TestClient(create_app(service)) as client:
        response = client.post(
            "/jobs",
            json={"inputs": {}, "source": {"kind": "upload", "data": encoded}},
        )

    assert response.status_code == 422
    assert encoded not in response.text
    assert service.store.list("local") == []
    assert fake_comfyui.uploads == []
    assert fake_comfyui.prompts == []


def test_image_input_is_rejected_from_request_inputs(tmp_path, fake_comfyui) -> None:
    with TestClient(create_app(_service(tmp_path, fake_comfyui))) as client:
        response = _post(
            client,
            {"source_image": "uploaded.png"},
            workflow="img2img-example-model",
        )

    assert response.status_code == 422
    assert response.json()["detail"]["errors"] == [
        "source_image image comes from source"
    ]
    assert fake_comfyui.prompts == []


def test_loras_are_rejected_as_unknown_request_input(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        response = _post(
            client,
            {"loras": [{"name": "test-style.safetensors"}]},
            workflow="txt2img-example-model",
        )

    assert response.status_code == 422
    assert response.json()["detail"]["errors"] == ["unknown input: loras"]
    assert service.store.list("local") == []
    assert fake_comfyui.prompts == []


def test_img2img_upload_is_stored_and_submitted_by_contract_field(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    data = _png_header(32, 20)
    encoded = base64.b64encode(data).decode("ascii")
    workflow = service.registry["img2img-example-model"]
    image_name, image_input = next(
        (name, item)
        for name, item in workflow.contract.inputs.items()
        if item.type == "image"
    )
    digest = hashlib.sha256(data).hexdigest()

    with TestClient(create_app(service)) as client:
        response = client.post("/jobs", json=_source_payload(data))
        source_response = client.get(f"/jobs/{response.json()['id']}/source")

    assert response.status_code == 201
    body = response.json()
    record = service.store.get(body["id"])
    assert record is not None
    assert body["inputs"][image_name] == {
        "kind": "upload",
        "sha256": digest,
        "size": len(data),
        "media_type": "image/png",
    }
    assert record.inputs == body["inputs"]
    assert f"{digest}.png [temp]" not in json.dumps(body)
    assert encoded not in response.text
    assert (
        tmp_path / "images" / body["id"] / "source" / f"{digest}.png"
    ).read_bytes() == data
    assert fake_comfyui.uploads == [
        {
            "filename": f"{digest}.png",
            "data": data,
            "fields": {"type": "temp", "overwrite": "true"},
        }
    ]
    assert (
        fake_comfyui.prompts[0]["prompt"][image_input.node]["inputs"][image_input.field]
        == f"{digest}.png [temp]"
    )
    assert source_response.status_code == 200
    assert source_response.content == data
    assert encoded.encode("ascii") not in source_response.content
    assert source_response.headers["content-type"] == "image/png"


def test_inpaint_upload_is_normalized_stored_submitted_and_served(
    tmp_path, fake_comfyui
) -> None:
    service = _inpaint_service(tmp_path, fake_comfyui)
    source = _valid_png()
    mask = _mask_png((4, 4), [255] * 8 + [0] * 8)
    normalized_mask = parse_mask_image(mask, source)
    mask_digest = normalized_mask.sha256

    with TestClient(create_app(service)) as client:
        response = client.post("/jobs", json=_inpaint_payload(source, mask))
        job_id = response.json()["id"]
        mask_response = client.get(f"/jobs/{job_id}/mask")

    assert response.status_code == 201
    body = response.json()
    record = service.store.get(job_id)
    assert record is not None
    assert body["inputs"]["mask"] == {
        "sha256": mask_digest,
        "width": 4,
        "height": 4,
        "coverage": 50.0,
    }
    assert record.inputs == body["inputs"]
    assert (
        tmp_path / "images" / job_id / "mask" / f"{mask_digest}.png"
    ).read_bytes() == normalized_mask.data
    assert [upload["filename"] for upload in fake_comfyui.uploads] == [
        f"{hashlib.sha256(source).hexdigest()}.png",
        f"{mask_digest}.png",
    ]
    prompt = fake_comfyui.prompts[0]["prompt"]
    assert (
        prompt["9"]["inputs"]["image"]
        == f"{hashlib.sha256(source).hexdigest()}.png [temp]"
    )
    assert prompt["11"]["inputs"]["image"] == f"{mask_digest}.png [temp]"
    assert mask_response.status_code == 200
    assert mask_response.content == normalized_mask.data
    assert mask_response.headers["content-type"] == "image/png"


def test_mask_required_for_mask_workflow_and_rejected_by_other_workflow(
    tmp_path, fake_comfyui
) -> None:
    service = _inpaint_service(tmp_path, fake_comfyui)
    source = _valid_png()
    mask = _mask_png((4, 4), [255] * 16)
    encoded_source = base64.b64encode(source).decode("ascii")
    encoded_mask = base64.b64encode(mask).decode("ascii")

    with TestClient(create_app(service)) as client:
        missing = client.post(
            "/jobs",
            json={
                "workflow": "inpaint-example-model",
                "inputs": {"prompt": "a little witch"},
                "source": {"kind": "upload", "data": encoded_source},
            },
        )
        wrong_workflow = client.post(
            "/jobs",
            json={
                **_inpaint_payload(source, mask, workflow="img2img-example-model"),
            },
        )
        missing_source = client.post(
            "/jobs",
            json={
                "workflow": "inpaint-example-model",
                "inputs": {},
                "mask": {"kind": "upload", "data": encoded_mask},
            },
        )

    assert missing.status_code == 422
    assert missing.json()["detail"]["errors"] == ["mask is required for this workflow"]
    assert wrong_workflow.status_code == 422
    assert wrong_workflow.json()["detail"]["errors"] == [
        "workflow does not accept a mask"
    ]
    assert missing_source.status_code == 422
    assert missing_source.json()["detail"]["errors"] == ["mask requires a source image"]
    assert service.store.list("local") == []
    assert fake_comfyui.uploads == []
    assert fake_comfyui.prompts == []


def test_inpaint_preset_workflow_is_accepted_for_job_creation(
    tmp_path, fake_comfyui
) -> None:
    service = _inpaint_service(tmp_path, fake_comfyui)
    catalog = _inpaint_catalog(tmp_path, service)
    source = _valid_png()
    mask = _mask_png((4, 4), [255] * 16)
    payload = _inpaint_payload(source, mask)
    payload["preset"] = "example-model"

    with TestClient(create_app(service, catalog)) as client:
        response = client.post("/jobs", json=payload)

    assert response.status_code == 201
    assert response.json()["preset"] == "example-model"
    assert response.json()["workflow"] == "inpaint-example-model"


def test_earlier_mask_is_copied_and_reused_by_the_same_principal(
    tmp_path, fake_comfyui
) -> None:
    service = _inpaint_service(tmp_path, fake_comfyui)
    source = _valid_png()
    mask = _mask_png((4, 4), [255] * 8 + [0] * 8)

    with TestClient(create_app(service)) as client:
        original = client.post("/jobs", json=_inpaint_payload(source, mask))
        original_id = original.json()["id"]
        reused = client.post(
            "/jobs",
            json=_inpaint_payload(
                source,
                mask,
                source_reference={"kind": "source", "job_id": original_id},
                mask_reference={"kind": "earlier", "job_id": original_id},
            ),
        )
        reused_id = reused.json()["id"]
        served = client.get(f"/jobs/{reused_id}/mask")
        original_mask = client.get(f"/jobs/{original_id}/mask")

    assert original.status_code == reused.status_code == 201
    assert reused.json()["inputs"]["mask"] == original.json()["inputs"]["mask"]
    assert (tmp_path / "images" / reused_id / "mask").is_dir()
    assert served.status_code == 200
    assert served.content == original_mask.content
    assert len(fake_comfyui.uploads) == 4


def test_earlier_mask_is_hidden_when_unknown_or_owned_by_another_principal(
    tmp_path, fake_comfyui
) -> None:
    service = _inpaint_service(tmp_path, fake_comfyui)
    source = _valid_png()
    mask = _mask_png((4, 4), [255] * 16)
    with TestClient(create_app(service)) as owner_client:
        original = owner_client.post("/jobs", json=_inpaint_payload(source, mask))
    original_id = original.json()["id"]

    app = create_app(service)
    app.dependency_overrides[require_principal] = lambda: Principal(name="another")
    with TestClient(app) as other_client:
        unknown = other_client.post(
            "/jobs",
            json=_inpaint_payload(
                source,
                mask,
                mask_reference={"kind": "earlier", "job_id": "missing"},
            ),
        )
        foreign = other_client.post(
            "/jobs",
            json=_inpaint_payload(
                source,
                mask,
                mask_reference={"kind": "earlier", "job_id": original_id},
            ),
        )
        foreign_mask = other_client.get(f"/jobs/{original_id}/mask")

    assert unknown.status_code == foreign.status_code == 422
    assert unknown.json()["detail"]["errors"] == ["mask not found"]
    assert foreign.json()["detail"]["errors"] == ["mask not found"]
    assert foreign_mask.status_code == 404
    assert len(service.store.list("local")) == 1
    assert service.store.list("another") == []


def test_mask_hash_participates_in_idempotency_and_delete_removes_mask(
    tmp_path, fake_comfyui
) -> None:
    service = _inpaint_service(tmp_path, fake_comfyui)
    source = _valid_png()
    first_mask = _mask_png((4, 4), [255] * 8 + [0] * 8)
    second_mask = _mask_png((4, 4), [0] * 8 + [255] * 8)
    headers = {"Idempotency-Key": "same-key"}

    with TestClient(create_app(service)) as client:
        first = client.post(
            "/jobs", json=_inpaint_payload(source, first_mask), headers=headers
        )
        replay = client.post(
            "/jobs", json=_inpaint_payload(source, first_mask), headers=headers
        )
        conflict = client.post(
            "/jobs", json=_inpaint_payload(source, second_mask), headers=headers
        )
        job_id = first.json()["id"]
        mask_sha256 = first.json()["inputs"]["mask"]["sha256"]
        mask_path = tmp_path / "images" / job_id / "mask" / f"{mask_sha256}.png"
        service.store.update(job_id, state="failed")
        trashed = client.post(f"/jobs/{job_id}/trash")
        kept = client.get(f"/jobs/{job_id}/mask")
        deleted = client.delete(f"/jobs/{job_id}")
        missing = client.get(f"/jobs/{job_id}/mask")

    assert first.status_code == 201
    assert replay.status_code == 200
    assert replay.json()["id"] == first.json()["id"]
    assert conflict.status_code == 409
    assert trashed.status_code == 200
    assert kept.status_code == 200
    assert deleted.status_code == 204
    assert missing.status_code == 404
    assert not mask_path.exists()
    assert len(fake_comfyui.uploads) == 2


def test_requests_without_masks_keep_txt2img_and_img2img_paths(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    source = _valid_png()
    source_sha256 = hashlib.sha256(source).hexdigest()

    with TestClient(create_app(service)) as client:
        txt2img = _post(client, {"prompt": "txt prompt"})
        img2img = client.post("/jobs", json=_source_payload(source))

    assert txt2img.status_code == img2img.status_code == 201
    txt_record = service.store.get(txt2img.json()["id"])
    image_record = service.store.get(img2img.json()["id"])
    assert txt_record is not None and image_record is not None
    assert "mask" not in txt_record.inputs
    assert "mask" not in image_record.inputs
    assert image_record.request_hash == JobService._request_hash(
        "img2img-example-model",
        {"prompt": "a little witch"},
        None,
        source_sha256=source_sha256,
    )
    assert fake_comfyui.prompts[0]["prompt"]["2"]["inputs"]["text"] == "txt prompt"
    assert fake_comfyui.prompts[1]["prompt"]["9"]["inputs"]["image"] == (
        f"{source_sha256}.png [temp]"
    )
    assert len(fake_comfyui.uploads) == 1


def test_image_reference_is_copied_served_and_deleted_with_its_new_job(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    data = _png_header(32, 20)
    digest = hashlib.sha256(data).hexdigest()
    with TestClient(create_app(service)) as client:
        origin_id = _create_output_job(client, service, fake_comfyui, data)
        response = client.post(
            "/jobs",
            json=_reference_payload({"kind": "image", "job_id": origin_id, "index": 0}),
        )
        job_id = response.json()["id"]
        record = service.store.get(job_id)
        source_response = client.get(f"/jobs/{job_id}/source")
        source_path = tmp_path / "images" / job_id / "source" / f"{digest}.png"
        deleted = client.delete(f"/jobs/{job_id}")

    assert response.status_code == 201
    assert record is not None
    assert record.inputs["source_image"] == {
        "kind": "image",
        "job_id": origin_id,
        "index": 0,
        "sha256": digest,
        "size": len(data),
        "media_type": "image/png",
    }
    assert source_response.status_code == 200
    assert source_response.content == data
    assert source_response.headers["content-type"] == "image/png"
    assert deleted.status_code == 204
    assert not source_path.exists()
    assert service.images.get(origin_id, 0) == data


def test_source_reference_is_copied_and_reusable_after_origin_delete(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    data = _png_header(28, 18)
    digest = hashlib.sha256(data).hexdigest()
    with TestClient(create_app(service)) as client:
        origin = client.post("/jobs", json=_source_payload(data))
        origin_id = origin.json()["id"]
        response = client.post(
            "/jobs",
            json=_reference_payload({"kind": "source", "job_id": origin_id}),
        )
        job_id = response.json()["id"]
        record = service.store.get(job_id)
        source_path = tmp_path / "images" / job_id / "source" / f"{digest}.png"
        deleted_origin = client.delete(f"/jobs/{origin_id}")
        source_response = client.get(f"/jobs/{job_id}/source")

    assert response.status_code == 201
    assert record is not None
    assert record.inputs["source_image"] == {
        "kind": "source",
        "job_id": origin_id,
        "sha256": digest,
        "size": len(data),
        "media_type": "image/png",
    }
    assert deleted_origin.status_code == 204
    assert source_path.read_bytes() == data
    assert source_response.status_code == 200
    assert source_response.content == data


def test_image_reference_copy_survives_origin_delete(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    data = _png_header(12, 9)
    with TestClient(create_app(service)) as client:
        origin_id = _create_output_job(client, service, fake_comfyui, data)
        created = client.post(
            "/jobs",
            json=_reference_payload({"kind": "image", "job_id": origin_id, "index": 0}),
        )
        job_id = created.json()["id"]
        deleted_origin = client.delete(f"/jobs/{origin_id}")
        source_response = client.get(f"/jobs/{job_id}/source")

    assert created.status_code == 201
    assert deleted_origin.status_code == 204
    assert source_response.status_code == 200
    assert source_response.content == data


def test_image_reference_to_missing_job_uses_the_generic_422(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        response = client.post(
            "/jobs",
            json=_reference_payload({"kind": "image", "job_id": "missing", "index": 0}),
        )

    assert response.status_code == 422
    assert response.json() == {
        "detail": {"errors": ["source image not found"]},
        "code": "invalid_inputs",
    }


def test_source_reference_to_missing_job_uses_the_generic_422(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        response = client.post(
            "/jobs",
            json=_reference_payload({"kind": "source", "job_id": "missing"}),
        )

    assert response.status_code == 422
    assert response.json() == {
        "detail": {"errors": ["source image not found"]},
        "code": "invalid_inputs",
    }


def test_image_reference_rejects_a_foreign_job_without_leaking_existence(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    app = create_app(service)
    with TestClient(app) as client:
        origin_id = _create_output_job(
            client, service, fake_comfyui, _png_header(10, 10)
        )
        original_get = service.images.get
        reads = []

        def observed_get(*args, **kwargs):
            reads.append(args)
            return original_get(*args, **kwargs)

        service.images.get = observed_get
        app.dependency_overrides[require_principal] = lambda: Principal(name="other")
        response = client.post(
            "/jobs",
            json=_reference_payload({"kind": "image", "job_id": origin_id, "index": 0}),
        )

    assert response.status_code == 422
    assert response.json() == {
        "detail": {"errors": ["source image not found"]},
        "code": "invalid_inputs",
    }
    assert reads == []


def test_source_reference_rejects_a_foreign_job_without_leaking_existence(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    app = create_app(service)
    with TestClient(app) as client:
        origin = client.post("/jobs", json=_source_payload(_png_header(10, 10)))
        origin_id = origin.json()["id"]
        original_get = service.images.get_source
        reads = []

        def observed_get_source(*args, **kwargs):
            reads.append(args)
            return original_get(*args, **kwargs)

        service.images.get_source = observed_get_source
        app.dependency_overrides[require_principal] = lambda: Principal(name="other")
        response = client.post(
            "/jobs",
            json=_reference_payload({"kind": "source", "job_id": origin_id}),
        )

    assert response.status_code == 422
    assert response.json() == {
        "detail": {"errors": ["source image not found"]},
        "code": "invalid_inputs",
    }
    assert reads == []


def test_image_reference_rejects_index_equal_to_image_count(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        origin_id = _create_output_job(
            client, service, fake_comfyui, _png_header(10, 10)
        )
        service.images.put(origin_id, 1, _png_header(10, 10))
        response = client.post(
            "/jobs",
            json=_reference_payload({"kind": "image", "job_id": origin_id, "index": 1}),
        )

    assert response.status_code == 422
    assert response.json() == {
        "detail": {"errors": ["source image not found"]},
        "code": "invalid_inputs",
    }


def test_image_reference_rejects_a_negative_index(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        origin_id = _create_output_job(
            client, service, fake_comfyui, _png_header(10, 10)
        )
        service.images.get = lambda *_args, **_kwargs: _png_header(10, 10)
        response = client.post(
            "/jobs",
            json=_reference_payload(
                {"kind": "image", "job_id": origin_id, "index": -1}
            ),
        )

    assert response.status_code == 422
    assert response.json() == {
        "detail": {"errors": ["source image not found"]},
        "code": "invalid_inputs",
    }


@pytest.mark.parametrize("index", [True, "0", 0.5], ids=["boolean", "string", "float"])
def test_image_reference_index_requires_a_strict_integer(
    tmp_path, fake_comfyui, index
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        origin_id = _store_output_job(
            service, [_png_header(10, 10), _png_header(11, 10)]
        )
        before = {record.id for record in service.store.list("local")}
        response = client.post(
            "/jobs",
            json=_reference_payload(
                {"kind": "image", "job_id": origin_id, "index": index}
            ),
        )

    assert response.status_code == 422
    errors = response.json()["detail"]
    assert isinstance(errors, list)
    assert any(error["loc"] == ["body", "source", "image", "index"] for error in errors)
    assert all("input" not in error for error in errors)
    assert {record.id for record in service.store.list("local")} == before


def test_image_reference_over_source_size_limit_returns_413_without_side_effects(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        oversized = _png_with_idat_body(MAX_SOURCE_BYTES + 1)
        oversized_origin_id = _store_output_job(service, [oversized])
        before_ids = {record.id for record in service.store.list("local")}
        before_dirs = {path.name for path in service.images.root.iterdir()}
        before_uploads = list(fake_comfyui.uploads)
        before_prompts = list(fake_comfyui.prompts)
        too_large = client.post(
            "/jobs",
            json=_reference_payload(
                {"kind": "image", "job_id": oversized_origin_id, "index": 0}
            ),
        )

        assert too_large.status_code == 413
        assert too_large.json() == {
            "detail": "source image must be at most 8 MiB",
            "code": "source_image_too_large",
        }
        assert {record.id for record in service.store.list("local")} == before_ids
        assert {path.name for path in service.images.root.iterdir()} == before_dirs
        assert fake_comfyui.uploads == before_uploads
        assert fake_comfyui.prompts == before_prompts
        assert not (service.images.root / oversized_origin_id / "source").exists()
        del oversized

        exact_size = _png_with_idat_body(MAX_SOURCE_BYTES)
        exact_origin_id = _store_output_job(service, [exact_size])
        accepted = client.post(
            "/jobs",
            json=_reference_payload(
                {"kind": "image", "job_id": exact_origin_id, "index": 0}
            ),
        )

    assert accepted.status_code == 201
    record = service.store.get(accepted.json()["id"])
    assert record is not None
    assert record.inputs["source_image"]["size"] == MAX_SOURCE_BYTES


def test_image_reference_cannot_read_a_failed_jobs_leftover_file(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        created = _post(client)
        job_id = created.json()["id"]
        record = service.store.get(job_id)
        assert record is not None and record.backend_ref is not None
        service.images.put(job_id, 0, _png_header(10, 10))
        fake_comfyui.fail(record.backend_ref, "sampler failed")
        failed = client.get(f"/jobs/{job_id}")
        response = client.post(
            "/jobs",
            json=_reference_payload({"kind": "image", "job_id": job_id, "index": 0}),
        )

    assert failed.json()["state"] == "failed"
    assert response.status_code == 422
    assert response.json() == {
        "detail": {"errors": ["source image not found"]},
        "code": "invalid_inputs",
    }


def test_image_reference_missing_output_file_uses_the_generic_422(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        origin_id = _create_output_job(
            client, service, fake_comfyui, _png_header(10, 10)
        )
        (tmp_path / "images" / origin_id / "0.png").unlink()
        response = client.post(
            "/jobs",
            json=_reference_payload({"kind": "image", "job_id": origin_id, "index": 0}),
        )

    assert response.status_code == 422
    assert response.json() == {
        "detail": {"errors": ["source image not found"]},
        "code": "invalid_inputs",
    }


def test_image_reference_uses_the_upload_image_parser(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        origin_id = _create_output_job(client, service, fake_comfyui, b"not an image")
        response = client.post(
            "/jobs",
            json=_reference_payload({"kind": "image", "job_id": origin_id, "index": 0}),
        )

    assert response.status_code == 415
    assert response.json() == {
        "detail": "unsupported source image signature",
        "code": "source_image_unsupported_type",
    }


def test_image_reference_uses_the_upload_dimension_caps(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        origin_id = _create_output_job(
            client, service, fake_comfyui, _png_header(8193, 1)
        )
        response = client.post(
            "/jobs",
            json=_reference_payload({"kind": "image", "job_id": origin_id, "index": 0}),
        )

    assert response.status_code == 422
    assert response.json() == {
        "detail": "source image side must be at most 8192 pixels",
        "code": "source_image_invalid",
    }


def test_source_reference_without_a_stored_source_uses_the_generic_422(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        origin = _post(client)
        response = client.post(
            "/jobs",
            json=_reference_payload({"kind": "source", "job_id": origin.json()["id"]}),
        )

    assert response.status_code == 422
    assert response.json() == {
        "detail": {"errors": ["source image not found"]},
        "code": "invalid_inputs",
    }


def test_source_reference_missing_stored_file_uses_the_generic_422(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        origin = client.post("/jobs", json=_source_payload(_png_header(10, 10)))
        origin_id = origin.json()["id"]
        record = service.store.get(origin_id)
        assert record is not None
        source = record.inputs["source_image"]
        (
            tmp_path / "images" / origin_id / "source" / f"{source['sha256']}.png"
        ).unlink()
        response = client.post(
            "/jobs",
            json=_reference_payload({"kind": "source", "job_id": origin_id}),
        )

    assert response.status_code == 422
    assert response.json() == {
        "detail": {"errors": ["source image not found"]},
        "code": "invalid_inputs",
    }


def test_reference_record_precedes_copy_and_comfyui_upload(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    events = []
    store_create = service.store.create
    put_source = service.images.put_source
    upload_image = service.backend.upload_image
    submit = service.backend.submit

    def observed_create(record):
        events.append("store.create")
        return store_create(record)

    def observed_put_source(*args, **kwargs):
        events.append("put_source")
        return put_source(*args, **kwargs)

    def observed_upload(*args, **kwargs):
        events.append("upload")
        return upload_image(*args, **kwargs)

    def observed_submit(*args, **kwargs):
        events.append("submit")
        return submit(*args, **kwargs)

    service.store.create = observed_create
    service.images.put_source = observed_put_source
    service.backend.upload_image = observed_upload
    service.backend.submit = observed_submit
    with TestClient(create_app(service)) as client:
        origin_id = _create_output_job(
            client, service, fake_comfyui, _png_header(10, 10)
        )
        events.clear()
        response = client.post(
            "/jobs",
            json=_reference_payload({"kind": "image", "job_id": origin_id, "index": 0}),
        )

    assert response.status_code == 201
    assert events == ["store.create", "put_source", "upload", "submit"]


def test_deleted_reference_record_skips_copy_and_upload(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    store_create = service.store.create

    def create_then_delete(record):
        created = store_create(record)
        assert service.store.delete(record.id)
        return created

    with TestClient(create_app(service)) as client:
        origin_id = _create_output_job(
            client, service, fake_comfyui, _png_header(10, 10)
        )
        service.store.create = create_then_delete
        response = client.post(
            "/jobs",
            json=_reference_payload({"kind": "image", "job_id": origin_id, "index": 0}),
        )

    job_id = response.json()["id"]
    assert response.status_code == 201
    assert service.store.get(job_id) is None
    assert not (tmp_path / "images" / job_id).exists()
    assert fake_comfyui.uploads == []
    assert len(fake_comfyui.prompts) == 1


def test_image_reference_idempotency_hashes_reference_and_checks_key_first(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    data = _png_header(10, 10)
    with TestClient(create_app(service)) as client:
        first_origin = _create_output_job(client, service, fake_comfyui, data)
        second_origin = _create_output_job(client, service, fake_comfyui, data)
        headers = {"Idempotency-Key": "image-reference"}
        first = client.post(
            "/jobs",
            json=_reference_payload(
                {"kind": "image", "job_id": first_origin, "index": 0}
            ),
            headers=headers,
        )
        deleted = client.delete(f"/jobs/{first_origin}")
        replay = client.post(
            "/jobs",
            json=_reference_payload(
                {"kind": "image", "job_id": first_origin, "index": 0}
            ),
            headers=headers,
        )
        different_reference = client.post(
            "/jobs",
            json=_reference_payload(
                {"kind": "image", "job_id": second_origin, "index": 0}
            ),
            headers=headers,
        )

    assert first.status_code == 201
    assert deleted.status_code == 204
    assert replay.status_code == 200
    assert replay.json()["id"] == first.json()["id"]
    assert different_reference.status_code == 409


def test_image_reference_request_hash_uses_origin_identity(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    data = _png_header(10, 10)
    with TestClient(create_app(service)) as client:
        first_origin = _create_output_job(client, service, fake_comfyui, data)
        second_origin = _create_output_job(client, service, fake_comfyui, data)
        headers = {"Idempotency-Key": "image-reference-identity"}
        first = client.post(
            "/jobs",
            json=_reference_payload(
                {"kind": "image", "job_id": first_origin, "index": 0}
            ),
            headers=headers,
        )
        different_reference = client.post(
            "/jobs",
            json=_reference_payload(
                {"kind": "image", "job_id": second_origin, "index": 0}
            ),
            headers=headers,
        )

    assert first.status_code == 201
    assert different_reference.status_code == 409


def test_source_reference_idempotency_hashes_origin_and_checks_key_first(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    data = _png_header(10, 10)
    with TestClient(create_app(service)) as client:
        first_origin = client.post("/jobs", json=_source_payload(data))
        second_origin = client.post("/jobs", json=_source_payload(data))
        first_id = first_origin.json()["id"]
        second_id = second_origin.json()["id"]
        headers = {"Idempotency-Key": "source-reference"}
        first = client.post(
            "/jobs",
            json=_reference_payload({"kind": "source", "job_id": first_id}),
            headers=headers,
        )
        deleted = client.delete(f"/jobs/{first_id}")
        replay = client.post(
            "/jobs",
            json=_reference_payload({"kind": "source", "job_id": first_id}),
            headers=headers,
        )
        different_reference = client.post(
            "/jobs",
            json=_reference_payload({"kind": "source", "job_id": second_id}),
            headers=headers,
        )

    assert first.status_code == 201
    assert deleted.status_code == 204
    assert replay.status_code == 200
    assert replay.json()["id"] == first.json()["id"]
    assert different_reference.status_code == 409


def test_source_reference_request_hash_uses_origin_identity(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    data = _png_header(10, 10)
    with TestClient(create_app(service)) as client:
        first_origin = client.post("/jobs", json=_source_payload(data))
        second_origin = client.post("/jobs", json=_source_payload(data))
        headers = {"Idempotency-Key": "source-reference-identity"}
        first = client.post(
            "/jobs",
            json=_reference_payload(
                {"kind": "source", "job_id": first_origin.json()["id"]}
            ),
            headers=headers,
        )
        different_reference = client.post(
            "/jobs",
            json=_reference_payload(
                {"kind": "source", "job_id": second_origin.json()["id"]}
            ),
            headers=headers,
        )

    assert first.status_code == 201
    assert different_reference.status_code == 409


def test_unknown_workflow_is_rejected_before_source_reference_resolution(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        response = client.post(
            "/jobs",
            json=_reference_payload(
                {"kind": "image", "job_id": "missing", "index": 0},
                workflow="unknown-workflow",
            ),
        )

    assert response.status_code == 422
    assert response.json() == {
        "detail": {"errors": ["unknown workflow: unknown-workflow"]},
        "code": "unknown_workflow",
        "params": {"workflow": "unknown-workflow"},
    }


def test_txt2img_rejects_a_source_without_side_effects(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        response = client.post(
            "/jobs", json=_source_payload(_png_header(10, 10), workflow="txt2img")
        )

    assert response.status_code == 422
    assert "does not accept a source image" in response.text
    assert service.store.list("local") == []
    assert fake_comfyui.uploads == []
    assert fake_comfyui.prompts == []


@pytest.mark.parametrize(
    "source",
    [
        {"kind": "image", "job_id": "missing", "index": 0},
        {"kind": "source", "job_id": "missing"},
    ],
)
def test_txt2img_rejects_a_reference_without_side_effects(
    tmp_path, fake_comfyui, source
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        response = client.post(
            "/jobs",
            json={
                "workflow": "txt2img",
                "inputs": {},
                "source": source,
            },
        )

    assert response.status_code == 422
    assert response.json()["detail"]["errors"] == [
        "workflow does not accept a source image"
    ]
    assert service.store.list("local") == []
    assert fake_comfyui.uploads == []
    assert fake_comfyui.prompts == []


def test_source_base64_field_limit_is_pinned_without_a_python_validator() -> None:
    assert UploadSource.model_json_schema()["properties"]["data"]["maxLength"] == (
        4 * ((8 * 1024 * 1024 + 2) // 3)
    )
    assert (
        "cap_data_length" not in UploadSource.__pydantic_decorators__.field_validators
    )


def test_overlong_source_data_maps_to_413_without_echoing_base64(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    encoded = "A" * 11_184_813

    with TestClient(create_app(service)) as client:
        response = client.post(
            "/jobs",
            json={
                "workflow": "img2img-example-model",
                "inputs": {},
                "source": {"kind": "upload", "data": encoded},
            },
        )

    assert response.status_code == 413
    assert response.json() == {
        "detail": "source image must be at most 8 MiB",
        "code": "source_image_too_large",
    }
    assert encoded not in response.text
    assert service.store.list("local") == []
    assert fake_comfyui.uploads == []
    assert fake_comfyui.prompts == []


def test_source_signature_error_happens_before_storage(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    unsupported = _source_payload(b"no")

    with TestClient(create_app(service)) as client:
        wrong_signature = client.post("/jobs", json=unsupported)

    assert wrong_signature.status_code == 415
    assert service.store.list("local") == []
    assert fake_comfyui.uploads == []
    assert fake_comfyui.prompts == []


def test_source_upload_failure_records_failed_job_with_backend_message(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    fake_comfyui.response_status = 503

    with TestClient(create_app(service)) as client:
        unavailable = client.post("/jobs", json=_source_payload(_png_header(10, 10)))

    fake_comfyui.response_status = 400
    with TestClient(create_app(service)) as client:
        rejected = client.post("/jobs", json=_source_payload(_png_header(11, 10)))

    assert unavailable.status_code == 201
    assert unavailable.json()["state"] == "failed"
    assert unavailable.json()["error"].startswith("backend unavailable: ")
    assert "HTTP 503" in unavailable.json()["error"]
    assert rejected.status_code == 201
    assert rejected.json()["state"] == "failed"
    assert rejected.json()["error"] == "fake status response"


def test_non_backend_source_storage_error_is_logged_and_hidden(
    tmp_path, fake_comfyui, caplog
) -> None:
    service = _service(tmp_path, fake_comfyui)
    sensitive_path = "/data/images/x"

    def fail_to_store(*args, **kwargs):
        raise OSError(f"No space left on device: '{sensitive_path}'")

    service.images.put_source = fail_to_store
    with (
        caplog.at_level(logging.WARNING, logger="waifu_api.jobs"),
        TestClient(create_app(service)) as client,
    ):
        response = client.post("/jobs", json=_source_payload(_png_header(10, 10)))

    assert response.status_code == 201
    assert response.json()["state"] == "failed"
    assert response.json()["error"] == "job creation failed; see the api log"
    assert sensitive_path not in response.text
    warnings = [
        record
        for record in caplog.records
        if record.name == "waifu_api.jobs" and record.levelno == logging.WARNING
    ]
    assert len(warnings) == 1
    assert warnings[0].getMessage() == "Job creation failed"
    assert warnings[0].exc_info is not None
    assert isinstance(warnings[0].exc_info[1], OSError)


def test_comfyui_rejection_of_corrupt_body_is_recorded_on_job(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    fake_comfyui.reject_next("invalid compressed image data", with_node_details=False)

    with TestClient(create_app(service)) as client:
        response = client.post("/jobs", json=_source_payload(_png_header(10, 10)))

    assert response.status_code == 201
    assert response.json()["state"] == "failed"
    assert response.json()["error"] == "invalid compressed image data"
    assert fake_comfyui.uploads
    assert len(fake_comfyui.prompts) == 1


def test_store_record_precedes_source_upload(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    events: list[str] = []
    store_create = service.store.create
    backend_upload = service.backend.upload_image

    def observed_create(record):
        events.append("store.create")
        return store_create(record)

    def observed_upload(name: str, data: bytes) -> str:
        events.append("upload")
        return backend_upload(name, data)

    service.store.create = observed_create
    service.backend.upload_image = observed_upload

    with TestClient(create_app(service)) as client:
        response = client.post("/jobs", json=_source_payload(_png_header(10, 10)))

    assert response.status_code == 201
    assert events == ["store.create", "upload"]


def test_deleted_record_before_source_storage_skips_write_and_upload(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    store_create = service.store.create

    def create_then_delete(record):
        created = store_create(record)
        assert service.store.delete(record.id)
        return created

    service.store.create = create_then_delete
    with TestClient(create_app(service)) as client:
        response = client.post("/jobs", json=_source_payload(_png_header(10, 10)))

    job_id = response.json()["id"]
    assert response.status_code == 201
    assert service.store.get(job_id) is None
    assert not (tmp_path / "images" / job_id).exists()
    assert fake_comfyui.uploads == []
    assert fake_comfyui.prompts == []


def test_source_retry_is_idempotent_and_a_different_source_conflicts(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    put_source = service.images.put_source
    source_writes = 0

    def counted_put_source(*args, **kwargs):
        nonlocal source_writes
        source_writes += 1
        return put_source(*args, **kwargs)

    service.images.put_source = counted_put_source
    first_payload = _source_payload(_png_header(10, 10))
    changed_payload = _source_payload(_png_header(11, 10))
    headers = {"Idempotency-Key": "source-key"}

    with TestClient(create_app(service)) as client:
        first = client.post("/jobs", json=first_payload, headers=headers)
        replay = client.post("/jobs", json=first_payload, headers=headers)
        conflict = client.post("/jobs", json=changed_payload, headers=headers)

    assert first.status_code == 201
    assert replay.status_code == 200
    assert replay.json()["id"] == first.json()["id"]
    assert conflict.status_code == 409
    assert source_writes == 1
    assert len(fake_comfyui.uploads) == 1
    assert len(fake_comfyui.prompts) == 1


def test_job_source_is_private_and_absent_source_is_not_found(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    app = create_app(service)
    with TestClient(app) as client:
        without_source = client.post(
            "/jobs", json={"workflow": "txt2img", "inputs": {"prompt": "test"}}
        )
        no_source = client.get(f"/jobs/{without_source.json()['id']}/source")
        created = client.post("/jobs", json=_source_payload(_png_header(10, 10)))
        job_id = created.json()["id"]
        missing = client.get("/jobs/missing/source")
        get_source = service.images.get_source
        source_reads = []

        def observed_get_source(*args, **kwargs):
            source_reads.append(args)
            return get_source(*args, **kwargs)

        service.images.get_source = observed_get_source
        app.dependency_overrides[require_principal] = lambda: Principal(name="other")
        foreign = client.get(f"/jobs/{job_id}/source")

    assert without_source.status_code == 201
    assert no_source.status_code == 404
    assert missing.status_code == 404
    assert foreign.status_code == 404
    assert source_reads == []


def test_tampered_source_sha256_is_rejected_without_reading_a_path(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        created = client.post("/jobs", json=_source_payload(_png_header(10, 10)))
        job_id = created.json()["id"]
        record = service.store.get(job_id)
        assert record is not None
        inputs = dict(record.inputs)
        source = dict(inputs["source_image"])
        source["sha256"] = "../x"
        inputs["source_image"] = source
        service.store.update(job_id, inputs=inputs)

        traversed_target = service.images.root / job_id / "x.png"
        traversed_target.parent.mkdir(parents=True, exist_ok=True)
        traversed_target.write_bytes(b"small sentinel")

        read_paths: list[Path] = []
        original_read_bytes = Path.read_bytes
        images_root = service.images.root.resolve()

        def observed_read_bytes(path: Path) -> bytes:
            resolved = path.resolve()
            read_paths.append(resolved)
            assert resolved.is_relative_to(images_root)
            return original_read_bytes(path)

        monkeypatch.setattr(Path, "read_bytes", observed_read_bytes)
        source_response = client.get(f"/jobs/{job_id}/source")
        reference_response = client.post(
            "/jobs",
            json=_reference_payload({"kind": "source", "job_id": job_id}),
        )

    assert source_response.status_code == 404
    assert reference_response.status_code == 422
    assert reference_response.json() == {
        "detail": {"errors": ["source image not found"]},
        "code": "invalid_inputs",
    }
    assert read_paths == []


def test_source_and_n_output_images_share_job_directory_without_counting_source(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    data = _png_header(12, 12)
    digest = hashlib.sha256(data).hexdigest()

    with TestClient(create_app(service)) as client:
        created = client.post("/jobs", json=_source_payload(data))
        job_id = created.json()["id"]
        record = service.store.get(job_id)
        assert record is not None and record.backend_ref is not None
        output_names = ["first.png", "second.png"]
        images = [
            {"filename": name, "subfolder": "", "type": "output"}
            for name in output_names
        ]
        for name in output_names:
            fake_comfyui.set_image(name, "", "output", name.encode())
        fake_comfyui.complete(record.backend_ref, {"7": {"images": images}})
        finished = client.get(f"/jobs/{job_id}")
        source_path = (
            tmp_path
            / "images"
            / job_id
            / "source"
            / f"{record.inputs['source_image']['sha256']}.png"
        )
        count = service.images.count(job_id)
        assert count == 2
        assert source_path.exists()
        deleted = client.delete(f"/jobs/{job_id}")

    assert finished.status_code == 200
    assert finished.json()["state"] == "succeeded"
    assert deleted.status_code == 204
    assert not source_path.exists()
    assert not (tmp_path / "images" / job_id).exists()
    assert f"{digest}.png [temp]" in fake_comfyui.uploaded_image_names


def test_delete_open_source_job_cancels_and_removes_source(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)

    with TestClient(create_app(service)) as client:
        created = client.post("/jobs", json=_source_payload(_png_header(10, 10)))
        job_id = created.json()["id"]
        record = service.store.get(job_id)
        assert record is not None and record.backend_ref is not None
        deleted = client.delete(f"/jobs/{job_id}")

    assert deleted.status_code == 204
    assert fake_comfyui.cancels == [record.backend_ref]
    assert service.store.get(job_id) is None
    assert not (tmp_path / "images" / job_id).exists()


def test_delete_during_source_upload_removes_api_source_and_cleans_prompt(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    upload_image = service.backend.upload_image

    def delete_during_upload(name: str, data: bytes) -> str:
        records = service.store.list("local")
        assert len(records) == 1
        assert (
            service.images.get_source(
                records[0].id,
                hashlib.sha256(data).hexdigest(),
                "png",
            )
            == data
        )
        assert service.delete("local", records[0].id)
        return upload_image(name, data)

    service.backend.upload_image = delete_during_upload
    with TestClient(create_app(service)) as client:
        response = client.post("/jobs", json=_source_payload(_png_header(10, 10)))

    job_id = response.json()["id"]
    assert response.status_code == 201
    assert service.store.get(job_id) is None
    assert not (tmp_path / "images" / job_id).exists()
    assert fake_comfyui.cancels == ["cf-1"]
    assert fake_comfyui.uploads
    assert fake_comfyui.prompts


def test_img2img_preset_workflow_passes_preset_workflow_check(
    tmp_path, fake_comfyui
) -> None:
    with TestClient(create_app(_service(tmp_path, fake_comfyui))) as client:
        response = _post(
            client,
            {"prompt": "a little witch"},
            preset="example-model",
            workflow="img2img-example-model",
        )

    assert response.status_code == 422
    assert response.json()["detail"]["errors"] == ["workflow requires a source image"]
    assert fake_comfyui.prompts == []


def test_duplicate_idempotency_key_submits_once(tmp_path, fake_comfyui) -> None:
    with TestClient(create_app(_service(tmp_path, fake_comfyui))) as client:
        first = _post(client, {"prompt": "same"}, headers={"Idempotency-Key": "key-1"})
        second = _post(client, {"prompt": "same"}, headers={"Idempotency-Key": "key-1"})

    assert first.status_code == 201
    assert second.status_code == 200
    assert first.json()["id"] == second.json()["id"]
    assert len(fake_comfyui.prompts) == 1


def test_presetless_request_hash_matches_pre_p1_digest() -> None:
    expected = "f503ee395959d94a86ef392943ab369a6224b4ed39190f1e0c41b246fd2da027"
    assert JobService._request_hash("txt2img", {"prompt": "same"}, None) == expected
    assert (
        JobService._request_hash(
            "txt2img", {"prompt": "same"}, None, source_sha256=None
        )
        == expected
    )


def test_idempotency_key_reuse_with_different_preset_conflicts(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _example_catalog(tmp_path)
    base = catalog.enabled["example-model"]
    alternate = replace(base, name="alternate")
    catalog = PresetCatalog(
        enabled={"example-model": base, "alternate": alternate}, default="example-model"
    )
    with TestClient(create_app(service, catalog)) as client:
        first = _post(
            client,
            {"prompt": "same"},
            preset="example-model",
            workflow=base.workflow,
            headers={"Idempotency-Key": "preset-key"},
        )
        second = _post(
            client,
            {"prompt": "same"},
            preset="alternate",
            workflow=alternate.workflow,
            headers={"Idempotency-Key": "preset-key"},
        )

    assert first.status_code == 201
    assert second.status_code == 409
    assert len(fake_comfyui.prompts) == 1


def test_idempotency_key_reuse_with_different_body_conflicts(
    tmp_path, fake_comfyui
) -> None:
    with TestClient(create_app(_service(tmp_path, fake_comfyui))) as client:
        first = _post(client, {"prompt": "first"}, headers={"Idempotency-Key": "key-1"})
        second = _post(
            client, {"prompt": "second"}, headers={"Idempotency-Key": "key-1"}
        )

    assert first.status_code == 201
    assert second.status_code == 409
    assert len(fake_comfyui.prompts) == 1


def test_concurrent_duplicate_idempotency_key_returns_the_same_job(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)

    class MissOnceStore:
        def __init__(self, delegate) -> None:
            self.delegate = delegate
            self.miss_next_lookup = False

        def __getattr__(self, name):
            return getattr(self.delegate, name)

        def find_by_idempotency_key(self, principal: str, key: str):
            if self.miss_next_lookup:
                self.miss_next_lookup = False
                return None
            return self.delegate.find_by_idempotency_key(principal, key)

    store = MissOnceStore(service.store)
    service.store = store
    with TestClient(create_app(service)) as client:
        first = _post(client, {"prompt": "same"}, headers={"Idempotency-Key": "race"})
        assert store.delegate.find_by_idempotency_key("local", "race") is not None
        store.miss_next_lookup = True
        replay = _post(client, {"prompt": "same"}, headers={"Idempotency-Key": "race"})
        store.miss_next_lookup = True
        conflict = _post(
            client, {"prompt": "different"}, headers={"Idempotency-Key": "race"}
        )

    assert first.status_code == 201
    assert replay.status_code == 200
    assert replay.json()["id"] == first.json()["id"]
    assert conflict.status_code == 409
    assert len(fake_comfyui.prompts) == 1


def test_idempotency_key_is_scoped_per_principal(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    app = create_app(service)
    principals = iter(("alice", "bob"))
    app.dependency_overrides[require_principal] = lambda: Principal(
        name=next(principals)
    )

    with TestClient(app) as client:
        first = _post(client, {"prompt": "same"}, headers={"Idempotency-Key": "shared"})
        second = _post(
            client, {"prompt": "same"}, headers={"Idempotency-Key": "shared"}
        )

    assert first.status_code == second.status_code == 201
    assert first.json()["id"] != second.json()["id"]
    assert len(fake_comfyui.prompts) == 2
    assert {record.principal for record in service.store.list("alice")} == {"alice"}
    assert {record.principal for record in service.store.list("bob")} == {"bob"}


def test_preset_is_recorded_without_applying_params_or_tags(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    configured = _example_catalog(tmp_path).enabled["example-model"]
    preset = replace(
        configured,
        style_tags=["owner-style"],
        negative_tags=["owner-negative"],
        params={"steps": 99, "cfg": 20.0, "width": 1536, "height": 1536},
    )
    catalog = PresetCatalog(enabled={"example-model": preset}, default="example-model")
    with TestClient(create_app(service, catalog)) as client:
        response = _post(
            client,
            {"prompt": "caller prompt", "steps": 7},
            preset="example-model",
            workflow="txt2img-example-model",
        )

    assert response.status_code == 201
    assert response.json()["preset"] == "example-model"
    record = service.store.get(response.json()["id"])
    assert record is not None
    assert record.preset == "example-model"
    assert record.inputs["prompt"] == "caller prompt"
    assert record.inputs["steps"] == 7
    prompt = fake_comfyui.prompts[0]["prompt"]
    assert prompt["2"]["inputs"]["text"] == "caller prompt"
    assert prompt["3"]["inputs"]["text"] == ""
    assert prompt["5"]["inputs"]["steps"] == 7
    assert prompt["5"]["inputs"]["cfg"] == 7.0
    assert prompt["4"]["inputs"]["width"] == 1024


def test_preset_loras_are_applied_and_recorded(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog_with_loras()
    fake_comfyui.available_lora_files.add("test-style.safetensors")
    stored_key_order = []
    store_create = service.store.create

    def capture_store_order(record):
        stored_key_order.extend(record.inputs)
        return store_create(record)

    service.store.create = capture_store_order

    with TestClient(create_app(service, catalog)) as client:
        response = _post(
            client,
            {"prompt": "a fox"},
            preset="example-model",
            workflow="txt2img-example-model",
        )

    assert response.status_code == 201
    record = service.store.get(response.json()["id"])
    assert record is not None
    assert record.inputs["loras"] == [
        {
            "name": "test-style.safetensors",
            "sha256": "a" * 64,
            "strength_model": 0.75,
            "strength_clip": 1.25,
        }
    ]
    assert stored_key_order[-1] == "loras"
    prompt = fake_comfyui.prompts[0]["prompt"]
    lora_ids = [
        node_id
        for node_id, node in prompt.items()
        if node.get("class_type") == "LoraLoader"
    ]
    assert len(lora_ids) == 1
    lora_id = lora_ids[0]
    assert prompt[lora_id]["inputs"] == {
        "model": ["1", 0],
        "clip": ["1", 1],
        "lora_name": "test-style.safetensors",
        "strength_model": 0.75,
        "strength_clip": 1.25,
    }
    assert prompt["5"]["inputs"]["model"] == [lora_id, 0]
    assert prompt["8"]["inputs"]["clip"] == [lora_id, 1]
    assert prompt["2"]["inputs"]["clip"] == ["8", 0]
    assert prompt["3"]["inputs"]["clip"] == ["8", 0]


def test_txt2img_only_preset_builds_chain_and_records_nullable_hash(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _loaded_lora_catalog(tmp_path, include_img2img=False, sha256=None)
    assert catalog.enabled["example-model"].img2img is None
    assert catalog.enabled["example-model"].loras[0].sha256 is None
    fake_comfyui.available_lora_files.add("test-style.safetensors")

    with TestClient(create_app(service, catalog)) as client:
        created = _post(
            client,
            {"prompt": "a fox"},
            preset="example-model",
            workflow="txt2img-example-model",
        )
        job_id = created.json()["id"]
        readback = client.get(f"/jobs/{job_id}")

    assert created.status_code == 201
    record = service.store.get(job_id)
    assert record is not None
    assert record.inputs["loras"][0]["sha256"] is None
    assert any(
        node.get("class_type") == "LoraLoader"
        for node in fake_comfyui.prompts[0]["prompt"].values()
    )
    assert readback.status_code == 200
    assert readback.json()["inputs"]["loras"] == record.inputs["loras"]


def test_regions_add_left_and_right_areas_after_the_lora_chain(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog_with_loras()
    fake_comfyui.available_lora_files.add("test-style.safetensors")
    regions = {"layout": "side_by_side", "parts": ["silver hair", "(red eyes:1.2)"]}

    with TestClient(create_app(service, catalog)) as client:
        response = client.post(
            "/jobs",
            json={
                "workflow": "txt2img-example-model",
                "preset": "example-model",
                "inputs": {"prompt": "2girls, park"},
                "regions": regions,
            },
        )
        job_id = response.json()["id"]
        readback = client.get(f"/jobs/{job_id}").json()

    assert response.status_code == 201
    assert readback["inputs"]["prompt"] == "2girls, park"
    assert readback["inputs"]["regions"] == regions
    prompt = fake_comfyui.prompts[0]["prompt"]
    lora_id = next(k for k, n in prompt.items() if n["class_type"] == "LoraLoader")
    encoders = {
        node["inputs"]["text"]: node
        for node in prompt.values()
        if node["class_type"] == "CLIPTextEncode"
    }
    assert set(encoders) == {"2girls, park", "", "silver hair", "(red eyes:1.2)"}
    assert encoders["silver hair"]["inputs"]["clip"] == ["8", 0]
    assert prompt["8"]["inputs"]["clip"] == [lora_id, 1]
    positive = prompt["5"]["inputs"]["positive"]
    assert prompt[positive[0]]["class_type"] == "ConditioningCombine"
    assert prompt["5"]["inputs"]["negative"] == ["3", 0]


def test_regions_are_rejected_for_image_workflows_and_bad_shapes(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    good = {"layout": "side_by_side", "parts": ["a", "b"]}
    source = _source_payload(_valid_png())

    with TestClient(create_app(service)) as client:
        with_source = client.post("/jobs", json={**source, "regions": good})
        bad_bodies = [
            {"layout": "side_by_side", "parts": ["a"]},
            {"layout": "side_by_side", "parts": ["a", "b", "c"]},
            {"layout": "side_by_side", "parts": ["a", 2]},
            {"layout": "side_by_side", "parts": ["a", "x" * 8193]},
            {"layout": "top_to_bottom", "parts": ["a", "b"]},
            {"layout": "side_by_side", "parts": ["a", "b"], "extra": 1},
        ]
        bad = [
            client.post(
                "/jobs",
                json={"workflow": "txt2img", "inputs": {}, "regions": body},
            )
            for body in bad_bodies
        ]

    assert with_source.status_code == 422
    assert with_source.json()["detail"]["errors"] == [
        "regions are supported for text-to-image workflows only"
    ]
    assert [response.status_code for response in bad] == [422] * len(bad_bodies)
    assert fake_comfyui.prompts == []
    assert service.store.list("local") == []


def test_regions_take_part_in_the_idempotency_hash(tmp_path, fake_comfyui) -> None:
    with TestClient(create_app(_service(tmp_path, fake_comfyui))) as client:

        def post(parts, key="regions-key"):
            return client.post(
                "/jobs",
                json={
                    "workflow": "txt2img",
                    "inputs": {"prompt": "2girls"},
                    "regions": {"layout": "side_by_side", "parts": parts},
                },
                headers={"Idempotency-Key": key},
            )

        first = post(["a", "b"])
        replay = post(["a", "b"])
        changed = post(["a", "c"])

    assert first.status_code == 201
    assert replay.status_code == 200 and replay.json()["id"] == first.json()["id"]
    assert changed.status_code == 409
    assert len(fake_comfyui.prompts) == 1


def test_settings_layout_is_optional_and_round_trips(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    side_by_side = _job_settings_v2(layout="side_by_side")
    plain = _job_settings_v2()
    with TestClient(create_app(service)) as client:
        first = _post(client, {"prompt": "a"}, settings=side_by_side)
        second = _post(client, {"prompt": "b"}, settings=plain)
        rejected = _post(client, {"prompt": "c"}, settings=_job_settings_v2(layout="x"))
        rejected_v1 = _post(
            client, {"prompt": "d"}, settings=_job_settings(layout="blend")
        )
        stored_first = client.get(f"/jobs/{first.json()['id']}").json()["settings"]
        stored_second = client.get(f"/jobs/{second.json()['id']}").json()["settings"]

    assert first.status_code == second.status_code == 201
    assert stored_first == side_by_side
    assert stored_second == plain and "layout" not in stored_second
    assert rejected.status_code == 422
    assert rejected_v1.status_code == 422


def test_request_without_preset_does_not_apply_catalog_loras(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog_with_loras()
    fake_comfyui.available_lora_files.add("test-style.safetensors")

    with TestClient(create_app(service, catalog)) as client:
        response = _post(client, {"prompt": "a fox"}, workflow="txt2img-example-model")

    assert response.status_code == 201
    record = service.store.get(response.json()["id"])
    assert record is not None
    assert "loras" not in record.inputs
    assert all(
        node.get("class_type") != "LoraLoader"
        for node in fake_comfyui.prompts[0]["prompt"].values()
    )


def test_loras_for_workflow_without_chain_are_rejected_before_storage(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    configured = _example_catalog(tmp_path).enabled["example-model"]
    no_chain = replace(configured, workflow="txt2img")
    service.registry["txt2img"] = service.registry["txt2img"].model_copy(
        update={
            "contract": service.registry["txt2img"].contract.model_copy(
                update={"lora_chain": None}
            )
        }
    )
    catalog = PresetCatalog(
        enabled={"example-model": replace(no_chain, loras=[_test_lora()])},
        default="example-model",
    )

    with TestClient(create_app(service, catalog)) as client:
        response = _post(client, {"prompt": "a fox"}, preset="example-model")

    assert response.status_code == 422
    assert "does not support preset LoRAs" in response.text
    assert service.store.list("local") == []
    assert fake_comfyui.prompts == []


def test_lora_chain_failure_leaves_no_job_record(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    service = _service(tmp_path, fake_comfyui)

    def fail_chain(*args, **kwargs):
        raise RuntimeError("chain build failed")

    monkeypatch.setattr("waifu_api.jobs.apply_lora_chain", fail_chain)
    with pytest.raises(RuntimeError, match="chain build failed"):
        service.create(
            "local",
            "txt2img-example-model",
            {"prompt": "a fox"},
            preset="example-model",
            loras=[_test_lora()],
        )

    assert service.store.list("local") == []
    assert fake_comfyui.prompts == []


def test_img2img_lora_record_follows_source_reference(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog_with_loras()
    fake_comfyui.available_lora_files.add("test-style.safetensors")
    stored_key_order = []
    store_create = service.store.create

    def capture_store_order(record):
        stored_key_order.extend(record.inputs)
        return store_create(record)

    service.store.create = capture_store_order

    with TestClient(create_app(service, catalog)) as client:
        response = client.post(
            "/jobs",
            json={
                **_source_payload(_png_header(10, 10)),
                "preset": "example-model",
            },
        )

    assert response.status_code == 201
    record = service.store.get(response.json()["id"])
    assert record is not None
    assert stored_key_order[-2:] == ["source_image", "loras"]
    assert record.inputs["source_image"]["kind"] == "upload"
    assert record.inputs["loras"][0]["sha256"] == "a" * 64


def test_lora_preset_applies_chain_with_image_source_reference(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog_with_loras()
    fake_comfyui.available_lora_files.add("test-style.safetensors")
    data = _png_header(32, 20)

    with TestClient(create_app(service, catalog)) as client:
        origin_id = _create_output_job(client, service, fake_comfyui, data)
        response = client.post(
            "/jobs",
            json={
                **_reference_payload(
                    {"kind": "image", "job_id": origin_id, "index": 0}
                ),
                "preset": "example-model",
            },
        )

    assert response.status_code == 201
    record = service.store.get(response.json()["id"])
    assert record is not None
    assert record.inputs["source_image"]["kind"] == "image"
    assert record.inputs["source_image"]["job_id"] == origin_id
    assert record.inputs["loras"] == [
        {
            "name": "test-style.safetensors",
            "sha256": "a" * 64,
            "strength_model": 0.75,
            "strength_clip": 1.25,
        }
    ]
    assert any(
        node.get("class_type") == "LoraLoader"
        for node in fake_comfyui.prompts[-1]["prompt"].values()
    )


def test_preset_lora_retry_keeps_original_record_when_catalog_changes(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    original = _test_lora()
    changed = _test_lora(
        "other-style.safetensors",
        strength_model=1.5,
        strength_clip=0.5,
        sha256="b" * 64,
    )
    catalog = _catalog_with_loras(loras=[original])
    fake_comfyui.available_lora_files.update(
        {"test-style.safetensors", "other-style.safetensors"}
    )
    headers = {"Idempotency-Key": "lora-preset-retry"}
    with TestClient(create_app(service, catalog)) as client:
        first = _post(
            client,
            {"prompt": "same"},
            preset="example-model",
            workflow="txt2img-example-model",
            headers=headers,
        )
        client.app.state.preset_catalog = _catalog_with_loras(loras=[changed])
        replay = _post(
            client,
            {"prompt": "same"},
            preset="example-model",
            workflow="txt2img-example-model",
            headers=headers,
        )

    assert first.status_code == 201
    assert replay.status_code == 200
    assert replay.json()["id"] == first.json()["id"]
    record = service.store.get(first.json()["id"])
    assert record is not None
    assert record.inputs["loras"] == [
        {
            "name": "test-style.safetensors",
            "sha256": "a" * 64,
            "strength_model": 0.75,
            "strength_clip": 1.25,
        }
    ]
    assert len(fake_comfyui.prompts) == 1


def test_missing_lora_file_fails_job_with_comfyui_node_detail(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog_with_loras()

    with TestClient(create_app(service, catalog)) as client:
        response = _post(
            client,
            {"prompt": "a fox"},
            preset="example-model",
            workflow="txt2img-example-model",
        )

    assert response.status_code == 201
    assert response.json()["state"] == "failed"
    prompt = fake_comfyui.prompts[0]["prompt"]
    lora_id = next(
        node_id
        for node_id, node in prompt.items()
        if node.get("class_type") == "LoraLoader"
    )
    assert response.json()["error"] == (
        f"Prompt outputs failed validation: node {lora_id} (LoraLoader): "
        "lora_name: 'test-style.safetensors' not in []"
    )


def test_disabled_preset_is_rejected(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = PresetCatalog(enabled={}, default="base-example")
    with TestClient(create_app(service, catalog)) as client:
        response = _post(client, {"prompt": "a fox"}, preset="base-example")

    assert response.status_code == 422
    assert "unknown or disabled preset" in response.json()["detail"]["errors"][0]
    assert fake_comfyui.prompts == []


def test_retry_with_disabled_preset_is_rejected(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    app = create_app(service, _example_catalog(tmp_path))
    headers = {"Idempotency-Key": "disabled-preset-retry"}
    with TestClient(app) as client:
        created = _post(
            client,
            {"prompt": "a fox"},
            preset="example-model",
            workflow="txt2img-example-model",
            headers=headers,
        )
        app.state.preset_catalog = PresetCatalog(enabled={}, default="example-model")
        retry = _post(
            client,
            {"prompt": "a fox"},
            preset="example-model",
            workflow="txt2img-example-model",
            headers=headers,
        )

    assert created.status_code == 201
    assert retry.status_code == 422
    assert "unknown or disabled preset" in retry.json()["detail"]["errors"][0]
    assert len(fake_comfyui.prompts) == 1


def test_mismatched_preset_and_workflow_is_rejected(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    service.registry["alternate"] = service.registry["txt2img"]
    configured = _example_catalog(tmp_path).enabled["example-model"]
    alternate = replace(configured, name="alternate", workflow="alternate")
    catalog = PresetCatalog(enabled={"alternate": alternate}, default="alternate")

    with TestClient(create_app(service, catalog)) as client:
        response = _post(
            client,
            {"prompt": "a fox"},
            preset="alternate",
            workflow="txt2img",
        )

    assert response.status_code == 422
    assert "uses workflow" in response.json()["detail"]["errors"][0]
    assert fake_comfyui.prompts == []


def test_job_keeps_preset_name_after_preset_is_disabled(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _example_catalog(tmp_path)
    app = create_app(service, catalog)
    with TestClient(app) as client:
        created = _post(
            client,
            {"prompt": "a fox"},
            preset="example-model",
            workflow="txt2img-example-model",
        )
        app.state.preset_catalog = PresetCatalog(enabled={}, default="example-model")
        fetched = client.get(f"/jobs/{created.json()['id']}")

    assert created.status_code == 201
    assert fetched.status_code == 200
    assert fetched.json()["preset"] == "example-model"


def test_job_ids_are_generated_by_api_not_backend(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        created = _post(client)
        backend_ref = service.store.get(created.json()["id"]).backend_ref
        assert backend_ref is not None
        by_backend_ref = client.get(f"/jobs/{backend_ref}")
        listed = client.get("/jobs")

    assert created.status_code == 201
    assert created.json()["id"] != backend_ref
    assert by_backend_ref.status_code == 404
    all_bodies = created.text + by_backend_ref.text + listed.text
    assert backend_ref not in all_bodies
    assert "backend_ref" not in all_bodies
    assert '"prompt_id"' not in all_bodies


def test_delete_succeeded_job_removes_record_and_images(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        created = _succeed_job(client, service, fake_comfyui)
        job_id = created.json()["id"]
        image_path = service.images.root / job_id / "0.png"
        assert client.get(f"/jobs/{job_id}/images/0").status_code == 200

        deleted = client.delete(f"/jobs/{job_id}")
        missing_job = client.get(f"/jobs/{job_id}")
        missing_image = client.get(f"/jobs/{job_id}/images/0")

    assert deleted.status_code == 204
    assert deleted.content == b""
    assert missing_job.status_code == 404
    assert missing_image.status_code == 404
    assert not image_path.parent.exists()


def test_delete_failed_and_lost_jobs(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        fake_comfyui.reject_next("rejected for deletion test")
        failed = _post(client, {"prompt": "failed"})
        lost = _post(client, {"prompt": "lost"})
        service.store.update(lost.json()["id"], state="lost")

        failed_delete = client.delete(f"/jobs/{failed.json()['id']}")
        lost_delete = client.delete(f"/jobs/{lost.json()['id']}")
        failed_get = client.get(f"/jobs/{failed.json()['id']}")
        lost_get = client.get(f"/jobs/{lost.json()['id']}")

    assert failed.json()["state"] == "failed"
    assert failed_delete.status_code == lost_delete.status_code == 204
    assert failed_get.status_code == lost_get.status_code == 404


@pytest.mark.parametrize("state", ["queued", "running"])
def test_trash_rejects_active_jobs(tmp_path, fake_comfyui, state) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        created = _post(client)
        job_id = created.json()["id"]
        if state == "running":
            service.store.update(job_id, state="running")
        response = client.post(f"/jobs/{job_id}/trash")

    assert response.status_code == 409
    assert response.json() == {"detail": "active", "code": "job_active"}
    assert service.store.get(job_id).trashed_at is None


def test_trash_refreshes_under_lock_before_checking_job_state(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        created = _post(client)
        job_id = created.json()["id"]
        backend_ref = service.store.get(job_id).backend_ref
        assert backend_ref is not None
        fake_comfyui.complete(backend_ref, {})
        queue_snapshot = service.backend.queue_snapshot

        def assert_lock_held():
            assert service._refresh_lock._is_owned()
            return queue_snapshot()

        monkeypatch.setattr(service.backend, "queue_snapshot", assert_lock_held)
        response = client.post(f"/jobs/{job_id}/trash")

    assert response.status_code == 200
    assert response.json()["state"] == "succeeded"
    assert service.store.get(job_id).state == "succeeded"
    assert service.store.get(job_id).trashed_at is not None


def test_trash_restore_routes_lists_order_summary_and_cursors(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    base = datetime(2026, 1, 1, tzinfo=UTC)
    moments = iter(base + timedelta(minutes=minute) for minute in (1, 2, 3))
    service.clock = lambda: next(moments)
    job_ids = [_store_output_job(service, []) for _ in range(3)]

    with TestClient(create_app(service)) as client:
        trashed = [client.post(f"/jobs/{job_id}/trash") for job_id in job_ids]
        assert all(response.status_code == 200 for response in trashed)
        assert all(response.json()["trashed_at"] for response in trashed)
        assert all(response.json()["purge_at"] for response in trashed)
        assert [job["id"] for job in client.get("/jobs").json()] == []
        page = client.get("/jobs", params={"trashed": True, "limit": 2})
        assert [job["id"] for job in page.json()] == job_ids[::-1][:2]
        assert (
            page.json()[0]["purge_at"]
            == (base + timedelta(days=30, minutes=3)).isoformat()
        )
        cursor = page.json()[-1]["id"]
        next_page = client.get("/jobs", params={"trashed": True, "before": cursor})
        assert [job["id"] for job in next_page.json()] == job_ids[:1]
        assert (
            client.get(
                "/jobs", params={"trashed": True, "before": "unknown"}
            ).status_code
            == 404
        )
        assert client.get("/jobs/trash/summary").json() == {
            "count": 3,
            "retention_days": 30,
        }
        restored = client.post(f"/jobs/{job_ids[1]}/restore")
        assert restored.status_code == 200
        assert restored.json()["trashed_at"] is None
        assert restored.json()["purge_at"] is None
        assert client.post(f"/jobs/{job_ids[1]}/restore").json() == restored.json()
        assert (
            client.get(
                "/jobs", params={"trashed": True, "before": job_ids[1]}
            ).status_code
            == 404
        )
        assert [job["id"] for job in client.get("/jobs").json()] == [job_ids[1]]
        assert [job["id"] for job in client.get("/jobs?trashed=true").json()] == [
            job_ids[2],
            job_ids[0],
        ]
        assert client.post(f"/jobs/{job_ids[0]}/trash").json() == trashed[0].json()


def test_trash_list_order_and_cursors_follow_trash_time(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    base = datetime(2026, 1, 1, tzinfo=UTC)
    job_ids = [_store_output_job(service, []) for _ in range(3)]
    for minute, job_id in enumerate(job_ids, start=1):
        assert (
            service.store.update(
                job_id, created_at=(base + timedelta(minutes=minute)).isoformat()
            )
            is not None
        )

    moments = iter(base + timedelta(minutes=minute) for minute in (10, 20, 30))
    service.clock = lambda: next(moments)
    trash_order = [job_ids[1], job_ids[2], job_ids[0]]

    with TestClient(create_app(service)) as client:
        trashed = [client.post(f"/jobs/{job_id}/trash") for job_id in trash_order]
        assert all(response.status_code == 200 for response in trashed)

        expected = [job_ids[0], job_ids[2], job_ids[1]]
        all_trashed = client.get("/jobs", params={"trashed": True})
        assert [job["id"] for job in all_trashed.json()] == expected

        pages = [
            client.get("/jobs", params={"trashed": True, "limit": 1}),
        ]
        for _ in range(2):
            pages.append(
                client.get(
                    "/jobs",
                    params={
                        "trashed": True,
                        "limit": 1,
                        "before": pages[-1].json()[0]["id"],
                    },
                )
            )

    assert all(page.status_code == 200 for page in pages)
    page_ids = [page.json()[0]["id"] for page in pages]
    assert page_ids == expected
    assert len(set(page_ids)) == len(expected)


def test_trash_and_restore_hide_unknown_and_foreign_jobs(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    job_id = _store_output_job(service, [])
    app = create_app(service)
    with TestClient(app) as client:
        assert client.post("/jobs/missing/trash").status_code == 404
        assert client.post("/jobs/missing/restore").status_code == 404
        app.dependency_overrides[require_principal] = lambda: Principal(name="other")
        assert client.post(f"/jobs/{job_id}/trash").status_code == 404
        assert client.post(f"/jobs/{job_id}/restore").status_code == 404


def test_trash_routes_and_summary_require_principal(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    job_id = _store_output_job(service, [])
    app = create_app(service)

    def refuse():
        raise HTTPException(401, "refused")

    app.dependency_overrides[require_principal] = refuse
    with TestClient(app) as client:
        responses = [
            client.get("/jobs/trash/summary"),
            client.post(f"/jobs/{job_id}/trash"),
            client.post(f"/jobs/{job_id}/restore"),
        ]
    assert [response.status_code for response in responses] == [401, 401, 401]


def test_trash_summary_reports_disabled_retention(tmp_path, fake_comfyui, monkeypatch):
    monkeypatch.setenv("WAIFU_TRASH_DAYS", "0")
    service = _service(tmp_path, fake_comfyui)
    job_id = _store_output_job(service, [])
    with TestClient(create_app(service)) as client:
        assert client.post(f"/jobs/{job_id}/trash").json()["purge_at"] is None
        assert client.get("/jobs/trash/summary").json() == {
            "count": 1,
            "retention_days": 0,
        }


@pytest.mark.parametrize("state", ["failed", "lost"])
def test_terminal_failed_and_lost_jobs_can_be_trashed(
    tmp_path, fake_comfyui, state
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        created = _post(client)
        job_id = created.json()["id"]
        if state == "failed":
            service.store.update(job_id, state="failed", error="failed")
        else:
            service.store.update(job_id, state="lost")
        response = client.post(f"/jobs/{job_id}/trash")

    assert response.status_code == 200
    assert response.json()["state"] == state
    assert response.json()["trashed_at"] is not None


def test_only_if_trashed_guards_permanent_delete(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    job_id = _store_output_job(service, [b"image"])
    image_path = service.images.root / job_id / "0.png"
    with TestClient(create_app(service)) as client:
        not_trashed = client.delete(f"/jobs/{job_id}?only_if_trashed=true")
        unknown = client.delete("/jobs/missing?only_if_trashed=true")
        assert client.get(f"/jobs/{job_id}").status_code == 200
        assert client.post(f"/jobs/{job_id}/trash").status_code == 200
        deleted = client.delete(f"/jobs/{job_id}?only_if_trashed=true")

    assert not_trashed.status_code == 409
    assert not_trashed.json() == {"detail": "not trashed", "code": "job_not_trashed"}
    assert unknown.status_code == 404
    assert deleted.status_code == 204
    assert service.store.get(job_id) is None
    assert not image_path.parent.exists()


async def _no_background_pass(stop, interval: float) -> bool:
    """An ingest tick that never comes, so no background pass takes the lock a test counts."""
    await stop.wait()
    return True


class _CountingLock:
    """The refresh lock, counting how often it is taken while not already held."""

    def __init__(self) -> None:
        self._lock = RLock()
        self.depth = 0
        self.holds = 0

    def __enter__(self) -> None:
        self._lock.acquire()
        self.depth += 1
        if self.depth == 1:
            self.holds += 1

    def __exit__(self, *_) -> None:
        self.depth -= 1
        self._lock.release()

    def _is_owned(self) -> bool:
        return self._lock._is_owned()


def _trash_in_order(service: JobService, job_ids: list[str]) -> None:
    """Trashes the jobs a minute apart, so the trash lists the last one first."""
    base = datetime(2026, 1, 1, tzinfo=UTC)
    moments = iter(base + timedelta(minutes=minute) for minute in range(len(job_ids)))
    clock = service.clock
    service.clock = lambda: next(moments)
    for job_id in job_ids:
        assert service.trash("local", job_id) is not None
    service.clock = clock


def test_batch_answers_each_id_by_the_rules_of_its_single_route(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    live, trashed, foreign = (_store_output_job(service, []) for _ in range(3))
    service.trash("local", trashed)
    app = create_app(service)
    with TestClient(app) as client:
        app.dependency_overrides[require_principal] = lambda: Principal(name="other")
        foreign_view = client.post(
            "/jobs/batch", json={"action": "trash", "ids": [live, foreign]}
        )
        app.dependency_overrides.clear()
        trash = client.post(
            "/jobs/batch",
            json={"action": "trash", "ids": [live, trashed, "missing"]},
        )
        restore = client.post(
            "/jobs/batch", json={"action": "restore", "ids": [live, "missing"]}
        )
        delete = client.post(
            "/jobs/batch",
            json={"action": "delete", "ids": [live, trashed, trashed, "missing"]},
        )

    assert foreign_view.json() == {
        "results": [
            {"id": live, "status": "job_not_found"},
            {"id": foreign, "status": "job_not_found"},
        ]
    }
    trash_results = trash.json()["results"]
    assert [(r["id"], r["status"]) for r in trash_results] == [
        (live, "ok"),
        (trashed, "ok"),
        ("missing", "job_not_found"),
    ]
    assert trash_results[0]["job"]["trashed_at"] is not None
    assert trash_results[0]["job"]["purge_at"] is not None
    assert "job" not in trash_results[2]
    restore_results = restore.json()["results"]
    assert [(r["id"], r["status"]) for r in restore_results] == [
        (live, "ok"),
        ("missing", "job_not_found"),
    ]
    assert restore_results[0]["job"]["trashed_at"] is None
    # A permanent delete is always guarded as only_if_trashed is, and answers no job.
    assert delete.json() == {
        "results": [
            {"id": live, "status": "job_not_trashed"},
            {"id": trashed, "status": "ok"},
            {"id": trashed, "status": "job_not_found"},
            {"id": "missing", "status": "job_not_found"},
        ]
    }
    assert service.store.get(live) is not None
    assert service.store.get(trashed) is None
    # Every status other than ok is a registered error code.
    statuses = {"job_not_found", "job_active", "job_not_trashed", "internal_error"}
    assert statuses <= {code.value for code in ErrorCode}


@pytest.mark.parametrize("state", ["queued", "running"])
def test_batch_trash_refuses_an_active_job_and_moves_the_others(
    tmp_path, fake_comfyui, state
) -> None:
    service = _service(tmp_path, fake_comfyui)
    finished = _store_output_job(service, [])
    with TestClient(create_app(service)) as client:
        active = _post(client).json()["id"]
        if state == "running":
            service.store.update(active, state="running")
        response = client.post(
            "/jobs/batch", json={"action": "trash", "ids": [active, finished]}
        )

    assert response.status_code == 200
    assert [(r["id"], r["status"]) for r in response.json()["results"]] == [
        (active, "job_active"),
        (finished, "ok"),
    ]
    assert service.store.get(active).trashed_at is None
    assert service.store.get(finished).trashed_at is not None


def test_batch_takes_at_most_500_ids_and_at_least_one(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        most = client.post(
            "/jobs/batch",
            json={"action": "restore", "ids": [f"j{n}" for n in range(500)]},
        )
        too_many = client.post(
            "/jobs/batch",
            json={"action": "restore", "ids": [f"j{n}" for n in range(501)]},
        )
        none = client.post("/jobs/batch", json={"action": "restore", "ids": []})
        unknown = client.post("/jobs/batch", json={"action": "purge", "ids": ["j"]})

    assert most.status_code == 200
    assert len(most.json()["results"]) == 500
    for refused in (too_many, none, unknown):
        assert refused.status_code == 422
        assert refused.json()["code"] == "validation_error"


def test_empty_trash_deletes_every_trashed_job_of_the_caller_with_its_images(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    trashed = [_store_output_job(service, [_valid_png()]) for _ in range(3)]
    live = _store_output_job(service, [_valid_png()])
    foreign = _store_output_job(service, [_valid_png()])
    app = create_app(service)
    with TestClient(app) as client:
        album = client.post("/albums", json={"name": "Kept"}).json()["id"]
        assert client.put(f"/albums/{album}/items/{trashed[0]}/0").status_code == 204
        # A cached size of the image, which the delete removes with it.
        thumbnail = client.get(f"/jobs/{trashed[0]}/images/0/thumbnail?size=256")
        assert thumbnail.status_code == 200
        assert (service.images.root / trashed[0] / "thumbs" / "256").is_dir()
        for job_id in [*trashed, foreign]:
            service.trash("local", job_id)
            service.store.update(job_id, image_sizes=(ImageSize(0, 4, 4),))
        with service.store._connection() as connection:
            connection.execute(
                "UPDATE jobs SET principal = 'other' WHERE id = ?", (foreign,)
            )
            sizes_before = connection.execute(
                "SELECT COUNT(*) FROM job_images WHERE job_id IN (?, ?, ?)", trashed
            ).fetchone()[0]
        assert sizes_before == 3
        emptied = client.post("/jobs/trash/empty")
        summary = client.get("/jobs/trash/summary").json()
        again = client.post("/jobs/trash/empty")
        album_after = next(
            value for value in client.get("/albums").json() if value["id"] == album
        )

    assert emptied.status_code == 200
    assert emptied.json()["deleted"] == 3
    assert sorted(emptied.json()["ids"]) == sorted(trashed)
    assert emptied.json()["remaining"] == 0
    assert summary["count"] == 0
    assert again.json() == {"deleted": 0, "ids": [], "failed": [], "remaining": 0}
    assert album_after["item_count"] == 0
    for job_id in trashed:
        assert service.store.get(job_id) is None
        assert not (service.images.root / job_id).exists()
    with service.store._connection() as connection:
        sizes = connection.execute(
            "SELECT COUNT(*) FROM job_images WHERE job_id IN (?, ?, ?)", trashed
        ).fetchone()[0]
    assert sizes == 0
    assert service.store.get(live) is not None
    assert (service.images.root / live / "0.png").exists()
    assert service.store.get(foreign) is not None
    assert (service.images.root / foreign / "0.png").exists()


def test_another_site_cannot_empty_or_restore_the_trash(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    trashed = _store_output_job(service, [_valid_png()])
    service.trash("local", trashed)
    with TestClient(create_app(service)) as client:
        # What an auto-submitted form on another site sends: no body, the user's own Host.
        forged = [
            client.post(path, headers=headers)
            for path in ("/jobs/trash/empty", f"/jobs/{trashed}/restore")
            for headers in (
                {"Origin": "https://evil.example", "Sec-Fetch-Site": "cross-site"},
                {"Origin": "https://evil.example"},
                {"Sec-Fetch-Site": "cross-site"},
            )
        ]
        kept = client.get("/jobs/trash/summary").json()["count"]
        emptied = client.post(
            "/jobs/trash/empty",
            headers={"Origin": "http://testserver", "Sec-Fetch-Site": "same-origin"},
        )

    assert [response.status_code for response in forged] == [403] * 6
    assert all(
        response.json() == {"detail": "forbidden", "code": "forbidden"}
        for response in forged
    )
    assert kept == 1
    assert emptied.status_code == 200
    assert emptied.json()["ids"] == [trashed]


def test_empty_trash_with_a_limit_deletes_the_most_recently_trashed_first(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    job_ids = [_store_output_job(service, []) for _ in range(3)]
    _trash_in_order(service, job_ids)
    with TestClient(create_app(service)) as client:
        first = client.post("/jobs/trash/empty", params={"limit": 2})
        refused = [
            client.post("/jobs/trash/empty", params={"limit": limit})
            for limit in (0, 501)
        ]
        last = client.post("/jobs/trash/empty", params={"limit": 500})

    assert first.json() == {
        "deleted": 2,
        "ids": [job_ids[2], job_ids[1]],
        "failed": [],
        "remaining": 1,
    }
    for response in refused:
        assert response.status_code == 422
        assert response.json()["code"] == "validation_error"
    assert last.json() == {
        "deleted": 1,
        "ids": [job_ids[0]],
        "failed": [],
        "remaining": 0,
    }


def test_empty_trash_keeps_a_job_restored_while_it_runs(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    service.batch_chunk_size = 1
    job_ids = [_store_output_job(service, [b"image"]) for _ in range(3)]
    _trash_in_order(service, job_ids)
    purge = service._purge_record
    restored: list[str] = []

    def purge_and_restore_the_last(record):
        # Another tab restores the job the empty reaches last, after the empty read the trash.
        if not restored:
            restored.append(job_ids[0])
            assert service.restore("local", job_ids[0]) is not None
        return purge(record)

    service._purge_record = purge_and_restore_the_last
    with TestClient(create_app(service)) as client:
        emptied = client.post("/jobs/trash/empty")

    assert emptied.json() == {
        "deleted": 2,
        "ids": [job_ids[2], job_ids[1]],
        "failed": [],
        "remaining": 0,
    }
    assert service.store.get(job_ids[2]) is None
    assert service.store.get(job_ids[1]) is None
    kept = service.store.get(job_ids[0])
    assert kept is not None and kept.trashed_at is None
    assert (service.images.root / job_ids[0] / "0.png").exists()


def test_empty_trash_and_batch_take_the_refresh_lock_once_per_chunk(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    service.batch_chunk_size = 2
    lock = _CountingLock()
    service._refresh_lock = lock
    purge = service._purge_record
    held_while_purging: list[bool] = []

    def purge_under_lock(record):
        held_while_purging.append(lock._is_owned())
        return purge(record)

    service._purge_record = purge_under_lock
    first = [_store_output_job(service, []) for _ in range(5)]
    second = [_store_output_job(service, []) for _ in range(5)]
    with TestClient(create_app(service, ingest_tick=_no_background_pass)) as client:
        lock.holds = 0
        trashed = client.post("/jobs/batch", json={"action": "trash", "ids": first})
        batch_holds = lock.holds
        lock.holds = 0
        emptied = client.post("/jobs/trash/empty")
        empty_holds = lock.holds
        for job_id in second:
            service.trash("local", job_id)
        lock.holds = 0
        deleted = client.post("/jobs/batch", json={"action": "delete", "ids": second})
        delete_holds = lock.holds

    assert all(r["status"] == "ok" for r in trashed.json()["results"])
    assert emptied.json()["deleted"] == 5
    assert all(r["status"] == "ok" for r in deleted.json()["results"])
    # Five jobs in chunks of two: the lock is taken three times, and let go in between.
    assert (batch_holds, empty_holds, delete_holds) == (3, 3, 3)
    assert held_while_purging == [True] * 10
    assert lock.depth == 0


def _records_that_cannot_be_deleted(service: JobService, stuck: set[str]) -> None:
    """Makes deleting the records of the `stuck` jobs fail, as a locked database does."""
    delete = service.store.delete

    def refuse(job_id: str) -> bool:
        if job_id in stuck:
            raise sqlite3.OperationalError(f"cannot delete the record of {job_id}")
        return delete(job_id)

    service.store.delete = refuse


def _files_that_cannot_be_removed(service: JobService) -> None:
    """Makes removing any job's files fail partway, as a file the api cannot delete does."""

    def refuse(job_id: str) -> None:
        raise PermissionError(f"cannot remove the images of {job_id}")

    service.images.delete = refuse


def test_batch_answers_internal_error_for_a_job_it_cannot_delete_and_goes_on(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    service.batch_chunk_size = 2
    job_ids = [_store_output_job(service, [b"image"]) for _ in range(3)]
    _trash_in_order(service, job_ids)
    _records_that_cannot_be_deleted(service, {job_ids[1]})
    with TestClient(create_app(service)) as client:
        response = client.post("/jobs/batch", json={"action": "delete", "ids": job_ids})

    assert response.status_code == 200
    assert response.json() == {
        "results": [
            {"id": job_ids[0], "status": "ok"},
            {"id": job_ids[1], "status": "internal_error"},
            {"id": job_ids[2], "status": "ok"},
        ]
    }
    assert service.store.get(job_ids[0]) is None
    assert service.store.get(job_ids[2]) is None
    # A record that could not be deleted keeps its images, so a restore gives a whole job.
    kept = service.store.get(job_ids[1])
    assert kept is not None and kept.trashed_at is not None
    assert (service.images.root / job_ids[1] / "0.png").exists()
    assert not (service.images.root / job_ids[0]).exists()


def test_empty_trash_answers_the_jobs_it_cannot_delete_and_deletes_the_others(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    service.batch_chunk_size = 2
    job_ids = [_store_output_job(service, [b"image"]) for _ in range(3)]
    _trash_in_order(service, job_ids)
    _records_that_cannot_be_deleted(service, {job_ids[1]})
    with TestClient(create_app(service)) as client:
        emptied = client.post("/jobs/trash/empty")

    assert emptied.status_code == 200
    assert emptied.json() == {
        "deleted": 2,
        "ids": [job_ids[2], job_ids[0]],
        "failed": [job_ids[1]],
        "remaining": 1,
    }
    assert service.store.get(job_ids[1]).trashed_at is not None
    assert (service.images.root / job_ids[1] / "0.png").exists()


def test_a_job_whose_files_cannot_be_removed_is_deleted_by_every_delete_and_logged(
    tmp_path, fake_comfyui, caplog
) -> None:
    service = _service(tmp_path, fake_comfyui)
    single, batched, expired, emptied = (
        _store_output_job(service, [b"image"]) for _ in range(4)
    )
    # Trashed in this order, so the empty takes the most recent, `emptied`.
    _trash_in_order(service, [single, batched, expired, emptied])
    _files_that_cannot_be_removed(service)
    caplog.set_level(logging.WARNING, logger="waifu_api.jobs")
    with TestClient(create_app(service)) as client:
        deleted = client.delete(f"/jobs/{single}?only_if_trashed=true")
        batch = client.post("/jobs/batch", json={"action": "delete", "ids": [batched]})
        empty = client.post("/jobs/trash/empty", params={"limit": 1})
        purged = service.purge_expired(datetime(2100, 1, 1, tzinfo=UTC))

    assert deleted.status_code == 204
    assert batch.json() == {"results": [{"id": batched, "status": "ok"}]}
    assert empty.json() == {
        "deleted": 1,
        "ids": [emptied],
        "failed": [],
        "remaining": 1,
    }
    assert purged == 1
    for job_id in (single, batched, expired, emptied):
        # The job is gone for the user; its files are left stray.
        assert service.store.get(job_id) is None
        assert (service.images.root / job_id / "0.png").exists()
    logged = [
        record.getMessage()
        for record in caplog.records
        if "could not remove its files" in record.getMessage()
    ]
    assert sorted(logged) == sorted(
        f"Deleted job {job_id} but could not remove its files"
        for job_id in (single, batched, expired, emptied)
    )


def _marker(service: JobService, job_id: str) -> Path:
    return service.images.root / ".pending-removal" / job_id


def _crashed_delete(service: JobService) -> str:
    """A job whose delete marked it and committed, then stopped before removing its files."""
    job_id = _store_output_job(service, [b"image"])
    service.images.put_mask(job_id, "a" * 64, b"mask")
    service.images.mark_removal(job_id)
    assert service.store.delete(job_id)
    return job_id


def test_the_sweep_beside_an_empty_or_another_database_removes_nothing(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    kept = [_store_output_job(service, [b"image"]) for _ in range(3)]
    service.trash("local", kept[0])
    # The api starts on a fresh database, a moved-aside one or a mistyped path, beside the same
    # images: no job has a record there, and no delete marked any of them.
    for other in ("fresh.sqlite", "other.sqlite"):
        elsewhere = JobService(
            load_registry(),
            SqliteJobStore(tmp_path / other),
            service.backend,
            service.images,
            history_sleep=lambda _: None,
        )
        assert elsewhere.store.existing_ids(kept) == set()
        assert elsewhere.sweep_stray_files() == 0
    for job_id in kept:
        assert (service.images.root / job_id / "0.png").exists()


def test_a_failed_file_removal_keeps_its_marker_and_the_next_sweep_finishes_it(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    job_id = _store_output_job(service, [b"image"])
    delete = service.images.delete
    _files_that_cannot_be_removed(service)
    with TestClient(create_app(service)) as client:
        assert client.delete(f"/jobs/{job_id}").status_code == 204
    assert service.store.get(job_id) is None
    assert (service.images.root / job_id / "0.png").exists()
    assert _marker(service, job_id).exists()
    # Still failing: the sweep logs it and keeps the marker for the next one.
    assert service.sweep_stray_files() == 0
    assert _marker(service, job_id).exists()
    service.images.delete = delete
    assert service.sweep_stray_files() == 1
    assert not (service.images.root / job_id).exists()
    assert not _marker(service, job_id).exists()
    assert service.sweep_stray_files() == 0


def test_a_failed_record_delete_keeps_the_files_and_the_job_and_leaves_no_marker(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    job_id = _store_output_job(service, [b"image"])
    service.trash("local", job_id)
    _records_that_cannot_be_deleted(service, {job_id})
    with TestClient(create_app(service)) as client:
        response = client.post(
            "/jobs/batch", json={"action": "delete", "ids": [job_id]}
        )
    assert response.json() == {"results": [{"id": job_id, "status": "internal_error"}]}
    assert service.store.get(job_id) is not None
    assert (service.images.root / job_id / "0.png").exists()
    assert not _marker(service, job_id).exists()
    assert service.sweep_stray_files() == 0
    assert (service.images.root / job_id / "0.png").exists()


def test_a_crash_between_the_record_delete_and_the_file_removal_is_finished_by_the_sweep(
    tmp_path, fake_comfyui, caplog
) -> None:
    service = _service(tmp_path, fake_comfyui)
    job_id = _crashed_delete(service)
    assert (service.images.root / job_id / "mask").exists()
    caplog.set_level(logging.WARNING, logger="waifu_api.jobs")
    assert service.sweep_stray_files() == 1
    assert not (service.images.root / job_id).exists()
    assert not _marker(service, job_id).exists()
    assert f"Removed the files of deleted job {job_id}" in caplog.text


def test_a_marker_whose_record_exists_is_dropped_and_the_files_kept(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    live = _store_output_job(service, [b"image"])
    trashed = _store_output_job(service, [b"image"])
    service.trash("local", trashed)
    queued, _ = service.create("local", "txt2img", {})
    running, _ = service.create("local", "txt2img", {})
    service.store.update(running.id, state="running")
    marked = [live, trashed, queued.id, running.id]
    for job_id in marked:
        service.images.put_mask(job_id, "a" * 64, b"mask")
        # As a crash between marking and the record delete leaves it.
        service.images.mark_removal(job_id)
    assert service.sweep_stray_files() == 0
    for job_id in marked:
        assert service.store.get(job_id) is not None
        assert any((service.images.root / job_id).iterdir()), job_id
        assert not _marker(service, job_id).exists()


def test_a_removal_marker_that_names_no_job_is_ignored_and_logged(
    tmp_path, fake_comfyui, caplog
) -> None:
    service = _service(tmp_path, fake_comfyui)
    marks = service.images.root / ".pending-removal"
    marks.mkdir(parents=True)
    named = ["notes", "A" * 32, "a" * 31, "../" + "b" * 32]
    for name in named[:3]:
        (marks / name).write_text("")
    # A job-like directory beside them, which no marker names, is left alone.
    unmarked = service.images.root / ("c" * 32)
    unmarked.mkdir()
    (unmarked / "0.png").write_bytes(b"image")
    caplog.set_level(logging.WARNING, logger="waifu_api.images")
    assert service.sweep_stray_files() == 0
    for name in named[:3]:
        assert (marks / name).exists()
        assert f"Ignoring a removal marker that names no job: {name!r}" in caplog.text
    assert (unmarked / "0.png").exists()
    # A name that is not a job id is never written as a marker.
    service.images.mark_removal(named[3])
    assert sorted(path.name for path in marks.iterdir()) == sorted(named[:3])


def test_a_sweep_waits_for_a_delete_that_has_marked_and_not_yet_committed(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    job_id = _store_output_job(service, [b"image"])
    delete = service.store.delete
    marked = Event()
    commit = Event()

    def held_delete(target: str) -> bool:
        # The marker is down and the record still there, with the refresh lock held.
        marked.set()
        assert commit.wait(timeout=10)
        return delete(target)

    service.store.delete = held_delete
    deleting = Thread(target=service.delete, args=("local", job_id))
    deleting.start()
    assert marked.wait(timeout=10)
    assert _marker(service, job_id).exists()
    assert service.store.get(job_id) is not None

    swept: list[int] = []
    sweeping = Thread(target=lambda: swept.append(service.sweep_stray_files()))
    sweeping.start()
    # The sweep checks the record under the refresh lock, so it waits for the delete; a sweep
    # that looked now would find the record and drop the delete's marker.
    sweeping.join(timeout=0.5)
    assert sweeping.is_alive(), "the sweep must wait for the delete's commit"
    assert _marker(service, job_id).exists()

    commit.set()
    deleting.join(timeout=10)
    sweeping.join(timeout=10)
    assert not deleting.is_alive() and not sweeping.is_alive()
    assert service.store.get(job_id) is None
    assert not (service.images.root / job_id).exists()
    assert not _marker(service, job_id).exists()
    assert swept in ([0], [1])


def test_removal_markers_take_only_job_id_names(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    root = service.images.root
    root.mkdir(parents=True, exist_ok=True)
    # A file a name with a path in it would reach from inside the marker folder.
    sentinel = root / "x"
    sentinel.write_text("keep")
    before = sorted(path.relative_to(tmp_path) for path in tmp_path.rglob("*"))
    for unsafe in ("../x", "a/b", "", "../../outside", "A" * 32, "a" * 33):
        service.images.mark_removal(unsafe)
        service.images.clear_removal(unsafe)
    # Nothing was written, inside the marker folder or outside it, and nothing was removed.
    assert sorted(path.relative_to(tmp_path) for path in tmp_path.rglob("*")) == before
    assert sentinel.read_text() == "keep"
    assert not (root / ".pending-removal").exists()
    assert service.images.removal_marks(100) == []
    # A job id is marked, listed and cleared.
    job_id = "f" * 32
    service.images.mark_removal(job_id)
    assert service.images.removal_marks(100) == [job_id]
    service.images.clear_removal(job_id)
    assert service.images.removal_marks(100) == []


def test_the_sweep_handles_at_most_its_limit_of_markers_each_time(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    crashed = [_crashed_delete(service) for _ in range(5)]
    assert [service.sweep_stray_files(limit=2) for _ in range(4)] == [2, 2, 1, 0]
    assert not any((service.images.root / job_id).exists() for job_id in crashed)


def test_the_sweep_handles_100_markers_a_time_by_default(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    for _ in range(101):
        _crashed_delete(service)
    assert service.sweep_stray_files() == 100
    assert service.sweep_stray_files() == 1


def test_every_delete_marks_the_job_for_removal_before_deleting_its_record(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    job_ids = [_store_output_job(service, [b"image"]) for _ in range(4)]
    single, batched, emptied, expired = job_ids
    _trash_in_order(service, [single, batched, expired, emptied])
    delete = service.store.delete
    marked_before_commit: dict[str, bool] = {}

    def record_delete(job_id: str) -> bool:
        marked_before_commit[job_id] = _marker(service, job_id).exists()
        return delete(job_id)

    service.store.delete = record_delete
    with TestClient(create_app(service)) as client:
        assert client.delete(f"/jobs/{single}?only_if_trashed=true").status_code == 204
        client.post("/jobs/batch", json={"action": "delete", "ids": [batched]})
        assert client.post("/jobs/trash/empty", params={"limit": 1}).json()["ids"] == [
            emptied
        ]
        assert service.purge_expired(datetime(2100, 1, 1, tzinfo=UTC)) == 1

    assert marked_before_commit == {job_id: True for job_id in job_ids}
    # A complete delete leaves no marker behind.
    assert not any(_marker(service, job_id).exists() for job_id in job_ids)
    assert not any((service.images.root / job_id).exists() for job_id in job_ids)


def test_every_delete_removes_files_after_letting_the_refresh_lock_go(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    service.batch_chunk_size = 2
    lock = _CountingLock()
    service._refresh_lock = lock
    job_ids = [_store_output_job(service, [b"image"]) for _ in range(5)]
    single, batched, expired, *emptied = job_ids
    _trash_in_order(service, [single, batched, expired, *emptied])
    delete = service.images.delete
    held: dict[str, bool] = {}

    def remove(job_id: str) -> None:
        held[job_id] = lock._is_owned()
        delete(job_id)

    service.images.delete = remove
    with TestClient(create_app(service, ingest_tick=_no_background_pass)) as client:
        assert client.delete(f"/jobs/{single}?only_if_trashed=true").status_code == 204
        batch = client.post("/jobs/batch", json={"action": "delete", "ids": [batched]})
        empty = client.post("/jobs/trash/empty", params={"limit": 2})
        purged = service.purge_expired(datetime(2100, 1, 1, tzinfo=UTC))

    assert batch.json() == {"results": [{"id": batched, "status": "ok"}]}
    assert empty.json()["ids"] == emptied[::-1]
    assert purged == 1
    assert held == {job_id: False for job_id in job_ids}
    assert lock.depth == 0
    assert not any((service.images.root / job_id).exists() for job_id in job_ids)


def test_empty_trash_without_a_limit_deletes_at_most_500_in_parts_of_50(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    assert JobService.batch_chunk_size == 50
    for _ in range(501):
        service.trash("local", _store_output_job(service, []))
    lock = _CountingLock()
    service._refresh_lock = lock
    with TestClient(create_app(service, ingest_tick=_no_background_pass)) as client:
        lock.holds = 0
        emptied = client.post("/jobs/trash/empty")
        holds = lock.holds

    assert emptied.json()["deleted"] == 500
    assert emptied.json()["remaining"] == 1
    # The default part of 50: ten holds of the lock for 500 jobs.
    assert holds == 10


def test_empty_trash_and_batch_require_the_principal(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    job_id = _store_output_job(service, [])
    service.trash("local", job_id)
    app = create_app(service)

    def refuse():
        raise HTTPException(401, "refused")

    app.dependency_overrides[require_principal] = refuse
    with TestClient(app) as client:
        responses = [
            client.post("/jobs/trash/empty"),
            client.post("/jobs/batch", json={"action": "delete", "ids": [job_id]}),
        ]
    assert [response.status_code for response in responses] == [401, 401]
    assert service.store.get(job_id) is not None


def test_only_if_queued_cancels_and_deletes_a_queued_job(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _post(client).json()["id"]
        ref = service.store.get(job_id).backend_ref
        assert client.get(f"/jobs/{job_id}").json()["state"] == "queued"
        deleted = client.delete(f"/jobs/{job_id}?only_if_queued=true")

    assert deleted.status_code == 204
    # Taken out of the pending queue, never through the cancel route that can interrupt.
    assert fake_comfyui.dequeues == [ref]
    assert fake_comfyui.cancels == []
    assert fake_comfyui.history_deletes == [{"delete": [ref]}]
    assert service.backend.queue_snapshot() == QueueSnapshot(frozenset(), frozenset())
    assert service.store.get(job_id) is None


def test_only_if_queued_keeps_a_running_job_and_does_not_cancel_it(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _post(client).json()["id"]
        ref = service.store.get(job_id).backend_ref
        # Stored as queued; the read before the dequeue finds it running.
        assert service.store.get(job_id).state == "queued"
        fake_comfyui.start(ref)
        kept = client.delete(f"/jobs/{job_id}?only_if_queued=true")
        missing = client.delete("/jobs/missing?only_if_queued=true")
        after = client.get(f"/jobs/{job_id}")

    assert kept.status_code == 409
    assert kept.json() == {"detail": "not queued", "code": "job_not_queued"}
    assert missing.status_code == 404
    assert missing.json()["code"] == "job_not_found"
    assert fake_comfyui.cancels == []
    assert fake_comfyui.dequeues == []
    assert ref in service.backend.queue_snapshot().running
    assert service.store.get(job_id).state == "running"
    assert after.json()["state"] == "running"


def test_only_if_queued_keeps_a_prompt_that_starts_just_before_the_dequeue(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _post(client).json()["id"]
        ref = service.store.get(job_id).backend_ref
        assert client.get(f"/jobs/{job_id}").json()["state"] == "queued"
        dequeue = service.backend.dequeue

        def start_first(prompt_ref: str) -> None:
            # ComfyUI's scheduler does not wait for the api's lock.
            fake_comfyui.start(prompt_ref)
            dequeue(prompt_ref)

        monkeypatch.setattr(service.backend, "dequeue", start_first)
        kept = client.delete(f"/jobs/{job_id}?only_if_queued=true")

    assert kept.status_code == 409
    assert kept.json()["code"] == "job_not_queued"
    assert fake_comfyui.cancels == []
    assert fake_comfyui.history_deletes == []
    assert ref in service.backend.queue_snapshot().running
    assert service.store.get(job_id).state == "running"


def test_only_if_queued_refreshes_a_job_that_finishes_just_before_the_dequeue(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _post(client).json()["id"]
        ref = service.store.get(job_id).backend_ref
        dequeue = service.backend.dequeue

        def finish_first(prompt_ref: str) -> None:
            fake_comfyui.complete(prompt_ref, {})
            dequeue(prompt_ref)

        monkeypatch.setattr(service.backend, "dequeue", finish_first)
        kept = client.delete(f"/jobs/{job_id}?only_if_queued=true")

    assert kept.status_code == 409
    assert kept.json()["code"] == "job_not_queued"
    assert fake_comfyui.cancels == []
    assert service.store.get(job_id).state == "succeeded"
    # The refresh ingested the outcome, as any read of a finished job does.
    assert fake_comfyui.history_deletes == [{"delete": [ref]}]


@pytest.mark.parametrize(
    "failing", ["read_before", "dequeue", "read_after", "outcome_after"]
)
def test_only_if_queued_answers_503_and_purges_nothing_when_comfyui_fails(
    tmp_path, fake_comfyui, monkeypatch, failing
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _post(client).json()["id"]
        ref = service.store.get(job_id).backend_ref
        backend = service.backend
        snapshot = backend.queue_snapshot
        reads = []

        def unavailable(*_args) -> None:
            raise BackendUnavailable("fake ComfyUI is down")

        def read(*_args):
            reads.append(None)
            fails_now = (failing == "read_before" and len(reads) == 1) or (
                failing == "read_after" and len(reads) == 2
            )
            if fails_now:
                raise BackendUnavailable("fake ComfyUI is down")
            return snapshot()

        monkeypatch.setattr(backend, "queue_snapshot", read)
        if failing == "dequeue":
            monkeypatch.setattr(backend, "dequeue", unavailable)
        if failing == "outcome_after":
            monkeypatch.setattr(backend, "outcome", unavailable)
        response = client.delete(f"/jobs/{job_id}?only_if_queued=true")

    assert response.status_code == 503
    assert response.json()["code"] == "backend_unavailable"
    assert fake_comfyui.cancels == []
    assert fake_comfyui.history_deletes == []
    # Nothing is interrupted and the record is not purged.
    assert service.store.get(job_id).state == "queued"
    if failing in {"read_before", "dequeue"}:
        assert fake_comfyui.dequeues == []
        assert ref in snapshot().pending
    else:
        # The dequeue went through before the failed read, so the prompt is already out of
        # ComfyUI's queue, and the job's next refresh finds it lost.
        assert fake_comfyui.dequeues == [ref]
        assert snapshot() == QueueSnapshot(frozenset(), frozenset())


def test_only_if_queued_answers_503_when_comfyui_keeps_the_prompt_after_the_dequeue(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _post(client).json()["id"]
        ref = service.store.get(job_id).backend_ref
        fake_comfyui.ignore_dequeue = True
        response = client.delete(f"/jobs/{job_id}?only_if_queued=true")

    assert response.status_code == 503
    assert response.json()["code"] == "backend_unavailable"
    assert fake_comfyui.dequeues == [ref]
    assert fake_comfyui.cancels == []
    assert service.store.get(job_id).state == "queued"
    assert ref in service.backend.queue_snapshot().pending


def test_only_if_queued_settles_a_job_that_left_the_queue_before_the_delete(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _post(client).json()["id"]
        ref = service.store.get(job_id).backend_ref
        fake_comfyui.complete(ref, {})
        assert service.store.get(job_id).state == "queued"
        kept = client.delete(f"/jobs/{job_id}?only_if_queued=true")

    assert kept.status_code == 409
    assert kept.json()["code"] == "job_not_queued"
    assert fake_comfyui.dequeues == []
    assert fake_comfyui.cancels == []
    assert service.store.get(job_id).state == "succeeded"


def test_only_if_queued_marks_a_job_lost_after_a_comfyui_restart_and_keeps_its_cached_image(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _post(client).json()["id"]
        ref = service.store.get(job_id).backend_ref
        fake_comfyui.set_image("first.png", "", "output", b"first image")
        fake_comfyui.complete(
            ref,
            {
                "7": {
                    "images": [
                        {"filename": "first.png", "subfolder": "", "type": "output"},
                        {"filename": "second.png", "subfolder": "", "type": "output"},
                    ]
                }
            },
        )
        # The first image is cached; the second cannot be fetched, so the job stays queued.
        assert client.get(f"/jobs/{job_id}").json()["state"] == "queued"
        assert service.images.get(job_id, 0) == b"first image"
        fake_comfyui.restart()
        kept = client.delete(f"/jobs/{job_id}?only_if_queued=true")

    assert kept.status_code == 409
    assert kept.json()["code"] == "job_not_queued"
    assert fake_comfyui.dequeues == []
    assert service.store.get(job_id).state == "lost"
    assert service.images.get(job_id, 0) == b"first image"


@pytest.mark.parametrize("window", ["before", "after"])
def test_only_if_queued_answers_503_when_a_finished_job_cannot_be_read(
    tmp_path, fake_comfyui, monkeypatch, window
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _post(client).json()["id"]
        ref = service.store.get(job_id).backend_ref
        fake_comfyui.set_image("done.png", "", "output", b"done")
        outputs = {
            "7": {
                "images": [{"filename": "done.png", "subfolder": "", "type": "output"}]
            }
        }
        if window == "before":
            fake_comfyui.complete(ref, outputs)
        else:
            dequeue = service.backend.dequeue

            def finish_first(prompt_ref: str) -> None:
                fake_comfyui.complete(prompt_ref, outputs)
                dequeue(prompt_ref)

            monkeypatch.setattr(service.backend, "dequeue", finish_first)
        # The outcome is read once; reading its image fails.
        fake_comfyui.view_error = True
        response = client.delete(f"/jobs/{job_id}?only_if_queued=true")

    assert response.status_code == 503
    assert response.json()["code"] == "backend_unavailable"
    assert fake_comfyui.cancels == []
    assert service.store.get(job_id).state == "queued"
    assert service.backend.outcome(ref) is not None


@pytest.mark.parametrize("window", ["before", "after"])
def test_only_if_queued_answers_503_when_the_history_read_fails(
    tmp_path, fake_comfyui, monkeypatch, window
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _post(client).json()["id"]
        ref = service.store.get(job_id).backend_ref
        if window == "before":
            fake_comfyui.complete(ref, {})
        outcome = service.backend.outcome
        reads = []

        def read_once(prompt_ref: str):
            # The first history read fails; a second read would succeed.
            reads.append(prompt_ref)
            if len(reads) == 1:
                raise BackendUnavailable("fake ComfyUI is down")
            return outcome(prompt_ref)

        monkeypatch.setattr(service.backend, "outcome", read_once)
        response = client.delete(f"/jobs/{job_id}?only_if_queued=true")

    assert response.status_code == 503
    assert reads == [ref]
    assert service.store.get(job_id).state == "queued"


def test_only_if_queued_still_deletes_when_the_history_cleanup_fails(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _post(client).json()["id"]
        ref = service.store.get(job_id).backend_ref
        fake_comfyui.history_delete_status = 500
        deleted = client.delete(f"/jobs/{job_id}?only_if_queued=true")

    assert deleted.status_code == 204
    assert fake_comfyui.history_deletes == [{"delete": [ref]}]
    assert service.store.get(job_id) is None


def test_only_if_queued_sends_nothing_while_comfyui_is_down(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _post(client).json()["id"]
        ref = service.store.get(job_id).backend_ref
        fake_comfyui.down = True
        response = client.delete(f"/jobs/{job_id}?only_if_queued=true")
        fake_comfyui.down = False

    assert response.status_code == 503
    assert fake_comfyui.dequeues == []
    assert fake_comfyui.cancels == []
    assert service.store.get(job_id).state == "queued"
    assert ref in service.backend.queue_snapshot().pending


def test_only_if_queued_deletes_a_queued_job_not_yet_submitted_without_calling_comfyui(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    now = datetime.now(UTC).isoformat()
    record = JobRecord(
        id="unsubmitted",
        principal="local",
        workflow="txt2img",
        contract_version=1,
        inputs={},
        idempotency_key=None,
        request_hash="test-hash",
        backend_ref=None,
        state="queued",
        outputs=None,
        error=None,
        created_at=now,
        updated_at=now,
    )
    service.store.create(record)

    assert service.delete("local", record.id, only_if_queued=True) is True
    assert service.store.get(record.id) is None
    assert fake_comfyui.dequeues == []
    assert fake_comfyui.cancels == []


def test_only_if_queued_keeps_a_finished_job(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    job_id = _store_output_job(service, [b"image"])
    with TestClient(create_app(service)) as client:
        kept = client.delete(f"/jobs/{job_id}?only_if_queued=true")

    assert kept.status_code == 409
    assert kept.json()["code"] == "job_not_queued"
    assert service.store.get(job_id) is not None
    assert (service.images.root / job_id / "0.png").exists()


def test_only_if_queued_with_only_if_trashed_requires_both_and_deletes_nothing(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    trashed_id = _store_output_job(service, [b"image"])
    with TestClient(create_app(service)) as client:
        queued_id = _post(client).json()["id"]
        assert client.post(f"/jobs/{trashed_id}/trash").status_code == 200
        live = client.delete(
            f"/jobs/{queued_id}?only_if_trashed=true&only_if_queued=true"
        )
        trashed = client.delete(
            f"/jobs/{trashed_id}?only_if_trashed=true&only_if_queued=true"
        )

    assert live.status_code == 409
    assert live.json()["code"] == "job_not_trashed"
    assert trashed.status_code == 409
    assert trashed.json()["code"] == "job_not_queued"
    assert service.store.get(queued_id).state == "queued"
    assert service.store.get(trashed_id) is not None
    assert fake_comfyui.cancels == []


def test_only_if_queued_cancels_a_job_waiting_behind_the_running_one_and_keeps_the_running_one(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        running = _post(client).json()["id"]
        waiting = _post(client).json()["id"]
        running_ref = service.store.get(running).backend_ref
        waiting_ref = service.store.get(waiting).backend_ref
        fake_comfyui.start(running_ref)
        states = [
            client.get(f"/jobs/{job}").json()["state"] for job in (running, waiting)
        ]
        cancelled = client.delete(f"/jobs/{waiting}?only_if_queued=true")
        kept = client.delete(f"/jobs/{running}?only_if_queued=true")

    assert states == ["running", "queued"]
    assert cancelled.status_code == 204
    assert kept.status_code == 409
    assert kept.json()["code"] == "job_not_queued"
    assert fake_comfyui.cancels == []
    # The running job was already recorded as running, so nothing is sent for it.
    assert fake_comfyui.dequeues == [waiting_ref]
    assert service.store.get(waiting) is None
    assert service.store.get(running).state == "running"
    assert service.backend.queue_snapshot() == QueueSnapshot(
        running=frozenset({running_ref}), pending=frozenset()
    )


def test_job_state_is_queued_while_pending_in_comfyui_and_running_once_started(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        first = _post(client).json()["id"]
        second = _post(client).json()["id"]
        first_ref = service.store.get(first).backend_ref
        second_ref = service.store.get(second).backend_ref
        both_pending = [
            client.get(f"/jobs/{job}").json()["state"] for job in (first, second)
        ]
        fake_comfyui.start(first_ref)
        first_started = [
            client.get(f"/jobs/{job}").json()["state"] for job in (first, second)
        ]
        fake_comfyui.complete(first_ref, {})
        fake_comfyui.start(second_ref)
        listed = {job["id"]: job["state"] for job in client.get("/jobs").json()}
        fake_comfyui.fail(second_ref, "sampler failed")
        left_the_queue = client.get(f"/jobs/{second}").json()

    assert both_pending == ["queued", "queued"]
    assert first_started == ["running", "queued"]
    assert listed == {first: "succeeded", second: "running"}
    assert left_the_queue["state"] == "failed"
    assert left_the_queue["error"] == "sampler failed"


def test_a_running_job_listed_as_pending_by_an_older_snapshot_stays_running(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    service = _service(tmp_path, fake_comfyui)
    record, _ = service.create("local", "txt2img", {})
    assert record.backend_ref is not None
    stale = service.backend.queue_snapshot()
    assert stale.pending == {record.backend_ref}
    fake_comfyui.start(record.backend_ref)
    assert service.get("local", record.id).state == "running"

    monkeypatch.setattr(service.backend, "queue_snapshot", lambda: stale)

    assert service.get("local", record.id).state == "running"
    assert service.store.get(record.id).state == "running"


def test_idempotency_key_is_freed_when_job_is_trashed(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        created = _succeed_job(
            client, service, fake_comfyui, idempotency_key="trash-key"
        )
        old_id = created.json()["id"]
        assert client.post(f"/jobs/{old_id}/trash").status_code == 200
        retry = _post(client, headers={"Idempotency-Key": "trash-key"})

    assert retry.status_code == 201
    assert retry.json()["id"] != old_id
    assert service.store.get(old_id).idempotency_key is None


def test_trashed_job_images_and_source_remain_readable_and_reusable(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    image = _png_header(1, 1)
    image_job = _store_output_job(service, [image])
    with TestClient(create_app(service)) as client:
        assert client.post(f"/jobs/{image_job}/trash").status_code == 200
        assert client.get(f"/jobs/{image_job}").status_code == 200
        assert client.get(f"/jobs/{image_job}/images/0").content == image
        image_reference = client.post(
            "/jobs",
            json=_reference_payload({"kind": "image", "job_id": image_job, "index": 0}),
        )

        source_created = client.post(
            "/jobs",
            json=_source_payload(_png_header(1, 1)),
        )
        source_id = source_created.json()["id"]
        source_record = service.store.get(source_id)
        assert source_record is not None
        service.store.update(source_id, state="succeeded")
        assert client.post(f"/jobs/{source_id}/trash").status_code == 200
        source = client.get(f"/jobs/{source_id}/source")
        reused = client.post(
            "/jobs",
            json=_reference_payload({"kind": "source", "job_id": source_id}),
        )

    assert source.status_code == 200
    assert source.content == _png_header(1, 1)
    assert image_reference.status_code == 201
    assert reused.status_code == 201


@pytest.mark.parametrize("state", ["queued", "running"])
def test_delete_open_job_cancels_and_deletes(tmp_path, fake_comfyui, state) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        created = _post(client)
        job_id = created.json()["id"]
        ref = service.store.get(job_id).backend_ref
        service.images.put(job_id, 0, b"remove image")
        service.store.update(job_id, image_count=1)
        album = client.post("/albums", json={"name": "cancelled work"}).json()["id"]
        assert client.put(f"/albums/{album}/items/{job_id}/0").status_code == 204
        if state == "running":
            fake_comfyui.start(ref)
        deleted = client.delete(f"/jobs/{job_id}")
    assert deleted.status_code == 204
    assert fake_comfyui.cancels == [ref]
    assert service.backend.queue_snapshot() == QueueSnapshot(frozenset(), frozenset())
    assert service.backend.outcome(ref) is None
    assert service.store.get(job_id) is None


def test_delete_open_lora_job_cancels_and_deletes_record(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    catalog = _catalog_with_loras()
    fake_comfyui.available_lora_files.add("test-style.safetensors")
    with TestClient(create_app(service, catalog)) as client:
        created = _post(
            client,
            {"prompt": "a fox"},
            preset="example-model",
            workflow="txt2img-example-model",
        )
        job_id = created.json()["id"]
        ref = service.store.get(job_id).backend_ref
        deleted = client.delete(f"/jobs/{job_id}")

    assert deleted.status_code == 204
    assert service.store.get(job_id) is None
    assert service.store.open_jobs() == []
    assert fake_comfyui.cancels == [ref]
    assert service.backend.queue_snapshot() == QueueSnapshot(frozenset(), frozenset())
    assert fake_comfyui.history_deletes == [{"delete": [ref]}]
    assert not (service.images.root / job_id).exists()
    with service.store.albums.connection() as db:
        assert db.execute("SELECT COUNT(*) FROM album_items").fetchone()[0] == 0


@pytest.mark.parametrize("state", ["queued", "running"])
def test_cancel_unavailable_keeps_job_and_images(tmp_path, fake_comfyui, state) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _post(client).json()["id"]
        service.store.update(job_id, state=state)
        service.images.put(job_id, 0, b"keep image")
        fake_comfyui.down = True
        deleted = client.delete(f"/jobs/{job_id}")
        assert deleted.status_code == 503
        assert deleted.json()["detail"] == "backend unavailable; the job was kept"
        assert service.store.get(job_id).state == state
        assert service.images.get(job_id, 0) == b"keep image"
        fake_comfyui.down = False
        assert client.delete(f"/jobs/{job_id}").status_code == 204


@pytest.mark.parametrize("stage", ["cancel", "job_status"])
@pytest.mark.parametrize(
    "detail", ["", "http://private-backend:8188/private-transport-detail"]
)
def test_cancel_unavailable_uses_fixed_detail(
    tmp_path, fake_comfyui, monkeypatch, stage, detail
):
    service = _service(tmp_path, fake_comfyui)

    def unavailable(ref):
        raise BackendUnavailable(detail)

    monkeypatch.setattr(service.backend, stage, unavailable)
    with TestClient(create_app(service)) as client:
        job_id = _post(client).json()["id"]
        deleted = client.delete(f"/jobs/{job_id}")
        assert deleted.status_code == 503
        assert deleted.json()["detail"] == "backend unavailable; the job was kept"
        assert service.store.get(job_id) is not None


@pytest.mark.parametrize("delay", [0, 1, 3])
def test_running_cancel_polls_late_history_before_purge(
    tmp_path, fake_comfyui, monkeypatch, caplog, delay
) -> None:
    service = _service(tmp_path, fake_comfyui)
    record, _ = service.create("local", "txt2img", {})
    ref = record.backend_ref
    fake_comfyui.start(ref)
    fake_comfyui.cancel_history_delay = delay
    sleeps = []
    service.history_sleep = sleeps.append
    statuses = []
    job_status = service.backend.job_status

    def observe_status(ref):
        status = job_status(ref)
        statuses.append(status)
        return status

    monkeypatch.setattr(service.backend, "job_status", observe_status)
    delete_history = service.backend.delete_history

    def clean_history(ref):
        assert statuses[-1] == "cancelled"
        assert ref in fake_comfyui._history
        delete_history(ref)

    monkeypatch.setattr(service.backend, "delete_history", clean_history)
    assert service.delete("local", record.id)
    assert statuses == ["in_progress"] * delay + ["cancelled"]
    assert sleeps == [0.2] * delay
    assert fake_comfyui.history_deletes == [{"delete": [ref]}]
    assert service.backend.outcome(ref) is None
    assert service.store.get(record.id) is None
    assert not caplog.records


def test_dequeued_pending_cancel_does_not_wait_or_warn(tmp_path, fake_comfyui, caplog):
    service = _service(tmp_path, fake_comfyui)
    record, _ = service.create("local", "txt2img", {})
    sleeps = []
    service.history_sleep = sleeps.append
    assert service.delete("local", record.id)
    assert sleeps == []
    assert not caplog.records
    assert fake_comfyui.job_status_requests == [record.backend_ref]
    assert fake_comfyui.history_deletes == [{"delete": [record.backend_ref]}]
    assert service.store.get(record.id) is None


@pytest.mark.parametrize("status", ["completed", "failed", "cancelled"])
def test_cancel_terminal_status_stops_polling(
    tmp_path, fake_comfyui, monkeypatch, caplog, status
):
    service = _service(tmp_path, fake_comfyui)
    record, _ = service.create("local", "txt2img", {})
    sleeps = []
    service.history_sleep = sleeps.append
    statuses = iter(["pending", status])
    calls = []

    def job_status(ref):
        calls.append(ref)
        return next(statuses)

    monkeypatch.setattr(service.backend, "job_status", job_status)
    assert service.delete("local", record.id)
    assert calls == [record.backend_ref, record.backend_ref]
    assert sleeps == [0.2]
    assert fake_comfyui.history_deletes == [{"delete": [record.backend_ref]}]
    assert not caplog.records


@pytest.mark.parametrize("state", ["queued", "running"])
def test_cancel_job_status_unavailable_keeps_job_and_images(
    tmp_path, fake_comfyui, state
):
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _post(client).json()["id"]
        ref = service.store.get(job_id).backend_ref
        if state == "running":
            fake_comfyui.start(ref)
        service.images.put(job_id, 0, b"keep status failure image")
        fake_comfyui.job_status_error = True
        deleted = client.delete(f"/jobs/{job_id}")
        assert deleted.status_code == 503
        assert deleted.json()["detail"] == "backend unavailable; the job was kept"
        assert service.store.get(job_id) is not None
        assert service.images.get(job_id, 0) == b"keep status failure image"
        assert fake_comfyui.job_status_requests == [ref]
        assert fake_comfyui.history_deletes == []
        fake_comfyui.job_status_error = False
        assert client.delete(f"/jobs/{job_id}").status_code == 204


def test_cancel_false_still_deletes_history(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    service = _service(tmp_path, fake_comfyui)
    record, _ = service.create("local", "txt2img", {})
    cancel = service.backend.cancel

    def finish_then_cancel(ref):
        fake_comfyui.complete(ref, {})
        return cancel(ref)

    monkeypatch.setattr(service.backend, "cancel", finish_then_cancel)
    monkeypatch.setattr(
        service.backend,
        "job_status",
        lambda _: pytest.fail("a false cancel must not poll job status"),
    )
    assert service.delete("local", record.id)
    assert fake_comfyui.history_deletes == [{"delete": [record.backend_ref]}]
    assert service.backend.outcome(record.backend_ref) is None


def test_cancel_missing_late_history_is_bounded_and_logged(
    tmp_path, fake_comfyui, caplog
) -> None:
    service = _service(tmp_path, fake_comfyui)
    record, _ = service.create("local", "txt2img", {})
    sleeps = []
    fake_comfyui.start(record.backend_ref)
    fake_comfyui.cancel_history_delay = 100
    assert service.history_poll_attempts == 11
    assert service.history_poll_interval == 0.2
    service.history_poll_attempts = 3
    service.history_sleep = sleeps.append
    assert service.delete("local", record.id)
    assert sleeps == [0.2, 0.2]
    assert "still pending or in_progress after polling bound" in caplog.text
    assert len(fake_comfyui.job_status_requests) == 3
    assert record.backend_ref in caplog.text
    assert fake_comfyui.history_deletes == [{"delete": [record.backend_ref]}]


def test_delete_refresh_lock_is_reentrant(tmp_path, fake_comfyui) -> None:
    from threading import Thread

    service = _service(tmp_path, fake_comfyui)
    record, _ = service.create("local", "txt2img", {})
    results = []
    worker = Thread(
        target=lambda: results.append(service.delete("local", record.id)), daemon=True
    )
    worker.start()
    worker.join(timeout=1)
    assert not worker.is_alive(), "delete deadlocked while get refreshed under its lock"
    assert results == [True]


def test_delete_holds_refresh_lock_through_cancel_and_lets_it_go_before_removing_files(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    from threading import Thread

    service = _service(tmp_path, fake_comfyui)
    record, _ = service.create("local", "txt2img", {})
    checked = []

    def check_locked():
        acquired = service._refresh_lock.acquire(blocking=False)
        checked.append(not acquired)
        if acquired:
            service._refresh_lock.release()

    def probe():
        worker = Thread(target=check_locked)
        worker.start()
        worker.join(timeout=1)
        assert not worker.is_alive()

    cancel = service.backend.cancel
    purge = service.images.delete

    def guarded_cancel(ref):
        probe()
        return cancel(ref)

    def guarded_purge(id):
        probe()
        purge(id)

    monkeypatch.setattr(service.backend, "cancel", guarded_cancel)
    monkeypatch.setattr(service.images, "delete", guarded_purge)
    assert service.delete("local", record.id)
    # Held while it cancels, let go while the files are removed.
    assert checked == [True, False]


@pytest.mark.parametrize("state", ["queued", "running"])
def test_delete_during_submit_cancels_orphan_prompt(
    tmp_path, fake_comfyui, monkeypatch, state
) -> None:
    service = _service(tmp_path, fake_comfyui)
    submit = service.backend.submit

    def in_flight(prompt):
        record = service.store.open_jobs()[0]
        assert record.backend_ref is None
        assert service.delete("local", record.id)
        ref = submit(prompt)
        if state == "running":
            fake_comfyui.start(ref)
            fake_comfyui.cancel_history_delay = 2
        return ref

    monkeypatch.setattr(service.backend, "submit", in_flight)
    record, _ = service.create("local", "txt2img", {})
    assert service.store.get(record.id) is None
    assert fake_comfyui.cancels == ["cf-1"]
    assert service.backend.queue_snapshot() == QueueSnapshot(frozenset(), frozenset())
    assert fake_comfyui.history_deletes == [{"delete": ["cf-1"]}]
    assert service.backend.outcome("cf-1") is None


def test_delete_during_lora_submit_cleans_record_and_prompt(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    service = _service(tmp_path, fake_comfyui)
    fake_comfyui.available_lora_files.add("test-style.safetensors")
    submit = service.backend.submit

    def in_flight(prompt):
        record = service.store.open_jobs()[0]
        assert record.inputs["loras"][0]["name"] == "test-style.safetensors"
        assert any(node.get("class_type") == "LoraLoader" for node in prompt.values())
        assert service.delete("local", record.id)
        return submit(prompt)

    monkeypatch.setattr(service.backend, "submit", in_flight)
    record, _ = service.create(
        "local",
        "txt2img-example-model",
        {"prompt": "a fox"},
        preset="example-model",
        loras=[_test_lora()],
    )

    assert service.store.get(record.id) is None
    assert service.store.open_jobs() == []
    assert fake_comfyui.cancels == ["cf-1"]
    assert service.backend.queue_snapshot() == QueueSnapshot(frozenset(), frozenset())
    assert fake_comfyui.history_deletes == [{"delete": ["cf-1"]}]


def test_create_deleted_mid_submit_returns_stale_201_then_404(
    tmp_path, fake_comfyui, monkeypatch
):
    service = _service(tmp_path, fake_comfyui)
    submit = service.backend.submit

    def in_flight(prompt):
        record = service.store.open_jobs()[0]
        assert service.delete("local", record.id)
        return submit(prompt)

    monkeypatch.setattr(service.backend, "submit", in_flight)
    with TestClient(create_app(service)) as client:
        created = _post(client)
        assert created.status_code == 201
        assert created.json()["state"] == "queued"
        assert client.get(f"/jobs/{created.json()['id']}").status_code == 404
    assert service.store.open_jobs() == []
    assert fake_comfyui.cancels == ["cf-1"]
    assert service.backend.queue_snapshot() == QueueSnapshot(frozenset(), frozenset())


def test_create_orphan_cancel_unavailable_propagates(
    tmp_path, fake_comfyui, monkeypatch
):
    service = _service(tmp_path, fake_comfyui)
    submit = service.backend.submit

    def in_flight(prompt):
        record = service.store.open_jobs()[0]
        assert service.delete("local", record.id)
        ref = submit(prompt)
        fake_comfyui.down = True
        return ref

    monkeypatch.setattr(service.backend, "submit", in_flight)
    with pytest.raises(BackendUnavailable, match="fake ComfyUI is down"):
        service.create("local", "txt2img", {})
    assert service.store.open_jobs() == []
    fake_comfyui.down = False
    assert service.backend.queue_snapshot() == QueueSnapshot(
        running=frozenset(), pending=frozenset({"cf-1"})
    )


def test_delete_unknown_or_other_principals_job_is_not_found(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    app = create_app(service)
    identity = {"name": "alice"}
    app.dependency_overrides[require_principal] = lambda: Principal(
        name=identity["name"]
    )
    with TestClient(app) as setup_client:
        created = _post(setup_client)
    job_id = created.json()["id"]
    service.images.put(job_id, 0, b"private image")
    service.store.update(job_id, state="succeeded", image_count=1)

    with TestClient(app) as client:
        unknown = client.delete("/jobs/unknown-job")
        identity["name"] = "bob"
        other_principal = client.delete(f"/jobs/{job_id}")

    assert unknown.status_code == other_principal.status_code == 404
    assert service.store.get(job_id) is not None
    assert service.images.get(job_id, 0) == b"private image"


def test_idempotency_key_is_free_after_delete(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    inputs = {"prompt": "same request"}
    with TestClient(create_app(service)) as client:
        created = _succeed_job(
            client,
            service,
            fake_comfyui,
            inputs=inputs,
            idempotency_key="reuse-after-delete",
        )
        old_id = created.json()["id"]
        deleted = client.delete(f"/jobs/{old_id}")
        recreated = _post(
            client, inputs, headers={"Idempotency-Key": "reuse-after-delete"}
        )

    assert deleted.status_code == 204
    assert recreated.status_code == 201
    assert recreated.json()["id"] != old_id
    assert len(fake_comfyui.prompts) == 2
    assert service.store.get(old_id) is None


def test_failed_record_delete_keeps_the_record_and_its_images(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    service = _service(tmp_path, fake_comfyui)
    original_delete = service.store.delete
    with TestClient(create_app(service), raise_server_exceptions=False) as client:
        created = _succeed_job(client, service, fake_comfyui)
        job_id = created.json()["id"]

        def fail(target_job_id: str) -> bool:
            raise sqlite3.OperationalError("job storage is unavailable")

        monkeypatch.setattr(service.store, "delete", fail)
        failed_delete = client.delete(f"/jobs/{job_id}")
        record_after_failure = service.store.get(job_id)
        visible_after_failure = client.get(f"/jobs/{job_id}")
        image_after_failure = client.get(f"/jobs/{job_id}/images/0")

        monkeypatch.setattr(service.store, "delete", original_delete)
        retry = client.delete(f"/jobs/{job_id}")

    assert failed_delete.status_code == 500
    assert failed_delete.json() == {
        "detail": "Internal Server Error",
        "code": "internal_error",
    }
    assert "storage" not in failed_delete.text
    # The record goes before the files, so a failed record delete keeps the whole job.
    assert record_after_failure is not None
    assert visible_after_failure.status_code == 200
    assert visible_after_failure.json()["state"] == "succeeded"
    assert image_after_failure.status_code == 200
    assert retry.status_code == 204
    assert service.store.get(job_id) is None
    assert not (service.images.root / job_id).exists()


def test_delete_retry_succeeds_when_some_images_are_already_gone(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        created = _post(client)
        job_id = created.json()["id"]
        service.store.update(job_id, state="succeeded", image_count=2)
        service.images.put(job_id, 0, b"already removed")
        service.images.put(job_id, 1, b"still present")
        (service.images.root / job_id / "0.png").unlink()

        deleted = client.delete(f"/jobs/{job_id}")

    assert deleted.status_code == 204
    assert service.store.get(job_id) is None
    assert not (service.images.root / job_id).exists()


def test_auth_dependency_can_reject_requests(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    app = create_app(service)
    with TestClient(app) as setup_client:
        setup_response = _post(setup_client)
    job_id = setup_response.json()["id"]
    service.images.put(job_id, 0, b"stored image")
    service.store.update(job_id, image_count=1)

    def reject() -> Principal:
        raise HTTPException(status_code=401, detail="unauthorized")

    app.dependency_overrides[require_principal] = reject
    with TestClient(app) as client:
        created = client.post("/jobs", json={"workflow": "txt2img", "inputs": {}})
        by_id = client.get("/jobs/some-job")
        image = client.get(f"/jobs/{job_id}/images/0")
        listed = client.get("/jobs")
        health = client.get("/health")

    assert [
        created.status_code,
        by_id.status_code,
        image.status_code,
        listed.status_code,
    ] == [401] * 4
    assert health.status_code == 200


def test_auth_dependency_rejects_delete(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    app = create_app(service)
    with TestClient(app) as setup_client:
        created = _post(setup_client)
    job_id = created.json()["id"]

    def reject() -> Principal:
        raise HTTPException(status_code=401, detail="unauthorized")

    app.dependency_overrides[require_principal] = reject
    with TestClient(app) as client:
        deleted = client.delete(f"/jobs/{job_id}")

    assert deleted.status_code == 401


def test_v1_admits_requests_without_credentials(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    app = create_app(service)
    assert app.dependency_overrides == {}

    with TestClient(app) as client:
        created = _post(client)
        assert 200 <= created.status_code < 300
        job_id = created.json()["id"]
        backend_ref = service.store.get(job_id).backend_ref
        assert backend_ref is not None
        fake_comfyui.set_image("public.png", "renders", "output", b"public image")
        fake_comfyui.complete(
            backend_ref,
            {
                "7": {
                    "images": [
                        {
                            "filename": "public.png",
                            "subfolder": "renders",
                            "type": "output",
                        }
                    ]
                }
            },
        )
        by_id = client.get(f"/jobs/{job_id}")
        listed = client.get("/jobs")
        image = client.get(f"/jobs/{job_id}/images/0")

    assert created.status_code == 201
    assert 200 <= by_id.status_code < 300
    assert 200 <= listed.status_code < 300
    assert 200 <= image.status_code < 300


def test_job_state_follows_comfyui_queue_and_history(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        created = _post(client)
        job_id = created.json()["id"]
        backend_ref = service.store.get(job_id).backend_ref
        assert backend_ref is not None
        fake_comfyui.start(backend_ref)
        running = client.get(f"/jobs/{job_id}")
        fake_comfyui.set_image("done.png", "", "output", b"done image")
        fake_comfyui.complete(backend_ref, {"images": [{"filename": "done.png"}]})
        succeeded = client.get(f"/jobs/{job_id}")

    assert created.json()["state"] == "queued"
    assert running.json()["state"] == "running"
    assert succeeded.json()["state"] == "succeeded"
    assert succeeded.json()["images"] == [
        {
            "index": 0,
            "url": f"/jobs/{job_id}/images/0",
            "thumbnail_url": f"/jobs/{job_id}/images/0/thumbnail",
            "width": None,
            "height": None,
            "favorite": False,
        }
    ]


def test_failed_comfyui_job_is_recorded_as_failed(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        created = _post(client)
        job_id = created.json()["id"]
        backend_ref = service.store.get(job_id).backend_ref
        assert backend_ref is not None
        fake_comfyui.fail(backend_ref, "node execution failed")
        failed = client.get(f"/jobs/{job_id}")

    assert failed.json()["state"] == "failed"
    assert failed.json()["error"] == "node execution failed"


def test_submit_error_marks_job_failed(tmp_path, fake_comfyui) -> None:
    fake_comfyui.reject_next("Prompt outputs failed validation")
    with TestClient(create_app(_service(tmp_path, fake_comfyui))) as client:
        created = _post(client, {"prompt": "bad"}, headers={"Idempotency-Key": "bad"})
        replay = _post(client, {"prompt": "bad"}, headers={"Idempotency-Key": "bad"})
        fake_comfyui.down = True
        unavailable = _post(client, {"prompt": "offline"})
        fake_comfyui.down = False

    assert created.status_code == 201
    assert created.json()["state"] == "failed"
    assert created.json()["error"] == (
        "Prompt outputs failed validation: node 1 (CheckpointLoaderSimple): "
        "ckpt_name: 'missing.safetensors' not in ['example-model.safetensors']"
    )
    assert replay.status_code == 200
    assert replay.json()["id"] == created.json()["id"]
    assert replay.json()["state"] == "failed"
    assert unavailable.status_code == 201
    assert unavailable.json()["state"] == "failed"
    assert unavailable.json()["error"].startswith("backend unavailable")
    assert len(fake_comfyui.prompts) == 1

    invalid_url_service = JobService(
        load_registry(),
        SqliteJobStore(tmp_path / "invalid-url.sqlite"),
        ComfyUIBackend("http://[::1", fake_comfyui.client()),
        ImageStore(tmp_path / "invalid-url-images"),
    )
    with TestClient(create_app(invalid_url_service)) as client:
        invalid_url = _post(client, {"prompt": "bad url"})
        listed = client.get("/jobs")

    assert invalid_url.status_code == 201
    assert invalid_url.json()["state"] == "failed"
    assert invalid_url.json()["error"].startswith("backend unavailable")
    assert listed.status_code == 200
    assert listed.json()[0]["state"] == "failed"


def test_default_app_keeps_jobs_across_restart(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("WAIFU_API_DB_PATH", str(tmp_path / "default.sqlite"))
    monkeypatch.setenv("COMFYUI_URL", "http://127.0.0.1:9")

    unstarted_response = TestClient(create_app()).post(
        "/jobs", json={"workflow": "txt2img", "inputs": {}}
    )
    assert unstarted_response.status_code == 503

    app = create_app()
    with TestClient(app) as client:
        created = _post(client)
        default_service = app.state.job_service

    assert created.status_code == 201
    assert default_service.store.path == (tmp_path / "default.sqlite").resolve()
    assert created.json()["state"] == "failed"
    assert created.json()["error"].startswith("backend unavailable")
    assert default_service.backend.client.is_closed

    restarted_app = create_app()
    with TestClient(restarted_app) as client:
        persisted = client.get(f"/jobs/{created.json()['id']}")

    assert persisted.status_code == 200
    assert persisted.json()["id"] == created.json()["id"]
    assert persisted.json()["state"] == "failed"
    assert restarted_app.state.job_service.backend.client.is_closed


def test_job_service_works_with_any_backend_implementation(tmp_path) -> None:
    class InProcessBackend:
        submitted: list[dict]
        ready: bool
        reject_next: str | None

        def __init__(self) -> None:
            self.submitted = []
            self.ready = False
            self.reject_next = None

        def upload_image(self, name: str, data: bytes) -> str:
            return f"{name} [temp]"

        def submit(self, prompt: dict) -> str:
            if self.reject_next is not None:
                message = self.reject_next
                self.reject_next = None
                raise BackendRejected(message)
            self.submitted.append(prompt)
            return "local-ref"

        def delete_history(self, ref: str) -> None:
            pass

        def dequeue(self, ref: str) -> None:
            # It reports no queue, so there is never a pending prompt to remove.
            pass

        def queue_snapshot(self) -> QueueSnapshot:
            return QueueSnapshot(frozenset(), frozenset())

        def outcome(self, ref: str) -> Outcome | None:
            if self.ready and ref == "local-ref":
                return Outcome(status="succeeded", outputs={"ok": True}, error=None)
            return None

    backend = InProcessBackend()
    service = JobService(
        load_registry(),
        SqliteJobStore(tmp_path / "api.sqlite"),
        backend,
        ImageStore(tmp_path / "images"),
        history_sleep=lambda _: None,
    )
    created, is_new = service.create("alice", "txt2img", {"prompt": "hello"})
    backend.ready = True
    refreshed = service.refresh(created)

    assert is_new is True
    assert created.backend_ref == "local-ref"
    assert backend.submitted
    assert refreshed.state == "succeeded"
    assert refreshed.outputs == {"ok": True}

    backend.reject_next = "backend rejected second job"
    rejected, _ = service.create("alice", "txt2img", {"prompt": "reject"})
    assert rejected.state == "failed"
    assert rejected.error == "backend rejected second job"


@pytest.mark.parametrize("ties", [False, True])
def test_jobs_cursor_pages_cover_jobs_without_overlap(tmp_path, fake_comfyui, ties):
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        ids = [_post(client).json()["id"] for _ in range(4)]
        for index, job_id in enumerate(ids):
            service.store.update(
                job_id, created_at=f"2026-01-0{1 if ties else index + 1}"
            )
        fake_comfyui.start(service.store.get(ids[0]).backend_ref)
        first = client.get("/jobs", params={"limit": 2}).json()
        second = client.get(
            "/jobs", params={"limit": 2, "before": first[-1]["id"]}
        ).json()
        assert [job["id"] for job in first + second] == ids[::-1]
        assert [job["state"] for job in first + second] == [
            "queued",
            "queued",
            "queued",
            "running",
        ]
        assert client.get("/jobs", params={"before": second[-1]["id"]}).json() == []
        assert [job["id"] for job in client.get("/jobs").json()] == ids[::-1]
        fake_comfyui.restart()
        assert all(
            job["state"] == "lost"
            for job in client.get(
                "/jobs", params={"limit": 2, "before": first[-1]["id"]}
            ).json()
        )


@pytest.mark.parametrize("limit", [0, -1, 101, "1.5", "bad"])
def test_jobs_limit_bounds(tmp_path, fake_comfyui, limit):
    with TestClient(create_app(_service(tmp_path, fake_comfyui))) as client:
        assert client.get("/jobs", params={"limit": limit}).status_code == 422


def test_jobs_default_limit_and_valid_bounds(tmp_path, fake_comfyui):
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        original = _post(client).json()["id"]
        record = service.store.get(original)
        for index in range(100):
            service.store.create(replace(record, id=f"extra-{index}"))
        assert len(client.get("/jobs").json()) == 100
        assert len(client.get("/jobs?limit=100").json()) == 100
        assert len(client.get("/jobs?limit=1").json()) == 1


def test_jobs_active_pages_only_queued_and_running_jobs(tmp_path, fake_comfyui):
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        ids = [_post(client).json()["id"] for _ in range(6)]
        for index, job_id in enumerate(ids):
            service.store.update(job_id, created_at=f"2026-01-0{index + 1}")
        # Settled jobs between the active ones fill no page and end none early.
        for job_id in (ids[1], ids[3]):
            service.store.update(job_id, state="succeeded")
        fake_comfyui.start(service.store.get(ids[0]).backend_ref)
        # Finished in ComfyUI but still queued in the store: refreshed on the way out.
        fake_comfyui.complete(service.store.get(ids[5]).backend_ref, {})

        first = client.get("/jobs", params={"active": True, "limit": 2}).json()
        assert [(job["id"], job["state"]) for job in first] == [
            (ids[5], "succeeded"),
            (ids[4], "queued"),
        ]
        # The cursor need not be active any more to continue the list.
        service.store.update(ids[4], state="succeeded")
        second = client.get(
            "/jobs", params={"active": True, "limit": 2, "before": ids[4]}
        ).json()
        assert [(job["id"], job["state"]) for job in second] == [
            (ids[2], "queued"),
            (ids[0], "running"),
        ]
        assert (
            client.get(
                "/jobs", params={"active": True, "limit": 2, "before": ids[0]}
            ).json()
            == []
        )
        assert [job["id"] for job in client.get("/jobs").json()] == ids[::-1]


def test_jobs_active_reaches_past_the_newest_hundred_jobs(tmp_path, fake_comfyui):
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        queued = _post(client).json()["id"]
        record = service.store.get(queued)
        service.store.update(queued, created_at="2026-01-01")
        for index in range(100):
            service.store.create(
                replace(
                    record,
                    id=f"done-{index}",
                    state="succeeded",
                    backend_ref=None,
                    idempotency_key=None,
                )
            )
        assert queued not in [job["id"] for job in client.get("/jobs").json()]
        assert [job["id"] for job in client.get("/jobs?active=true").json()] == [queued]


def test_jobs_unknown_or_foreign_cursor_is_not_found(tmp_path, fake_comfyui):
    service = _service(tmp_path, fake_comfyui)
    app = create_app(service)
    with TestClient(app) as client:
        job_id = _post(client).json()["id"]
        assert client.get("/jobs?before=missing").status_code == 404
        app.dependency_overrides[require_principal] = lambda: Principal(name="other")
        assert client.get("/jobs", params={"before": job_id}).status_code == 404


def test_only_if_queued_reads_the_outcome_of_a_job_finished_in_the_window_once(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        job_id = _post(client).json()["id"]
        ref = service.store.get(job_id).backend_ref
        dequeue = service.backend.dequeue
        outcome = service.backend.outcome
        reads = []

        def finish_first(prompt_ref: str) -> None:
            fake_comfyui.complete(prompt_ref, {})
            dequeue(prompt_ref)

        def read_once(prompt_ref: str):
            # A second history read would fail; the outcome already read is used instead.
            reads.append(prompt_ref)
            if len(reads) > 1:
                raise BackendUnavailable("fake ComfyUI is down")
            return outcome(prompt_ref)

        monkeypatch.setattr(service.backend, "dequeue", finish_first)
        monkeypatch.setattr(service.backend, "outcome", read_once)
        kept = client.delete(f"/jobs/{job_id}?only_if_queued=true")

    assert kept.status_code == 409
    assert reads == [ref]
    assert service.store.get(job_id).state == "succeeded"
