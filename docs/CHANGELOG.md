# Changelog

All notable changes to Waifu Studio are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/). The date of a version is added when it is tagged.

## 0.1.0 — unreleased

The first release.

### Added

- A web UI and a small API in front of ComfyUI, run with Docker Compose on your own NVIDIA GPU. The gateway listens on `127.0.0.1:8000`.
- Text-to-image and image-to-image from ComfyUI workflows, one preset per model, with style and negative tags, size, steps, CFG, seed (Random or Fixed) and an optional content level that adds tags to the prompt and is not a filter. Several images per press of Generate, each its own job with its own seed, and a confirmation before the same image is generated again.
- The Create form, docked on the right of the gallery from 1024 px and a drawer on narrower windows. It only sends jobs; progress is in the top-bar queue and results are in the gallery.
- The queue in the top bar: a badge with the number of queued and running jobs and a popover that lists them, with Cancel for one job or several. A failed or lost job shows as a red tile in All jobs, and a notice says so.
- Retouch with a painted mask, Extend to add room on any side with a ready-to-paint mask, Detail with detectors you add yourself, "Enlarge and redraw the masked area", and variations from a variation seed and strength, where the model's workflow supports them.
- A gallery that opens on Favorites, with All jobs, Unfiled images, albums and a Trash that keeps a job for 30 days and restores it with its albums. It has a large-image viewer, search over prompts and tags, filters, thumbnail size and columns, and bulk actions.
- "Reuse settings", "Regenerate" and "Generate variations" from the viewer. Reuse settings restores the form as it was when the image was made and says what has changed since, such as a deleted character card or tag group. Regenerate stops and says why when it cannot restore the settings exactly.
- Characters: two slots, A and B, with saved or unsaved character cards, weights from 0.5 to 1.5, extra tags and their own tag groups, in Blend or Side by side layout. A tag attribute palette of 311 fixed character traits.
- Tag groups with categories and separate Style and Negative tabs, and read-only prompt packs read from `local/prompts/`.
- Image sizes from the model's native size, with aspect chips, a portrait or landscape switch and a custom size.
- Reverse tags: read the WD14 tags of an image with a tagger you add yourself. The image is analyzed in memory on the CPU and is not saved.
- A Models page for downloading the files your lock lists, and a System page that shows what is deployed.
- Model, tagger and detector files are never included. You add them, and you follow their licences. The api checks a locked file's size and sha256 before it loads a tagger or runs a job that names a detector.
- The interface in English and Traditional Chinese, chosen from the browser's language or from the top bar.
- `make doctor` and `make smoke` to check the GPU, Docker, the model files and a small generation.
- Documentation in English and Traditional Chinese: [README](../README.md), [architecture](architecture.md), [backup and upgrade](backup-and-upgrade.md), [adding models](adding-models.md), [Swarm](swarm.md) and [translating the web client](i18n.md). The list of third-party code and its licences is [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md), in English only.
- Waifu Studio's own source is published under the Apache License 2.0; the text is in [LICENSE](../LICENSE), and the web and api packages declare `Apache-2.0`.

### Security

- There is no login. Anyone who can reach the port has full access to the gallery and generation, so keep the gateway on `127.0.0.1` or a network you trust.
- The api refuses a write whose Origin is not `http://` followed by an allowed Host, so a page on another site cannot write to it, and the Models page actions need an admin token. Neither is authentication.
- ComfyUI and the api publish no port. The api's `/docs` and `/openapi.json` are not reachable from the host.

### Notes

- Swarm deployment (`stack.yaml`) is experimental and unsupported. Region detail and Reverse tags are not available on Swarm, because it mounts no models folder into the api.
- Before the api upgrades a database that holds data, it writes a copy next to it and removes the copy after its first successful start.
- Native Linux is expected to work but has not been tried. The project has been developed and run on Windows with WSL2.
