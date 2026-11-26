from __future__ import annotations

import hashlib
import json
import os
import re
import stat
import unicodedata
from collections import OrderedDict
from pathlib import Path
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StrictStr,
    ValidationError,
    ValidationInfo,
    field_validator,
    model_validator,
)

MAX_PACK_FILES = 200
MAX_PACK_FILE_BYTES = 1024 * 1024
MAX_PACK_TOTAL_BYTES = 16 * 1024 * 1024
MAX_PACK_MODULES = 5000
MAX_JSON_DEPTH = 32
MAX_REPORTED_ERRORS = 50

_PACK_ID = re.compile(r"[a-z0-9][a-z0-9-]*\Z")
_MODULE_KEY = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*\Z")


class _StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class PromptPackNote(_StrictModel):
    heading: StrictStr
    text: StrictStr


class PromptPackModule(_StrictModel):
    key: StrictStr = Field(min_length=1, max_length=64)
    title: StrictStr = Field(min_length=1, max_length=128)
    label: StrictStr | None = Field(default=None, min_length=1, max_length=128)
    description: StrictStr | None = None
    kind: StrictStr
    polarity: Literal["style", "negative"] = "style"
    tags: list[Annotated[StrictStr, Field(min_length=1, max_length=256)]] = Field(
        min_length=1, max_length=128
    )

    @model_validator(mode="after")
    def validate_kind_and_tags(self) -> PromptPackModule:
        if not _MODULE_KEY.fullmatch(self.key):
            raise ValueError("module key contains invalid characters")
        normalized_kind = unicodedata.normalize("NFC", self.kind.strip())
        if not 1 <= len(normalized_kind) <= 32:
            raise ValueError("kind must contain 1–32 characters after trim and NFC")
        if any("," in tag or "\n" in tag or "\r" in tag for tag in self.tags):
            raise ValueError("tags cannot contain commas or line breaks")
        return self.model_copy(update={"kind": normalized_kind})


class PromptPackGroup(_StrictModel):
    group: StrictStr = Field(min_length=1, max_length=128)
    label: StrictStr | None = Field(default=None, min_length=1, max_length=128)
    section: StrictStr | None = None
    section_description: StrictStr | None = None
    pick: Literal["one", "many"] | None
    description: StrictStr | None = None
    modules: list[PromptPackModule]

    @field_validator("section_description")
    @classmethod
    def require_section_for_description(
        cls, value: str | None, info: ValidationInfo
    ) -> str | None:
        if value is not None and info.data.get("section") is None:
            raise ValueError("section_description requires section")
        return value


class PromptPackFile(_StrictModel):
    format: Literal[1]
    pack: StrictStr = Field(min_length=1, max_length=32)
    title: StrictStr = Field(min_length=1, max_length=256)
    description: StrictStr | None = None
    preface: StrictStr | None = None
    epilogue: StrictStr | None = None
    notes: list[PromptPackNote] = Field(default_factory=list)
    groups: list[PromptPackGroup]

    @model_validator(mode="after")
    def validate_module_keys(self) -> PromptPackFile:
        if not _PACK_ID.fullmatch(self.pack):
            raise ValueError("pack id contains invalid characters")
        keys: set[str] = set()
        for group in self.groups:
            for module in group.modules:
                if module.key in keys:
                    raise ValueError(f"duplicate module key {module.key!r}")
                keys.add(module.key)
                if len(f"pack:{self.pack}:{module.key}") > 128:
                    raise ValueError("composed module id exceeds 128 characters")
        return self


class PromptModuleResponse(_StrictModel):
    id: str
    name: str
    label: str
    description: str
    kind: Literal["style", "negative"]
    category: str
    group: str
    group_label: str
    pick: Literal["one", "many"] | None
    pack: str
    pack_title: str
    tags: list[str]
    source: Literal["pack"] = "pack"


class PromptPackError(_StrictModel):
    path: str
    message: str


class PromptModulesResponse(_StrictModel):
    modules: list[PromptModuleResponse]
    errors: list[PromptPackError]
    error_count: int


