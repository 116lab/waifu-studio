from __future__ import annotations

import copy

import pytest
from waifu_api.regions import apply_side_by_side


def _graph() -> dict:
    return {
        "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "m"}},
        "2": {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": "scene", "clip": ["8", 0]},
        },
        "3": {"class_type": "CLIPTextEncode", "inputs": {"text": "", "clip": ["8", 0]}},
        "5": {
            "class_type": "KSampler",
            "inputs": {"positive": ["2", 0], "negative": ["3", 0], "model": ["1", 0]},
        },
        "8": {"class_type": "CLIPSetLastLayer", "inputs": {"clip": ["1", 1]}},
    }


def test_adds_one_area_per_part_and_rewires_every_reader_of_the_prompt() -> None:
    graph = _graph()
    original = copy.deepcopy(graph)

    result = apply_side_by_side(graph, "2", ["left tags", "right tags"])

    assert graph == original
    new = {key: node for key, node in result.items() if key not in original}
    encoders = [n for n in new.values() if n["class_type"] == "CLIPTextEncode"]
    assert [n["inputs"]["text"] for n in encoders] == ["left tags", "right tags"]
    assert all(n["inputs"]["clip"] == ["8", 0] for n in encoders)
    areas = [
        n["inputs"]
        for n in new.values()
        if n["class_type"] == "ConditioningSetAreaPercentage"
    ]
    assert [(a["x"], a["width"], a["y"], a["height"]) for a in areas] == [
        (0.0, 0.55, 0.0, 1.0),
        (0.45, 0.55, 0.0, 1.0),
    ]
    combine_ids = [
        k for k, n in new.items() if n["class_type"] == "ConditioningCombine"
    ]
    assert len(combine_ids) == 2
    whole = result["5"]["inputs"]["positive"]
    assert whole[1] == 0 and whole[0] in combine_ids
    assert result[whole[0]]["inputs"]["conditioning_1"] == ["2", 0]
    assert result["2"]["inputs"]["text"] == "scene"
    assert result["5"]["inputs"]["negative"] == ["3", 0]


def test_new_nodes_follow_the_highest_numeric_id_and_reuse_the_prompt_clip() -> None:
    graph = _graph()
    graph["2"]["inputs"]["clip"] = ["40", 1]
    graph["40"] = {"class_type": "LoraLoader", "inputs": {}}

    result = apply_side_by_side(graph, "2", ["a", "b"])

    assert sorted(int(key) for key in result if key not in graph) == list(range(41, 47))
    assert result["41"]["inputs"]["clip"] == ["40", 1]


@pytest.mark.parametrize(
    ("mutate", "message"),
    [
        (lambda g: g.pop("2"), "CLIPTextEncode"),
        (lambda g: g["2"].update(class_type="Other"), "CLIPTextEncode"),
        (lambda g: g["2"]["inputs"].update(clip="not a link"), "connected clip"),
        (lambda g: g["5"]["inputs"].update(positive=["3", 0]), "nothing reads"),
    ],
)
def test_rejects_a_prompt_node_it_cannot_wire(mutate, message) -> None:
    graph = _graph()
    mutate(graph)
    with pytest.raises(ValueError, match=message):
        apply_side_by_side(graph, "2", ["a", "b"])


def test_requires_exactly_two_parts() -> None:
    with pytest.raises(ValueError, match="exactly 2"):
        apply_side_by_side(_graph(), "2", ["only one"])
