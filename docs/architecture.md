This document describes the current state. It binds nothing; constraints live in `intent/` and its tests, which win on any conflict.

English · [繁體中文](architecture.zh-Hant.md)

# Architecture

## Overview

```mermaid
flowchart LR
    browser["Browser<br/>React and Vite web client"]
    subgraph compose["Docker Compose"]
        gateway["web<br/>nginx gateway and static client<br/>127.0.0.1:8000"]
        api["api<br/>FastAPI"]
        comfyui["comfyui<br/>GPU"]
        helper["models-helper<br/>profile models, stops when idle"]
        volume[("api-data volume<br/>api.sqlite and images/")]
    end
    models[("host models/ folder")]
    local[("local/ user layer")]

    browser -->|"HTTP"| gateway
    gateway -->|"exact routes and sub-paths"| api
    api -->|"HTTP: /prompt, /upload/image, /queue, /history, /view"| comfyui
    api -->|"SQLite and image files"| volume
    api -->|"download requests"| helper
    helper -->|"writes downloads"| models
    comfyui -.->|"reads, read-only"| models
    api -.->|"reads, read-only"| models
    api -.->|"reads, read-only"| local
    helper -.->|"reads, read-only"| local
```

The gateway is the only published port. ComfyUI, the api and the helper publish none. The api is the only service the browser reaches, through the gateway, and the only one that talks to ComfyUI and the helper.

Inside the api, `app.py` builds the app, its middleware and its error handlers, serves `/health`, `/presets`, `/status` and `/prompt-modules` itself, and includes one router per other area. The routers call the stores and services below them, which do the work.

```mermaid
flowchart TD
    app["app.py<br/>app, middleware, error handlers"]
    routers["Routers<br/>job_routes, album_routes, character_routes,<br/>tag_group_routes, tag_analysis_routes, models_routes"]
    deps["dependencies.py<br/>principal and service providers"]
    shapes["job_requests, job_responses, gallery_query<br/>request and response shapes, gallery filters"]
    jobs["jobs.py<br/>JobService: validate, submit, reconcile, trash"]
    contracts["workflows, presets<br/>workflow contracts and presets,<br/>which read the model lock"]
    store["store.py and albums, characters, tag_groups<br/>SQLite stores"]
    images["images.py<br/>image files"]
    comfy["backend.py, comfyui.py<br/>backend protocol and its ComfyUI client"]
    tagger["tagger.py<br/>WD14 tagger on the CPU"]
    models["models_client.py<br/>client of the models helper"]

    app --> routers
    routers --> deps
    routers --> shapes
    routers --> jobs
    routers --> store
    routers --> tagger
    routers --> models
    jobs --> contracts
    jobs --> store
    jobs --> images
    jobs --> comfy
```

In the web client, `App.tsx` holds the requests that pass between the gallery and the Create form, such as Reuse settings. `Layout.tsx` places the top bar (`TopBar.tsx`, with the queue badge and popover), the gallery (`GalleryArea.tsx` and the viewer) and the Create form (`GeneratePanel.tsx` with the parts in `components/generate/`, `retouch/`, `detail/`, `tags/`, `character/` and `palette/`). The form is docked on the right from 1024 px and is a drawer below that.

## Workflows

Submitting a job, and where its state and result show up:

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as api
    participant C as ComfyUI
    B->>A: POST /jobs with the workflow, inputs and preset
    A->>A: validate against the workflow contract, record the job
    A->>C: POST /prompt
    A-->>B: the job, queued
    Note over B: The Create form is done. The queue badge in the top bar follows the job
    loop while the job is open
        B->>A: GET the job
        A->>C: queue and history
    end
    Note over A,C: Once ComfyUI reports the prompt as finished, a read of the job or the background pass settles it
    A->>C: GET /view for each image
    A->>A: copy the images to api-data, record the job as succeeded
    A->>C: delete the history entry
    B->>A: GET the job, then its images and thumbnails
    Note over B: The image appears in the gallery
```

The api also reconciles open jobs in the background, so a job completes without a browser reading it. A failed or lost job is recorded the same way and shows as a red tile in All jobs.

Retouch, and Extend, which prepares a Retouch image and its mask, use the same path with an inpaint workflow. Detail and "Enlarge and redraw the masked area" are other workflows of the preset, run the same way:

```mermaid
flowchart TD
    pick["Viewer: Retouch, or Choose image in the form"] --> source["Source image"]
    source --> extend["Extend: add a strip on one side.<br/>The extended image becomes the source,<br/>the strip becomes the mask"]
    source --> paint["Paint a mask in the form"]
    extend --> submit
    paint --> submit["POST /jobs: inpaint workflow,<br/>source image and mask"]
    submit --> store["api stores the source and the mask with the job"]
    store --> upload["api uploads both to ComfyUI,<br/>then submits the prompt"]
    upload --> done["Result: a new job in the gallery,<br/>with the same queue and gallery path"]
