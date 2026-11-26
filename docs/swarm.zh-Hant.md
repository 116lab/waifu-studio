# Swarm 部署

[English](swarm.md) · 繁體中文

Swarm 部署屬於實驗性質，不提供支援。

本文件描述目前的部署檔，以及執行它們所需的主機準備。這個堆疊尚未在真正的 Swarm 上部署過；以下步驟只由 `docker stack config` 與結構測試檢查過。本頁是[英文版](swarm.md)的繁體中文版，兩者不一致時以英文版為準。

## 準備節點

在 GPU 節點上安裝 Docker Engine 與 NVIDIA Container Toolkit。在 /etc/docker/daemon.json 中設定 Docker 預設使用 NVIDIA runtime，並把它的 GPU 宣告為 Swarm 的通用資源：

```json
{
  "default-runtime": "nvidia",
  "node-generic-resources": ["NVIDIA-GPU=1"]
}
```

修改 daemon 設定後要重新啟動 Docker，然後讓節點加入 Swarm。為有 GPU 的節點加上標籤：

```sh
docker node update --label-add waifu.gpu=true <node>
```

為本機磁碟要存放 api 資料庫的節點加上標籤：

```sh
docker node update --label-add waifu.data=true <node>
```

一個節點可以同時有這兩個標籤。api 使用 SQLite，而具名的 Docker volume 只存在它所在的節點上。

## 建置並傳送映像檔

登錄庫與授權的限制記錄在 `intent/swarm.md` 與 `intent/comfyui-build.md`。請為部署使用的登錄庫設定映像檔變數：

```sh
export WAIFU_IMAGE_PREFIX=registry.example.com/your-project
export WAIFU_TAG=example-tag
make images
```

這個 make 目標會建置並標記 ComfyUI、api 與 web 映像檔。傳送到登錄庫的指令：

```sh
docker push "$WAIFU_IMAGE_PREFIX/comfyui:$WAIFU_TAG"
docker push "$WAIFU_IMAGE_PREFIX/api:$WAIFU_TAG"
docker push "$WAIFU_IMAGE_PREFIX/web:$WAIFU_TAG"
```

ComfyUI 映像檔的授權限制記錄在 `intent/comfyui-build.md`。

## GPU 節點上的主機模型資料夾

Swarm 的 bind mount 需要一個在 GPU 節點上存在的主機絕對路徑。部署之前，請把 `WAIFU_MODELS_DIR` 設為該路徑，並在其中建立 `checkpoints/` 與 `loras/`。例如：

```sh
export WAIFU_MODELS_DIR=/srv/waifu/models
export WAIFU_UID="$(id -u)"
export WAIFU_GID="$(id -g)"
mkdir -p "$WAIFU_MODELS_DIR/checkpoints" "$WAIFU_MODELS_DIR/loras"
scripts/fetch-models.sh
```

ComfyUI 以唯讀方式讀取這個資料夾，模型輔助程式則以主機的 UID 與 GID 把下載的檔案寫進去。請把檔案放在堆疊的放置限制所指定的 GPU 節點上。

區域細修目前僅支援 Compose。api 在資料節點上執行，沒有掛載任何模型資料夾，所以在 Swarm 上，圖片分析工具會說模型資料夾無法使用，而每個區域細修工作都會以 `detector_unavailable` 被拒絕：api 在那裡無法檢查偵測模型檔案的 sha256，寧可拒絕，也不讓未經檢查的偵測模型（ComfyUI 會把它完整 unpickle）執行。

## 部署堆疊

部署與對外暴露的限制記錄在 `intent/swarm.md`。請在每個 Swarm 節點上設定登錄庫的存取權，然後部署：

```sh
docker stack deploy -c stack.yaml waifu
```

對於映像檔已經載入該節點的本機單節點測試，請加上 `--resolve-image never`：

```sh
docker stack deploy --resolve-image never -c stack.yaml waifu
```

這個堆疊使用加密的 overlay 網路。堆疊不發布任何連接埠；原因記錄在 `intent/swarm.md`。api 只有一個副本，更新時採先停止再啟動，所以更新 api 會造成短暫中斷。
