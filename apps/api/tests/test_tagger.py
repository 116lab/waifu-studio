import base64
import functools
import gc
import hashlib
import io
import json
import logging
import threading
import time
import weakref
from collections.abc import Sequence
from pathlib import Path

import anyio
import numpy as np
import pytest
from fastapi.testclient import TestClient
from PIL import Image
from waifu_api import app as app_module
from waifu_api import tagger as tagger_module
from waifu_api.app import create_app
from waifu_api.models_lock import ModelLockEntry, ModelsLock
from waifu_api.source_image import (
    MAX_SOURCE_BASE64_LENGTH,
    MAX_SOURCE_BYTES,
    SourceImageError,
)
from waifu_api.tagger import (
    CHARACTER_THRESHOLD,
    GENERAL_THRESHOLD,
    INTRA_OP_THREADS,
    Tagger,
    TaggerBusy,
    TaggerFolderUnavailable,
    TaggerUnavailable,
    TagScore,
    TagTable,
    default_taggers_directory,
    input_size,
    parse_tags_csv,
    preprocess,
    select_tags,
)

from apps.api.tests.fakes.onnx_models import (
    FLOAT16,
    SCALE,
    constant_model,
    tagger_model,
)
from apps.api.tests.test_jobs_api import _service

MODEL_BYTES = b"synthetic onnx bytes"
HEADER = "tag_id,name,category,count\n"
RATING_ROWS = (
    "9999991,general,9,1\n"
    "9999992,sensitive,9,1\n"
    "9999993,questionable,9,1\n"
    "9999994,explicit,9,1\n"
)
TAGS_CSV = (
    HEADER
    + RATING_ROWS
    + "1,long_hair,0,10\n"
    + "2,smile,0,10\n"
    + "3,^_^,0,10\n"
    + "4,hatsune_miku,4,10\n"
    + "5,kagamine_rin,4,10\n"
    + "6,artist_name,1,10\n"
).encode()
# One score per CSV row: four ratings, three general, two character, one other.
SCORES = [0.6, 0.3, 0.08, 0.02, 0.9, 0.35, 0.3499, 0.85, 0.8499, 0.99]


class FakeSession:
    def __init__(self, scores=SCORES, shape: Sequence[object] = ("batch", 8, 8, 3)):
        self.scores = np.asarray([scores], dtype=np.float32)
        self.shape = tuple(shape)
        self.batches: list[np.ndarray] = []

    @property
    def input_shape(self) -> Sequence[object]:
        return self.shape

    def run(self, batch: np.ndarray) -> np.ndarray:
        self.batches.append(batch)
        return self.scores


def _entry(filename: str, data: bytes, **extra: object) -> ModelLockEntry:
    return ModelLockEntry(
        filename=filename,
        kind="tagger",
        size=len(data),
        sha256=hashlib.sha256(data).hexdigest(),
        source_url="https://cards.example.test/tagger",
        license="test",
        tested_on=[],
        required_by=[],
        **extra,
    )


def _lock(model: bytes = MODEL_BYTES, tags: bytes = TAGS_CSV) -> ModelsLock:
    return ModelsLock(
        models=[
            _entry("tagger.onnx", model, tags_csv="tagger-tags.csv"),
            _entry("tagger-tags.csv", tags),
        ]
    )


def _install(directory: Path, model: bytes = MODEL_BYTES, tags: bytes = TAGS_CSV):
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "tagger.onnx").write_bytes(model)
    (directory / "tagger-tags.csv").write_bytes(tags)


def _png(image: Image.Image) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _tagger(tmp_path: Path, session: FakeSession | None = None) -> Tagger:
    session = session or FakeSession()
    opened: list[tuple[str, bytes]] = []

    def factory(model: bytes, name: str) -> FakeSession:
        opened.append((name, model))
        return session

    tagger = Tagger(_lock(), tmp_path / "taggers", session_factory=factory)
    tagger.opened = opened  # type: ignore[attr-defined]
    return tagger


# Preprocessing.


def test_alpha_is_composited_on_white() -> None:
    image = Image.new("RGBA", (2, 2), (255, 0, 0, 0))
    image.putpixel((0, 0), (255, 0, 0, 255))
    image.putpixel((1, 0), (0, 0, 0, 128))

    batch = preprocess(image, 2)

    assert batch.shape == (1, 2, 2, 3)
    assert batch.dtype == np.float32
    # BGR: opaque red, half black over white, and transparent pixels as white.
    assert batch[0, 0, 0].tolist() == [0.0, 0.0, 255.0]
    assert batch[0, 0, 1].tolist() == pytest.approx([127.0] * 3, abs=1.0)
    assert batch[0, 1, 0].tolist() == [255.0, 255.0, 255.0]
    assert batch[0, 1, 1].tolist() == [255.0, 255.0, 255.0]


def test_wide_and_tall_images_are_padded_to_a_centred_white_square() -> None:
    wide = preprocess(Image.new("RGB", (4, 2), (0, 0, 255)), 4)[0]
    tall = preprocess(Image.new("RGB", (2, 4), (0, 0, 255)), 4)[0]

    blue_bgr, white = [255.0, 0.0, 0.0], [255.0, 255.0, 255.0]
    assert [wide[row, 0].tolist() for row in range(4)] == [
        white,
        blue_bgr,
        blue_bgr,
        white,
    ]
    assert [tall[0, column].tolist() for column in range(4)] == [
        white,
        blue_bgr,
        blue_bgr,
        white,
    ]


def test_channels_are_in_bgr_order() -> None:
    batch = preprocess(Image.new("RGB", (1, 1), (10, 20, 30)), 1)
    assert batch[0, 0, 0].tolist() == [30.0, 20.0, 10.0]


