"""Lock-driven, single-flight model downloads and verification."""

from __future__ import annotations

import errno
import hashlib
import ipaddress
import logging
import os
import re
import shutil
import stat
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from enum import Enum
from pathlib import Path
from urllib.parse import urljoin, urlparse

import httpx

from waifu_api.models_lock import DETECTOR_DIRECTORIES, ModelLockEntry, ModelsLock

CHUNK_SIZE = 1024 * 1024
MAX_REDIRECT_HOPS = 5
DISK_MARGIN = 4 * 1024**3
REDIRECT_STATUSES = {301, 302, 303, 307, 308}
_CONTENT_RANGE = re.compile(r"bytes\s+(\d+)-(\d+)/(\d+|\*)", re.IGNORECASE)
_DNS_LABEL = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\Z")
_PUNYCODE_LABEL = re.compile(
    r"xn--[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\Z", re.IGNORECASE
)
_PRIVATE_SUFFIXES = {"local", "localhost", "internal", "localdomain", "lan"}
_LOGGER = logging.getLogger(__name__)

# The directory under the models folder that holds each kind the helper downloads.
KIND_DIRECTORIES = {"checkpoint": "checkpoints", "lora": "loras", "tagger": "taggers"}
DOWNLOADABLE_KINDS = frozenset({*KIND_DIRECTORIES, "detector"})


def kind_directory(entry: ModelLockEntry) -> str | None:
    """The directory under the models folder for an entry; a detector's depends on its type."""
    if entry.kind == "detector" and entry.detector_type is not None:
        return DETECTOR_DIRECTORIES[entry.detector_type]
    return KIND_DIRECTORIES.get(entry.kind)


class ModelState(str, Enum):
    MISSING = "missing"
    PARTIAL = "partial"
    DOWNLOADING = "downloading"
    PRESENT = "present"
    VERIFIED = "verified"
    UNVERIFIED = "unverified"
    FAILED = "failed"
    WRONG_SIZE = "wrong_size"


class FailureReason(str, Enum):
    NO_DOWNLOAD_URL = "no_download_url"
    NEEDS_TOKEN = "needs_token"
    UNSUPPORTED_TOKEN = "unsupported_token"
    LOGIN_REQUIRED = "login_required"
    HTTP_ERROR = "http_error"
    NETWORK = "network"
    REDIRECT_REFUSED = "redirect_refused"
    TOO_MANY_REDIRECTS = "too_many_redirects"
    SIZE_MISMATCH = "size_mismatch"
    SHA256_MISMATCH = "sha256_mismatch"
    NOT_ENOUGH_SPACE = "not_enough_space"
    WRITE_FAILED = "write_failed"
    CANCELLED = "cancelled"
    UNSAFE_PATH = "unsafe_path"
    UNSUPPORTED_KIND = "unsupported_kind"
    BUSY = "busy"
    ALREADY_PRESENT = "already_present"


@dataclass(frozen=True)
class ModelStatus:
    filename: str
    state: ModelState
    operation: str | None = None
    size: int | None = None
    bytes_done: int | None = None
    total: int | None = None
    reason: FailureReason | None = None


class UnknownModel(Exception):
    """Raised when a filename is not in the loaded lock."""


class Busy(Exception):
    """Raised when another engine operation is already running."""


class AlreadyPresent(Exception):
    """Raised when a download is requested for an already present model."""


class NotPresent(Exception):
    """Raised when verification is requested without a final model file."""


class _OperationFailure(Exception):
    def __init__(self, reason: FailureReason):
        super().__init__(reason.value)
        self.reason = reason


class _Cancelled(Exception):
    pass


def configure_quiet_logging() -> None:
    """Keep httpx and httpcore from logging signed URLs or request details."""

    logging.getLogger("httpx").setLevel(logging.WARNING)
    logging.getLogger("httpcore").setLevel(logging.WARNING)


def _default_client_factory() -> httpx.Client:
    return httpx.Client(
        follow_redirects=False,
        timeout=httpx.Timeout(connect=10.0, read=60.0, write=30.0, pool=10.0),
    )


