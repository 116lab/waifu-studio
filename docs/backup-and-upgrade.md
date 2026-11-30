This document describes the current state. It binds nothing; constraints live in `intent/` and its tests, which win on any conflict.

English · [繁體中文](backup-and-upgrade.zh-Hant.md)

# Backup and upgrade

These steps are for the Compose deployment (`make up`). They assume you run the commands in the repository folder. Swarm is experimental and unsupported (see [swarm.md](swarm.md)); there the same data is in the volume `<stack name>_api-data` on the data node.

## What to back up

| What | Where | How |
| --- | --- | --- |
| Jobs, albums, characters, tag groups and favorites | `/data/api.sqlite` in the `api-data` volume | The volume backup below. |
| Generated images, and the source images and masks of Retouch jobs | `/data/images/` in the `api-data` volume | The volume backup below. |
| Your presets, workflows, lock rows and deployment | `local/` in the repository folder | Copy the folder. |
| Tokens and Compose settings | `.env` in the repository folder | Copy the file. It holds secrets, so keep the copy private. |
| Model files | `models/` in the repository folder | Large. A file whose lock row has a `download_url` can be fetched again with `scripts/fetch-models.sh`; keep the others yourself. |

Keep backups outside the repository folder, for example in `~/waifu-backups`.

The `api-data` volume is created by `make up` and survives `make down`. `docker compose down -v` and `docker volume rm` delete it, so do not run them unless you mean to lose the data.

## Back up the `api-data` volume

Stop the api first, so that no job is writing while the files are copied. The other services can stay up. ComfyUI keeps only temporary images, so it needs no backup (see [architecture.md](architecture.md)).

```sh
mkdir -p ~/waifu-backups
docker compose stop api
docker compose run --rm --no-deps --user root \
  -v "$HOME/waifu-backups:/backup" \
  -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" -e STAMP="$(date -u +%Y%m%dT%H%M%SZ)" \
  --entrypoint sh api \
  -c 'tar -czf "/backup/api-data-$STAMP.tar.gz" -C /data . && chown "$HOST_UID:$HOST_GID" "/backup/api-data-$STAMP.tar.gz"'
docker compose start api
ls -l ~/waifu-backups
```

This runs a one-off container from the api service, so it uses the same image and the same `api-data` volume as the running stack, whatever the Compose project and image names are. The result is one file, `api-data-<UTC time>.tar.gz`, owned by you. Check that the archive can be read with `tar -tzf ~/waifu-backups/api-data-<UTC time>.tar.gz | head`.

## Restore the `api-data` volume

Restoring replaces everything in the volume. If the volume holds anything you want to keep, back it up first as above.

On a machine that has never run the stack, run `make up` once first, so that the volume exists, then follow the same steps.

```sh
docker compose stop api
docker compose run --rm --no-deps --user root \
  -v "$HOME/waifu-backups:/backup:ro" \
  -e FILE=api-data-<UTC time>.tar.gz \
  --entrypoint sh api \
  -c 'tar -tzf "/backup/$FILE" >/dev/null && find /data -mindepth 1 -delete && tar -xzf "/backup/$FILE" -C /data && chown -R 10001:10001 /data'
docker compose start api
docker compose logs --tail 20 api
```

Replace `api-data-<UTC time>.tar.gz` with the name of the backup file. The command first checks that the archive can be read, then empties the volume, then unpacks the archive into it. This removes the database's `-journal` file along with everything else, as the restore steps in [architecture.md](architecture.md#data-paths) require. `10001` is the user the api runs as in its image. Then open the web UI and check that your gallery is back.

## Upgrade

1. Note what you run now, so that you can return to it:

   ```sh
   git rev-parse --short HEAD
   ```

2. Back up the `api-data` volume, `local/` and `.env` as above.
3. Get the new version and rebuild:

   ```sh
   git pull
   make up
   ```

   `make up` rebuilds the images and recreates the containers whose image changed. It also writes Impact Subpack's model whitelist again from your lock. The first build of the ComfyUI image takes a long time.

4. Check that the stack is healthy and reload the web UI in any open tab:

   ```sh
   docker compose ps
   docker compose logs --tail 20 api
   make doctor
   ```

Schema changes run when the api starts. The api records the database's schema version in SQLite's `user_version`, and upgrades the database to the version its code expects. Before it changes a database that holds data, it writes a complete copy next to it, named `api.sqlite.pre-v<version>-<UTC time>`, and refuses to start if it cannot. It removes that copy after its first successful start, so it is not a substitute for your own backup, which also protects against a volume that is lost. A database whose schema is newer than the code expects is left unchanged, and the api logs a warning and starts. The details are in [architecture.md](architecture.md#data-paths).

## Roll back

1. Stop the api and go back to the version you noted:

   ```sh
   docker compose stop api
   git checkout <the commit or tag you noted>
   ```

2. If the new version changed the database, restore the backup you made before the upgrade, now, before the old version starts. Run only this one restore command, which is the one from [Restore the `api-data` volume](#restore-the-api-data-volume), and replace the file name with your backup's. Do not start the api here: the stopped container is still the new version, and starting it would upgrade the restored database again. Step 3's `make up` starts the old version. Anything written after that backup is lost.

   ```sh
   docker compose run --rm --no-deps --user root \
     -v "$HOME/waifu-backups:/backup:ro" \
     -e FILE=api-data-<UTC time>.tar.gz \
     --entrypoint sh api \
     -c 'tar -tzf "/backup/$FILE" >/dev/null && find /data -mindepth 1 -delete && tar -xzf "/backup/$FILE" -C /data && chown -R 10001:10001 /data'
   ```

3. Start the old version:

   ```sh
   make up
   ```

   `make up` builds that version's images from its source and recreates the containers. To follow the latest version again, check out your branch again.

If you made no backup and the new version never started successfully, the api's own pre-upgrade copy is still in the volume: it is removed after the new version's first successful start. List the volume, then put the newest complete copy back. Complete copies are named `api.sqlite.pre-v<version>-<UTC time>`; a name with `.partial-pre-v` is unfinished and is never restored. The command also removes the database's `-journal`, `-wal` and `-shm` files, which SQLite would otherwise apply to the restored file (see [architecture.md](architecture.md#data-paths)).

```sh
docker compose stop api
docker compose run --rm --no-deps --user root --entrypoint sh api -c 'ls -l /data'
docker compose run --rm --no-deps --user root \
  -e COPY=api.sqlite.pre-v<version>-<UTC time> \
  --entrypoint sh api \
  -c 'rm -f /data/api.sqlite-journal /data/api.sqlite-wal /data/api.sqlite-shm && cp "/data/$COPY" /data/api.sqlite && chown 10001:10001 /data/api.sqlite'
```

Then start the old version as in step 3.

To keep the previous images and roll back without a rebuild, give each version an image tag before you build it. Set `WAIFU_TAG` in `.env` to a new value (for example `0.1.0`), run `make up`, and to roll back set the old value again and run `docker compose up -d`, which starts the images that already exist. A tag you do not change is rebuilt in place and the previous image is gone.
