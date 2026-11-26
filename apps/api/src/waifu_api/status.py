from __future__ import annotations

from pydantic import BaseModel, ConfigDict, StrictBool, StrictInt, StrictStr

from waifu_api.backend import BackendStatus
from waifu_api.presets import PresetCatalog


class _StatusModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class DeviceStatus(_StatusModel):
    name: StrictStr
    vram_total: StrictInt
    vram_free: StrictInt


class QueueStatus(_StatusModel):
    running: StrictInt
    pending: StrictInt


class BackendStatusResponse(_StatusModel):
    reachable: StrictBool
    backend_version: StrictStr | None
    pytorch_version: StrictStr | None
    devices: list[DeviceStatus]
    queue: QueueStatus | None


class LoraStatus(_StatusModel):
    name: StrictStr
    present: StrictBool | None


class PresetStatus(_StatusModel):
    name: StrictStr
    model: StrictStr
    model_present: StrictBool | None
    loras: list[LoraStatus]


class DeploymentStatusResponse(_StatusModel):
    default: StrictStr | None
    presets: list[PresetStatus]


class StatusResponse(_StatusModel):
    backend: BackendStatusResponse
    deployment: DeploymentStatusResponse


def build_status_response(
    backend: BackendStatus,
    catalog: PresetCatalog,
) -> StatusResponse:
    checkpoint_files = backend.checkpoint_files if backend.reachable else None
    lora_files = backend.lora_files if backend.reachable else None
    queue = (
        QueueStatus(
            running=backend.queue_running,
            pending=backend.queue_pending,
        )
        if backend.queue_running is not None and backend.queue_pending is not None
        else None
    )
    return StatusResponse(
        backend=BackendStatusResponse(
            reachable=backend.reachable,
            backend_version=backend.backend_version,
            pytorch_version=backend.pytorch_version,
            devices=[
                DeviceStatus(
                    name=device.name,
                    vram_total=device.vram_total,
                    vram_free=device.vram_free,
                )
                for device in backend.devices
            ],
            queue=queue,
        ),
        deployment=DeploymentStatusResponse(
            default=catalog.default,
            presets=[
                PresetStatus(
                    name=name,
                    model=preset.model,
                    model_present=(
                        preset.model in checkpoint_files
                        if checkpoint_files is not None
                        else None
                    ),
                    loras=[
                        LoraStatus(
                            name=lora.name,
                            present=(
                                lora.name in lora_files
                                if lora_files is not None
                                else None
                            ),
                        )
                        for lora in preset.loras
                    ],
                )
                for name, preset in catalog.enabled.items()
            ],
        ),
    )
