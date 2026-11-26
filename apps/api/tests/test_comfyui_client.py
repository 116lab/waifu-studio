import re

import pytest
from waifu_api.backend import (
    BackendRejected,
    BackendUnavailable,
    ImageRef,
    Outcome,
    QueueSnapshot,
)
from waifu_api.comfyui import ComfyUIBackend


def test_submit_posts_api_prompt_and_returns_prompt_id(fake_comfyui) -> None:
    backend = ComfyUIBackend(fake_comfyui.base_url, fake_comfyui.client())
    graph = {"1": {"class_type": "Example", "inputs": {"value": "hello"}}}

    ref = backend.submit(graph)

    assert ref == "cf-1"
    assert fake_comfyui.prompts == [
        {"prompt": graph, "client_id": "waifu-api"},
    ]

    fake_comfyui.reject_next("Prompt outputs failed validation")
    with pytest.raises(BackendRejected) as rejected:
        backend.submit(graph)
    assert "ckpt_name: 'missing.safetensors'" in str(rejected.value)

    fake_comfyui.down = True
    with pytest.raises(BackendUnavailable):
        backend.submit(graph)


def test_upload_posts_temp_image_and_returns_comfyui_name(fake_comfyui) -> None:
    backend = ComfyUIBackend(fake_comfyui.base_url, fake_comfyui.client())

    reference = backend.upload_image("sha.png", b"small image header")

    assert reference == "sha.png [temp]"
    assert fake_comfyui.uploads == [
        {
            "filename": "sha.png",
            "data": b"small image header",
            "fields": {"type": "temp", "overwrite": "true"},
        }
    ]


def test_upload_uses_name_returned_by_comfyui() -> None:
    import httpx

    requests = []

    def respond(request):
        requests.append(request)
        return httpx.Response(200, json={"name": "stored-by-comfyui.png"})

    client = httpx.Client(transport=httpx.MockTransport(respond))
    reference = ComfyUIBackend("http://fake", client).upload_image(
        "api-name.png", b"header"
    )

    assert reference == "stored-by-comfyui.png [temp]"
    request = requests[0]
    assert request.method == "POST"
    assert request.url.path == "/upload/image"
    assert request.headers["content-type"].startswith("multipart/form-data; boundary=")
    multipart = request.content.decode("latin-1")
    assert 'name="image"; filename="api-name.png"' in multipart
    assert 'name="type"' in multipart and "\r\n\r\ntemp\r\n" in multipart
    assert 'name="overwrite"' in multipart and "\r\n\r\ntrue\r\n" in multipart
    fields = re.findall(r'Content-Disposition: form-data; name="([^"]+)"', multipart)
    assert sorted(fields) == ["image", "overwrite", "type"]


@pytest.mark.parametrize(
    ("status", "exception", "message"),
    [
        (400, BackendRejected, "fake status response"),
        (503, BackendUnavailable, "HTTP 503"),
    ],
)
def test_upload_maps_comfyui_failures(fake_comfyui, status, exception, message) -> None:
    backend = ComfyUIBackend(fake_comfyui.base_url, fake_comfyui.client())
    fake_comfyui.response_status = status

    with pytest.raises(exception, match=message):
        backend.upload_image("sha.png", b"header")


def test_fake_comfyui_rejects_a_loadimage_name_that_was_not_uploaded(
    fake_comfyui,
) -> None:
    backend = ComfyUIBackend(fake_comfyui.base_url, fake_comfyui.client())

    with pytest.raises(BackendRejected, match="LoadImage name was not uploaded"):
        backend.submit(
            {
                "1": {
                    "class_type": "LoadImage",
                    "inputs": {"image": "missing.png [temp]"},
                }
            }
        )


def test_fake_comfyui_restart_clears_uploaded_temp_images(fake_comfyui) -> None:
    backend = ComfyUIBackend(fake_comfyui.base_url, fake_comfyui.client())
    reference = backend.upload_image("sha.png", b"header")
    assert reference in fake_comfyui.uploaded_image_names

    fake_comfyui.restart()

    assert fake_comfyui.uploaded_image_names == set()


def test_queue_and_history_are_read_from_comfyui(fake_comfyui) -> None:
    backend = ComfyUIBackend(fake_comfyui.base_url, fake_comfyui.client())
    succeeded_ref = backend.submit({"node": {"inputs": {}}})

    assert backend.queue_snapshot() == QueueSnapshot(
        running=frozenset(), pending=frozenset({succeeded_ref})
    )
    assert backend.outcome("unknown") is None

    fake_comfyui.start(succeeded_ref)
    failed_ref = backend.submit({"node": {"inputs": {}}})
    assert backend.queue_snapshot() == QueueSnapshot(
        running=frozenset({succeeded_ref}), pending=frozenset({failed_ref})
    )

    outputs = {"images": [{"filename": "result.png"}]}
    fake_comfyui.complete(succeeded_ref, outputs)
    assert backend.queue_snapshot() == QueueSnapshot(
        running=frozenset(), pending=frozenset({failed_ref})
    )
    assert backend.outcome(succeeded_ref) == Outcome(
        status="succeeded",
        outputs=outputs,
        error=None,
        images=(ImageRef("result.png", "", "output"),),
    )

    fake_comfyui.fail(failed_ref, "sampler failed")
    assert backend.queue_snapshot() == QueueSnapshot(frozenset(), frozenset())
    assert backend.outcome(failed_ref) == Outcome(
        status="failed", outputs={}, error="sampler failed"
    )
    assert backend.outcome("unknown") is None

    fake_comfyui.read_error = True
    with pytest.raises(BackendUnavailable):
        backend.queue_snapshot()

    fake_comfyui.read_error = False
    fake_comfyui.response_status = 404
    with pytest.raises(BackendUnavailable, match="404"):
        backend.queue_snapshot()


