FROM python:3.15-slim@sha256:08a4c22c92b79ec821a7ad49768480039ee5b7accac3955228e75366e30abc8e

COPY --from=ghcr.io/astral-sh/uv:0.12.23@sha256:61d393e44e249f2e4b526b6c7ddcecce245946826e608e11c93ad4f5bba55b21 /uv /usr/local/bin/uv

WORKDIR /app
COPY pyproject.toml uv.lock ./
COPY apps/api/ apps/api/
COPY workflows/ workflows/
COPY presets/ /app/presets/
COPY models.lock.yaml /app/models.lock.yaml

RUN uv sync --frozen --no-dev --package waifu-api \
    && groupadd --gid 10001 app \
    && useradd --uid 10001 --gid app --create-home app \
    && mkdir -p /data \
    && chown -R app:app /app /data

ENV WAIFU_WORKFLOWS_DIR=/app/workflows
ENV WAIFU_PRESETS_DIR=/app/presets
ENV WAIFU_MODELS_LOCK=/app/models.lock.yaml

USER app

CMD ["uv", "run", "--no-sync", "uvicorn", "waifu_api.app:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000"]
