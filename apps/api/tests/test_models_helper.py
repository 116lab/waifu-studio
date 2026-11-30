import hashlib
import logging
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
import yaml
from fastapi.testclient import TestClient
from waifu_api import models_engine, models_helper
from waifu_api.models_engine import FailureReason, ModelsEngine, ModelState
from waifu_api.models_lock import ModelLockEntry, ModelsLock, load_effective_lock

ADMIN_TOKEN = "helper-admin-token-that-is-long-enough"
MODEL_TOKEN = "private-model-download-token"
LOCK_DIGEST = hashlib.sha256(b"models lock bytes").hexdigest()
ROW_KEYS = {
    "filename",
    "kind",
    "size",
    "state",
    "operation",
    "lock_digest",
    "bytes_done",
    "total",
    "reason",
    "needs_token",
    "downloadable",
}
ROUTES = [
    ("GET", "/models"),
    ("GET", "/models/tiny.safetensors"),
    ("POST", "/models/tiny.safetensors/download"),
    ("POST", "/models/tiny.safetensors/verify"),
    ("POST", "/models/cancel"),
]


def _entry(
    filename: str = "tiny.safetensors",
    *,
    kind: str = "checkpoint",
    download_url: str | None = "https://files.example.test/tiny.safetensors",
    download_auth: str | None = None,
    sha256: str | None = None,
) -> ModelLockEntry:
    return ModelLockEntry(
        filename=filename,
        kind=kind,
        size=4,
        sha256=sha256,
        source_url="https://cards.example.test/model",
        download_url=download_url,
        download_auth=download_auth,
        license="test",
        min_vram=1,
        tested_on=[],
        required_by=[],
    )


def _engine(
    tmp_path: Path,
    entries: list[ModelLockEntry] | None = None,
    handler: Any | None = None,
    *,
    model_token: str | None = MODEL_TOKEN,
    clock: Any = time.monotonic,
) -> ModelsEngine:
    entries = entries or [_entry()]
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

    return ModelsEngine(
        ModelsLock(models=entries),
        tmp_path / "models",
        token=model_token,
        client_factory=lambda: httpx.Client(
            transport=httpx.MockTransport(streaming_handler),
            follow_redirects=False,
        ),
        disk_usage=lambda _path: SimpleNamespace(free=10**12),
        disk_margin=0,
        clock=clock,
    )


def _app(engine: ModelsEngine, token: str | None = ADMIN_TOKEN, clock=lambda: 0.0):
    return models_helper.create_helper_app(
        engine, lock_digest=LOCK_DIGEST, token=token, clock=clock
    )


def _headers(token: str = ADMIN_TOKEN) -> dict[str, str]:
    return {"X-Admin-Token": token, "X-Lock-Digest": LOCK_DIGEST}


@pytest.mark.parametrize(("method", "path"), ROUTES)
@pytest.mark.parametrize(
    ("configured", "accepted"),
    [
        (None, False),
        ("", False),
        ("x" * 23, False),
        ("é" * 24, False),
        (f" {ADMIN_TOKEN} ", True),
    ],
)
def test_admin_token_configuration_is_checked_on_every_route(
    tmp_path: Path,
    method: str,
    path: str,
    configured: str | None,
    accepted: bool,
) -> None:
    engine = _engine(tmp_path)
    app = _app(engine, configured)
    header_token = configured.strip() if accepted else ADMIN_TOKEN
    with TestClient(app) as client:
        response = client.request(method, path, headers=_headers(header_token))
    engine.wait(3)
    if accepted:
        assert response.status_code in {200, 202, 409}
    else:
        assert response.status_code == 403
        assert response.json() == {
            "detail": "admin token is not configured",
            "code": "admin_token_not_configured",
        }


