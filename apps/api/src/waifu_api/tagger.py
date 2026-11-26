"""A WD14 image tagger run on the CPU from a user-locked ONNX model and its tags CSV.

The engine is independent of the routes: it takes the image bytes, returns tags with scores,
and keeps one inference session that the lock row and the files on disk select.
"""

from __future__ import annotations

import csv
import hashlib
import io
import logging
import math
import os
import stat
import threading
from collections.abc import Callable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

import numpy as np
from PIL import Image, ImageOps

from waifu_api.layers import repository_root
from waifu_api.models_engine import KIND_DIRECTORIES
from waifu_api.models_lock import ModelLockEntry, ModelsLock, tagger_pairs
from waifu_api.source_image import (
    SourceImageError,
    decode_source_image,
    parse_source_image,
)

# Tags scored at or above these are reported; WD14's own defaults.
GENERAL_THRESHOLD = 0.35
CHARACTER_THRESHOLD = 0.85
# Threads one inference may use, so tagging leaves the api's other requests a core.
INTRA_OP_THREADS = 2

CATEGORY_GENERAL = 0
CATEGORY_CHARACTER = 4
CATEGORY_RATING = 9
RATINGS = ("general", "sensitive", "questionable", "explicit")
TAGS_CSV_COLUMNS = ("tag_id", "name", "category", "count")
# Modes `Image.reduce` shrinks directly; others are converted first.
_REDUCIBLE_MODES = frozenset({"L", "LA", "RGB", "RGBA"})
_SIXTEEN_BIT_MODES = frozenset({"I;16", "I;16B", "I;16L", "I;16N", "I"})
_EXIF_ORIENTATION = 0x0112
# Orientations that turn the image a quarter, swapping its width and height.
_TRANSPOSING_ORIENTATIONS = frozenset({5, 6, 7, 8})
_LOGGER = logging.getLogger(__name__)


class TaggerUnavailable(Exception):
    """No usable tagger: none is locked, or its files are missing or invalid."""


class TaggerFolderUnavailable(TaggerUnavailable):
    """The models folder the tagger lives in is not available to the api."""


class TaggerBusy(Exception):
    """Another analysis is running or loading the tagger."""


@dataclass(frozen=True)
class TagScore:
    tag: str
    score: float


@dataclass(frozen=True)
class TagAnalysis:
    general: list[TagScore]
    character: list[TagScore]
    rating: dict[str, float]
    model: str


@dataclass(frozen=True)
class TagTable:
    names: tuple[str, ...]
    categories: tuple[int, ...]


class TaggerSession(Protocol):
    """The part of an inference session the tagger uses."""

    @property
    def input_shape(self) -> Sequence[object]: ...

    def run(self, batch: np.ndarray) -> np.ndarray: ...


class _OnnxSession:
    """An onnxruntime session over a model's bytes, limited to the CPU and two threads."""

    def __init__(self, model: bytes, name: str) -> None:
        import onnxruntime

        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = INTRA_OP_THREADS
        options.inter_op_num_threads = 1
        options.execution_mode = onnxruntime.ExecutionMode.ORT_SEQUENTIAL
        try:
            self._session = onnxruntime.InferenceSession(
                model, sess_options=options, providers=["CPUExecutionProvider"]
            )
        except Exception as exc:
            raise TaggerUnavailable(f"tagger model {name} cannot be loaded") from exc
        try:
            inputs = self._session.get_inputs()
            outputs = self._session.get_outputs()
            described = [
                (each.name, each.type, each.shape) for each in inputs + outputs
            ]
        except Exception as exc:
            raise TaggerUnavailable(f"tagger model {name} cannot be loaded") from exc
        _check_signature(name, described[: len(inputs)], described[len(inputs) :])
        self._input_name, _input_type, input_shape = described[0]
        self._input_shape = tuple(input_shape)
        self._output_name = described[-1][0]

    @property
    def input_shape(self) -> Sequence[object]:
        return self._input_shape

    def run(self, batch: np.ndarray) -> np.ndarray:
        return self._session.run([self._output_name], {self._input_name: batch})[0]


