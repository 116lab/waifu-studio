本文件描述現況，不具約束力；約束記錄在 `intent/` 及其測試中，兩者衝突時以後者為準。本頁是[英文版](backup-and-upgrade.md)的繁體中文版，兩者不一致時以英文版為準。

[English](backup-and-upgrade.md) · 繁體中文

# 備份與升級

以下步驟適用於 Compose 部署（`make up`），並假設你在儲存庫資料夾中執行指令。Swarm 屬於實驗性質，不提供支援（見 [swarm.zh-Hant.md](swarm.zh-Hant.md)）；在 Swarm 上，同樣的資料位於資料節點上的 volume `<堆疊名稱>_api-data`。

## 要備份什麼

| 項目 | 位置 | 做法 |
| --- | --- | --- |
| 工作、相簿、角色、標籤組與收藏 | `api-data` volume 中的 `/data/api.sqlite` | 下方的 volume 備份。 |
| 生成的圖片，以及修圖工作的來源圖片與遮罩 | `api-data` volume 中的 `/data/images/` | 下方的 volume 備份。 |
| 你的預設集、工作流、鎖定列與部署檔 | 儲存庫資料夾中的 `local/` | 複製整個資料夾。 |
| 權杖與 Compose 設定 | 儲存庫資料夾中的 `.env` | 複製這個檔案。它含有機密，請妥善保管，不要外流。 |
| 模型檔案 | 儲存庫資料夾中的 `models/` | 檔案很大。鎖定列有 `download_url` 的檔案可以用 `scripts/fetch-models.sh` 重新下載；其他的請自行保存。 |

請把備份放在儲存庫資料夾之外，例如 `~/waifu-backups`。

`api-data` volume 由 `make up` 建立，`make down` 之後仍會保留。`docker compose down -v` 與 `docker volume rm` 會把它刪掉，除非你打算失去這些資料，否則不要執行。

## 備份 `api-data` volume

請先停止 api，這樣複製檔案時就不會有工作正在寫入。其他服務可以繼續執行。ComfyUI 只保留暫存圖片，所以不需要備份（見 [architecture.zh-Hant.md](architecture.zh-Hant.md)）。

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

這會用 api 服務啟動一個一次性容器，所以不論 Compose 專案名稱與映像檔名稱為何，它都使用與執行中的堆疊相同的映像檔與相同的 `api-data` volume。結果是一個檔案 `api-data-<UTC 時間>.tar.gz`，擁有者是你。可用 `tar -tzf ~/waifu-backups/api-data-<UTC 時間>.tar.gz | head` 檢查封存檔是否讀得出來。

## 還原 `api-data` volume

還原會取代 volume 中的一切。如果 volume 裡有你想保留的東西，請先照上面的方式備份。

在從未執行過這個堆疊的機器上，請先執行一次 `make up` 讓 volume 存在，再照同樣的步驟做。

```sh
docker compose stop api
docker compose run --rm --no-deps --user root \
  -v "$HOME/waifu-backups:/backup:ro" \
  -e FILE=api-data-<UTC 時間>.tar.gz \
  --entrypoint sh api \
  -c 'tar -tzf "/backup/$FILE" >/dev/null && find /data -mindepth 1 -delete && tar -xzf "/backup/$FILE" -C /data && chown -R 10001:10001 /data'
docker compose start api
docker compose logs --tail 20 api
```