@pytest.mark.parametrize(("method", "path"), ROUTES)
@pytest.mark.parametrize(
    "headers",
    [
        {},
        {"X-Admin-Token": "wrong-helper-token"},
        [
            ("X-Admin-Token", ADMIN_TOKEN),
            ("X-Admin-Token", ADMIN_TOKEN),
        ],
    ],
    ids=["missing", "wrong", "duplicate"],
)
def test_missing_wrong_and_duplicate_headers_are_rejected_on_every_route(
    tmp_path: Path, method: str, path: str, headers: Any
) -> None:
    engine = _engine(tmp_path)
    with TestClient(_app(engine)) as client:
        response = client.request(method, path, headers=headers)
    assert response.status_code == 403
    assert response.json() == {"detail": "forbidden", "code": "forbidden"}


def test_helper_token_check_does_not_check_host_or_origin(tmp_path: Path) -> None:
    engine = _engine(tmp_path)
    with TestClient(_app(engine)) as client:
        response = client.get(
            "/models",
            headers={
                "X-Admin-Token": ADMIN_TOKEN,
                "Host": "other.container:8188",
                "Origin": "https://other.example.test",
            },
        )
    assert response.status_code == 200


def test_routes_return_only_the_whitelisted_row_and_lock_digest(tmp_path: Path) -> None:
    secret_url = "https://files.example.test/tiny.safetensors?sig=url-secret-value"
    entry = _entry(download_url=secret_url, download_auth="token")
    unsupported = _entry(
        "vae.safetensors",
        kind="vae",
        download_url="https://files.example.test/vae.safetensors",
    )
    engine = _engine(tmp_path, [entry, unsupported])
    with TestClient(_app(engine)) as client:
        listing = client.get("/models", headers=_headers())
        row = client.get("/models/tiny.safetensors", headers=_headers())
    assert listing.json()["lock_digest"] == LOCK_DIGEST
    assert set(listing.json()["models"][0]) == ROW_KEYS
    assert set(row.json()) == ROW_KEYS
    assert row.json()["size"] == 4
    assert row.json()["needs_token"] is True
    assert row.json()["downloadable"] is True
    assert listing.json()["models"][1]["downloadable"] is False
    body = listing.text + row.text
    for forbidden in (
        "download_url",
        "sha256",
        "download_auth",
        secret_url,
        "url-secret-value",
        MODEL_TOKEN,
    ):
        assert forbidden not in body


@pytest.mark.parametrize(
    "path",
    [
        "/models/not-in-lock",
        "/models/..%2Fx",
        "/models/a%2Fb",
        "/models/a/b",
    ],
)
def test_unknown_and_path_like_names_are_not_models(tmp_path: Path, path: str) -> None:
    engine = _engine(tmp_path)
    with TestClient(_app(engine)) as client:
        response = client.get(path, headers={"X-Admin-Token": ADMIN_TOKEN})
    assert response.status_code == 404
    assert response.json() == {"detail": "unknown model", "code": "unknown_model"}


def test_download_runs_through_the_engine_and_returns_closed_state_values(
    tmp_path: Path,
) -> None:
    engine = _engine(tmp_path, [_entry(sha256=hashlib.sha256(b"tiny").hexdigest())])
    with TestClient(_app(engine)) as client:
        response = client.post(
            "/models/tiny.safetensors/download",
            headers=_headers(),
        )
        engine.wait(3)
        row = client.get("/models/tiny.safetensors", headers=_headers()).json()
    assert response.status_code == 202
    assert row["state"] == ModelState.VERIFIED.value
    assert row["reason"] is None


