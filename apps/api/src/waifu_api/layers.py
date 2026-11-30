"""Shared helpers for repository and optional user configuration layers."""

from __future__ import annotations

import os
import stat
from pathlib import Path

_REPOSITORY_ROOT = Path(__file__).resolve().parents[4]


def repository_root() -> Path:
    return _REPOSITORY_ROOT


def user_layer_directory() -> Path | None:
    """Return the explicitly configured user layer, or None when it is off."""
    configured = os.environ.get("WAIFU_LOCAL_DIR")
    if not configured:
        return None
    path = Path(configured)
    try:
        info = path.stat()
    except OSError as exc:
        raise ValueError(
            f"user layer path {path} is unavailable: {exc.strerror}"
        ) from exc
    if not stat.S_ISDIR(info.st_mode):
        raise ValueError(f"user layer path {path} is not a directory")
    if not info.st_mode & (
        stat.S_IRUSR | stat.S_IRGRP | stat.S_IROTH
    ) or not info.st_mode & (stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH):
        raise ValueError(f"user layer path {path} is not readable")
    try:
        with os.scandir(path):
            pass
    except OSError as exc:
        raise ValueError(
            f"user layer path {path} is not readable: {exc.strerror}"
        ) from exc
    return path


def layer_label(layer: str | None, path: Path) -> str:
    return f"{layer} {path}" if layer else str(path)


def require_readable_directory(path: Path, layer: str) -> None:
    try:
        info = path.stat()
    except OSError as exc:
        raise ValueError(
            f"cannot read {layer} directory {path}: {exc.strerror}"
        ) from exc
    if not stat.S_ISDIR(info.st_mode):
        raise ValueError(f"{layer} path {path} is not a directory")
    if not info.st_mode & (
        stat.S_IRUSR | stat.S_IRGRP | stat.S_IROTH
    ) or not info.st_mode & (stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH):
        raise ValueError(f"{layer} directory {path} is not readable")
    try:
        with os.scandir(path):
            pass
    except OSError as exc:
        raise ValueError(
            f"cannot read {layer} directory {path}: {exc.strerror}"
        ) from exc


def read_layer_file(path: Path, layer: str) -> bytes:
    try:
        info = path.stat()
        if not stat.S_ISREG(info.st_mode):
            raise OSError("not a regular file")
        return path.read_bytes()
    except OSError as exc:
        reason = exc.strerror or str(exc)
        raise ValueError(f"cannot read {layer} file {path}: {reason}") from exc
