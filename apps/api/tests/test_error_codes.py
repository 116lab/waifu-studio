from __future__ import annotations

import os
import re
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient
from waifu_api.app import create_app
from waifu_api.comfyui import ComfyUIBackend
from waifu_api.errors import (
    CodedHTTPException,
    ErrorCode,
    http_exception_response,
)
from waifu_api.images import ImageStore
from waifu_api.jobs import JobService
from waifu_api.store import SqliteJobStore
from waifu_api.workflows import load_registry

from apps.api.tests.error_bodies import error_body_problem
from apps.api.tests.test_models_helper import _app as _helper_app
from apps.api.tests.test_models_helper import _engine as _helper_engine
from apps.api.tests.test_models_helper import _headers as _helper_headers

ADMIN_TOKEN = "configured-admin-token-24"
REPOSITORY_ROOT = Path(__file__).resolve().parents[3]


def _service(tmp_path, fake_comfyui) -> JobService:
    return JobService(
        load_registry(),
        SqliteJobStore(tmp_path / "api.sqlite"),
        ComfyUIBackend("http://fake", fake_comfyui.client()),
        ImageStore(tmp_path / "images"),
        history_sleep=lambda _: None,
    )


def _assert_coded(response: httpx.Response, status: int, expected: dict) -> None:
    assert response.status_code == status
    assert response.json() == expected
    assert error_body_problem(response) is None


def test_registry_codes_are_unique_snake_case() -> None:
    # Iterating the enum skips aliases, so read every member name.
    values = [code.value for code in ErrorCode.__members__.values()]
    assert len(values) == len(set(values))
    assert all(re.fullmatch(r"[a-z][a-z0-9]*(_[a-z0-9]+)*", value) for value in values)


def test_app_route_errors_carry_codes_beside_the_unchanged_detail(
    tmp_path, fake_comfyui
) -> None:
    with TestClient(create_app(_service(tmp_path, fake_comfyui))) as client:
        missing_job = client.get("/jobs/missing")
        client.post("/albums", json={"name": "Favourites"})
        album_conflict = client.post("/albums", json={"name": "Favourites"})
        validation = client.post("/albums", json={"name": 12})
        unknown_preset = client.post(
            "/jobs", json={"workflow": "txt2img", "inputs": {}, "preset": "nope"}
        )
        client.post(
            "/tag-groups", json={"name": "Hair", "kind": "style", "tags": ["a"]}
        )
        tag_group_conflict = client.post(
            "/tag-groups", json={"name": "Hair", "kind": "style", "tags": ["b"]}
        )
        unknown_route = client.get("/no-such-route")

    _assert_coded(
        missing_job, 404, {"detail": "job not found", "code": "job_not_found"}
    )
    _assert_coded(
        album_conflict,
        409,
        {"detail": "album name already exists", "code": "album_name_conflict"},
    )
    assert validation.status_code == 422
    assert validation.json()["code"] == "validation_error"
    assert validation.json()["detail"][0]["loc"] == ["body", "name"]
    assert "params" not in validation.json()
    assert error_body_problem(validation) is None
    _assert_coded(
        unknown_preset,
        422,
        {
            "detail": {"errors": ["unknown or disabled preset: nope"]},
            "code": "unknown_preset",
            "params": {"preset": "nope"},
        },
    )
    _assert_coded(
        tag_group_conflict,
        409,
        {
            "detail": "a style tag group with this name already exists",
            "code": "tag_group_name_conflict",
            "params": {"kind": "style"},
        },
    )
    _assert_coded(unknown_route, 404, {"detail": "Not Found", "code": "not_found"})


def test_models_route_errors_carry_codes(tmp_path, fake_comfyui, monkeypatch) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
    with TestClient(create_app(_service(tmp_path, fake_comfyui))) as client:
        with_body = client.request("GET", "/models", content=b"{}")
        unknown = client.post(
            "/models/not-in-lock/download",
            headers={"X-Admin-Token": ADMIN_TOKEN},
        )

    _assert_coded(
        with_body,
        422,
        {"detail": "request body is not allowed", "code": "request_body_not_allowed"},
    )
    _assert_coded(unknown, 404, {"detail": "unknown model", "code": "unknown_model"})


def test_models_helper_errors_carry_codes(tmp_path) -> None:
    with TestClient(_helper_app(_helper_engine(tmp_path))) as client:
        unknown = client.get("/models/not-in-lock", headers=_helper_headers())
        stale = client.post(
            "/models/cancel",
            headers={**_helper_headers(), "X-Lock-Digest": "other"},
        )

    _assert_coded(unknown, 404, {"detail": "unknown model", "code": "unknown_model"})
    _assert_coded(stale, 409, {"detail": "stale", "code": "models_lock_stale"})


