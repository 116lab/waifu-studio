# Third-party notices

This page lists what Waifu Studio depends on, under which licence, and what each licence asks of anyone who redistributes it. It was compiled on 2026-11-26 for release 0.1.0. It is an inventory, not legal advice.

Waifu Studio's own source is published under Apache-2.0; the licence text is in the `LICENSE` file at the repository root.

## Statements

- **GPL and AGPL code is fetched at build time and is not vendored.** ComfyUI, Impact Pack and Inspire Pack are GPL-3.0. Impact Subpack and ultralytics are AGPL-3.0. None of their source is in this repository. `infra/comfyui/Dockerfile` clones ComfyUI at a pinned commit, `infra/comfyui/install_custom_nodes.py` clones the three custom nodes at the commits in `infra/comfyui/custom_nodes.lock`, and pip installs the Python packages when you build the image yourself.
- **The built ComfyUI image is not published.** `intent/comfyui-build.md:177` rejects pushing it to a public registry. The image bundles GPL-3.0 and AGPL-3.0 code, NVIDIA's proprietary CUDA runtime wheels and a Debian userland, so anyone who distributed it would take on those licences' distribution terms.
- **Waifu Studio talks to ComfyUI over its HTTP interface and does not import it.** No file under `apps/`, `scripts/` or `infra/` imports `comfy`, `ultralytics`, `torch` or an Impact Pack module. Workflow JSON names ComfyUI node types, which is a reference by name.
- **Model weights.** The repository ships no model and its default deployment enables none. You add the models you want and are responsible for their licences. Waifu Studio does not include, distribute, recommend or check any model, and it is provided without any warranty. This repeats the Models and licences section of `README.md` (line 30). See `docs/adding-models.md`.
- **Palette data: the maintainer's own work.** See [the palette data](#palette-data-the-maintainers-own-work).

## Licence families and Apache-2.0

