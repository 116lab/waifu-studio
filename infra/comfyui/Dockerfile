FROM python:3.12-slim@sha256:cb33f7f771ecec2ef1225cf39b159591a040391bd73e4c01f00fdfc4c47611d2

ARG COMFYUI_COMMIT=3f438ca69f3d0efc5f748de055daeea9ba26ee50
ARG COMFYUI_VERSION=v0.42.4

WORKDIR /opt/comfyui

RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/* \
    && git clone https://github.com/comfyanonymous/ComfyUI.git . \
    && git checkout --detach "$COMFYUI_COMMIT" \
    && test "$(git rev-parse HEAD)" = "$COMFYUI_COMMIT" \
    && test "$(git describe --tags --exact-match)" = "$COMFYUI_VERSION"

COPY constraints.txt /opt/constraints.txt
COPY custom_nodes.lock /opt/custom_nodes.lock
COPY custom_node_requirements.txt /opt/custom_node_requirements.txt
COPY install_custom_nodes.py /opt/install_custom_nodes.py
COPY custom_node_config /opt/custom_node_config

RUN pip install --no-cache-dir -c /opt/constraints.txt torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu130 \
    && pip install --no-cache-dir -c /opt/constraints.txt -r requirements.txt \
    && pip install --no-cache-dir -c /opt/constraints.txt pyyaml \
    && python /opt/install_custom_nodes.py /opt/custom_nodes.lock /opt/constraints.txt /opt/custom_node_requirements.txt /opt/custom_node_config

RUN groupadd --gid 10001 comfyui \
    && useradd --uid 10001 --gid comfyui --create-home comfyui \
    && mkdir -p /opt/comfyui/models /opt/comfyui/output /opt/comfyui/user/default/ComfyUI-Impact-Subpack \
    && chown -R comfyui:comfyui /opt/comfyui /home/comfyui

USER comfyui

# pip reaches no index, so a package a node tries to add on demand is refused; ultralytics
# checks no network, sends no usage events, looks for no update and installs no package; and
# the Hugging Face libraries read only their local cache, so Impact Pack's transformers
# classifier fetches no model from the hub.
ENV PIP_NO_INDEX=1 \
    YOLO_OFFLINE=1 \
    YOLO_AUTOINSTALL=0 \
    HF_HUB_OFFLINE=1 \
    TRANSFORMERS_OFFLINE=1 \
    YOLO_CONFIG_DIR=/home/comfyui/.config/Ultralytics

EXPOSE 8188

CMD ["python", "main.py", "--listen", "0.0.0.0", "--port", "8188", "--disable-assets"]