def test_delete_history_removes_only_the_requested_prompt(fake_comfyui) -> None:
    backend = ComfyUIBackend(fake_comfyui.base_url, fake_comfyui.client())
    first = backend.submit({})
    second = backend.submit({})
    fake_comfyui.complete(first, {})
    fake_comfyui.complete(second, {})

    backend.delete_history(first)

    assert fake_comfyui.history_deletes == [{"delete": [first]}]
    assert backend.outcome(first) is None
    assert backend.outcome(second).status == "succeeded"


@pytest.mark.parametrize("state", ["pending", "running", "finished", "unknown"])
def test_cancel_uses_job_route_and_is_idempotent(fake_comfyui, state) -> None:
    backend = ComfyUIBackend(fake_comfyui.base_url, fake_comfyui.client())
    ref = backend.submit({})
    other = backend.submit({})
    if state == "running":
        fake_comfyui.start(ref)
    elif state == "finished":
        fake_comfyui.complete(ref, {})
    elif state == "unknown":
        ref = "unknown"
    assert backend.cancel(ref) is (state in {"pending", "running"})
    if state == "running":
        assert backend.job_status(ref) == "cancelled"
    assert backend.cancel(ref) is False
    assert fake_comfyui.cancels == [ref, ref]
    queue = backend.queue_snapshot()
    assert other in queue.pending
    assert ref not in queue.running | queue.pending


@pytest.mark.parametrize("payload", [{}, {"cancelled": 1}, {"cancelled": "false"}, []])
def test_cancel_rejects_invalid_response(payload) -> None:
    import httpx

    client = httpx.Client(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, json=payload))
    )
    with pytest.raises(BackendUnavailable, match="invalid cancel response"):
        ComfyUIBackend("http://fake", client).cancel("ref")


@pytest.mark.parametrize(
    "status", ["pending", "in_progress", "completed", "failed", "cancelled", None]
)
def test_job_status_returns_backend_status_or_none_for_unknown(fake_comfyui, status):
    backend = ComfyUIBackend(fake_comfyui.base_url, fake_comfyui.client())
    ref = backend.submit({})
    if status == "in_progress":
        fake_comfyui.start(ref)
    elif status == "completed":
        fake_comfyui.complete(ref, {})
    elif status == "failed":
        fake_comfyui.fail(ref, "failed")
    elif status == "cancelled":
        fake_comfyui.start(ref)
        assert backend.cancel(ref)
    elif status is None:
        ref = "unknown"
    assert backend.job_status(ref) == status
    assert fake_comfyui.job_status_requests == [ref]


def test_job_status_uses_get_job_route():
    import httpx

    requests = []

    def respond(request):
        requests.append((request.method, request.url.path))
        return httpx.Response(200, json={"status": "pending"})

    client = httpx.Client(transport=httpx.MockTransport(respond))
    assert ComfyUIBackend("http://fake", client).job_status("cf-1") == "pending"
    assert requests == [("GET", "/api/jobs/cf-1")]


def test_job_status_transport_failure_is_unavailable(fake_comfyui):
    backend = ComfyUIBackend(fake_comfyui.base_url, fake_comfyui.client())
    fake_comfyui.down = True
    with pytest.raises(BackendUnavailable, match="fake ComfyUI is down"):
        backend.job_status("ref")


@pytest.mark.parametrize("payload", [{}, {"status": 1}, {"status": ""}, [], None])
def test_job_status_rejects_invalid_response(payload):
    import httpx

    client = httpx.Client(
        transport=httpx.MockTransport(lambda _: httpx.Response(200, json=payload))
    )
    with pytest.raises(BackendUnavailable):
        ComfyUIBackend("http://fake", client).job_status("ref")


def test_dequeue_removes_only_a_pending_prompt(fake_comfyui) -> None:
    backend = ComfyUIBackend(fake_comfyui.base_url, fake_comfyui.client())
    running = backend.submit({})
    pending = backend.submit({})
    finished = backend.submit({})
    fake_comfyui.start(running)
    fake_comfyui.complete(finished, {})

    for ref in (pending, running, finished, "unknown"):
        backend.dequeue(ref)

    request = next(
        sent
        for sent in fake_comfyui.requests
        if sent["method"] == "POST" and sent["path"] == "/queue"
    )
    assert request["path"] == "/queue"
    assert fake_comfyui.dequeue_bodies[0] == {"delete": [pending]}
    assert fake_comfyui.dequeues == [pending, running, finished, "unknown"]
    assert backend.queue_snapshot() == QueueSnapshot(
        running=frozenset({running}), pending=frozenset()
    )
    assert backend.outcome(finished) is not None
    assert fake_comfyui.cancels == []

    for status in (400, 404, 500):
        fake_comfyui.response_status = status
        with pytest.raises(BackendUnavailable, match=str(status)):
            backend.dequeue(pending)
