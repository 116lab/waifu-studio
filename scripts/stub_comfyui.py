#!/usr/bin/env python3
"""Small HTTP ComfyUI stand-in for local smoke tests."""

from __future__ import annotations

import argparse
import binascii
import os
import shutil
import struct
import sys
import threading
import time
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from apps.api.tests.fakes.definitions import write_synthetic_repository
from apps.api.tests.fakes.fake_comfyui import FakeComfyUI


def _png_chunk(kind: bytes, contents: bytes) -> bytes:
    chunk = kind + contents
    return (
        struct.pack(">I", len(contents))
        + chunk
        + struct.pack(">I", binascii.crc32(chunk) & 0xFFFFFFFF)
    )


def _tiny_png() -> bytes:
    header = struct.pack(">IIBBBBB", 1, 1, 8, 6, 0, 0, 0)
    pixel = zlib.compress(b"\x00\x00\x00\x00\xff")
    return (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", header)
        + _png_chunk(b"IDAT", pixel)
        + _png_chunk(b"IEND", b"")
    )


class StubState:
    def __init__(self, fail_jobs: bool, delay: float) -> None:
        self.fake = FakeComfyUI()
        self.fail_jobs = fail_jobs
        self.delay = delay
        self.lock = threading.Lock()
        self.png = _tiny_png()

    def request(self, method: str, target: str, body: bytes) -> httpx.Response:
        if method == "GET" and urlsplit(target).path == "/health":
            return httpx.Response(200, json={"status": "ok"})

        request = httpx.Request(
            method,
            f"http://stub{target}",
            content=body if body else None,
        )
        with self.lock:
            response = self.fake._handle(request)

        if method == "POST" and urlsplit(target).path == "/prompt":
            payload = response.json() if response.status_code == 200 else {}
            prompt_id = payload.get("prompt_id") if isinstance(payload, dict) else None
            if isinstance(prompt_id, str):
                threading.Thread(
                    target=self._finish_prompt, args=(prompt_id,), daemon=True
                ).start()
        return response

    def _finish_prompt(self, prompt_id: str) -> None:
        time.sleep(self.delay)
        with self.lock:
            if self.fail_jobs:
                self.fake.fail(prompt_id, "stub configured to fail jobs")
                return
            self.fake.start(prompt_id)
            self.fake.set_image("stub.png", "", "temp", self.png)
            self.fake.complete(
                prompt_id,
                {
                    "7": {
                        "images": [
                            {
                                "filename": "stub.png",
                                "subfolder": "",
                                "type": "temp",
                            }
                        ]
                    }
                },
            )


def _handler(state: StubState) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, _format: str, *_args: object) -> None:
            return

        def _dispatch(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(length) if length else b""
            response = state.request(self.command, self.path, body)
            data = response.content
            self.send_response(response.status_code)
            self.send_header(
                "Content-Type", response.headers.get("content-type", "application/json")
            )
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                pass

        do_GET = _dispatch
        do_POST = _dispatch

    return Handler


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int)
    parser.add_argument("--write-deployment", type=Path)
    args = parser.parse_args()

    if args.write_deployment is not None:
        _workflows, presets, _lock = write_synthetic_repository(args.write_deployment)
        shutil.copyfile(presets / "deploy.yaml", args.write_deployment / "deploy.yaml")
        return
    if args.port is None:
        parser.error("--port is required unless --write-deployment is given")

    fail_jobs = os.environ.get("STUB_COMFYUI_FAIL_JOBS", "").lower() in {
        "1",
        "true",
        "yes",
    }
    delay = float(os.environ.get("STUB_COMFYUI_DELAY_SECONDS", "0.15"))
    server = ThreadingHTTPServer(
        (args.host, args.port), _handler(StubState(fail_jobs, delay))
    )
    server.daemon_threads = True
    print(f"stub ComfyUI listening on http://{args.host}:{args.port}", flush=True)
    try:
        server.serve_forever(poll_interval=0.1)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