| Family | Where it occurs | Compatible with distributing this repository's source under Apache-2.0? |
| --- | --- | --- |
| MIT, MIT-0, MIT-CMU, BSD-2-Clause, BSD-3-Clause, 0BSD, ISC, Zlib, CC0-1.0, BlueOak-1.0.0, PSF-2.0, Python-2.0 | Most Python and npm packages, `uv`, `nginx` | Yes. Permissive. Copies of the package (or of a bundle that contains it) keep its copyright notice and licence text. |
| Apache-2.0 (also dual `Apache-2.0 OR BSD-2-Clause`) | `flatbuffers`, `opentelemetry-api`, `packaging`, dev tooling (TypeScript, Playwright), several ComfyUI packages | Yes. Same licence. The Apache-2.0 packages installed in the API image (`flatbuffers`, `opentelemetry-api`, `packaging`) carry no NOTICE file. The ComfyUI image's Apache-2.0 packages were not checked for one. |
| MPL-2.0 | `certifi` (production), `lightningcss` (dev), `tqdm` (with MIT, in ComfyUI's image) | Yes. File-level copyleft: it applies to changes to the MPL files themselves, not to code that uses them. Nothing here modifies them. |
| GPL-3.0 | ComfyUI, ComfyUI frontend package, ComfyUI embedded docs, comfy-aimdo, Impact Pack, Inspire Pack | Yes for the source in this repository, because none of it is copied or linked in. The code is fetched at build time and runs as a separate process behind its HTTP interface. A built image that contains it is a GPL-3.0 work to distribute, which is why the image is not published. Apache-2.0 code may be combined into a GPL-3.0 work, not the reverse. |
| AGPL-3.0 | Impact Subpack, ultralytics, ultralytics-thop, ultralytics-platform | Same reasoning as GPL-3.0. In addition, AGPL-3.0 section 13 asks anyone who modifies the program and lets others use it over a network to offer them the source. Nothing here modifies it. Whoever runs the stack for other people should check this. |
| NVIDIA proprietary (`LicenseRef-NVIDIA-Proprietary`) | The `nvidia-*` wheels that `torch` pulls in from the PyTorch cu130 index | Not open source. Fetched at build time, never vendored. Redistributing the built image would need NVIDIA's terms. |
| Debian, Alpine userland | Base images (see below) | Mixed, including GPL. Present only inside built images, which are not published. |
| Declared, no licence text shipped | `react-remove-scroll-bar` (its `package.json` declares MIT; the package has no LICENSE file) | Yes, on the declared MIT. The licence text has to come from outside the package, because none ships. |
| The maintainer's own work, written from Danbooru tag names | The palette data | Yes. Not copied from a third-party list, so it carries no third-party licence. See the palette data section. |

## Waifu Studio itself

| Component | Version | Licence | Where it comes from | Role | Notice obligations |
| --- | --- | --- | --- | --- | --- |
| waifu-api (`apps/api`) and `@waifu-studio/web` (`apps/web`) | 0.1.0 | Apache-2.0 (`LICENSE` at the repository root) | This repository | Source | LICENSE file. |

## ComfyUI image build

Everything in this section is fetched when you build `infra/comfyui` yourself.

### ComfyUI and its custom nodes

| Component | Version | Licence | Where it comes from | Role | Notice obligations |
| --- | --- | --- | --- | --- | --- |
| ComfyUI | v0.42.4 (`3f438ca69f3d0efc5f748de055daeea9ba26ee50`) | GPL-3.0 | `https://github.com/comfyanonymous/ComfyUI.git`; LICENSE at `https://raw.githubusercontent.com/comfyanonymous/ComfyUI/3f438ca69f3d0efc5f748de055daeea9ba26ee50/LICENSE` | Fetched at image build | GPL-3.0 applies to the image that contains it. Not vendored. |
| ComfyUI-Impact-Pack | 8.30 (`244e93ef9883aaf241d5d0e54ebb57e3b2e840d3`) | GPL-3.0 | `https://github.com/ltdrdata/ComfyUI-Impact-Pack.git`; `LICENSE.txt` at `https://github.com/ltdrdata/ComfyUI-Impact-Pack/blob/244e93ef9883aaf241d5d0e54ebb57e3b2e840d3/LICENSE.txt` | Fetched at image build | As ComfyUI. Not vendored. |
| ComfyUI-Impact-Subpack | 1.3.5 (`50c7b71a6a224734cc9b21963c6d1926816a97f1`) | **AGPL-3.0** | `https://github.com/ltdrdata/ComfyUI-Impact-Subpack.git`; `LICENSE.txt` at `https://github.com/ltdrdata/ComfyUI-Impact-Subpack/blob/50c7b71a6a224734cc9b21963c6d1926816a97f1/LICENSE.txt` (the GNU Affero General Public License v3 text) | Fetched at image build | As ComfyUI, plus AGPL-3.0 section 13. Not vendored. |
| ComfyUI-Inspire-Pack | 1.23 (`d23db9aa544de9a6d4c609cb7005fa9e0d42031d`) | GPL-3.0 | `https://github.com/ltdrdata/ComfyUI-Inspire-Pack.git`; `LICENSE` at `https://github.com/ltdrdata/ComfyUI-Inspire-Pack/blob/d23db9aa544de9a6d4c609cb7005fa9e0d42031d/LICENSE` | Fetched at image build | As ComfyUI. Not vendored. |

### Packages the custom nodes need

Pinned with hashes in `infra/comfyui/custom_node_requirements.txt` and installed with `--require-hashes --no-deps`. Licences are from PyPI's metadata for the exact version.

| Component | Version | Licence | Where it comes from | Role | Notice obligations |
| --- | --- | --- | --- | --- | --- |
| ultralytics | 8.4.189 | **AGPL-3.0-or-later** (PyPI classifier: AGPLv3 or later; the licence field says AGPL-3.0) | PyPI | Fetched at image build; the YOLO detector runtime | AGPL-3.0. Not vendored. |
| ultralytics-thop | 2.2.3 | **AGPL-3.0-or-later** (PyPI classifier: AGPLv3 or later; the licence field says AGPL-3.0) | PyPI | Fetched at image build; dependency of ultralytics | AGPL-3.0. Not vendored. |
| ultralytics-platform | 0.1.94 | **AGPL-3.0-only** | PyPI | Fetched at image build; dependency of ultralytics | AGPL-3.0. Not vendored. |
| segment-anything | 1.0 | Apache-2.0 (the PyPI metadata declares none; the upstream repository's LICENSE at `https://github.com/facebookresearch/segment-anything` is Apache-2.0, checked on `main`) | PyPI | Fetched at image build; SAM model code | Apache-2.0 text. |
| contourpy | 1.4.0 | BSD-3-Clause | PyPI | Fetched at image build | Notice with copies. |
| cycler | 0.12.1 | BSD-3-Clause (PyPI classifier: BSD License) | PyPI | Fetched at image build | Notice with copies. |
| dill | 0.4.1 | BSD-3-Clause | PyPI | Fetched at image build | Notice with copies. |
| fonttools | 4.67.0 | MIT | PyPI | Fetched at image build | Notice with copies. |
| httpcore | 1.0.9 | BSD-3-Clause | PyPI | Fetched at image build | Notice with copies. |
| httpx | 0.28.1 | BSD-3-Clause | PyPI | Fetched at image build | Notice with copies. |
| imageio | 2.38.1 | BSD-2-Clause | PyPI | Fetched at image build | Notice with copies. |
| kiwisolver | 1.5.1 | BSD-3-Clause (PyPI classifier: BSD License) | PyPI | Fetched at image build | Notice with copies. |
| lazy-loader | 0.6 | BSD-3-Clause | PyPI | Fetched at image build | Notice with copies. |
| matplotlib | 3.11.2 | Matplotlib licence (PSF-based; PyPI classifier: Python Software Foundation License) | PyPI | Fetched at image build | Notice with copies. |
| nvidia-ml-py | 13.615.71 | BSD-3-Clause (PyPI: BSD) | PyPI | Fetched at image build | Notice with copies. |
| opencv-python-headless | 5.0.0.93 | Apache-2.0 | PyPI | Fetched at image build | Apache-2.0 text. The wheels bundle further third-party libraries; their notices are in the wheel. |
| piexif | 1.1.3 | MIT | PyPI | Fetched at image build | Notice with copies. |
| polars | 2.1.0 | MIT | PyPI | Fetched at image build | Notice with copies. |
| polars-runtime-32 | 2.1.0 | MIT | PyPI | Fetched at image build | Notice with copies. |
| pyparsing | 3.3.3 | MIT | PyPI | Fetched at image build | Notice with copies. |
| python-dateutil | 3.0.0 | Apache-2.0 AND BSD-3-Clause (PyPI: dual licence) | PyPI | Fetched at image build | Both notices with copies. |
| scikit-image | 0.26.0 | BSD-3-Clause (PyPI classifier: BSD License) | PyPI | Fetched at image build | Notice with copies. |
| six | 1.17.0 | MIT | PyPI | Fetched at image build | Notice with copies. |
| tifffile | 2026.10.15 | BSD-3-Clause | PyPI | Fetched at image build | Notice with copies. |
| tzdata | 2026.5 | Apache-2.0 | PyPI | Fetched at image build | Apache-2.0 text. |
| webcolors | 25.10.0 | BSD-3-Clause | PyPI | Fetched at image build | Notice with copies. |

### ComfyUI's own Python requirements

ComfyUI's `requirements.txt` at the pinned commit is not locked in this repository, so the versions installed depend on the day you build. The licences below are those of the latest release on PyPI at the audit date, except where a version is pinned by ComfyUI. They are indicative: check them again when you build. Every package here is fetched at image build. Transitive dependencies of these packages are not listed.

| Component | Version | Licence | Where it comes from | Role | Notice obligations |
| --- | --- | --- | --- | --- | --- |
| comfyui-frontend-package | ==1.55.18 | **GPL-3.0** (PyPI metadata is empty; the `Comfy-Org/ComfyUI_frontend` repository's LICENSE on `main` is the GPL-3.0 text) | PyPI | ComfyUI's web frontend | As ComfyUI. |
| comfyui-workflow-templates | ==0.11.94 | MIT (PyPI; the media inside the templates was not checked) | PyPI | Workflow templates | Notice with copies. |
| comfyui-embedded-docs | ==0.5.14 | **GPL-3.0** | PyPI | Node documentation | As ComfyUI. |
| comfy-aimdo | ==0.5.6 | **GPL-3.0** (the wheel's `licenses/LICENSE` opens "licensed under the GNU General Public License v3.0"; PyPI metadata and GitHub's licence detection give none) | PyPI | VRAM offloader | As ComfyUI. |
| comfy-kitchen | ==0.2.39 | Apache-2.0 | PyPI | Fetched at image build | Apache-2.0 text. |
| comfy-angle | unpinned | BSD-3-Clause | PyPI | Fetched at image build | Notice with copies. |
| torch | 2.14.1+cu130 (`constraints.txt`) | BSD-3-Clause family (PyPI lists `Apache-2.0 AND Apache-2.0 WITH LLVM-exception AND BSD-2-Clause AND BSD-3-Clause AND BSL-1.0 AND MIT` for 2.14.1) | `https://download.pytorch.org/whl/cu130` | Fetched at image build | Notices with copies. |
| torchvision | 0.29.1+cu130 (`constraints.txt`) | BSD-3-Clause (PyPI: BSD) | `https://download.pytorch.org/whl/cu130` | Fetched at image build | Notice with copies. |
| torchaudio | 2.11.0+cu130 (`constraints.txt`) | BSD-3-Clause (PyPI classifier: BSD License) | `https://download.pytorch.org/whl/cu130` | Fetched at image build | Notice with copies. |
| nvidia-* CUDA wheels (cuDNN, NCCL, cuSPARSELt, NVSHMEM, CUDA runtime) | as `torch` requires | NVIDIA proprietary (`LicenseRef-NVIDIA-Proprietary` on `nvidia-cuda-runtime`; the others were not each checked) | PyTorch index, PyPI | Fetched at image build | NVIDIA's terms. Redistribution of the image is not covered by this repository's licence. |
| triton | `~=3.9.0` as `torch` requires | MIT | PyPI | Fetched at image build | Notice with copies. |
| torchsde | unpinned | Apache-2.0 | PyPI | Fetched at image build | Apache-2.0 text. |
| numpy | `>=1.25.0` | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 | PyPI | Fetched at image build | Notices with copies. |
| einops | unpinned | MIT | PyPI | Fetched at image build | Notice with copies. |
| transformers | `>=4.50.3` | Apache-2.0 | PyPI | Model loading | Apache-2.0 text. |
| tokenizers | `>=0.13.3` | Apache-2.0 | PyPI | Model loading | Apache-2.0 text. |
| sentencepiece | unpinned | Apache-2.0 | PyPI | Model loading | Apache-2.0 text. |
| safetensors | `>=0.4.2` | Apache-2.0 | PyPI | Model loading (`.safetensors` files) | Apache-2.0 text. |
| spandrel | unpinned | MIT | PyPI | Model loading (upscalers and similar) | Notice with copies. |
| kornia | `>=0.7.1` | Apache-2.0 | PyPI | Fetched at image build | Apache-2.0 text. |
| aiohttp | `>=3.11.8` | Apache-2.0 AND MIT | PyPI | Fetched at image build | Notices with copies. |
| yarl | `>=1.18.0` | Apache-2.0 | PyPI | Fetched at image build | Apache-2.0 text. |
| requests | unpinned | Apache-2.0 | PyPI | Fetched at image build | Apache-2.0 text. |
| pyyaml | unpinned | MIT | PyPI | Fetched at image build | Notice with copies. |
| Pillow | unpinned | MIT-CMU | PyPI | Fetched at image build | Notice with copies. |
| scipy | unpinned | BSD-3-Clause (PyPI classifier: BSD License) | PyPI | Fetched at image build | Notices with copies. |
| tqdm | unpinned | MPL-2.0 AND MIT | PyPI | Fetched at image build | MPL-2.0 file-level terms and MIT notice. |
| psutil | unpinned | BSD-3-Clause | PyPI | Fetched at image build | Notice with copies. |
| alembic | unpinned | MIT | PyPI | Fetched at image build | Notice with copies. |
| SQLAlchemy | `>=2.0.0` | MIT | PyPI | Fetched at image build | Notice with copies. |
| filelock | unpinned | MIT | PyPI | Fetched at image build | Notice with copies. |
| av | `>=17.0.0` | BSD-3-Clause (wheels bundle FFmpeg libraries, whose licences were not checked) | PyPI | Fetched at image build | Notice with copies; FFmpeg terms for the wheel's libraries. |
| simpleeval | `>=1.0.0` | MIT | PyPI | Fetched at image build | Notice with copies. |
| blake3 | unpinned | CC0-1.0 OR Apache-2.0 | PyPI | Fetched at image build | None under CC0-1.0. |
| pydantic | `~=2.0` | MIT | PyPI | Fetched at image build | Notice with copies. |
| pydantic-settings | `~=2.0` | MIT | PyPI | Fetched at image build | Notice with copies. |
| PyOpenGL | `>=3.1.8` | BSD-3-Clause (PyPI classifier: BSD License) | PyPI | Fetched at image build | Notice with copies. |

## Base images

Every image is pinned by digest. Nothing here is vendored, and no image built from these Dockerfiles is published.

| Component | Version | Licence | Where it comes from | Role | Notice obligations |
| --- | --- | --- | --- | --- | --- |
| `python:3.12-slim` | `sha256:cb33f7f771ecec2ef1225cf39b159591a040391bd73e4c01f00fdfc4c47611d2` | CPython PSF-2.0; Debian userland under mixed licences including GPL; the Docker image recipe is MIT (`docker-library/python`) | Docker Hub. `apps/api/Dockerfile` (the `api` and `models-helper` services) and `infra/comfyui/Dockerfile` (the `comfyui` service) | Base of three images | Applies to a distributed image only. The Debian release behind the digest was not resolved, because the registry was not queried. |
| `ghcr.io/astral-sh/uv` | 0.12.23 (`sha256:61d393e44e249f2e4b526b6c7ddcecce245946826e608e11c93ad4f5bba55b21`) | MIT OR Apache-2.0 (`LICENSE-MIT`, `LICENSE-APACHE` and the README at tag 0.12.23) | `apps/api/Dockerfile` copies `/uv` into the api image | The `uv` binary is inside the api and models-helper images | Notice with a distributed image. |
| `node:24-slim` | `sha256:55fb5f5a527ea2c5c4a95f963e48ef90aa38c7b346054fdc8ee9957a2b55d205` | Node.js MIT with bundled third-party licences; Debian userland; the image recipe is MIT (`nodejs/docker-node`) | `apps/web/Dockerfile`, build stage | Compiles the web bundle. Its layers do not reach the final image; only `dist/` is copied. | None in the final image. |
| `nginxinc/nginx-unprivileged` | 1.29-alpine (`sha256:0c79d56aee561a1d81c63f00eee5fb5fe29279560cdc55e91425133104c7fbe6`) | nginx BSD-2-Clause; Alpine userland (musl MIT, busybox GPL-2.0-only, others); the image recipe `nginxinc/docker-nginx-unprivileged` is Apache-2.0 | `apps/web/Dockerfile`, final stage | Serves the web bundle | Applies to a distributed image only. |

`compose.yaml` and `stack.yaml` name only the four project images (`comfyui`, `api`, `models-helper`, `web`), and `compose.dev.yaml` names none, so no third-party image appears beyond the base images above. The four services are built from the Dockerfiles above.

## Python packages (`uv.lock`)

Versions are the locked ones. Licences were read from the installed package metadata through `uv run`. 30 third-party packages: 24 production (installed by `uv sync --frozen --no-dev --package waifu-api` in the api image) and 6 dev-only. The workspace member `waifu-api` is this repository's own code.

| Component | Version | Licence | Where it comes from | Role | Notice obligations |
| --- | --- | --- | --- | --- | --- |
| annotated-doc | 0.0.5 | MIT | PyPI via uv.lock | prod, fetched at api image build | Keep the licence text and copyright notice if redistributed. |
| annotated-types | 0.8.0 | MIT | PyPI via uv.lock | prod, fetched at api image build | Keep the licence text and copyright notice if redistributed. |
| anyio | 4.15.1 | MIT | PyPI via uv.lock | prod, fetched at api image build | Keep the licence text and copyright notice if redistributed. |
| certifi | 2026.10.19 | MPL-2.0 | PyPI via uv.lock | prod, fetched at api image build | MPL-2.0 is file-level copyleft; unmodified, so the obligation is to keep the licence and to publish any change to the certifi files themselves. |
| click | 8.5.0 | BSD-3-Clause | PyPI via uv.lock | prod, fetched at api image build | Keep the licence text and copyright notice if redistributed. |
| colorama | 0.4.6 | BSD-3-Clause | PyPI via uv.lock | dev-only (`--no-dev` image build leaves it out) | Windows-only dependency of pytest; not installed on Linux, licence from PyPI classifier. |
| fastapi | 0.157.0 | MIT | PyPI via uv.lock | prod, fetched at api image build | Keep the licence text and copyright notice if redistributed. |
| flatbuffers | 25.12.19 | Apache-2.0 | PyPI via uv.lock | prod, fetched at api image build | Apache-2.0; no NOTICE file in the installed package. |
| h11 | 0.16.0 | MIT | PyPI via uv.lock | prod, fetched at api image build | Keep the licence text and copyright notice if redistributed. |
| httpcore | 1.0.9 | BSD-3-Clause | PyPI via uv.lock | prod, fetched at api image build | Keep the licence text and copyright notice if redistributed. |
| httpx | 0.28.1 | BSD-3-Clause | PyPI via uv.lock | prod, fetched at api image build | Keep the licence text and copyright notice if redistributed. |
| idna | 3.20 | BSD-3-Clause | PyPI via uv.lock | prod, fetched at api image build | Keep the licence text and copyright notice if redistributed. |
| iniconfig | 2.3.1 | MIT | PyPI via uv.lock | dev-only (`--no-dev` image build leaves it out) | Keep the licence text and copyright notice if redistributed. |
| numpy | 2.5.4 | BSD-3-Clause AND 0BSD AND MIT AND Zlib AND CC0-1.0 | PyPI via uv.lock | prod, fetched at api image build | The wheel carries licence files for its vendored parts; keep them with the package. |
| onnxruntime | 1.31.1 | MIT | PyPI via uv.lock | prod, fetched at api image build | The wheel ships ThirdPartyNotices.txt; keep it with the package. |
| opentelemetry-api | 1.45.1 | Apache-2.0 | PyPI via uv.lock | prod, fetched at api image build | Apache-2.0; no NOTICE file in the installed package. |
| packaging | 26.3 | Apache-2.0 OR BSD-2-Clause | PyPI via uv.lock | prod, fetched at api image build | Choose either licence; no NOTICE file in the installed package. |
| pillow | 12.3.0 | MIT-CMU | PyPI via uv.lock | prod, fetched at api image build | MIT-CMU (HPND-style) notice must stay with copies. |
| pluggy | 1.7.0 | MIT | PyPI via uv.lock | dev-only (`--no-dev` image build leaves it out) | Keep the licence text and copyright notice if redistributed. |
| protobuf | 7.36.2 | BSD-3-Clause | PyPI via uv.lock | prod, fetched at api image build | Keep the licence text and copyright notice if redistributed. |
| pydantic | 2.14.1 | MIT | PyPI via uv.lock | prod, fetched at api image build | Keep the licence text and copyright notice if redistributed. |
| pydantic-core | 2.50.1 | MIT | PyPI via uv.lock | prod, fetched at api image build | Keep the licence text and copyright notice if redistributed. |
| pygments | 2.21.0 | BSD-2-Clause | PyPI via uv.lock | dev-only (`--no-dev` image build leaves it out) | Keep the licence text and copyright notice if redistributed. |
| pytest | 9.1.1 | MIT | PyPI via uv.lock | dev-only (`--no-dev` image build leaves it out) | Keep the licence text and copyright notice if redistributed. |
| pyyaml | 6.0.3 | MIT | PyPI via uv.lock | prod, fetched at api image build | Keep the licence text and copyright notice if redistributed. |
| ruff | 0.17.1 | MIT | PyPI via uv.lock | dev-only (`--no-dev` image build leaves it out) | Keep the licence text and copyright notice if redistributed. |
| starlette | 1.9.0 | BSD-3-Clause | PyPI via uv.lock | prod, fetched at api image build | Keep the licence text and copyright notice if redistributed. |
| typing-extensions | 4.16.0 | PSF-2.0 | PyPI via uv.lock | prod, fetched at api image build | PSF-2.0 notice stays with copies. |
| typing-inspection | 0.4.4 | MIT | PyPI via uv.lock | prod, fetched at api image build | Keep the licence text and copyright notice if redistributed. |
| uvicorn | 0.54.0 | BSD-3-Clause | PyPI via uv.lock | prod, fetched at api image build | Keep the licence text and copyright notice if redistributed. |

## Web packages (`apps/web/package-lock.json`)

179 locked packages: 27 production and 152 dev. 44 of them are platform-specific optional binaries that `npm ci` leaves out on the platform audited (linux-x64), and their licences are those the lock records. Licences were read from `node_modules/*/package.json`.

### Production

The build was made with sourcemaps to see which packages end up in `apps/web/dist`: 20 of the 27 are bundled. The minified bundle carries no copyright notices (a search of the built JavaScript for "copyright" and "@license" finds none), so redistributing `dist/` or a web image requires each bundled package's full licence text (its copyright line and permission notice, from `node_modules/<pkg>/LICENSE`). The table below names the holders but is not that text. Publishing this source repository alone carries no such duty, because it contains none of that code, and no image is published.

| Component | Version | Licence | Where it comes from | Role | Notice obligations |
| --- | --- | --- | --- | --- | --- |
| @floating-ui/core | 1.8.0 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Floating UI contributors. |
| @floating-ui/dom | 1.8.0 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Floating UI contributors. |
| @floating-ui/react | 0.27.20 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Floating UI contributors. |
| @floating-ui/react-dom | 2.1.9 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Floating UI contributors. |
| @floating-ui/utils | 0.2.12 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Floating UI contributors. |
| @mantine/core | 9.7.1 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Vitaly Rtishchev. |
| @mantine/hooks | 9.7.1 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Vitaly Rtishchev. |
| @tabler/icons-react | 3.50.0 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Paweł Kuna. |
| clsx | 2.1.1 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Luke Edwards. |
| get-nonce | 1.0.1 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Anton Korzunov. |
| react | 19.3.1 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Meta Platforms, Inc. and affiliates. |
| react-dom | 19.3.1 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Meta Platforms, Inc. and affiliates. |
| react-number-format | 5.4.5 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Sudhanshu Yadav. |
| react-remove-scroll | 2.7.2 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Anton Korzunov. |
| react-remove-scroll-bar | 2.3.8 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Anton Korzunov (package.json author; the package has no licence file). Flag: no LICENSE file ships in the package. |
| react-style-singleton | 2.2.3 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Anton Korzunov. |
| scheduler | 0.28.0 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Meta Platforms, Inc. and affiliates. |
| tslib | 2.8.1 | 0BSD | npm via package-lock.json | bundled into `apps/web/dist` | None (0BSD). |
| use-callback-ref | 1.3.3 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Anton Korzunov. |
| use-sidecar | 1.1.3 | MIT | npm via package-lock.json | bundled into `apps/web/dist` | Copyright and licence text must accompany copies of the bundle. Holder: Anton Korzunov. |
| @tabler/icons | 3.50.0 | MIT | npm via package-lock.json | installed at build, not in the bundle | None (not in the bundle). |
| @types/react | 19.3.0 | MIT | npm via package-lock.json | installed at build, not in the bundle (types only; listed in devDependencies, marked non-dev by the lock) | None (not in the bundle). |
| csstype | 3.2.3 | MIT | npm via package-lock.json | installed at build, not in the bundle | None (not in the bundle). |
| detect-node-es | 1.1.0 | MIT | npm via package-lock.json | installed at build, not in the bundle | None (not in the bundle). |
| tabbable | 6.5.0 | MIT | npm via package-lock.json | installed at build, not in the bundle | None (not in the bundle). |
| tagged-tag | 1.0.0 | MIT | npm via package-lock.json | installed at build, not in the bundle | None (not in the bundle). |
| type-fest | 5.10.0 | (MIT OR CC0-1.0) | npm via package-lock.json | installed at build, not in the bundle | None (not in the bundle). |

### Dev-only

None of these reaches the bundle: they are build, test and type-checking tools. `lightningcss` (MPL-2.0) is Vite's CSS tool, and TypeScript, Playwright and the `@typescript/*` binaries are Apache-2.0.

| Licence | Packages | Components (name@version) |
| --- | --- | --- |
| MIT | 97 | @asamuzakjp/css-color@7.1.7, @asamuzakjp/dom-selector@10.0.4, @babel/code-frame@7.29.7, @babel/helper-validator-identifier@7.29.7, @bramus/specificity@2.4.3, @csstools/css-calc@3.4.3, @csstools/css-color-parser@4.2.6, @csstools/css-parser-algorithms@4.0.2, @csstools/css-tokenizer@4.0.2, @exodus/bytes@1.16.0, @jridgewell/resolve-uri@3.1.2, @jridgewell/sourcemap-codec@1.6.0, @jridgewell/trace-mapping@0.3.31, @oxc-project/types@0.155.0, @redocly/ajv@8.11.2, @redocly/config@0.22.0, @redocly/openapi-core@1.34.21, @rolldown/binding-android-arm-eabi@1.2.15, @rolldown/binding-android-arm64@1.2.15, @rolldown/binding-darwin-arm64@1.2.15, @rolldown/binding-darwin-x64@1.2.15, @rolldown/binding-freebsd-x64@1.2.15, @rolldown/binding-linux-arm-gnueabihf@1.2.15, @rolldown/binding-linux-arm64-gnu@1.2.15, @rolldown/binding-linux-arm64-musl@1.2.15, @rolldown/binding-linux-ppc64-gnu@1.2.15, @rolldown/binding-linux-s390x-gnu@1.2.15, @rolldown/binding-linux-x64-gnu@1.2.15, @rolldown/binding-linux-x64-musl@1.2.15, @rolldown/binding-openharmony-arm64@1.2.15, @rolldown/binding-win32-arm64-msvc@1.2.15, @rolldown/binding-win32-x64-msvc@1.2.15, @rolldown/pluginutils@1.0.1, @types/chai@5.2.3, @types/deep-eql@4.0.2, @types/estree@1.0.9, @types/react-dom@19.3.0, @vitejs/plugin-react@6.1.2, @vitest/mocker@5.0.5, @vitest/spy@5.0.5, agent-base@7.1.4, ansi-colors@4.1.3, assertion-error@2.0.1, balanced-match@1.0.2, bidi-js@1.1.0, brace-expansion@2.1.7, chai@6.3.0, change-case@5.4.4, colorette@1.4.0, css-tree@3.2.1, data-urls@8.0.0, debug@4.4.3, decimal.js@10.6.0, es-module-lexer@2.3.2, estree-walker@3.0.3, fast-deep-equal@3.1.3, fdir@6.5.0, fsevents@2.3.3, html-encoding-sniffer@7.0.0, https-proxy-agent@7.0.6, index-to-position@1.2.0, is-potential-custom-element-name@1.0.1, js-levenshtein@1.1.6, js-tokens@4.0.0, js-yaml@4.3.2, jsdom@30.1.3, json-schema-traverse@1.0.0, magic-string@1.4.3, ms@2.1.3, nanoid@3.3.20, obug@3.0.0, openapi-typescript@7.13.0, parse-json@8.3.0, parse5@8.0.1, picomatch@4.0.7, pluralize@8.0.0, postcss@8.5.31, punycode@2.3.1, require-from-string@2.0.2, rolldown@1.2.15, std-env@4.3.0, supports-color@10.2.2, tinybench@6.2.2, tinyexec@1.3.1, tinyglobby@0.2.17, tldts@7.4.19, tldts-core@7.4.19, tr46@7.0.0, undici@8.12.3, uri-js-replace@1.0.1, vite@8.3.5, vitest@5.0.5, w3c-xmlserializer@6.0.0, whatwg-mimetype@5.0.0, whatwg-url@17.3.0, why-is-node-running@3.2.1, xmlchars@2.2.0 |
| Apache-2.0 | 29 | @playwright/test@1.64.1, @typescript/typescript-aix-ppc64@7.0.2, @typescript/typescript-darwin-arm64@7.0.2, @typescript/typescript-darwin-x64@7.0.2, @typescript/typescript-freebsd-arm64@7.0.2, @typescript/typescript-freebsd-x64@7.0.2, @typescript/typescript-linux-arm@7.0.2, @typescript/typescript-linux-arm64@7.0.2, @typescript/typescript-linux-loong64@7.0.2, @typescript/typescript-linux-mips64el@7.0.2, @typescript/typescript-linux-ppc64@7.0.2, @typescript/typescript-linux-riscv64@7.0.2, @typescript/typescript-linux-s390x@7.0.2, @typescript/typescript-linux-x64@7.0.2, @typescript/typescript-netbsd-arm64@7.0.2, @typescript/typescript-netbsd-x64@7.0.2, @typescript/typescript-openbsd-arm64@7.0.2, @typescript/typescript-openbsd-x64@7.0.2, @typescript/typescript-sunos-x64@7.0.2, @typescript/typescript-win32-arm64@7.0.2, @typescript/typescript-win32-x64@7.0.2, detect-libc@2.1.2, expect-type@1.4.0, playwright@1.64.1, playwright-core@1.64.1, typescript@5.9.3, typescript7@7.0.2, xml-name-validator@5.0.0, yaml-ast-parser@0.0.43 |
| MPL-2.0 | 12 | lightningcss@1.33.0, lightningcss-android-arm64@1.33.0, lightningcss-darwin-arm64@1.33.0, lightningcss-darwin-x64@1.33.0, lightningcss-freebsd-x64@1.33.0, lightningcss-linux-arm-gnueabihf@1.33.0, lightningcss-linux-arm64-gnu@1.33.0, lightningcss-linux-arm64-musl@1.33.0, lightningcss-linux-x64-gnu@1.33.0, lightningcss-linux-x64-musl@1.33.0, lightningcss-win32-arm64-msvc@1.33.0, lightningcss-win32-x64-msvc@1.33.0 |
| ISC | 4 | minimatch@5.1.9, picocolors@1.1.1, saxes@6.0.0, yargs-parser@21.1.1 |
| MIT-0 | 2 | @csstools/color-helpers@6.1.2, @csstools/css-syntax-patches-for-csstree@1.1.15 |
| BSD-2-Clause | 2 | entities@8.1.0, webidl-conversions@8.0.1 |
| BSD-3-Clause | 2 | source-map-js@1.2.2, tough-cookie@6.0.2 |
| Python-2.0 | 1 | argparse@2.0.1 |
| BlueOak-1.0.0 | 1 | lru-cache@11.5.3 |
| CC0-1.0 | 1 | mdn-data@2.27.1 |
| (MIT OR CC0-1.0) | 1 | type-fest@4.41.0 |

## Fonts, icons and data files

- **Fonts:** none ship. `apps/web/src/theme.tsx` uses a system font stack, and the build has no font files and no `@font-face` (a test at `apps/web/src/theme.test.ts` forbids font loading).
- **Icons:** `@tabler/icons-react` 3.50.0 (MIT, Paweł Kuna) is compiled into the bundle as components. Its `@tabler/icons` dependency (MIT) is installed but not bundled.
- **Images in the repository:** `docs/images/studio-desktop.png` and `docs/images/studio-phone.png` are screenshots of this application's own interface with no generated picture in them. No other image, font or binary asset is tracked.
- **Other data files:** `models.lock.yaml` is empty (`models: []`), and `docs/examples/checkpoint/` uses placeholder names and URLs. No model, preset or workflow of a third party is vendored.

## Palette data: the maintainer's own work

The attribute palette's tag list is in `apps/web/src/components/palette/moeAttributes.ts`, which `README.md` (line 20) describes as "311 options in three groups and eight categories".

The maintainer wrote the palette data themselves, choosing the options from Danbooru tag names. It was not copied from a third-party list. This is the maintainer's answer, given on 2026-11-26.

- The file has been in the project since its first version (2026-10-25) and was expanded on 2026-10-26; no earlier history exists.
- The Traditional Chinese labels were written in this repository, and the structure (groups, sections, exclusive groups) has been edited here since.
- The 2026-11 additions came from a list supplied by the maintainer whose tag evidence is an offline Danbooru snapshot dated 2025-09 (`intent/palette.md:41` and `:195`).

## Open points

- `react-remove-scroll-bar` 2.3.8 ships no LICENSE file; its `package.json` declares MIT with Anton Korzunov as author.
- ComfyUI's own Python requirements are unlocked, so the licences of what gets installed can change between builds.
- The ComfyUI image's Apache-2.0 packages were not checked for NOTICE files.
- The licences of the `nvidia-*` wheels other than `nvidia-cuda-runtime`, of the FFmpeg libraries inside `av`, and of the media inside `comfyui-workflow-templates` were not checked.
- The Debian and Alpine releases behind the base-image digests were not resolved.
