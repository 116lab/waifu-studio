from __future__ import annotations

import hmac
import os
from dataclasses import dataclass

from fastapi import HTTPException, Request
from starlette.middleware.base import BaseHTTPMiddleware, RequestResponseEndpoint
from starlette.responses import Response

from waifu_api.errors import CodedHTTPException, ErrorCode, http_exception_response

_DEFAULT_ALLOWED_HOSTS = frozenset({"127.0.0.1:8000", "localhost:8000"})
_MIN_ADMIN_TOKEN_LENGTH = 24
_UNSAFE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})


class RequireAllowedHostMiddleware(BaseHTTPMiddleware):
    async def dispatch(
        self, request: Request, call_next: RequestResponseEndpoint
    ) -> Response:
        if request.method == "GET" and request.url.path == "/health":
            return await call_next(request)
        try:
            require_allowed_host(request)
            if request.method in _UNSAFE_METHODS:
                require_same_site(request)
        except HTTPException as exc:
            return http_exception_response(exc)
        return await call_next(request)


@dataclass(frozen=True)
class AdminConfig:
    allowed_hosts: frozenset[str]
    token: str | None


def parse_allowed_hosts(value: str | None) -> frozenset[str]:
    hosts = (
        frozenset(host.strip().lower() for host in value.split(",") if host.strip())
        if value is not None
        else frozenset()
    )
    return hosts or _DEFAULT_ALLOWED_HOSTS


def read_admin_config() -> AdminConfig:
    return AdminConfig(
        allowed_hosts=parse_allowed_hosts(os.environ.get("WAIFU_ADMIN_ALLOWED_HOSTS")),
        token=os.environ.get("WAIFU_ADMIN_TOKEN"),
    )


def _forbidden() -> HTTPException:
    return CodedHTTPException(403, ErrorCode.FORBIDDEN, "forbidden")


def _check_host(request: Request, allowed_hosts: frozenset[str]) -> None:
    hosts = request.headers.getlist("host")
    if len(hosts) != 1 or hosts[0].lower() not in allowed_hosts:
        raise _forbidden()


def _check_origin(request: Request, allowed_hosts: frozenset[str]) -> None:
    origins = request.headers.getlist("origin")
    if len(origins) > 1:
        raise _forbidden()
    if origins:
        allowed_origins = {f"http://{host}" for host in allowed_hosts}
        if origins[0].lower() not in allowed_origins:
            raise _forbidden()


def require_allowed_host(request: Request) -> None:
    config = read_admin_config()
    _check_host(request, config.allowed_hosts)


def _check_fetch_site(request: Request) -> None:
    if request.headers.get("sec-fetch-site", "").lower() == "cross-site":
        raise _forbidden()


def require_same_site(request: Request) -> None:
    """Refuse a write a browser sends on another site's behalf."""
    config = read_admin_config()
    _check_origin(request, config.allowed_hosts)
    _check_fetch_site(request)


def check_admin_token(request: Request, configured_token: str | None) -> None:
    """Check the shared X-Admin-Token credential without imposing host policy."""
    token = configured_token.strip() if configured_token is not None else None
    if (
        token is None
        or len(token) < _MIN_ADMIN_TOKEN_LENGTH
        or not token.isascii()
        or not token.isprintable()
    ):
        raise CodedHTTPException(
            403, ErrorCode.ADMIN_TOKEN_NOT_CONFIGURED, "admin token is not configured"
        )

    supplied_tokens = request.headers.getlist("x-admin-token")
    if len(supplied_tokens) != 1:
        raise _forbidden()
    if not hmac.compare_digest(
        token.encode("ascii"), supplied_tokens[0].encode("utf-8")
    ):
        raise _forbidden()


def require_admin(request: Request) -> None:
    config = read_admin_config()
    _check_host(request, config.allowed_hosts)
    _check_origin(request, config.allowed_hosts)
    _check_fetch_site(request)

    check_admin_token(request, config.token)
