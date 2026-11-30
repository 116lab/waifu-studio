import json
from email.parser import BytesParser
from email.policy import default
from typing import Any

import httpx


class FakeComfyUI:
    """Encode source uploads, POST /prompt, GET /queue and GET /history responses.

    This is not real ComfyUI, and drift in real responses is not caught.
    """

    base_url = "http://comfyui:8188"

    def __init__(self) -> None:
        self.prompts: list[dict[str, Any]] = []
        self._pending: list[list[Any]] = []
        self._running: list[list[Any]] = []
        self._history: dict[str, dict[str, Any]] = {}
        self._images: dict[tuple[str, str, str], bytes] = {}
        self.uploads: list[dict[str, Any]] = []
        self.uploaded_image_names: set[str] = set()
        self.available_lora_files: set[str] = set()
        self.checkpoint_files: set[str] = set()
        self.requests: list[dict[str, Any]] = []
        self.status_route_failures: dict[str, str] = {}
        self.status_payloads: dict[str, Any] = {}
        self._next_id = 1
        self._next_rejection: str | None = None
        self._next_rejection_with_node_details = True
        self.queue_requests = 0
        self.read_error = False
        self.response_status: int | None = None
        self.view_error = False
        self.view_requests: list[dict[str, str]] = []
        self.down = False
        self.history_deletes: list[dict[str, Any]] = []
        self.history_delete_status = 200
        self.cancels: list[str] = []
        self.dequeues: list[str] = []
        self.dequeue_bodies: list[dict[str, Any]] = []
        # Answers a dequeue as ComfyUI does but leaves the prompt pending, as no faithful
        # ComfyUI would; it tests that the api does not trust the answer alone.
        self.ignore_dequeue = False
        self.cancel_history_delay = 0
        self.job_status_requests: list[str] = []
        self.job_status_error = False
        self._late_history: dict[str, int] = {}

    def client(self) -> httpx.Client:
        return httpx.Client(
            transport=httpx.MockTransport(self._handle), base_url=self.base_url
        )

    def start(self, ref: str) -> None:
        entry = self._remove_queued(ref)
        self._running.append(entry)

    def complete(self, ref: str, outputs: dict[str, Any]) -> None:
        self._remove_queued(ref)
        self.set_history(ref, outputs)

    def set_history(self, ref: str, outputs: dict[str, Any]) -> None:
        self._history[ref] = {
            "status": {
                "status_str": "success",
                "completed": True,
                "messages": [],
            },
            "outputs": outputs,
        }

    def set_image(self, filename: str, subfolder: str, type: str, data: bytes) -> None:
        self._images[(filename, subfolder, type)] = data

    def fail(self, ref: str, message: str) -> None:
        self._remove_queued(ref)
        self._history[ref] = {
            "status": {
                "status_str": "error",
                "completed": False,
                "messages": [["execution_error", {"exception_message": message}]],
            },
            "outputs": {},
        }

    def restart(self) -> None:
        self._pending.clear()
        self._running.clear()
        self._history.clear()
        self._late_history.clear()
        self.uploaded_image_names.clear()

    def reject_next(self, message: str, *, with_node_details: bool = True) -> None:
        self._next_rejection = message
        self._next_rejection_with_node_details = with_node_details

    def _remove_queued(self, ref: str) -> list[Any]:
        for queue in (self._pending, self._running):
            for index, entry in enumerate(queue):
                if entry[1] == ref:
                    return queue.pop(index)
        raise KeyError(ref)

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(
            {
                "method": request.method,
                "path": request.url.path,
                "timeout": request.extensions.get("timeout"),
            }
        )
        if request.method == "GET" and request.url.path == "/view":
            self.view_requests.append(dict(request.url.params))
        if self.down:
            raise httpx.ConnectError("fake ComfyUI is down", request=request)
        if self.read_error:
            raise httpx.ReadError("fake ComfyUI read failed", request=request)
        if self.response_status is not None:
            return httpx.Response(
                self.response_status, json={"error": "fake status response"}
            )

        status_failure = self.status_route_failures.get(request.url.path)
        if status_failure == "connection":
            raise httpx.ConnectError("fake status connection failed", request=request)
        if status_failure == "timeout":
            raise httpx.ReadTimeout("fake status request timed out", request=request)
        if status_failure == "http_500":
            return httpx.Response(500, json={"error": "fake status failure"})
        if status_failure == "non_json":
            return httpx.Response(200, content=b"not json")

        if request.method == "GET" and request.url.path == "/system_stats":
            return httpx.Response(
                200,
                json=self.status_payloads.get(
                    "/system_stats",
                    {
                        "system": {
                            "comfyui_version": "0.42.4",
                            "pytorch_version": "2.14.1+cu130",
                            "python_version": "3.13.9",
                            "argv": [
                                "--extra-model-paths-config",
                                "/etc/comfyui/extra.yaml",
                                "http://comfyui:8188",
                            ],
                            "os": "posix",
                            "ram_total": 16_000_000_000,
                        },
                        "devices": [
                            {
                                "name": (
                                    "cuda:0 NVIDIA GeForce RTX 4060 Laptop GPU "
                                    ": cudaMallocAsync"
                                ),
                                "type": "cuda",
                                "index": 0,
                                "vram_total": 8_585_216_000,
                                "vram_free": 7_440_695_296,
                                "torch_vram_total": 0,
                                "torch_vram_free": 0,
                            }
                        ],
                    },
                ),
            )

        if (
            request.method == "GET"
            and request.url.path == "/object_info/CheckpointLoaderSimple"
        ):
            return httpx.Response(
                200,
                json=self.status_payloads.get(
                    request.url.path,
                    {
                        "CheckpointLoaderSimple": {
                            "input": {
                                "required": {
                                    "ckpt_name": [sorted(self.checkpoint_files), {}]
                                }
                            }
                        }
                    },
                ),
            )

        if request.method == "GET" and request.url.path == "/object_info/LoraLoader":
            return httpx.Response(
                200,
                json=self.status_payloads.get(
                    request.url.path,
                    {
                        "LoraLoader": {
                            "input": {
                                "required": {
                                    "lora_name": [
                                        sorted(self.available_lora_files),
                                        {},
                                    ]
                                }
                            }
                        }
                    },
                ),
            )

        if request.method == "POST" and request.url.path == "/upload/image":
            headers = (
                b"MIME-Version: 1.0\r\nContent-Type: "
                + request.headers["content-type"].encode("ascii")
                + b"\r\n\r\n"
            )
            message = BytesParser(policy=default).parsebytes(headers + request.content)
            fields: dict[str, str] = {}
            filename: str | None = None
            image_data: bytes | None = None
            for part in message.iter_parts():
                field_name = part.get_param("name", header="content-disposition")
                payload = part.get_payload(decode=True) or b""
                if field_name == "image":
                    filename = part.get_filename()
                    image_data = payload
                elif isinstance(field_name, str):
                    fields[field_name] = payload.decode("utf-8", errors="replace")
            if filename is None or image_data is None:
                return httpx.Response(400, json={"error": "image file is required"})
            self.uploads.append(
                {"filename": filename, "data": image_data, "fields": fields}
            )
            if fields != {"type": "temp", "overwrite": "true"}:
                return httpx.Response(400, json={"error": "invalid upload fields"})
            self.uploaded_image_names.add(f"{filename} [temp]")
            return httpx.Response(
                200,
                json={"name": filename, "subfolder": "", "type": "temp"},
            )

        if request.method == "POST" and request.url.path == "/prompt":
            body = json.loads(request.content)
            prompt = body.get("prompt", {})
            nodes = prompt.values() if isinstance(prompt, dict) else ()
            for node in nodes:
                if not isinstance(node, dict) or node.get("class_type") not in {
                    "LoadImage",
                    "LoadImageMask",
                }:
                    continue
                image_name = node.get("inputs", {}).get("image")
                if image_name not in self.uploaded_image_names:
                    return httpx.Response(
                        400,
                        json={"error": "LoadImage name was not uploaded"},
                    )
            self.prompts.append(body)
            for node_id, node in prompt.items():
                if not isinstance(node, dict) or node.get("class_type") != "LoraLoader":
                    continue
                lora_name = node.get("inputs", {}).get("lora_name")
                if lora_name in self.available_lora_files:
                    continue
                details = (
                    f"lora_name: {lora_name!r} not in "
                    f"{sorted(self.available_lora_files)!r}"
                )
                message = "Prompt outputs failed validation"
                return httpx.Response(
                    400,
                    json={
                        "error": {
                            "type": "prompt_outputs_failed_validation",
                            "message": message,
                            "details": [f"{message}: {details}"],
                            "extra_info": {},
                        },
                        "node_errors": {
                            node_id: {
                                "errors": [
                                    {
                                        "type": "value_not_in_list",
                                        "message": "Value not in list",
                                        "details": details,
                                        "extra_info": {},
                                    }
                                ],
                                "dependent_outputs": ["7"],
                                "class_type": "LoraLoader",
                            }
                        },
                    },
                )
            if self._next_rejection is not None:
                message = self._next_rejection
                with_node_details = self._next_rejection_with_node_details
                self._next_rejection = None
                self._next_rejection_with_node_details = True
                payload = {
                    "error": {
                        "type": "prompt_outputs_failed_validation",
                        "message": message,
                        "details": [],
                        "extra_info": {},
                    }
                }
                if with_node_details:
                    details = (
                        "ckpt_name: 'missing.safetensors' not in "
                        "['example-model.safetensors']"
                    )
                    payload["error"]["details"] = [f"{message}: {details}"]
                    payload["node_errors"] = {
                        "1": {
                            "errors": [
                                {
                                    "type": "value_not_in_list",
                                    "message": "Value not in list",
                                    "details": details,
                                    "extra_info": {},
                                }
                            ],
                            "dependent_outputs": ["7"],
                            "class_type": "CheckpointLoaderSimple",
                        }
                    }
                return httpx.Response(400, json=payload)

            ref = f"cf-{self._next_id}"
            self._pending.append([self._next_id, ref])
            self._next_id += 1
            return httpx.Response(200, json={"prompt_id": ref})

        if request.method == "GET" and request.url.path == "/queue":
            self.queue_requests += 1
            return httpx.Response(
                200,
                json={
                    "queue_running": self._running,
                    "queue_pending": self._pending,
                },
            )

        if request.method == "POST" and request.url.path == "/queue":
            # Like ComfyUI's delete_queue_item: only a pending prompt is removed, and the answer
            # is 200 either way.
            body = json.loads(request.content)
            self.dequeue_bodies.append(body)
            for ref in body.get("delete", []):
                self.dequeues.append(ref)
                if not self.ignore_dequeue:
                    self._pending[:] = [
                        entry for entry in self._pending if entry[1] != ref
                    ]
            return httpx.Response(200)

        if request.method == "GET" and request.url.path.startswith("/api/jobs/"):
            ref = request.url.path.removeprefix("/api/jobs/")
            self.job_status_requests.append(ref)
            if self.job_status_error:
                raise httpx.ReadError("fake ComfyUI job status failed", request=request)
            if ref in self._late_history:
                if self._late_history[ref] <= 0:
                    self._late_history.pop(ref)
                    self._remove_queued(ref)
                    self._history[ref] = {
                        "status": {
                            "status_str": "error",
                            "messages": [["execution_interrupted", {}]],
                        },
                        "outputs": {},
                    }
                else:
                    self._late_history[ref] -= 1
            if ref in self._history:
                history_status = self._history[ref]["status"]
                if any(
                    message[0] == "execution_interrupted"
                    for message in history_status["messages"]
                ):
                    status = "cancelled"
                else:
                    status = (
                        "completed"
                        if history_status["status_str"] == "success"
                        else "failed"
                    )
            elif any(entry[1] == ref for entry in self._running):
                status = "in_progress"
            elif any(entry[1] == ref for entry in self._pending):
                status = "pending"
            else:
                return httpx.Response(404, json={"error": "Job not found"})
            return httpx.Response(200, json={"id": ref, "status": status})

        if request.method == "POST" and request.url.path.startswith("/api/jobs/"):
            ref = request.url.path.removeprefix("/api/jobs/").removesuffix("/cancel")
            self.cancels.append(ref)
            if ref in self._late_history:
                return httpx.Response(200, json={"cancelled": True})
            if any(entry[1] == ref for entry in self._running):
                self._late_history[ref] = self.cancel_history_delay
            else:
                try:
                    self._remove_queued(ref)
                except KeyError:
                    return httpx.Response(200, json={"cancelled": False})
            return httpx.Response(200, json={"cancelled": True})

        if request.method == "POST" and request.url.path == "/history":
            body = json.loads(request.content)
            self.history_deletes.append(body)
            if self.history_delete_status != 200:
                return httpx.Response(self.history_delete_status)
            for ref in body["delete"]:
                self._history.pop(ref, None)
            return httpx.Response(200)

        if request.method == "GET" and request.url.path.startswith("/history/"):
            ref = request.url.path.removeprefix("/history/")
            if ref not in self._history:
                return httpx.Response(200, json={})
            return httpx.Response(200, json={ref: self._history[ref]})

        if request.method == "GET" and request.url.path == "/view":
            if self.view_error:
                return httpx.Response(503, json={"error": "image unavailable"})
            image = self._images.get(
                (
                    request.url.params.get("filename", ""),
                    request.url.params.get("subfolder", ""),
                    request.url.params.get("type", ""),
                )
            )
            if image is None:
                return httpx.Response(404, json={"error": "image not found"})
            return httpx.Response(
                200, content=image, headers={"content-type": "image/png"}
            )

        return httpx.Response(404, json={"error": "not found"})
