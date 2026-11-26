from __future__ import annotations

import re
from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated

from fastapi import Query
from pydantic import AfterValidator, BeforeValidator

from waifu_api.errors import CodedHTTPException, ErrorCode
from waifu_api.store import JobFilter, JobKind, JobRatingFilter

_DATE_ONLY = re.compile(r"\d{4}-\d{2}-\d{2}")


def _created_bound(value: str | None, *, end: bool) -> str | None:
    """Turn a date or offset timestamp into a UTC bound in the stored form.

    A date is that UTC day: its start as a lower bound, the next day's start as
    the exclusive upper bound. A timestamp is that instant and needs an offset.
    """
    if value is None:
        return None
    try:
        if _DATE_ONLY.fullmatch(value):
            moment = datetime.combine(date.fromisoformat(value), time(), UTC)
            if end:
                moment += timedelta(days=1)
        else:
            moment = datetime.fromisoformat(value)
            if moment.tzinfo is None:
                raise ValueError("a timestamp needs a UTC offset or Z")
            moment = moment.astimezone(UTC)
    except OverflowError as exc:
        raise ValueError("date is out of range") from exc
    return moment.isoformat()


def favorite_cursor_time(value: str) -> str:
    """The favorites cursor's time in the stored UTC form, compared as text.

    Only an ISO 8601 time with an offset names an instant; anything else would be
    compared as text against the stored times and answer a wrong page.
    """
    try:
        moment = datetime.fromisoformat(value)
        if moment.tzinfo is None:
            raise ValueError("a time needs a UTC offset or Z")
        return moment.astimezone(UTC).isoformat()
    except (ValueError, OverflowError) as exc:
        raise CodedHTTPException(
            422,
            ErrorCode.VALIDATION_ERROR,
            "before_favorited_at must be an ISO 8601 time with a UTC offset",
        ) from exc


_SEARCH_TEXT_MAX_LENGTH = 1024


def _blank_is_absent(value: object) -> object:
    # An empty or whitespace-only box means no condition; other text stays as typed.
    if isinstance(value, str) and not value.strip():
        return None
    return value


def _trimmed(value: object) -> object:
    value = _blank_is_absent(value)
    return value.strip() if isinstance(value, str) else value


Blank = BeforeValidator(_blank_is_absent)
Trimmed = BeforeValidator(_trimmed)


def gallery_filter(
    q: Annotated[
        str | None,
        Query(
            max_length=_SEARCH_TEXT_MAX_LENGTH,
            description=(
                "Case-insensitive substring of the prompt, negative prompt, style "
                "and negative tags, tag group names and tags, or character names "
                "tags and extra text."
            ),
        ),
        Blank,
    ] = None,
    prompt: Annotated[
        str | None,
        Query(
            max_length=_SEARCH_TEXT_MAX_LENGTH,
            description="Case-insensitive substring of the prompt.",
        ),
        Blank,
    ] = None,
    negative_prompt: Annotated[
        str | None,
        Query(
            max_length=_SEARCH_TEXT_MAX_LENGTH,
            description="Case-insensitive substring of the negative prompt.",
        ),
        Blank,
    ] = None,
    preset: Annotated[
        str | None, Query(description="Exact preset name."), Trimmed
    ] = None,
    created_from: Annotated[
        str | None,
        Query(
            description=(
                "Inclusive lower bound on created_at: a date (that UTC day's "
                "start) or a timestamp with an offset."
            )
        ),
        Trimmed,
        AfterValidator(lambda value: _created_bound(value, end=False)),
    ] = None,
    created_to: Annotated[
        str | None,
        Query(
            description=(
                "Exclusive upper bound on created_at: a date (includes that whole "
                "UTC day) or a timestamp with an offset."
            )
        ),
        Trimmed,
        AfterValidator(lambda value: _created_bound(value, end=True)),
    ] = None,
    kind: Annotated[
        JobKind | None,
        Query(
            description=(
                "The recorded mode; a job without one, or without settings, is "
                "create. retouch includes extended jobs and mask detail jobs; extend "
                "selects only jobs "
                "that recorded the Extend origin; detail selects jobs that detailed "
                "an existing image."
            )
        ),
        Trimmed,
    ] = None,
    rating: Annotated[
        JobRatingFilter | None,
        Query(description="The recorded rating, or none when no rating is recorded."),
        Trimmed,
    ] = None,
) -> JobFilter:
    return JobFilter(
        q=q,
        prompt=prompt,
        negative_prompt=negative_prompt,
        preset=preset,
        created_from=created_from,
        created_to=created_to,
        kind=kind,
        rating=rating,
    )