def _check_signature(
    name: str,
    inputs: list[tuple[str, str, Sequence[object]]],
    outputs: list[tuple[str, str, Sequence[object]]],
) -> None:
    """One float32 image tensor in and one float32 row of scores per image out."""
    if len(inputs) != 1:
        raise TaggerUnavailable(
            f"tagger model {name} has {len(inputs)} inputs, not one image input"
        )
    if len(outputs) != 1:
        raise TaggerUnavailable(
            f"tagger model {name} has {len(outputs)} outputs, not one score output"
        )
    _input_name, input_type, input_shape = inputs[0]
    if input_type != "tensor(float)":
        raise TaggerUnavailable(f"tagger model {name} takes {input_type}, not float32")
    if len(input_shape) != 4:
        raise TaggerUnavailable(
            f"tagger model {name} input has rank {len(input_shape)}, not 4 (NHWC)"
        )
    _output_name, output_type, output_shape = outputs[0]
    if output_type != "tensor(float)":
        raise TaggerUnavailable(
            f"tagger model {name} gives {output_type}, not float32 scores"
        )
    if len(output_shape) != 2:
        raise TaggerUnavailable(
            f"tagger model {name} output has rank {len(output_shape)}, "
            "not 2 (batch, scores)"
        )


def open_onnx_session(model: bytes, name: str) -> TaggerSession:
    return _OnnxSession(model, name)


def default_taggers_directory() -> Path:
    """The taggers folder under WAIFU_MODELS_DIR, or under the checkout's models folder."""
    models_dir = os.environ.get("WAIFU_MODELS_DIR") or str(repository_root() / "models")
    return Path(models_dir) / KIND_DIRECTORIES["tagger"]


def parse_tags_csv(data: bytes) -> TagTable:
    """Read a SmilingWolf `selected_tags.csv`: `tag_id,name,category,count`, one row per output."""
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise TaggerUnavailable("tags CSV is not UTF-8") from exc
    rows = list(csv.reader(io.StringIO(text)))
    if not rows or tuple(cell.strip() for cell in rows[0]) != TAGS_CSV_COLUMNS:
        raise TaggerUnavailable(
            "tags CSV must start with the header " + ",".join(TAGS_CSV_COLUMNS)
        )
    names: list[str] = []
    categories: list[int] = []
    for line, row in enumerate(rows[1:], start=2):
        if not row:
            continue
        if len(row) != len(TAGS_CSV_COLUMNS) or not row[1].strip():
            raise TaggerUnavailable(f"tags CSV line {line} is malformed")
        try:
            category = int(row[2])
        except ValueError:
            raise TaggerUnavailable(
                f"tags CSV line {line} has a non-numeric category"
            ) from None
        names.append(row[1])
        categories.append(category)
    rating_names = [
        name
        for name, category in zip(names, categories, strict=True)
        if category == CATEGORY_RATING
    ]
    if sorted(rating_names) != sorted(RATINGS):
        raise TaggerUnavailable(
            "tags CSV must list the ratings " + ", ".join(RATINGS) + " in category 9"
        )
    return TagTable(names=tuple(names), categories=tuple(categories))


def input_size(shape: Sequence[object]) -> int:
    """The square side of an NHWC input with three channels, as the model declares it.

    The batch may be dynamic or 1, since one image is sent at a time.
    """
    if len(shape) != 4:
        raise TaggerUnavailable("tagger model input is not NHWC")
    batch, height, width, channels = shape
    if isinstance(batch, int) and batch != 1:
        raise TaggerUnavailable(
            f"tagger model input has a fixed batch of {batch}, not 1 or dynamic"
        )
    if channels != 3:
        raise TaggerUnavailable("tagger model input does not take three channels")
    if not isinstance(height, int) or height <= 0 or height != width:
        raise TaggerUnavailable("tagger model input does not declare a square size")
    return height


