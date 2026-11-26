import errno
import gzip
import hashlib
import json
import logging
import os
import stat
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from pydantic import ValidationError
from waifu_api import models_engine
from waifu_api.models_engine import (
    AlreadyPresent,
    Busy,
    FailureReason,
    ModelsEngine,
    ModelState,
    NotPresent,
    UnknownModel,
    configure_quiet_logging,
)
from waifu_api.models_lock import ModelLockEntry, ModelsLock

ROOT = Path(__file__).resolve().parents[3]
SHARED_DOWNLOAD_CASES = ROOT / "tests" / "data" / "download_cases.json"
CASES: list[dict[str, Any]] = json.loads(
    SHARED_DOWNLOAD_CASES.read_text(encoding="utf-8")
)
TOKEN = "model-test-token"
UNSAFE_DOWNLOAD_HOSTS = [
    "127.1",
    "0x7f.0.0.1",
    "0x7f.0x0.0x0.0x1",
    "2130706433.1",
    "localhost",
    "files.local",
    "files.localhost",
    "files.internal",
    "files.localdomain",
    "files.lan",
    "home.arpa",
    "x.home.arpa",
    "X.HOME.ARPA",
    "host.docker.internal",
    "HOST.DOCKER.INTERNAL",
    "files.example.test.",
    "-bad.example.test",
    "bad-.example.test",
    "exa_mple.test",
    f"{'a' * 64}.example.test",
    ".".join(["a" * 63, "b" * 63, "c" * 63, "d" * 60, "com"]),
    "[::1]",
    "[::ffff:127.0.0.1]",
    "1.2.3.4",
    "169.254.169.254",
    "10.0.0.1",
    "192.168.1.1",
    "100.64.0.1",
    "0.0.0.0",
]


def _entry(
    filename: str = "tiny.safetensors",
    *,
    kind: str = "checkpoint",
    size: int = 4,
    sha256: str | None = None,
    download_url: str | None = "https://files.example.test/model.safetensors",
    download_auth: str | None = None,
) -> ModelLockEntry:
    return ModelLockEntry(
        filename=filename,
        kind=kind,  # type: ignore[arg-type]
        size=size,
        sha256=sha256,
        source_url="https://example.test/model-card",
        download_url=download_url,
        download_auth=download_auth,  # type: ignore[arg-type]
        license="test",
        min_vram=1,
        tested_on=[],
        required_by=[],
    )


def _engine(
    tmp_path: Path,
    entry: ModelLockEntry,
    *,
    handler: Any | None = None,
    token: str | None = None,
    disk_free: int = 10**12,
    disk_margin: int = 0,
    client_factory: Any | None = None,
    clock: Any = time.monotonic,
) -> ModelsEngine:
    if client_factory is None:
        response_handler = handler or (
            lambda _request: httpx.Response(200, content=b"tiny")
        )

        def streaming_handler(request: httpx.Request) -> httpx.Response:
            response = response_handler(request)
            if "_content" not in response.__dict__:
                return response
            return httpx.Response(
                response.status_code,
                headers=response.headers,
                stream=httpx.ByteStream(response.content),
                extensions=response.extensions,
                request=request,
            )

        transport = httpx.MockTransport(streaming_handler)
        client_factory = lambda: httpx.Client(
            transport=transport, follow_redirects=False
        )
    return ModelsEngine(
        ModelsLock(models=[entry]),
        tmp_path / "models",
        token=token,
        client_factory=client_factory,
        disk_usage=lambda _path: SimpleNamespace(free=disk_free),
        disk_margin=disk_margin,
        clock=clock,
    )


def _download(engine: ModelsEngine, filename: str = "tiny.safetensors") -> Any:
    engine.start_download(filename)
    engine.wait(3)
    assert not engine.busy()
    return engine.status(filename)


def _failure(engine: ModelsEngine, reason: FailureReason) -> None:
    status = _download(engine)
    assert status.state is ModelState.FAILED
    assert status.reason is reason


def _model_paths(engine: ModelsEngine, entry: ModelLockEntry) -> tuple[Path, Path]:
    directory = engine.models_dir / ("loras" if entry.kind == "lora" else "checkpoints")
    return directory / entry.filename, directory / f"{entry.filename}.part"


def test_states_cover_missing_partial_present_verified_unverified_wrong_size_failed(
    tmp_path: Path,
) -> None:
    entries = [
        _entry("missing.safetensors"),
        _entry("partial.safetensors"),
        _entry("present.safetensors", sha256=hashlib.sha256(b"tiny").hexdigest()),
        _entry("verified.safetensors", sha256=hashlib.sha256(b"tiny").hexdigest()),
        _entry("unverified.safetensors"),
        _entry("wrong.safetensors", size=5),
        _entry("failed.safetensors"),
    ]
    engine = ModelsEngine(
        ModelsLock(models=entries),
        tmp_path / "models",
        client_factory=lambda: httpx.Client(
            transport=httpx.MockTransport(
                lambda _request: httpx.Response(503, content=b"ignored")
            ),
            follow_redirects=False,
        ),
        disk_usage=lambda _path: SimpleNamespace(free=10**12),
        disk_margin=0,
    )
    engine.models_dir.mkdir()
    checkpoints = engine.models_dir / "checkpoints"
    checkpoints.mkdir()
    (checkpoints / "partial.safetensors.part").write_bytes(b"ti")
    (checkpoints / "present.safetensors").write_bytes(b"tiny")
    (checkpoints / "verified.safetensors").write_bytes(b"tiny")
    (checkpoints / "unverified.safetensors").write_bytes(b"tiny")
    (checkpoints / "wrong.safetensors").write_bytes(b"tiny")

    before = engine.rows()
    assert [status.filename for status in before] == [
        entry.filename for entry in entries
    ]
    assert [status.state for status in before[:6]] == [
        ModelState.MISSING,
        ModelState.PARTIAL,
        ModelState.PRESENT,
        ModelState.PRESENT,
        ModelState.UNVERIFIED,
        ModelState.WRONG_SIZE,
    ]
    assert before[1].size == 2
    engine.start_verify("verified.safetensors")
    engine.wait(3)
    assert engine.status("verified.safetensors").state is ModelState.VERIFIED
    engine.start_download("failed.safetensors")
    engine.wait(3)
    assert engine.status("failed.safetensors").state is ModelState.FAILED
    assert engine.status("failed.safetensors").reason is FailureReason.HTTP_ERROR


