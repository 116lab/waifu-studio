import hashlib
import os
import re
from pathlib import Path
from typing import Literal, Self
from urllib.parse import parse_qsl, urlparse

import yaml
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    ValidationError,
    ValidationInfo,
    field_validator,
    model_validator,
)

from waifu_api.layers import read_layer_file, repository_root, user_layer_directory


class ModelLockEntry(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    filename: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._+-]*$")
    kind: Literal[
        "checkpoint", "vae", "lora", "upscaler", "tagger", "detector", "other"
    ]
    size: int = Field(gt=0, strict=True)
    sha256: str | None
    source_url: str
    download_url: str | None = None
    download_auth: Literal["token"] | None = None
    license: str
    # A tagger runs on the api's CPU, so it has no VRAM requirement; every other kind needs one.
    min_vram: int | None = Field(default=None, gt=0, strict=True)
    tested_on: list[str]
    required_by: list[str]
    # A tagger model names the lock row of its tags CSV.
    tags_csv: str | None = Field(default=None, pattern=r"^[A-Za-z0-9][A-Za-z0-9._+-]*$")
    # A detector names the folder Impact Subpack reads it from: a bbox model finds boxes, a
    # segm model masks as well.
    detector_type: Literal["bbox", "segm"] | None = None

    @field_validator("filename")
    @classmethod
    def require_bare_filename(cls, value: str) -> str:
        if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._+-]*", value) is None:
            raise ValueError("must match ^[A-Za-z0-9][A-Za-z0-9._+-]*$")
        return value

    @field_validator("license", "source_url")
    @classmethod
    def require_non_empty_string(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("must not be empty")
        return value

    @field_validator("source_url")
    @classmethod
    def require_http_source_url(cls, value: str) -> str:
        parsed = urlparse(value)
        if (
            not value.startswith(("http://", "https://"))
            or parsed.scheme not in {"http", "https"}
            or not parsed.netloc
        ):
            raise ValueError(
                "source_url must start with http:// or https:// and include a host"
            )
        return value

    @field_validator("download_url")
    @classmethod
    def require_secure_download_url(cls, value: str | None) -> str | None:
        if value is None:
            return None
        try:
            parsed = urlparse(value)
            has_host = parsed.hostname is not None
            has_userinfo = "@" in parsed.netloc
        except ValueError:
            has_host = False
            has_userinfo = False
            parsed = None
        if parsed is None or parsed.scheme != "https" or not has_host or has_userinfo:
            raise ValueError(
                "download_url must be an https:// URL with a host and no userinfo"
            )
        sensitive = {"token", "key", "secret", "signature"}
        if any(key.casefold() in sensitive for key, _value in parse_qsl(parsed.query)):
            raise ValueError(
                "download_url must not contain credential query parameters"
            )
        return value

    @field_validator("sha256")
    @classmethod
    def require_lowercase_sha256(cls, value: str | None) -> str | None:
        if value is not None and re.fullmatch(r"[0-9a-f]{64}", value) is None:
            raise ValueError("must be null or 64 lowercase hexadecimal characters")
        return value

    @field_validator("download_auth")
    @classmethod
    def require_https_download_for_auth(
        cls, value: Literal["token"] | None, info: ValidationInfo
    ) -> Literal["token"] | None:
        if value is not None:
            parsed = urlparse(info.data.get("download_url") or "")
            if parsed.scheme != "https" or not parsed.netloc:
                raise ValueError(
                    "download_auth: token requires an https:// download_url with a host"
                )
        return value

    @model_validator(mode="after")
    def require_kind_specific_fields(self) -> Self:
        if self.kind == "tagger":
            if self.min_vram is not None:
                raise ValueError("min_vram: a tagger runs on the CPU and takes none")
            if self.sha256 is None:
                raise ValueError(
                    "sha256: the api checks a tagger file before loading it"
                )
            if self.filename.endswith(TAGGER_MODEL_SUFFIX):
                if self.tags_csv is None:
                    raise ValueError("tags_csv: a tagger model names its tags CSV row")
            elif self.filename.endswith(TAGGER_TAGS_SUFFIX):
                if self.tags_csv is not None:
                    raise ValueError("tags_csv: only a tagger model names a tags CSV")
            else:
                raise ValueError(
                    "filename: a tagger file ends in .onnx (the model) "
                    "or .csv (its tags)"
                )
            return self
        if self.kind == "detector":
            if self.detector_type is None:
                raise ValueError("detector_type: a detector is bbox or segm")
            if self.sha256 is None:
                raise ValueError(
                    "sha256: a detector file is a pickle ComfyUI loads, so it is checked"
                )
            if not self.filename.endswith(DETECTOR_SUFFIX):
                raise ValueError("filename: a detector file ends in .pt")
        elif self.detector_type is not None:
            raise ValueError("detector_type: only a detector has one")
        if self.min_vram is None:
            raise ValueError("min_vram: required for this kind")
        if self.tags_csv is not None:
            raise ValueError("tags_csv: only a tagger model names a tags CSV")
        return self


TAGGER_MODEL_SUFFIX = ".onnx"
TAGGER_TAGS_SUFFIX = ".csv"
DETECTOR_SUFFIX = ".pt"
# The folder under the models folder that holds each type of detector, where Impact Subpack
# looks for it.
DETECTOR_DIRECTORIES = {"bbox": "ultralytics/bbox", "segm": "ultralytics/segm"}


def detector_name(entry: ModelLockEntry) -> str:
    """The name a workflow gives a locked detector: its type, a slash and its filename."""
    return f"{entry.detector_type}/{entry.filename}"


def tagger_pairs(
    models: list[ModelLockEntry],
) -> list[tuple[ModelLockEntry, ModelLockEntry]]:
    """Each tagger model with the tags CSV row it names, in lock order."""
    by_filename = {entry.filename: entry for entry in models}
    pairs = []
    for entry in models:
        if entry.kind == "tagger" and entry.tags_csv is not None:
            tags = by_filename.get(entry.tags_csv)
            if (
                tags is None
                or tags.kind != "tagger"
                or not tags.filename.endswith(TAGGER_TAGS_SUFFIX)
            ):
                raise ValueError(
                    f"tagger {entry.filename}: tags_csv {entry.tags_csv} "
                    "is not a tagger .csv row in the same lock"
                )
            pairs.append((entry, tags))
    return pairs


class ModelsLock(BaseModel):
    model_config = ConfigDict(hide_input_in_errors=True)

    models: list[ModelLockEntry]

    @model_validator(mode="after")
    def require_complete_tagger_pairs(self) -> Self:
        pairs = tagger_pairs(self.models)
        if len(pairs) > 1:
            raise ValueError(
                "at most one tagger model may be locked: "
                + ", ".join(model.filename for model, _tags in pairs)
            )
        named = {tags.filename for _model, tags in pairs}
        for entry in self.models:
            if (
                entry.kind == "tagger"
                and entry.tags_csv is None
                and entry.filename not in named
            ):
                raise ValueError(
                    f"tagger tags CSV {entry.filename} is named by no tagger model"
                )
        return self


def _parse_lock(
    data: bytes, path: Path, layer: str, *, empty_ok: bool = False
) -> ModelsLock:
    if empty_ok and not data.strip():
        return ModelsLock(models=[])
    try:
        parsed = yaml.safe_load(data)
    except yaml.YAMLError as exc:
        raise ValueError(f"invalid {layer} models lock {path}: {exc}") from exc
    try:
        if isinstance(parsed, dict) and isinstance(parsed.get("models"), list):
            entries = [
                ModelLockEntry.model_validate(entry) for entry in parsed["models"]
            ]
            return ModelsLock(models=entries)
        return ModelsLock.model_validate(parsed)
    except ValidationError as exc:
        raise ValueError(f"invalid {layer} models lock {path}: {exc}") from exc


def load_effective_lock() -> tuple[ModelsLock, str]:
    """Load the repository and optional user lock, returning their framed digest."""
    configured_path = os.environ.get("WAIFU_MODELS_LOCK")
    repository_path = (
        Path(configured_path)
        if configured_path
        else repository_root() / "models.lock.yaml"
    )
    user_directory = user_layer_directory()
    repository_bytes = read_layer_file(repository_path, "repository")
    user_path = user_directory / "models.lock.yaml" if user_directory else None
    user_bytes: bytes | None = None
    if user_path is not None:
        try:
            user_path.stat()
        except FileNotFoundError:
            pass
        except OSError as exc:
            raise ValueError(
                f"cannot read user layer file {user_path}: {exc.strerror}"
            ) from exc
        else:
            user_bytes = read_layer_file(user_path, "user layer")

    digest = hashlib.sha256()
    for label, state, data in (
        (b"repository", b"present", repository_bytes),
        (
            b"user",
            b"present" if user_bytes is not None else b"absent",
            user_bytes or b"",
        ),
    ):
        digest.update(len(label).to_bytes(4, "big"))
        digest.update(label)
        digest.update(len(state).to_bytes(4, "big"))
        digest.update(state)
        digest.update(len(data).to_bytes(8, "big"))
        digest.update(data)

    repository_lock = _parse_lock(repository_bytes, repository_path, "repository")
    user_lock = (
        _parse_lock(user_bytes, user_path, "user layer", empty_ok=True)
        if user_bytes is not None and user_path is not None
        else ModelsLock(models=[])
    )
    seen: dict[str, tuple[str, Path]] = {}
    for layer, path, source_lock in (
        ("repository", repository_path, repository_lock),
        ("user layer", user_path, user_lock),
    ):
        for entry in source_lock.models:
            if entry.filename in seen:
                previous_layer, previous_path = seen[entry.filename]
                raise ValueError(
                    f"model lock collision between {previous_layer} {previous_path} "
                    f"and {layer} {path}: {entry.filename}"
                )
            if path is not None:
                seen[entry.filename] = (layer, path)
    first_token_host: tuple[str, str] | None = None
    for entry in (*repository_lock.models, *user_lock.models):
        if entry.download_auth != "token" or entry.download_url is None:
            continue
        hostname = urlparse(entry.download_url).hostname
        if hostname is None:
            continue
        normalized_host = hostname.casefold()
        if first_token_host is None:
            first_token_host = (entry.filename, normalized_host)
        elif normalized_host != first_token_host[1]:
            raise ValueError(
                "WAIFU_MODELS_DOWNLOAD_TOKEN cannot serve token rows on multiple "
                f"hosts: {first_token_host[0]} ({first_token_host[1]}) and "
                f"{entry.filename} ({normalized_host})"
            )
    try:
        merged = ModelsLock(models=[*repository_lock.models, *user_lock.models])
    except ValidationError as exc:
        raise ValueError(
            f"invalid effective models lock {repository_path} and {user_path}: {exc}"
        ) from exc
    return merged, digest.hexdigest()


def load_lock(path: Path | None = None) -> ModelsLock:
    if path is None:
        return load_effective_lock()[0]
    lock_path = Path(path)
    data = read_layer_file(lock_path, "models lock")
    return _parse_lock(data, lock_path, "models lock")
