# waifu-studio

[English](../README.md) · 繁體中文

Waifu Studio 是在本機使用的動漫風格圖片生成工作室：由網頁介面與一個小型 API 組成，架在 [ComfyUI](https://github.com/comfyanonymous/ComfyUI) 前端，以 Docker Compose 在你自己的 GPU 上執行。版本 0.1.0（[變更記錄](CHANGELOG.md)，僅提供英文）。

本頁是[英文 README](../README.md) 的繁體中文版，章節一一對應；兩者不一致時，以英文版和 `intent/` 為準。

![圖庫，右側開著「建立」表單](images/studio-desktop.png)

## 功能

- 透過 ComfyUI 工作流進行文生圖與圖生圖，每個模型一個預設集：風格與負面標籤、尺寸、步數、CFG，以及選填的內容分級。內容分級是在提示詞中加入標籤，不是過濾器。
- 「建立」表單在寬度至少 1024 px 的視窗中停靠在圖庫右側；視窗較窄時，會從右側（768 至 1023 px）或從下方（手機）以抽屜形式開啟。表單是單向的：它只送出工作，不顯示工作的進度或結果。
- 佇列在頂端列。頂端列的徽章顯示排隊中與生成中的工作數量，點開後以浮動面板列出這些工作，可取消單一工作，也可一次取消多個。完成的圖片會出現在圖庫。失敗或遺失的工作在「全部工作」中顯示為紅色縮圖，發生時頂端列也會跳出通知。
- 所選模型提供修補（inpaint）工作流時，可用繪製的遮罩對圖片「修圖」。模型提供對應工作流時，「放大重畫遮罩區」會把繪製的區域放大後重畫。
- 可將修圖的圖片向任一側「擴圖」，並自動產生可直接繪製的遮罩，替另一個角色騰出空間。
- 細修：重畫偵測模型找到的區域，可在生成時進行，也可對已有的圖片進行；偵測模型需自行加入（見「區域細修」）。
- 每按一次「生成」可產生多張圖片，每張是各自的工作、各有種子；模型的工作流提供時，還有變體種子與強度，並可在檢視器中「生成變體」與「重新生成」。
- 圖庫預設開在「收藏」，檢視方式有全部工作、未加入相簿的圖片、各個相簿與垃圾桶；另有大圖檢視器、提示詞與標籤搜尋、依提示詞、負面提示詞、預設集、日期、類型與內容分級的篩選條件、縮圖大小與欄數控制，以及批次選取與批次操作。垃圾桶預設將工作保留 30 天，還原時一併帶回其相簿。
- 「沿用設定」會把建立表單還原成圖片生成當時的樣子：輸入的提示詞、標籤清單、選取的標籤組、角色與其權重、額外標籤與版面、內容分級、種子與預設集。
- 撰寫提示詞的輔助工具：角色編輯器中的萌屬性面板，收錄固定的角色特徵共 311 個選項，分三個群組、八個分類，並有篩選；可重複使用的標籤組，有分類、分開的「風格」與「負面」分頁，以及名稱與標籤篩選；還有在生成時套用的角色卡（不會把任何內容寫進提示詞欄位）。
- 兩個角色欄位 A 與 B，各自放一張已儲存的角色卡，或一個未儲存的角色（用同一個編輯器編輯，想保留時再存成角色卡），各有自己的權重（0.5 至 1.5）、用於服裝、表情與姿勢的額外標籤，以及自己的標籤組；「套用到」開關決定風格標籤組與提示詞包模組套用到共用提示詞，或套用到其中一個欄位。「混合」把兩個角色放進同一個提示詞；「左右並排」則用左、右兩個區域提示詞把兩人分開（僅限文生圖）。在提示詞中把 `{characters}` 寫成其中一項，即可決定角色標籤放在你自己的標籤之間的哪個位置。
- 圖片尺寸：依模型原生尺寸算出的長寬比選項、直向與橫向切換，以及在工作流限制內自訂的寬與高。
- 種子模式：「隨機」（每次生成都用新種子）或「固定」。
- 從頂端列開啟的「模型」頁與「系統」頁，用來檢查目前部署了什麼，以及下載你自己鎖定的檔案。
- 反推標籤：用你自行加入的標籤模型讀取任何圖片的 WD14 標籤，並複製起來用於提示詞。
- 介面提供英文與繁體中文（見 [i18n.zh-Hant.md](i18n.zh-Hant.md)）。

Swarm 部署（`stack.yaml`、[swarm.zh-Hant.md](swarm.zh-Hant.md)）屬於實驗性質，不提供支援。

## 模型與授權（Models and licences）

本儲存庫不附帶任何模型，預設部署也沒有啟用任何模型。你自行加入想用的模型，並自行負責這些模型的授權：請參閱 [adding-models.zh-Hant.md](adding-models.zh-Hant.md)，它會帶你加入一個 checkpoint，並說明各項由誰負責。Waifu Studio 不包含、不散布、不推薦也不檢查任何模型，且不提供任何擔保。

## 系統需求

- NVIDIA GPU（每個你加入的模型都會註明所需的 VRAM；到目前為止試過的 checkpoint，8 GB 的顯示卡都夠用），以及安裝了 NVIDIA container runtime 的 Docker。`make doctor` 會檢查 GPU、Docker 與你鎖定的模型檔案。
- 開發與執行環境是 Windows 加 WSL2（請把儲存庫放在 Linux 檔案系統上，不要放在 `/mnt/c` 下）；原生 Linux 預期可用，但尚未試過。
- 開發需要：[uv](https://docs.astral.sh/uv/)、Node 24（見 `.nvmrc`）、Python 3.12。使用 Compose 時，`make doctor` 與 `make smoke` 也在主機上執行，同樣需要 uv；請先執行一次 `uv sync --project apps/api --inexact`（`--inexact` 會保留已安裝的開發工具）。

## 負責任的使用

Waifu Studio 是一項工具，它產生的圖片由 AI 模型生成。你要為用它做出的內容負責：遵守你所在地的法律、你使用的模型與 LoRA 的授權，以及你分享成果的任何場所的規則。

## 安全性

閘道只監聽 `127.0.0.1:8000`，而且沒有使用者登入：請不要把它暴露給你不信任的網路。「模型」頁的操作由 Host 允許清單與管理員權杖把關，這是防止意外的措施，不是身分驗證。要回報安全弱點，請見 [SECURITY.md](../.github/SECURITY.md)（僅提供英文）。

## 備份與升級

你的工作、相簿、角色、標籤組、收藏與圖片都存放在 `api-data` Docker volume 中。[backup-and-upgrade.zh-Hant.md](backup-and-upgrade.zh-Hant.md) 說明如何備份與還原，以及如何升級與回復。

## 狀態

版本 0.1.0；變更見 [CHANGELOG.md](CHANGELOG.md)（僅提供英文）。決策與理由記錄在 `intent/`，每一項都引用守住它的測試。第三方程式碼與其授權列在 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)（僅提供英文）。Waifu Studio 自己的原始碼以 Apache License 2.0 發布；全文見 [LICENSE](../LICENSE)。

## 開發

要參與貢獻，請先閱讀 [CONTRIBUTING.md](../.github/CONTRIBUTING.md)（僅提供英文）。

安裝 plerosis v0.1.1：

```sh
curl -fsSL https://gitlab.com/116lab/coherence/plerosis/plerosis/-/raw/v0.1.1/install.sh | sh -s -- --version v0.1.1
export PATH="$HOME/.local/bin:$PATH"
```

執行 `uv sync` 安裝相依套件，再執行 `make check` 驗證變更。

## 目錄結構

- `apps/api` — FastAPI 後端。
- `apps/web` — React/Vite 用戶端。
- `apps/web/Dockerfile` 與 `apps/web/nginx.conf` — 正式環境的網頁映像檔與閘道設定。
- `infra/comfyui` — 固定版本的 ComfyUI 容器建置。
- `scripts` — 模型佈建、環境檢查與 smoke 指令。
- `docs` — 變更記錄、附圖的現況架構（[`architecture.zh-Hant.md`](architecture.zh-Hant.md)）、備份與升級、如何加入模型（[`adding-models.zh-Hant.md`](adding-models.zh-Hant.md)，範本在 `docs/examples/`）、Swarm、如何翻譯網頁用戶端（[`i18n.zh-Hant.md`](i18n.zh-Hant.md)）、第三方聲明、繁體中文版（`docs/*.zh-Hant.md`），以及待解問題。
- `compose*.yaml` — Compose 服務，以及本機的 ComfyUI 連接埠覆寫。
- `stack.yaml` — Swarm 部署定義。
- `workflows` — ComfyUI 工作流定義，以及使用者自備時的工作流合約。
- `models.lock.yaml` — 空的儲存庫鎖定檔；使用者的模型資料屬於 `local/models.lock.yaml`。
- `tests` — 自動化檢查。
- `intent` — 專案的承諾與判斷。

## 快速開始：原生開發

安裝 api 與網頁的相依套件：

```sh
uv sync --project apps/api
npm --prefix apps/web ci
```

在一個終端機啟動 ComfyUI：

```sh
cd /path/to/ComfyUI
.venv/bin/python main.py --listen 127.0.0.1 --port 8188
```

在第二個終端機執行 `make dev`，在 8000 埠啟動 api。在第三個終端機執行 `npm --prefix apps/web run dev` 啟動網頁用戶端。api 預設讀取這份儲存庫的 `models/`；若要使用區域細修或標籤模型，請讓它指向 ComfyUI 讀取的資料夾，例如 `WAIFU_MODELS_DIR=/path/to/ComfyUI/models make dev`，因為 api 在送出工作前，會到那裡檢查每個偵測模型的檔案。

## 快速開始：Compose

建置並啟動服務；尚未部署任何模型時，網頁介面會這樣告訴你：

```sh
make up
```

Compose 專案名稱是 `waifu-studio`，所以第二份檢出會與第一份共用容器與 `api-data` 資料卷。同一時間只能執行一組堆疊，因為兩者都發布 `127.0.0.1:8000`：啟動第二組之前，請先停止第一組。若要讓第二份檢出獨立，請把專案名稱與映像檔標籤寫進那份檢出的 `.env`，不要只放在單一指令列上，因為 Compose 之後的每一次 `docker compose` 呼叫（包含 `make down` 與 `docker compose restart api`）都會讀取 `.env`：

```sh
COMPOSE_PROJECT_NAME=waifu-second
WAIFU_TAG=second
```

接著依照 [adding-models.zh-Hant.md](adding-models.zh-Hant.md) 加入模型。`scripts/fetch-models.sh` 會把宣告了 `download_url` 的已鎖定列下載到 ComfyUI 讀取的主機 `models/` 資料夾。

網頁介面位於 `http://127.0.0.1:8000`。它的閘道轉送這些精確路由：`/health`、`/presets`、`/prompt-modules`、`/status`、`/favorites` 與 `/tags/analyze`，另外還有 `/jobs`、`/albums`、`/characters`、`/tag-groups` 與 `/models`（各自包含本身與其子路徑，不限制 HTTP 方法），轉送到內部的 api。api 的 `/docs` 與 `/openapi.json` 端點無法從主機連到。如果你把閘道發布在另一個連接埠，或用另一個名稱連線（例如區域網路位址），請把每個瀏覽器會用到的 Host:port 加進 `.env` 的 `WAIFU_ADMIN_ALLOWED_HOSTS`；否則 API 請求會回傳 403。此應用程式在受信任的網路上以純 http 提供服務：api 會拒絕每一個 Origin 不是 `http://` 加上允許的 Host 的寫入請求，所以前面若有終止 TLS 的代理（頁面位於 `https://...`），每一次寫入都會得到 403。執行 `make down` 可停止 Compose 服務。

## 使用者層（你自己的模型）

模型定義、鎖定列與部署選擇都放在 `local/`，不論該模型是公開可下載的，還是使用者自己訓練的。Compose 與 Swarm 會把 `local/` 以唯讀方式掛載到 api 與 models-helper 容器。檔案權限請設為 `0644`，api 容器才讀得到。

對於需要登入才能下載的 checkpoint，請在 `local/models.lock.yaml` 加入它的一列，例如用虛構的 `members-only-model-v1.safetensors`、`download_url: https://models.example.test/download/members-only-model-v1` 與 `download_auth: token`。把模型頁面填入 `source_url`，權杖則放在 `WAIFU_MODELS_DOWNLOAD_TOKEN`，不要放在 `local/` 內。使用者自有的預設集與工作流定義寫在 `local/` 下，再於 `local/deploy.yaml` 選取該預設集；這個檔案會取代空的儲存庫部署檔。用 `scripts/lock-add.sh` 把訓練好的 LoRA 記錄到使用者鎖定檔。修改模型設定檔（鎖定檔、預設集、工作流或部署檔）後要重新啟動 api，修改鎖定檔後要重新啟動輔助程式。

對於需要登入的來源，請在執行 `scripts/fetch-models.sh` 之前，把 `WAIFU_MODELS_DOWNLOAD_TOKEN` 設為該來源核發的權杖。鎖定列以 `download_auth: token` 表示採用，且必須有 HTTPS 的 `download_url`。腳本會透過 curl 的標準輸入，把權杖送給每個宣告採用的列所在的下載主機。這一個環境變數由所有宣告採用的列共用，包含位於不同主機的列；各網站專用的權杖變數是日後的設計議題。請不要在 `bash -x` 下執行這個腳本：`set -x` 會追蹤組出 Authorization 標頭的 printf 那一行，並把權杖印出來。

## 提示詞包（Prompt packs）

提示詞包是唯讀的 `*.pack.json` 資料檔，內含依名稱分組的模組。格式 1 要求唯一的提示詞包 id、模組的鍵與標題、選填的說明、類型、提示詞極性與標籤；未知欄位會被拒絕。提示詞包可以有選填的 `preface` 與 `epilogue` 字串，只有在設定了 `section` 時，群組才可以有 `section_description`。這三個欄位屬於驗證用的中繼資料，不會由 `GET /prompt-modules` 回傳。驗證錯誤最多列出三個以點分隔的欄位位置與錯誤類型，不會回顯檔案中的值。請把提示詞包檔案放在 `local/prompts/` 下。API 會掃描它們以供 `GET /prompt-modules` 使用，所以編輯檔案後，下一次請求就會看到變化，不必重新啟動 API。安裝這項功能需要重建一次 API 映像檔。提示詞包檔案是資料，絕不會當成程式碼執行。提示詞包模組會與資料庫標籤組一起出現在「標籤組」選擇器中，可以選取來生成，也能透過「沿用設定」還原，並維持唯讀。模組的說明就像資料庫標籤組的選填說明一樣，會顯示在該項目按鈕下方、其提示中，以及「已選」清單下方，所以這裡正是註明模組已知限制，或使用者需要自行判斷的衝突的地方。

詞彙對照：在提示詞包檔案中，`kind` 是模組類型（API 的 `category`），而 `polarity` 是 `style` 或 `negative`（API 的 `kind`）。

## 「模型」頁（下載模型）

用 `openssl rand -hex 24` 產生並在 `.env` 設定 `WAIFU_ADMIN_TOKEN`。對於需要登入的模型，也要設定 `WAIFU_MODELS_DOWNLOAD_TOKEN`。以 `docker compose --profile models up -d models-helper` 啟動輔助程式；它閒置一段時間後會自行停止，`make down` 也會停止它。輔助程式在設定的閒置時間後停止（預設 30 分鐘）。這個頁面會要求輸入管理員權杖，並只把它存在記憶體中。

這道把關不是身分驗證。從「模型」頁下載的檔案會放進主機的 `models/` 資料夾，也就是 ComfyUI 讀取、`make doctor` 檢查的同一個資料夾。

儲存庫的鎖定檔已打包進映像檔，使用者鎖定檔則以唯讀方式掛載自 `local/models.lock.yaml`。修改鎖定檔後，api 與輔助程式都要重新啟動。

## 反推標籤（Reverse tags，WD14 標籤模型）

「反推標籤」在頂端列（手機上在「更多」之下），讀取你選擇或拖放的任何圖片的標籤，讓你在準備提示詞時檢視並複製。它執行一個你自行加入的 WD14 標籤模型，在 api 的 CPU 上運算，絕不使用負責生成的 GPU。圖片只在記憶體中分析，不會儲存。本專案不指名、不附帶也不推薦任何標籤模型，你加入的那一個的授權由你自行遵守。

一個標籤模型是兩個檔案，都放在主機的 `models/taggers/` 資料夾：

- ONNX 模型，檔名以 `.onnx` 結尾。它接受一張影像，格式為 `[batch, size, size, 3]`（NHWC），其中固定的正方形邊長 size 寫在模型內，batch 為動態或 1，色彩順序為 BGR，值為 0–255 的 float32，並對其 CSV 的每一列輸出一個 0 到 1 的分數。輸入型別不同（例如 float16）或固定 batch 不同的模型會被拒絕。
- 它的標籤 CSV，檔名以 `.csv` 結尾，採用 `selected_tags.csv` 的版面：標頭為 `tag_id,name,category,count`，之後每個模型輸出一列，依輸出順序排列。類別 `0` 是一般標籤，`4` 是角色標籤，`9` 是分級；分級恰好是 `general`、`sensitive`、`questionable` 與 `explicit`。其他類別會被忽略。

把每個檔案各記錄成 `local/models.lock.yaml` 的一列，並設定 `kind: tagger`。`.onnx` 那一列在 `tags_csv` 中指名 `.csv` 那一列。兩列都需要 `size` 與 `sha256`（api 載入標籤模型前會檢查這兩項）、像任何模型一樣的 `source_url` 與 `license`，以及 `tested_on` 與 `required_by: []`；標籤模型沒有 `min_vram`。鎖定的標籤模型最多一個。請填入角括號中的值，每個欄位保持在同一行：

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

你可以自己把檔案放進 `models/taggers/`，也可以替這兩列加上 `download_url`，再從「模型」頁或用 `scripts/fetch-models.sh --all` 下載。api 透過唯讀掛載（`WAIFU_MODELS_DIR`）讀取模型資料夾，這個掛載由 Compose 設定；這項工具需要該掛載。Swarm 堆疊不會把模型資料夾掛載到 api，所以在 Swarm 上，這項工具會說模型資料夾無法使用。api 在第一次分析時載入標籤模型，之後任一檔案變動時會再載入；修改鎖定檔後要重新啟動 api。同一時間只分析一張圖片：另一張正在分析時送來的圖片會被拒絕，這項工具會每秒重送一次，最多 15 秒，之後才請你稍後再試。標籤的分數達到 0.35（一般）或 0.85（角色）才會列出，並附上四項分級的分數。複製的標籤會把括號跳脫成 `\(` 與 `\)`，讓提示詞不會把它們當成權重標記。沒有可用的標籤模型時，這項工具會告訴你，且不分析任何內容。

## 區域細修（Region detail，偵測模型）

細修會用你自行加入的偵測模型找出圖片中的區域，把每個區域放大，用預設集的 checkpoint 重畫，再貼回去，圖片的其餘部分維持原樣。它透過 Impact Pack 與 Impact Subpack 自訂節點在 ComfyUI 中執行，可以在生成時進行（「生成」面板中的「細修」開關），也可以對你已有的圖片進行（圖片檢視器中的「細修」）。它需要一個設有 `detail_workflow` 的預設集（見 [adding-models.zh-Hant.md](adding-models.zh-Hant.md)），以及至少一個偵測模型。本專案不指名、不附帶也不推薦任何偵測模型，你加入的那一個的授權由你自行遵守。

若要重畫你自己選的區域，而不是偵測模型找到的區域，請在「修圖」中繪製遮罩並開啟「放大重畫遮罩區」：遮罩區連同一些周圍內容會被裁切、放大、重畫再貼回去，作為新的修圖工作。它不需要偵測模型，只需要一個設有 `mask_detail_workflow` 的預設集；範本 `docs/examples/checkpoint/mask-detail-my-model.api.json` 與它的合約，和細修範本放在一起（見 [adding-models.zh-Hant.md](adding-models.zh-Hant.md)）。

偵測模型是 Ultralytics YOLO 模型，是一個檔名以 `.pt` 結尾的檔案。它的類型決定放進哪個資料夾，以及如何使用：

- `bbox`：找出方框的偵測模型。放在 `models/ultralytics/bbox/`。
- `segm`：也能找出遮罩的分割模型。放在 `models/ultralytics/segm/`。細修工作流使用它找到的方框。

`.pt` 檔案是 Python pickle，ComfyUI 載入時會把它當成程式碼執行，所以只加入你信任的檔案。把它記錄成 `local/models.lock.yaml` 的一列，設定 `kind: detector`，並在 `detector_type` 填入它的類型。這一列需要 `size` 與 `sha256`（api 在每個使用它的工作之前都會檢查該檔案，輔助程式、`scripts/fetch-models.sh` 與 `scripts/doctor.sh --deep` 也會檢查）、像任何模型一樣的 `source_url` 與 `license`、以 MiB 為單位的 `min_vram`（偵測模型本身需要的量；與它一起執行的 checkpoint 需要更多）、`tested_on` 與 `required_by`。請填入角括號中的值，每個欄位保持在同一行：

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

你可以自己把檔案放進它的資料夾，也可以替這一列加上 `download_url`，再從「模型」頁或用 `scripts/fetch-models.sh --all` 下載。細修只提供你的鎖定檔登錄過的偵測模型，並以類型加檔名命名，例如 `bbox/my-detector.pt`；任一資料夾中沒有鎖定列的 `.pt` 檔案絕不會被提供或接受，因為 ComfyUI 會執行檔案裡的任何程式碼。在送出任何指名偵測模型的工作之前（不論是細修步驟，還是工作流自己的輸入），api 都會透過唯讀的模型掛載讀取該偵測模型的檔案，若檔案不存在，或它的大小或 sha256 與該列不符，就以 `detector_unavailable` 拒絕這個工作；只有檔案變動時才會重新計算雜湊。工作流不能用其他方式指名偵測模型：api 會拒絕載入偵測節點不是由它的 `detector` 輸入設定的工作流，也會拒絕載入含有 SAMLoader（它會載入未經檢查的模型）的工作流。區域細修目前僅支援 Compose：Swarm 堆疊沒有把模型資料夾掛載到 api，所以在 Swarm 上，預設集不提供任何偵測模型，每個細修工作都會這樣被拒絕；api 寧可拒絕，也不略過檢查。修改鎖定檔後要重新啟動 api。

`make up` 也會寫出 Impact Subpack 的模型白名單 `models/impact-subpack/model-whitelist.txt`，內容取自鎖定檔的偵測模型列，而 ComfyUI 以唯讀方式讀取該資料夾。這份清單並不限制載入什麼：在固定的版本下，ultralytics 會以完整 unpickle 載入每個偵測模型，不論有沒有列在清單上，所以未列出的檔案並不會因此更安全地載入。真正保護你的是：api 只接受你的鎖定檔登錄過的偵測模型、它在工作之前對每個檔案做的 sha256 檢查，以及你對所登錄檔案的信任。這份清單仍然會寫出，且只含那些偵測模型，因為 Subpack 預期有這個檔案，之後的版本也可能遵守它；修改鎖定檔後，請再執行一次 `make up`。`make up` 用它剛建置好的 models-helper 映像檔寫出這份清單，所以除了 Docker，主機上不需要任何其他東西。在 Swarm 上，請在有輔助程式映像檔的節點上寫出，把模型資料夾掛載到 `/models`、你的使用者層掛載到 `/app/local`，設定 `WAIFU_LOCAL_DIR=/app/local`，並執行 `/app/.venv/bin/python -m waifu_api.detector_whitelist /models/impact-subpack`。

ComfyUI 映像檔在執行時，不會透過它所知的路徑抓取任何東西：pip 不連任何索引（`PIP_NO_INDEX=1`），ultralytics 保持離線且不安裝任何東西（`YOLO_OFFLINE=1`、`YOLO_AUTOINSTALL=0`），Hugging Face 函式庫只讀本機快取（`HF_HUB_OFFLINE=1`、`TRANSFORMERS_OFFLINE=1`），而自訂節點會下載模型的安裝腳本則絕不執行。以其他方式抓取東西的節點，不會被這些設定擋下。

## Doctor 與 smoke 檢查

執行 `make doctor` 檢查本機 GPU、Docker GPU runtime 與已鎖定的模型檔案。用 `scripts/doctor.sh --deep` 檢查已設定模型的校驗碼。在 api 與 ComfyUI 都執行時，`make smoke` 會送出一個小型 txt2img 工作；`make smoke-stub` 則用本機 HTTP stub 跑同樣的流程。