class ModelsEngine:
    def __init__(
        self,
        lock: ModelsLock,
        models_dir: Path,
        *,
        token: str | None = None,
        client_factory: Callable[[], httpx.Client] = _default_client_factory,
        disk_usage: Callable[[str | os.PathLike[str]], shutil._ntuple_diskusage] = (
            shutil.disk_usage
        ),
        disk_margin: int = DISK_MARGIN,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        configure_quiet_logging()
        self.lock = lock
        self.models_dir = Path(models_dir)
        self._token = token
        self.client_factory = client_factory
        self.disk_usage = disk_usage
        self.disk_margin = disk_margin
        self._clock = clock
        entries = lock.models if isinstance(lock, ModelsLock) else lock
        self._entries = {entry.filename: entry for entry in entries}
        self._entry_order = list(entries)
        self._mutex = threading.RLock()
        self._worker: threading.Thread | None = None
        self._active_filename: str | None = None
        self._active_kind: str | None = None
        self._progress: tuple[int, int] | None = None
        self._cancel_event: threading.Event | None = None
        self._discard_on_cancel = False
        self._last_operation_end: float | None = None
        self._failures: dict[
            str, tuple[FailureReason, tuple[int, int, int] | None]
        ] = {}
        self._verified: set[tuple[str, int, int, int, int]] = set()

    def rows(self) -> list[ModelStatus]:
        return [self.status(entry.filename) for entry in self._entry_order]

    def status(self, filename: str) -> ModelStatus:
        entry = self._entry(filename)
        with self._mutex:
            if self._active_filename == filename and self._progress is not None:
                done, total = self._progress
                return ModelStatus(
                    filename,
                    ModelState.DOWNLOADING,
                    operation=self._active_kind,
                    bytes_done=done,
                    total=total,
                )
        disk_status, destination_key = self._disk_status(entry)
        with self._mutex:
            recorded_failure = self._failures.get(filename)
            if recorded_failure is not None:
                reason, recorded_key = recorded_failure
                if recorded_key == destination_key:
                    return ModelStatus(filename, ModelState.FAILED, reason=reason)
                self._failures.pop(filename, None)
        return disk_status

    def _disk_status(
        self, entry: ModelLockEntry
    ) -> tuple[ModelStatus, tuple[int, int, int] | None]:
        filename = entry.filename
        destination_key = self._destination_key(entry)
        try:
            _kind_dir, destination, part = self._paths(entry)
        except _OperationFailure as exc:
            return (
                ModelStatus(filename, ModelState.FAILED, reason=exc.reason),
                destination_key,
            )
        try:
            destination_info = destination.lstat()
        except FileNotFoundError:
            destination_info = None
        except OSError:
            return ModelStatus(
                filename, ModelState.FAILED, reason=FailureReason.UNSAFE_PATH
            ), destination_key

        destination_key = (
            None
            if destination_info is None
            else (
                destination_info.st_size,
                destination_info.st_mtime_ns,
                destination_info.st_ino,
            )
        )

        if destination_info is not None:
            actual_size = destination_info.st_size
            if actual_size != entry.size:
                return (
                    ModelStatus(filename, ModelState.WRONG_SIZE, size=actual_size),
                    destination_key,
                )
            if entry.sha256 is None:
                return (
                    ModelStatus(filename, ModelState.UNVERIFIED, size=actual_size),
                    destination_key,
                )
            key = self._cache_key(destination, destination_info)
            with self._mutex:
                verified = key in self._verified
            return (
                ModelStatus(
                    filename,
                    ModelState.VERIFIED if verified else ModelState.PRESENT,
                    size=actual_size,
                ),
                destination_key,
            )

        try:
            part_info = part.lstat()
        except FileNotFoundError:
            return ModelStatus(filename, ModelState.MISSING), destination_key
        except OSError:
            return ModelStatus(
                filename, ModelState.FAILED, reason=FailureReason.UNSAFE_PATH
            ), destination_key
        return (
            ModelStatus(filename, ModelState.PARTIAL, size=part_info.st_size),
            destination_key,
        )

    def start_download(self, filename: str) -> None:
        entry = self._entry(filename)
        with self._mutex:
            if self._worker is not None and self._worker.is_alive():
                raise Busy("model engine is busy")
        current, _destination_key = self._disk_status(entry)
        if current.state in {
            ModelState.PRESENT,
            ModelState.VERIFIED,
            ModelState.UNVERIFIED,
        }:
            raise AlreadyPresent("model is already present")
        self._start(entry, "download")

    def start_verify(self, filename: str) -> None:
        entry = self._entry(filename)
        with self._mutex:
            if self._worker is not None and self._worker.is_alive():
                raise Busy("model engine is busy")
        disk_status, _destination_key = self._disk_status(entry)
        if disk_status.state in {ModelState.MISSING, ModelState.PARTIAL}:
            raise NotPresent("model is not present")
        self._start(entry, "verify")

    def cancel(self, discard: bool = False) -> None:
        with self._mutex:
            if self._worker is None or not self._worker.is_alive():
                return
            self._discard_on_cancel = discard
            if self._cancel_event is not None:
                self._cancel_event.set()

    def wait(self, timeout: float | None = None) -> None:
        with self._mutex:
            worker = self._worker
        if worker is not None:
            worker.join(timeout)

    def busy(self) -> bool:
        with self._mutex:
            return self._worker is not None and self._worker.is_alive()

    def last_operation_end(self) -> float | None:
        with self._mutex:
            return self._last_operation_end

    def _entry(self, filename: str) -> ModelLockEntry:
        try:
            return self._entries[filename]
        except KeyError as exc:
            raise UnknownModel("unknown model") from exc

    def _start(self, entry: ModelLockEntry, kind: str) -> None:
        with self._mutex:
            if self._worker is not None and self._worker.is_alive():
                raise Busy("model engine is busy")
            self._failures.pop(entry.filename, None)
            self._active_filename = entry.filename
            self._active_kind = kind
            self._progress = (0, entry.size)
            self._cancel_event = threading.Event()
            self._discard_on_cancel = False
            worker = threading.Thread(
                target=self._run,
                args=(entry, kind, self._cancel_event),
                name="waifu-model-operation",
                daemon=True,
            )
            self._worker = worker
            worker.start()

    def _run(
        self,
        entry: ModelLockEntry,
        kind: str,
        cancel_event: threading.Event,
    ) -> None:
        reason: FailureReason | None = None
        try:
            if kind == "download":
                self._download(entry, cancel_event)
            else:
                self._verify(entry, cancel_event)
        except _OperationFailure as exc:
            reason = exc.reason
        except _Cancelled:
            reason = FailureReason.CANCELLED if kind == "download" else None
        except OSError as exc:
            reason = (
                FailureReason.NOT_ENOUGH_SPACE
                if exc.errno == errno.ENOSPC
                else FailureReason.WRITE_FAILED
            )
        except Exception as exc:  # noqa: BLE001 - exception text may contain URLs.
            _LOGGER.warning("unexpected %s during model %s", type(exc).__name__, kind)
            reason = (
                FailureReason.NETWORK
                if kind == "download"
                else FailureReason.WRITE_FAILED
            )
        finally:
            failure_key = self._destination_key(entry) if reason is not None else None
            with self._mutex:
                if reason is not None:
                    self._failures[entry.filename] = (reason, failure_key)
                else:
                    self._failures.pop(entry.filename, None)
                self._active_filename = None
                self._active_kind = None
                self._progress = None
                self._cancel_event = None
                self._discard_on_cancel = False
                self._last_operation_end = self._clock()

    def _download(self, entry: ModelLockEntry, cancel_event: threading.Event) -> None:
        token = self._token
        if entry.kind not in DOWNLOADABLE_KINDS:
            raise _OperationFailure(FailureReason.UNSUPPORTED_KIND)
        if entry.download_url is None:
            raise _OperationFailure(FailureReason.NO_DOWNLOAD_URL)
        if entry.download_auth == "token":
            if not token:
                raise _OperationFailure(FailureReason.NEEDS_TOKEN)
            if (
                not token.strip()
                or token != token.strip()
                or not token.isascii()
                or not token.isprintable()
                or '"' in token
                or "\\" in token
            ):
                raise _OperationFailure(FailureReason.UNSUPPORTED_TOKEN)

        kind_dir, destination, part = self._prepare_directory(entry)
        self._check_cancel(cancel_event, part)
        try:
            part_info = part.lstat()
        except FileNotFoundError:
            part_size = 0
        except OSError:
            raise _OperationFailure(FailureReason.UNSAFE_PATH) from None
        else:
            if stat.S_ISLNK(part_info.st_mode) or not stat.S_ISREG(part_info.st_mode):
                raise _OperationFailure(FailureReason.UNSAFE_PATH)
            part_size = part_info.st_size

        if part_size > entry.size:
            self._unlink_part(part)
            part_size = 0
        if part_size < entry.size:
            try:
                free = self.disk_usage(self.models_dir).free
            except OSError:
                raise _OperationFailure(FailureReason.NOT_ENOUGH_SPACE) from None
            if free < entry.size - part_size + self.disk_margin:
                raise _OperationFailure(FailureReason.NOT_ENOUGH_SPACE)

        digest = hashlib.sha256()
        if part_size:
            self._hash_path(part, digest, cancel_event, entry, cancel_part=part)
        self._set_progress(entry.filename, part_size, entry.size)

        if part_size == entry.size:
            self._finish_download(entry, kind_dir, destination, part, digest)
            return

        try:
            client = self.client_factory()
        except Exception as exc:  # noqa: BLE001 - exception text may expose URLs.
            _LOGGER.warning(
                "unexpected %s while creating download client", type(exc).__name__
            )
            raise _OperationFailure(FailureReason.NETWORK) from None
        with client:
            attempt = 0
            while True:
                restart_without_range = False
                current_url = entry.download_url
                initial_host = urlparse(entry.download_url).hostname
                initial_port: int | None = None
                for hop in range(MAX_REDIRECT_HOPS):
                    self._check_cancel(cancel_event, part)
                    current_host = self._validate_hop(current_url)
                    if hop == 0:
                        initial_port = urlparse(current_url).port or 443
                    current_port = urlparse(current_url).port or 443
                    headers: dict[str, str] = {"Accept-Encoding": "identity"}
                    if part_size:
                        headers["Range"] = f"bytes={part_size}-"
                    if (
                        entry.download_auth == "token"
                        and token is not None
                        and initial_host is not None
                        and initial_port is not None
                        and current_host.casefold() == initial_host.casefold()
                        and current_port == initial_port
                    ):
                        headers["Authorization"] = f"Bearer {token}"
                    try:
                        response_context = client.stream(
                            "GET", current_url, headers=headers, follow_redirects=False
                        )
                        with response_context as response:
                            if response.status_code in REDIRECT_STATUSES:
                                location = response.headers.get("location")
                                if not location:
                                    raise _OperationFailure(FailureReason.HTTP_ERROR)
                                if hop == MAX_REDIRECT_HOPS - 1:
                                    raise _OperationFailure(
                                        FailureReason.TOO_MANY_REDIRECTS
                                    )
                                current_url = urljoin(current_url, location)
                                continue
                            if response.status_code in {401, 403}:
                                raise _OperationFailure(FailureReason.LOGIN_REQUIRED)
                            if response.status_code == 416:
                                if part_size == entry.size:
                                    self._finish_download(
                                        entry, kind_dir, destination, part, digest
                                    )
                                    return
                                if attempt == 0:
                                    digest = self._reset_part(part)
                                    part_size = 0
                                    attempt += 1
                                    restart_without_range = True
                                    break
                                raise _OperationFailure(FailureReason.HTTP_ERROR)
                            if response.status_code not in {200, 206}:
                                raise _OperationFailure(FailureReason.HTTP_ERROR)

                            if (
                                response.headers.get("content-encoding", "identity")
                                .strip()
                                .casefold()
                                != "identity"
                            ):
                                raise _OperationFailure(FailureReason.HTTP_ERROR)

                            if response.status_code == 206:
                                content_range = response.headers.get(
                                    "content-range", ""
                                )
                                match = _CONTENT_RANGE.fullmatch(content_range.strip())
                                if match is None or int(match.group(1)) != part_size:
                                    if attempt == 0:
                                        digest = self._reset_part(part)
                                        part_size = 0
                                        attempt += 1
                                        restart_without_range = True
                                        break
                                    raise _OperationFailure(FailureReason.HTTP_ERROR)
                                range_end = int(match.group(2))
                                range_total = match.group(3)
                                if range_end != entry.size - 1 or (
                                    range_total != "*"
                                    and int(range_total) != entry.size
                                ):
                                    self._unlink_part(part)
                                    raise _OperationFailure(FailureReason.SIZE_MISMATCH)
                                content_length = response.headers.get("content-length")
                                if (
                                    content_length is not None
                                    and content_length.strip().isascii()
                                    and content_length.strip().isdecimal()
                                    and int(content_length.strip())
                                    != entry.size - part_size
                                ):
                                    raise _OperationFailure(FailureReason.SIZE_MISMATCH)
                            else:
                                content_length = response.headers.get("content-length")
                                if (
                                    content_length is not None
                                    and content_length.strip().isascii()
                                    and content_length.strip().isdecimal()
                                    and int(content_length.strip()) != entry.size
                                ):
                                    raise _OperationFailure(FailureReason.SIZE_MISMATCH)
                            if response.status_code == 200 and part_size:
                                digest = self._reset_part(part)
                                part_size = 0
                            mode = "ab" if part_size else "wb"
                            written = part_size
                            try:
                                with self._open_part(part, mode) as output:
                                    for chunk in response.iter_raw(CHUNK_SIZE):
                                        self._check_cancel(cancel_event, part)
                                        if written + len(chunk) > entry.size:
                                            self._unlink_part(part)
                                            raise _OperationFailure(
                                                FailureReason.SIZE_MISMATCH
                                            )
                                        try:
                                            output.write(chunk)
                                        except OSError as exc:
                                            raise _OperationFailure(
                                                FailureReason.NOT_ENOUGH_SPACE
                                                if exc.errno == errno.ENOSPC
                                                else FailureReason.WRITE_FAILED
                                            ) from None
                                        digest.update(chunk)
                                        written += len(chunk)
                                        self._set_progress(
                                            entry.filename, written, entry.size
                                        )
                            except _Cancelled:
                                self._discard_cancelled_part(part)
                                raise
                            self._check_cancel(cancel_event, part)
                            if written != entry.size:
                                self._unlink_part(part)
                                raise _OperationFailure(FailureReason.SIZE_MISMATCH)
                            self._finish_download(
                                entry, kind_dir, destination, part, digest
                            )
                            return
                    except httpx.RequestError:
                        raise _OperationFailure(FailureReason.NETWORK) from None
                if restart_without_range:
                    continue
                if hop == MAX_REDIRECT_HOPS - 1:
                    raise _OperationFailure(FailureReason.TOO_MANY_REDIRECTS)
                raise _OperationFailure(FailureReason.HTTP_ERROR)

    def _verify(self, entry: ModelLockEntry, cancel_event: threading.Event) -> None:
        if entry.kind not in DOWNLOADABLE_KINDS:
            raise _OperationFailure(FailureReason.UNSUPPORTED_KIND)
        _kind_dir, destination, part = self._paths(entry)
        self._check_cancel(cancel_event, None)
        try:
            info = destination.lstat()
        except FileNotFoundError:
            raise _OperationFailure(FailureReason.SIZE_MISMATCH) from None
        except OSError:
            raise _OperationFailure(FailureReason.UNSAFE_PATH) from None
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
            raise _OperationFailure(FailureReason.UNSAFE_PATH)
        if info.st_size != entry.size:
            raise _OperationFailure(FailureReason.SIZE_MISMATCH)
        self._set_progress(entry.filename, 0, entry.size)
        if entry.sha256 is None:
            self._unlink_part(part)
            return
        digest = hashlib.sha256()
        self._hash_path(destination, digest, cancel_event, entry, cancel_part=None)
        if digest.hexdigest() != entry.sha256:
            raise _OperationFailure(FailureReason.SHA256_MISMATCH)
        self._unlink_part(part)
        try:
            final_info = destination.stat()
        except OSError:
            raise _OperationFailure(FailureReason.UNSAFE_PATH) from None
        with self._mutex:
            self._verified.add(self._cache_key(destination, final_info))

    def _prepare_directory(self, entry: ModelLockEntry) -> tuple[Path, Path, Path]:
        self._paths(entry)
        try:
            self.models_dir.mkdir(parents=True, exist_ok=True)
            for directory in self._kind_directories(entry):
                if not directory.exists():
                    directory.mkdir(mode=0o755)
                    os.chmod(directory, 0o755)
        except OSError as exc:
            raise _OperationFailure(
                FailureReason.UNSAFE_PATH
                if exc.errno == errno.ELOOP
                else FailureReason.NOT_ENOUGH_SPACE
                if exc.errno == errno.ENOSPC
                else FailureReason.WRITE_FAILED
            ) from None
        return self._paths(entry)

    def _kind_directories(self, entry: ModelLockEntry) -> list[Path]:
        """The entry's directory and each directory above it, up to the models folder."""
        directory_name = kind_directory(entry)
        if directory_name is None:
            raise _OperationFailure(FailureReason.UNSUPPORTED_KIND)
        parts = Path(directory_name).parts
        return [
            self.models_dir.joinpath(*parts[: depth + 1]) for depth in range(len(parts))
        ]

    def _paths(self, entry: ModelLockEntry) -> tuple[Path, Path, Path]:
        directories = self._kind_directories(entry)
        kind_dir = directories[-1]
        destination = kind_dir / entry.filename
        part = kind_dir / f"{entry.filename}.part"
        try:
            root = self.models_dir.resolve(strict=False)
            if not destination.resolve(strict=False).is_relative_to(root):
                raise _OperationFailure(FailureReason.UNSAFE_PATH)
            if not part.resolve(strict=False).is_relative_to(root):
                raise _OperationFailure(FailureReason.UNSAFE_PATH)
            for path in (*directories, destination, part):
                try:
                    info = path.lstat()
                except FileNotFoundError:
                    continue
                if stat.S_ISLNK(info.st_mode):
                    raise _OperationFailure(FailureReason.UNSAFE_PATH)
        except OSError:
            raise _OperationFailure(FailureReason.UNSAFE_PATH) from None
        return kind_dir, destination, part

    def _validate_hop(self, url: str) -> str:
        try:
            parsed = urlparse(url)
            host = parsed.hostname
            _ = parsed.port
            userinfo = "@" in parsed.netloc
        except ValueError:
            raise _OperationFailure(FailureReason.REDIRECT_REFUSED) from None
        if parsed.scheme != "https" or not host or userinfo:
            raise _OperationFailure(FailureReason.REDIRECT_REFUSED)
        try:
            ipaddress.ip_address(host)
        except ValueError:
            pass
        else:
            raise _OperationFailure(FailureReason.REDIRECT_REFUSED)

        # Every download host must be a DNS name. Besides rejecting IP literals, the
        # alphabetic or punycode suffix prevents resolver-specific numeric forms such
        # as 127.1 and 0x7f.0.0.1 from reaching the network.
        if len(host) > 253:
            raise _OperationFailure(FailureReason.REDIRECT_REFUSED)
        labels = host.split(".")
        if len(labels) < 2 or any(
            not label or len(label) > 63 or _DNS_LABEL.fullmatch(label) is None
            for label in labels
        ):
            raise _OperationFailure(FailureReason.REDIRECT_REFUSED)
        final_label = labels[-1]
        if not (
            re.fullmatch(r"[A-Za-z]{2,}", final_label)
            or _PUNYCODE_LABEL.fullmatch(final_label)
        ):
            raise _OperationFailure(FailureReason.REDIRECT_REFUSED)
        folded_host = host.casefold()
        if any(
            folded_host == suffix or folded_host.endswith(f".{suffix}")
            for suffix in _PRIVATE_SUFFIXES | {"home.arpa"}
        ):
            raise _OperationFailure(FailureReason.REDIRECT_REFUSED)
        return host

    def _hash_path(
        self,
        path: Path,
        digest: hashlib._Hash,
        cancel_event: threading.Event,
        entry: ModelLockEntry,
        *,
        cancel_part: Path | None,
    ) -> None:
        done = 0
        descriptor: int | None = None
        try:
            descriptor = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
            with os.fdopen(descriptor, "rb") as source:
                descriptor = None
                while True:
                    self._check_cancel(cancel_event, cancel_part)
                    chunk = source.read(CHUNK_SIZE)
                    if not chunk:
                        return
                    digest.update(chunk)
                    done += len(chunk)
                    self._set_progress(
                        entry.filename, min(done, entry.size), entry.size
                    )
        except _Cancelled:
            raise
        except OSError as exc:
            if descriptor is not None:
                os.close(descriptor)
            raise _OperationFailure(
                FailureReason.UNSAFE_PATH
                if exc.errno == errno.ELOOP
                else FailureReason.NOT_ENOUGH_SPACE
                if exc.errno == errno.ENOSPC
                else FailureReason.WRITE_FAILED
            ) from None

    def _open_part(self, part: Path, mode: str):
        flags = os.O_WRONLY | os.O_CREAT
        if mode == "ab":
            flags |= os.O_APPEND
        else:
            flags |= os.O_TRUNC
        flags |= getattr(os, "O_NOFOLLOW", 0)
        descriptor: int | None = None
        try:
            descriptor = os.open(part, flags, 0o644)
            os.fchmod(descriptor, 0o644)
            return os.fdopen(descriptor, mode)
        except OSError as exc:
            if descriptor is not None:
                os.close(descriptor)
            raise _OperationFailure(
                FailureReason.UNSAFE_PATH
                if exc.errno == errno.ELOOP
                else FailureReason.NOT_ENOUGH_SPACE
                if exc.errno == errno.ENOSPC
                else FailureReason.WRITE_FAILED
            ) from None

    def _finish_download(
        self,
        entry: ModelLockEntry,
        kind_dir: Path,
        destination: Path,
        part: Path,
        digest: hashlib._Hash,
    ) -> None:
        try:
            if part.stat().st_size != entry.size:
                self._unlink_part(part)
                raise _OperationFailure(FailureReason.SIZE_MISMATCH)
        except OSError:
            raise _OperationFailure(FailureReason.WRITE_FAILED) from None
        if entry.sha256 is not None and digest.hexdigest() != entry.sha256:
            self._unlink_part(part)
            raise _OperationFailure(FailureReason.SHA256_MISMATCH)
        try:
            descriptor = os.open(part, os.O_RDWR | getattr(os, "O_NOFOLLOW", 0))
            try:
                with os.fdopen(descriptor, "r+b") as output:
                    descriptor = -1
                    output.flush()
                    os.fsync(output.fileno())
            finally:
                if descriptor >= 0:
                    os.close(descriptor)
            os.chmod(part, 0o644)
            os.replace(part, destination)
            os.chmod(destination, 0o644)
            info = destination.stat()
        except OSError as exc:
            raise _OperationFailure(
                FailureReason.UNSAFE_PATH
                if exc.errno == errno.ELOOP
                else FailureReason.NOT_ENOUGH_SPACE
                if exc.errno == errno.ENOSPC
                else FailureReason.WRITE_FAILED
            ) from None
        if entry.sha256 is not None:
            with self._mutex:
                self._verified.add(self._cache_key(destination, info))

    def _check_cancel(self, cancel_event: threading.Event, part: Path | None) -> None:
        if not cancel_event.is_set():
            return
        if part is not None:
            self._discard_cancelled_part(part)
        raise _Cancelled()

    def _discard_cancelled_part(self, part: Path) -> None:
        with self._mutex:
            discard = self._discard_on_cancel
        if discard:
            self._unlink_part(part)

    @staticmethod
    def _unlink_part(part: Path) -> None:
        try:
            part.unlink()
        except FileNotFoundError:
            pass
        except OSError:
            raise _OperationFailure(FailureReason.WRITE_FAILED) from None

    def _reset_part(self, part: Path) -> hashlib._Hash:
        self._unlink_part(part)
        return hashlib.sha256()

    def _set_progress(self, filename: str, done: int, total: int) -> None:
        with self._mutex:
            if self._active_filename == filename:
                self._progress = (done, total)

    def _destination_key(self, entry: ModelLockEntry) -> tuple[int, int, int] | None:
        directory_name = kind_directory(entry)
        if directory_name is None:
            return None
        destination = self.models_dir / directory_name / entry.filename
        try:
            info = destination.lstat()
        except (FileNotFoundError, OSError):
            return None
        return info.st_size, info.st_mtime_ns, info.st_ino

    @staticmethod
    def _cache_key(path: Path, info: os.stat_result) -> tuple[str, int, int, int, int]:
        return (
            str(path.resolve(strict=False)),
            info.st_size,
            info.st_mtime_ns,
            info.st_ino,
            info.st_ctime_ns,
        )
