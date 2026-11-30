# Swarm deployment

English · [繁體中文](swarm.zh-Hant.md)

Swarm deployment is experimental and unsupported.

This document describes the current deployment files and the host preparation needed to run them.
This stack has not been deployed on a real Swarm; the steps below are checked only by
`docker stack config` and the structure tests.

## Prepare the nodes

Install Docker Engine and the NVIDIA Container Toolkit on the GPU node. Configure Docker to use the NVIDIA runtime by default and advertise its GPU as a Swarm generic resource in /etc/docker/daemon.json:

```json
{
  "default-runtime": "nvidia",
  "node-generic-resources": ["NVIDIA-GPU=1"]
}
```

Restart Docker after changing daemon configuration, then join the node to the Swarm. Label a node that has the GPU with:

```sh
docker node update --label-add waifu.gpu=true <node>
```

Label a node whose local disk will hold the api database with:

```sh
docker node update --label-add waifu.data=true <node>
```

A node may carry both labels. The api uses SQLite and the named Docker volume is local to its node.

## Build and transfer images

The registry and licence constraints are in `intent/swarm.md` and
`intent/comfyui-build.md`.
Set the image variables for the registry used for deployment:

```sh
export WAIFU_IMAGE_PREFIX=registry.example.com/your-project
export WAIFU_TAG=example-tag
make images
```

The make target builds and tags the ComfyUI, api and web images. Registry transfer commands:

```sh
docker push "$WAIFU_IMAGE_PREFIX/comfyui:$WAIFU_TAG"
docker push "$WAIFU_IMAGE_PREFIX/api:$WAIFU_TAG"
docker push "$WAIFU_IMAGE_PREFIX/web:$WAIFU_TAG"
```

The ComfyUI image's licence constraint is recorded in `intent/comfyui-build.md`.

## Host models folder on the GPU node

Swarm bind mounts require an absolute host path that exists on the GPU node. Set
`WAIFU_MODELS_DIR` to that path before deploying, and create `checkpoints/` and `loras/` in it.
For example:

```sh
export WAIFU_MODELS_DIR=/srv/waifu/models
export WAIFU_UID="$(id -u)"
export WAIFU_GID="$(id -g)"
mkdir -p "$WAIFU_MODELS_DIR/checkpoints" "$WAIFU_MODELS_DIR/loras"
scripts/fetch-models.sh
```

ComfyUI reads this folder read-only, and the models helper writes downloads into it as the
host UID and GID. Store the files on the GPU node where the stack's placement constraint runs.

Region detail is Compose-only for now. The api runs on the data node and mounts no models folder,
so on Swarm the image analysis tool says the models folder is not available and every region
detail job is refused with
`detector_unavailable`: the api cannot check a detector file's sha256 there, and it refuses rather
than let an unchecked detector, which ComfyUI unpickles in full, run.

## Deploy the stack

The deployment and exposure constraints are recorded in `intent/swarm.md`. Configure
registry access on each Swarm node, then deploy:

```sh
docker stack deploy -c stack.yaml waifu
```

For local single-node tests where the images are already loaded on that node, add `--resolve-image never`:

```sh
docker stack deploy --resolve-image never -c stack.yaml waifu
```

The stack uses an encrypted overlay network. The stack publishes no port; why is in
`intent/swarm.md`. With one api replica updated stop-first, an api update causes a short
outage.
