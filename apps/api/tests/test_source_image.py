from __future__ import annotations

import base64

import pytest
from waifu_api.source_image import SourceImageError, decode_source_image

PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"


def _png(width: int, height: int, *, animated: bool = False) -> bytes:
    ihdr = (
        b"\x00\x00\x00\x0dIHDR"
        + width.to_bytes(4, "big")
        + height.to_bytes(4, "big")
        + b"\x08\x06\x00\x00\x00"
        + b"\x00\x00\x00\x00"
    )
    chunks = b""
    if animated:
        chunks += (
            b"\x00\x00\x00\x08acTL\x00\x00\x00\x01\x00\x00\x00\x00\x00\x00\x00\x00"
        )
    return PNG_SIGNATURE + ihdr + chunks


def _jpeg(width: int, height: int, marker: int = 0xC0) -> bytes:
    frame = (
        b"\x00\x08\x08" + height.to_bytes(2, "big") + width.to_bytes(2, "big") + b"\x03"
    )
    return b"\xff\xd8\xff" + bytes([marker]) + frame


def _webp_chunk(kind: bytes, payload: bytes) -> bytes:
    return (
        kind
        + len(payload).to_bytes(4, "little")
        + payload
        + (b"\x00" if len(payload) & 1 else b"")
    )


def _webp(*chunks: bytes) -> bytes:
    body = b"WEBP" + b"".join(chunks)
    return b"RIFF" + len(body).to_bytes(4, "little") + body


def _vp8x(width: int, height: int, *, animated: bool = False) -> bytes:
    payload = bytes([0x02 if animated else 0x00]) + b"\x00\x00\x00"
    payload += (width - 1).to_bytes(3, "little")
    payload += (height - 1).to_bytes(3, "little")
    return _webp_chunk(b"VP8X", payload)


def _vp8(width: int, height: int) -> bytes:
    payload = b"\x00\x00\x00\x9d\x01\x2a"
    payload += width.to_bytes(2, "little") + height.to_bytes(2, "little")
    return _webp_chunk(b"VP8 ", payload)


def _webp_vp8(width: int, height: int) -> bytes:
    return _webp(_vp8(width, height))


def _vp8l(width: int, height: int) -> bytes:
    width_bits = width - 1
    height_bits = height - 1
    payload = bytes(
        [
            0x2F,
            width_bits & 0xFF,
            ((width_bits >> 8) & 0x3F) | ((height_bits & 0x03) << 6),
            (height_bits >> 2) & 0xFF,
            (height_bits >> 10) & 0x0F,
        ]
    )
    return _webp_chunk(b"VP8L", payload)


@pytest.mark.parametrize(
    ("data", "media_type", "extension"),
    [
        (_png(16, 12), "image/png", "png"),
        (_jpeg(16, 12), "image/jpeg", "jpg"),
        (_webp(_vp8(16, 12)), "image/webp", "webp"),
        (_webp(_vp8l(16, 12)), "image/webp", "webp"),
        (_webp(_vp8x(16, 12)), "image/webp", "webp"),
    ],
)
def test_signature_parsers_read_dimensions_without_decoding(
    data: bytes, media_type: str, extension: str
) -> None:
    parsed = decode_source_image(base64.b64encode(data).decode("ascii"))

    assert parsed.data == data
    assert (parsed.width, parsed.height) == (16, 12)
    assert parsed.media_type == media_type
    assert parsed.extension == extension


@pytest.mark.parametrize(
    "marker",
    [marker for marker in range(0xC0, 0xD0) if marker not in {0xC4, 0xC8, 0xCC}],
)
def test_jpeg_dimensions_are_read_from_every_sof_marker(marker: int) -> None:
    parsed = decode_source_image(base64.b64encode(_jpeg(40, 20, marker)).decode())

    assert (parsed.width, parsed.height) == (40, 20)


@pytest.mark.parametrize(
    "image_factory",
    [_png, _jpeg, _webp_vp8],
    ids=["png", "jpeg", "webp"],
)
def test_side_limit_is_exactly_8192_for_each_format(image_factory) -> None:
    accepted = decode_source_image(
        base64.b64encode(image_factory(8192, 1)).decode("ascii")
    )
    assert (accepted.width, accepted.height) == (8192, 1)

    with pytest.raises(SourceImageError, match="side") as exc_info:
        decode_source_image(base64.b64encode(image_factory(8193, 1)).decode("ascii"))

    assert exc_info.value.status_code == 422


