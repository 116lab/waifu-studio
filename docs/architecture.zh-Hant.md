本文件描述現況，不具約束力；約束記錄在 `intent/` 及其測試中，兩者衝突時以後者為準。本頁是[英文版](architecture.md)的繁體中文版，兩者不一致時以英文版為準。

[English](architecture.md) · 繁體中文

# 架構

## 總覽

```mermaid
flowchart LR
    browser["瀏覽器<br/>React 與 Vite 網頁用戶端"]
    subgraph compose["Docker Compose"]
        gateway["web<br/>nginx 閘道與靜態用戶端<br/>127.0.0.1:8000"]
        api["api<br/>FastAPI"]
        comfyui["comfyui<br/>GPU"]
        helper["models-helper<br/>models profile，閒置時自行停止"]
        volume[("api-data volume<br/>api.sqlite 與 images/")]
    end
    models[("主機 models/ 資料夾")]
    local[("local/ 使用者層")]

    browser -->|"HTTP"| gateway
    gateway -->|"精確路由與子路徑"| api
    api -->|"HTTP：/prompt、/upload/image、/queue、/history、/view"| comfyui
    api -->|"SQLite 與圖片檔"| volume
    api -->|"下載請求"| helper
    helper -->|"寫入下載的檔案"| models
    comfyui -.->|"唯讀"| models
    api -.->|"唯讀"| models
    api -.->|"唯讀"| local
    helper -.->|"唯讀"| local
```

閘道是唯一對外發布的連接埠，ComfyUI、api 與輔助程式都不發布。瀏覽器只會透過閘道連到 api，而 api 是唯一與 ComfyUI 及輔助程式溝通的服務。

在 api 內部，`app.py` 建立應用程式、它的中介層與錯誤處理，自己提供 `/health`、`/presets`、`/status` 與 `/prompt-modules`，並為其他每個領域加入一個路由器。路由器呼叫下方的儲存與服務，由它們做實際的工作。

```mermaid
flowchart TD
    app["app.py<br/>應用程式、中介層、錯誤處理"]
    routers["路由器<br/>job_routes、album_routes、character_routes、<br/>tag_group_routes、tag_analysis_routes、models_routes"]
    deps["dependencies.py<br/>principal 與服務的提供者"]
    shapes["job_requests、job_responses、gallery_query<br/>請求與回應的格式、圖庫篩選"]
    jobs["jobs.py<br/>JobService：驗證、送出、核對、垃圾桶"]
    contracts["workflows、presets<br/>工作流合約與預設集，<br/>預設集會讀取模型鎖定檔"]
    store["store.py 與 albums、characters、tag_groups<br/>SQLite 儲存"]
    images["images.py<br/>圖片檔"]
    comfy["backend.py、comfyui.py<br/>後端協定及其 ComfyUI 用戶端"]
    tagger["tagger.py<br/>CPU 上的 WD14 標籤模型"]
    models["models_client.py<br/>模型輔助程式的用戶端"]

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

在網頁用戶端中，`App.tsx` 保管圖庫與「建立」表單之間傳遞的請求，例如「沿用設定」。`Layout.tsx` 安排頂端列（`TopBar.tsx`，含佇列徽章與浮動面板）、圖庫（`GalleryArea.tsx` 與檢視器）以及「建立」表單（`GeneratePanel.tsx`，其組成部分在 `components/generate/`、`retouch/`、`detail/`、`tags/`、`character/` 與 `palette/`）。表單在 1024 px 以上時停靠在右側，更窄時是抽屜。

## 工作流程

送出一個工作，以及它的狀態與結果在哪裡出現：

```mermaid
sequenceDiagram
    participant B as 瀏覽器
    participant A as api
    participant C as ComfyUI
    B->>A: POST /jobs，附工作流、輸入與預設集
    A->>A: 依工作流合約驗證，記錄工作
    A->>C: POST /prompt
    A-->>B: 工作，排隊中
    Note over B: 「建立」表單到此為止。頂端列的佇列徽章接手追蹤這個工作
    loop 工作未結束時
        B->>A: GET 該工作
        A->>C: 查詢佇列與歷史
    end
    Note over A,C: ComfyUI 回報 prompt 完成後，讀取該工作或背景輪詢會讓它定案
    A->>C: 對每張圖片 GET /view
    A->>A: 把圖片複製到 api-data，將工作記錄為已完成
    A->>C: 刪除歷史項目
    B->>A: GET 該工作，再取得它的圖片與縮圖
    Note over B: 圖片出現在圖庫
