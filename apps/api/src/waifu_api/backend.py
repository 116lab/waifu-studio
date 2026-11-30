from dataclasses import dataclass
from typing import Any, Literal, Protocol


@dataclass(frozen=True)
class ImageRef:
    filename: str
    subfolder: str
    type: str


@dataclass(frozen=True)
class Outcome:
    status: Literal["succeeded", "failed"]
    outputs: dict[str, Any]
    error: str | None
    images: tuple[ImageRef, ...] = ()


@dataclass(frozen=True)
class QueueSnapshot:
    """The prompt ids in the backend's queue: those it is running and those still waiting."""

    running: frozenset[str]
    pending: frozenset[str]


@dataclass(frozen=True)
class BackendDevice:
    name: str
    vram_total: int
    vram_free: int


@dataclass(frozen=True)
class BackendStatus:
    reachable: bool
    backend_version: str | None
    pytorch_version: str | None
    devices: tuple[BackendDevice, ...]
    queue_running: int | None
    queue_pending: int | None
    checkpoint_files: frozenset[str] | None
    lora_files: frozenset[str] | None


class Backend(Protocol):
    def upload_image(self, name: str, data: bytes) -> str: ...

    def submit(self, prompt: dict[str, Any]) -> str: ...

    def cancel(self, ref: str) -> bool: ...

    def dequeue(self, ref: str) -> None: ...

    def job_status(self, ref: str) -> str | None: ...

    def queue_snapshot(self) -> QueueSnapshot: ...

    def outcome(self, ref: str) -> Outcome | None: ...

    def delete_history(self, ref: str) -> None: ...

    def fetch_image(self, image: ImageRef) -> bytes: ...

    def status(self) -> BackendStatus: ...


class BackendRejected(Exception):
    """The backend rejected a submitted job as invalid."""


class BackendUnavailable(Exception):
    """The backend could not be reached or returned an unusable response."""
