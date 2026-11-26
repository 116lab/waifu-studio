from __future__ import annotations

import base64
import binascii
import hashlib
import io
from dataclasses import dataclass

from PIL import Image, ImageChops, UnidentifiedImageError

from waifu_api.source_image import (
    MAX_IMAGE_PIXELS,
    MAX_IMAGE_SIDE,
    MAX_SOURCE_BYTES,
)

MAX_MASK_BYTES = MAX_SOURCE_BYTES
MAX_MASK_BASE64_LENGTH = 4 * ((MAX_MASK_BYTES + 2) // 3)


class MaskImageError(ValueError):
    """A mask image that cannot be accepted by the api."""

    def __init__(self, message: str, *, status_code: int = 422) -> None:
        self.status_code = status_code
        super().__init__(message)


@dataclass(frozen=True)
class ParsedMaskImage:
    data: bytes
    sha256: str
    width: int
    height: int
    coverage: float


def decode_mask_image(encoded: str, source_data: bytes) -> ParsedMaskImage:
    try:
        data = base64.b64decode(encoded, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise MaskImageError("mask data must be valid base64") from exc
    return parse_mask_image(data, source_data)


def parse_mask_image(data: bytes, source_data: bytes) -> ParsedMaskImage:
    if len(data) > MAX_MASK_BYTES:
        raise MaskImageError("mask must be at most 8 MiB", status_code=413)

    source_size = _exif_corrected_source_size(source_data)
    try:
        with Image.open(io.BytesIO(data), formats=["PNG"]) as image:
            if image.format != "PNG":
                raise MaskImageError("mask must be a PNG image", status_code=415)
            width, height = image.size
            _check_dimensions(width, height)
            image.load()
            if "A" in image.getbands() or "transparency" in image.info:
                rgba = image.convert("RGBA")
                luminance = rgba.convert("RGB").convert("L")
                alpha = rgba.getchannel("A")
                normalized = ImageChops.multiply(luminance, alpha)
            else:
                normalized = image.convert("L")
    except MaskImageError:
        raise
    except (OSError, ValueError, UnidentifiedImageError) as exc:
        raise MaskImageError("mask must be a valid PNG image", status_code=415) from exc

    if normalized.getextrema()[1] < 8:
        raise MaskImageError("mask is empty")

    source_width, source_height = source_size
    if abs((width / height) / (source_width / source_height) - 1.0) > 0.01:
        raise MaskImageError("mask aspect ratio does not match the source image")
    if normalized.size != source_size:
        normalized = normalized.resize(source_size, Image.Resampling.BILINEAR)

    pixel_count = source_width * source_height
    coverage = round(sum(normalized.tobytes()) / (pixel_count * 255) * 100, 1)
    output = io.BytesIO()
    normalized.save(output, format="PNG", optimize=False, compress_level=9)
    encoded = output.getvalue()
    return ParsedMaskImage(
        data=encoded,
        sha256=hashlib.sha256(encoded).hexdigest(),
        width=source_width,
        height=source_height,
        coverage=coverage,
    )


def _exif_corrected_source_size(data: bytes) -> tuple[int, int]:
    try:
        with Image.open(io.BytesIO(data)) as image:
            width, height = image.size
            _check_dimensions(width, height, label="source image")
            orientation = image.getexif().get(274)
    except (OSError, ValueError, UnidentifiedImageError) as exc:
        raise MaskImageError("source image could not be decoded") from exc
    if orientation in {5, 6, 7, 8}:
        return height, width
    return width, height


def _check_dimensions(width: int, height: int, *, label: str = "mask") -> None:
    if width <= 0 or height <= 0:
        raise MaskImageError(f"{label} dimensions must be positive")
    if width > MAX_IMAGE_SIDE or height > MAX_IMAGE_SIDE:
        raise MaskImageError(f"{label} side must be at most 8192 pixels")
    if width * height > MAX_IMAGE_PIXELS:
        raise MaskImageError(f"{label} must be at most 24 megapixels")