def test_admin_errors_carry_codes(tmp_path, fake_comfyui, monkeypatch) -> None:
    monkeypatch.delenv("WAIFU_ADMIN_TOKEN", raising=False)
    with TestClient(create_app(_service(tmp_path, fake_comfyui))) as client:
        foreign_host = client.get("/jobs", headers={"Host": "rebind.attacker.test"})
        unconfigured = client.post(
            "/models/cancel", headers={"X-Admin-Token": ADMIN_TOKEN}
        )

    _assert_coded(foreign_host, 403, {"detail": "forbidden", "code": "forbidden"})
    _assert_coded(
        unconfigured,
        403,
        {
            "detail": "admin token is not configured",
            "code": "admin_token_not_configured",
        },
    )


def test_an_unregistered_code_breaks_the_error_contract() -> None:
    drifted = http_exception_response(
        CodedHTTPException(404, "job_missing", "job not found")  # type: ignore[arg-type]
    )
    response = httpx.Response(
        drifted.status_code,
        headers=dict(drifted.headers),
        content=drifted.body,
        request=httpx.Request("GET", "http://testserver/jobs/missing"),
    )

    assert response.json() == {"detail": "job not found", "code": "job_missing"}
    assert error_body_problem(response) == (
        "code 'job_missing' is not registered in ErrorCode"
    )


def test_openapi_documents_the_error_body() -> None:
    schema = create_app().openapi()
    schemas = schema["components"]["schemas"]

    error = schemas["ErrorResponse"]
    assert set(error["properties"]) == {"detail", "code", "params"}
    assert error["required"] == ["detail", "code"]
    assert schemas["ErrorCode"]["enum"] == [code.value for code in ErrorCode]
    # A documented 4XX response replaces FastAPI's generated 422 entry.
    assert "HTTPValidationError" not in schemas
    job = schema["paths"]["/jobs/{job_id}"]["get"]["responses"]
    assert job["4XX"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/ErrorResponse"
    }
    assert job["5XX"]["content"]["application/json"]["schema"] == {
        "$ref": "#/components/schemas/ErrorResponse"
    }


_OBSERVED_TESTS = """
from fastapi import FastAPI
from fastapi.responses import JSONResponse, PlainTextResponse
from fastapi.testclient import TestClient


def _app():
    app = FastAPI()

    @app.get("/uncoded")
    def uncoded():
        return JSONResponse({"detail": "refused"}, status_code=400)

    @app.get("/uncoded-server-error")
    def uncoded_server_error():
        # Starlette's own body for an exception no handler caught.
        return PlainTextResponse("Internal Server Error", status_code=500)

    @app.get("/coded")
    def coded():
        return JSONResponse({"detail": "refused", "code": "not_found"}, status_code=404)

    return app


def test_uncoded_error():
    assert TestClient(_app()).get("/uncoded").status_code == 400


def test_uncoded_server_error():
    assert TestClient(_app()).get("/uncoded-server-error").status_code == 500


def test_coded_error():
    assert TestClient(_app()).get("/coded").status_code == 404
"""


def test_error_observer_fixture_fails_a_test_that_sees_an_uncoded_error(
    pytester: pytest.Pytester, monkeypatch: pytest.MonkeyPatch
) -> None:
    pytester.makeconftest(
        "from apps.api.tests.conftest import _error_responses_carry_registered_codes\n"
    )
    pytester.makepyfile(test_observed=_OBSERVED_TESTS)

    # A subprocess keeps this test's own observer away from the inner requests.
    python_path = os.environ.get("PYTHONPATH")
    monkeypatch.setenv(
        "PYTHONPATH",
        os.pathsep.join(filter(None, [python_path, str(REPOSITORY_ROOT)])),
    )
    result = pytester.runpytest_subprocess("-p", "no:cacheprovider", timeout=120)

    result.assert_outcomes(passed=3, errors=2)
    result.stdout.fnmatch_lines(
        [
            "*ERROR at teardown of test_uncoded_error*",
            "*GET /uncoded -> 400: code None is not registered in ErrorCode*",
        ],
        consecutive=False,
    )
    result.stdout.fnmatch_lines(
        [
            "*ERROR at teardown of test_uncoded_server_error*",
            "*GET /uncoded-server-error -> 500: body is not JSON*",
        ],
        consecutive=False,
    )
