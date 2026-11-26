from __future__ import annotations

from collections.abc import Sequence
from copy import deepcopy
from typing import Any

SIDE_BY_SIDE_PARTS = 2
# Each half covers 55 % of the width, so the two areas overlap by 10 % in the middle.
SIDE_BY_SIDE_WIDTH = 0.55
SIDE_BY_SIDE_OFFSETS = (0.0, 0.45)


def _is_link(value: object) -> bool:
    return (
        isinstance(value, list)
        and len(value) == 2
        and isinstance(value[0], str)
        and isinstance(value[1], int)
    )


def apply_side_by_side(api: dict, prompt_node: str, parts: Sequence[str]) -> dict:
    """Return a copied ComfyUI prompt whose positive conditioning also carries one
    left and one right area, each encoded from its own text.

    The original prompt node keeps its text and still covers the whole image; every
    input that read its output now reads the combined conditioning instead.
    """
    if len(parts) != SIDE_BY_SIDE_PARTS:
        raise ValueError(f"side by side needs exactly {SIDE_BY_SIDE_PARTS} parts")
    result = deepcopy(api)
    source = result.get(prompt_node)
    if (
        source is None
        or source.get("class_type") != "CLIPTextEncode"
        or not _is_link(source.get("inputs", {}).get("clip"))
    ):
        raise ValueError(
            "the prompt node must be a CLIPTextEncode with a connected clip input"
        )

    consumers: list[tuple[str, str]] = [
        (node_id, field)
        for node_id, node in result.items()
        for field, value in node.get("inputs", {}).items()
        if value == [prompt_node, 0]
    ]
    if not consumers:
        raise ValueError("nothing reads the prompt node's conditioning")

    numeric_ids = [
        int(node_id)
        for node_id in result
        if isinstance(node_id, str) and node_id.isdecimal()
    ]
    next_id = max(numeric_ids, default=0) + 1

    def add(class_type: str, inputs: dict[str, Any]) -> str:
        nonlocal next_id
        node_id = str(next_id)
        next_id += 1
        result[node_id] = {"class_type": class_type, "inputs": inputs}
        return node_id

    clip = source["inputs"]["clip"]
    areas = []
    for text, x in zip(parts, SIDE_BY_SIDE_OFFSETS, strict=True):
        encoded = add("CLIPTextEncode", {"text": text, "clip": list(clip)})
        areas.append(
            add(
                "ConditioningSetAreaPercentage",
                {
                    "conditioning": [encoded, 0],
                    "width": SIDE_BY_SIDE_WIDTH,
                    "height": 1.0,
                    "x": x,
                    "y": 0.0,
                    "strength": 1.0,
                },
            )
        )
    pair = add(
        "ConditioningCombine",
        {"conditioning_1": [areas[0], 0], "conditioning_2": [areas[1], 0]},
    )
    whole = add(
        "ConditioningCombine",
        {"conditioning_1": [prompt_node, 0], "conditioning_2": [pair, 0]},
    )
    for node_id, field in consumers:
        result[node_id]["inputs"][field] = [whole, 0]
    return result
