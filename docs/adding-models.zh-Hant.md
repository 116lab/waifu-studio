# 加入模型

[English](adding-models.md) · 繁體中文

本指南說明如何加入使用者自己的模型。本頁是[英文版](adding-models.md)的繁體中文版，兩者不一致時以英文版為準。

本儲存庫不附帶任何模型定義，預設部署也沒有啟用任何模型。尚未部署任何模型時，網頁介面會這樣告訴你，「生成」也會維持停用，直到你依照本指南加入模型。

## 模型與授權

Waifu Studio 不包含、不散布、不推薦也不檢查任何模型。儲存庫沒有定義任何模型，文件中沒有指名任何模型，除非你自己在鎖定列裡寫下下載位址，否則其中沒有任何東西會替你下載模型。你自己選擇模型，並從任何你喜歡的地方取得。你要自行閱讀並遵守你使用的每一個模型與 LoRA 的授權，並為你用它們生成的內容負責。本軟體不提供任何擔保。

你寫的鎖定列（見下文）有 `license` 與 `source_url` 欄位，讓你以及任何使用你的設定的人，看得出你接受了哪些條款、檔案來自哪裡。網頁介面會把它們顯示在所選模型旁邊。

## 各項東西放在哪裡

- `models/checkpoints/` 與 `models/loras/` 放主機上的模型檔案，`models/taggers/` 放「反推標籤」所用標籤模型的檔案，`models/ultralytics/bbox/` 與 `models/ultralytics/segm/` 放「細修」用的偵測模型。它們都被 git 忽略。
- `local/` 是你的使用者層：你的預設集、工作流、鎖定列與部署檔。除了它的 README，其餘都被 git 忽略。api 與模型輔助程式透過唯讀掛載讀取它，所以檔案權限請保持在 `0644`，修改其中任何東西後都要重新啟動 api（修改鎖定檔後也要重新啟動輔助程式）。
- `local/deploy.yaml` 是部署檔：你啟用的預設集與預設使用的那一個。它會取代儲存庫自己的部署檔，而後者沒有啟用任何東西。

## 加入 checkpoint

下面的範例使用虛構的檔案 `my-model.safetensors` 與預設集名稱 `my-model`。預設集名稱使用小寫字母、數字與連字號。現成的範本在 `docs/examples/checkpoint/`。

1. 把檔案放到位：

   ```sh
   cp /path/to/my-model.safetensors models/checkpoints/
   chmod 644 models/checkpoints/my-model.safetensors
   ```

2. 記下它的大小與雜湊值：

   ```sh
   wc -c < models/checkpoints/my-model.safetensors
   sha256sum models/checkpoints/my-model.safetensors
   ```

3. 把範本複製到你的使用者層：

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

   （上面的註解意思是：第一個模型這樣做；之後的模型是在這個檔案中加一列、加一行。）

   若要使用另一個名稱，請重新命名這七個預設集與工作流檔案，並替換其中的 `my-model`，例如 `sed -i 's/my-model/other-name/g' local/presets/other-name.preset.yaml local/workflows/*other-name*`。checkpoint 的檔名在鎖定列（`filename`）與每個工作流檔案（`ckpt_name`）中必須寫得完全一樣。

4. 編輯 `local/models.lock.yaml`：把 `size` 與 `sha256` 設為步驟 2 的值，`source_url` 設為任何能辨識檔案來源的 http(s) 頁面，`license` 設為你讀過並接受的授權，`min_vram`（以 MiB 為單位）設為模型所需，`tested_on` 設為你試過的環境（空清單也可以）。`required_by` 列出使用該檔案的工作流；如果你啟用 inpaint 並宣告了預設集 LoRA，也要把它的工作流列在這裡。請保持範本的版面：腳本是逐行讀取鎖定檔的，所以每個欄位都要保持在同一行，寫成 `key: value`，而且這一列要以 `  - filename:` 開頭。

