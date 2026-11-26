from typing import Any

import httpx

from waifu_api.backend import (
    BackendDevice,
    BackendRejected,
    BackendStatus,
    BackendUnavailable,
    ImageRef,
    Outcome,
    QueueSnapshot,
)

_STATUS_UNAVAILABLE = object()
_STATUS_TIMEOUT_SECONDS = 3.0


class ComfyUIBackend:
    def __init__(self, base_url: str, client: httpx.Client | None = None) -> None:
        self.base_url = base_url.rstrip("/")
        self._owns_client = client is None
        self.client = client if client is not None else httpx.Client()

    def close(self) -> None:
        if self._owns_client:
            self.client.close()

    def upload_image(self, name: str, data: bytes) -> str:
        response = self._request(
            "POST",
            "/upload/image",
            data={"type": "temp", "overwrite": "true"},
            files={"image": (name, data)},
        )
        if 400 <= response.status_code < 500:
            raise BackendRejected(
                self._rejection_message(
                    response, fallback="ComfyUI rejected image upload"
                )
            )
        payload = self._json(response)
        uploaded_name = payload.get("name") if isinstance(payload, dict) else None
        if not isinstance(uploaded_name, str) or not uploaded_name:
            raise BackendUnavailable("ComfyUI returned no uploaded image name")
        return f"{uploaded_name} [temp]"

    def submit(self, prompt: dict[str, Any]) -> str:
        response = self._request(
            "POST",
            "/prompt",
            json={"prompt": prompt, "client_id": "waifu-api"},
        )
        if response.status_code == 400:
            raise BackendRejected(self._rejection_message(response))

        payload = self._json(response)
        prompt_id = payload.get("prompt_id") if isinstance(payload, dict) else None
        if not isinstance(prompt_id, str):
            raise BackendUnavailable("ComfyUI returned no prompt_id")
        return prompt_id

    def cancel(self, ref: str) -> bool:
        response = self._request("POST", f"/api/jobs/{ref}/cancel")
        payload = self._json(response)
        if not isinstance(payload, dict) or type(payload.get("cancelled")) is not bool:
            raise BackendUnavailable("ComfyUI returned an invalid cancel response")
        return payload["cancelled"]

    def dequeue(self, ref: str) -> None:
        """Removes a prompt only while it waits in the pending queue; never interrupts one.

        ComfyUI deletes the item under its queue's lock only if it is still pending, and answers
        200 whether or not it removed anything, so the caller reads the queue afterwards.
        """
        response = self._request("POST", "/queue", json={"delete": [ref]})
        if not 200 <= response.status_code < 300:
            raise BackendUnavailable(f"ComfyUI returned HTTP {response.status_code}")

    def job_status(self, ref: str) -> str | None:
        response = self._request("GET", f"/api/jobs/{ref}")
        if response.status_code == 404:
            return None
        payload = self._json(response)
        status = payload.get("status") if isinstance(payload, dict) else None
        if not isinstance(status, str) or not status:
            raise BackendUnavailable("ComfyUI returned an invalid job status response")
        return status

    def queue_snapshot(self) -> QueueSnapshot:
        response = self._request("GET", "/queue")
        payload = self._json(response)
        if not isinstance(payload, dict):
            raise BackendUnavailable("ComfyUI returned an invalid queue response")

        refs: dict[str, frozenset[str]] = {}
        for queue_name in ("queue_running", "queue_pending"):
            entries = payload.get(queue_name)
            if not isinstance(entries, list):
                raise BackendUnavailable("ComfyUI returned an invalid queue response")
            names: set[str] = set()
            for entry in entries:
                if (
                    not isinstance(entry, (list, tuple))
                    or len(entry) < 2
                    or not isinstance(entry[1], str)
                ):
                    raise BackendUnavailable(
                        "ComfyUI returned an invalid queue response"
                    )
                names.add(entry[1])
            refs[queue_name] = frozenset(names)
        return QueueSnapshot(
            running=refs["queue_running"], pending=refs["queue_pending"]
        )

    def outcome(self, ref: str) -> Outcome | None:
        response = self._request("GET", f"/history/{ref}")
        payload = self._json(response)
        if not isinstance(payload, dict) or not payload:
            return None

        entry = payload.get(ref)
        if not isinstance(entry, dict):
            return None
        status = entry.get("status")
        if not isinstance(status, dict):
            return None

        outputs = entry.get("outputs", {})
        if not isinstance(outputs, dict):
            return None
        images = self._history_images(outputs)

        status_str = status.get("status_str")
        if status_str == "success" and status.get("completed") is True:
            return Outcome(
                status="succeeded",
                outputs=outputs,
                error=None,
                images=images,
            )
        if status_str == "error":
            return Outcome(
                status="failed",
                outputs=outputs,
                error=self._history_error(status.get("messages")),
                images=images,
            )
        return None

    def delete_history(self, ref: str) -> None:
        response = self._request("POST", "/history", json={"delete": [ref]})
        if not 200 <= response.status_code < 300:
            raise BackendUnavailable(f"ComfyUI returned HTTP {response.status_code}")

    def fetch_image(self, image: ImageRef) -> bytes:
        response = self._request(
            "GET",
            "/view",
            params={
                "filename": image.filename,
                "subfolder": image.subfolder,
                "type": image.type,
            },
        )
        if not 200 <= response.status_code < 300:
            raise BackendUnavailable(f"ComfyUI returned HTTP {response.status_code}")
        return response.content

    def status(self) -> BackendStatus:
        system_stats = self._status_json("/system_stats")
        if not self._has_system_stats_shape(system_stats):
            return BackendStatus(
                reachable=False,
                backend_version=None,
                pytorch_version=None,
                devices=(),
                queue_running=None,
                queue_pending=None,
                checkpoint_files=None,
                lora_files=None,
            )

        queue = self._status_json("/queue")
        checkpoints = self._status_json("/object_info/CheckpointLoaderSimple")
        loras = self._status_json("/object_info/LoraLoader")

        system = system_stats.get("system")
        return BackendStatus(
            reachable=True,
            backend_version=self._status_string(system, "comfyui_version"),
            pytorch_version=self._status_string(system, "pytorch_version"),
            devices=self._status_devices(system_stats.get("devices")),
            queue_running=self._queue_count(queue, "queue_running"),
            queue_pending=self._queue_count(queue, "queue_pending"),
            checkpoint_files=self._loader_files(
                checkpoints,
                loader="CheckpointLoaderSimple",
                input_name="ckpt_name",
            ),
            lora_files=self._loader_files(
                loras,
                loader="LoraLoader",
                input_name="lora_name",
            ),
        )

    @staticmethod
    def _has_system_stats_shape(payload: Any) -> bool:
        return isinstance(payload, dict) and (
            isinstance(payload.get("system"), dict)
            or isinstance(payload.get("devices"), list)
        )

    def _status_json(self, path: str) -> Any:
        try:
            response = self._request(
                "GET",
                path,
                timeout=_STATUS_TIMEOUT_SECONDS,
            )
            return self._json(response)
        except BackendUnavailable:
            return _STATUS_UNAVAILABLE

    @staticmethod
    def _status_string(system: Any, name: str) -> str | None:
        if not isinstance(system, dict):
            return None
        value = system.get(name)
        return value[:200] if isinstance(value, str) else None

    @staticmethod
    def _status_devices(value: Any) -> tuple[BackendDevice, ...]:
        if not isinstance(value, list):
            return ()
        devices: list[BackendDevice] = []
        for item in value:
            if not isinstance(item, dict):
                continue
            name = item.get("name")
            vram_total = item.get("vram_total")
            vram_free = item.get("vram_free")
            if (
                not isinstance(name, str)
                or type(vram_total) is not int
                or type(vram_free) is not int
                or vram_total < 0
                or vram_free < 0
            ):
                continue
            devices.append(
                BackendDevice(
                    name=name[:200],
                    vram_total=vram_total,
                    vram_free=vram_free,
                )
            )
        return tuple(devices)

    @staticmethod
    def _queue_count(payload: Any, name: str) -> int | None:
        if not isinstance(payload, dict):
            return None
        value = payload.get(name)
        return len(value) if isinstance(value, list) else None

    @staticmethod
    def _loader_files(
        payload: Any,
        *,
        loader: str,
        input_name: str,
    ) -> frozenset[str] | None:
        if not isinstance(payload, dict):
            return None
        node = payload.get(loader)
        if not isinstance(node, dict):
            return None
        input_data = node.get("input")
        required = input_data.get("required") if isinstance(input_data, dict) else None
        if not isinstance(required, dict):
            return None
        declaration = required.get(input_name)
        if (
            not isinstance(declaration, list)
            or not declaration
            or not isinstance(declaration[0], list)
            or not all(isinstance(filename, str) for filename in declaration[0])
        ):
            return None
        return frozenset(declaration[0])

    def _request(self, method: str, path: str, **kwargs: Any) -> httpx.Response:
        try:
            response = self.client.request(method, f"{self.base_url}{path}", **kwargs)
        except httpx.TransportError as exc:
            raise BackendUnavailable(str(exc)) from exc
        except (httpx.InvalidURL, httpx.HTTPError) as exc:
            raise BackendUnavailable(str(exc)) from exc
        if response.status_code >= 500:
            raise BackendUnavailable(f"ComfyUI returned HTTP {response.status_code}")
        return response

    @staticmethod
    def _json(response: httpx.Response) -> Any:
        if not 200 <= response.status_code < 300:
            raise BackendUnavailable(f"ComfyUI returned HTTP {response.status_code}")
        try:
            return response.json()
        except ValueError as exc:
            raise BackendUnavailable("ComfyUI returned a non-JSON response") from exc

    @staticmethod
    def _rejection_message(
        response: httpx.Response, *, fallback: str = "ComfyUI rejected prompt"
    ) -> str:
        try:
            payload = response.json()
        except ValueError:
            payload = None

        if isinstance(payload, dict):
            error = payload.get("error")
            if isinstance(error, dict):
                message = error.get("message") or error.get("details")
                if isinstance(message, str) and message:
                    node_errors = payload.get("node_errors")
                    if isinstance(node_errors, dict):
                        parts = []
                        for node_id, node_error in node_errors.items():
                            if not isinstance(node_error, dict):
                                continue
                            class_type = node_error.get("class_type")
                            class_name = (
                                class_type if isinstance(class_type, str) else "unknown"
                            )
                            errors = node_error.get("errors")
                            if not isinstance(errors, list):
                                continue
                            for node_detail in errors:
                                if not isinstance(node_detail, dict):
                                    continue
                                detail = node_detail.get("details") or node_detail.get(
                                    "message"
                                )
                                if isinstance(detail, str) and detail:
                                    parts.append(
                                        f"node {node_id} ({class_name}): {detail}"
                                    )
                        if parts:
                            return f"{message}: {'; '.join(parts)}"
                    return message
            elif isinstance(error, str) and error:
                return error
            message = payload.get("message")
            if isinstance(message, str) and message:
                return message

        return response.text.strip() or f"{fallback} (HTTP {response.status_code})"

    @staticmethod
    def _history_error(messages: Any) -> str | None:
        if not isinstance(messages, list):
            return None

        for message in messages:
            detail: Any = message
            if isinstance(message, (list, tuple)) and len(message) > 1:
                detail = message[1]
            if isinstance(detail, dict):
                for key in ("exception_message", "message", "details"):
                    value = detail.get(key)
                    if isinstance(value, str) and value:
                        return value
            elif isinstance(detail, str) and detail:
                return detail
        return None

    @staticmethod
    def _history_images(outputs: dict[str, Any]) -> tuple[ImageRef, ...]:
        images: list[ImageRef] = []
        output_entries = list(outputs.values())
        if "images" in outputs:
            output_entries.insert(0, outputs)
        for output in output_entries:
            if not isinstance(output, dict):
                continue
            entries = output.get("images")
            if not isinstance(entries, list):
                continue
            for entry in entries:
                if not isinstance(entry, dict):
                    continue
                filename = entry.get("filename")
                if not isinstance(filename, str) or not filename:
                    continue
                subfolder = entry.get("subfolder", "")
                image_type = entry.get("type", "output")
                if not isinstance(subfolder, str) or not isinstance(image_type, str):
                    continue
                images.append(
                    ImageRef(
                        filename=filename,
                        subfolder=subfolder,
                        type=image_type,
                    )
                )
        return tuple(images)
