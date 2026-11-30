# Adding models

English · [繁體中文](adding-models.zh-Hant.md)

This guide explains how to add a user-owned model.

The repository ships no model definitions, and its default deployment enables none. With nothing deployed the web UI says so and Generate stays disabled until you add a model by following this guide.

## Models and licences

Waifu Studio does not include, distribute, recommend or check any model. The repository defines no model, its documents name none, and nothing in it downloads one for you unless you write a download address into your own lock row. You choose your models and get them from wherever you like. You are responsible for reading and following the licence of every model and LoRA you use and for what you generate with them. The software is provided without any warranty.

The lock row you write (below) has a `license` and a `source_url` field so that you, and anyone who uses your setup, can see which terms you accepted and where the file came from. The web UI shows them next to the selected model.

## Where things live

- `models/checkpoints/` and `models/loras/` hold the model files on the host, `models/taggers/` the files of a tagger for Reverse tags, and `models/ultralytics/bbox/` and `models/ultralytics/segm/` the detectors for Detail. They are git-ignored.
- `local/` is your user layer: your presets, workflows, lock rows and deployment. It is git-ignored except its README. The api and the models helper read it through a read-only mount, so keep the files at mode `0644`, and restart the api after you change anything in it (restart the helper after you change the lock).
- `local/deploy.yaml` is the deployment: the presets you enable and the default one. It replaces the repository's own deployment file, which enables none.

## Add a checkpoint

The example below uses the made-up file `my-model.safetensors` and the preset name `my-model`. Preset names use lowercase letters, digits and hyphens. The ready-made templates are in `docs/examples/checkpoint/`.

1. Put the file in place:

   ```sh
   cp /path/to/my-model.safetensors models/checkpoints/
   chmod 644 models/checkpoints/my-model.safetensors
   ```

2. Note its size and its hash:

   ```sh
   wc -c < models/checkpoints/my-model.safetensors
   sha256sum models/checkpoints/my-model.safetensors
   ```

3. Copy the templates into your user layer:

   ```sh
   mkdir -p local/presets local/workflows
   cp docs/examples/checkpoint/my-model.preset.yaml local/presets/
   cp docs/examples/checkpoint/txt2img-my-model.api.json docs/examples/checkpoint/txt2img-my-model.contract.yaml \
      docs/examples/checkpoint/img2img-my-model.api.json docs/examples/checkpoint/img2img-my-model.contract.yaml \
      docs/examples/checkpoint/inpaint-my-model.api.json docs/examples/checkpoint/inpaint-my-model.contract.yaml local/workflows/
   cp docs/examples/checkpoint/models.lock.yaml local/models.lock.yaml   # first model; later ones add a row to this file
   cp docs/examples/checkpoint/deploy.yaml local/deploy.yaml             # first model; later ones add a line to this file
   chmod 644 local/models.lock.yaml local/deploy.yaml local/presets/* local/workflows/*
   ```

   To use another name, rename the seven preset and workflow files and replace `my-model` inside them, for example `sed -i 's/my-model/other-name/g' local/presets/other-name.preset.yaml local/workflows/*other-name*`. The checkpoint file name has to be written the same way in the lock row (`filename`) and in each workflow file (`ckpt_name`).

4. Edit `local/models.lock.yaml`: set `size` and `sha256` from step 2, `source_url` to any http(s) page that identifies where the file came from, `license` to the licence you read and accepted, `min_vram` (in MiB) to what the model needs, and `tested_on` to what you tried it on (an empty list is fine). `required_by` lists the workflows that use the file; if you enable inpaint and declare preset LoRAs, include its workflow there too. Keep the layout of the template: the scripts read the lock line by line, so every field stays on one line as `key: value` and the row starts with `  - filename:`.

5. Edit `local/presets/my-model.preset.yaml`. When adding a model, complete this checklist:

   - Quality tags
   - Negative tags
   - Suggested parameters: steps, CFG and size
   - Rating tags

   Write "none" explicitly for any field the model does not have.

   These fields map to the preset YAML keys `style_tags`, `negative_tags`, `params` and `rating`; "none" is an empty list or an absent rating map. Take the values from the model's own page. A model with no rating map shows "This model has no content control" in the UI.

   The Size control follows the template's `width` and `height` inputs and their `min`/`max` bounds. The preset's `params.width` and `params.height` provide the native size from which aspect chips are computed; when absent, the corresponding contract defaults are used.

6. Make sure `local/deploy.yaml` enables the preset. A list of several presets works too; `default` is the one preselected in the UI and has to be in the list:

   ```yaml
   enabled:
     - my-model
   default: my-model
   ```