```

Reuse settings, Regenerate and Generate variations start from a job already in the gallery:

```mermaid
flowchart TD
    viewer["Viewer: Reuse settings,<br/>Regenerate or Generate variations"] --> read["GET /jobs/{id}<br/>the job's recorded settings"]
    read --> form["Create form is filled with the settings,<br/>after checking the preset, character cards and tag groups<br/>against what exists now"]
    form --> reuse["Reuse settings: waits for Generate"]
    form --> regen["Regenerate: submits at once,<br/>or stops and says why"]
    form --> variation["Generate variations: waits for Generate,<br/>with the seed fixed and Variation filled in"]
    reuse --> post["POST /jobs"]
    regen --> post
    variation --> post
```

## Components

The React and Vite web client sends job requests to the FastAPI api. The api validates inputs against workflow contracts, records jobs in SQLite, submits prompts to ComfyUI, and returns job state and image links. ComfyUI runs the workflows with PreviewImage, writing temporary images inside its container. The api copies all images before recording success, then deletes the ComfyUI history entry. Failed and lost jobs also trigger one history deletion attempt; cleanup failures are logged without changing job state. Both SQLite stores enable secure_delete on every connection to overwrite deleted rows.

While running, the api also reconciles open jobs in the background, so completed images are copied without a browser read. `WAIFU_API_INGEST_INTERVAL_SECONDS` sets the seconds between passes and defaults to 3. A value that is not a positive finite number stops the api at startup.

## Data paths

The api database path is configured with `WAIFU_API_DB_PATH` and defaults to `./data/api.sqlite`. The database records its schema version in SQLite's `user_version`. Before the api upgrades a database that holds data, it writes a copy next to it named `<database file name>.pre-v<version>-<UTC timestamp>` (for example `api.sqlite.pre-v1-20260101T000000Z`) and refuses to start if it cannot. It writes the copy as `<database file name>.partial-pre-v<version>-<UTC timestamp>` first and gives it the backup name only once it is complete, so every file with the backup name is a complete copy; a `.partial-pre-v` file is unfinished and is never restored. When the api upgrades a database that holds data, it also records in the database that the copies are pending removal; it removes them, and clears the record, after its first successful start on that database, keeping copies made for newer versions. A database that was missing or empty never gets the record, so no number of starts on it removes a copy, which may be the only remaining copy of the data.

If the new version fails to start, restore the backup in this order:

1. Stop the api.
2. Delete the database's `-journal`, `-wal` and `-shm` files (for example `api.sqlite-journal`), because SQLite would apply them to the restored file and corrupt it or replay later changes.
3. Copy the backup over the database file. If there is more than one backup, use the newest: schema changes are additive, so a newer backup still opens on the previous version, and it holds rows written after the older ones were made.
4. Start the previous version.

A previous version that predates these backups never removes them, so after rolling back without restoring, delete the backup yourself; until then it keeps the character cards and other rows that were deleted after it was written.

The api copies completed images into `WAIFU_API_IMAGES_DIR`, which defaults to `./data/images`. The model lock is `models.lock.yaml`; `scripts/fetch-models.sh` puts checkpoints in the host `models/checkpoints/` folder.

The steps to back up, upgrade and roll back are in [backup-and-upgrade.md](backup-and-upgrade.md).

## Compose services

`compose.yaml` builds the `comfyui`, `api` and `web` services. The web service serves the React SPA on `127.0.0.1:8000` and forwards the exact routes `/health`, `/presets`, `/prompt-modules`, `/status`, `/favorites` and `/tags/analyze`, plus `/jobs`, `/albums`, `/characters`, `/tag-groups` and `/models` (each exact and sub-paths, with no method filter), to the api at `api:8000` over the compose network. The api connects to ComfyUI at `http://comfyui:8188` and stores its database and images in the `api-data` named volume. ComfyUI reads the host `models/` folder through a read-only bind mount; the models helper writes to that same folder as the host UID/GID. The `WAIFU_MODELS_DIR` Compose path defaults to `./models`. ComfyUI requests the NVIDIA GPU. Its memory limit comes from `WAIFU_COMFYUI_MEM_LIMIT` and defaults to `10g`. Keep the limit above what the loaded model needs; a limit that is too low can make the OS kill ComfyUI and turn its open jobs into `lost`. It starts with `--disable-assets`, so the pinned ComfyUI removes its temp directory at startup. Temporary images remain until restart or recreation because ComfyUI exposes no per-file delete. There is no output volume, and the api mounts no ComfyUI image directory. ComfyUI and the api publish no host port. The api's `/docs` and `/openapi.json` endpoints are not reachable from the host. `compose.dev.yaml` publishes the ComfyUI UI on `127.0.0.1:8188` for local access.

## Native development

Native development runs ComfyUI at `127.0.0.1:8188`, the api at `127.0.0.1:8000`, and the web dev server in separate processes. `make dev` runs the api and prints the ComfyUI and web commands; `npm --prefix apps/web run dev` starts the web server.
