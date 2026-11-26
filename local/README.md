The user layer is for your own definitions that the repository does not define: a model that cannot be downloaded publicly and directly, your trained LoRAs, and your own deployment.

All entries below are optional:

- deploy.yaml — your deployment
- presets/ — your presets
- workflows/ — your workflows
- models.lock.yaml — your model lock entries

Compose and the Swarm stack mount this directory read-only at `/app/local` in the api and models-helper containers. The loaders read it when each process starts, so restart the api after changing a lock, preset, workflow, or deploy file. Restart the helper after changing the lock.

The user deployment in `deploy.yaml` replaces the repository deployment file. A user model filename, preset name, or workflow name that collides with a repository definition stops the api at startup. Keep files readable by the api container; use mode `0644` for files. `scripts/lock-add.sh` creates a missing user lock with mode `0644`.

WAIFU_MODELS_DOWNLOAD_TOKEN never lives in this directory. Supply the token through the environment or .env.

Git tracks only this README.md and .gitignore; all other content here is ignored. `git clean -x` deletes ignored user content, so keep a copy elsewhere.
