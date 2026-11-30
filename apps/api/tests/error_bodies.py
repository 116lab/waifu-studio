"""Check that an observed api error response carries a registered code."""

from __future__ import annotations

import httpx
from waifu_api.errors import ErrorCode

REGISTERED_CODES = frozenset(code.value for code in ErrorCode)


def error_body_problem(response: httpx.Response) -> str | None:
    """Describe why an error response's body breaks the error contract, if it does."""
    if response.status_code < 400 or response.request.method == "HEAD":
        return None
    try:
        body = response.json()
    except ValueError:
        return f"body is not JSON: {response.text[:80]!r}"
    if not isinstance(body, dict) or "detail" not in body:
        return f"body has no detail: {body!r}"
    if body.get("code") not in REGISTERED_CODES:
        return f"code {body.get('code')!r} is not registered in ErrorCode"
    params = body.get("params")
    if "params" in body and not (
        isinstance(params, dict)
        and all(
            isinstance(key, str) and isinstance(value, str | int)
            for key, value in params.items()
        )
    ):
        return f"params is not an object of strings and integers: {params!r}"
    if set(body) - {"detail", "code", "params"}:
        return f"body has unexpected keys: {sorted(body)}"
    return None