def test_download_and_verify_conflicts_are_single_flight(tmp_path: Path) -> None:
    entered = threading.Event()
    release = threading.Event()

    class HeldStream(httpx.SyncByteStream):
        def __iter__(self):
            yield b"ti"
            entered.set()
            assert release.wait(3)
            yield b"ny"

    engine = _engine(
        tmp_path,
        [_entry(), _entry("second.safetensors")],
        lambda request: httpx.Response(200, stream=HeldStream(), request=request),
    )
    with TestClient(_app(engine)) as client:
        started = client.post(
            "/models/tiny.safetensors/download",
            headers=_headers(),
        )
        assert entered.wait(2)
        progress = client.get("/models/tiny.safetensors", headers=_headers()).json()
        conflict = client.post(
            "/models/second.safetensors/verify",
            headers=_headers(),
        )
        release.set()
        engine.wait(3)
    assert started.status_code == 202
    assert progress["state"] == ModelState.DOWNLOADING.value
    assert progress["operation"] == "download"
    assert conflict.status_code == 409
    assert conflict.json() == {"detail": "busy", "code": "model_busy"}


def test_already_present_download_returns_409(tmp_path: Path) -> None:
    entry = _entry()
    engine = _engine(tmp_path, [entry])
    destination = engine.models_dir / "checkpoints" / entry.filename
    destination.parent.mkdir(parents=True)
    destination.write_bytes(b"tiny")
    with TestClient(_app(engine)) as client:
        response = client.post(
            "/models/tiny.safetensors/download",
            headers=_headers(),
        )
    assert response.status_code == 409
    assert response.json() == {
        "detail": "already_present",
        "code": "model_already_present",
    }


@pytest.mark.parametrize(("discard", "part_remains"), [(False, True), (True, False)])
def test_cancel_keeps_or_discards_the_engine_part(
    tmp_path: Path, discard: bool, part_remains: bool
) -> None:
    entered = threading.Event()
    release = threading.Event()

    class HeldStream(httpx.SyncByteStream):
        def __iter__(self):
            yield b"ti"
            entered.set()
            assert release.wait(3)
            yield b"ny"

    entry = _entry()
    engine = _engine(
        tmp_path,
        [entry],
        lambda request: httpx.Response(200, stream=HeldStream(), request=request),
    )
    with TestClient(_app(engine)) as client:
        client.post(
            "/models/tiny.safetensors/download",
            headers=_headers(),
        )
        assert entered.wait(2)
        cancelled = client.post(
            f"/models/cancel?discard={str(discard).lower()}",
            headers=_headers(),
        )
        release.set()
        engine.wait(3)
    part = engine.models_dir / "checkpoints" / f"{entry.filename}.part"
    assert cancelled.status_code == 200
    assert cancelled.json() == {"cancelled": True}
    assert part.exists() is part_remains
    with TestClient(_app(engine)) as client:
        noop = client.post("/models/cancel", headers=_headers())
    assert noop.json() == {"cancelled": False}