5. 編輯 `local/presets/my-model.preset.yaml`。加入模型時，請完成這份檢查清單：

   - 品質標籤
   - 負面標籤
   - 建議的參數：步數、CFG 與尺寸
   - 分級標籤

   模型沒有的欄位，請明確寫成「none」。

   這些欄位對應預設集 YAML 的鍵 `style_tags`、`negative_tags`、`params` 與 `rating`；「none」是空清單，或沒有分級對照表。請從模型自己的頁面取值。沒有分級對照表的模型，會在介面中顯示「這個模型沒有內容控制」。

   「尺寸」控制項依範本的 `width` 與 `height` 輸入及其 `min`/`max` 範圍而定。預設集的 `params.width` 與 `params.height` 提供原生尺寸，長寬比選項由它算出；沒有時，就使用對應合約的預設值。

6. 確認 `local/deploy.yaml` 啟用了這個預設集。列出多個預設集也可以；`default` 是介面中預先選取的那一個，而且必須在清單中：

   ```yaml
   enabled:
     - my-model
   default: my-model
   ```

7. ComfyUI 直接讀取主機的 `models/` 資料夾，所以不必重新啟動，它就會列出 `models/checkpoints/` 中的新模型檔案。請重新啟動 api，讓它載入新的預設集，然後檢查：

   ```sh
   docker compose restart api
   uv sync --project apps/api --inexact
   scripts/doctor.sh
   ```

   開啟介面中的「系統」抽屜：你的預設集應該會列出來，且顯示模型已存在。在「模型」欄位中選它，然後生成。

如果你是第一次啟動堆疊，請在步驟 6 之後執行 `make up`。

## 選用的修補（inpaint）模式

若要為預設集啟用「修圖」，請把成對的修補 API 工作流與合約加到 `local/workflows/`，然後取消註解並設定預設集中的 `inpaint_workflow`。合約需要 `source_image` 與 `mask` 兩個輸入，以及一個有範圍的 `denoise` 輸入；它的 checkpoint 必須與預設集的 txt2img 工作流相符。沒有 `inpaint_workflow` 的預設集就沒有「修圖」模式。

遮罩是 PNG 圖片：白色標記要重畫的像素，黑色保持不變，灰色則在兩者之間混合。api 會檢查遮罩的長寬比是否與來源圖片相同，並把它縮放成來源圖片的尺寸。Denoise 控制模型改動遮罩區的力道：0.45 是輕度修圖，0.7 是較大幅度的改動，1.0 則較完整地取代它。這些是起點；較低的值傾向於保留更多來源內容。

## 變體種子

txt2img 範本使用 `KSampler //Inspire` 取樣，這是 ComfyUI Inspire Pack 的節點，由 ComfyUI 映像檔安裝，並宣告 `variation_seed` 與 `variation_strength`（0 到 1）兩個輸入。txt2img 工作流宣告了這兩個輸入的預設集，會在「設定」中顯示「變體」群組，檢視器也會為它的圖片提供「生成變體」；強度為 0 表示沒有變體，圖片就是單由種子產生的那一張。一個工作流要嘛兩個輸入都宣告，要嘛都不宣告：只有其中一個的合約會載入失敗，兩個都沒有的工作流照常運作，沒有「變體」群組。預設集的 `params` 不能設定任何一個輸入。img2img、inpaint 與細修範本沒有變體，所以「修圖」與「細修」維持各自的種子。

## 選用的區域細修

細修會用偵測模型找出圖片中的區域，把每個區域放大、重畫，再貼回去，圖片的其餘部分不變。它需要 Impact Pack 與 Impact Subpack 自訂節點（由 ComfyUI 映像檔安裝），以及你自行加入的偵測模型：README 的「Region detail (detectors)」一節（繁體中文版見 [README.zh-Hant.md](README.zh-Hant.md)）給出鎖定列與資料夾。

若要為預設集啟用「細修」，請把成對的細修工作流與合約 `docs/examples/checkpoint/detail-my-model.api.json` 與 `docs/examples/checkpoint/detail-my-model.contract.yaml` 複製到 `local/workflows/`（像其他範本一樣重新命名），然後取消註解並設定預設集中的 `detail_workflow`。合約需要：LoadImage 節點上的 `source_image` 輸入、`detector` 輸入、有範圍的 `denoise` 與 `threshold` 輸入，以及一個 PreviewImage；它的 checkpoint 必須與預設集的 txt2img 工作流相符，預設集除了尺寸之外的 params 都必須是它的輸入，而且如果預設集宣告了 LoRA，它就需要 `lora_chain`，每個 LoRA 的 `required_by` 也都必須列出它。範本的 `detector` 沒有預設值，所以每個請求都要指名一個；你可以在自己的副本中設定預設值。

