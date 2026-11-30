from __future__ import annotations

import asyncio
import threading
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from waifu_api.albums import AlbumService
from waifu_api.app import create_app
from waifu_api.backend import BackendUnavailable, ImageRef, Outcome, QueueSnapshot
from waifu_api.comfyui import ComfyUIBackend
from waifu_api.images import ImageStore
from waifu_api.jobs import JobService
from waifu_api.store import JobRecord, SqliteJobStore
from waifu_api.workflows import load_registry


def _service(tmp_path, fake_comfyui) -> JobService:
    return JobService(
        load_registry(),
        SqliteJobStore(tmp_path / "api.sqlite"),
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
    )


class _OrderedBackend:
    def __init__(self, backend) -> None:
        self.backend = backend
        self.calls: list[str] = []

    def upload_image(self, name: str, data: bytes) -> str:
        return self.backend.upload_image(name, data)

    def submit(self, prompt: dict) -> str:
        return self.backend.submit(prompt)

    def dequeue(self, ref: str) -> None:
        self.backend.dequeue(ref)

    def queue_snapshot(self) -> QueueSnapshot:
        self.calls.append("queue")
        return self.backend.queue_snapshot()

    def outcome(self, ref: str) -> Outcome | None:
        self.calls.append("history")
        return self.backend.outcome(ref)

    def delete_history(self, ref: str) -> None:
        self.backend.delete_history(ref)

    def fetch_image(self, image: ImageRef) -> bytes:
        return self.backend.fetch_image(image)


class _HistoryUnavailableBackend:
    def __init__(self, backend) -> None:
        self.backend = backend

    def upload_image(self, name: str, data: bytes) -> str:
        return self.backend.upload_image(name, data)

    def submit(self, prompt: dict) -> str:
        return self.backend.submit(prompt)

    def dequeue(self, ref: str) -> None:
        # Its queue is always empty, so there is never a pending prompt to remove.
        pass

    def queue_snapshot(self) -> QueueSnapshot:
        return QueueSnapshot(frozenset(), frozenset())

    def outcome(self, ref: str) -> Outcome | None:
        raise BackendUnavailable("history is unavailable")


def test_reconcile_runs_on_startup(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        created = client.post("/jobs", json={"workflow": "txt2img", "inputs": {}})
    job_id = created.json()["id"]
    fake_comfyui.restart()

    restarted_service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(restarted_service)):
        pass

    assert restarted_service.store.get(job_id).state == "lost"


