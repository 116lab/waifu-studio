"""Restricted HTTP client for the internal models helper."""

from __future__ import annotations

import os
import re
from typing import Literal
from urllib.parse import quote

import httpx

from waifu_api.models_engine import FailureReason, ModelState
from waifu_api.models_lock import ModelsLock

_ROW_KEYS = frozenset(
    {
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
)
_MODEL_LIST_KEYS = frozenset({"lock_digest", "busy", "models"})
_CONFLICT_CODES = frozenset({"busy", "already_present", "not_present", "stale"})
_CONFLICT_KEYS = frozenset({frozenset({"detail"}), frozenset({"detail", "code"})})
_KINDS = frozenset(
    {"checkpoint", "vae", "lora", "upscaler", "tagger", "detector", "other"}
)

HelperCode = Literal[
    "busy",
    "already_present",
    "not_present",
    "stale",
    "unknown model",
    "rejected",
    "unreachable",
]


class ModelsHelperError(Exception):
    """A closed helper result; remote response bodies are never retained."""

    def __init__(self, code: HelperCode) -> None:
        super().__init__(code)
        self.code = code


class ModelsClient:
    """Call only fixed helper paths for filenames present in the api lock."""

    def __init__(
        self,
        lock: ModelsLock,
        *,
        lock_digest: str,
        base_url: str | None = None,
        token: str | None = None,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        self._entries = {entry.filename: entry for entry in lock.models}
        self.lock_digest = lock_digest
        self.base_url = (
            base_url
            or os.environ.get("WAIFU_MODELS_HELPER_URL")
            or "http://models-helper:8001"
        )
        configured_token = os.environ.get("WAIFU_ADMIN_TOKEN")
        self.token = token if token is not None else configured_token
        self._http = httpx.Client(
            base_url=self.base_url,
            follow_redirects=False,
            timeout=httpx.Timeout(connect=1.0, read=3.0, write=3.0, pool=1.0),
            trust_env=False,
            transport=transport,
        )

    @property
    def http_client(self) -> httpx.Client:
        return self._http

    def close(self) -> None:
        self._http.close()

    def has_model(self, filename: str) -> bool:
        return filename in self._entries

    def get_models(self) -> dict[str, object]:
        response = self._request("GET", "/models")
        if response.status_code != 200:
            self._raise_for_response(response)
        data = self._json_object(response)
        if data is None or frozenset(data) != _MODEL_LIST_KEYS:
            raise ModelsHelperError("unreachable")
        digest = data.get("lock_digest")
        busy = data.get("busy")
        rows = data.get("models")
        if (
            not isinstance(digest, str)
            or re.fullmatch(r"[0-9a-f]{64}", digest) is None
            or type(busy) is not bool
            or not isinstance(rows, list)
        ):
            raise ModelsHelperError("unreachable")
        parsed_rows = [
            self._validate_row(row, allow_unknown_filename=True) for row in rows
        ]
        if digest == self.lock_digest and (
            len(parsed_rows) != len(self._entries)
            or {row["filename"] for row in parsed_rows} != set(self._entries)
        ):
            raise ModelsHelperError("unreachable")
        return {"lock_digest": digest, "busy": busy, "models": parsed_rows}

    def get_model(self, filename: str) -> dict[str, object]:
        encoded = self._encoded_filename(filename)
        response = self._request("GET", f"/models/{encoded}")
        return self._row_response(response, filename)

    def download(self, filename: str) -> dict[str, object]:
        encoded = self._encoded_filename(filename)
        response = self._request(
            "POST",
            f"/models/{encoded}/download",
            headers={"X-Lock-Digest": self.lock_digest},
        )
        return self._row_response(response, filename)

    def verify(self, filename: str) -> dict[str, object]:
        encoded = self._encoded_filename(filename)
        response = self._request(
            "POST",
            f"/models/{encoded}/verify",
            headers={"X-Lock-Digest": self.lock_digest},
        )
        return self._row_response(response, filename)

    def cancel(self, discard: bool) -> dict[str, bool]:
        response = self._request(
            "POST",
            "/models/cancel",
            params={"discard": discard},
            headers={"X-Lock-Digest": self.lock_digest},
        )
        if response.status_code != 200:
            self._raise_for_response(response)
        data = self._json_object(response)
        if data is None or frozenset(data) != {"cancelled"}:
            raise ModelsHelperError("unreachable")
        cancelled = data.get("cancelled")
        if type(cancelled) is not bool:
            raise ModelsHelperError("unreachable")
        return {"cancelled": cancelled}

    def _encoded_filename(self, filename: str) -> str:
        if filename not in self._entries:
            raise ModelsHelperError("unknown model")
        return quote(filename, safe="")

    def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, bool] | None = None,
        headers: dict[str, str] | None = None,
    ) -> httpx.Response:
        try:
            return self._http.request(
                method,
                path,
                params=params,
                headers={"X-Admin-Token": self.token or "", **(headers or {})},
            )
        except Exception:  # noqa: BLE001 - helper failures stay opaque to callers.
            raise ModelsHelperError("unreachable") from None

    def _json_object(self, response: httpx.Response) -> dict[str, object] | None:
        content_type = response.headers.get("content-type", "")
        if content_type.split(";", maxsplit=1)[0].strip().lower() != "application/json":
            return None
        try:
            data = response.json()
        except Exception:  # noqa: BLE001 - malformed helper JSON is unreachable.
            return None
        return data if isinstance(data, dict) else None

    def _raise_for_response(self, response: httpx.Response) -> None:
        if response.status_code == 403:
            raise ModelsHelperError("rejected")
        if response.status_code == 404:
            raise ModelsHelperError("unknown model")
        if response.status_code == 409:
            data = self._json_object(response)
            detail = data.get("detail") if data is not None else None
            if (
                frozenset(data or {}) in _CONFLICT_KEYS
                and isinstance(detail, str)
                and detail in _CONFLICT_CODES
            ):
                raise ModelsHelperError(detail)  # type: ignore[arg-type]
        raise ModelsHelperError("unreachable")

    def _validate_row(
        self, value: object, *, allow_unknown_filename: bool = False
    ) -> dict[str, object]:
        if not isinstance(value, dict) or frozenset(value) != _ROW_KEYS:
            raise ModelsHelperError("unreachable")
        filename = value.get("filename")
        kind = value.get("kind")
        size = value.get("size")
        state = value.get("state")
        operation = value.get("operation")
        lock_digest = value.get("lock_digest")
        bytes_done = value.get("bytes_done")
        total = value.get("total")
        reason = value.get("reason")
        needs_token = value.get("needs_token")
        downloadable = value.get("downloadable")
        if (
            not isinstance(filename, str)
            or (not allow_unknown_filename and filename not in self._entries)
            or not isinstance(kind, str)
            or kind not in _KINDS
            or type(size) is not int
            or size <= 0
            or not isinstance(state, str)
            or state not in {member.value for member in ModelState}
            or (
                operation is not None
                and (
                    not isinstance(operation, str)
                    or operation not in {"download", "verify"}
                )
            )
            or not isinstance(lock_digest, str)
            or re.fullmatch(r"[0-9a-f]{64}", lock_digest) is None
            or (
                bytes_done is not None
                and (type(bytes_done) is not int or bytes_done < 0)
            )
            or (total is not None and (type(total) is not int or total < 0))
            or (
                reason is not None
                and (
                    not isinstance(reason, str)
                    or reason not in {member.value for member in FailureReason}
                )
            )
            or type(needs_token) is not bool
            or type(downloadable) is not bool
            or ((state == ModelState.DOWNLOADING.value) != (operation is not None))
        ):
            raise ModelsHelperError("unreachable")
        return {
            "filename": filename,
            "kind": kind,
            "size": size,
            "state": state,
            "operation": operation,
            "lock_digest": lock_digest,
            "bytes_done": bytes_done,
            "total": total,
            "reason": reason,
            "needs_token": needs_token,
            "downloadable": downloadable,
        }

    def _row_response(
        self, response: httpx.Response, filename: str
    ) -> dict[str, object]:
        if response.status_code not in {200, 202}:
            self._raise_for_response(response)
        row = self._validate_row(self._json_object(response) or {})
        if row["filename"] != filename:
            raise ModelsHelperError("unreachable")
        return row
