from __future__ import annotations

import json
import shutil
from pathlib import Path

import yaml

MODEL_FILENAME = "example-model.safetensors"
PRESET_NAME = "example-model"
TXT2IMG_WORKFLOW = "txt2img-example-model"
IMG2IMG_WORKFLOW = "img2img-example-model"


def _txt2img_api() -> dict[str, object]:
    return {
        "1": {
            "class_type": "CheckpointLoaderSimple",
            "inputs": {"ckpt_name": MODEL_FILENAME},
        },
        "2": {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": "", "clip": ["8", 0]},
        },
        "3": {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": "", "clip": ["8", 0]},
        },
        "4": {
            "class_type": "EmptyLatentImage",
            "inputs": {"width": 1024, "height": 1024, "batch_size": 1},
        },
        "5": {
            "class_type": "KSampler",
            "inputs": {
                "seed": 1,
                "steps": 25,
                "cfg": 7.0,
                "sampler_name": "euler_ancestral",
                "scheduler": "normal",
                "denoise": 1.0,
                "model": ["1", 0],
                "positive": ["2", 0],
                "negative": ["3", 0],
                "latent_image": ["4", 0],
            },
        },
        "6": {
            "class_type": "VAEDecode",
            "inputs": {"samples": ["5", 0], "vae": ["1", 2]},
        },
        "7": {"class_type": "PreviewImage", "inputs": {"images": ["6", 0]}},
        "8": {
            "class_type": "CLIPSetLastLayer",
            "inputs": {"stop_at_clip_layer": -2, "clip": ["1", 1]},
        },
    }


def _txt2img_contract() -> dict[str, object]:
    return {
        "version": 2,
        "inputs": {
            "prompt": {"node": "2", "field": "text", "type": "string", "default": ""},
            "negative_prompt": {
                "node": "3",
                "field": "text",
                "type": "string",
                "default": "",
            },
            "seed": {
                "node": "5",
                "field": "seed",
                "type": "integer",
                "default": 1,
                "min": 0,
            },
            "steps": {
                "node": "5",
                "field": "steps",
                "type": "integer",
                "default": 25,
                "min": 1,
                "max": 100,
            },
            "cfg": {
                "node": "5",
                "field": "cfg",
                "type": "number",
                "default": 7.0,
                "min": 1.0,
                "max": 30.0,
            },
            "width": {
                "node": "4",
                "field": "width",
                "type": "integer",
                "default": 1024,
                "min": 64,
                "max": 2048,
            },
            "height": {
                "node": "4",
                "field": "height",
                "type": "integer",
                "default": 1024,
                "min": 64,
                "max": 2048,
            },
        },
        "lora_chain": {
            "model_source": ["1", 0],
            "clip_source": ["1", 1],
            "model_targets": [{"node": "5", "field": "model"}],
            "clip_targets": [{"node": "8", "field": "clip"}],
        },
    }


def _img2img_api() -> dict[str, object]:
    api = _txt2img_api()
    api["4"] = {
        "class_type": "VAEEncode",
        "inputs": {"pixels": ["10", 0], "vae": ["1", 2]},
    }
    api["5"]["inputs"]["denoise"] = 0.6  # type: ignore[index]
    api["9"] = {"class_type": "LoadImage", "inputs": {"image": ""}}
    api["10"] = {
        "class_type": "ImageScaleToTotalPixels",
        "inputs": {
            "image": ["9", 0],
            "upscale_method": "lanczos",
            "megapixels": 1.0,
            "resolution_steps": 8,
        },
    }
    return api


def _img2img_contract() -> dict[str, object]:
    contract = _txt2img_contract()
    contract["inputs"].pop("width")  # type: ignore[union-attr]
    contract["inputs"].pop("height")  # type: ignore[union-attr]
    contract["inputs"]["denoise"] = {  # type: ignore[index]
        "node": "5",
        "field": "denoise",
        "type": "number",
        "default": 0.6,
        "min": 0.05,
        "max": 1.0,
    }
    contract["inputs"]["source_image"] = {  # type: ignore[index]
        "node": "9",
        "field": "image",
        "type": "image",
        "default": None,
    }
    return contract


def write_synthetic_workflows(root: Path) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    definitions = {
        TXT2IMG_WORKFLOW: (_txt2img_api(), _txt2img_contract()),
        IMG2IMG_WORKFLOW: (_img2img_api(), _img2img_contract()),
    }
    for name, (api, contract) in definitions.items():
        (root / f"{name}.api.json").write_text(json.dumps(api))
        (root / f"{name}.contract.yaml").write_text(
            yaml.safe_dump(contract, sort_keys=False)
        )
    return root


def write_synthetic_lock(path: Path) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        yaml.safe_dump(
            {
                "models": [
                    {
                        "filename": MODEL_FILENAME,
                        "kind": "checkpoint",
                        "size": 4,
                        "sha256": None,
                        "source_url": "https://models.example.test/card",
                        "download_url": "https://models.example.test/model.safetensors",
                        "license": "Synthetic test license",
                        "min_vram": 1,
                        "tested_on": ["synthetic fixture"],
                        "required_by": [TXT2IMG_WORKFLOW, IMG2IMG_WORKFLOW],
                    }
                ]
            },
            sort_keys=False,
        )
    )
    return path


def write_synthetic_presets(root: Path) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    (root / "deploy.yaml").write_text(
        f"enabled: [{PRESET_NAME}]\ndefault: {PRESET_NAME}\n"
    )
    (root / f"{PRESET_NAME}.preset.yaml").write_text(
        yaml.safe_dump(
            {
                "workflow": TXT2IMG_WORKFLOW,
                "img2img_workflow": IMG2IMG_WORKFLOW,
                "style_tags": [],
                "negative_tags": [],
                "params": {"steps": 25, "cfg": 7.0, "width": 1024, "height": 1024},
            },
            sort_keys=False,
        )
    )
    return root


def write_synthetic_repository(root: Path) -> tuple[Path, Path, Path]:
    workflows = write_synthetic_workflows(root / "workflows")
    for source_name, alias in (
        (TXT2IMG_WORKFLOW, "txt2img"),
        (IMG2IMG_WORKFLOW, "img2img"),
    ):
        shutil.copyfile(
            workflows / f"{source_name}.api.json",
            workflows / f"{alias}.api.json",
        )
        shutil.copyfile(
            workflows / f"{source_name}.contract.yaml",
            workflows / f"{alias}.contract.yaml",
        )
    presets = write_synthetic_presets(root / "presets")
    lock = write_synthetic_lock(root / "models.lock.yaml")
    lock_data = yaml.safe_load(lock.read_text())
    lock_data["models"][0]["required_by"].extend(["txt2img", "img2img"])
    lock.write_text(yaml.safe_dump(lock_data, sort_keys=False))
    return workflows, presets, lock
