from __future__ import annotations

import logging
import re

import pytest
from fastapi import Depends, FastAPI
from fastapi.testclient import TestClient
from waifu_api import admin
from waifu_api.admin import parse_allowed_hosts, require_admin, require_allowed_host
from waifu_api.app import create_app
from waifu_api.errors import install_error_handlers

DEFAULT_HOST = "127.0.0.1:8000"
DEFAULT_ORIGIN = f"http://{DEFAULT_HOST}"
ADMIN_TOKEN = "configured-admin-token-24"
WRONG_TOKEN = "wrong-header-value-24-chars"
_OMIT = object()
_DETAIL_CODES = {
    "forbidden": "forbidden",
    "admin token is not configured": "admin_token_not_configured",
}


@pytest.fixture(autouse=True)
def _clear_admin_environment(
    monkeypatch: pytest.MonkeyPatch, _allow_testclient_hosts
) -> None:
    monkeypatch.delenv("WAIFU_ADMIN_ALLOWED_HOSTS", raising=False)
    monkeypatch.delenv("WAIFU_ADMIN_TOKEN", raising=False)


def _throwaway_app() -> FastAPI:
    app = FastAPI()
    install_error_handlers(app)

    @app.middleware("http")
    async def remove_host_for_missing_header_case(request, call_next):
        if request.headers.get("x-test-remove-host") == "1":
            request.scope["headers"] = [
                (name, value)
                for name, value in request.scope["headers"]
                if name.lower() != b"host"
            ]
        return await call_next(request)

    @app.get("/read", dependencies=[Depends(require_allowed_host)])
    def read() -> dict[str, bool]:
        return {"ok": True}

    @app.post("/admin", dependencies=[Depends(require_admin)])
    def administer() -> dict[str, bool]:
        return {"ok": True}

    return app


def _headers(
    *,
    host: str = DEFAULT_HOST,
    origin: str | None | object = DEFAULT_ORIGIN,
    token: str | None | object = ADMIN_TOKEN,
    remove_host: bool = False,
) -> dict[str, str]:
    headers = {"Host": host}
    if origin is not _OMIT:
        headers["Origin"] = "" if origin is None else str(origin)
    if token is not _OMIT:
        headers["X-Admin-Token"] = "" if token is None else str(token)
    if remove_host:
        headers["X-Test-Remove-Host"] = "1"
    return headers


def test_allowed_host_parser_trims_entries_and_ignores_empty_entries() -> None:
    assert parse_allowed_hosts(" Custom.Example:8080, , LOCALHOST:8000 ,") == {
        "custom.example:8080",
        "localhost:8000",
    }


@pytest.mark.parametrize(
    "value", [None, "", " , , "], ids=["unset", "empty", "empty-entries"]
)
def test_allowed_host_parser_uses_defaults_for_empty_values(value: str | None) -> None:
    assert parse_allowed_hosts(value) == {"127.0.0.1:8000", "localhost:8000"}


@pytest.mark.parametrize("host", ["127.0.0.1:8000", "localhost:8000"])
def test_default_allowlist_accepts_hosts_without_a_token(
    monkeypatch: pytest.MonkeyPatch, host: str
) -> None:
    monkeypatch.delenv("WAIFU_ADMIN_ALLOWED_HOSTS", raising=False)
    monkeypatch.delenv("WAIFU_ADMIN_TOKEN", raising=False)

    with TestClient(_throwaway_app()) as client:
        response = client.get("/read", headers=_headers(host=host, token=_OMIT))

    assert response.status_code == 200
    assert response.json() == {"ok": True}


