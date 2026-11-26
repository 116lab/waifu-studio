# Upgrading ComfyUI

1. Bump the ComfyUI commit or a dependency pin.
2. Rebuild the image.
3. Run the live check.
4. Update `models.lock.yaml` `tested_on`.
5. Update the custom node lock.

# Custom nodes

`custom_nodes.lock` pins each custom node to a commit. The installer clones each one and never
runs a node's own `requirements.txt` or install script. The Python packages the nodes need
beyond ComfyUI's own requirements are listed in `custom_node_requirements.txt`, each pinned
with its hashes, and pinned again in `constraints.txt`; the installer installs exactly that file
with `--require-hashes --no-deps`, then checks that every requirement of those packages is
installed at an accepted version.

To change a node or a package pin, resolve ComfyUI's `requirements.txt` at the pinned commit
with and without the nodes' packages, and keep only the packages the nodes add:

```sh
uv pip compile --python-version 3.12 --python-platform x86_64-manylinux_2_28 \
  --exclude-newer DATE base.in -o base.txt
uv pip compile --python-version 3.12 --python-platform x86_64-manylinux_2_28 \
  --exclude-newer DATE nodes.in -o nodes.txt
# new.in: the lines of nodes.txt that are not in base.txt, without opencv-python
uv pip compile --no-deps --generate-hashes --no-header --no-annotate \
  --python-version 3.12 --python-platform x86_64-manylinux_2_28 new.in
```

`base.in` holds ComfyUI's requirements with the torch pins; `nodes.in` adds the packages the
nodes import. `DATE` is two weeks before the change, so no pin is younger than two weeks.
ultralytics 8.3.41, 8.3.42, 8.3.45 and 8.3.46 were compromised releases and must never be
pinned.

`custom_node_config/<node name>/` holds files the installer copies into that node's checkout, such
as Impact Pack's `impact-pack.ini`, which sets every key the pack reads to its own default.

At runtime the image sets `PIP_NO_INDEX=1`, so pip reaches no index; `YOLO_OFFLINE=1` and
`YOLO_AUTOINSTALL=0`, so ultralytics checks no network, sends no events, looks for no update and
installs nothing; and `HF_HUB_OFFLINE=1` and `TRANSFORMERS_OFFLINE=1`, so Impact Pack's
transformers classifier reads only the local Hugging Face cache. These cover the download and
install paths found in the pinned nodes and libraries, not every possible one.