def test_shutdown_cancels_and_waits_for_an_active_download(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(models_engine, "CHUNK_SIZE", 2)
    entered = threading.Event()
    release = threading.Event()

    class HeldStream(httpx.SyncByteStream):
        def __iter__(self):
            yield b"ti"
            entered.set()
            assert release.wait(3)
            yield b"ny"

    entry = _entry()
    engine = _engine(
        tmp_path,
        [entry],
        lambda request: httpx.Response(200, stream=HeldStream(), request=request),
    )
    original_cancel = engine.cancel
    original_wait = engine.wait
    cancel_calls: list[bool] = []
    wait_calls: list[float | None] = []

    def cancel_and_release(discard: bool = False) -> None:
        cancel_calls.append(discard)
        original_cancel(discard=discard)
        release.set()

    def recording_wait(timeout: float | None = None) -> None:
        wait_calls.append(timeout)
        original_wait(timeout=timeout)

    monkeypatch.setattr(engine, "cancel", cancel_and_release)
    monkeypatch.setattr(engine, "wait", recording_wait)

    with TestClient(_app(engine)) as client:
        response = client.post(
            "/models/tiny.safetensors/download",
            headers=_headers(),
        )
        assert response.status_code == 202
        assert entered.wait(2)
        deadline = time.monotonic() + 2
        while (
            engine.status(entry.filename).bytes_done != 2
            and time.monotonic() < deadline
        ):
            time.sleep(0.01)
        assert engine.status(entry.filename).bytes_done == 2

    part = engine.models_dir / "checkpoints" / f"{entry.filename}.part"
    status = engine.status(entry.filename)
    assert cancel_calls == [False]
    assert wait_calls == [10]
    assert not engine.busy()
    assert part.read_bytes() == b"ti"
    assert status.state is ModelState.FAILED
    assert status.reason is FailureReason.CANCELLED


def test_shutdown_with_no_active_operation_is_a_noop(tmp_path: Path) -> None:
    engine = _engine(tmp_path)
    with TestClient(_app(engine)):
        pass
    status = engine.status("tiny.safetensors")
    assert not engine.busy()
    assert status.state is ModelState.MISSING
    assert status.reason is None


def test_shutdown_wait_is_bounded_when_worker_ignores_cancel() -> None:
    class StubbornEngine:
        def __init__(self) -> None:
            self.lock = ModelsLock(models=[])
            self.calls: list[tuple[str, bool | float | None]] = []

        def cancel(self, discard: bool = False) -> None:
            self.calls.append(("cancel", discard))

        def wait(self, timeout: float | None = None) -> None:
            # Returns as a join whose timeout ran out: the worker ignored the cancel.
            # The bound is the timeout passed here, not the wall clock, which on a
            # loaded machine also counts the test client's own start and stop.
            # test_models_engine.py holds the real wait to that timeout.
            self.calls.append(("wait", timeout))

    engine = StubbornEngine()
    with TestClient(_app(engine)):  # type: ignore[arg-type]
        pass
    assert engine.calls == [("cancel", False), ("wait", 10)]


def test_verify_route_verifies_an_existing_file(tmp_path: Path) -> None:
    entry = _entry(sha256=hashlib.sha256(b"tiny").hexdigest())
    engine = _engine(tmp_path, [entry])
    destination = engine.models_dir / "checkpoints" / entry.filename
    destination.parent.mkdir(parents=True)
    destination.write_bytes(b"tiny")
    with TestClient(_app(engine)) as client:
        response = client.post(
            f"/models/{entry.filename}/verify",
            headers=_headers(),
        )
        engine.wait(3)
        row = client.get(f"/models/{entry.filename}", headers=_headers()).json()
    assert response.status_code == 202
    assert row["state"] == ModelState.VERIFIED.value


def test_cancelled_verify_helper_row_shows_file_state_without_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    entry = _entry(sha256=hashlib.sha256(b"tiny").hexdigest())
    engine = _engine(tmp_path, [entry])
    destination = engine.models_dir / "checkpoints" / entry.filename
    destination.parent.mkdir(parents=True)
    destination.write_bytes(b"tiny")
    entered = threading.Event()
    release = threading.Event()
    original_verify = engine._verify

    def held_verify(model_entry, cancel_event) -> None:
        entered.set()
        assert release.wait(3)
        original_verify(model_entry, cancel_event)

    monkeypatch.setattr(engine, "_verify", held_verify)
    with TestClient(_app(engine)) as client:
        started = client.post(f"/models/{entry.filename}/verify", headers=_headers())
        assert started.status_code == 202
        assert entered.wait(2)
        cancelled = client.post("/models/cancel", headers=_headers())
        release.set()
        engine.wait(3)
        row = client.get(f"/models/{entry.filename}", headers=_headers()).json()

    assert cancelled.status_code == 200
    assert cancelled.json() == {"cancelled": True}
    assert row["state"] == ModelState.PRESENT.value
    assert row["reason"] is None


def test_verify_row_identifies_the_active_operation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    entry = _entry(sha256=hashlib.sha256(b"tiny").hexdigest())
    engine = _engine(tmp_path, [entry])
    destination = engine.models_dir / "checkpoints" / entry.filename
    destination.parent.mkdir(parents=True)
    destination.write_bytes(b"tiny")
    entered = threading.Event()
    release = threading.Event()
    original_verify = engine._verify

    def held_verify(model_entry, cancel_event) -> None:
        entered.set()
        assert release.wait(3)
        original_verify(model_entry, cancel_event)

    monkeypatch.setattr(engine, "_verify", held_verify)
    with TestClient(_app(engine)) as client:
        response = client.post(f"/models/{entry.filename}/verify", headers=_headers())
        assert response.status_code == 202
        assert entered.wait(2)
        row = client.get(f"/models/{entry.filename}", headers=_headers()).json()
        release.set()
        engine.wait(3)

    assert row["state"] == ModelState.DOWNLOADING.value
    assert row["operation"] == "verify"


def test_download_credential_is_never_returned_or_logged(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    secret_url = "https://files.example.test/tiny.safetensors?sig=private-url"
    entry = _entry(download_url=secret_url, download_auth="token")

    def handler(request: httpx.Request) -> httpx.Response:
        assert request.headers["Authorization"] == f"Bearer {MODEL_TOKEN}"
        return httpx.Response(200, content=b"tiny", request=request)

    engine = _engine(tmp_path, [entry], handler)
    caplog.set_level(logging.DEBUG)
    with TestClient(_app(engine)) as client:
        response = client.post(
            "/models/tiny.safetensors/download",
            headers=_headers(),
        )
        engine.wait(3)
    captured = response.text + caplog.text
    assert MODEL_TOKEN not in captured
    assert "private-url" not in captured
    assert "download_url" not in response.text


def test_get_requests_do_not_reset_the_idle_monitor(tmp_path: Path) -> None:
    now = [0.0]
    engine = _engine(tmp_path)
    app = _app(engine, clock=lambda: now[0])

    class Server:
        should_exit = False

    server = Server()
    monitor = models_helper.IdleMonitor(
        server,
        engine,
        app.state.activity,
        clock=lambda: now[0],
        interval_seconds=10,
    )
    assert not monitor.poll()
    now[0] = 9
    with TestClient(app) as client:
        response = client.get("/models", headers={"X-Admin-Token": ADMIN_TOKEN})
        row = client.get(
            "/models/tiny.safetensors", headers={"X-Admin-Token": ADMIN_TOKEN}
        )
    assert response.status_code == 200
    assert row.status_code == 200
    assert app.state.activity.last_request() == 0
    now[0] = 10
    assert monitor.poll()
    assert server.should_exit


@pytest.mark.parametrize(
    ("path", "prepare_present", "expected_status"),
    [
        ("/models/tiny.safetensors/download", True, 409),
        ("/models/tiny.safetensors/verify", False, 409),
        ("/models/cancel", False, 200),
    ],
)
def test_authorized_mutating_requests_reset_the_idle_monitor(
    tmp_path: Path,
    path: str,
    prepare_present: bool,
    expected_status: int,
) -> None:
    now = [0.0]
    entry = _entry()
    engine = _engine(tmp_path, [entry], clock=lambda: now[0])
    if prepare_present:
        destination = engine.models_dir / "checkpoints" / entry.filename
        destination.parent.mkdir(parents=True)
        destination.write_bytes(b"tiny")
    app = _app(engine, clock=lambda: now[0])

    class Server:
        should_exit = False

    server = Server()
    monitor = models_helper.IdleMonitor(
        server,
        engine,
        app.state.activity,
        clock=lambda: now[0],
        interval_seconds=10,
    )
    assert not monitor.poll()
    now[0] = 9
    with TestClient(app) as client:
        response = client.post(path, headers=_headers())
    assert response.status_code == expected_status
    assert app.state.activity.last_request() == 9
    now[0] = 18
    assert not monitor.poll()
    now[0] = 19
    assert monitor.poll()
    assert server.should_exit


def test_unauthorized_probes_do_not_reset_idle_monitor(tmp_path: Path) -> None:
    now = [0.0]
    engine = _engine(tmp_path)
    app = _app(engine, clock=lambda: now[0])

    class Server:
        should_exit = False

    server = Server()
    monitor = models_helper.IdleMonitor(
        server,
        engine,
        app.state.activity,
        clock=lambda: now[0],
        interval_seconds=10,
    )
    assert not monitor.poll()
    with TestClient(app) as client:
        now[0] = 9
        assert client.get("/models").status_code == 403
        now[0] = 18
        assert (
            client.get(
                "/models", headers={"X-Admin-Token": "wrong-helper-token"}
            ).status_code
            == 403
        )
    now[0] = 20
    assert monitor.poll()
    assert server.should_exit


def test_valid_token_unknown_model_get_does_not_reset_idle_monitor(
    tmp_path: Path,
) -> None:
    now = [0.0]
    engine = _engine(tmp_path)
    app = _app(engine, clock=lambda: now[0])

    class Server:
        should_exit = False

    server = Server()
    monitor = models_helper.IdleMonitor(
        server,
        engine,
        app.state.activity,
        clock=lambda: now[0],
        interval_seconds=10,
    )
    assert not monitor.poll()
    with TestClient(app) as client:
        now[0] = 9
        response = client.get(
            "/models/unknown.safetensors",
            headers={"X-Admin-Token": ADMIN_TOKEN},
        )
    assert response.status_code == 404
    assert app.state.activity.last_request() == 0
    now[0] = 10
    assert monitor.poll()
    assert server.should_exit


def test_idle_monitor_stays_alive_while_the_engine_is_busy(tmp_path: Path) -> None:
    now = [20.0]
    engine = _engine(tmp_path)
    engine.busy = lambda: True  # type: ignore[method-assign]

    class Server:
        should_exit = False

    server = Server()
    monitor = models_helper.IdleMonitor(
        server,
        engine,
        _app(engine).state.activity,
        clock=lambda: now[0],
        interval_seconds=10,
    )
    assert not monitor.poll()
    assert not server.should_exit


def test_idle_monitor_waits_for_a_full_interval_after_operation_end(
    tmp_path: Path,
) -> None:
    now = [0.0]
    entered = threading.Event()
    release = threading.Event()

    class HeldStream(httpx.SyncByteStream):
        def __iter__(self):
            entered.set()
            assert release.wait(3)
            yield b"tiny"

    engine = _engine(
        tmp_path,
        handler=lambda request: httpx.Response(
            200, stream=HeldStream(), request=request
        ),
        clock=lambda: now[0],
    )
    app = _app(engine, clock=lambda: now[0])

    class Server:
        should_exit = False

    server = Server()
    monitor = models_helper.IdleMonitor(
        server,
        engine,
        app.state.activity,
        clock=lambda: now[0],
        interval_seconds=10,
    )
    with TestClient(app) as client:
        response = client.post("/models/tiny.safetensors/download", headers=_headers())
        assert response.status_code == 202
        assert entered.wait(2)
        now[0] = 100
        assert not monitor.poll()
        assert engine.busy()
        release.set()
        engine.wait(3)
    assert engine.last_operation_end() == 100
    now[0] = 109.9
    assert not monitor.poll()
    now[0] = 110
    assert monitor.poll()
    assert server.should_exit


@pytest.mark.parametrize("value", ["", "0", "-1", "abc", "1.5"])
def test_main_rejects_invalid_idle_intervals_without_echoing_environment(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    monkeypatch.setenv("WAIFU_HELPER_IDLE_MINUTES", value)
    with pytest.raises(SystemExit) as error:
        models_helper.main()
    assert str(error.value) == "WAIFU_HELPER_IDLE_MINUTES must be a positive integer"
    assert "token" not in str(error.value).lower()


def test_main_builds_from_environment_and_serves_on_helper_port(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    lock = ModelsLock(models=[_entry()])
    lock_path = tmp_path / "models.lock.yaml"
    lock_path.write_text(yaml.safe_dump(lock.model_dump()))
    models_dir = tmp_path / "models"
    monkeypatch.setenv("WAIFU_MODELS_LOCK", str(lock_path))
    monkeypatch.setenv("WAIFU_MODELS_DIR", str(models_dir))
    monkeypatch.setenv("WAIFU_MODELS_DOWNLOAD_TOKEN", MODEL_TOKEN)
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
    monkeypatch.setenv("WAIFU_HELPER_IDLE_MINUTES", "3")
    captured: list[Any] = []

    class Server:
        def __init__(self, config: Any) -> None:
            self.config = config
            self.should_exit = False
            captured.append(self)

        def run(self) -> None:
            self.should_exit = True

    monkeypatch.setattr(models_helper.uvicorn, "Server", Server)
    models_helper.main()
    server = captured[0]
    assert server.config.host == "0.0.0.0"
    assert server.config.port == 8001
    assert server.config.app.state.engine.models_dir == models_dir
    assert server.config.app.state.engine._token == MODEL_TOKEN
    assert server.config.app.state.lock_digest == load_effective_lock()[1]


def test_verify_of_a_model_without_a_file_is_a_conflict(tmp_path: Path) -> None:
    engine = _engine(tmp_path)
    with TestClient(_app(engine)) as client:
        response = client.post("/models/tiny.safetensors/verify", headers=_headers())
    assert response.status_code == 409
    assert response.json() == {"detail": "not_present", "code": "model_not_present"}
    assert not engine.busy()


@pytest.mark.parametrize(
    ("path", "prepare_present"),
    [
        ("/models/tiny.safetensors/download", False),
        ("/models/tiny.safetensors/verify", True),
        ("/models/cancel", False),
    ],
)
def test_mutating_routes_reject_a_stale_lock_digest_before_engine_action(
    tmp_path: Path, path: str, prepare_present: bool
) -> None:
    entry = _entry(sha256=hashlib.sha256(b"tiny").hexdigest())
    engine = _engine(tmp_path, [entry])
    if prepare_present:
        destination = engine.models_dir / "checkpoints" / entry.filename
        destination.parent.mkdir(parents=True)
        destination.write_bytes(b"tiny")

    with TestClient(_app(engine)) as client:
        response = client.post(
            path,
            headers={"X-Admin-Token": ADMIN_TOKEN, "X-Lock-Digest": "0" * 64},
        )

    assert response.status_code == 409
    assert response.json() == {"detail": "stale", "code": "models_lock_stale"}
    assert not engine.busy()
    assert engine.status(entry.filename).operation is None


def _tagger_pair() -> list[ModelLockEntry]:
    model_bytes, tags_bytes = b"onnx", b"tags"
    return [
        ModelLockEntry(
            filename="tagger.onnx",
            kind="tagger",
            size=len(model_bytes),
            sha256=hashlib.sha256(model_bytes).hexdigest(),
            source_url="https://cards.example.test/tagger",
            download_url="https://files.example.test/tagger.onnx",
            license="test",
            tested_on=[],
            required_by=[],
            tags_csv="tagger-tags.csv",
        ),
        ModelLockEntry(
            filename="tagger-tags.csv",
            kind="tagger",
            size=len(tags_bytes),
            sha256=hashlib.sha256(tags_bytes).hexdigest(),
            source_url="https://cards.example.test/tagger",
            download_url="https://files.example.test/tagger-tags.csv",
            license="test",
            tested_on=[],
            required_by=[],
        ),
    ]


def test_tagger_files_download_and_verify_into_the_taggers_directory(
    tmp_path: Path,
) -> None:
    bodies = {"/tagger.onnx": b"onnx", "/tagger-tags.csv": b"tags"}
    engine = _engine(
        tmp_path,
        _tagger_pair(),
        lambda request: httpx.Response(200, content=bodies[request.url.path]),
    )
    rows = []
    with TestClient(_app(engine)) as client:
        listed = client.get("/models", headers=_headers()).json()["models"]
        for filename in ("tagger.onnx", "tagger-tags.csv"):
            response = client.post(f"/models/{filename}/download", headers=_headers())
            assert response.status_code == 202
            engine.wait(3)
            rows.append(client.get(f"/models/{filename}", headers=_headers()).json())
        # A file already in place verifies through the same directory.
        verify = client.post("/models/tagger.onnx/verify", headers=_headers())
        engine.wait(3)
        verified = client.get("/models/tagger.onnx", headers=_headers()).json()

    assert [(row["kind"], row["downloadable"]) for row in listed] == [
        ("tagger", True),
        ("tagger", True),
    ]
    assert [row["state"] for row in rows] == [ModelState.VERIFIED.value] * 2
    taggers = engine.models_dir / "taggers"
    assert (taggers / "tagger.onnx").read_bytes() == b"onnx"
    assert (taggers / "tagger-tags.csv").read_bytes() == b"tags"
    assert sorted(path.name for path in engine.models_dir.iterdir()) == ["taggers"]
    assert verify.status_code == 202
    assert verified["state"] == ModelState.VERIFIED.value


def _detector(filename: str, detector_type: str, data: bytes) -> ModelLockEntry:
    return ModelLockEntry(
        filename=filename,
        kind="detector",
        detector_type=detector_type,
        size=len(data),
        sha256=hashlib.sha256(data).hexdigest(),
        source_url="https://cards.example.test/detector",
        download_url=f"https://files.example.test/{filename}",
        license="test",
        min_vram=512,
        tested_on=[],
        required_by=[],
    )


def test_detector_files_download_and_verify_into_their_type_directories(
    tmp_path: Path,
) -> None:
    bodies = {"/boxes.pt": b"bbox", "/masks.pt": b"segm"}
    engine = _engine(
        tmp_path,
        [
            _detector("boxes.pt", "bbox", b"bbox"),
            _detector("masks.pt", "segm", b"segm"),
        ],
        lambda request: httpx.Response(200, content=bodies[request.url.path]),
    )
    rows = []
    with TestClient(_app(engine)) as client:
        listed = client.get("/models", headers=_headers()).json()["models"]
        for filename in ("boxes.pt", "masks.pt"):
            response = client.post(f"/models/{filename}/download", headers=_headers())
            assert response.status_code == 202
            engine.wait(3)
            rows.append(client.get(f"/models/{filename}", headers=_headers()).json())
        verify = client.post("/models/masks.pt/verify", headers=_headers())
        engine.wait(3)
        verified = client.get("/models/masks.pt", headers=_headers()).json()

    assert [(row["kind"], row["downloadable"]) for row in listed] == [
        ("detector", True),
        ("detector", True),
    ]
    assert [row["state"] for row in rows] == [ModelState.VERIFIED.value] * 2
    ultralytics = engine.models_dir / "ultralytics"
    assert (ultralytics / "bbox" / "boxes.pt").read_bytes() == b"bbox"
    assert (ultralytics / "segm" / "masks.pt").read_bytes() == b"segm"
    assert sorted(path.name for path in engine.models_dir.iterdir()) == ["ultralytics"]
    assert verify.status_code == 202
    assert verified["state"] == ModelState.VERIFIED.value


def test_a_linked_ultralytics_directory_is_refused(tmp_path: Path) -> None:
    engine = _engine(tmp_path, [_detector("boxes.pt", "bbox", b"bbox")])
    # The link stays inside the models folder, so only the check of each level refuses it.
    elsewhere = engine.models_dir / "elsewhere"
    (elsewhere / "bbox").mkdir(parents=True)
    (engine.models_dir / "ultralytics").symlink_to(elsewhere)
    with TestClient(_app(engine)) as client:
        client.post("/models/boxes.pt/download", headers=_headers())
        engine.wait(3)
        row = client.get("/models/boxes.pt", headers=_headers()).json()

    assert row["reason"] == FailureReason.UNSAFE_PATH.value
    assert list((elsewhere / "bbox").iterdir()) == []