def _json_depth(source: str) -> int:
    depth = 0
    maximum = 0
    in_string = False
    escaped = False
    for character in source:
        if in_string:
            if escaped:
                escaped = False
            elif character == "\\":
                escaped = True
            elif character == '"':
                in_string = False
            continue
        if character == '"':
            in_string = True
        elif character in "[{":
            depth += 1
            maximum = max(maximum, depth)
        elif character in "]}":
            depth -= 1
            if depth < 0:
                return maximum
    return maximum


def _unique_object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"duplicate JSON key {key!r}")
        result[key] = value
    return result


def _reject_constant(value: str) -> None:
    raise ValueError(f"invalid JSON constant {value}")


def _validation_summary(error: ValidationError) -> str:
    details = error.errors(
        include_url=False,
        include_context=False,
        include_input=False,
    )
    messages = [
        f"{'.'.join(str(part) for part in detail['loc']) or '<root>'}: {detail['type']}"
        for detail in details[:3]
    ]
    remaining = len(details) - len(messages)
    if remaining:
        messages.append(f"(+{remaining} more)")
    return "; ".join(messages) or "<root>: validation_error"


class PromptPackLoader:
    """Read and validate packs from an optional user-layer root."""

    def __init__(self, root: Path | None) -> None:
        self.root = root
        self._cache: OrderedDict[str, tuple[PromptPackFile | None, str | None]] = (
            OrderedDict()
        )

    def _parse(self, content: bytes) -> tuple[PromptPackFile | None, str | None]:
        digest = hashlib.sha256(content).hexdigest()
        cached = self._cache.get(digest)
        if cached is not None:
            self._cache.move_to_end(digest)
            return cached
        try:
            source = content.decode("utf-8")
            if _json_depth(source) > MAX_JSON_DEPTH:
                raise ValueError(f"JSON nesting exceeds {MAX_JSON_DEPTH}")
            raw = json.loads(
                source,
                object_pairs_hook=_unique_object,
                parse_constant=_reject_constant,
            )
            pack = PromptPackFile.model_validate(raw)
            parsed = (pack, None)
        except ValidationError as exc:
            # Report field paths and error codes without exposing file values.
            parsed = (None, _validation_summary(exc))
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
            parsed = (None, str(exc))
        self._cache[digest] = parsed
        if len(self._cache) > 256:
            self._cache.popitem(last=False)
        return parsed

    @staticmethod
    def _read(path: Path) -> bytes:
        flags = os.O_RDONLY
        if hasattr(os, "O_NOFOLLOW"):
            flags |= os.O_NOFOLLOW
        descriptor = os.open(path, flags)
        with os.fdopen(descriptor, "rb") as source:
            return source.read(MAX_PACK_FILE_BYTES + 1)

    def _files_and_issues(
        self, prompts: Path
    ) -> tuple[list[Path], list[PromptPackError]]:
        files: list[Path] = []
        issues: list[PromptPackError] = []

        def visit(directory: Path) -> None:
            try:
                with os.scandir(directory) as entries:
                    children = sorted(entries, key=lambda entry: entry.name)
            except OSError:
                relative = directory.relative_to(prompts).as_posix()
                issues.append(
                    PromptPackError(
                        path=relative or ".", message="cannot read directory"
                    )
                )
                return
            for child in children:
                path = Path(child.path)
                relative = path.relative_to(prompts).as_posix()
                try:
                    if child.is_symlink():
                        issues.append(
                            PromptPackError(
                                path=relative, message="symlinks are not allowed"
                            )
                        )
                        if child.name.endswith(".pack.json"):
                            files.append(path)
                    elif child.is_dir(follow_symlinks=False):
                        if not child.name.startswith("."):
                            visit(path)
                    elif child.is_file(follow_symlinks=False) and child.name.endswith(
                        ".pack.json"
                    ):
                        files.append(path)
                except OSError:
                    issues.append(
                        PromptPackError(path=relative, message="cannot inspect path")
                    )

        visit(prompts)
        files.sort(key=lambda path: path.relative_to(prompts).as_posix())
        return files, issues

    def load(self) -> PromptModulesResponse:
        if self.root is None:
            return PromptModulesResponse(modules=[], errors=[], error_count=0)
        prompts = self.root / "prompts"
        if not prompts.exists() and not prompts.is_symlink():
            return PromptModulesResponse(modules=[], errors=[], error_count=0)
        if prompts.is_symlink():
            error = PromptPackError(path=".", message="symlinks are not allowed")
            return PromptModulesResponse(modules=[], errors=[error], error_count=1)
        if not prompts.is_dir():
            return PromptModulesResponse(modules=[], errors=[], error_count=0)

        files, issues = self._files_and_issues(prompts)
        issues_by_path: dict[str, str] = {issue.path: issue.message for issue in issues}
        if len(files) > MAX_PACK_FILES:
            for path in files[MAX_PACK_FILES:]:
                relative = path.relative_to(prompts).as_posix()
                issues_by_path[relative] = f"pack file count exceeds {MAX_PACK_FILES}"
            files = files[:MAX_PACK_FILES]

        total_bytes = 0
        loaded: list[tuple[Path, PromptPackFile]] = []
        for path in files:
            relative = path.relative_to(prompts).as_posix()
            try:
                info = path.lstat()
                if stat.S_ISLNK(info.st_mode):
                    issues_by_path[relative] = "symlinks are not allowed"
                    continue
                if not stat.S_ISREG(info.st_mode):
                    issues_by_path[relative] = "pack path is not a regular file"
                    continue
                total_bytes += info.st_size
                if info.st_size > MAX_PACK_FILE_BYTES:
                    issues_by_path[relative] = (
                        f"pack file exceeds {MAX_PACK_FILE_BYTES} bytes"
                    )
                    continue
                if total_bytes > MAX_PACK_TOTAL_BYTES:
                    issues_by_path[relative] = (
                        f"pack files exceed {MAX_PACK_TOTAL_BYTES} bytes in total"
                    )
                    continue
                content = self._read(path)
            except OSError:
                issues_by_path[relative] = "cannot read pack file"
                continue
            if len(content) > MAX_PACK_FILE_BYTES:
                issues_by_path[relative] = (
                    f"pack file exceeds {MAX_PACK_FILE_BYTES} bytes"
                )
                continue
            pack, error = self._parse(content)
            if error is not None or pack is None:
                issues_by_path[relative] = error or "invalid pack"
                continue
            loaded.append((path, pack))

        paths_by_pack: dict[str, list[str]] = {}
        for path, pack in loaded:
            paths_by_pack.setdefault(pack.pack, []).append(
                path.relative_to(prompts).as_posix()
            )
        invalid_duplicate_paths: set[str] = set()
        for pack_id, pack_paths in paths_by_pack.items():
            if len(pack_paths) > 1:
                invalid_duplicate_paths.update(pack_paths)
                both = ", ".join(pack_paths)
                message = f"duplicate pack id {pack_id!r} in {both}"
                for relative in pack_paths:
                    issues_by_path[relative] = message

        modules: list[PromptModuleResponse] = []
        module_count = 0
        for path, pack in loaded:
            relative = path.relative_to(prompts).as_posix()
            if relative in invalid_duplicate_paths or relative in issues_by_path:
                continue
            file_module_count = sum(len(group.modules) for group in pack.groups)
            if module_count + file_module_count > MAX_PACK_MODULES:
                issues_by_path[relative] = (
                    f"loaded modules exceed {MAX_PACK_MODULES} in total"
                )
                continue
            module_count += file_module_count
            for group in pack.groups:
                for module in group.modules:
                    modules.append(
                        PromptModuleResponse(
                            id=f"pack:{pack.pack}:{module.key}",
                            name=module.title,
                            label=module.label or "",
                            description=module.description or "",
                            kind=module.polarity,
                            category=module.kind,
                            group=group.group,
                            group_label=group.label or "",
                            pick=group.pick,
                            pack=pack.pack,
                            pack_title=pack.title,
                            tags=module.tags,
                        )
                    )

        all_issues = [
            PromptPackError(path=path, message=message)
            for path, message in issues_by_path.items()
        ]
        all_issues.sort(key=lambda issue: (issue.path, issue.message))
        return PromptModulesResponse(
            modules=modules,
            errors=all_issues[:MAX_REPORTED_ERRORS],
            error_count=len(all_issues),
        )