範本的設定：`denoise` 0.4（0.05 到 1.0）在保持形狀的前提下重畫區域的細節；`threshold` 0.5（0.05 到 1.0）是區域需要達到的偵測信心；`crop_factor` 3.0（1 到 10）是連同區域一起重畫的周圍內容量；`guide_size` 512（64 到 2048）是區域放大的目標尺寸，連同周圍內容最大到 1024 像素；其餘是 `steps` 20 與 `cfg` 7.0。沒有 `detail_workflow` 的預設集就沒有「細修」。

## 選用的遮罩細修

遮罩細修重畫的是你在「修圖」中繪製的區域，而不是偵測模型找到的區域：遮罩區連同一些周圍內容會被裁切、放大、重畫再貼回去。它使用 Impact Pack 的 `MaskToSEGS` 與 `DetailerForEach` 節點（由 ComfyUI 映像檔安裝），不需要偵測模型。

若要為預設集啟用它，請把成對的遮罩細修工作流與合約 `docs/examples/checkpoint/mask-detail-my-model.api.json` 與 `docs/examples/checkpoint/mask-detail-my-model.contract.yaml` 複製到 `local/workflows/`（像其他範本一樣重新命名），然後取消註解並設定預設集中的 `mask_detail_workflow`。「修圖」就會提供「放大重畫遮罩區」。合約需要：LoadImage 節點上的 `source_image` 輸入、LoadImageMask 節點上的 `mask` 輸入、有範圍的 `denoise`、`crop_factor` 與 `guide_size` 輸入，可選擇性地加上有範圍的 `feather`，沒有 `detector`，以及一個 PreviewImage；它的 checkpoint、params 與 LoRA 遵循與細修工作流相同的規則，而且它不能是預設集的其他工作流。因為這個選項位於「修圖」中，預設集也需要它的 `inpaint_workflow`。

範本的設定：`denoise` 0.5（0.05 到 1.0）；`crop_factor` 3.0（1 到 10）是連同繪製區域一起重畫的周圍內容量；`guide_size` 512（64 到 2048）是區域放大的目標尺寸，但細修節點會把區域連同周圍內容裝進 `max_size`（1024 像素），所以在預設的周圍內容量下，區域大約只會達到 341 像素，`guide_size` 很少有影響；網頁顯示 denoise、周圍內容與羽化，並把 `guide_size` 留在你合約的預設值；`feather` 5（0 到 100）讓重畫區域的邊緣融入圖片；其餘是 `steps` 20 與 `cfg` 7.0。每個分開的繪製區域會各自重畫，小於 10 像素的區域會被略過。沒有 `mask_detail_workflow` 的預設集就沒有遮罩細修。

## 多個模型

把你想用的每個預設集都列在 `local/deploy.yaml` 的 `enabled` 清單中，每個檔案加一列鎖定列。`scripts/fetch-models.sh` 只處理已啟用預設集所需的模型；傳入 `--all` 可處理每一個已鎖定的檔案。這包含已啟用預設集宣告的 LoRA，而 `doctor` 會檢查 `models/loras/` 下的 LoRA 檔案。

使用者層的檔案若與儲存庫的定義同名，會讓 api 在啟動時停止；儲存庫沒有定義任何東西，所以只有在你於 `local/` 內重複使用名稱時才會發生。

## 移除模型

從 `local/deploy.yaml` 的 `enabled` 中移除它的預設集（如果它是預設的那一個，也要移除 `default`），重新啟動 api，然後刪除 `models/checkpoints/` 中的檔案。ComfyUI 就不再列出它。只要鎖定列還留在 `local/models.lock.yaml` 中，`doctor` 就會一直回報該檔案缺失。

## 下載位址

