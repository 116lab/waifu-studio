import logging
import os
import re
import shutil
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import BinaryIO

from PIL import Image

_SOURCE_EXTENSIONS = frozenset({"png", "jpg", "webp"})
THUMBNAIL_SIZES = frozenset({256, 512, 1024})
MAX_THUMBNAIL_PIXELS = 64_000_000
_logger = logging.getLogger(__name__)
# A job's directory is named by its id, which the api makes with `uuid4().hex`.
_JOB_ID = re.compile(r"[0-9a-f]{32}")
# The folder under the root that holds one marker per job whose files a delete is removing; its
# leading dot keeps it apart from any job directory.
REMOVAL_MARKS = ".pending-removal"


class ThumbnailImageTooLargeError(ValueError):
    pass


def png_size(source: Path | BinaryIO) -> tuple[int, int] | None:
    """Return a PNG's width and height from its header, or None if it is unreadable."""
    try:
        with Image.open(source, formats=["PNG"]) as image:
            return image.size
    except Exception:  # noqa: BLE001
        return None


class ImageStore:
    def __init__(self, root: Path) -> None:
        self.root = Path(root)

    def put(self, job_id: str, index: int, data: bytes) -> None:
        if index < 0:
            raise ValueError("image index must be non-negative")
        directory = self.root / job_id
        directory.mkdir(parents=True, exist_ok=True)
        destination = directory / f"{index}.png"
        temporary_path: Path | None = None
        try:
            with NamedTemporaryFile(
                dir=directory, prefix=f".{index}.", delete=False
            ) as f:
                temporary_path = Path(f.name)
                f.write(data)
                f.flush()
            temporary_path.replace(destination)
        finally:
            if temporary_path is not None:
                temporary_path.unlink(missing_ok=True)

    def get(self, job_id: str, index: int) -> bytes | None:
        if index < 0:
            return None
        try:
            return (self.root / job_id / f"{index}.png").read_bytes()
        except FileNotFoundError:
            return None

    def size(self, job_id: str, index: int) -> tuple[int, int] | None:
        if index < 0:
            return None
        return png_size(self.root / job_id / f"{index}.png")

    def get_thumbnail(self, job_id: str, index: int, size: int) -> bytes | None:
        if index < 0 or size not in THUMBNAIL_SIZES:
            return None

        job_directory = self.root / job_id
        if not job_directory.is_dir():
            return None

        thumbs_directory = job_directory / "thumbs"
        size_directory = thumbs_directory / str(size)
        cache_path = size_directory / f"{index}.jpg"
        temporary_path: Path | None = None
        try:
            thumbs_directory.mkdir(exist_ok=True)
            size_directory.mkdir(exist_ok=True)

            if cache_path.exists():
                return cache_path.read_bytes()

            source_path = job_directory / f"{index}.png"
            with Image.open(source_path, formats=["PNG"]) as image:
                width, height = image.size
                if width * height > MAX_THUMBNAIL_PIXELS:
                    raise ThumbnailImageTooLargeError
                image.load()
                image.thumbnail((size, size), Image.Resampling.LANCZOS)
                rgb_image = image.convert("RGB")
                with (
                    rgb_image,
                    NamedTemporaryFile(
                        mode="wb",
                        dir=size_directory,
                        prefix=f".{index}.",
                        suffix=".tmp",
                        delete=False,
                    ) as temporary_file,
                ):
                    temporary_path = Path(temporary_file.name)
                    rgb_image.save(temporary_file, format="JPEG", quality=82)
                    temporary_file.flush()
                os.replace(temporary_path, cache_path)
                temporary_path = None
            return cache_path.read_bytes()
        except Exception as exc:  # noqa: BLE001
            _logger.warning("%s", type(exc).__name__)
            return None
        finally:
            if temporary_path is not None:
                try:
                    temporary_path.unlink(missing_ok=True)
                except OSError as exc:
                    _logger.warning("%s", type(exc).__name__)

    def put_source(self, job_id: str, sha256: str, extension: str, data: bytes) -> None:
        if not self._valid_source_name(sha256, extension):
            raise ValueError("invalid source image name")
        directory = self.root / job_id / "source"
        directory.mkdir(parents=True, exist_ok=True)
        destination = directory / f"{sha256}.{extension}"
        temporary_path: Path | None = None
        try:
            with NamedTemporaryFile(
                dir=directory, prefix=".source.", delete=False
            ) as f:
                temporary_path = Path(f.name)
                f.write(data)
                f.flush()
            temporary_path.replace(destination)
        finally:
            if temporary_path is not None:
                temporary_path.unlink(missing_ok=True)

    def get_source(self, job_id: str, sha256: str, extension: str) -> bytes | None:
        if not self._valid_source_name(sha256, extension):
            return None
        try:
            return (
                self.root / job_id / "source" / f"{sha256}.{extension}"
            ).read_bytes()
        except FileNotFoundError:
            return None

    def put_mask(self, job_id: str, sha256: str, data: bytes) -> None:
        if not self._valid_source_name(sha256, "png"):
            raise ValueError("invalid mask image name")
        directory = self.root / job_id / "mask"
        directory.mkdir(parents=True, exist_ok=True)
        destination = directory / f"{sha256}.png"
        temporary_path: Path | None = None
        try:
            with NamedTemporaryFile(dir=directory, prefix=".mask.", delete=False) as f:
                temporary_path = Path(f.name)
                f.write(data)
                f.flush()
            temporary_path.replace(destination)
        finally:
            if temporary_path is not None:
                temporary_path.unlink(missing_ok=True)

    def get_mask(self, job_id: str, sha256: str) -> bytes | None:
        if not self._valid_source_name(sha256, "png"):
            return None
        try:
            return (self.root / job_id / "mask" / f"{sha256}.png").read_bytes()
        except FileNotFoundError:
            return None

    @staticmethod
    def _valid_source_name(sha256: str, extension: str) -> bool:
        return (
            isinstance(sha256, str)
            and len(sha256) == 64
            and all(char in "0123456789abcdef" for char in sha256)
            and isinstance(extension, str)
            and extension in _SOURCE_EXTENSIONS
        )

    def count(self, job_id: str) -> int:
        directory = self.root / job_id
        if not directory.is_dir():
            return 0
        return sum(1 for path in directory.glob("*.png") if path.is_file())

    @property
    def removal_marks_directory(self) -> Path:
        return self.root / REMOVAL_MARKS

    def mark_removal(self, job_id: str) -> None:
        """Records that a delete is about to remove this job, so a later sweep can finish the
        removal of its files if they outlive its record. The marker is an empty file created in
        one step and synced to disk with its folder before the delete goes on. Only an id the api
        makes, `uuid4().hex`, is marked; any other name could not be a safe marker, and its job is
        deleted unmarked."""
        if not _JOB_ID.fullmatch(job_id):
            return
        directory = self.removal_marks_directory
        directory.mkdir(parents=True, exist_ok=True)
        try:
            descriptor = os.open(
                directory / job_id, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600
            )
        except FileExistsError:
            return
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
        folder = os.open(directory, os.O_RDONLY)
        try:
            os.fsync(folder)
        finally:
            os.close(folder)

    def clear_removal(self, job_id: str) -> None:
        if _JOB_ID.fullmatch(job_id):
            (self.removal_marks_directory / job_id).unlink(missing_ok=True)

    def removal_marks(self, limit: int) -> list[str]:
        """The job ids of up to `limit` removal markers. A marker whose name is not a job id is
        logged and left alone."""
        try:
            entries = sorted(
                os.scandir(self.removal_marks_directory), key=lambda entry: entry.name
            )
        except FileNotFoundError:
            return []
        ids: list[str] = []
        for entry in entries:
            if len(ids) >= limit:
                break
            if not _JOB_ID.fullmatch(entry.name) or not entry.is_file(
                follow_symlinks=False
            ):
                _logger.warning(
                    "Ignoring a removal marker that names no job: %r", entry.name
                )
                continue
            ids.append(entry.name)
        return ids

    def delete(self, job_id: str) -> None:
        try:
            shutil.rmtree(self.root / job_id)
        except FileNotFoundError:
            return