7. ComfyUI reads the host `models/` folder directly, so it lists new model files in
   `models/checkpoints/` without a restart. Restart the api so it loads the new preset, then check:

   ```sh
   docker compose restart api
   uv sync --project apps/api --inexact
   scripts/doctor.sh
   ```

   Open the System drawer in the UI: your preset should be listed with its model present. Pick it in the Model field and generate.

If you start the stack for the first time, run `make up` after step 6.

## Optional inpainting mode

To enable Retouch for a preset, add the paired inpainting API workflow and contract to
`local/workflows/`, then uncomment and set `inpaint_workflow` in the preset. The contract
needs both `source_image` and `mask` inputs and a bounded `denoise` input; its checkpoint
must match the preset's txt2img workflow. A preset without `inpaint_workflow` has no
Retouch mode.

Masks are PNG images: white marks pixels to repaint, black keeps them, and gray blends
between those choices. The api checks that the mask has the source image's aspect ratio
and resizes it to the source dimensions. Denoise controls how strongly the model changes
the masked area: 0.45 is a light retouch, 0.7 is a broader change, and 1.0 replaces it
more fully. These are starting points; lower values tend to preserve more of the source.

## Variation seed

The txt2img template samples with `KSampler //Inspire`, a node of the ComfyUI Inspire Pack that the
ComfyUI image installs, and declares the inputs `variation_seed` and `variation_strength` (0 to 1).
A preset whose txt2img workflow declares both shows a Variation group in Settings, and the viewer
offers “Generate variations” for its images; strength 0 means no variation, and the image is the one
the seed alone makes. A workflow declares both inputs or neither: a contract with only one fails to
load, and a workflow with neither works as it always did, with no Variation group. A preset's `params`
cannot set either input. The img2img, inpaint and detail templates have no variation, so Retouch and
Detail keep their own seeds.

## Optional region detail

Detail finds regions of an image with a detector, enlarges each region, redraws it and pastes it
back, leaving the rest of the image unchanged. It needs the Impact Pack and Impact Subpack
custom nodes, which the ComfyUI image installs, and a detector that you add yourself: the README
section “Region detail (detectors)” gives the lock row and the folders.

To enable Detail for a preset, copy the paired detail workflow and contract,
`docs/examples/checkpoint/detail-my-model.api.json` and
`docs/examples/checkpoint/detail-my-model.contract.yaml`, to `local/workflows/` (renamed as for
the other templates), then uncomment and set `detail_workflow` in the preset. The contract needs a
`source_image` input on a LoadImage node, a `detector` input, bounded `denoise` and `threshold`
inputs, and one PreviewImage; its checkpoint must match the preset's txt2img workflow, the
preset's params other than size must be inputs of it, and if the preset declares LoRAs it needs a
`lora_chain` and each LoRA's `required_by` must list it. The template's `detector` has no default,
so each request names one; set a default in your copy if you like.

The template's settings: `denoise` 0.4 (0.05 to 1.0) redraws a region's detail while keeping its
shape; `threshold` 0.5 (0.05 to 1.0) is the detection confidence a region needs; `crop_factor` 3.0
(1 to 10) is how much surrounding context is redrawn with it; `guide_size` 512 (64 to 2048) is the
size a region is enlarged towards, up to 1024 pixels with its context; `steps` 20 and `cfg` 7.0
otherwise. A preset without `detail_workflow` has no Detail.

## Optional mask detail

Mask detail redraws the area you paint in Retouch instead of a region a detector finds: the masked
area is cropped with some context, enlarged, redrawn and pasted back. It uses the Impact Pack's
`MaskToSEGS` and `DetailerForEach` nodes, which the ComfyUI image installs, and needs no detector.

To enable it for a preset, copy the paired mask detail workflow and contract,
`docs/examples/checkpoint/mask-detail-my-model.api.json` and
`docs/examples/checkpoint/mask-detail-my-model.contract.yaml`, to `local/workflows/` (renamed as
for the other templates), then uncomment and set `mask_detail_workflow` in the preset. Retouch then
offers "Enlarge and redraw the masked area". The contract needs a `source_image` input on a
LoadImage node, a `mask` input on a LoadImageMask node, bounded `denoise`, `crop_factor` and
`guide_size` inputs, optionally a bounded `feather`, no `detector`, and one PreviewImage; its
checkpoint, params and LoRAs follow the same rules as the detail workflow's, and it must not be
another of the preset's workflows. Since the option sits in Retouch, the preset also needs its
`inpaint_workflow`.

