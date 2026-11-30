from __future__ import annotations

import io

import pytest
from PIL import Image
from waifu_api.mask_image import MAX_MASK_BYTES, MaskImageError, parse_mask_image


def _png(mode: str, size: tuple[int, int], pixels) -> bytes:
    image = Image.new(mode, size)
    image.putdata(pixels)
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _read_png(data: bytes) -> Image.Image:
    image = Image.open(io.BytesIO(data), formats=["PNG"])
    image.load()
    return image


def test_empty_mask_is_refused() -> None:
    source = _png("RGB", (4, 4), [(0, 0, 0)] * 16)

    with pytest.raises(ValueError, match="mask is empty") as error:
        parse_mask_image(_png("L", (4, 4), [0] * 16), source)

    assert error.value.status_code == 422


@pytest.mark.parametrize(("value", "empty"), [(7, True), (8, False)])
def test_mask_empty_threshold_is_eight(value: int, empty: bool) -> None:
    source = _png("RGB", (1, 1), [(0, 0, 0)])
    mask = _png("L", (1, 1), [value])

    if empty:
        with pytest.raises(ValueError, match="mask is empty"):
            parse_mask_image(mask, source)
    else:
        assert parse_mask_image(mask, source).coverage == round(value / 255 * 100, 1)


def test_full_mask_is_accepted_and_coverage_is_a_percentage() -> None:
    source = _png("RGB", (4, 4), [(0, 0, 0)] * 16)

    parsed = parse_mask_image(_png("L", (4, 4), [255] * 16), source)

    assert (parsed.width, parsed.height, parsed.coverage) == (4, 4, 100.0)
    assert list(_read_png(parsed.data).tobytes()) == [255] * 16


def test_quadrant_mask_keeps_grayscale_values_and_records_rounded_coverage() -> None:
    source = _png("RGB", (4, 4), [(0, 0, 0)] * 16)
    quadrant = [255, 255, 0, 0] * 2 + [128, 128, 64, 64] * 2

    parsed = parse_mask_image(_png("L", (4, 4), quadrant), source)

    assert list(_read_png(parsed.data).tobytes()) == quadrant
    assert parsed.coverage == 43.8
    assert parsed.sha256
    assert len(parsed.sha256) == 64


def test_alpha_is_flattened_onto_black() -> None:
    source = _png("RGB", (2, 1), [(0, 0, 0)] * 2)
    rgba = _png("RGBA", (2, 1), [(255, 255, 255, 255), (255, 255, 255, 0)])

    parsed = parse_mask_image(rgba, source)

    assert list(_read_png(parsed.data).tobytes()) == [255, 0]
    assert parsed.coverage == 50.0


def test_colour_mask_uses_luminance() -> None:
    source = _png("RGB", (3, 1), [(0, 0, 0)] * 3)
    colors = [(255, 0, 0), (0, 255, 0), (0, 0, 255)]
    color_image = Image.new("RGB", (3, 1))
    color_image.putdata(colors)
    expected = list(color_image.convert("L").tobytes())

    parsed = parse_mask_image(_png("RGB", (3, 1), colors), source)

    assert list(_read_png(parsed.data).tobytes()) == expected


def test_non_png_mask_is_415() -> None:
    source = _png("RGB", (2, 2), [(0, 0, 0)] * 4)
    jpeg = io.BytesIO()
    Image.new("RGB", (2, 2), (255, 255, 255)).save(jpeg, format="JPEG")

    with pytest.raises(ValueError, match="valid PNG") as error:
        parse_mask_image(jpeg.getvalue(), source)

    assert error.value.status_code == 415


def test_png_signature_without_a_decodable_image_is_415() -> None:
    source = _png("RGB", (2, 2), [(0, 0, 0)] * 4)

    with pytest.raises(ValueError, match="valid PNG") as error:
        parse_mask_image(b"\x89PNG\r\n\x1a\n" + b"not a PNG", source)

    assert error.value.status_code == 415


def test_aspect_ratio_mismatch_is_422() -> None:
    source = _png("RGB", (4, 2), [(0, 0, 0)] * 8)

    with pytest.raises(ValueError, match="mask aspect ratio does not match") as error:
        parse_mask_image(_png("L", (2, 2), [255] * 4), source)

    assert error.value.status_code == 422


def test_aspect_ratio_tolerance_accepts_up_to_one_percent_and_rejects_more() -> None:
    nearly_matching_source = _png("RGB", (101, 100), [(0, 0, 0)] * 10100)
    mask = _png("L", (100, 100), [255] * 10000)
    over_tolerance_source = _png("RGB", (102, 100), [(0, 0, 0)] * 10200)

    parsed = parse_mask_image(mask, nearly_matching_source)
    with pytest.raises(ValueError, match="mask aspect ratio does not match"):
        parse_mask_image(mask, over_tolerance_source)

    assert (parsed.width, parsed.height) == (101, 100)


def test_equal_aspect_mask_is_resampled_to_source_dimensions() -> None:
    source = _png("RGB", (4, 2), [(0, 0, 0)] * 8)
    mask = _png("L", (2, 1), [255, 0])

    parsed = parse_mask_image(mask, source)

    assert (parsed.width, parsed.height) == (4, 2)
    assert _read_png(parsed.data).size == (4, 2)
    assert list(_read_png(parsed.data).tobytes()) == [255, 191, 64, 0] * 2


def test_exif_rotated_source_uses_corrected_dimensions() -> None:
    source_image = Image.new("RGB", (2, 3), (0, 0, 0))
    exif = Image.Exif()
    exif[274] = 6
    source = io.BytesIO()
    source_image.save(source, format="JPEG", exif=exif)
    mask = _png("L", (3, 2), [255] * 6)

    parsed = parse_mask_image(mask, source.getvalue())

    assert (parsed.width, parsed.height) == (3, 2)


def test_mask_dimensions_are_checked_before_pixels_load(monkeypatch) -> None:
    source = _png("RGB", (2, 1), [(0, 0, 0)] * 2)
    oversized = io.BytesIO()
    Image.new("L", (8193, 1), 255).save(oversized, format="PNG")

    def forbid_oversized_load(image):
        if image.size == (8193, 1):
            raise AssertionError(
                "oversized pixels were loaded before checking dimensions"
            )

    original_load = Image.Image.load

    def load_only_bounded_images(image):
        if image.size == (8193, 1):
            forbid_oversized_load(image)
        return original_load(image)

    monkeypatch.setattr(Image.Image, "load", load_only_bounded_images)

    with pytest.raises(ValueError, match="side must be at most 8192"):
        parse_mask_image(oversized.getvalue(), source)


def test_mask_megapixel_limit_is_checked_before_pixels_load(monkeypatch) -> None:
    source = _png("RGB", (1, 1), [(0, 0, 0)])
    oversized = io.BytesIO()
    Image.new("L", (5000, 5000), 255).save(oversized, format="PNG")
    original_load = Image.Image.load

    def load_only_bounded_images(image):
        if image.size == (5000, 5000):
            raise AssertionError(
                "oversized pixels were loaded before checking dimensions"
            )
        return original_load(image)

    monkeypatch.setattr(Image.Image, "load", load_only_bounded_images)

    with pytest.raises(ValueError, match="at most 24 megapixels"):
        parse_mask_image(oversized.getvalue(), source)


def test_mask_encoded_bytes_are_bounded() -> None:
    source = _png("RGB", (1, 1), [(0, 0, 0)])

    with pytest.raises(MaskImageError, match="mask must be at most 8 MiB") as error:
        parse_mask_image(b"0" * (MAX_MASK_BYTES + 1), source)

    assert error.value.status_code == 413
