from __future__ import annotations

import base64
import binascii
import hashlib
from dataclasses import dataclass

MAX_SOURCE_BYTES = 8 * 1024 * 1024
MAX_SOURCE_BASE64_LENGTH = 4 * ((MAX_SOURCE_BYTES + 2) // 3)
MAX_IMAGE_PIXELS = 24_000_000
MAX_IMAGE_SIDE = 8192


class SourceImageError(ValueError):
    """A source image that cannot be accepted by the api."""

    def __init__(self, message: str, *, status_code: int = 422) -> None:
        self.status_code = status_code
        super().__init__(message)


@dataclass(frozen=True)
class ParsedSourceImage:
    data: bytes
    sha256: str
    extension: str
    media_type: str
    width: int
    height: int


def decode_source_image(encoded: str) -> ParsedSourceImage:
    try:
        data = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise SourceImageError("source image data must be valid base64") from exc
    return parse_source_image(data)


def parse_source_image(data: bytes) -> ParsedSourceImage:
    if len(data) > MAX_SOURCE_BYTES:
        raise SourceImageError("source image must be at most 8 MiB", status_code=413)

    image = _parse_image(data)
    if image is None:
        raise SourceImageError("unsupported source image signature", status_code=415)
    extension, media_type, width, height, animated = image
    if animated:
        raise SourceImageError("animated source images are not supported")
    if width <= 0 or height <= 0:
        raise SourceImageError("source image dimensions must be positive")
    if width > MAX_IMAGE_SIDE or height > MAX_IMAGE_SIDE:
        raise SourceImageError("source image side must be at most 8192 pixels")
    if width * height > MAX_IMAGE_PIXELS:
        raise SourceImageError("source image must be at most 24 megapixels")
    return ParsedSourceImage(
        data=data,
        sha256=hashlib.sha256(data).hexdigest(),
        extension=extension,
        media_type=media_type,
        width=width,
        height=height,
    )


def _parse_image(data: bytes) -> tuple[str, str, int, int, bool] | None:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        width, height, animated = _png_dimensions(data)
        return "png", "image/png", width, height, animated
    if data.startswith(b"\xff\xd8"):
        width, height = _jpeg_dimensions(data)
        return "jpg", "image/jpeg", width, height, False
    if data.startswith(b"RIFF") and len(data) >= 12 and data[8:12] == b"WEBP":
        width, height, animated = _webp_dimensions(data)
        return "webp", "image/webp", width, height, animated
    return None


def _png_dimensions(data: bytes) -> tuple[int, int, bool]:
    if (
        len(data) < 33
        or data[12:16] != b"IHDR"
        or int.from_bytes(data[8:12], "big") != 13
    ):
        raise SourceImageError("truncated or malformed PNG header")
    width = int.from_bytes(data[16:20], "big")
    height = int.from_bytes(data[20:24], "big")
    offset = 8
    animated = False
    while offset + 8 <= len(data):
        length = int.from_bytes(data[offset : offset + 4], "big")
        kind = data[offset + 4 : offset + 8]
        if kind == b"acTL":
            animated = True
        next_offset = offset + 12 + length
        if next_offset > len(data):
            # IDAT is the compressed image body. Its contents need not be decoded here.
            if kind == b"IDAT":
                break
            raise SourceImageError("truncated or malformed PNG header")
        offset = next_offset
        if kind == b"IDAT" or kind == b"IEND":
            break
    return width, height, animated


def _jpeg_dimensions(data: bytes) -> tuple[int, int]:
    offset = 2
    while offset < len(data):
        if data[offset] != 0xFF:
            raise SourceImageError("truncated or malformed JPEG header")
        while offset < len(data) and data[offset] == 0xFF:
            offset += 1
        if offset >= len(data):
            break
        marker = data[offset]
        offset += 1
        if marker in {0x00, 0xD8, 0xD9, 0x01} or 0xD0 <= marker <= 0xD7:
            if marker == 0xD9:
                break
            continue
        if offset + 2 > len(data):
            break
        length = int.from_bytes(data[offset : offset + 2], "big")
        if length < 2 or offset + length > len(data):
            raise SourceImageError("truncated or malformed JPEG header")
        # SOF0..SOF15, excluding DHT, JPG and DAC (C4, C8 and CC).
        if 0xC0 <= marker <= 0xCF and marker not in {0xC4, 0xC8, 0xCC}:
            if length < 8:
                raise SourceImageError("truncated or malformed JPEG frame header")
            height = int.from_bytes(data[offset + 3 : offset + 5], "big")
            width = int.from_bytes(data[offset + 5 : offset + 7], "big")
            return width, height
        if marker == 0xDA:
            break
        offset += length
    raise SourceImageError("JPEG frame dimensions were not found")


def _webp_dimensions(data: bytes) -> tuple[int, int, bool]:
    if len(data) < 20:
        raise SourceImageError("truncated or malformed WebP header")
    offset = 12
    canvas_dimensions: tuple[int, int] | None = None
    bitstream_dimensions: tuple[int, int] | None = None
    animated = False
    while offset + 8 <= len(data):
        kind = data[offset : offset + 4]
        length = int.from_bytes(data[offset + 4 : offset + 8], "little")
        payload = offset + 8
        available_end = min(payload + length, len(data))
        chunk = data[payload:available_end]
        if kind in {b"ANIM", b"ANMF"}:
            animated = True
        elif kind == b"VP8X":
            if len(chunk) < 10:
                raise SourceImageError("truncated or malformed WebP VP8X header")
            animated = animated or bool(chunk[0] & 0x02)
            width = 1 + int.from_bytes(chunk[4:7], "little")
            height = 1 + int.from_bytes(chunk[7:10], "little")
            canvas_dimensions = _larger_dimensions(canvas_dimensions, (width, height))
        elif kind == b"VP8 ":
            if len(chunk) < 10 or chunk[3:6] != b"\x9d\x01\x2a":
                raise SourceImageError("truncated or malformed WebP VP8 header")
            width = int.from_bytes(chunk[6:8], "little") & 0x3FFF
            height = int.from_bytes(chunk[8:10], "little") & 0x3FFF
            bitstream_dimensions = _larger_dimensions(
                bitstream_dimensions, (width, height)
            )
        elif kind == b"VP8L":
            if len(chunk) < 5 or chunk[0] != 0x2F:
                raise SourceImageError("truncated or malformed WebP VP8L header")
            width = 1 + chunk[1] + ((chunk[2] & 0x3F) << 8)
            height = (
                1
                + ((chunk[2] >> 6) & 0x03)
                + (chunk[3] << 2)
                + ((chunk[4] & 0x0F) << 10)
            )
            bitstream_dimensions = _larger_dimensions(
                bitstream_dimensions, (width, height)
            )
        next_offset = payload + length + (length & 1)
        if next_offset > len(data):
            # Image chunks contain the compressed body; parsed dimensions remain useful.
            if kind in {b"VP8 ", b"VP8L"} and bitstream_dimensions is not None:
                break
            raise SourceImageError("truncated or malformed WebP header")
        offset = next_offset
    if canvas_dimensions is None and bitstream_dimensions is None:
        raise SourceImageError("WebP image dimensions were not found")
    dimensions = _larger_dimensions(canvas_dimensions, bitstream_dimensions)
    assert dimensions is not None
    return dimensions[0], dimensions[1], animated


def _larger_dimensions(
    first: tuple[int, int] | None, second: tuple[int, int] | None
) -> tuple[int, int] | None:
    if first is None:
        return second
    if second is None:
        return first
    return max(first[0], second[0]), max(first[1], second[1])