```

api 也會在背景核對未完成的工作，所以不需要瀏覽器讀取，工作就會完成。失敗或遺失的工作以同樣方式記錄，並在「全部工作」中顯示為紅色縮圖。

修圖，以及為修圖準備圖片與遮罩的擴圖，使用同一條路徑，只是工作流換成修補（inpaint）工作流。細修與「放大重畫遮罩區」是預設集的其他工作流，以同樣方式執行：

```mermaid
flowchart TD
    pick["檢視器：修圖，或在表單中選擇圖片"] --> source["來源圖片"]
    source --> extend["擴圖：在一側加上一條新區域。<br/>擴圖後的圖片成為來源，<br/>新區域成為遮罩"]
    source --> paint["在表單中繪製遮罩"]
    extend --> submit
    paint --> submit["POST /jobs：修補工作流，<br/>附來源圖片與遮罩"]
    submit --> store["api 把來源與遮罩連同工作一起儲存"]
    store --> upload["api 把兩者上傳到 ComfyUI，<br/>再送出 prompt"]
    upload --> done["結果：圖庫中的一個新工作，<br/>走同樣的佇列與圖庫路徑"]
```

「沿用設定」、「重新生成」與「生成變體」都從圖庫中已有的工作開始：

```mermaid
flowchart TD
    viewer["檢視器：沿用設定、<br/>重新生成或生成變體"] --> read["GET /jobs/{id}<br/>該工作記錄的設定"]
    read --> form["建立表單填入這些設定，<br/>並先把預設集、角色卡與標籤組<br/>與目前實際存在的內容核對"]
    form --> reuse["沿用設定：等你按「生成」"]
    form --> regen["重新生成：立刻送出，<br/>或停下來並說明原因"]
    form --> variation["生成變體：等你按「生成」，<br/>種子已固定、「變體」已填好"]
    reuse --> post["POST /jobs"]
    regen --> post
    variation --> post