def test_downloading_state_and_status_are_safe_during_a_held_stream(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(models_engine, "CHUNK_SIZE", 2)
    entered = threading.Event()
    release = threading.Event()

    class BlockingStream(httpx.SyncByteStream):
        def __iter__(self):
            yield b"ti"
            entered.set()
            assert release.wait(3)
            yield b"ny"

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, stream=BlockingStream())

    entry = _entry("first.safetensors")
    second = _entry("second.safetensors")
    transport = httpx.MockTransport(handler)
    engine = ModelsEngine(
        ModelsLock(models=[entry, second]),
        tmp_path / "models",
        client_factory=lambda: httpx.Client(
            transport=transport, follow_redirects=False
        ),
        disk_usage=lambda _path: SimpleNamespace(free=10**12),
        disk_margin=0,
    )
    engine.start_download(entry.filename)
    assert entered.wait(2)
    status = engine.status(entry.filename)
    assert status.state is ModelState.DOWNLOADING
    assert status.total == entry.size
    assert status.bytes_done in {0, 2}
    assert engine.busy()
    with pytest.raises(Busy):
        engine.start_download(second.filename)
    with pytest.raises(Busy):
        engine.start_verify(second.filename)
    release.set()
    engine.wait(3)
    assert engine.status(entry.filename).state is ModelState.UNVERIFIED


def test_status_records_operation_and_completion_time(tmp_path: Path) -> None:
    now = [5.0]
    entered = threading.Event()
    release = threading.Event()

    class BlockingStream(httpx.SyncByteStream):
        def __iter__(self):
            entered.set()
            assert release.wait(3)
            yield b"tiny"

    engine = _engine(
        tmp_path,
        _entry(),
        handler=lambda request: httpx.Response(
            200, stream=BlockingStream(), request=request
        ),
        clock=lambda: now[0],
    )
    engine.start_download("tiny.safetensors")
    assert entered.wait(2)
    assert engine.status("tiny.safetensors").operation == "download"
    now[0] = 42.0
    release.set()
    engine.wait(3)

    assert engine.last_operation_end() == 42.0
    assert engine.status("tiny.safetensors").operation is None