def test_pixel_limit_accepts_24_million_and_rejects_more() -> None:
    accepted = decode_source_image(base64.b64encode(_png(6000, 4000)).decode("ascii"))
    assert accepted.width * accepted.height == 24_000_000

    with pytest.raises(SourceImageError, match="24 megapixels") as exc_info:
        decode_source_image(base64.b64encode(_png(6000, 4001)).decode("ascii"))

    assert exc_info.value.status_code == 422


def test_twenty_five_megapixels_exceeds_source_cap() -> None:
    data = _png(5000, 5000)

    with pytest.raises(SourceImageError, match="24 megapixels"):
        decode_source_image(base64.b64encode(data).decode())


@pytest.mark.parametrize(
    ("canvas", "bitstream", "expected_error"),
    [
        ((10, 10), (9000, 1), "side"),
        ((9000, 1), (10, 10), "side"),
        ((16, 12), (16, 12), None),
    ],
    ids=["large-bitstream", "large-canvas", "equal-sizes"],
)
def test_webp_caps_use_the_larger_canvas_or_bitstream_dimensions(
    canvas: tuple[int, int], bitstream: tuple[int, int], expected_error: str | None
) -> None:
    data = _webp(_vp8x(*canvas), _vp8(*bitstream))

    if expected_error is not None:
        with pytest.raises(SourceImageError, match=expected_error) as exc_info:
            decode_source_image(base64.b64encode(data).decode("ascii"))
        assert exc_info.value.status_code == 422
        return

    parsed = decode_source_image(base64.b64encode(data).decode("ascii"))
    assert (parsed.width, parsed.height) == canvas


@pytest.mark.parametrize(
    "data",
    [
        _png(10, 10, animated=True),
        _webp(_vp8x(10, 10, animated=True)),
        _webp(_vp8x(10, 10), _webp_chunk(b"ANIM", b"\x00" * 6)),
        _webp(_vp8x(10, 10), _webp_chunk(b"ANMF", b"\x00" * 16)),
    ],
)
def test_animated_source_images_are_rejected(data: bytes) -> None:
    with pytest.raises(SourceImageError, match="animated") as exc_info:
        decode_source_image(base64.b64encode(data).decode())

    assert exc_info.value.status_code == 422


def _png_with_idat_padding(size: int) -> bytes:
    header = _png(1, 1)
    payload_size = size - len(header) - 12
    assert payload_size >= 0
    idat_header = payload_size.to_bytes(4, "big") + b"IDAT"
    return header + idat_header + b"\x00" * payload_size + b"\x00" * 4


def test_decoded_source_size_accepts_exactly_8_mib() -> None:
    data = _png_with_idat_padding(8 * 1024 * 1024)
    encoded = base64.b64encode(data).decode("ascii")

    parsed = decode_source_image(encoded)

    assert len(parsed.data) == 8 * 1024 * 1024
    assert len(encoded) == 4 * ((8 * 1024 * 1024 + 2) // 3)


def test_decoded_source_size_rejects_one_byte_over_8_mib() -> None:
    data = _png_with_idat_padding(8 * 1024 * 1024 + 1)

    with pytest.raises(SourceImageError, match="8 MiB") as exc_info:
        decode_source_image(base64.b64encode(data).decode("ascii"))

    assert exc_info.value.status_code == 413


@pytest.mark.parametrize(
    ("data", "status", "message"),
    [
        ("not-base64!", 422, "base64"),
        (base64.b64encode(b"other format").decode(), 415, "unsupported"),
        (base64.b64encode(PNG_SIGNATURE + b"short").decode(), 422, "PNG header"),
    ],
)
def test_bad_or_unsupported_source_images_have_clear_errors(
    data: str, status: int, message: str
) -> None:
    with pytest.raises(SourceImageError, match=message) as exc_info:
        decode_source_image(data)

    assert exc_info.value.status_code == status


def test_well_formed_png_header_does_not_decode_or_validate_its_body() -> None:
    data = _png(32, 20)

    parsed = decode_source_image(base64.b64encode(data).decode())

    assert (parsed.width, parsed.height) == (32, 20)