請把 `api-data-<UTC 時間>.tar.gz` 換成備份檔的名稱。這個指令會先檢查封存檔能否讀取，接著清空 volume，再把封存檔解開放進去。如 [architecture.zh-Hant.md](architecture.zh-Hant.md#資料路徑) 的還原步驟所要求，這會連同其他所有東西一併移除資料庫的 `-journal` 檔案。`10001` 是 api 在它的映像檔中執行時使用的使用者。接著開啟網頁介面，確認你的圖庫回來了。

## 升級

1. 記下你現在執行的版本，以便回到它：

   ```sh
   git rev-parse --short HEAD
   ```

2. 照上面的方式備份 `api-data` volume、`local/` 與 `.env`。
3. 取得新版本並重新建置：

   ```sh
   git pull
   make up
   ```

   `make up` 會重建映像檔，並重新建立映像檔有變動的容器。它也會依你的鎖定檔再寫一次 Impact Subpack 的模型白名單。第一次建置 ComfyUI 映像檔要花很長的時間。

4. 檢查堆疊是否正常，並在已開啟的分頁中重新載入網頁介面：

   ```sh
   docker compose ps
   docker compose logs --tail 20 api
   make doctor
   ```

結構變更在 api 啟動時執行。api 把資料庫的結構版本記錄在 SQLite 的 `user_version`，並把資料庫升級到它的程式碼預期的版本。在變更一個有資料的資料庫之前，它會在旁邊寫一份完整的複本，名稱為 `api.sqlite.pre-v<版本>-<UTC 時間>`，寫不出來就拒絕啟動。它在第一次成功啟動之後就會移除這份複本，所以它不能取代你自己的備份；你自己的備份也能防範整個 volume 遺失的情況。結構比程式碼預期的更新的資料庫會維持原狀，api 會記錄一則警告並啟動。細節見 [architecture.zh-Hant.md](architecture.zh-Hant.md#資料路徑)。

## 回復

1. 停止 api，回到你記下的版本：

   ```sh
   docker compose stop api
   git checkout <你記下的 commit 或 tag>
   ```

2. 如果新版本變更過資料庫，請現在、在舊版本啟動之前，還原升級前做的備份。只執行下面這一行還原指令，它就是[還原 `api-data` volume](#還原-api-data-volume)中的那一個，並把檔名換成你的備份檔；不要在這裡啟動 api，因為現有的容器仍是新版本，啟動後會再次升級資料庫。步驟 3 的 `make up` 會啟動舊版本。備份之後寫入的內容都會遺失。

   ```sh
   docker compose run --rm --no-deps --user root \
     -v "$HOME/waifu-backups:/backup:ro" \
     -e FILE=api-data-<UTC 時間>.tar.gz \
     --entrypoint sh api \
     -c 'tar -tzf "/backup/$FILE" >/dev/null && find /data -mindepth 1 -delete && tar -xzf "/backup/$FILE" -C /data && chown -R 10001:10001 /data'
   ```

3. 啟動舊版本：

   ```sh
   make up
   ```

   `make up` 會用該版本的原始碼建置映像檔，並重新建立容器。想再次跟上最新版本時，請重新簽出你的分支。

如果你沒有備份，而且新版本從未啟動成功，api 自己升級前的複本仍在 volume 中：它會在新版本第一次成功啟動後被移除。請列出 volume 的內容，再把最新的完整複本放回去。完整的複本名稱為 `api.sqlite.pre-v<版本>-<UTC 時間>`；名稱含 `.partial-pre-v` 的是尚未完成的複本，絕不用來還原。這個指令也會移除資料庫的 `-journal`、`-wal` 與 `-shm` 檔案，否則 SQLite 會把它們套用到還原的檔案上（見 [architecture.zh-Hant.md](architecture.zh-Hant.md#資料路徑)）。

```sh
docker compose stop api
docker compose run --rm --no-deps --user root --entrypoint sh api -c 'ls -l /data'
docker compose run --rm --no-deps --user root \
  -e COPY=api.sqlite.pre-v<版本>-<UTC 時間> \
  --entrypoint sh api \
  -c 'rm -f /data/api.sqlite-journal /data/api.sqlite-wal /data/api.sqlite-shm && cp "/data/$COPY" /data/api.sqlite && chown 10001:10001 /data/api.sqlite'
```

接著照步驟 3 啟動舊版本。

若要保留先前的映像檔，不重新建置就能回復，請在建置每個版本之前，先給它一個映像檔標籤。把 `.env` 中的 `WAIFU_TAG` 設成新的值（例如 `0.1.0`），執行 `make up`；要回復時，把它設回舊的值，再執行 `docker compose up -d`，它會啟動已經存在的映像檔。沒有更換的標籤會就地重建，先前的映像檔就不在了。