@pytest.mark.parametrize(
    "host",
    [
        "evil.test",
        "127.0.0.1",
        "127.0.0.1:8001",
        "localhost.:8000",
        "user@127.0.0.1:8000",
    ],
    ids=[
        "unlisted-host",
        "missing-port",
        "different-port",
        "trailing-dot",
        "userinfo",
    ],
)
def test_default_allowlist_rejects_unlisted_full_hosts(
    monkeypatch: pytest.MonkeyPatch, host: str
) -> None:
    monkeypatch.delenv("WAIFU_ADMIN_ALLOWED_HOSTS", raising=False)

    with TestClient(_throwaway_app()) as client:
        response = client.get("/read", headers=_headers(host=host, token=_OMIT))

    assert response.status_code == 403
    assert response.json() == {"detail": "forbidden", "code": "forbidden"}


def test_default_allowlist_rejects_a_missing_host(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("WAIFU_ADMIN_ALLOWED_HOSTS", raising=False)

    with TestClient(_throwaway_app()) as client:
        response = client.get("/read", headers=_headers(token=_OMIT, remove_host=True))

    assert response.status_code == 403
    assert response.json() == {"detail": "forbidden", "code": "forbidden"}


def test_allowed_host_configuration_overrides_the_default(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_ALLOWED_HOSTS", " console.example:8123, ")

    with TestClient(_throwaway_app()) as client:
        custom = client.get(
            "/read", headers=_headers(host="console.example:8123", token=_OMIT)
        )
        default = client.get("/read", headers=_headers(host=DEFAULT_HOST, token=_OMIT))

    assert custom.status_code == 200
    assert default.status_code == 403


def test_empty_allowed_host_configuration_falls_back_to_the_default(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_ALLOWED_HOSTS", "")

    with TestClient(_throwaway_app()) as client:
        default = client.get("/read", headers=_headers(token=_OMIT))
        custom = client.get(
            "/read", headers=_headers(host="console.example:8123", token=_OMIT)
        )

    assert default.status_code == 200
    assert custom.status_code == 403


def test_host_comparison_is_case_insensitive(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("WAIFU_ADMIN_ALLOWED_HOSTS", raising=False)

    with TestClient(_throwaway_app()) as client:
        response = client.get(
            "/read", headers=_headers(host="LOCALHOST:8000", token=_OMIT)
        )

    assert response.status_code == 200


def _api_routes(routes) -> list[tuple[str, set[str]]]:
    """Every path and its methods, including those of an included router."""
    found = []
    for route in routes:
        included = getattr(route, "original_router", None)
        if included is not None:
            found.extend(_api_routes(included.routes))
            continue
        path = getattr(route, "path", None)
        methods = getattr(route, "methods", None)
        if isinstance(path, str) and methods:
            found.append((path, set(methods)))
    return found


def test_every_api_route_rejects_foreign_host_before_validation() -> None:
    app = create_app()
    client = TestClient(app)
    try:
        checked_routes = 0
        guarded_paths = set()
        for path, methods in _api_routes(app.routes):
            for method in sorted(methods):
                if path == "/health" and method == "GET":
                    continue
                url = re.sub(r"\{[^{}]+\}", "missing", path)
                response = client.request(
                    method, url, headers={"Host": "rebind.attacker.test"}
                )
                assert response.status_code == 403, (
                    f"{method} {path} returned {response.status_code}: {response.text}"
                )
                if method != "HEAD":
                    assert response.json() == {
                        "detail": "forbidden",
                        "code": "forbidden",
                    }, f"{method} {path} returned {response.text}"
                checked_routes += 1
                guarded_paths.add((method, path))
        assert checked_routes > 0
        assert {
            ("GET", "/jobs/trash/summary"),
            ("POST", "/jobs/{job_id}/trash"),
            ("POST", "/jobs/{job_id}/restore"),
            ("POST", "/models/cancel"),
        } <= guarded_paths
    finally:
        client.close()


def test_host_guard_precedes_validation_and_covers_options() -> None:
    client = TestClient(create_app())
    try:
        responses = (
            client.post("/jobs", headers={"Host": "rebind.attacker.test"}),
            client.get("/jobs/missing-job", headers={"Host": "rebind.attacker.test"}),
            client.options("/jobs", headers={"Host": "rebind.attacker.test"}),
        )
    finally:
        client.close()

    assert [response.status_code for response in responses] == [403, 403, 403]
    assert [response.json() for response in responses] == [
        {"detail": "forbidden", "code": "forbidden"},
        {"detail": "forbidden", "code": "forbidden"},
        {"detail": "forbidden", "code": "forbidden"},
    ]


def test_health_is_open_for_a_foreign_host() -> None:
    client = TestClient(create_app())
    try:
        response = client.get("/health", headers={"Host": "rebind.attacker.test"})
    finally:
        client.close()

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_host_guard_covers_routes_added_after_app_creation() -> None:
    app = create_app()

    def added_later() -> dict[str, bool]:
        return {"ok": True}

    app.add_api_route(
        "/added-later", added_later, methods=["GET"], include_in_schema=False
    )
    client = TestClient(app)
    try:
        response = client.get("/added-later", headers={"Host": "rebind.attacker.test"})
    finally:
        client.close()

    assert response.status_code == 403
    assert response.json() == {"detail": "forbidden", "code": "forbidden"}


def test_ipv6_allowlisted_host_and_origin_are_accepted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    host = "[::1]:8000"
    monkeypatch.setenv("WAIFU_ADMIN_ALLOWED_HOSTS", host)
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)

    with TestClient(_throwaway_app()) as client:
        response = client.post(
            "/admin", headers=_headers(host=host, origin=f"http://{host}")
        )

    assert response.status_code == 200


@pytest.mark.parametrize(
    "token",
    [None, "", "x" * 23, " " * 24, f" {'x' * 23} \n"],
    ids=[
        "unset",
        "empty",
        "23-characters",
        "whitespace-only",
        "23-characters-after-stripping",
    ],
)
def test_unconfigured_admin_token_fails_closed(
    monkeypatch: pytest.MonkeyPatch, token: str | None
) -> None:
    if token is None:
        monkeypatch.delenv("WAIFU_ADMIN_TOKEN", raising=False)
    else:
        monkeypatch.setenv("WAIFU_ADMIN_TOKEN", token)

    with TestClient(_throwaway_app()) as client:
        supplied = ADMIN_TOKEN if token is None else token
        response = client.post("/admin", headers=_headers(token=supplied))

    assert response.status_code == 403
    assert response.json() == {
        "detail": "admin token is not configured",
        "code": "admin_token_not_configured",
    }


def test_a_24_character_admin_token_is_accepted(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    token = "x" * 24
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", token)

    with TestClient(_throwaway_app()) as client:
        response = client.post("/admin", headers=_headers(token=token))

    assert response.status_code == 200


@pytest.mark.parametrize(
    "configured_token",
    [f" {ADMIN_TOKEN}", f"{ADMIN_TOKEN}\n"],
    ids=["leading-space", "trailing-newline"],
)
def test_configured_admin_token_is_stripped_before_validation_and_comparison(
    monkeypatch: pytest.MonkeyPatch, configured_token: str
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", configured_token)

    with TestClient(_throwaway_app()) as client:
        response = client.post("/admin", headers=_headers(token=ADMIN_TOKEN))

    assert response.status_code == 200


def test_non_ascii_configured_token_is_not_configured(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    token = "é" * 24
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", token)

    with TestClient(_throwaway_app()) as client:
        response = client.post(
            "/admin",
            headers=[
                ("Host", DEFAULT_HOST),
                ("Origin", DEFAULT_ORIGIN),
                ("X-Admin-Token", b"\xe9" * 24),
            ],
        )

    assert response.status_code == 403
    assert response.json() == {
        "detail": "admin token is not configured",
        "code": "admin_token_not_configured",
    }


def test_configured_token_with_a_control_character_is_not_configured(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", f"{ADMIN_TOKEN}\x01")

    with TestClient(_throwaway_app()) as client:
        response = client.post(
            "/admin",
            headers=[
                ("Host", DEFAULT_HOST),
                ("Origin", DEFAULT_ORIGIN),
                ("X-Admin-Token", f"{ADMIN_TOKEN}\x01".encode("ascii")),
            ],
        )

    assert response.status_code == 403
    assert response.json() == {
        "detail": "admin token is not configured",
        "code": "admin_token_not_configured",
    }


def test_non_ascii_supplied_token_is_rejected(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)

    with TestClient(_throwaway_app()) as client:
        response = client.post(
            "/admin",
            headers=[
                ("Host", DEFAULT_HOST),
                ("Origin", DEFAULT_ORIGIN),
                ("X-Admin-Token", b"\xe9" * 24),
            ],
        )

    assert response.status_code == 403
    assert response.json() == {"detail": "forbidden", "code": "forbidden"}


def test_missing_and_wrong_admin_tokens_share_the_forbidden_response(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)

    with TestClient(_throwaway_app()) as client:
        missing = client.post("/admin", headers=_headers(token=_OMIT))
        wrong = client.post("/admin", headers=_headers(token=WRONG_TOKEN))

    assert missing.status_code == wrong.status_code == 403
    assert (
        missing.json() == wrong.json() == {"detail": "forbidden", "code": "forbidden"}
    )


def test_token_that_differs_only_in_the_last_character_is_rejected(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    token = "a" * 23 + "b"
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", token)

    with TestClient(_throwaway_app()) as client:
        response = client.post("/admin", headers=_headers(token=token[:-1] + "c"))

    assert response.status_code == 403
    assert response.json() == {"detail": "forbidden", "code": "forbidden"}


def test_admin_token_comparison_uses_hmac_compare_digest(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
    real_compare_digest = admin.hmac.compare_digest
    comparisons: list[tuple[bytes, bytes]] = []

    def spy(expected: bytes, supplied: bytes) -> bool:
        comparisons.append((expected, supplied))
        return real_compare_digest(expected, supplied)

    monkeypatch.setattr(admin.hmac, "compare_digest", spy)

    with TestClient(_throwaway_app()) as client:
        response = client.post("/admin", headers=_headers())

    assert response.status_code == 200
    assert comparisons == [(ADMIN_TOKEN.encode(), ADMIN_TOKEN.encode())]


def test_admin_dependency_rejects_a_bad_host_with_a_valid_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)

    with TestClient(_throwaway_app()) as client:
        response = client.post(
            "/admin", headers=_headers(host="evil.test", token=ADMIN_TOKEN)
        )

    assert response.status_code == 403
    assert response.json() == {"detail": "forbidden", "code": "forbidden"}


@pytest.mark.parametrize(
    "origin",
    [
        "null",
        "https://127.0.0.1:8000",
        "http://evil.test",
        "http://127.0.0.1:8001",
        "http://127.0.0.1:8000/",
        "",
    ],
    ids=["null", "https", "other-host", "other-port", "trailing-slash", "empty"],
)
def test_admin_dependency_rejects_origins_outside_the_http_allowlist(
    monkeypatch: pytest.MonkeyPatch, origin: str
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)

    with TestClient(_throwaway_app()) as client:
        response = client.post("/admin", headers=_headers(origin=origin))

    assert response.status_code == 403
    assert response.json() == {"detail": "forbidden", "code": "forbidden"}


@pytest.mark.parametrize(
    ("host", "origin"),
    [
        (DEFAULT_HOST, DEFAULT_ORIGIN),
        ("localhost:8000", "http://LOCALHOST:8000"),
    ],
    ids=["loopback", "case-insensitive-localhost"],
)
def test_admin_dependency_accepts_an_allowed_http_origin(
    monkeypatch: pytest.MonkeyPatch, host: str, origin: str
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)

    with TestClient(_throwaway_app()) as client:
        response = client.post("/admin", headers=_headers(host=host, origin=origin))

    assert response.status_code == 200


def test_admin_dependency_accepts_a_request_without_an_origin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)

    with TestClient(_throwaway_app()) as client:
        response = client.post("/admin", headers=_headers(origin=_OMIT))

    assert response.status_code == 200


@pytest.mark.parametrize(
    ("origin", "expected_detail"),
    [
        ("http://evil.test", "forbidden"),
        (DEFAULT_ORIGIN, "admin token is not configured"),
        (None, "admin token is not configured"),
    ],
    ids=["cross-origin", "allowed-origin", "no-origin"],
)
def test_origin_is_checked_before_unconfigured_admin_token(
    monkeypatch: pytest.MonkeyPatch,
    origin: str | None,
    expected_detail: str,
) -> None:
    monkeypatch.delenv("WAIFU_ADMIN_TOKEN", raising=False)
    headers = (
        _headers(origin=_OMIT, token=ADMIN_TOKEN)
        if origin is None
        else _headers(origin=origin, token=ADMIN_TOKEN)
    )

    with TestClient(_throwaway_app()) as client:
        response = client.post("/admin", headers=headers)

    assert response.status_code == 403
    assert response.json() == {
        "detail": expected_detail,
        "code": _DETAIL_CODES[expected_detail],
    }


@pytest.mark.parametrize("duplicate_header", ["Host", "Origin", "X-Admin-Token"])
def test_duplicate_guard_headers_are_rejected(
    monkeypatch: pytest.MonkeyPatch, duplicate_header: str
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)
    headers = [
        ("Host", DEFAULT_HOST),
        ("Origin", DEFAULT_ORIGIN),
        ("X-Admin-Token", ADMIN_TOKEN),
        (
            duplicate_header,
            DEFAULT_HOST
            if duplicate_header == "Host"
            else (DEFAULT_ORIGIN if duplicate_header == "Origin" else ADMIN_TOKEN),
        ),
    ]

    with TestClient(_throwaway_app()) as client:
        response = client.post("/admin", headers=headers)

    assert response.status_code == 403
    assert response.json() == {"detail": "forbidden", "code": "forbidden"}


def test_cross_site_fetch_metadata_is_rejected_only_for_admin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", ADMIN_TOKEN)

    with TestClient(_throwaway_app()) as client:
        admin_response = client.post(
            "/admin",
            headers={
                **_headers(),
                "Sec-Fetch-Site": "cross-site",
            },
        )
        read_response = client.get(
            "/read",
            headers={"Host": DEFAULT_HOST, "Sec-Fetch-Site": "cross-site"},
        )

    assert admin_response.status_code == 403
    assert admin_response.json() == {"detail": "forbidden", "code": "forbidden"}
    assert read_response.status_code == 200


def test_cross_site_fetch_metadata_is_checked_before_unconfigured_admin_token(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("WAIFU_ADMIN_TOKEN", raising=False)

    with TestClient(_throwaway_app()) as client:
        response = client.post(
            "/admin",
            headers={"Host": DEFAULT_HOST, "Sec-Fetch-Site": "cross-site"},
        )

    assert response.status_code == 403
    assert response.json() == {"detail": "forbidden", "code": "forbidden"}


def test_configuration_is_read_again_for_each_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first_token = "first-configured-token-24"
    second_token = "second-configured-token-24"
    monkeypatch.setenv("WAIFU_ADMIN_ALLOWED_HOSTS", "first.example:8123")
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", first_token)

    with TestClient(_throwaway_app()) as client:
        first = client.post(
            "/admin",
            headers=_headers(
                host="first.example:8123",
                origin="http://first.example:8123",
                token=first_token,
            ),
        )
        monkeypatch.setenv("WAIFU_ADMIN_ALLOWED_HOSTS", "second.example:8124")
        monkeypatch.setenv("WAIFU_ADMIN_TOKEN", second_token)
        old_host = client.post(
            "/admin",
            headers=_headers(
                host="first.example:8123",
                origin="http://first.example:8123",
                token=first_token,
            ),
        )
        old_token = client.post(
            "/admin",
            headers=_headers(
                host="second.example:8124",
                origin="http://second.example:8124",
                token=first_token,
            ),
        )
        updated = client.post(
            "/admin",
            headers=_headers(
                host="second.example:8124",
                origin="http://second.example:8124",
                token=second_token,
            ),
        )

    assert first.status_code == updated.status_code == 200
    assert (
        old_host.json()
        == old_token.json()
        == {"detail": "forbidden", "code": "forbidden"}
    )


@pytest.mark.parametrize(
    "failure",
    ["unconfigured", "missing-token", "wrong-token", "bad-host", "bad-origin"],
)
def test_admin_failures_never_disclose_token_values(
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    failure: str,
) -> None:
    configured_secret = "configured-secret-value-never-returned"
    header_secret = "header-secret-value-never-returned"
    monkeypatch.setenv("WAIFU_ADMIN_TOKEN", configured_secret)
    headers = _headers(token=header_secret)
    expected_detail = "forbidden"
    if failure == "unconfigured":
        monkeypatch.delenv("WAIFU_ADMIN_TOKEN", raising=False)
        expected_detail = "admin token is not configured"
    elif failure == "missing-token":
        headers = _headers(token=_OMIT)
    elif failure == "bad-host":
        headers = _headers(host="evil.test", token=configured_secret)
    elif failure == "bad-origin":
        headers = _headers(origin="null", token=configured_secret)

    caplog.set_level(logging.DEBUG)
    with TestClient(_throwaway_app()) as client:
        response = client.post("/admin", headers=headers)

    assert response.status_code == 403
    assert response.json() == {
        "detail": expected_detail,
        "code": _DETAIL_CODES[expected_detail],
    }
    for secret in (configured_secret, header_secret):
        assert secret not in response.text
        assert secret not in caplog.text
        assert secret not in response.json()["detail"]


def test_admin_preflight_returns_no_cors_allow_headers() -> None:
    with TestClient(_throwaway_app()) as client:
        response = client.options(
            "/admin",
            headers={
                "Host": DEFAULT_HOST,
                "Origin": DEFAULT_ORIGIN,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "x-admin-token",
            },
        )

    assert response.status_code == 405
    assert not any(
        name.lower().startswith("access-control-allow-") for name in response.headers
    )


_UNSAFE_METHODS = ("POST", "PUT", "PATCH", "DELETE")
_CROSS_SITE_HEADERS = {
    "cross-site-fetch": {"Sec-Fetch-Site": "cross-site"},
    "foreign-origin": {"Origin": "https://evil.example"},
    "foreign-origin-same-site": {
        "Origin": "http://localhost:3000",
        "Sec-Fetch-Site": "same-site",
    },
}


@pytest.mark.parametrize(
    "cross_site", list(_CROSS_SITE_HEADERS.values()), ids=list(_CROSS_SITE_HEADERS)
)
def test_every_unsafe_api_route_refuses_a_cross_site_request(
    cross_site: dict[str, str],
) -> None:
    app = create_app()
    client = TestClient(app)
    try:
        refused = set()
        for path, methods in _api_routes(app.routes):
            for method in sorted(set(methods) & set(_UNSAFE_METHODS)):
                url = re.sub(r"\{[^{}]+\}", "missing", path)
                response = client.request(
                    method, url, headers={"Host": DEFAULT_HOST, **cross_site}
                )
                assert response.status_code == 403, (
                    f"{method} {path} returned {response.status_code}: {response.text}"
                )
                assert response.json() == {
                    "detail": "forbidden",
                    "code": "forbidden",
                }, f"{method} {path} returned {response.text}"
                refused.add((method, path))
        assert {
            ("POST", "/jobs"),
            ("POST", "/jobs/trash/empty"),
            ("POST", "/jobs/{job_id}/trash"),
            ("POST", "/jobs/{job_id}/restore"),
            ("POST", "/tags/analyze"),
            ("DELETE", "/jobs/{job_id}"),
            ("POST", "/models/{filename}/download"),
            ("PUT", "/albums/{album_id}/cover"),
            ("PATCH", "/albums/{album_id}"),
        } <= refused
    finally:
        client.close()


def _app_with_write_probe() -> FastAPI:
    app = create_app()

    def probe() -> dict[str, bool]:
        return {"ok": True}

    app.add_api_route(
        "/write-probe",
        probe,
        methods=[*_UNSAFE_METHODS, "GET", "HEAD"],
        include_in_schema=False,
    )
    return app


@pytest.mark.parametrize("method", _UNSAFE_METHODS)
@pytest.mark.parametrize(
    "cross_site", list(_CROSS_SITE_HEADERS.values()), ids=list(_CROSS_SITE_HEADERS)
)
def test_each_unsafe_method_is_refused_cross_site(
    method: str, cross_site: dict[str, str]
) -> None:
    client = TestClient(_app_with_write_probe())
    try:
        response = client.request(
            method, "/write-probe", headers={"Host": DEFAULT_HOST, **cross_site}
        )
    finally:
        client.close()

    assert response.status_code == 403
    assert response.json() == {"detail": "forbidden", "code": "forbidden"}


@pytest.mark.parametrize("method", _UNSAFE_METHODS)
@pytest.mark.parametrize(
    "same_site",
    [
        {"Origin": DEFAULT_ORIGIN, "Sec-Fetch-Site": "same-origin"},
        {"Origin": "http://LOCALHOST:8000", "Sec-Fetch-Site": "same-origin"},
        {"Sec-Fetch-Site": "same-origin"},
        {"Sec-Fetch-Site": "none"},
        {},
    ],
    ids=[
        "same-origin",
        "allowed-origin-any-case",
        "fetch-site-only",
        "user-initiated",
        "no-browser-headers",
    ],
)
def test_each_unsafe_method_is_allowed_from_the_app_and_without_browser_headers(
    method: str, same_site: dict[str, str]
) -> None:
    client = TestClient(_app_with_write_probe())
    try:
        response = client.request(
            method, "/write-probe", headers={"Host": DEFAULT_HOST, **same_site}
        )
    finally:
        client.close()

    assert response.status_code == 200
    assert response.json() == {"ok": True}


@pytest.mark.parametrize("method", ["GET", "HEAD"])
@pytest.mark.parametrize(
    "cross_site", list(_CROSS_SITE_HEADERS.values()), ids=list(_CROSS_SITE_HEADERS)
)
def test_reads_are_not_refused_cross_site(
    method: str, cross_site: dict[str, str]
) -> None:
    client = TestClient(_app_with_write_probe())
    try:
        response = client.request(
            method, "/write-probe", headers={"Host": DEFAULT_HOST, **cross_site}
        )
    finally:
        client.close()

    assert response.status_code == 200


def test_a_write_with_two_origins_is_refused() -> None:
    client = TestClient(_app_with_write_probe())
    try:
        response = client.post(
            "/write-probe",
            headers=[
                ("Host", DEFAULT_HOST),
                ("Origin", DEFAULT_ORIGIN),
                ("Origin", DEFAULT_ORIGIN),
            ],
        )
    finally:
        client.close()

    assert response.status_code == 403
    assert response.json() == {"detail": "forbidden", "code": "forbidden"}


@pytest.mark.parametrize(
    "origin",
    ["null", f"https://{DEFAULT_HOST}"],
    ids=["null-origin", "https-proxy-origin"],
)
def test_a_write_from_a_null_or_https_origin_is_refused(origin: str) -> None:
    # `null` is what a native form post, `sendBeacon` or a non-cors fetch sends under the
    # gateway's no-referrer policy; https is a TLS proxy in front, which the http LAN setup
    # does not support.
    client = TestClient(_app_with_write_probe())
    try:
        write = client.post(
            "/write-probe", headers={"Host": DEFAULT_HOST, "Origin": origin}
        )
        read = client.get(
            "/write-probe", headers={"Host": DEFAULT_HOST, "Origin": origin}
        )
    finally:
        client.close()

    assert write.status_code == 403
    assert write.json() == {"detail": "forbidden", "code": "forbidden"}
    assert read.status_code == 200
