from __future__ import annotations

from collections.abc import Sequence
from copy import deepcopy
from math import isfinite

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from waifu_api.workflows import LoraChain


class LoraSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, strict=True)
    strength_model: float = Field(default=1.0, allow_inf_nan=True, strict=True)
    strength_clip: float = Field(default=1.0, allow_inf_nan=True, strict=True)

    @field_validator("name")
    @classmethod
    def name_is_safetensors_filename(cls, value: str) -> str:
        if value.startswith("."):
            raise ValueError("name must not start with a dot")
        if "/" in value or "\\" in value:
            raise ValueError("name must not contain a path separator")
        if "\0" in value:
            raise ValueError("name must not contain NUL")
        if not value.endswith(".safetensors"):
            raise ValueError("name must be a .safetensors filename")
        return value

    @field_validator("strength_model", "strength_clip", mode="before")
    @classmethod
    def strengths_reject_bools(cls, value: object) -> object:
        if isinstance(value, bool):
            # Pydantic wraps ValueError as a field failure; TypeError escapes validation.
            raise ValueError("strengths must be numbers, not booleans")  # noqa: TRY004
        return value

    @field_validator("strength_model", "strength_clip")
    @classmethod
    def strengths_are_finite_and_bounded(cls, value: float) -> float:
        if not isfinite(value):
            raise ValueError("strengths must be finite")
        if value < 0.0 or value > 2.0:
            raise ValueError("strengths must be between 0.0 and 2.0")
        return value

    @model_validator(mode="after")
    def at_least_one_strength_is_positive(self) -> LoraSpec:
        if self.strength_model <= 0 and self.strength_clip <= 0:
            raise ValueError("at least one LoRA strength must be above zero")
        return self


def apply_lora_chain(api: dict, chain: LoraChain, loras: Sequence[LoraSpec]) -> dict:
    """Return a copied ComfyUI prompt with the requested LoRA chain applied."""
    result = deepcopy(api)
    if not loras:
        return result

    numeric_ids = [
        int(node_id)
        for node_id in result
        if isinstance(node_id, str) and node_id.isdecimal()
    ]
    next_id = max(numeric_ids, default=0) + 1
    previous_model = list(chain.model_source)
    previous_clip = list(chain.clip_source)

    for lora in loras:
        node_id = str(next_id)
        next_id += 1
        result[node_id] = {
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

    for target in chain.model_targets:
        result[target.node]["inputs"][target.field] = previous_model.copy()
    for target in chain.clip_targets:
        result[target.node]["inputs"][target.field] = previous_clip.copy()

    return result