有 `download_url`（https）的鎖定列可以由 `scripts/fetch-models.sh` 下載；沒有的列絕不會被下載，檔案要你自己放到位。對於需要登入的來源，請在該列加上 `download_auth: token`，並透過環境變數提供權杖，放在 `local/` 之外：

`scripts/fetch-models.sh` 會透過 curl 的標準輸入，把 `WAIFU_MODELS_DOWNLOAD_TOKEN` 送給每個宣告採用的列所在的下載主機。這一個環境變數由所有宣告採用的列共用，包含位於不同主機的列；各網站專用的權杖變數是日後的設計議題。請不要在 `bash -x` 下執行這個腳本：`set -x` 會追蹤組出 Authorization 標頭的 `printf` 那一行，並把權杖印出來。

## 鎖定 LoRA

把 LoRA 加成 `kind: lora` 的鎖定項目，並把它的檔案放在 `models/loras/` 下。對 LoRA 而言，`required_by` 指名可以使用它的工作流。每個 LoRA 版本都要用新的檔名，因為 ComfyUI 依路徑快取 LoRA。每個 LoRA 項目都需要授權與 http(s) 的 `source_url`。

用 `scripts/lock-add.sh` 加入本機持有的 LoRA。對於在應用程式之外訓練的 LoRA，`--source-url` 應該是一個能辨識來源的 HTTP(S) 模型卡或儲存庫頁面；它是出處，不一定是可下載的檔案網址。腳本會記錄鎖定項目，並印出該檔案應複製到的完整路徑。

例如，下面這個指令為使用者的 txt2img 與 img2img 工作流記錄一個自己訓練的 LoRA。預設集的 LoRA 需要在 `required_by` 列出該預設集的每個工作流，而且每個工作流合約都必須宣告 `lora_chain`。預設的 `min_vram` 來自第一個工作流所需的 checkpoint：

```sh
scripts/lock-add.sh ./trained/ink-style-v1.safetensors \
  --kind lora \
  --source-url https://example.org/ink-style/model-card \
  --license "My training data and model terms" \
  --required-by txt2img-my-model,img2img-my-model
```

腳本成功之後，把檔案放到印出的 `models/loras/` 路徑，並在你的預設集中宣告它：

```yaml
loras:
  - name: ink-style-v1.safetensors
    strength_model: 0.8
    strength_clip: 0.8
```

每個 LoRA 版本都要用新的檔名，因為 ComfyUI 依路徑快取。這個加入腳本會記錄鎖定項目，但不會複製檔案。LoRA 一放進 `models/loras/`，ComfyUI 就會列出，不必重新啟動。省略 `--download-url` 時，這個 LoRA 只存在本機，`scripts/fetch-models.sh` 絕不會下載它，所以不會用到下載權杖。

## 為「反推標籤」加入標籤模型

「反推標籤」會執行一個由你選擇並加入的 WD14 標籤模型，就像任何其他模型一樣。標籤模型是兩個檔案：它的 ONNX 模型與它的標籤 CSV，記錄成 `local/models.lock.yaml` 的兩列 `kind: tagger`，並放在 `models/taggers/`。README 的「Reverse tags (WD14 tagger)」一節（繁體中文版見 [README.zh-Hant.md](README.zh-Hant.md)）給出檔案格式、鎖定欄位與一列的範本。

## 如果有地方不能運作

- 編輯 `local/` 之後 api 無法啟動：請讀它的日誌（`docker compose logs api`）；訊息會指出檔案與欄位。
- 介面中沒有這個預設集：它不在 `enabled` 中，或是 api 沒有重新啟動。
- 預設集有列出來，但「系統」抽屜中顯示模型不存在：請檢查它的檔案是否在 `models/checkpoints/` 或 `models/loras/` 中；ComfyUI 不必重新啟動就會列出新檔案。
- `doctor` 說檔案缺失：它會在主機的 `models/checkpoints/` 與 `models/loras/` 中尋找。
- 工作立刻失敗，並出現找不到檔案的錯誤：工作流中的 `ckpt_name` 與 `models/checkpoints/` 中的檔名不完全相符，大小寫也要一樣。