```

## 元件

React 與 Vite 網頁用戶端把工作請求送到 FastAPI api。api 依工作流合約驗證輸入，把工作記錄在 SQLite 中，將 prompt 送到 ComfyUI，並回傳工作狀態與圖片連結。ComfyUI 以 PreviewImage 執行工作流，把暫存圖片寫在它自己的容器內。api 在記錄成功之前會複製所有圖片，然後刪除 ComfyUI 的歷史項目。失敗與遺失的工作也會觸發一次刪除歷史的嘗試；清理失敗只記錄在日誌中，不會改變工作狀態。兩個 SQLite 儲存在每一個連線上都啟用 secure_delete，以覆寫已刪除的資料列。

api 執行期間也會在背景核對未完成的工作，所以不必由瀏覽器讀取，完成的圖片就會被複製。`WAIFU_API_INGEST_INTERVAL_SECONDS` 設定兩次核對之間的秒數，預設為 3。不是正的有限數字的值，會讓 api 在啟動時停止。

## 資料路徑

api 資料庫路徑由 `WAIFU_API_DB_PATH` 設定，預設為 `./data/api.sqlite`。資料庫把它的結構版本記錄在 SQLite 的 `user_version`。api 在升級一個有資料的資料庫之前，會在它旁邊寫一份複本，名稱為 `<資料庫檔名>.pre-v<版本>-<UTC 時間戳>`（例如 `api.sqlite.pre-v1-20260101T000000Z`），寫不出來就拒絕啟動。它先把複本寫成 `<資料庫檔名>.partial-pre-v<版本>-<UTC 時間戳>`，完整寫完後才改成備份名稱，所以每一個使用備份名稱的檔案都是完整的複本；`.partial-pre-v` 檔案尚未完成，絕不用來還原。api 升級一個有資料的資料庫時，也會在資料庫中記錄這些複本待移除；它在該資料庫第一次成功啟動後，就移除這些複本並清除記錄，只保留為較新版本製作的複本。原本不存在或是空的資料庫不會有這筆記錄，所以不論啟動多少次，都不會移除任何複本，而那份複本可能是資料唯一僅存的一份。

如果新版本無法啟動，請依下列順序還原備份：

1. 停止 api。
2. 刪除資料庫的 `-journal`、`-wal` 與 `-shm` 檔案（例如 `api.sqlite-journal`），因為 SQLite 會把它們套用到還原的檔案上，使其損毀，或重播之後的變更。
3. 把備份複製到資料庫檔案上。如果有不只一份備份，請用最新的：結構變更是累加式的，所以較新的備份仍可在前一個版本上開啟，而且它含有較舊備份製作之後寫入的資料列。
4. 啟動前一個版本。

早於這些備份功能的舊版本不會移除它們，所以在沒有還原的情況下回復版本後，請自行刪除備份；在那之前，它會一直保留備份寫下之後才被刪除的角色卡與其他資料列。

api 把完成的圖片複製到 `WAIFU_API_IMAGES_DIR`，預設為 `./data/images`。模型鎖定檔是 `models.lock.yaml`；`scripts/fetch-models.sh` 把 checkpoint 放進主機的 `models/checkpoints/` 資料夾。

備份與升級的實際步驟見 [backup-and-upgrade.zh-Hant.md](backup-and-upgrade.zh-Hant.md)。

## Compose 服務

`compose.yaml` 建置 `comfyui`、`api` 與 `web` 服務。web 服務在 `127.0.0.1:8000` 提供 React SPA，並透過 compose 網路，把這些精確路由 `/health`、`/presets`、`/prompt-modules`、`/status`、`/favorites` 與 `/tags/analyze`，另外還有 `/jobs`、`/albums`、`/characters`、`/tag-groups` 與 `/models`（各自包含本身與其子路徑，不限制 HTTP 方法），轉送到 `api:8000` 的 api。api 連到 `http://comfyui:8188` 的 ComfyUI，並把它的資料庫與圖片存放在名為 `api-data` 的具名 volume。ComfyUI 透過唯讀的 bind mount 讀取主機的 `models/` 資料夾；模型輔助程式以主機的 UID/GID 寫入同一個資料夾。`WAIFU_MODELS_DIR` 的 Compose 路徑預設為 `./models`。ComfyUI 要求使用 NVIDIA GPU。它的記憶體上限來自 `WAIFU_COMFYUI_MEM_LIMIT`，預設為 `10g`。請讓這個上限高於載入的模型所需；上限太低，作業系統可能把 ComfyUI 殺掉，並使它未完成的工作變成 `lost`。它以 `--disable-assets` 啟動，所以固定版本的 ComfyUI 會在啟動時移除它的暫存目錄。暫存圖片會留到重新啟動或重新建立容器為止，因為 ComfyUI 不提供逐檔刪除。沒有輸出 volume，api 也不掛載任何 ComfyUI 圖片目錄。ComfyUI 與 api 都不發布主機連接埠。api 的 `/docs` 與 `/openapi.json` 端點無法從主機連到。`compose.dev.yaml` 把 ComfyUI 介面發布在 `127.0.0.1:8188`，供本機存取。

## 原生開發

原生開發會在不同的行程中執行：位於 `127.0.0.1:8188` 的 ComfyUI、位於 `127.0.0.1:8000` 的 api，以及網頁開發伺服器。`make dev` 執行 api，並印出 ComfyUI 與網頁的指令；`npm --prefix apps/web run dev` 啟動網頁伺服器。
