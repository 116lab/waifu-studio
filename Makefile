.PHONY: check api-types images up down dev doctor smoke smoke-stub

export WAIFU_UID ?= $(shell id -u)
export WAIFU_GID ?= $(shell id -g)

check:
	uv run ruff check .
	uv run ruff format --check .
	uv run pytest
	npm --prefix apps/web ci --ignore-scripts --no-audit --no-fund
	npm --prefix apps/web run typecheck
	npm --prefix apps/web test
	plerosis check --run

api-types:
	uv run --project apps/api python -m waifu_api.openapi_export apps/web/src/api/openapi.json
	npm --prefix apps/web run gen:api

images:
	docker compose --profile models build

up:
	mkdir -p "$${WAIFU_LOCAL_DIR:-local}" "$${WAIFU_MODELS_DIR:-models}/checkpoints" "$${WAIFU_MODELS_DIR:-models}/loras" "$${WAIFU_MODELS_DIR:-models}/taggers" "$${WAIFU_MODELS_DIR:-models}/ultralytics/bbox" "$${WAIFU_MODELS_DIR:-models}/ultralytics/segm"
	docker compose --profile models build models-helper
	docker compose --profile models run --rm --no-deps models-helper /app/.venv/bin/python -m waifu_api.detector_whitelist /models/impact-subpack
	docker compose up -d --build

down:
	docker compose --profile models down

dev:
	@printf 'Start native ComfyUI: cd /path/to/ComfyUI && .venv/bin/python main.py --listen 127.0.0.1 --port 8188\n'
	@printf 'Run the web app in another terminal: npm --prefix apps/web run dev\n'
	COMFYUI_URL=http://127.0.0.1:8188 \
	WAIFU_ADMIN_ALLOWED_HOSTS=127.0.0.1:8000,localhost:8000,localhost:5173,127.0.0.1:5173 \
	uv run --project apps/api uvicorn waifu_api.app:create_app --factory --reload --host 127.0.0.1 --port 8000

doctor:
	scripts/doctor.sh

smoke:
	scripts/smoke-test.sh

smoke-stub:
	scripts/smoke-test.sh --stub