def test_the_square_is_resized_to_the_size_the_model_declares() -> None:
    batch = preprocess(Image.new("RGB", (3, 5), (0, 255, 0)), 16)
    assert batch.shape == (1, 16, 16, 3)
    assert batch[0, 8, 8].tolist() == [0.0, 255.0, 0.0]


@pytest.mark.parametrize(
    ("shape", "size"),
    [(("batch", 448, 448, 3), 448), ((None, 320, 320, 3), 320), ((1, 8, 8, 3), 8)],
)
def test_input_size_is_read_from_the_model_input_shape(shape, size) -> None:
    assert input_size(shape) == size


@pytest.mark.parametrize(
    "shape",
    [
        ("batch", 3, 448, 448),
        ("batch", 448, 320, 3),
        ("batch", "height", "width", 3),
        ("batch", 448, 448),
    ],
)
def test_input_shapes_other_than_square_nhwc_are_refused(shape) -> None:
    with pytest.raises(TaggerUnavailable):
        input_size(shape)


def _pad_first(image: Image.Image, size: int, resample=Image.Resampling.BICUBIC):
    """WD14's own order: flatten, pad to a square of the long side, resize the square."""
    flattened = Image.new("RGBA", image.size, (255, 255, 255, 255))
    flattened.alpha_composite(image.convert("RGBA"))
    rgb = flattened.convert("RGB")
    side = max(rgb.size)
    square = Image.new("RGB", (side, side), (255, 255, 255))
    square.paste(rgb, ((side - rgb.width) // 2, (side - rgb.height) // 2))
    square = square.resize((size, size), resample)
    return np.asarray(square, dtype=np.float32)[:, :, ::-1][np.newaxis, ...]


def _smooth(width: int, height: int, mode: str = "RGB") -> Image.Image:
    x = np.linspace(0, 1, width)[np.newaxis, :]
    y = np.linspace(0, 1, height)[:, np.newaxis]
    channels = [
        128 + 100 * np.sin(4 * x + 2 * y),
        128 + 100 * np.cos(3 * y - x),
        np.broadcast_to(255 * x * y, (height, width)),
    ]
    if mode == "RGBA":
        channels.append(np.broadcast_to(255 * (0.3 + 0.7 * x), (height, width)))
    pixels = np.stack([np.broadcast_to(c, (height, width)) for c in channels], axis=-1)
    return Image.fromarray(pixels.astype(np.uint8), mode)


def _checkerboard(width: int, height: int, mode: str = "RGB") -> Image.Image:
    """A 1 px checkerboard: any sub-pixel shift of the content shows as a large error."""
    grey = (np.indices((height, width)).sum(axis=0) % 2 * 255).astype(np.uint8)
    image = Image.fromarray(grey).convert(mode)
    if mode == "RGBA":
        image.putalpha(Image.fromarray(np.full((height, width), 180, np.uint8)))
    return image


@pytest.mark.parametrize("texture", [_checkerboard, _smooth])
@pytest.mark.parametrize(
    ("width", "height", "mode"),
    [
        (300, 120, "RGB"),
        (120, 300, "RGB"),
        (257, 257, "RGBA"),
        (900, 300, "RGBA"),
        (200, 90, "RGB"),
        (3000, 2000, "RGB"),
    ],
)
def test_shrinking_first_matches_padding_first(texture, width, height, mode) -> None:
    image = texture(width, height, mode)
    expected = _pad_first(image, 64)[0]
    actual = preprocess(image.copy(), 64)[0]
    assert actual.shape == expected.shape == (64, 64, 3)
    # Over the whole square, edges and padding included.
    difference = np.abs(actual - expected)
    assert difference.mean() < 0.5
    assert difference.max() <= 16


def test_no_step_works_on_more_than_four_times_the_target_side() -> None:
    size = 32
    sizes: list[tuple[int, int]] = []

    def observe(step: Image.Image) -> None:
        sizes.append(step.size)

    preprocess(
        Image.open(io.BytesIO(_png(Image.new("RGB", (8192, 1))))), size, observe=observe
    )
    preprocess(_smooth(3000, 2000, "RGBA"), size, observe=observe)
    buffer = io.BytesIO()
    _smooth(3000, 2000).save(buffer, format="JPEG")
    jpeg = Image.open(io.BytesIO(buffer.getvalue()))
    preprocess(jpeg, size, observe=observe)

    assert sizes and max(max(each) for each in sizes) <= 4 * size
    # The JPEG was decoded at an eighth of its size, never in full.
    assert jpeg.size == (375, 250)


def test_the_resize_is_bicubic() -> None:
    board = Image.fromarray(
        (np.indices((4, 4)).sum(axis=0) % 2 * 255).astype(np.uint8)
    ).convert("RGB")
    actual = preprocess(board.copy(), 16)
    assert np.array_equal(actual, _pad_first(board, 16))
    assert not np.array_equal(actual, _pad_first(board, 16, Image.Resampling.NEAREST))


def test_sixteen_bit_grey_is_scaled_to_eight_bits() -> None:
    levels = np.array([[0, 16384, 32768, 65535]], dtype=np.uint16)
    buffer = io.BytesIO()
    Image.fromarray(levels).save(buffer, format="PNG")
    opened = Image.open(io.BytesIO(buffer.getvalue()))
    assert opened.mode.startswith("I")

    batch = preprocess(opened, 4)[0]

    # The row lies in the middle of the white square, its greys kept, not clipped to white.
    assert batch[1, :, 0].tolist() == pytest.approx([0, 64, 128, 255], abs=8)
    assert batch[0, :, 0].tolist() == [255.0] * 4


def test_exif_orientation_is_applied_before_padding() -> None:
    # Stored 8 wide and 4 tall, shown 4 wide and 8 tall.
    exif = Image.Exif()
    exif[0x0112] = 6
    buffer = io.BytesIO()
    Image.new("RGB", (8, 4), (0, 0, 0)).save(buffer, format="JPEG", exif=exif.tobytes())

    batch = preprocess(Image.open(io.BytesIO(buffer.getvalue())), 8)[0]

    white = batch[:, :, 0] > 200
    assert white[:, :2].all() and white[:, 6:].all()
    assert not white[:, 2:6].any()


# The tags CSV.


def test_tags_csv_is_read_in_row_order_with_categories() -> None:
    table = parse_tags_csv(b"\xef\xbb\xbf" + TAGS_CSV)
    assert table.names[:5] == (
        "general",
        "sensitive",
        "questionable",
        "explicit",
        "long_hair",
    )
    assert table.categories == (9, 9, 9, 9, 0, 0, 0, 4, 4, 1)
    quoted = parse_tags_csv((HEADER + RATING_ROWS + '7,"a,b",0,1\n').encode())
    assert quoted.names[-1] == "a,b"


@pytest.mark.parametrize(
    ("data", "message"),
    [
        (b"id,name,category,count\n", "header"),
        ((HEADER + RATING_ROWS + "1,smile,zero,1\n").encode(), "non-numeric"),
        ((HEADER + RATING_ROWS + "1,smile,0\n").encode(), "line 6 is malformed"),
        ((HEADER + RATING_ROWS.replace("explicit", "nsfw")).encode(), "ratings"),
        (b"\xff\xfe", "UTF-8"),
        ((HEADER + RATING_ROWS + "1,   ,0,1\n").encode(), "line 6 is malformed"),
    ],
)
def test_malformed_tags_csv_is_refused(data: bytes, message: str) -> None:
    with pytest.raises(TaggerUnavailable, match=message):
        parse_tags_csv(data)


# Thresholds and ordering.


def test_thresholds_keep_scores_at_or_above_them_sorted_by_score() -> None:
    assert (GENERAL_THRESHOLD, CHARACTER_THRESHOLD) == (0.35, 0.85)
    analysis = select_tags(
        np.asarray([SCORES], dtype=np.float32), parse_tags_csv(TAGS_CSV), "m.onnx"
    )

    assert analysis.general == [
        TagScore("long_hair", pytest.approx(0.9)),
        TagScore("smile", pytest.approx(0.35)),
    ]
    assert analysis.character == [TagScore("hatsune_miku", pytest.approx(0.85))]
    assert analysis.rating == pytest.approx(
        {"general": 0.6, "sensitive": 0.3, "questionable": 0.08, "explicit": 0.02}
    )
    assert list(analysis.rating) == ["general", "sensitive", "questionable", "explicit"]
    assert analysis.model == "m.onnx"


def test_equal_scores_are_ordered_by_tag() -> None:
    table = TagTable(
        names=("general", "sensitive", "questionable", "explicit", "b", "a", "c"),
        categories=(9, 9, 9, 9, 0, 0, 0),
    )
    analysis = select_tags(np.asarray([0, 0, 0, 0, 0.5, 0.5, 0.7]), table, "m")
    assert [item.tag for item in analysis.general] == ["c", "a", "b"]


def test_a_score_count_that_does_not_match_the_csv_is_refused() -> None:
    with pytest.raises(TaggerUnavailable, match="gives 3 scores for 10 tags"):
        select_tags(np.zeros(3), parse_tags_csv(TAGS_CSV), "m")


# Loading and availability.


def test_analysis_loads_once_and_feeds_the_declared_size(tmp_path: Path) -> None:
    session = FakeSession(shape=("batch", 12, 12, 3))
    tagger = _tagger(tmp_path, session)
    _install(tagger.taggers_dir)
    image = _png(Image.new("RGB", (30, 10), (255, 0, 0)))

    first = tagger.analyze(image)
    tagger.analyze(image)

    assert tagger.opened == [("tagger.onnx", MODEL_BYTES)]
    assert [batch.shape for batch in session.batches] == [(1, 12, 12, 3)] * 2
    assert first.model == "tagger.onnx"
    assert [item.tag for item in first.general] == ["long_hair", "smile"]


def test_changed_files_are_checked_and_loaded_again(tmp_path: Path) -> None:
    tagger = _tagger(tmp_path)
    _install(tagger.taggers_dir)
    image = _png(Image.new("RGB", (4, 4)))
    tagger.analyze(image)

    model = tagger.taggers_dir / "tagger.onnx"
    model.write_bytes(b"X" + MODEL_BYTES[1:])
    with pytest.raises(TaggerUnavailable, match="does not match its lock sha256"):
        tagger.analyze(image)
    model.write_bytes(MODEL_BYTES)
    tagger.analyze(image)

    assert len(tagger.opened) == 2


@pytest.mark.parametrize(
    ("setup", "message"),
    [
        (lambda d: None, "tagger file tagger.onnx is missing"),
        (
            lambda d: _install(d, model=MODEL_BYTES + b"!"),
            "does not match its lock size",
        ),
        (
            lambda d: _install(d, tags=TAGS_CSV.replace(b"smile", b"smirk")),
            "tagger-tags.csv does not match its lock sha256",
        ),
        (
            lambda d: (_install(d), (d / "tagger-tags.csv").unlink()),
            "tagger file tagger-tags.csv is missing",
        ),
    ],
)
def test_missing_or_mismatched_files_make_the_tagger_unavailable(
    tmp_path: Path, setup, message: str
) -> None:
    tagger = _tagger(tmp_path)
    tagger.taggers_dir.mkdir(parents=True)
    setup(tagger.taggers_dir)
    with pytest.raises(TaggerUnavailable, match=message):
        tagger.analyze(_png(Image.new("RGB", (4, 4))))
    assert tagger.opened == []


def test_no_locked_tagger_and_unloadable_models_are_unavailable(tmp_path: Path) -> None:
    image = _png(Image.new("RGB", (4, 4)))
    with pytest.raises(TaggerUnavailable, match="no tagger model is locked"):
        Tagger(ModelsLock(models=[]), tmp_path).analyze(image)
    with pytest.raises(TaggerUnavailable, match="no tagger model is locked"):
        Tagger(None, tmp_path).analyze(image)

    _install(tmp_path)
    real = Tagger(_lock(), tmp_path)
    with pytest.raises(TaggerUnavailable, match="tagger.onnx cannot be loaded"):
        real.analyze(image)

    bad_csv = (HEADER + "1,smile,0,1\n").encode()
    _install(tmp_path, tags=bad_csv)
    with pytest.raises(TaggerUnavailable, match="ratings"):
        Tagger(_lock(tags=bad_csv), tmp_path).analyze(image)


def test_a_model_whose_signature_cannot_be_read_is_unavailable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import onnxruntime

    class Unreadable:
        def __init__(self, model, sess_options, providers):
            pass

        def get_inputs(self):
            raise RuntimeError("onnxruntime could not describe the graph")

        def get_outputs(self):
            return []

    monkeypatch.setattr(onnxruntime, "InferenceSession", Unreadable)
    with pytest.raises(TaggerUnavailable, match="tagger.onnx cannot be loaded"):
        tagger_module.open_onnx_session(b"model", "tagger.onnx")


def test_a_jpeg_is_never_drafted_below_the_input_size() -> None:
    buffer = io.BytesIO()
    _smooth(3000, 2000).save(buffer, format="JPEG")
    jpeg = Image.open(io.BytesIO(buffer.getvalue()))

    preprocess(jpeg, 448)

    # Drafted to a half, 1500×1000, never to an eighth, which would be 375×250.
    assert min(jpeg.size) >= 448
    assert jpeg.size == (1500, 1000)


def test_the_real_session_limits_its_threads(monkeypatch: pytest.MonkeyPatch) -> None:
    import onnxruntime

    captured = {}

    class Recording:
        def __init__(self, model, sess_options, providers):
            captured.update(model=model, options=sess_options, providers=providers)

        def get_inputs(self):
            fields = {"name": "input", "shape": ["b", 4, 4, 3], "type": "tensor(float)"}
            return [type("I", (), fields)()]

        def get_outputs(self):
            fields = {"name": "output", "shape": ["b", 6], "type": "tensor(float)"}
            return [type("O", (), fields)()]

    monkeypatch.setattr(onnxruntime, "InferenceSession", Recording)
    session = tagger_module.open_onnx_session(b"model", "tagger.onnx")

    assert INTRA_OP_THREADS == 2
    assert captured["options"].intra_op_num_threads == 2
    assert captured["options"].inter_op_num_threads == 1
    assert captured["providers"] == ["CPUExecutionProvider"]
    assert captured["model"] == b"model"
    assert tuple(session.input_shape) == ("b", 4, 4, 3)


def test_taggers_directory_follows_waifu_models_dir(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("WAIFU_MODELS_DIR", str(tmp_path))
    assert default_taggers_directory() == tmp_path / "taggers"
    monkeypatch.delenv("WAIFU_MODELS_DIR")
    assert default_taggers_directory().parts[-2:] == ("models", "taggers")


def test_undecodable_image_bodies_are_source_image_errors(tmp_path: Path) -> None:
    tagger = _tagger(tmp_path)
    _install(tagger.taggers_dir)
    header_only = _png(Image.new("RGB", (4, 4)))[:40]
    with pytest.raises(SourceImageError, match="could not be decoded"):
        tagger.analyze(header_only)


# The real session adapter, over tiny models written in the ONNX wire format.


def _real_csv(scores: int) -> bytes:
    rows = [f"{index},tag_{index},0,1\n" for index in range(scores - 4)]
    return (HEADER + RATING_ROWS + "".join(rows)).encode()


def test_the_real_adapter_reads_the_model_and_runs_it_by_its_names() -> None:
    session = tagger_module.open_onnx_session(tagger_model(size=2), "tiny.onnx")
    assert tuple(session.input_shape) == ("N", 2, 2, 3)
    assert input_size(session.input_shape) == 2

    batch = np.zeros((1, 2, 2, 3), dtype=np.float32)
    batch[..., 0] = 64.0
    scores = session.run(batch)

    one, half = 1 / (1 + np.exp(-64.0 * SCALE)), 0.5
    assert scores.shape == (1, 6)
    assert scores[0].tolist() == pytest.approx([one, half, half, one, half, half])


def test_the_real_adapter_tags_an_image_end_to_end(tmp_path: Path) -> None:
    model = tagger_model(size=2)
    tags = _real_csv(6)
    _install(tmp_path, model=model, tags=tags)
    tagger = Tagger(_lock(model=model, tags=tags), tmp_path)

    # Pure blue: BGR puts 255 in the first channel of each column.
    analysis = tagger.analyze(_png(Image.new("RGB", (4, 4), (0, 0, 255))))

    high = pytest.approx(1 / (1 + np.exp(-255 * SCALE)))
    assert analysis.rating == {
        "general": high,
        "sensitive": pytest.approx(0.5),
        "questionable": pytest.approx(0.5),
        "explicit": high,
    }
    assert analysis.general == [
        TagScore("tag_0", pytest.approx(0.5)),
        TagScore("tag_1", pytest.approx(0.5)),
    ]


@pytest.mark.parametrize(
    ("model", "message"),
    [
        (tagger_model(elem_type=FLOAT16), "takes tensor\\(float16\\), not float32"),
        (tagger_model(batch=2), "fixed batch of 2, not 1 or dynamic"),
        (constant_model(), "has 0 inputs, not one image input"),
        (tagger_model(output_type=FLOAT16), "gives tensor\\(float16\\), not float32"),
        (tagger_model(output_rows=2), "output has rank 3, not 2"),
        (tagger_model(second_output=True), "has 2 outputs, not one score output"),
        (tagger_model(input_name="pixels"), None),
    ],
    ids=[
        "float16-in",
        "batch-2",
        "no-input",
        "float16-out",
        "rank-3-out",
        "two-outputs",
        "renamed",
    ],
)
def test_models_the_tagger_cannot_feed_are_unavailable(
    tmp_path: Path, model: bytes, message: str | None
) -> None:
    tags = _real_csv(6)
    _install(tmp_path, model=model, tags=tags)
    tagger = Tagger(_lock(model=model, tags=tags), tmp_path)
    image = _png(Image.new("RGB", (2, 2)))
    if message is None:
        # Another input name is read from the model, so it still runs.
        assert tagger.analyze(image).model == "tagger.onnx"
        return
    with pytest.raises(TaggerUnavailable, match=message):
        tagger.analyze(image)


def test_a_failing_run_is_unavailable_without_details(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    class Failing(FakeSession):
        def run(self, batch):
            raise RuntimeError(f"bad node in {tmp_path}/secret.onnx")

    tagger = _tagger(tmp_path, Failing())
    _install(tagger.taggers_dir)
    with pytest.raises(TaggerUnavailable) as raised:
        tagger.analyze(_png(Image.new("RGB", (4, 4))))
    assert str(raised.value) == "the tagger model failed to run"
    assert "failed to run" in caplog.text


def test_the_session_is_made_from_the_bytes_that_were_checked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    tagger = _tagger(tmp_path)
    _install(tagger.taggers_dir)
    real_read = Path.read_bytes
    reads: list[str] = []

    def read_then_swap(path: Path) -> bytes:
        data = real_read(path)
        reads.append(path.name)
        if path.name == "tagger.onnx":
            # Replaced on disk right after it was read and checked.
            path.write_bytes(b"X" * len(data))
        return data

    monkeypatch.setattr(Path, "read_bytes", read_then_swap)
    tagger.analyze(_png(Image.new("RGB", (4, 4))))

    assert reads.count("tagger.onnx") == 1
    assert tagger.opened == [("tagger.onnx", MODEL_BYTES)]


def test_a_reload_lets_the_old_session_go_even_when_it_fails(tmp_path: Path) -> None:
    session = FakeSession()
    tagger = _tagger(tmp_path, session)
    _install(tagger.taggers_dir)
    image = _png(Image.new("RGB", (4, 4)))
    tagger.analyze(image)
    old = weakref.ref(session)
    del session
    tagger._session_factory = lambda _model, _name: FakeSession()  # type: ignore[method-assign]

    (tagger.taggers_dir / "tagger.onnx").write_bytes(b"X" + MODEL_BYTES[1:])
    with pytest.raises(TaggerUnavailable, match="sha256"):
        tagger.analyze(image)
    gc.collect()
    assert old() is None


def test_a_missing_models_folder_is_named_apart_from_a_missing_tagger(
    tmp_path: Path,
) -> None:
    image = _png(Image.new("RGB", (4, 4)))
    taggers = tmp_path / "models" / "taggers"
    # Without the folder, its own reason comes first, whether or not a tagger is locked.
    for lock in (_lock(), None, ModelsLock(models=[])):
        with pytest.raises(
            TaggerFolderUnavailable, match="models folder is not available"
        ):
            Tagger(lock, taggers).analyze(image)

    (tmp_path / "models").mkdir()
    with pytest.raises(TaggerUnavailable, match="no tagger model is locked") as raised:
        Tagger(None, taggers).analyze(image)
    assert not isinstance(raised.value, TaggerFolderUnavailable)
    with pytest.raises(TaggerUnavailable, match="tagger.onnx is missing") as raised:
        Tagger(_lock(), taggers).analyze(image)
    assert not isinstance(raised.value, TaggerFolderUnavailable)


# One analysis at a time, and none waits.


# A call the tagger must refuse at once returns in far less; this bounds only a failure,
# when the reservation waits instead of refusing, so the test fails instead of hanging.
REFUSAL_BOUND = 5.0


def _within(bound: float, call, *, unblock=None):
    """Run `call` in a daemon thread and return its result, or fail once `bound` passes.

    `unblock` runs before failing, for a test whose blocked call stops the one holding
    the reservation from ever releasing it.
    """
    outcome: dict[str, object] = {}
    finished = threading.Event()

    def run() -> None:
        try:
            outcome["value"] = call()
        except BaseException as exc:  # noqa: BLE001 - handed back to the test thread
            outcome["error"] = exc
        finally:
            finished.set()

    threading.Thread(target=run, daemon=True).start()
    if not finished.wait(bound):
        if unblock is not None:
            unblock()
        pytest.fail(
            f"a call the tagger should refuse at once was still waiting after {bound}s"
        )
    if "error" in outcome:
        raise outcome["error"]  # type: ignore[misc]
    return outcome.get("value")


def _refused(call) -> bool:
    """Whether `call` is refused as busy."""
    try:
        call()
    except TaggerBusy:
        return True
    return False


def _force_release(tagger: Tagger):
    """Free a reservation that a blocked call keeps its holder from releasing."""

    def release() -> None:
        if tagger._mutex.locked():
            tagger._mutex.release()

    return release


class BlockingSession(FakeSession):
    """Holds its first run until released, and says when it is inside the model."""

    def __init__(self) -> None:
        super().__init__()
        self.running = threading.Event()
        self.release = threading.Event()

    def run(self, batch):
        if not self.running.is_set():
            self.running.set()
            assert self.release.wait(30), "the test never released the analysis"
        return super().run(batch)


def test_a_second_analysis_is_refused_at_once_while_one_runs(tmp_path: Path) -> None:
    session = BlockingSession()
    tagger = _tagger(tmp_path, session)
    _install(tagger.taggers_dir)
    image = _png(Image.new("RGB", (4, 4)))
    results: list[object] = []
    first = threading.Thread(target=lambda: results.append(tagger.analyze(image)))

    def reserve_and_release() -> None:
        with tagger.reserved():
            pass

    first.start()
    try:
        assert session.running.wait(10)
        # Each competing call runs apart, so a reservation that waits fails the test.
        assert _within(REFUSAL_BOUND, lambda: _refused(lambda: tagger.analyze(image)))
        assert _within(REFUSAL_BOUND, lambda: _refused(reserve_and_release))
        assert len(session.batches) == 0
    finally:
        session.release.set()
        first.join(10)
    assert len(results) == 1
    tagger.analyze(image)
    assert len(session.batches) == 2


# The route.


@pytest.fixture
def tags_client(tmp_path: Path, fake_comfyui):
    session = FakeSession()
    tagger = Tagger(
        _lock(), tmp_path / "taggers", session_factory=lambda _model, _name: session
    )
    app = create_app(_service(tmp_path, fake_comfyui), tagger=tagger)
    with TestClient(app, raise_server_exceptions=False) as client:
        yield client, tagger, session


def _body(data: bytes) -> dict[str, object]:
    return {"source": {"kind": "upload", "data": base64.b64encode(data).decode()}}


def test_analyze_answers_tags_ratings_and_model(tags_client) -> None:
    client, tagger, session = tags_client
    _install(tagger.taggers_dir)
    image = Image.new("RGBA", (6, 3), (0, 0, 0, 0))

    response = client.post("/tags/analyze", json=_body(_png(image)))

    assert response.status_code == 200, response.text
    assert response.json() == {
        "general": [
            {"tag": "long_hair", "score": pytest.approx(0.9)},
            {"tag": "smile", "score": pytest.approx(0.35)},
        ],
        "character": [{"tag": "hatsune_miku", "score": pytest.approx(0.85)}],
        "rating": {
            "general": pytest.approx(0.6),
            "sensitive": pytest.approx(0.3),
            "questionable": pytest.approx(0.08),
            "explicit": pytest.approx(0.02),
        },
        "model": "tagger.onnx",
    }
    assert session.batches[0].shape == (1, 8, 8, 3)


def test_analyze_stores_nothing(tags_client, tmp_path: Path) -> None:
    client, tagger, _session = tags_client
    _install(tagger.taggers_dir)
    before = sorted(path for path in tmp_path.rglob("*") if path.is_file())

    response = client.post("/tags/analyze", json=_body(_png(Image.new("RGB", (4, 4)))))

    assert response.status_code == 200
    after = sorted(path for path in tmp_path.rglob("*") if path.is_file())
    assert after == before
    assert client.get("/jobs").json() == []


def test_unavailable_tagger_answers_503_with_its_code(tags_client) -> None:
    client, _tagger, _session = tags_client

    response = client.post("/tags/analyze", json=_body(_png(Image.new("RGB", (4, 4)))))

    assert response.status_code == 503
    assert response.json() == {
        "detail": "tagger file tagger.onnx is missing",
        "code": "tagger_unavailable",
    }


def test_no_locked_tagger_answers_503(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("WAIFU_MODELS_DIR", str(tmp_path))
    app = create_app(_service(tmp_path, fake_comfyui))
    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.post(
            "/tags/analyze", json=_body(_png(Image.new("RGB", (4, 4))))
        )
    assert response.status_code == 503
    assert response.json() == {
        "detail": "no tagger model is locked",
        "code": "tagger_unavailable",
    }


def _oversized_png() -> bytes:
    image = _png(Image.new("RGB", (4, 4)))
    # Padding after IEND is ignored by the header parser, so only the byte count grows.
    return image + b"\x00" * (MAX_SOURCE_BYTES + 1 - len(image))


@pytest.mark.parametrize(
    ("body", "status", "code"),
    [
        (_body(b"GIF89a" + b"\x00" * 16), 415, "source_image_unsupported_type"),
        (
            {"source": {"kind": "upload", "data": "not base64!"}},
            422,
            "source_image_invalid",
        ),
        (_body(_oversized_png()), 413, "source_image_too_large"),
        (
            {
                "source": {
                    "kind": "upload",
                    "data": "A" * (MAX_SOURCE_BASE64_LENGTH + 4),
                }
            },
            413,
            "source_image_too_large",
        ),
        (_body(_png(Image.new("RGB", (8193, 1)))), 422, "source_image_invalid"),
        (_body(_png(Image.new("RGB", (4, 4)))[:40]), 422, "source_image_invalid"),
        (
            {"source": {"kind": "image", "job_id": "j", "index": 0}},
            422,
            "validation_error",
        ),
        (
            {"source": {"kind": "upload", "data": ""}, "extra": 1},
            422,
            "validation_error",
        ),
    ],
)
def test_upload_limits_and_errors_match_source_images(
    tags_client, body, status: int, code: str
) -> None:
    client, tagger, session = tags_client
    _install(tagger.taggers_dir)

    response = client.post("/tags/analyze", json=body)

    assert response.status_code == status, response.text
    assert response.json()["code"] == code
    assert session.batches == []


def test_busy_requests_are_answered_at_once_and_other_routes_stay_fast(
    tmp_path: Path, fake_comfyui, monkeypatch: pytest.MonkeyPatch
) -> None:
    decoded: list[int] = []
    real_decode = tagger_module.decode_source_image

    def counting_decode(encoded: str):
        decoded.append(len(encoded))
        return real_decode(encoded)

    monkeypatch.setattr(tagger_module, "decode_source_image", counting_decode)
    monkeypatch.setattr(
        app_module, "decode_source_image", counting_decode, raising=False
    )
    session = BlockingSession()
    tagger = Tagger(
        _lock(), tmp_path / "taggers", session_factory=lambda _model, _name: session
    )
    _install(tagger.taggers_dir)
    app = create_app(_service(tmp_path, fake_comfyui), tagger=tagger)
    body = _body(_png(Image.new("RGB", (4, 4))))
    with TestClient(app, raise_server_exceptions=False) as client:
        answers: list[int] = []
        busy: list[object] = []
        first = threading.Thread(
            target=lambda: answers.append(
                client.post("/tags/analyze", json=body).status_code
            )
        )
        # More requests than AnyIO's 40 worker threads, all while the first is held.
        callers = [
            threading.Thread(
                target=lambda: busy.append(client.post("/tags/analyze", json=body))
            )
            for _ in range(45)
        ]
        # The first analysis is released however the test ends, so a failure fails at
        # once instead of leaving a request held, and every wait shares one bound.
        deadline = time.monotonic() + 30
        try:
            first.start()
            assert session.running.wait(10)
            # One busy request first, bounded: a reservation that waited would block the
            # event loop the first request needs to release it, so it is freed by hand.
            probe = _within(
                REFUSAL_BOUND,
                lambda: client.post("/tags/analyze", json=body),
                unblock=_force_release(tagger),
            )
            assert probe.status_code == 429
            for caller in callers:
                caller.start()
            for caller in callers:
                caller.join(max(0.0, deadline - time.monotonic()))
            jobs = client.get("/jobs")
            held_throughout = first.is_alive() and not session.release.is_set()
        finally:
            session.release.set()
            first.join(max(0.0, deadline - time.monotonic()))

    assert held_throughout
    assert len(busy) == 45
    assert {response.status_code for response in busy} == {429}
    assert busy[0].json() == {
        "detail": "another image is being analyzed",
        "code": "tagger_busy",
    }
    assert jobs.status_code == 200
    assert answers == [200]
    assert len(session.batches) == 1
    # Only the admitted request's upload was decoded.
    assert len(decoded) == 1


def _scope(
    body_length: int | None, content_type: str = "application/json"
) -> dict[str, object]:
    headers = [(b"host", b"testserver"), (b"content-type", content_type.encode())]
    if body_length is not None:
        headers.append((b"content-length", str(body_length).encode()))
    return {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": "/tags/analyze",
        "raw_path": b"/tags/analyze",
        "query_string": b"",
        "root_path": "",
        "headers": headers,
        "client": ("127.0.0.1", 50000),
        "server": ("testserver", 80),
    }


async def _post_raw(
    app,
    chunks: list[bytes | None],
    reads: list[int],
    *,
    declare_length: bool = True,
    declared: int | None = None,
    content_type: str = "application/json",
) -> tuple[int, bytes]:
    """POST chunks to the app as a server would, recording each read of the body.

    A `None` chunk is the client going away before the body ends. `declared` sends that
    Content-Length in place of the real one.
    """
    remaining = list(chunks)
    sent: list[dict[str, object]] = []

    async def receive() -> dict[str, object]:
        reads.append(len(reads))
        chunk = remaining.pop(0) if remaining else None
        if chunk is None:
            return {"type": "http.disconnect"}
        return {"type": "http.request", "body": chunk, "more_body": bool(remaining)}

    async def send(message: dict[str, object]) -> None:
        sent.append(message)

    length = sum(len(chunk or b"") for chunk in chunks) if declare_length else None
    await app(_scope(declared or length, content_type), receive, send)
    status = next(m["status"] for m in sent if m["type"] == "http.response.start")
    body = b"".join(
        m.get("body", b"") for m in sent if m["type"] == "http.response.body"
    )
    return status, body


def _bare_app(tmp_path: Path, fake_comfyui, tagger: Tagger):
    # Without the lifespan, which tests that call the app directly do not run.
    app = create_app(_service(tmp_path, fake_comfyui), tagger=tagger)
    app.state.tagger = tagger
    return app


def test_a_busy_answer_does_not_read_the_body(tmp_path: Path, fake_comfyui) -> None:
    tagger = _tagger(tmp_path)
    _install(tagger.taggers_dir)
    app = _bare_app(tmp_path, fake_comfyui, tagger)
    body = json.dumps(_body(_png(Image.new("RGB", (4, 4))))).encode()

    reads: list[int] = []
    with tagger.reserved():
        status, answer = _within(
            REFUSAL_BOUND, lambda: anyio.run(_post_raw, app, [body], reads)
        )
    assert status == 429
    assert json.loads(answer)["code"] == "tagger_busy"
    assert reads == []

    # Free, the same request is read and analyzed.
    status, _answer = anyio.run(_post_raw, app, [body], reads)
    assert status == 200
    assert reads


@pytest.mark.parametrize(
    ("chunks", "declare_length", "status", "code"),
    [
        ([b"{not json"], True, 422, "validation_error"),
        ([b'{"source": {"kind": "upload"}}'], True, 422, "validation_error"),
        (
            [b"x" * (MAX_SOURCE_BASE64_LENGTH + 8192)],
            True,
            413,
            "source_image_too_large",
        ),
        (
            [b"x" * (MAX_SOURCE_BASE64_LENGTH // 2)] * 3,
            False,
            413,
            "source_image_too_large",
        ),
    ],
    ids=["bad-json", "invalid", "declared-too-large", "streamed-too-large"],
)
def test_a_failed_read_or_parse_releases_the_reservation(
    tmp_path: Path, fake_comfyui, chunks, declare_length, status: int, code: str
) -> None:
    tagger = _tagger(tmp_path)
    _install(tagger.taggers_dir)
    app = _bare_app(tmp_path, fake_comfyui, tagger)
    reads: list[int] = []

    answered, answer = anyio.run(
        functools.partial(_post_raw, declare_length=declare_length),
        app,
        chunks,
        reads,
    )

    assert answered == status
    assert json.loads(answer)["code"] == code
    with tagger.reserved():
        pass


def test_a_client_that_leaves_mid_body_is_logged_in_one_line(
    tmp_path: Path, fake_comfyui, caplog: pytest.LogCaptureFixture
) -> None:
    tagger = _tagger(tmp_path)
    _install(tagger.taggers_dir)
    app = _bare_app(tmp_path, fake_comfyui, tagger)

    with caplog.at_level(logging.WARNING):
        # The app answers without raising the disconnect on to the server.
        status, _answer = anyio.run(
            functools.partial(_post_raw, declare_length=False),
            app,
            [b'{"source": ', None],
            [],
        )

    assert status == 400
    records = [r for r in caplog.records if "tag analysis upload" in r.getMessage()]
    assert [(r.levelname, r.getMessage(), r.exc_info) for r in records] == [
        ("WARNING", "client left before its tag analysis upload ended", None)
    ]
    assert "Traceback" not in caplog.text
    with tagger.reserved():
        pass


def test_a_declared_length_past_the_limit_is_refused_unread(
    tmp_path: Path, fake_comfyui
) -> None:
    tagger = _tagger(tmp_path)
    _install(tagger.taggers_dir)
    app = _bare_app(tmp_path, fake_comfyui, tagger)
    reads: list[int] = []

    status, answer = anyio.run(
        functools.partial(_post_raw, declared=MAX_SOURCE_BASE64_LENGTH + 8192),
        app,
        [b"{}"],
        reads,
    )

    assert status == 413
    assert json.loads(answer)["code"] == "source_image_too_large"
    assert reads == []


def test_validation_errors_are_located_in_the_body(
    tmp_path: Path, fake_comfyui
) -> None:
    tagger = _tagger(tmp_path)
    _install(tagger.taggers_dir)
    app = _bare_app(tmp_path, fake_comfyui, tagger)

    status, answer = anyio.run(_post_raw, app, [b'{"source": {"kind": "upload"}}'], [])

    assert status == 422
    assert [error["loc"] for error in json.loads(answer)["detail"]] == [
        ["body", "source", "data"]
    ]


@pytest.mark.parametrize(
    "content_type",
    ["text/plain", "application/x-www-form-urlencoded", "text/plain; charset=utf-8"],
)
def test_a_body_that_is_not_json_is_refused_before_the_tagger_is_reserved(
    tmp_path: Path, fake_comfyui, content_type: str
) -> None:
    tagger = _tagger(tmp_path)
    _install(tagger.taggers_dir)
    app = _bare_app(tmp_path, fake_comfyui, tagger)
    body = json.dumps(_body(_png(Image.new("RGB", (4, 4))))).encode()
    reads: list[int] = []

    # Even with the tagger in use, the media type is answered first, as /jobs answers it.
    with tagger.reserved():
        status, answer = anyio.run(
            functools.partial(_post_raw, content_type=content_type), app, [body], reads
        )

    assert status == 422
    assert json.loads(answer) == {
        "detail": [
            {
                "type": "model_attributes_type",
                "loc": ["body"],
                "msg": "Input should be a valid dictionary or object to extract "
                "fields from",
            }
        ],
        "code": "validation_error",
    }
    assert reads == []
    assert tagger.opened == []


def test_json_with_a_charset_is_accepted(tmp_path: Path, fake_comfyui) -> None:
    tagger = _tagger(tmp_path)
    _install(tagger.taggers_dir)
    app = _bare_app(tmp_path, fake_comfyui, tagger)
    body = json.dumps(_body(_png(Image.new("RGB", (4, 4))))).encode()

    status, _answer = anyio.run(
        functools.partial(_post_raw, content_type="Application/JSON; charset=utf-8"),
        app,
        [body],
        [],
    )

    assert status == 200


def test_a_cancelled_request_keeps_the_tagger_until_its_analysis_ends(
    tmp_path: Path, fake_comfyui
) -> None:
    session = BlockingSession()
    tagger = _tagger(tmp_path, session)
    _install(tagger.taggers_dir)
    app = _bare_app(tmp_path, fake_comfyui, tagger)
    body = json.dumps(_body(_png(Image.new("RGB", (4, 4))))).encode()
    held_after_cancel: list[bool] = []

    async def scenario() -> None:
        request_scope = anyio.CancelScope()

        async def request() -> None:
            with request_scope:
                await _post_raw(app, [body], [])

        async with anyio.create_task_group() as group:
            group.start_soon(request)
            try:
                assert await anyio.to_thread.run_sync(session.running.wait, 10)
                # The client goes away while the analysis runs in its thread.
                request_scope.cancel()
                await anyio.wait_all_tasks_blocked()

                def reserve_and_release() -> None:
                    with tagger.reserved():
                        pass

                # Probed from a thread, so a reservation that waits cannot block the loop
                # that would release it.
                held_after_cancel.append(
                    await anyio.to_thread.run_sync(
                        lambda: _within(
                            REFUSAL_BOUND, lambda: _refused(reserve_and_release)
                        )
                    )
                )
            finally:
                session.release.set()

    anyio.run(scenario)

    assert held_after_cancel == [True]
    with tagger.reserved():
        pass


def test_a_missing_models_folder_answers_its_own_code(
    tmp_path: Path, fake_comfyui
) -> None:
    tagger = Tagger(_lock(), tmp_path / "absent" / "taggers")
    app = create_app(_service(tmp_path, fake_comfyui), tagger=tagger)
    with TestClient(app, raise_server_exceptions=False) as client:
        response = client.post(
            "/tags/analyze", json=_body(_png(Image.new("RGB", (4, 4))))
        )
    assert response.status_code == 503
    assert response.json() == {
        "detail": "the models folder is not available to the api",
        "code": "tagger_folder_unavailable",
    }
