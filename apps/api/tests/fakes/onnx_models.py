"""Tiny ONNX models written in the protobuf wire format, with no ONNX authoring package.

`tagger_model` builds a graph over an NHWC image: the mean over its height, reshaped to one
row of `width * 3` values, scaled by 1/64 and passed through a sigmoid. Its input and output
have the names a WD14 tagger uses, so the real session adapter runs it end to end.
"""

from __future__ import annotations

import struct

FLOAT = 1
INT64 = 7
FLOAT16 = 10
INPUT_NAME = "input_1"
OUTPUT_NAME = "predictions_sigmoid"
SCALE = 1 / 64


def _varint(value: int) -> bytes:
    value &= (1 << 64) - 1
    out = bytearray()
    while True:
        byte = value & 0x7F
        value >>= 7
        if value:
            out.append(byte | 0x80)
        else:
            out.append(byte)
            return bytes(out)


def _int(field: int, value: int) -> bytes:
    return _varint(field << 3) + _varint(value)


def _bytes(field: int, value: bytes | str) -> bytes:
    data = value.encode() if isinstance(value, str) else value
    return _varint(field << 3 | 2) + _varint(len(data)) + data


def _dim(value: int | str) -> bytes:
    return _bytes(1, _int(1, value) if isinstance(value, int) else _bytes(2, value))


def _value_info(name: str, elem_type: int, shape: list[int | str]) -> bytes:
    tensor_type = _int(1, elem_type) + _bytes(2, b"".join(_dim(d) for d in shape))
    return _bytes(1, name) + _bytes(2, _bytes(1, tensor_type))


def _node(op: str, inputs: list[str], output: str, attributes: bytes = b"") -> bytes:
    return (
        b"".join(_bytes(1, name) for name in inputs)
        + _bytes(2, output)
        + _bytes(3, f"{op}_{output}")
        + _bytes(4, op)
        + attributes
    )


def _int_attribute(name: str, value: int) -> bytes:
    return _bytes(5, _bytes(1, name) + _int(20, 2) + _int(3, value))


def _ints_attribute(name: str, values: list[int]) -> bytes:
    return _bytes(
        5, _bytes(1, name) + _int(20, 7) + b"".join(_int(8, v) for v in values)
    )


def tagger_model(
    *,
    elem_type: int = FLOAT,
    batch: int | str = "N",
    size: int = 2,
    input_name: str = INPUT_NAME,
    output_name: str = OUTPUT_NAME,
    output_type: int = FLOAT,
    output_rows: int | None = None,
    second_output: bool = False,
) -> bytes:
    """The model's bytes; it gives `size * 3` scores per image.

    `output_type` casts the scores, and `output_rows` splits them into that many rows, a
    rank 3 output, and `second_output` also gives the unscaled scores, for models the
    tagger must refuse.
    """
    width = size * 3
    dims = [width] if output_rows is None else [output_rows, width // output_rows]
    shape_tensor = (
        _int(1, 1 + len(dims))
        + _int(2, INT64)
        + _bytes(7, _varint(2**64 - 1) + b"".join(_varint(d) for d in dims))
    ) + _bytes(8, "shape")
    scale_tensor = (
        _int(2, FLOAT) + _bytes(4, struct.pack("<f", SCALE)) + _bytes(8, "scale")
    )
    nodes = []
    source = input_name
    if elem_type != FLOAT:
        nodes.append(_node("Cast", [source], "as_float", _int_attribute("to", FLOAT)))
        source = "as_float"
    nodes += [
        _node(
            "ReduceMean",
            [source],
            "column_means",
            _ints_attribute("axes", [1]) + _int_attribute("keepdims", 0),
        ),
        _node("Reshape", ["column_means", "shape"], "row"),
        _node("Mul", ["row", "scale"], "scaled"),
    ]
    if output_type == FLOAT:
        nodes.append(_node("Sigmoid", ["scaled"], output_name))
    else:
        nodes += [
            _node("Sigmoid", ["scaled"], "scores"),
            _node("Cast", ["scores"], output_name, _int_attribute("to", output_type)),
        ]
    graph = (
        b"".join(_bytes(1, node) for node in nodes)
        + _bytes(2, "tiny_tagger")
        + _bytes(5, shape_tensor)
        + _bytes(5, scale_tensor)
        + _bytes(11, _value_info(input_name, elem_type, [batch, size, size, 3]))
        + _bytes(12, _value_info(output_name, output_type, [batch, *dims]))
    )
    if second_output:
        graph += _bytes(12, _value_info("scaled", FLOAT, [batch, *dims]))
    return _model(graph)


def constant_model() -> bytes:
    """A model with no input at all: one Constant node gives six scores."""
    values = _int(1, 1) + _int(1, 6) + _int(2, FLOAT)
    values += _bytes(4, struct.pack("<6f", *([0.5] * 6))) + _bytes(8, "values")
    tensor_attribute = _bytes(5, _bytes(1, "value") + _int(20, 4) + _bytes(5, values))
    graph = (
        _bytes(1, _node("Constant", [], OUTPUT_NAME, tensor_attribute))
        + _bytes(2, "constant_tagger")
        + _bytes(12, _value_info(OUTPUT_NAME, FLOAT, [1, 6]))
    )
    return _model(graph)


def _model(graph: bytes) -> bytes:
    opset = _bytes(1, "") + _int(2, 13)
    return _int(1, 8) + _bytes(7, graph) + _bytes(8, opset)
