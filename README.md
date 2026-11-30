# waifu-studio

English · [繁體中文](docs/README.zh-Hant.md)

Waifu Studio is a local image-generation studio for anime-style pictures: a web UI and a small API in front of [ComfyUI](https://github.com/comfyanonymous/ComfyUI), run with Docker Compose on your own GPU. Version 0.1.0 ([changelog](docs/CHANGELOG.md)).

![The gallery with the Create form open on the right](docs/images/studio-desktop.png)

## What it does

- Text-to-image and image-to-image through ComfyUI workflows, one preset per model: style and negative tags, size, steps, CFG and an optional content level. The content level adds tags to the prompt; it is not a filter.
- The Create form is docked on the right of the gallery on windows at least 1024 px wide. On narrower windows it opens as a drawer from the right (768 to 1023 px) or from the bottom (a phone). The form is one-way: it only sends jobs, and shows nothing of their progress or outcome.
- The queue lives in the top bar. Its badge counts the queued and running jobs; it opens a popover that lists them, with Cancel for one job and for several. Finished images appear in the gallery. A failed or lost job shows as a red tile in All jobs, and a notice in the top bar says so when it happens.
- Retouch an image with a painted mask when the selected model provides an inpaint workflow. "Enlarge and redraw the masked area" redraws the painted area at a larger size when the model provides a workflow for it.
- Extend a Retouch image on any side with a ready-to-paint mask to make room for another character.
- Detail: redraw the regions a detector finds, either while generating or on an image you already have, with a detector you add yourself (see "Region detail").
- Several images per press of Generate, each its own job with its own seed; a variation seed and strength where the model's workflow has them, with "Generate variations" and "Regenerate" in the viewer.
- A gallery that opens on Favorites, with views for All jobs, Unfiled images, each album and the Trash; a large-image viewer; a search over prompts and tags; filters by prompt, negative prompt, preset, date, type and content level; thumbnail size and column controls; bulk selection and actions. The trash keeps a job for 30 days by default and restores it with its albums.
- "Reuse settings" restores the create form exactly as it was when the image was made: typed prompt, tag lists, selected tag groups, characters with their weights, extra tags and layout, content level, seed and preset.
- Helpers for writing prompts: a tag attribute palette of fixed character traits with 311 options in three groups and eight categories and a filter, offered in the character editor, reusable tag groups with categories, separate Style and Negative tabs, and a name-and-tag filter, plus character cards applied when you generate (nothing is written into the prompt field).
- Two character slots, A and B, each holding a saved character card or an unsaved character edited with the same editor and saved as a card when you want to keep it, with its own weight (0.5 to 1.5), extra tags for outfit, expression and pose, and its own tag groups; an Apply to switch sends Style groups and prompt-pack modules to the shared prompt or to one slot. Blend puts both characters in one prompt; Side by side keeps them apart with a left and a right area prompt (text-to-image only). Write `{characters}` as one item of the Prompt to choose where the characters' tags go among your own.
- Image size: aspect chips computed from the model's own native size, a portrait or landscape switch, and custom width and height within the workflow's limits.
- Seed modes: Random (a new seed on every Generate) or Fixed.
- A Models page and a System page, opened from the top bar, for checking what is deployed and for downloading files you lock yourself.
- Reverse tags: read the WD14 tags of any image with a tagger you add yourself, and copy them for a prompt.
- The interface is in English and Traditional Chinese (see [docs/i18n.md](docs/i18n.md)).

Swarm deployment (`stack.yaml`, [docs/swarm.md](docs/swarm.md)) is experimental and unsupported.

## Models and licences

The repository ships no model and its default deployment enables none. You add the models you want, and you are responsible for their licences: see [docs/adding-models.md](docs/adding-models.md), which walks through adding one checkpoint and states who owns what. Waifu Studio does not include, distribute, recommend or check any model, and it is provided without any warranty.

## Requirements

- An NVIDIA GPU (each model you add states how much VRAM it needs; an 8 GB card has been enough for the checkpoints tried so far) and Docker with the NVIDIA container runtime. `make doctor` checks the GPU, Docker and your locked model files.
- Developed and run on Windows with WSL2 (keep the repository on the Linux filesystem, not under `/mnt/c`); native Linux is expected to work but has not been tried.
- For development: [uv](https://docs.astral.sh/uv/), Node 24 (`.nvmrc`), Python 3.12. With Compose, `make doctor` and `make smoke` also run on the host and need uv; run `uv sync --project apps/api --inexact` once first (`--inexact` keeps the development tools installed).

## Responsible use

Waifu Studio is a tool, and the images it makes are generated by AI models. You are responsible for what you make with it: for following the law where you live, the licences of the models and LoRAs you use, and the rules of any place where you share the results.

## Security

The gateway listens on `127.0.0.1:8000` only and there is no user login: do not expose it to a network you do not trust. The Models page actions are guarded by a Host allowlist and an admin token, which is a guard against accidents, not authentication. To report a vulnerability, see [.github/SECURITY.md](.github/SECURITY.md).

## Back up and upgrade

Your jobs, albums, characters, tag groups, favorites and images live in the `api-data` Docker volume. [docs/backup-and-upgrade.md](docs/backup-and-upgrade.md) shows how to back it up and restore it, and how to upgrade and roll back.

## Status

Version 0.1.0; the changes are in [docs/CHANGELOG.md](docs/CHANGELOG.md). Decisions and their reasons are in `intent/`; each cites the tests that hold it. Third-party code and its licences are listed in [docs/THIRD_PARTY_NOTICES.md](docs/THIRD_PARTY_NOTICES.md) (English only). Waifu Studio's own source is published under the Apache License 2.0; the text is in [LICENSE](LICENSE).

## Development

To contribute, read [.github/CONTRIBUTING.md](.github/CONTRIBUTING.md) first.

Install plerosis v0.1.1:

```sh
curl -fsSL https://gitlab.com/116lab/coherence/plerosis/plerosis/-/raw/v0.1.1/install.sh | sh -s -- --version v0.1.1
export PATH="$HOME/.local/bin:$PATH"
```

Run `uv sync` to install dependencies, then `make check` to verify changes.

## Layout

- `apps/api` — FastAPI backend.
- `apps/web` — React/Vite client.
- `apps/web/Dockerfile` and `apps/web/nginx.conf` — production web image and gateway configuration.
- `infra/comfyui` — pinned ComfyUI container build.
- `scripts` — model provisioning, environment checks and smoke commands.
- `docs` — the changelog, current architecture with diagrams ([`docs/architecture.md`](docs/architecture.md)), backup and upgrade, how to add models (`docs/adding-models.md`, templates in `docs/examples/`), Swarm, how to translate the web client ([`docs/i18n.md`](docs/i18n.md)), third-party notices, the Traditional Chinese versions (`docs/*.zh-Hant.md`), and open questions.
- `compose*.yaml` — compose services and the local ComfyUI port override.
- `stack.yaml` — Swarm deployment definition.
- `workflows` — ComfyUI workflow definitions and their contracts when a user supplies them.
- `models.lock.yaml` — empty repository lock; user model metadata belongs in `local/models.lock.yaml`.
- `tests` — automated checks.
- `intent` — project commitments and judgments.

## Quick start: native development

Install the api and web dependencies:

```sh
uv sync --project apps/api
npm --prefix apps/web ci
```

Start ComfyUI in a terminal:

```sh
cd /path/to/ComfyUI
.venv/bin/python main.py --listen 127.0.0.1 --port 8188
```

In a second terminal, run `make dev` to start the api on port 8000. In a third terminal,
run `npm --prefix apps/web run dev` to start the web client. The api reads the checkout's
`models/` unless told otherwise; to use region detail or the tagger, point it at the folder
ComfyUI reads, as `WAIFU_MODELS_DIR=/path/to/ComfyUI/models make dev`, since the api checks each
detector's file there before it sends a job.

## Quick start: Compose

Build and start the services; with no model deployed the web UI says so:

```sh
make up
```

The Compose project is named `waifu-studio`, so a second checkout shares the first one's containers
and `api-data` volume. Only one stack can run at a time, because both publish `127.0.0.1:8000`: stop
the first stack before you start the second. To keep a second checkout apart, put the project name and
image tag in that checkout's `.env`, not on a single command line, because Compose reads `.env` for
every later `docker compose` call, including `make down` and `docker compose restart api`:

```sh
COMPOSE_PROJECT_NAME=waifu-second
WAIFU_TAG=second
```

Then add a model by following `docs/adding-models.md`. `scripts/fetch-models.sh` downloads
locked rows that declare a `download_url` into the host `models/` folder ComfyUI reads.

The web UI is available at `http://127.0.0.1:8000`. Its gateway forwards the exact routes
`/health`, `/presets`, `/prompt-modules`, `/status`, `/favorites` and `/tags/analyze`, plus `/jobs`, `/albums`,
`/characters`, `/tag-groups` and `/models` (each exact and sub-paths, with no method
filter), to the internal api. The api's `/docs` and `/openapi.json` endpoints are not reachable from
the host. If you publish the gateway on another port or reach it by another name (such as a
LAN address), add each browser-visible Host:port to `WAIFU_ADMIN_ALLOWED_HOSTS` in `.env`;
otherwise API requests return 403. The app is served over plain http on a trusted network:
the api refuses every write whose Origin is not `http://` followed by an allowed Host, so a
TLS-terminating proxy in front (the page at `https://...`) gets 403 on every write. Run
`make down` to stop the compose services.

## User layer (your own models)

Model definitions, lock rows and deployment choices belong in `local/`, whether the model is
publicly downloadable or user-trained. Compose and Swarm mount `local/` read-only into the api
and models-helper containers. Files should be mode `0644` so the api container can read them.

For a login-gated checkpoint, add its row to `local/models.lock.yaml` with a made-up example
such as `members-only-model-v1.safetensors`, `download_url: https://models.example.test/download/members-only-model-v1`,
and `download_auth: token`. Put the model page in `source_url`, and keep the token in
`WAIFU_MODELS_DOWNLOAD_TOKEN`, outside `local/`. Write the user-owned preset and workflow
definitions under `local/`, then select the preset in `local/deploy.yaml`; that file replaces
the empty repository deployment. Use
`scripts/lock-add.sh` to record a trained LoRA in the user lock. Restart the api after changing
model configuration files (lock, presets, workflows or deployment), and restart the helper
after changing the lock.

For a source that requires login, set `WAIFU_MODELS_DOWNLOAD_TOKEN` to the token it issues before running `scripts/fetch-models.sh`. A lock row opts in with `download_auth: token` and must have an HTTPS `download_url`. The script sends the token through curl's standard input to each declaring row's download host. The one environment variable is shared across all declaring rows, including rows on different hosts; per-site token variables are a future design point. Do not run the script under `bash -x`: `set -x` traces the printf line that builds the Authorization header and prints the token.

## Prompt packs

A pack is a read-only `*.pack.json` data file containing modules grouped by name. Format 1
requires a unique pack id, module keys and titles, optional descriptions, a type, a prompt
polarity, and tags; unknown fields are rejected. Packs may include optional `preface` and
`epilogue` strings, and groups may include `section_description` only when `section` is set.
These three fields are validation metadata and are not returned by `GET /prompt-modules`.
Validation errors list up to three dotted field locations and error types without echoing
values from the file. Put pack files under `local/prompts/`.
The API scans them for `GET /prompt-modules`, so file edits appear on the next request
without restarting the API. Installing this feature requires one API image rebuild.
Pack files are data and are never evaluated as code. Pack modules appear in the Groups
selector beside database tag groups, can be selected for generation and restored through
Reuse settings, and remain read-only. A module's description, like the optional description
of a database tag group, appears under the entry's button, in its tooltip and under the Selected list, so it is the
place to state a module's known limitations or a conflict the user has to judge.

Glossary: in a pack file, `kind` is the module type (the API's `category`), while
`polarity` is `style` or `negative` (the API's `kind`).

## Models page (downloading models)

Set `WAIFU_ADMIN_TOKEN` in `.env` with `openssl rand -hex 24`. For a login-gated model,
also set `WAIFU_MODELS_DOWNLOAD_TOKEN`. Start the helper with
`docker compose --profile models up -d models-helper`; it stops itself after its idle time,
and `make down` stops it. The helper stops after the configured idle time (30 minutes by
default). The page asks for the admin token and keeps it in memory.

The guard is not authentication. Downloads from the Models page go into the host `models/`
folder, the same folder ComfyUI reads and `make doctor` checks.

The repository lock is baked into the image, and the user lock is mounted read-only from
`local/models.lock.yaml`. A lock change needs the api and helper restarted.

## Reverse tags (WD14 tagger)

Reverse tags, in the top bar (under More on a phone), reads the tags of any image you choose or
drop, so you can view and copy them while you prepare a prompt. It runs a WD14 tagger that you
add yourself, on the api's CPU, never on the GPU that generates. The image is analyzed in memory
and not saved. The project names, ships and recommends no tagger, and the licence of the one you
add is yours to follow.

A tagger is two files, both in the host `models/taggers/` folder:

- The ONNX model, a file name ending in `.onnx`. It takes one image as `[batch, size, size, 3]`
  (NHWC) with a fixed square size stated in the model and a batch that is dynamic or 1, in BGR
  order as float32 values 0–255, and gives one score from 0 to 1 per row of its CSV. A model
  with another input type, such as float16, or another fixed batch is refused.
- Its tags CSV, a file name ending in `.csv`, in the `selected_tags.csv` layout: the header
  `tag_id,name,category,count`, then one row per model output in output order. Category `0` is a
  general tag, `4` a character tag and `9` a rating; the ratings are exactly `general`,
  `sensitive`, `questionable` and `explicit`. Other categories are ignored.

Record each file as its own row of `local/models.lock.yaml` with `kind: tagger`. The `.onnx` row
names the `.csv` row in `tags_csv`. Both rows need their `size` and `sha256` (the api checks both
before it loads the tagger), a `source_url` and `license` as for any model, and `tested_on` and
`required_by: []`; a tagger has no `min_vram`. At most one tagger model may be locked. Fill in the
values in angle brackets, keeping each field on one line:

```yaml
models:
  - filename: my-tagger.onnx
    kind: tagger
    size: <size in bytes>
    sha256: <sha256>
    source_url: <the http(s) page the file came from>
    license: <the licence you accepted>
    tested_on: []
    required_by: []
    tags_csv: my-tagger-tags.csv
  - filename: my-tagger-tags.csv
    kind: tagger
    size: <size in bytes>
    sha256: <sha256>
    source_url: <the http(s) page the file came from>
    license: <the licence you accepted>
    tested_on: []
    required_by: []
```

Put the files in `models/taggers/` yourself, or give the rows a `download_url` and download them
from the Models page or with `scripts/fetch-models.sh --all`. The api reads the models folder
through a read-only mount (`WAIFU_MODELS_DIR`), which Compose sets up; the tool needs that mount.
The Swarm stack does not mount the models folder into the api, so on Swarm the tool says the
models folder is not available. The api loads the tagger on the first analysis and again when
either file changes; a lock change needs an api restart. One image is analyzed at a time: an
image sent while another is being analyzed is refused, and the tool sends it again every second
for up to 15 seconds before it asks you to try again. Tags are
listed when they score at least 0.35 (general) or 0.85 (character), with all four rating
scores. Copied tags have their parentheses escaped, as `\(` and `\)`, so a prompt does not read
them as weighting. Without a usable tagger the tool says so and analyzes nothing.

## Region detail (detectors)

Detail finds regions of an image with a detector you add yourself, enlarges each region, redraws
it with the preset's checkpoint and pastes it back, leaving the rest of the image as it was. It
runs in ComfyUI through the Impact Pack and Impact Subpack custom nodes, either as part of a
generation (the Detail switch in the Generate panel) or on an image you already have (Detail in
the image viewer). It needs a preset with a `detail_workflow` (see
[docs/adding-models.md](docs/adding-models.md)) and at least one detector. The project names,
ships and recommends no detector, and the licence of the one you add is yours to follow.

To redraw an area you choose rather than one a detector finds, paint a mask in Retouch and turn on
"Enlarge and redraw the masked area" (「放大重畫遮罩區」): the masked area is cropped with some
context, enlarged, redrawn and pasted back, as a new Retouch job. It needs no detector, only a
preset with a `mask_detail_workflow`; the template
`docs/examples/checkpoint/mask-detail-my-model.api.json` and its contract sit next to the detail
template (see [docs/adding-models.md](docs/adding-models.md)).

A detector is an Ultralytics YOLO model, one file whose name ends in `.pt`. Its type decides the
folder it goes in and how it is used:

- `bbox`: a detection model that finds boxes. It goes in `models/ultralytics/bbox/`.
- `segm`: a segmentation model that finds masks as well. It goes in `models/ultralytics/segm/`.
  The detail workflow uses the boxes it finds.

A `.pt` file is a Python pickle that ComfyUI runs as code when it loads it, so add only a file you
trust. Record it as a row of `local/models.lock.yaml` with `kind: detector` and its type in
`detector_type`. The row needs its `size` and `sha256` (the api checks the file before each job
that uses it, and the helper, `scripts/fetch-models.sh` and `scripts/doctor.sh --deep` check it
too), a `source_url` and `license` as for any model, a
`min_vram` in MiB (what the detector itself needs; the checkpoint it runs beside needs more),
`tested_on` and `required_by`. Fill in the values in angle brackets, keeping each field on one
line:

```yaml
models:
  - filename: my-detector.pt
    kind: detector
    detector_type: bbox
    size: <size in bytes>
    sha256: <sha256>
    source_url: <the http(s) page the file came from>
    license: <the licence you accepted>
    min_vram: <MiB>
    tested_on: []
    required_by: []
```

Put the file in its folder yourself, or give the row a `download_url` and download it from the
Models page or with `scripts/fetch-models.sh --all`. Detail offers only the detectors your lock
registers, named by type and file, as `bbox/my-detector.pt`; a `.pt` file in either folder without
a lock row is never offered or accepted, since ComfyUI would run whatever code it holds. Before it
sends any job that names a detector, in a detail step or in a workflow's own input, the api reads
that detector's file through its read-only models mount and refuses the job, with
`detector_unavailable`, when the file is missing or its size or sha256 differs from the row; it
hashes a file again only when the file changes. A workflow can name a detector no other way: the
api refuses to load one whose detector node is not set by its `detector` input, or that holds a
SAMLoader, which loads an unchecked model. Region detail is Compose-only for now: the Swarm stack
mounts no models folder into the api, so on Swarm the presets offer no detector and every detail
job is refused this way; the api refuses rather than skip the check. A lock change needs the api restarted.

`make up` also writes Impact Subpack's model whitelist, `models/impact-subpack/model-whitelist.txt`,
from the detector rows of the lock, and ComfyUI reads that folder read-only. The list does not limit
what is loaded: at the pinned versions ultralytics loads every detector with full unpickling,
listed or not, so an unlisted file is not loaded any more safely. What protects you is the api
accepting only detectors your lock registers, its sha256 check of each file before a job, and your
trust in the file you register. The list is still written, with only those detectors, because
Subpack expects the file and a later version may honour it; run `make up` again after changing the
lock. `make up` writes it with
the models-helper image it has just built, so it needs nothing on the host beyond Docker. On Swarm,
write it on the node with the helper image, mounting the models folder at `/models` and your user
layer at `/app/local`, with `WAIFU_LOCAL_DIR=/app/local`, and running
`/app/.venv/bin/python -m waifu_api.detector_whitelist /models/impact-subpack`.

The ComfyUI image fetches nothing at runtime through the paths it knows of: pip reaches no index
(`PIP_NO_INDEX=1`), ultralytics stays offline and installs nothing (`YOLO_OFFLINE=1`,
`YOLO_AUTOINSTALL=0`), the Hugging Face libraries read only their local cache (`HF_HUB_OFFLINE=1`,
`TRANSFORMERS_OFFLINE=1`), and the custom nodes' install scripts, which download models, are never
run. A node that fetched by another means would not be stopped by these settings.

## Doctor and smoke checks

Run `make doctor` to check the local GPU, Docker GPU runtime and locked model files. Use
`scripts/doctor.sh --deep` to check configured model checksums. With the api and ComfyUI
running, `make smoke` submits a small txt2img job; `make smoke-stub` runs the same flow with
a local HTTP stub.