def test_wait_returns_at_its_timeout_while_the_worker_ignores_cancel(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(models_engine, "CHUNK_SIZE", 2)
    entered = threading.Event()
    release = threading.Event()

    class HeldStream(httpx.SyncByteStream):
        def __iter__(self):
            yield b"ti"
            entered.set()
            # Cancel is checked between chunks, so the worker ignores it while held here.
            assert release.wait(30)
            yield b"ny"

    engine = _engine(
        tmp_path,
        _entry(),
        handler=lambda request: httpx.Response(
            200, stream=HeldStream(), request=request
        ),
    )
    # Lets the worker go if wait does not return by itself, so a wait that ignores
    # its timeout fails here instead of hanging; far above the timeout so load cannot.
    watchdog = threading.Timer(10, release.set)
    engine.start_download("tiny.safetensors")
    try:
        assert entered.wait(10)
        engine.cancel(discard=False)
        watchdog.start()
        engine.wait(timeout=0.2)
        assert not release.is_set()
        assert engine.busy()
    finally:
        watchdog.cancel()
        release.set()
        engine.wait(3)
    assert not engine.busy()


def test_closed_failure_reason_set() -> None:
    assert {reason.value for reason in FailureReason} == {
        "no_download_url",
        "needs_token",
        "unsupported_token",
        "login_required",
        "http_error",
        "network",
        "redirect_refused",
        "too_many_redirects",
        "size_mismatch",
        "sha256_mismatch",
        "not_enough_space",
        "write_failed",
        "cancelled",
        "unsafe_path",
        "unsupported_kind",
        "busy",
        "already_present",
    }


def test_unknown_model_raises_and_present_download_is_rejected(tmp_path: Path) -> None:
    entry = _entry(sha256=hashlib.sha256(b"tiny").hexdigest())
    engine = _engine(tmp_path, entry)
    final, _part = _model_paths(engine, entry)
    final.parent.mkdir(parents=True, exist_ok=True)
    final.write_bytes(b"tiny")

    with pytest.raises(UnknownModel):
        engine.status("unknown.safetensors")
    with pytest.raises(UnknownModel):
        engine.start_download("unknown.safetensors")
    with pytest.raises(AlreadyPresent):
        engine.start_download(entry.filename)
    assert engine.status(entry.filename).state is ModelState.PRESENT


@pytest.mark.parametrize("part_only", [False, True])
def test_verify_requires_a_final_file(tmp_path: Path, part_only: bool) -> None:
    entry = _entry()
    engine = _engine(tmp_path, entry)
    _final, part = _model_paths(engine, entry)
    if part_only:
        part.parent.mkdir(parents=True)
        part.write_bytes(b"ti")

    with pytest.raises(NotPresent):
        engine.start_verify(entry.filename)

    assert not engine.busy()


@pytest.mark.parametrize(
    ("entry_kwargs", "token", "reason"),
    [
        ({"download_url": None}, None, FailureReason.NO_DOWNLOAD_URL),
        ({"download_auth": "token"}, None, FailureReason.NEEDS_TOKEN),
        ({"download_auth": "token"}, "   ", FailureReason.UNSUPPORTED_TOKEN),
        ({"download_auth": "token"}, " leading", FailureReason.UNSUPPORTED_TOKEN),
        ({"download_auth": "token"}, "trailing ", FailureReason.UNSUPPORTED_TOKEN),
        ({"download_auth": "token"}, "token\t", FailureReason.UNSUPPORTED_TOKEN),
        ({"download_auth": "token"}, 'bad"quote', FailureReason.UNSUPPORTED_TOKEN),
        ({"download_auth": "token"}, "bad\\slash", FailureReason.UNSUPPORTED_TOKEN),
        ({"download_auth": "token"}, "bad\nline", FailureReason.UNSUPPORTED_TOKEN),
        ({"download_auth": "token"}, "é", FailureReason.UNSUPPORTED_TOKEN),
        ({"download_auth": "token"}, "\u200b", FailureReason.UNSUPPORTED_TOKEN),
        ({"download_auth": "token"}, "\u2028", FailureReason.UNSUPPORTED_TOKEN),
        ({"download_auth": "token"}, "\x7f", FailureReason.UNSUPPORTED_TOKEN),
    ],
)
def test_preflight_failures_do_not_request(
    tmp_path: Path,
    entry_kwargs: dict[str, Any],
    token: str | None,
    reason: FailureReason,
) -> None:
    requests: list[httpx.Request] = []
    entry = _entry(**entry_kwargs)
    engine = _engine(
        tmp_path,
        entry,
        handler=lambda request: (
            requests.append(request) or httpx.Response(200, content=b"tiny")
        ),
        token=token,
    )

    _failure(engine, reason)
    assert requests == []
    assert token is None or token not in repr(engine.status(entry.filename))


@pytest.mark.parametrize("http_status", [401, 403])
def test_login_required_statuses_are_closed_failures(
    tmp_path: Path, http_status: int
) -> None:
    entry = _entry()
    engine = _engine(
        tmp_path,
        entry,
        handler=lambda _request: httpx.Response(http_status),
    )
    _failure(engine, FailureReason.LOGIN_REQUIRED)


def test_http_error_and_network_failures_hide_exception_details(tmp_path: Path) -> None:
    entry = _entry()
    http_error = _engine(
        tmp_path / "http",
        entry,
        handler=lambda _request: httpx.Response(503),
    )
    _failure(http_error, FailureReason.HTTP_ERROR)

    def raise_network(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError(
            f"secret={TOKEN} path={request.url.path}", request=request
        )

    network_error = _engine(tmp_path / "network", entry, handler=raise_network)
    _failure(network_error, FailureReason.NETWORK)
    public_status = repr(network_error.status(entry.filename))
    assert TOKEN not in public_status
    assert "/model.safetensors" not in public_status


def test_recorded_failure_does_not_hide_a_file_added_later(tmp_path: Path) -> None:
    entry = _entry()

    def fail_network(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("offline", request=request)

    engine = _engine(tmp_path, entry, handler=fail_network)
    _failure(engine, FailureReason.NETWORK)
    final, _part = _model_paths(engine, entry)
    final.parent.mkdir(parents=True, exist_ok=True)
    final.write_bytes(b"tiny")

    assert engine.status(entry.filename).state is ModelState.UNVERIFIED
    with pytest.raises(AlreadyPresent):
        engine.start_download(entry.filename)


def test_recorded_failure_remains_for_an_unchanged_missing_destination(
    tmp_path: Path,
) -> None:
    entry = _entry()

    def fail_network(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("offline", request=request)

    engine = _engine(tmp_path, entry, handler=fail_network)
    _failure(engine, FailureReason.NETWORK)

    assert engine.status(entry.filename).reason is FailureReason.NETWORK
    assert engine.status(entry.filename).reason is FailureReason.NETWORK


def test_not_enough_space_fails_before_any_request(tmp_path: Path) -> None:
    requests: list[httpx.Request] = []
    entry = _entry()
    engine = _engine(
        tmp_path,
        entry,
        handler=lambda request: (
            requests.append(request) or httpx.Response(200, content=b"tiny")
        ),
        disk_free=100,
        disk_margin=97,
    )

    _failure(engine, FailureReason.NOT_ENOUGH_SPACE)
    assert requests == []


def test_resume_206_hashes_part_and_checks_requested_offset(tmp_path: Path) -> None:
    entry = _entry(sha256=hashlib.sha256(b"tiny").hexdigest())
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(
            206,
            headers={"Content-Range": "bytes 2-3/4"},
            content=b"ny",
        )

    engine = _engine(tmp_path, entry, handler=handler, disk_free=100, disk_margin=2)
    _final, part = _model_paths(engine, entry)
    part.parent.mkdir(parents=True)
    part.write_bytes(b"ti")

    status = _download(engine)

    assert status.state is ModelState.VERIFIED
    assert requests[0].headers["range"] == "bytes=2-"
    assert (part.parent / entry.filename).read_bytes() == b"tiny"
    assert not part.exists()


def test_requests_request_identity_encoding_on_every_hop(tmp_path: Path) -> None:
    entry = _entry()
    entry.download_url = "https://files.example.test/start"
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path == "/start":
            return httpx.Response(
                302, headers={"Location": "https://cdn.example.test/final"}
            )
        return httpx.Response(200, content=b"tiny")

    engine = _engine(tmp_path, entry, handler=handler)

    assert _download(engine).state is ModelState.UNVERIFIED
    assert len(requests) == 2
    assert all(request.headers["accept-encoding"] == "identity" for request in requests)


def test_encoded_response_is_refused_without_writing(tmp_path: Path) -> None:
    import gzip

    entry = _entry()
    engine = _engine(
        tmp_path,
        entry,
        handler=lambda _request: httpx.Response(
            200,
            headers={"Content-Encoding": "gzip"},
            content=gzip.compress(b"tiny"),
        ),
    )

    _failure(engine, FailureReason.HTTP_ERROR)
    final, part = _model_paths(engine, entry)
    assert not final.exists()
    assert not part.exists()


def test_encoded_redirect_is_followed_and_encoded_403_requires_login(
    tmp_path: Path,
) -> None:
    requests: list[httpx.Request] = []

    def redirect_handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path == "/start":
            return httpx.Response(
                302,
                headers={
                    "Location": "https://cdn.example.test/final",
                    "Content-Encoding": "gzip",
                },
            )
        return httpx.Response(200, content=b"tiny")

    entry = _entry()
    entry.download_url = "https://files.example.test/start"
    engine = _engine(tmp_path / "redirect", entry, handler=redirect_handler)
    assert _download(engine).state is ModelState.UNVERIFIED
    assert len(requests) == 2

    forbidden = _engine(
        tmp_path / "forbidden",
        _entry(),
        handler=lambda _request: httpx.Response(
            403,
            headers={"Content-Encoding": "gzip"},
            content=gzip.compress(b"not decoded"),
        ),
    )
    _failure(forbidden, FailureReason.LOGIN_REQUIRED)


def test_declared_content_length_is_checked_before_writing(tmp_path: Path) -> None:
    entry = _entry()
    engine = _engine(
        tmp_path,
        entry,
        handler=lambda _request: httpx.Response(
            200, headers={"Content-Length": "3"}, content=b"tiny"
        ),
    )
    _failure(engine, FailureReason.SIZE_MISMATCH)
    final, part = _model_paths(engine, entry)
    assert not final.exists()
    assert not part.exists()


def test_bad_content_length_keeps_existing_part(tmp_path: Path) -> None:
    entry = _entry()
    engine = _engine(
        tmp_path,
        entry,
        handler=lambda _request: httpx.Response(
            200, headers={"Content-Length": "3"}, content=b"tiny"
        ),
    )
    _final, part = _model_paths(engine, entry)
    part.parent.mkdir(parents=True)
    part.write_bytes(b"ti")

    _failure(engine, FailureReason.SIZE_MISMATCH)

    assert part.read_bytes() == b"ti"


def test_resume_rejects_bad_declared_length_before_writing(tmp_path: Path) -> None:
    entry = _entry()
    engine = _engine(
        tmp_path,
        entry,
        handler=lambda _request: httpx.Response(
            206,
            headers={"Content-Range": "bytes 2-3/4", "Content-Length": "1"},
            content=b"ny",
        ),
    )
    _final, part = _model_paths(engine, entry)
    part.parent.mkdir(parents=True)
    part.write_bytes(b"ti")

    _failure(engine, FailureReason.SIZE_MISMATCH)

    assert part.read_bytes() == b"ti"


def test_resume_accepts_unknown_content_range_total(tmp_path: Path) -> None:
    entry = _entry()
    engine = _engine(
        tmp_path,
        entry,
        handler=lambda _request: httpx.Response(
            206,
            headers={"Content-Range": "bytes 2-3/*"},
            content=b"ny",
        ),
    )
    _final, part = _model_paths(engine, entry)
    part.parent.mkdir(parents=True)
    part.write_bytes(b"ti")

    assert _download(engine).state is ModelState.UNVERIFIED


@pytest.mark.parametrize("content_range", ["bytes 2-2/4", "bytes 2-3/5"])
def test_resume_removes_part_when_range_describes_different_content(
    tmp_path: Path, content_range: str
) -> None:
    entry = _entry()
    engine = _engine(
        tmp_path,
        entry,
        handler=lambda _request: httpx.Response(
            206, headers={"Content-Range": content_range}, content=b"ny"
        ),
    )
    _final, part = _model_paths(engine, entry)
    part.parent.mkdir(parents=True)
    part.write_bytes(b"ti")

    _failure(engine, FailureReason.SIZE_MISMATCH)

    assert not part.exists()


def test_download_reads_raw_response_bytes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def decoded_bytes_are_not_used(*_args: Any, **_kwargs: Any) -> Any:
        raise AssertionError("download must consume raw response bytes")

    monkeypatch.setattr(httpx.Response, "iter_bytes", decoded_bytes_are_not_used)
    engine = _engine(
        tmp_path,
        _entry(),
        handler=lambda _request: httpx.Response(200, stream=httpx.ByteStream(b"tiny")),
    )

    assert _download(engine).state is ModelState.UNVERIFIED


def test_resume_200_restarts_from_zero(tmp_path: Path) -> None:
    entry = _entry()
    requests: list[httpx.Request] = []
    engine = _engine(
        tmp_path,
        entry,
        handler=lambda request: (
            requests.append(request) or httpx.Response(200, content=b"tiny")
        ),
    )
    _final, part = _model_paths(engine, entry)
    part.parent.mkdir(parents=True)
    part.write_bytes(b"old")

    status = _download(engine)

    assert status.state is ModelState.UNVERIFIED
    assert requests[0].headers["range"] == "bytes=3-"
    assert (part.parent / entry.filename).read_bytes() == b"tiny"
    assert not part.exists()


def test_complete_part_goes_directly_to_checks(tmp_path: Path) -> None:
    entry = _entry(sha256=hashlib.sha256(b"tiny").hexdigest())
    requests: list[httpx.Request] = []
    engine = _engine(
        tmp_path,
        entry,
        handler=lambda request: requests.append(request) or httpx.Response(416),
    )
    disk_checks: list[Path] = []
    engine.disk_margin = 100

    def track_disk_usage(path: str | os.PathLike[str]) -> Any:
        disk_checks.append(Path(path))
        return SimpleNamespace(free=0)

    engine.disk_usage = track_disk_usage
    _final, part = _model_paths(engine, entry)
    part.parent.mkdir(parents=True)
    part.write_bytes(b"tiny")

    assert _download(engine).state is ModelState.VERIFIED
    assert requests == []
    assert disk_checks == []
    assert (part.parent / entry.filename).read_bytes() == b"tiny"


def test_resume_416_incomplete_part_restarts_without_range(tmp_path: Path) -> None:
    entry = _entry()
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if len(requests) == 1:
            return httpx.Response(416)
        return httpx.Response(200, content=b"tiny")

    engine = _engine(tmp_path, entry, handler=handler)
    _final, part = _model_paths(engine, entry)
    part.parent.mkdir(parents=True)
    part.write_bytes(b"ti")

    assert _download(engine).state is ModelState.UNVERIFIED
    assert requests[0].headers["range"] == "bytes=2-"
    assert "range" not in requests[1].headers


def test_wrong_content_range_start_restarts_from_zero(tmp_path: Path) -> None:
    entry = _entry()
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if len(requests) == 1:
            return httpx.Response(
                206,
                headers={"Content-Range": "bytes 1-3/4"},
                content=b"iny",
            )
        return httpx.Response(200, content=b"tiny")

    engine = _engine(tmp_path, entry, handler=handler)
    _final, part = _model_paths(engine, entry)
    part.parent.mkdir(parents=True)
    part.write_bytes(b"ti")

    assert _download(engine).state is ModelState.UNVERIFIED
    assert requests[0].headers["range"] == "bytes=2-"
    assert "range" not in requests[1].headers


@pytest.mark.parametrize("body", [b"tin", b"toolong"])
def test_size_mismatch_removes_part_for_short_and_overlong_bodies(
    tmp_path: Path, body: bytes, monkeypatch: pytest.MonkeyPatch
) -> None:
    entry = _entry()
    engine = _engine(
        tmp_path,
        entry,
        handler=lambda _request: httpx.Response(200, content=body),
    )

    unlinked_sizes: list[int] = []
    real_unlink = engine._unlink_part

    def recording_unlink(path: Path) -> None:
        try:
            unlinked_sizes.append(path.stat().st_size)
        except FileNotFoundError:
            unlinked_sizes.append(0)
        real_unlink(path)

    monkeypatch.setattr(engine, "_unlink_part", recording_unlink)
    _failure(engine, FailureReason.SIZE_MISMATCH)
    final, part = _model_paths(engine, entry)
    assert not final.exists()
    assert not part.exists()
    if len(body) > entry.size:
        assert unlinked_sizes == []


def test_sha256_mismatch_removes_download_part_but_verify_keeps_file(
    tmp_path: Path,
) -> None:
    entry = _entry(sha256=hashlib.sha256(b"good").hexdigest())
    engine = _engine(
        tmp_path,
        entry,
        handler=lambda _request: httpx.Response(200, content=b"evil"),
    )

    _failure(engine, FailureReason.SHA256_MISMATCH)
    final, part = _model_paths(engine, entry)
    assert not final.exists()
    assert not part.exists()

    final.parent.mkdir(parents=True, exist_ok=True)
    final.write_bytes(b"evil")
    engine.start_verify(entry.filename)
    engine.wait(3)
    assert engine.status(entry.filename).reason is FailureReason.SHA256_MISMATCH
    assert final.read_bytes() == b"evil"
    assert engine.status(entry.filename).reason is FailureReason.SHA256_MISMATCH
    replacement = final.with_name("replacement.safetensors")
    replacement.write_bytes(b"good")
    os.replace(replacement, final)
    assert engine.status(entry.filename).state is ModelState.PRESENT


def test_write_failure_is_reported_without_exception_text(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    entry = _entry()
    real_open = os.open

    def failing_open(
        path: str | bytes | os.PathLike[str], flags: int, mode: int = 0o777
    ):
        if str(path).endswith(".part"):
            raise OSError(errno.EACCES, f"private token {TOKEN}")
        return real_open(path, flags, mode)

    monkeypatch.setattr(models_engine.os, "open", failing_open)
    engine = _engine(tmp_path, entry)

    _failure(engine, FailureReason.WRITE_FAILED)
    assert TOKEN not in repr(engine.status(entry.filename))


def test_atomic_replace_sets_file_and_directory_modes_and_creates_loras(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    entry = _entry("style.safetensors", kind="lora")
    engine = _engine(tmp_path, entry)
    replacements: list[tuple[Path, Path]] = []
    real_replace = os.replace

    def recording_replace(
        source: str | os.PathLike[str], destination: str | os.PathLike[str]
    ):
        replacements.append((Path(source), Path(destination)))
        source_modes.append(stat.S_IMODE(Path(source).stat().st_mode))
        return real_replace(source, destination)

    monkeypatch.setattr(models_engine.os, "replace", recording_replace)
    source_modes: list[int] = []
    old_umask = os.umask(0o077)
    try:
        status = _download(engine, entry.filename)
    finally:
        os.umask(old_umask)
    final, part = _model_paths(engine, entry)

    assert status.state is ModelState.UNVERIFIED
    assert replacements == [(part, final)]
    assert source_modes == [0o644]
    assert not part.exists()
    assert final.read_bytes() == b"tiny"
    assert stat.S_IMODE(final.stat().st_mode) == 0o644
    assert stat.S_IMODE(final.parent.stat().st_mode) == 0o755


def test_part_is_fsynced_before_atomic_replace(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    entry = _entry()
    engine = _engine(tmp_path, entry)
    events: list[str] = []
    real_fsync = os.fsync
    real_replace = os.replace

    def recording_fsync(descriptor: int) -> None:
        events.append("fsync")
        real_fsync(descriptor)

    def recording_replace(
        source: str | os.PathLike[str], destination: str | os.PathLike[str]
    ) -> None:
        events.append("replace")
        real_replace(source, destination)

    monkeypatch.setattr(models_engine.os, "fsync", recording_fsync)
    monkeypatch.setattr(models_engine.os, "replace", recording_replace)

    assert _download(engine).state is ModelState.UNVERIFIED

    assert events == ["fsync", "replace"]


def test_download_modes_hold_under_restrictive_umask(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    entry = _entry("style.safetensors", kind="lora")
    entered = threading.Event()
    release = threading.Event()

    class BlockingStream(httpx.SyncByteStream):
        def __iter__(self):
            yield b"ti"
            entered.set()
            assert release.wait(3)
            yield b"ny"

    engine = _engine(
        tmp_path,
        entry,
        handler=lambda _request: httpx.Response(200, stream=BlockingStream()),
    )
    chmod_calls: list[tuple[Path, int]] = []
    fchmod_modes: list[int] = []
    real_chmod = os.chmod
    real_fchmod = os.fchmod

    def recording_chmod(path: str | os.PathLike[str], mode: int) -> None:
        chmod_calls.append((Path(path), mode))
        real_chmod(path, mode)

    def recording_fchmod(descriptor: int, mode: int) -> None:
        fchmod_modes.append(mode)
        real_fchmod(descriptor, mode)

    monkeypatch.setattr(models_engine.os, "chmod", recording_chmod)
    monkeypatch.setattr(models_engine.os, "fchmod", recording_fchmod)
    final, part = _model_paths(engine, entry)
    old_umask = os.umask(0o077)
    try:
        engine.start_download(entry.filename)
        assert entered.wait(2)
        assert stat.S_IMODE(part.stat().st_mode) == 0o644
        assert stat.S_IMODE(final.parent.stat().st_mode) == 0o755
        release.set()
        engine.wait(3)
        status = engine.status(entry.filename)
        assert stat.S_IMODE(final.stat().st_mode) == 0o644
    finally:
        release.set()
        if engine.busy():
            engine.wait(3)
        os.umask(old_umask)

    assert status.state is ModelState.UNVERIFIED
    assert (final.parent, 0o755) in chmod_calls
    assert (final, 0o644) in chmod_calls
    assert fchmod_modes == [0o644]


@pytest.mark.parametrize("target", ["directory", "destination", "part"])
def test_symlink_paths_are_refused(tmp_path: Path, target: str) -> None:
    entry = _entry()
    engine = _engine(tmp_path, entry)
    root = engine.models_dir
    kind_dir = root / "checkpoints"
    outside = tmp_path / "outside"
    outside.mkdir()
    if target == "directory":
        root.mkdir()
        kind_dir.symlink_to(outside, target_is_directory=True)
    else:
        kind_dir.mkdir(parents=True)
        name = entry.filename if target == "destination" else f"{entry.filename}.part"
        inside_target = kind_dir / "inside-target"
        inside_target.write_bytes(b"tiny")
        (kind_dir / name).symlink_to(inside_target)

    status = _download(engine)
    assert status.state is ModelState.FAILED
    assert status.reason is FailureReason.UNSAFE_PATH


def test_resolved_path_outside_models_dir_is_refused(tmp_path: Path) -> None:
    entry = _entry()
    entry.filename = "../../escaped.safetensors"
    engine = _engine(tmp_path, entry)

    status = _download(engine, entry.filename)

    assert status.reason is FailureReason.UNSAFE_PATH
    assert not (tmp_path / "escaped.safetensors.part").exists()


def test_part_and_hash_opens_use_no_follow(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    entry = _entry(sha256=hashlib.sha256(b"tiny").hexdigest())
    engine = _engine(
        tmp_path,
        entry,
        handler=lambda _request: httpx.Response(
            206,
            headers={"Content-Range": "bytes 2-3/4"},
            content=b"ny",
        ),
    )
    _final, part = _model_paths(engine, entry)
    part.parent.mkdir(parents=True)
    part.write_bytes(b"ti")
    real_open = os.open
    observed: list[tuple[Path, int]] = []

    def recording_open(
        path: str | bytes | os.PathLike[str], flags: int, mode: int = 0o777
    ) -> int:
        observed.append((Path(path), flags))
        return real_open(path, flags, mode)

    monkeypatch.setattr(models_engine.os, "open", recording_open)
    no_follow = getattr(os, "O_NOFOLLOW", 0)

    assert no_follow
    assert _download(engine).state is ModelState.VERIFIED
    part_flags = [flags for path, flags in observed if path == part]
    assert any(flags & no_follow for flags in part_flags)
    assert any(
        flags & no_follow and flags & os.O_ACCMODE == os.O_RDONLY
        for flags in part_flags
    )
    assert any(
        flags & no_follow and flags & os.O_ACCMODE == os.O_WRONLY
        for flags in part_flags
    )


@pytest.mark.parametrize("operation", ["part", "hash"])
def test_symlink_swapped_before_open_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, operation: str
) -> None:
    entry = _entry(sha256=hashlib.sha256(b"tiny").hexdigest())
    engine = _engine(tmp_path, entry)
    final, part = _model_paths(engine, entry)
    if operation == "hash":
        final.parent.mkdir(parents=True)
        final.write_bytes(b"tiny")
    target = tmp_path / "outside.safetensors"
    target.write_bytes(b"tiny")
    real_open = os.open
    swapped = False

    def swap_before_open(
        path: str | bytes | os.PathLike[str], flags: int, mode: int = 0o777
    ) -> int:
        nonlocal swapped
        watched_path = final if operation == "hash" else part
        if Path(path) == watched_path and not swapped:
            swapped = True
            try:
                watched_path.unlink()
            except FileNotFoundError:
                pass
            watched_path.symlink_to(target)
        return real_open(path, flags, mode)

    monkeypatch.setattr(models_engine.os, "open", swap_before_open)
    if operation == "hash":
        engine.start_verify(entry.filename)
        engine.wait(3)
        status = engine.status(entry.filename)
    else:
        status = _download(engine)

    assert swapped
    assert status.reason is FailureReason.UNSAFE_PATH


def test_unsupported_kind_fails_closed(tmp_path: Path) -> None:
    entry = _entry()
    entry.kind = "vae"
    engine = _engine(tmp_path, entry)

    _failure(engine, FailureReason.UNSUPPORTED_KIND)
    assert not engine.models_dir.exists()


def test_download_auth_is_removed_on_cross_host_redirect_and_host_match_is_exact(
    tmp_path: Path,
) -> None:
    entry = _entry(download_auth="token")
    entry.download_url = "https://files.example.test/start"
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path == "/start":
            return httpx.Response(
                302,
                headers={"Location": "https://files.example.test.evil.test/final"},
            )
        return httpx.Response(200, content=b"tiny")

    engine = _engine(tmp_path, entry, handler=handler, token=TOKEN)
    assert _download(engine).state is ModelState.UNVERIFIED
    assert requests[0].headers["authorization"] == f"Bearer {TOKEN}"
    assert "authorization" not in requests[1].headers


@pytest.mark.parametrize(
    "target_host",
    ["files.example.test.evil.test", "evil-files.example.test"],
)
def test_token_never_uses_prefix_or_suffix_hostname_match(
    tmp_path: Path, target_host: str
) -> None:
    entry = _entry(download_auth="token")
    entry.download_url = "https://files.example.test/start"
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.host == "files.example.test":
            return httpx.Response(
                302, headers={"Location": f"https://{target_host}/final"}
            )
        return httpx.Response(200, content=b"tiny")

    engine = _engine(tmp_path, entry, handler=handler, token=TOKEN)
    assert _download(engine).state is ModelState.UNVERIFIED
    assert requests[0].headers["authorization"] == f"Bearer {TOKEN}"
    assert "authorization" not in requests[1].headers


def test_token_host_comparison_ignores_case_and_refuses_a_different_port(
    tmp_path: Path,
) -> None:
    entry = _entry(download_auth="token")
    entry.download_url = "https://FILES.example.test:8443/start"
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path == "/start":
            return httpx.Response(
                302, headers={"Location": "https://files.example.test:9443/middle"}
            )
        if request.url.path == "/middle":
            return httpx.Response(
                302, headers={"Location": "https://files.example.test:8443/final"}
            )
        return httpx.Response(200, content=b"tiny")

    engine = _engine(tmp_path, entry, handler=handler, token=TOKEN)
    assert _download(engine).state is ModelState.UNVERIFIED
    assert [request.url.port for request in requests] == [8443, 9443, 8443]
    assert requests[0].headers["authorization"] == f"Bearer {TOKEN}"
    assert "authorization" not in requests[1].headers
    assert requests[2].headers["authorization"] == f"Bearer {TOKEN}"

    default_port_entry = _entry("default-port.safetensors", download_auth="token")
    default_port_entry.download_url = "https://FILES.example.test/default"
    default_port_requests: list[httpx.Request] = []

    def explicit_default_port_handler(request: httpx.Request) -> httpx.Response:
        default_port_requests.append(request)
        if request.url.path == "/default":
            return httpx.Response(
                302,
                headers={"Location": "https://files.example.test:443/final"},
            )
        return httpx.Response(200, content=b"tiny")

    default_port_engine = _engine(
        tmp_path / "default-port",
        default_port_entry,
        handler=explicit_default_port_handler,
        token=TOKEN,
    )
    assert (
        _download(default_port_engine, default_port_entry.filename).state
        is ModelState.UNVERIFIED
    )
    assert all(
        request.headers["authorization"] == f"Bearer {TOKEN}"
        for request in default_port_requests
    )


def test_download_uses_token_snapshot_taken_at_start(
    tmp_path: Path,
) -> None:
    entered = threading.Event()
    release = threading.Event()
    requests: list[httpx.Request] = []
    entry = _entry(download_auth="token")
    engine = _engine(
        tmp_path,
        entry,
        token=TOKEN,
        handler=lambda request: (
            requests.append(request) or httpx.Response(200, content=b"tiny")
        ),
    )

    def blocked_disk_usage(_path: str | os.PathLike[str]) -> Any:
        entered.set()
        assert release.wait(3)
        return SimpleNamespace(free=10**12)

    engine.disk_usage = blocked_disk_usage
    engine.start_download(entry.filename)
    assert entered.wait(2)
    engine._token = "replacement-token"
    release.set()
    engine.wait(3)

    assert engine.status(entry.filename).state is ModelState.UNVERIFIED
    assert requests[0].headers["authorization"] == f"Bearer {TOKEN}"


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://files.example.test/file",
        "https://10.0.0.1/file",
        "https://127.0.0.1/file",
        "https://169.254.1.1/file",
        "https://[::1]/file",
        "https://user:pass@files.example.test/file",
        "https://localhost/file",
    ],
)
def test_unsafe_initial_urls_are_refused(tmp_path: Path, bad_url: str) -> None:
    entry = _entry()
    requests: list[httpx.Request] = []
    entry.download_url = bad_url
    handler = lambda request: (
        requests.append(request) or httpx.Response(200, content=b"tiny")
    )
    engine = _engine(tmp_path, entry, handler=handler)

    _failure(engine, FailureReason.REDIRECT_REFUSED)
    assert requests == []


def test_global_ip_literal_is_refused_before_request(tmp_path: Path) -> None:
    entry = _entry()
    entry.download_url = "https://8.8.8.8/model.safetensors"
    requests: list[httpx.Request] = []
    engine = _engine(
        tmp_path,
        entry,
        handler=lambda request: (
            requests.append(request) or httpx.Response(200, content=b"tiny")
        ),
    )

    _failure(engine, FailureReason.REDIRECT_REFUSED)

    assert requests == []


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://files.example.test/file",
        "https://10.0.0.1/file",
        "https://127.0.0.1/file",
        "https://169.254.1.1/file",
        "https://[::1]/file",
        "https://user:pass@files.example.test/file",
        "https://localhost/file",
    ],
)
def test_unsafe_redirect_urls_are_refused_before_following(
    tmp_path: Path, bad_url: str
) -> None:
    entry = _entry()
    entry.download_url = "https://files.example.test/start"
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(302, headers={"Location": bad_url})

    engine = _engine(tmp_path, entry, handler=handler)

    _failure(engine, FailureReason.REDIRECT_REFUSED)
    assert len(requests) == 1


@pytest.mark.parametrize("bad_host", UNSAFE_DOWNLOAD_HOSTS)
def test_unsafe_initial_dns_hosts_are_refused_before_request(
    tmp_path: Path, bad_host: str
) -> None:
    entry = _entry()
    entry.download_url = f"https://{bad_host}/file"
    requests: list[httpx.Request] = []
    engine = _engine(
        tmp_path,
        entry,
        handler=lambda request: (
            requests.append(request) or httpx.Response(200, content=b"tiny")
        ),
    )

    _failure(engine, FailureReason.REDIRECT_REFUSED)
    assert requests == []


@pytest.mark.parametrize("bad_host", UNSAFE_DOWNLOAD_HOSTS)
def test_unsafe_redirect_dns_hosts_are_refused_before_following(
    tmp_path: Path, bad_host: str
) -> None:
    entry = _entry()
    entry.download_url = "https://files.example.test/start"
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(302, headers={"Location": f"https://{bad_host}/file"})

    engine = _engine(tmp_path, entry, handler=handler)

    _failure(engine, FailureReason.REDIRECT_REFUSED)
    assert len(requests) == 1


@pytest.mark.parametrize("host", ["FILES.Example.TEST", "files.xn--p1ai"])
@pytest.mark.parametrize("as_redirect", [False, True])
def test_valid_dns_hosts_are_accepted(
    tmp_path: Path, host: str, as_redirect: bool
) -> None:
    entry = _entry()
    entry.download_url = (
        "https://files.example.test/start" if as_redirect else f"https://{host}/file"
    )
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if as_redirect and request.url.path == "/start":
            return httpx.Response(302, headers={"Location": f"https://{host}/file"})
        return httpx.Response(200, content=b"tiny")

    engine = _engine(tmp_path, entry, handler=handler)

    assert _download(engine).state is ModelState.UNVERIFIED
    assert len(requests) == (2 if as_redirect else 1)


def test_sixth_redirect_hop_is_refused(tmp_path: Path) -> None:
    entry = _entry()
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        hop = int(request.url.path.removeprefix("/hop"))
        return httpx.Response(302, headers={"Location": f"/hop{hop + 1}"})

    entry.download_url = "https://files.example.test/hop0"
    engine = _engine(tmp_path, entry, handler=handler)

    _failure(engine, FailureReason.TOO_MANY_REDIRECTS)
    assert len(requests) == 5


def test_relative_redirect_location_is_resolved(tmp_path: Path) -> None:
    entry = _entry()
    entry.download_url = "https://files.example.test/dir/start"
    requests: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if request.url.path.endswith("/start"):
            return httpx.Response(302, headers={"Location": "../model"})
        return httpx.Response(200, content=b"tiny")

    engine = _engine(tmp_path, entry, handler=handler)

    assert _download(engine).state is ModelState.UNVERIFIED
    assert [str(request.url) for request in requests] == [
        "https://files.example.test/dir/start",
        "https://files.example.test/model",
    ]


def test_engine_disables_library_redirect_following(tmp_path: Path) -> None:
    observed: list[bool | None] = []
    transport = httpx.MockTransport(
        lambda _request: httpx.Response(200, stream=httpx.ByteStream(b"tiny"))
    )

    class RedirectRecordingClient(httpx.Client):
        def stream(self, method: str, url: str, **kwargs: Any):
            observed.append(kwargs.get("follow_redirects"))
            return super().stream(method, url, **kwargs)

    entry = _entry()
    engine = _engine(
        tmp_path,
        entry,
        client_factory=lambda: RedirectRecordingClient(
            transport=transport, follow_redirects=False
        ),
    )

    assert _download(engine).state is ModelState.UNVERIFIED
    assert observed == [False]


def test_globally_routable_ip_literal_is_refused(tmp_path: Path) -> None:
    entry = _entry()
    entry.download_url = "https://8.8.8.8/model"
    requests: list[httpx.Request] = []
    engine = _engine(
        tmp_path,
        entry,
        handler=lambda request: (
            requests.append(request) or httpx.Response(200, content=b"tiny")
        ),
    )

    _failure(engine, FailureReason.REDIRECT_REFUSED)
    assert requests == []


def test_cancel_keeps_or_discards_partial_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(models_engine, "CHUNK_SIZE", 2)

    for discard in (False, True):
        entered = threading.Event()
        release = threading.Event()

        class BlockingStream(httpx.SyncByteStream):
            def __init__(
                self, start_event: threading.Event, release_event: threading.Event
            ):
                self.start_event = start_event
                self.release_event = release_event

            def __iter__(self):
                yield b"ti"
                self.start_event.set()
                assert self.release_event.wait(3)
                yield b"ny"

        entry = _entry(f"cancel-{discard}.safetensors")

        def handler(
            _request: httpx.Request,
            start_event: threading.Event = entered,
            release_event: threading.Event = release,
        ) -> httpx.Response:
            return httpx.Response(
                200, stream=BlockingStream(start_event, release_event)
            )

        engine = _engine(
            tmp_path / str(discard),
            entry,
            handler=handler,
        )
        engine.start_download(entry.filename)
        assert entered.wait(2)
        engine.cancel(discard=discard)
        release.set()
        engine.wait(3)

        final, part = _model_paths(engine, entry)
        status = engine.status(entry.filename)
        assert status.state is ModelState.FAILED
        assert status.reason is FailureReason.CANCELLED
        assert not final.exists()
        assert part.exists() is (not discard)
        if part.exists():
            assert part.read_bytes() == b"ti"


def test_cancelled_verify_returns_to_file_state_without_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    entry = _entry(sha256=hashlib.sha256(b"tiny").hexdigest())
    engine = _engine(tmp_path, entry)
    final, _part = _model_paths(engine, entry)
    final.parent.mkdir(parents=True)
    final.write_bytes(b"tiny")
    entered = threading.Event()
    release = threading.Event()
    original_verify = engine._verify

    def held_verify(model_entry, cancel_event) -> None:
        entered.set()
        assert release.wait(3)
        original_verify(model_entry, cancel_event)

    monkeypatch.setattr(engine, "_verify", held_verify)
    engine.start_verify(entry.filename)
    assert entered.wait(2)
    engine.cancel()
    release.set()
    engine.wait(3)

    status = engine.status(entry.filename)
    assert status.state is ModelState.PRESENT
    assert status.reason is None
    assert final.read_bytes() == b"tiny"


def test_verify_success_mismatch_null_hash_and_cache_invalidation(
    tmp_path: Path,
) -> None:
    digest = hashlib.sha256(b"tiny").hexdigest()
    entry = _entry(sha256=digest)
    engine = _engine(tmp_path, entry)
    final, part = _model_paths(engine, entry)
    final.parent.mkdir(parents=True)
    final.write_bytes(b"tiny")
    part.write_bytes(b"stale")
    assert engine.status(entry.filename).state is ModelState.PRESENT
    engine.start_verify(entry.filename)
    engine.wait(3)
    assert engine.status(entry.filename).state is ModelState.VERIFIED
    assert not part.exists()

    old = final.stat()
    final.write_bytes(b"evil")
    os.utime(final, ns=(old.st_atime_ns, old.st_mtime_ns + 1_000_000))
    assert engine.status(entry.filename).state is ModelState.PRESENT
    engine.start_verify(entry.filename)
    engine.wait(3)
    assert engine.status(entry.filename).reason is FailureReason.SHA256_MISMATCH
    assert final.read_bytes() == b"evil"

    null_hash = _entry("null-hash.safetensors", sha256=None)
    null_engine = _engine(tmp_path / "null", null_hash)
    null_final, null_part = _model_paths(null_engine, null_hash)
    null_final.parent.mkdir(parents=True)
    null_final.write_bytes(b"tiny")
    null_part.write_bytes(b"stale")
    null_engine.start_verify(null_hash.filename)
    null_engine.wait(3)
    assert null_engine.status(null_hash.filename).state is ModelState.UNVERIFIED
    assert not null_part.exists()


def test_verified_cache_invalidates_same_size_same_mtime_inode_replacement(
    tmp_path: Path,
) -> None:
    entry = _entry(sha256=hashlib.sha256(b"tiny").hexdigest())
    engine = _engine(tmp_path, entry)
    final, _part = _model_paths(engine, entry)
    final.parent.mkdir(parents=True)
    final.write_bytes(b"tiny")
    engine.start_verify(entry.filename)
    engine.wait(3)
    assert engine.status(entry.filename).state is ModelState.VERIFIED

    old_info = final.stat()
    old_key = engine._cache_key(final, old_info)
    assert old_key[3] == old_info.st_ino
    assert old_key[4] == old_info.st_ctime_ns
    replacement = final.with_name("replacement.safetensors")
    replacement.write_bytes(b"tiny")
    os.utime(replacement, ns=(old_info.st_atime_ns, old_info.st_mtime_ns))
    assert replacement.stat().st_ino != old_info.st_ino
    os.replace(replacement, final)

    new_info = final.stat()
    new_key = engine._cache_key(final, new_info)
    assert new_info.st_size == old_info.st_size
    assert new_info.st_mtime_ns == old_info.st_mtime_ns
    assert new_info.st_ino != old_info.st_ino
    assert old_key[3] != new_key[3]
    assert old_key[4] != new_key[4]
    assert engine.status(entry.filename).state is ModelState.PRESENT


def test_cancel_without_running_operation_is_noop(tmp_path: Path) -> None:
    entry = _entry(download_url=None)
    engine = _engine(tmp_path, entry)
    engine.cancel()
    engine.cancel(discard=True)
    assert not engine.busy()
    assert engine.status(entry.filename).state is ModelState.MISSING


@pytest.mark.parametrize(
    "case",
    CASES,
    ids=lambda case: case["name"],
)
def test_engine_matches_shared_download_cases(
    tmp_path: Path, case: dict[str, Any]
) -> None:
    row = case["row"]
    expected = case["engine"]
    if expected.get("reason") == "invalid_download_url":
        with pytest.raises(ValidationError, match="download_url must be"):
            _entry(
                row["filename"],
                kind=row["kind"],
                download_url=row["download_url"],
                download_auth=row["download_auth"],
            )
        return
    entry = _entry(
        row["filename"],
        kind=row["kind"],
        download_url=row["download_url"],
        download_auth=row["download_auth"],
    )
    requests: list[httpx.Request] = []
    origin_url = httpx.URL(row["download_url"]) if row["download_url"] else None
    origin_host = origin_url.host if origin_url else None
    origin_port = (origin_url.port or 443) if origin_url else None

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        if case.get("http_status") is not None:
            return httpx.Response(int(case["http_status"]))
        redirect_urls = case.get("engine_redirects", [])
        if len(requests) <= len(redirect_urls):
            return httpx.Response(
                302, headers={"Location": redirect_urls[len(requests) - 1]}
            )
        return httpx.Response(200, content=b"tiny")

    engine = _engine(
        tmp_path,
        entry,
        handler=handler,
        token=case.get("token", "shared-case-token" if case["token_set"] else None),
    )
    status = _download(engine, entry.filename)

    if expected["result"] == "download":
        assert status.state is ModelState.UNVERIFIED
        assert requests[0].url == httpx.URL(expected["url"])
    else:
        assert status.state is ModelState.FAILED
        expected_reason = expected.get("reason")
        assert status.reason is (
            FailureReason(expected_reason)
            if expected_reason is not None
            else FailureReason.NEEDS_TOKEN
            if expected["credential"] == "refused"
            else FailureReason.NO_DOWNLOAD_URL
        )
    if expected.get("not_applicable"):
        assert expected.get("not_applicable_reason")
        assert status.reason is FailureReason.LOGIN_REQUIRED
    if expected["credential"] == "sent":
        for request in requests:
            same_origin = (
                request.url.host.casefold() == origin_host.casefold()
                and (request.url.port or 443) == origin_port
            )
            if same_origin:
                assert request.headers["authorization"] == "Bearer shared-case-token"
            else:
                assert "authorization" not in request.headers
        if case.get("http_status") is not None:
            assert len(requests) == 1
        elif expected.get("request_count") is not None:
            assert len(requests) == expected["request_count"]
        elif case.get("engine_redirects"):
            assert len(requests) == len(case["engine_redirects"]) + 1
    elif expected["credential"] == "none":
        assert all("authorization" not in request.headers for request in requests)
    else:
        assert requests == []


def test_quiet_logging_hides_token_and_signed_url_path(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    configure_quiet_logging()
    assert logging.getLogger("httpx").level == logging.WARNING
    assert logging.getLogger("httpcore").level == logging.WARNING
    secret_path = "/signed-private-model-path"
    entry = _entry(download_auth="token")
    entry.download_url = f"https://files.example.test{secret_path}?signature=hidden"
    engine = _engine(
        tmp_path,
        entry,
        token=TOKEN,
        handler=lambda _request: httpx.Response(200, content=b"tiny"),
    )

    with caplog.at_level(logging.DEBUG):
        assert _download(engine).state is ModelState.UNVERIFIED

    messages = "\n".join(record.getMessage() for record in caplog.records)
    assert TOKEN not in messages
    assert secret_path not in messages


def test_default_client_factory_uses_explicit_timeouts() -> None:
    client = models_engine._default_client_factory()
    try:
        assert client.timeout == httpx.Timeout(
            connect=10.0, read=60.0, write=30.0, pool=10.0
        )
        assert client.follow_redirects is False
        assert client._trust_env is True
    finally:
        client.close()


@pytest.mark.parametrize("failure_site", ["worker", "client_factory"])
def test_unexpected_errors_log_class_without_message(
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
    monkeypatch: pytest.MonkeyPatch,
    failure_site: str,
) -> None:
    entry = _entry(sha256=hashlib.sha256(b"tiny").hexdigest())
    if failure_site == "client_factory":

        def broken_factory() -> httpx.Client:
            raise RuntimeError("private URL and token")

        engine = _engine(tmp_path, entry, client_factory=broken_factory)
        operation = lambda: _download(engine)
    else:
        engine = _engine(tmp_path, entry)
        final, _part = _model_paths(engine, entry)
        final.parent.mkdir(parents=True)
        final.write_bytes(b"tiny")

        def broken_verify(*_args: Any, **_kwargs: Any) -> None:
            raise RuntimeError("private URL and token")

        monkeypatch.setattr(engine, "_verify", broken_verify)

        def operation() -> Any:
            engine.start_verify(entry.filename)
            engine.wait(3)
            return engine.status(entry.filename)

    with caplog.at_level(logging.WARNING, logger="waifu_api.models_engine"):
        status = operation()

    assert status.state is ModelState.FAILED
    assert any(
        record.name == "waifu_api.models_engine"
        and "RuntimeError" in record.getMessage()
        for record in caplog.records
    )
    messages = "\n".join(record.getMessage() for record in caplog.records)
    assert "private URL and token" not in messages