def preprocess(
    image: Image.Image,
    size: int,
    *,
    observe: Callable[[Image.Image], None] | None = None,
) -> np.ndarray:
    """WD14 input: alpha over white, padded to a white square, resized, BGR float32 NHWC.

    The result is that of padding the image to a centred white square of its long side and
    resizing the square to `size` with bicubic resampling, without ever making that square:
    a JPEG is decoded at a reduced scale and any image is reduced by a whole factor to no
    less than twice `size`, then oriented and flattened. The padding is placed at that
    scale, and one bicubic resize maps exactly the region the full square would cover,
    fractional edges included, onto the output, so the content keeps its sub-pixel place.
    No step works on much more than four times `size`. `observe` sees each image made on
    the way, for tests that bound their size.
    """

    def made(step: Image.Image) -> Image.Image:
        if observe is not None:
            observe(step)
        return step

    if image.format == "JPEG":
        image.draft("RGB", (2 * size, 2 * size))
    image.load()
    orientation = image.getexif().get(_EXIF_ORIENTATION, 1)
    if image.mode in _SIXTEEN_BIT_MODES:
        # 16-bit grey, 0–65535, taken to 8 bits rather than clipped to near white.
        image = made(image.convert("I").point(lambda value: value / 256).convert("L"))
    elif image.mode not in _REDUCIBLE_MODES:
        image = made(image.convert("RGBA"))
    width, height = image.size
    if orientation in _TRANSPOSING_ORIENTATIONS:
        width, height = height, width
    side = max(width, height)
    factor = max(1, side // (2 * size))
    if factor > 1:
        # Reduces RGBA with premultiplied alpha, like flattening first.
        image = made(image.reduce(factor))
    image = made(ImageOps.exif_transpose(image))
    rgba = made(image.convert("RGBA"))
    flattened = made(Image.new("RGBA", rgba.size, (255, 255, 255, 255)))
    flattened.alpha_composite(rgba)
    rgb = made(flattened.convert("RGB"))
    # Where padding first would place the image in its square, in source pixels, and that
    # square's edges at the reduced scale, on a white canvas that ends where the square
    # ends, so the resize meets the same edges; at full scale it is the square itself.
    left, top = (side - width) // 2, (side - height) // 2
    column, row = math.ceil(left / factor), math.ceil(top / factor)
    canvas = made(
        Image.new(
            "RGB",
            (
                math.ceil(column + (side - left) / factor),
                math.ceil(row + (side - top) / factor),
            ),
            (255, 255, 255),
        )
    )
    canvas.paste(rgb, (column, row))
    box = (
        column - left / factor,
        row - top / factor,
        column + (side - left) / factor,
        row + (side - top) / factor,
    )
    square = made(canvas.resize((size, size), Image.Resampling.BICUBIC, box=box))
    pixels = np.asarray(square, dtype=np.float32)[:, :, ::-1]
    return np.ascontiguousarray(pixels)[np.newaxis, ...]


def _ranked(scores: list[TagScore]) -> list[TagScore]:
    return sorted(scores, key=lambda item: (-item.score, item.tag))


def select_tags(scores: np.ndarray, table: TagTable, model: str) -> TagAnalysis:
    """General and character tags at or above their thresholds, and every rating."""
    values = np.asarray(scores, dtype=np.float32).reshape(-1)
    if values.shape[0] != len(table.names):
        raise TaggerUnavailable(
            f"tagger model gives {values.shape[0]} scores for "
            f"{len(table.names)} tags in its CSV"
        )
    general: list[TagScore] = []
    character: list[TagScore] = []
    rating: dict[str, float] = {}
    # Compared in the model's float32, so a score of exactly a threshold is kept.
    general_threshold = np.float32(GENERAL_THRESHOLD)
    character_threshold = np.float32(CHARACTER_THRESHOLD)
    for name, category, value in zip(
        table.names, table.categories, values, strict=True
    ):
        score = float(value)
        if category == CATEGORY_RATING:
            rating[name] = score
        elif category == CATEGORY_GENERAL and value >= general_threshold:
            general.append(TagScore(name, score))
        elif category == CATEGORY_CHARACTER and value >= character_threshold:
            character.append(TagScore(name, score))
    return TagAnalysis(
        general=_ranked(general),
        character=_ranked(character),
        rating={name: rating[name] for name in RATINGS},
        model=model,
    )


def _file_key(path: Path) -> tuple[int, int, int, int]:
    try:
        info = path.stat()
    except FileNotFoundError:
        raise TaggerUnavailable(f"tagger file {path.name} is missing") from None
    except OSError:
        raise TaggerUnavailable(f"tagger file {path.name} cannot be read") from None
    if not stat.S_ISREG(info.st_mode):
        raise TaggerUnavailable(f"tagger file {path.name} is not a regular file")
    return info.st_size, info.st_mtime_ns, info.st_ino, info.st_ctime_ns


def _read_checked(path: Path, entry: ModelLockEntry) -> bytes:
    """A file's bytes, read once and checked against its lock row's size and sha256.

    The session and the tags are made from these same bytes, so a file replaced after the
    check is never loaded unchecked.
    """
    if _file_key(path)[0] != entry.size:
        raise TaggerUnavailable(f"tagger file {path.name} does not match its lock size")
    try:
        data = path.read_bytes()
    except OSError:
        raise TaggerUnavailable(f"tagger file {path.name} cannot be read") from None
    if len(data) != entry.size or hashlib.sha256(data).hexdigest() != entry.sha256:
        raise TaggerUnavailable(
            f"tagger file {path.name} does not match its lock sha256"
        )
    return data


@dataclass
class _Loaded:
    key: tuple[object, ...]
    model: str
    session: TaggerSession
    table: TagTable
    size: int


class Tagger:
    """The configured tagger, loaded on first use and again whenever its files change.

    One analysis runs at a time and none waits: a caller reserves the tagger without
    blocking, and a second caller while one is reserved gets `TaggerBusy` at once, so no
    request holds a worker thread or its upload while it waits.
    """

    def __init__(
        self,
        lock: ModelsLock | None,
        taggers_dir: Path,
        *,
        session_factory: Callable[[bytes, str], TaggerSession] = open_onnx_session,
    ) -> None:
        self._pair = self._configured_pair(lock)
        self.taggers_dir = taggers_dir
        self._session_factory = session_factory
        self._mutex = threading.Lock()
        self._loaded: _Loaded | None = None

    @staticmethod
    def _configured_pair(
        lock: ModelsLock | None,
    ) -> tuple[ModelLockEntry, ModelLockEntry] | None:
        if lock is None:
            return None
        pairs = tagger_pairs(lock.models)
        return pairs[0] if pairs else None

    @contextmanager
    def reserved(self) -> Iterator[None]:
        """Hold the tagger for one analysis, or raise `TaggerBusy` at once."""
        if not self._mutex.acquire(blocking=False):
            raise TaggerBusy("another image is being analyzed")
        try:
            yield
        finally:
            self._mutex.release()

    def analyze(self, data: bytes) -> TagAnalysis:
        """Reserve the tagger and analyze image bytes."""
        with self.reserved():
            return self.analyze_reserved(data)

    def analyze_encoded_reserved(self, encoded: str) -> TagAnalysis:
        """Decode a base64 upload and analyze it; the caller holds `reserved()`."""
        return self.analyze_reserved(decode_source_image(encoded).data)

    def analyze_reserved(self, data: bytes) -> TagAnalysis:
        """Analyze image bytes; the caller holds `reserved()`."""
        parsed = parse_source_image(data)
        loaded = self._load()
        try:
            with Image.open(io.BytesIO(parsed.data)) as image:
                batch = preprocess(image, loaded.size)
        except (OSError, SyntaxError, ValueError) as exc:
            raise SourceImageError("source image could not be decoded") from exc
        try:
            scores = loaded.session.run(batch)
        except Exception as exc:
            _LOGGER.warning(
                "tagger model %s failed to run", loaded.model, exc_info=True
            )
            raise TaggerUnavailable("the tagger model failed to run") from exc
        return select_tags(scores, loaded.table, loaded.model)

    def _load(self) -> _Loaded:
        # The folder first: where it is not mounted, as on Swarm, adding a tagger to the
        # lock would not help, whatever the lock holds.
        if not self.taggers_dir.parent.is_dir():
            raise TaggerFolderUnavailable(
                "the models folder is not available to the api"
            )
        if self._pair is None:
            raise TaggerUnavailable("no tagger model is locked")
        model_entry, tags_entry = self._pair
        model_path = self.taggers_dir / model_entry.filename
        tags_path = self.taggers_dir / tags_entry.filename
        key = (
            model_entry.filename,
            _file_key(model_path),
            tags_entry.filename,
            _file_key(tags_path),
        )
        if self._loaded is not None and self._loaded.key == key:
            return self._loaded
        # The old session is let go before the new one loads, so two are never held, and a
        # failed load leaves nothing behind, so a file fixed later is tried afresh.
        self._loaded = None
        table = parse_tags_csv(_read_checked(tags_path, tags_entry))
        model = _read_checked(model_path, model_entry)
        session = self._session_factory(model, model_entry.filename)
        del model
        size = input_size(session.input_shape)
        self._loaded = _Loaded(
            key=key,
            model=model_entry.filename,
            session=session,
            table=table,
            size=size,
        )
        return self._loaded