The template's settings: `denoise` 0.5 (0.05 to 1.0); `crop_factor` 3.0 (1 to 10) is how much
context around the painted area is redrawn with it; `guide_size` 512 (64 to 2048) is the size the
area is enlarged towards, but the detailer fits the area with its context into `max_size`, 1024
pixels, so at the default context an area reaches about 341 pixels and `guide_size` rarely matters;
the web shows denoise, context and feather and leaves `guide_size` at your contract's default;
`feather` 5 (0 to 100) blends the
redrawn area's edge into the image; `steps` 20 and `cfg` 7.0 otherwise. Each separate painted area
is redrawn on its own, and an area smaller than 10 pixels is skipped. A preset without
`mask_detail_workflow` has no mask detail.

## Several models

List every preset you want in the `enabled` list of `local/deploy.yaml` and add one lock row per file. `scripts/fetch-models.sh` processes only the models required by enabled presets; pass `--all` to process every locked file. This includes the LoRAs declared by enabled presets, and `doctor` checks LoRA files under `models/loras/`.

A name that a user-layer file shares with a repository definition stops the api at startup; the repository defines none, so this only happens if you reuse a name inside `local/`.

## Remove a model

Remove its preset from `enabled` in `local/deploy.yaml` (and `default` if it was the default), restart the api, then delete the file in `models/checkpoints/`. ComfyUI no longer lists it. `doctor` reports the file as missing for as long as the lock row stays in `local/models.lock.yaml`.

## Download addresses

A lock row with a `download_url` (https) can be fetched by `scripts/fetch-models.sh`; a row without one is never downloaded, you put the file in place yourself. For a source that needs a login, add `download_auth: token` to the row and provide the token through the environment, outside `local/`:

`scripts/fetch-models.sh` sends `WAIFU_MODELS_DOWNLOAD_TOKEN` through curl's standard input to each declaring
row's download host. The one environment variable is shared across all declaring rows, including rows on different
hosts; per-site token variables are a future design point. Do not run the script under `bash -x`: `set -x` traces
the `printf` line that builds the Authorization header and prints the token.

## Locking a LoRA

Add a LoRA as a lock entry with `kind: lora` and keep its file under `models/loras/`. For a LoRA, `required_by` names the workflows that may use it. Give each LoRA version a new filename because ComfyUI caches a LoRA by path. Every LoRA entry needs a licence and an http(s) `source_url`.

Use `scripts/lock-add.sh` to add a locally held LoRA. For a LoRA trained outside the app, `--source-url` should be an HTTP(S) model-card or repository page that identifies where it came from; it is provenance, not necessarily a downloadable file URL. The script records the lock entry and prints the full path where the file should be copied.

For example, this records a self-trained LoRA for a user's txt2img and img2img workflows. A preset's LoRAs need each of that preset's workflows listed in `required_by`, and each workflow contract must declare a `lora_chain`. The default `min_vram` comes from the checkpoint that the first workflow requires:

```sh
scripts/lock-add.sh ./trained/ink-style-v1.safetensors \
  --kind lora \
  --source-url https://example.org/ink-style/model-card \
  --license "My training data and model terms" \
  --required-by txt2img-my-model,img2img-my-model
```

After the script succeeds, put the file in the printed `models/loras/` path and declare it in your preset:

```yaml
loras:
  - name: ink-style-v1.safetensors
    strength_model: 0.8
    strength_clip: 0.8
```

Use a new filename for every LoRA version because ComfyUI caches by path. The add script records the lock entry but does not copy the file. ComfyUI lists a LoRA as soon as it is in `models/loras/`, without a restart. When `--download-url` is omitted, the LoRA is local-only and `scripts/fetch-models.sh` never fetches it, so the download token is not involved.

## Add a tagger for Reverse tags

Reverse tags runs a WD14 tagger that you choose and add, like any other model. A tagger is two
files, its ONNX model and its tags CSV, recorded as two `kind: tagger` rows of
`local/models.lock.yaml` and kept in `models/taggers/`. The README section “Reverse tags (WD14
tagger)” gives the file format, the lock fields and a row template.

## If something does not work

- The api does not start after you edited `local/`: read its log (`docker compose logs api`); the message names the file and the field.
- The preset is missing from the UI: it is not in `enabled`, or the api was not restarted.
- The preset is listed but the model is not present in the System drawer: check that its file is in `models/checkpoints/` or `models/loras/`; ComfyUI lists new files without a restart.
- `doctor` says a file is missing: it looks in `models/checkpoints/` and `models/loras/` on the host.
- A job fails at once with a missing-file error: the `ckpt_name` in the workflow does not match the file name in `models/checkpoints/` exactly, including capitals.