def test_job_still_queued_in_backend_stays_queued(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    record, _ = service.create("local", "txt2img", {})

    service.reconcile()

    assert service.store.get(record.id).state == "queued"


def test_reconcile_marks_only_the_job_comfyui_runs_as_running(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    started, _ = service.create("local", "txt2img", {})
    waiting, _ = service.create("local", "txt2img", {})
    fake_comfyui.start(started.backend_ref)

    service.reconcile(mark_unsubmitted_lost=False)

    assert service.store.get(started.id).state == "running"
    assert service.store.get(waiting.id).state == "queued"


def test_finished_job_takes_outcome_from_history(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    ordered_backend = _OrderedBackend(service.backend)
    service.backend = ordered_backend
    record, _ = service.create("local", "txt2img", {})
    assert record.backend_ref is not None
    fake_comfyui.set_image("finished.png", "", "output", b"finished image")
    fake_comfyui.complete(
        record.backend_ref, {"images": [{"filename": "finished.png"}]}
    )
    ordered_backend.calls.clear()

    service.reconcile()

    refreshed = service.store.get(record.id)
    assert refreshed.state == "succeeded"
    assert refreshed.outputs == {"images": [{"filename": "finished.png"}]}
    assert ordered_backend.calls == ["queue", "history"]


def test_job_missing_from_backend_after_restart_becomes_lost(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    record, _ = service.create("local", "txt2img", {})
    fake_comfyui.restart()

    service.reconcile()

    assert service.store.get(record.id).state == "lost"


def test_job_lost_when_comfyui_restarts_while_api_stays_up(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        created = client.post("/jobs", json={"workflow": "txt2img", "inputs": {}})
        job_id = created.json()["id"]
        fake_comfyui.restart()

        response = client.get(f"/jobs/{job_id}")

    assert response.json()["state"] == "lost"


def test_unreachable_backend_does_not_lose_jobs(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        created = client.post("/jobs", json={"workflow": "txt2img", "inputs": {}})
        job_id = created.json()["id"]
        fake_comfyui.down = True

        service.reconcile()
        while_down = client.get(f"/jobs/{job_id}")
        listed_while_down = client.get("/jobs")
        assert while_down.json()["state"] == "queued"
        assert listed_while_down.json()[0]["state"] == "queued"

        fake_comfyui.down = False
        reachable_again = client.get(f"/jobs/{job_id}")
        fake_comfyui.start(service.store.get(job_id).backend_ref)
        started = client.get(f"/jobs/{job_id}")

    assert reachable_again.json()["state"] == "queued"
    assert started.json()["state"] == "running"


def test_unreachable_history_does_not_lose_jobs(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    service.backend = _HistoryUnavailableBackend(service.backend)
    record, _ = service.create("local", "txt2img", {})

    refreshed = service.refresh(record)
    service.reconcile()

    assert refreshed.state == "queued"
    assert service.store.get(record.id).state == "queued"


def test_job_list_read_reconciles_jobs(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        assert client.get("/jobs").json() == []
    assert fake_comfyui.queue_requests == 0

    terminal, _ = service.create("local", "txt2img", {})
    service.store.update(terminal.id, state="succeeded")
    with TestClient(create_app(service)) as client:
        listed_terminal = client.get("/jobs")
    assert listed_terminal.json()[0]["state"] == "succeeded"
    assert fake_comfyui.queue_requests == 0

    ordered_backend = _OrderedBackend(service.backend)
    service.backend = ordered_backend
    with TestClient(create_app(service)) as client:
        first = client.post("/jobs", json={"workflow": "txt2img", "inputs": {}})
        second = client.post("/jobs", json={"workflow": "txt2img", "inputs": {}})
        fake_comfyui.restart()
        ordered_backend.calls.clear()

        listed = client.get("/jobs")

    assert [job["state"] for job in listed.json()] == [
        "lost",
        "lost",
        "succeeded",
    ]
    assert ordered_backend.calls.count("queue") == 1
    assert first.json()["id"] != second.json()["id"]


def test_lost_job_is_not_resubmitted(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        created = client.post("/jobs", json={"workflow": "txt2img", "inputs": {}})
        job_id = created.json()["id"]
        fake_comfyui.restart()
        first_read = client.get(f"/jobs/{job_id}")
        assert first_read.json()["state"] == "lost"
        submissions = len(fake_comfyui.prompts)

        service.reconcile()
        second_read = client.get(f"/jobs/{job_id}")

    assert second_read.json()["state"] == "lost"
    assert len(fake_comfyui.prompts) == submissions == 1


def test_lost_job_stays_lost_when_history_appears(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(service)) as client:
        created = client.post("/jobs", json={"workflow": "txt2img", "inputs": {}})
        job_id = created.json()["id"]
        backend_ref = service.store.get(job_id).backend_ref
        assert backend_ref is not None
        fake_comfyui.restart()
        assert client.get(f"/jobs/{job_id}").json()["state"] == "lost"
        submissions = len(fake_comfyui.prompts)

        fake_comfyui.set_history(backend_ref, {"images": [{"filename": "late.png"}]})
        service.reconcile()
        by_id = client.get(f"/jobs/{job_id}")
        listed = client.get("/jobs")

    assert by_id.json()["state"] == "lost"
    assert listed.json()[0]["state"] == "lost"
    assert len(fake_comfyui.prompts) == submissions == 1


def test_job_without_backend_ref_becomes_lost_at_startup(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    app = create_app(service)
    now = datetime.now(UTC).isoformat()
    record = JobRecord(
        id=uuid4().hex,
        principal="local",
        workflow="txt2img",
        contract_version=1,
        inputs={},
        idempotency_key=None,
        request_hash="test-hash",
        backend_ref=None,
        state="queued",
        outputs=None,
        error=None,
        created_at=now,
        updated_at=now,
    )

    with TestClient(app) as client:
        service.store.create(record)
        before_restart = client.get(f"/jobs/{record.id}")
        assert before_restart.json()["state"] == "queued"

    restarted_service = _service(tmp_path, fake_comfyui)
    with TestClient(create_app(restarted_service)):
        pass

    assert restarted_service.store.get(record.id).state == "lost"


def test_job_without_backend_ref_is_lost_even_if_backend_is_down(
    tmp_path, fake_comfyui
) -> None:
    service = _service(tmp_path, fake_comfyui)
    referenced, _ = service.create("local", "txt2img", {})
    now = datetime.now(UTC).isoformat()
    record = JobRecord(
        id=uuid4().hex,
        principal="local",
        workflow="txt2img",
        contract_version=1,
        inputs={},
        idempotency_key=None,
        request_hash="test-hash",
        backend_ref=None,
        state="queued",
        outputs=None,
        error=None,
        created_at=now,
        updated_at=now,
    )
    service.store.create(record)
    fake_comfyui.down = True

    with TestClient(create_app(service)) as client:
        assert service.store.get(record.id).state == "lost"
        assert service.store.get(referenced.id).state == "queued"

        fake_comfyui.down = False
        waiting = client.get(f"/jobs/{referenced.id}")
        fake_comfyui.start(referenced.backend_ref)
        refreshed = client.get(f"/jobs/{referenced.id}")

    assert service.store.get(record.id).state == "lost"
    assert waiting.json()["state"] == "queued"
    assert refreshed.json()["state"] == "running"


class _ManualIngestClock:
    def __init__(self):
        self.ready = asyncio.Event()
        self.ticks = asyncio.Queue()
        self.intervals = []

    async def __call__(self, stop, interval):
        self.intervals.append(interval)
        self.ready.set()
        tick = asyncio.create_task(self.ticks.get())
        shutdown = asyncio.create_task(stop.wait())
        try:
            await asyncio.wait({tick, shutdown}, return_when=asyncio.FIRST_COMPLETED)
            return stop.is_set()
        finally:
            for task in (tick, shutdown):
                task.cancel()
            await asyncio.gather(tick, shutdown, return_exceptions=True)

    async def advance(self):
        self.ready.clear()
        self.ticks.put_nowait(None)
        await asyncio.wait_for(self.ready.wait(), timeout=1)


def _trashed_job(service, trashed_at: datetime, *, image: bytes = b"trash image"):
    record, _ = service.create("local", "txt2img", {})
    service.images.put(record.id, 0, image)
    updated = service.store.update(
        record.id,
        state="succeeded",
        image_count=1,
        trashed_at=trashed_at.isoformat(),
        idempotency_key=None,
    )
    assert updated is not None
    return updated.id


def test_trash_sweep_runs_on_first_background_tick_with_hourly_cap(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    monkeypatch.setenv("WAIFU_TRASH_DAYS", "30")
    now = datetime(2026, 10, 24, tzinfo=UTC)
    expired_at = now - timedelta(days=31)
    recent_at = now - timedelta(days=29)
    service = _service(tmp_path, fake_comfyui)
    expired_ids = [_trashed_job(service, expired_at) for _ in range(51)]
    recent_id = _trashed_job(service, recent_at)
    album = AlbumService(service.store.albums, service.store).save("local", "keep")
    assert service.restore("local", expired_ids[0]) is not None
    AlbumService(service.store.albums, service.store).add(
        "local", album.id, expired_ids[0], 0
    )
    service.store.update(expired_ids[0], trashed_at=expired_at.isoformat())
    image_path = service.images.root / expired_ids[0]
    time = [now]

    async def scenario():
        tick = _ManualIngestClock()
        app = create_app(service, ingest_tick=tick, clock=lambda: time[0])
        async with app.router.lifespan_context(app):
            await asyncio.wait_for(tick.ready.wait(), timeout=1)
            assert service.store.get(expired_ids[0]) is not None, (
                "lifespan startup must not run the trash sweep"
            )
            await tick.advance()
            remaining = [
                job_id
                for job_id in expired_ids
                if service.store.get(job_id) is not None
            ]
            assert len(remaining) == 1, "one pass must purge at most 50 jobs"
            assert service.store.get(recent_id) is not None, "newer trash must remain"
            assert not image_path.exists(), "purge must remove image files"
            assert (
                AlbumService(service.store.albums, service.store).items(
                    "local", album.id
                )
                == []
            )

            extra_id = _trashed_job(service, expired_at)
            time[0] = now + timedelta(minutes=59)
            await tick.advance()
            assert service.store.get(extra_id) is not None, (
                "the background loop must not sweep more than once per hour"
            )
            time[0] = now + timedelta(hours=1)
            await tick.advance()
            assert service.store.get(extra_id) is None
            assert service.store.get(remaining[0]) is None
            assert service.store.get(recent_id) is not None

    asyncio.run(scenario())


def test_zero_trash_retention_disables_automatic_purge(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    monkeypatch.setenv("WAIFU_TRASH_DAYS", "0")
    now = datetime(2026, 10, 24, tzinfo=UTC)
    service = _service(tmp_path, fake_comfyui)
    job_id = _trashed_job(service, now - timedelta(days=365))

    async def scenario():
        tick = _ManualIngestClock()
        app = create_app(service, ingest_tick=tick, clock=lambda: now)
        async with app.router.lifespan_context(app):
            await asyncio.wait_for(tick.ready.wait(), timeout=1)
            await tick.advance()
            assert service.store.get(job_id) is not None

    asyncio.run(scenario())


def test_marked_files_are_swept_on_the_hourly_tick_also_without_trash_retention(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    monkeypatch.setenv("WAIFU_TRASH_DAYS", "0")
    now = datetime(2026, 10, 24, tzinfo=UTC)
    service = _service(tmp_path, fake_comfyui)
    kept = _trashed_job(service, now - timedelta(days=365))
    # A job directory no delete marked, as an image root beside another database holds.
    unmarked = uuid4().hex
    service.images.put(unmarked, 0, b"not ours to judge")

    def crashed() -> str:
        job_id = _trashed_job(service, now - timedelta(days=1))
        service.images.mark_removal(job_id)
        assert service.store.delete(job_id)
        return job_id

    first = crashed()
    time = [now]

    async def scenario():
        tick = _ManualIngestClock()
        app = create_app(service, ingest_tick=tick, clock=lambda: time[0])
        async with app.router.lifespan_context(app):
            await asyncio.wait_for(tick.ready.wait(), timeout=1)
            await tick.advance()
            assert not (service.images.root / first).exists()
            assert (service.images.root / kept).exists()
            assert (service.images.root / unmarked / "0.png").exists()
            second = crashed()
            time[0] = now + timedelta(minutes=59)
            await tick.advance()
            assert (service.images.root / second).exists(), (
                "the sweep runs once an hour"
            )
            time[0] = now + timedelta(hours=1)
            await tick.advance()
            assert not (service.images.root / second).exists()
            assert service.store.get(kept) is not None
            assert (service.images.root / unmarked / "0.png").exists()

    asyncio.run(scenario())


def test_sweep_keeps_job_restored_after_candidate_listing(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    now = datetime(2026, 10, 24, tzinfo=UTC)
    service = _service(tmp_path, fake_comfyui)
    job_id = _trashed_job(service, now - timedelta(days=31))
    original = service.store.expired_trash

    def restore_after_listing(cutoff, limit=50):
        candidates = original(cutoff, limit)
        assert [candidate.id for candidate in candidates] == [job_id]
        assert service.restore("local", job_id) is not None
        return candidates

    monkeypatch.setattr(service.store, "expired_trash", restore_after_listing)
    assert service.purge_expired(now - timedelta(days=30)) == 0
    restored = service.store.get(job_id)
    assert restored is not None and restored.trashed_at is None
    assert service.images.get(job_id, 0) == b"trash image"


def test_sweep_keeps_job_retrashed_after_candidate_listing(
    tmp_path, fake_comfyui, monkeypatch
) -> None:
    now = datetime(2026, 10, 24, tzinfo=UTC)
    cutoff = now - timedelta(days=30)
    service = _service(tmp_path, fake_comfyui)
    job_id = _trashed_job(service, now - timedelta(days=31))
    service.clock = lambda: now
    original = service.store.expired_trash

    def restore_and_retrash_after_listing(candidate_cutoff, limit=50):
        candidates = original(candidate_cutoff, limit)
        assert [candidate.id for candidate in candidates] == [job_id]
        assert service.restore("local", job_id) is not None
        retrash = service.trash("local", job_id)
        assert retrash is not None and retrash.trashed_at == now.isoformat()
        return candidates

    monkeypatch.setattr(
        service.store, "expired_trash", restore_and_retrash_after_listing
    )
    assert service.purge_expired(cutoff) == 0
    retained = service.store.get(job_id)
    assert retained is not None and retained.trashed_at == now.isoformat()
    assert service.images.get(job_id, 0) == b"trash image"


@pytest.mark.parametrize("value", ["invalid", "-1"])
def test_invalid_trash_retention_refuses_start_without_echoing_value(
    tmp_path, fake_comfyui, monkeypatch, value
) -> None:
    monkeypatch.setenv("WAIFU_TRASH_DAYS", value)
    error = "WAIFU_TRASH_DAYS must be a non-negative integer"
    with (
        pytest.raises(ValueError, match=error) as raised,
        TestClient(create_app(_service(tmp_path, fake_comfyui))),
    ):
        pass
    assert str(raised.value) == error
    assert value not in str(raised.value)


@pytest.mark.parametrize("configured_interval", [None, "0.25"])
def test_background_ingests_without_client_reads(
    tmp_path, fake_comfyui, monkeypatch, configured_interval
) -> None:
    if configured_interval is None:
        monkeypatch.delenv("WAIFU_API_INGEST_INTERVAL_SECONDS", raising=False)
    else:
        monkeypatch.setenv("WAIFU_API_INGEST_INTERVAL_SECONDS", configured_interval)
    service = _service(tmp_path, fake_comfyui)

    async def scenario():
        clock = _ManualIngestClock()
        app = create_app(service, ingest_tick=clock)
        async with app.router.lifespan_context(app):
            await asyncio.wait_for(clock.ready.wait(), timeout=1)
            record, _ = service.create("local", "txt2img", {})
            fake_comfyui.set_image("finished.png", "", "temp", b"finished image")
            fake_comfyui.complete(
                record.backend_ref,
                {
                    "7": {
                        "images": [
                            {
                                "filename": "finished.png",
                                "subfolder": "",
                                "type": "temp",
                            }
                        ]
                    }
                },
            )
            await clock.advance()
            stored = service.store.get(record.id)
            assert stored.state == "succeeded", (
                "background tick must ingest without reads"
            )
            assert stored.image_count == 1
            assert service.images.get(record.id, 0) == b"finished image"
            assert fake_comfyui.history_deletes == [{"delete": [record.backend_ref]}]
            requests = fake_comfyui.queue_requests
            await clock.advance()
            assert fake_comfyui.queue_requests == requests, (
                "idle ticks must not contact backend"
            )
            assert fake_comfyui.history_deletes == [{"delete": [record.backend_ref]}]
            assert set(clock.intervals) == {float(configured_interval or "3")}

    asyncio.run(scenario())


def test_background_pass_failure_does_not_stop_next_pass(
    tmp_path, fake_comfyui, monkeypatch, caplog
) -> None:
    service = _service(tmp_path, fake_comfyui)

    async def scenario():
        clock = _ManualIngestClock()
        app = create_app(service, ingest_tick=clock)
        async with app.router.lifespan_context(app):
            await asyncio.wait_for(clock.ready.wait(), timeout=1)
            record, _ = service.create("local", "txt2img", {})
            fake_comfyui.complete(record.backend_ref, {})
            reconcile = service.reconcile
            calls = []

            def fail_once(**kwargs):
                calls.append(kwargs)
                if len(calls) == 1:
                    raise RuntimeError("one pass failed")
                reconcile(**kwargs)

            monkeypatch.setattr(service, "reconcile", fail_once)
            await clock.advance()
            assert service.store.get(record.id).state == "queued"
            assert "Background job ingestion failed" in caplog.text
            await clock.advance()
            assert service.store.get(record.id).state == "succeeded", (
                "one failed pass must not stop background ingestion"
            )
            assert calls == [{"mark_unsubmitted_lost": False}] * 2

    asyncio.run(scenario())


def test_background_leaves_inflight_submission_open(tmp_path, fake_comfyui) -> None:
    service = _service(tmp_path, fake_comfyui)

    async def scenario():
        clock = _ManualIngestClock()
        app = create_app(service, ingest_tick=clock)
        async with app.router.lifespan_context(app):
            await asyncio.wait_for(clock.ready.wait(), timeout=1)
            template, _ = service.create("local", "txt2img", {})
            record = replace(template, id=uuid4().hex, backend_ref=None)
            service.store.create(record)
            fake_comfyui.complete(template.backend_ref, {})
            await clock.advance()
            assert service.store.get(record.id) == record, (
                "background ingestion must not lose an in-flight submission"
            )

    asyncio.run(scenario())


def test_background_stops_on_shutdown(tmp_path, fake_comfyui, monkeypatch) -> None:
    monkeypatch.setenv("WAIFU_API_INGEST_INTERVAL_SECONDS", "3600")
    service = _service(tmp_path, fake_comfyui)

    async def scenario():
        app = create_app(service)
        async with app.router.lifespan_context(app):
            worker = app.state.ingest_task
            assert not worker.done()
        assert worker.done(), "background ingestion must finish before shutdown returns"
        assert not worker.cancelled()
        assert worker.exception() is None
        assert fake_comfyui.queue_requests == 0

    async def bounded():
        await asyncio.wait_for(scenario(), timeout=1)

    asyncio.run(bounded())


def test_background_shutdown_waits_for_active_pass_before_closing_backend(
    tmp_path, monkeypatch
) -> None:
    monkeypatch.setenv("WAIFU_API_DB_PATH", str(tmp_path / "api.sqlite"))
    monkeypatch.setenv("WAIFU_API_IMAGES_DIR", str(tmp_path / "images"))
    monkeypatch.setenv("COMFYUI_URL", "http://127.0.0.1:9")
    entered = threading.Event()
    release = threading.Event()
    closed_during_pass = []

    async def scenario():
        clock = _ManualIngestClock()
        app = create_app(ingest_tick=clock)
        lifespan = app.router.lifespan_context(app)
        await lifespan.__aenter__()
        service = app.state.job_service

        def blocked_reconcile(**kwargs):
            entered.set()
            assert release.wait(timeout=5)
            closed_during_pass.append(service.backend.client.is_closed)

        monkeypatch.setattr(service, "reconcile", blocked_reconcile)
        try:
            await asyncio.wait_for(clock.ready.wait(), timeout=1)
            clock.ticks.put_nowait(None)
            assert await asyncio.to_thread(entered.wait, 2)
            shutdown = asyncio.create_task(lifespan.__aexit__(None, None, None))
            done, _ = await asyncio.wait({shutdown}, timeout=0.2)
            assert not done, "shutdown must wait for the active background pass"
            assert not service.backend.client.is_closed
        finally:
            release.set()
        await asyncio.wait_for(shutdown, timeout=2)
        assert closed_during_pass == [False], (
            "the backend must stay open until the active pass finishes"
        )
        assert service.backend.client.is_closed

    asyncio.run(scenario())


@pytest.mark.parametrize("value", ["0", "-1", "nan", "inf"])
def test_background_rejects_invalid_interval(
    tmp_path, fake_comfyui, monkeypatch, value
):
    monkeypatch.setenv("WAIFU_API_INGEST_INTERVAL_SECONDS", value)
    with (
        pytest.raises(ValueError, match="must be positive and finite"),
        TestClient(create_app(_service(tmp_path, fake_comfyui))),
    ):
        pass
