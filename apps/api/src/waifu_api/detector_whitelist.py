"""Impact Subpack's model whitelist, written from the detectors of the merged model lock.

The list does not limit what is loaded. At the pinned versions ultralytics loads every detector
with `weights_only=False`, which Subpack passes through, so a file is unpickled in full whether its
name is listed or not. The list only governs a `torch.load` that asks for `weights_only` and that
Subpack retries in full for a listed name. A detector is protected by the api accepting only
detectors of the lock, by its sha256 check of each file before a job, and by the user trusting the
file they register; the helper, fetch and doctor also check each file's sha256.

The list is still written, with only the lock's detectors, because Subpack expects the file and a
later version may honour it.
"""

from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

from waifu_api.models_lock import ModelsLock, load_effective_lock

WHITELIST_NAME = "model-whitelist.txt"

HEADER = """\
# Written by waifu_api.detector_whitelist from the detector rows of the merged model lock.
# Every name here is a sha256-pinned detector the user registered. This list does not limit
# loading: the pinned ultralytics unpickles every detector in full, listed or not. Do not edit:
# run `make up` again after changing the lock.
"""


def whitelist_text(lock: ModelsLock) -> str:
    """The whitelist for a lock: the file name of each detector row, sorted, one per line."""
    names = sorted(
        {
            entry.filename
            for entry in lock.models
            if entry.kind == "detector" and entry.sha256 is not None
        }
    )
    return HEADER + "".join(f"{name}\n" for name in names)


def write_whitelist(directory: Path, lock: ModelsLock) -> Path:
    """Write the whitelist into `directory`, replacing it whole, readable by ComfyUI's user."""
    directory.mkdir(mode=0o755, parents=True, exist_ok=True)
    target = directory / WHITELIST_NAME
    descriptor, temporary = tempfile.mkstemp(dir=directory, prefix=".whitelist-")
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(whitelist_text(lock))
        os.chmod(temporary, 0o644)
        # A rename, so ComfyUI, which reads the folder through a mount, never sees half a file.
        os.replace(temporary, target)
    except BaseException:
        Path(temporary).unlink(missing_ok=True)
        raise
    return target


def main() -> int:
    if len(sys.argv) != 2:
        print(
            "usage: python -m waifu_api.detector_whitelist DIRECTORY", file=sys.stderr
        )
        return 2
    try:
        lock, _digest = load_effective_lock()
        target = write_whitelist(Path(sys.argv[1]), lock)
    except (OSError, TypeError, ValueError) as exc:
        print(f"cannot write the detector whitelist: {exc}", file=sys.stderr)
        return 1
    print(f"OK detector whitelist: {target}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
