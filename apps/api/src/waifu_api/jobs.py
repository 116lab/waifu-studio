from __future__ import annotations

import copy
import hashlib
import json
import logging
import math
from collections.abc import Callable, Collection, Sequence
from datetime import UTC, datetime
from io import BytesIO
from threading import RLock
from time import sleep
from typing import Any, Literal
from uuid import uuid4

from waifu_api.backend import (
    Backend,
    BackendRejected,
    BackendUnavailable,
    Outcome,
    QueueSnapshot,
)
from waifu_api.detail import (
    DETECTOR_INPUT,
    MASK_DETAIL_SETTINGS,
    MAX_DETAIL_STEPS,
    SOURCE_INPUT,
    STEP_INPUTS,
    DetectorFiles,
    DetectorUnavailable,
    batch_sizes,
    chain_detail_steps,
    combine_detail,
)
from waifu_api.images import ImageStore, png_size
from waifu_api.lora_chain import apply_lora_chain
from waifu_api.mask_image import ParsedMaskImage, decode_mask_image, parse_mask_image
from waifu_api.presets import PresetLora
from waifu_api.regions import apply_side_by_side
from waifu_api.source_image import (
    ParsedSourceImage,
    decode_source_image,
    parse_source_image,
)
from waifu_api.store import (
    CursorNotFound,
    DuplicateIdempotencyKey,
    ImageSize,
    JobFilter,
    JobRecord,
    JobStore,
)
from waifu_api.workflows import DETECTOR_NAME, Workflow


class UnknownJobCursor(Exception):
    """The page cursor is unknown to this principal."""


class ActiveJob(Exception):
    """An open job cannot be moved to the trash."""


class JobNotTrashed(Exception):
    """A guarded permanent delete requires a trashed job."""


class JobNotQueued(Exception):
    """A guarded cancel requires a job that is still queued."""


class UnknownWorkflow(Exception):
    def __init__(self, workflow: str) -> None:
        self.workflow = workflow
        super().__init__(f"unknown workflow: {workflow}")


class InvalidInputs(Exception):
    def __init__(self, errors: list[str]) -> None:
        self.errors = errors
        super().__init__("; ".join(errors))


class IdempotencyConflict(Exception):
    def __init__(self, key: str) -> None:
        self.key = key
        super().__init__(f"idempotency key {key!r} was used with a different request")


BatchAction = Literal["trash", "restore", "delete"]
BatchStatus = Literal[
    "ok", "job_not_found", "job_active", "job_not_trashed", "internal_error"
]


# Removal markers a sweep handles at most, so one tick never holds the disk for long.
STRAY_FILES_PER_SWEEP = 100


class JobService:
    # How many jobs an empty trash or a batch handles under one hold of the refresh lock.
    batch_chunk_size = 50

    def __init__(
        self,
        registry: dict[str, Workflow],
        store: JobStore,
        backend: Backend,
        images: ImageStore,
        *,
        history_poll_attempts: int = 11,
        history_poll_interval: float = 0.2,
        history_sleep: Callable[[float], None] = sleep,
        clock: Callable[[], datetime] | None = None,
        trash_retention_days: int = 30,
        detectors: Callable[[], Collection[str]] | None = None,
        detector_files: DetectorFiles | None = None,
    ) -> None:
        self.registry = registry
        # The detector names a request may use; none when unset.
        self.detectors = detectors
        # The check of each detail step's detector file; without one, detail is refused.
        self.detector_files = detector_files
        self.store = store
        self.backend = backend
        self.images = images
        self._refresh_lock = RLock()
        self.history_poll_attempts = history_poll_attempts
        self.history_poll_interval = history_poll_interval
        self.history_sleep = history_sleep
        self.clock = clock or (lambda: datetime.now(UTC))
        self.trash_retention_days = trash_retention_days

    def create(
        self,
        principal: str,
        workflow: str,
        inputs: dict[str, Any],
        idempotency_key: str | None = None,
        preset: str | None = None,
        source_data: str | None = None,
        source_reference: dict[str, Any] | None = None,
        mask_data: str | None = None,
        mask_reference: dict[str, Any] | None = None,
        loras: list[PresetLora] | None = None,
        settings: dict[str, Any] | None = None,
        regions: dict[str, Any] | None = None,
        detail: dict[str, Any] | None = None,
        mask_detail: bool = False,
        album_ids: Sequence[str] = (),
    ) -> tuple[JobRecord, bool]:
        """Create a job and submit its prompt.

        `album_ids` name albums that every image of the job is filed to when it succeeds, by the
        store at that transition; only the principal's own are kept, and an unknown, deleted or
        another principal's album is dropped, so a target never stops a job.

        `detail` runs detail steps in order: its `workflow` is the preset's detail workflow and
        its `steps` each step's own settings, as `STEP_INPUTS` names them. When the job runs
        another workflow, the steps detail its generated image within the same prompt and take
        every other input they share with it from this job's; when the job runs the detail
        workflow itself, on a source image, the steps take every other input from `inputs`.

        `mask_detail` runs `workflow` as a preset's mask detail workflow, which redraws the area
        of the source the mask covers: it needs that mask, takes no detail steps and makes one
        image, and records its crop factor, guide size and feather under `inputs.mask_detail`.
        """
        definition = self.registry.get(workflow)
        if definition is None:
            raise UnknownWorkflow(workflow)
        if mask_detail and detail is not None:
            raise InvalidInputs(
                ["mask detail takes its region from the mask, not detail"]
            )
        detail_definition = None
        on_image = False
        if detail is not None:
            on_image = detail["workflow"] == workflow
            detail_definition = (
                definition if on_image else self.registry.get(detail["workflow"])
            )
            if detail_definition is None:
                raise UnknownWorkflow(detail["workflow"])
            self._check_detail_steps(detail_definition, detail["steps"])
            if on_image and inputs.keys() & set(STEP_INPUTS):
                raise InvalidInputs(
                    ["a detail job takes its detail settings from its detail steps"]
                )
        if source_data is not None and source_reference is not None:
            raise InvalidInputs(["only one source image may be supplied"])
        if mask_data is not None and mask_reference is not None:
            raise InvalidInputs(["only one mask image may be supplied"])

        mask_present = mask_data is not None or mask_reference is not None
        source_present = source_data is not None or source_reference is not None
        if mask_present and not source_present:
            raise InvalidInputs(["mask requires a source image"])

        image_input_entry = next(
            (
                (name, contract_input)
                for name, contract_input in definition.contract.inputs.items()
                if contract_input.type == "image"
            ),
            None,
        )
        mask_input_entry = next(
            (
                (name, contract_input)
                for name, contract_input in definition.contract.inputs.items()
                if contract_input.type == "mask"
            ),
            None,
        )
        if mask_detail and mask_input_entry is None:
            raise InvalidInputs(["mask detail needs a workflow with a mask input"])
        if mask_present and mask_input_entry is None:
            raise InvalidInputs(["workflow does not accept a mask"])
        if mask_input_entry is not None and not mask_present:
            raise InvalidInputs(["mask is required for this workflow"])
        if (source_present) and image_input_entry is None:
            raise InvalidInputs(["workflow does not accept a source image"])
        if (
            detail is not None
            and not on_image
            and (image_input_entry is not None or mask_input_entry is not None)
        ):
            raise InvalidInputs(["detail is added to text-to-image workflows only"])
        # Each detail step's inputs, resolved in full; the first step's are a detail job's own.
        detail_steps: list[dict[str, Any]] = []
        if on_image:
            assert detail is not None
            detail_steps = self._resolve_detail_steps(
                definition,
                inputs,
                detail["steps"],
                source_present=source_present,
                mask_present=mask_present,
            )
            resolved_inputs = detail_steps[0]
        else:
            resolved_inputs = self._resolve_inputs(
                definition,
                inputs,
                source_present=source_present,
                mask_present=mask_present,
            )
            self._check_detectors(definition, resolved_inputs)
        if detail is not None and not on_image:
            assert detail_definition is not None
            detail_shared = {
                name: value
                for name, value in resolved_inputs.items()
                if name in detail_definition.contract.inputs and name not in STEP_INPUTS
            }
            detail_steps = self._resolve_detail_steps(
                detail_definition, detail_shared, detail["steps"], source_present=True
            )
            if loras and detail_definition.contract.lora_chain is None:
                raise InvalidInputs(
                    [f"workflow {detail['workflow']!r} does not support preset LoRAs"]
                )
        if loras and definition.contract.lora_chain is None:
            raise InvalidInputs(
                [f"workflow {workflow!r} does not support preset LoRAs"]
            )
        prompt_input = definition.contract.inputs.get("prompt")
        if regions is not None:
            if image_input_entry is not None or mask_input_entry is not None:
                raise InvalidInputs(
                    ["regions are supported for text-to-image workflows only"]
                )
            if prompt_input is None:
                raise InvalidInputs(["regions need a workflow with a prompt input"])
        source_image = (
            decode_source_image(source_data) if source_data is not None else None
        )
        stored_source: dict[str, Any] | None = None
        mask_image: ParsedMaskImage | None = None
        if mask_present:
            if source_reference is not None:
                source_image, stored_source = self._resolve_source_reference(
                    principal, source_reference
                )
            assert source_image is not None
            if mask_data is not None:
                mask_image = decode_mask_image(mask_data, source_image.data)
            else:
                assert mask_reference is not None
                mask_image = self._resolve_mask_reference(
                    principal, mask_reference, source_image.data
                )
        album_ids = tuple(dict.fromkeys(album_ids))
        request_hash = self._request_hash(
            workflow,
            inputs,
            preset,
            album_ids=album_ids,
            settings=settings,
            source_sha256=source_image.sha256 if source_image is not None else None,
            source_reference=source_reference,
            mask_sha256=mask_image.sha256 if mask_image is not None else None,
            regions=regions,
            detail=detail,
        )

        if idempotency_key is not None:
            existing = self.store.find_by_idempotency_key(principal, idempotency_key)
            if existing is not None:
                if existing.request_hash == request_hash:
                    return existing, False
                raise IdempotencyConflict(idempotency_key)

        # After a replay has had its job back; the hash above was of the ids as requested.
        album_ids = self._own_albums(principal, album_ids)

        # Every detector the prompt will name, checked after a replay has had its job back and
        # before anything is recorded or sent: each detail step's, and any detector input of
        # the job's own workflow, whatever path reaches it.
        detector_files = [
            (step[DETECTOR_INPUT], index)
            for index, step in enumerate(detail_steps, start=1)
        ]
        if not on_image:
            detector_files += [
                (name, None)
                for name in self._detector_names(definition, resolved_inputs)
            ]
        for name, step in detector_files:
            self._verify_detector_file(name, step)

        # A reference resolved with its mask above keeps the record that names its origin.
        if source_reference is not None and stored_source is None:
            source_image, stored_source = self._resolve_source_reference(
                principal, source_reference
            )
        elif source_image is not None and stored_source is None:
            stored_source = {
                "kind": "upload",
                "sha256": source_image.sha256,
                "size": len(source_image.data),
                "media_type": source_image.media_type,
            }

        prompt = copy.deepcopy(definition.api)
        for name, value in resolved_inputs.items():
            item = definition.contract.inputs[name]
            prompt[item.node]["inputs"][item.field] = value
        if loras:
            assert definition.contract.lora_chain is not None
            prompt = apply_lora_chain(
                prompt,
                definition.contract.lora_chain,
                [lora.as_spec() for lora in loras],
            )
        if regions is not None:
            assert prompt_input is not None
            try:
                prompt = apply_side_by_side(prompt, prompt_input.node, regions["parts"])
            except ValueError as exc:
                raise InvalidInputs([f"regions: {exc}"]) from exc
        if on_image:
            try:
                prompt = chain_detail_steps(definition, prompt, detail_steps)
            except ValueError as exc:
                raise InvalidInputs([f"detail: {exc}"]) from exc
        elif mask_detail:
            batches = batch_sizes(prompt)
            if batches:
                raise InvalidInputs(
                    [
                        (
                            "mask detail redraws one image at a time; this request makes a "
                            f"batch of {batches[0]}"
                        )
                    ]
                )
        elif detail is not None:
            assert detail_definition is not None
            batches = batch_sizes(prompt)
            if batches:
                raise InvalidInputs(
                    [
                        (
                            "detail redraws one generated image at a time; this generation "
                            f"makes a batch of {batches[0]}"
                        )
                    ]
                )
            detail_prompt = copy.deepcopy(detail_definition.api)
            for name, value in detail_steps[0].items():
                item = detail_definition.contract.inputs[name]
                detail_prompt[item.node]["inputs"][item.field] = value
            # The detail stage reads the ends of the generation's LoRA chain rather than loading
            # the same LoRAs again: both chains apply the same specs to the same checkpoint.
            chain_ends: dict[str, list[Any]] = {}
            if loras:
                chain = definition.contract.lora_chain
                assert chain is not None
                model_target, clip_target = (
                    chain.model_targets[0],
                    chain.clip_targets[0],
                )
                chain_ends = {
                    "model": prompt[model_target.node]["inputs"][model_target.field],
                    "clip": prompt[clip_target.node]["inputs"][clip_target.field],
                }
            try:
                detail_prompt = chain_detail_steps(
                    detail_definition, detail_prompt, detail_steps
                )
                prompt = combine_detail(
                    prompt,
                    detail_prompt,
                    detail_definition.contract.inputs[SOURCE_INPUT].node,
                    **chain_ends,
                )
            except (KeyError, ValueError) as exc:
                raise InvalidInputs([f"detail: {exc}"]) from exc

        stored_inputs = {
            name: value
            for name, value in resolved_inputs.items()
            if not (on_image and name in STEP_INPUTS)
            and not (mask_detail and name in MASK_DETAIL_SETTINGS)
        }
        if mask_detail:
            stored_inputs["mask_detail"] = {
                "workflow": workflow,
                **{
                    name: resolved_inputs[name]
                    for name in MASK_DETAIL_SETTINGS
                    if name in resolved_inputs
                },
            }
        if stored_source is not None:
            assert image_input_entry is not None
            image_input_name, _ = image_input_entry
            stored_inputs[image_input_name] = stored_source
        if mask_image is not None:
            assert mask_input_entry is not None
            mask_input_name, _ = mask_input_entry
            stored_inputs[mask_input_name] = {
                "sha256": mask_image.sha256,
                "width": mask_image.width,
                "height": mask_image.height,
                "coverage": mask_image.coverage,
            }
        if detail is not None:
            stored_inputs["detail"] = {
                "workflow": detail["workflow"],
                "steps": [
                    {name: step[name] for name in STEP_INPUTS if name in step}
                    for step in detail_steps
                ],
            }
        if regions is not None:
            stored_inputs["regions"] = {
                "layout": regions["layout"],
                "parts": list(regions["parts"]),
            }
        if loras:
            stored_inputs["loras"] = [
                {
                    "name": lora.name,
                    "sha256": lora.sha256,
                    "strength_model": lora.strength_model,
                    "strength_clip": lora.strength_clip,
                }
                for lora in loras
            ]

        now = datetime.now(UTC).isoformat()
        record = JobRecord(
            id=uuid4().hex,
            principal=principal,
            workflow=workflow,
            contract_version=definition.contract.version,
            inputs=stored_inputs,
            idempotency_key=idempotency_key,
            request_hash=request_hash,
            backend_ref=None,
            preset=preset,
            settings=settings,
            state="queued",
            outputs=None,
            error=None,
            created_at=now,
            updated_at=now,
            album_ids=album_ids,
        )
        try:
            self.store.create(record)
        except DuplicateIdempotencyKey:
            if idempotency_key is None:
                raise
            existing = self.store.find_by_idempotency_key(principal, idempotency_key)
            if existing is None:
                raise
            if existing.request_hash == request_hash:
                return existing, False
            raise IdempotencyConflict(idempotency_key)

        try:
            if source_image is not None:
                assert image_input_entry is not None
                _, image_input = image_input_entry
                with self._refresh_lock:
                    if self.store.get(record.id) is None:
                        return record, True
                    self.images.put_source(
                        record.id,
                        source_image.sha256,
                        source_image.extension,
                        source_image.data,
                    )
                image_name = f"{source_image.sha256}.{source_image.extension}"
                uploaded_name = self.backend.upload_image(image_name, source_image.data)
                prompt[image_input.node]["inputs"][image_input.field] = uploaded_name
            if mask_image is not None:
                assert mask_input_entry is not None
                _, mask_input = mask_input_entry
                with self._refresh_lock:
                    if self.store.get(record.id) is None:
                        return record, True
                    self.images.put_mask(record.id, mask_image.sha256, mask_image.data)
                mask_name = f"{mask_image.sha256}.png"
                uploaded_mask = self.backend.upload_image(mask_name, mask_image.data)
                prompt[mask_input.node]["inputs"][mask_input.field] = uploaded_mask
            backend_ref = self.backend.submit(prompt)
        except BackendRejected as exc:
            record = (
                self.store.update(record.id, state="failed", error=str(exc)) or record
            )
        except BackendUnavailable as exc:
            record = (
                self.store.update(
                    record.id,
                    state="failed",
                    error=f"backend unavailable: {exc}",
                )
                or record
            )
        except Exception:
            logging.getLogger(__name__).warning("Job creation failed", exc_info=True)
            record = (
                self.store.update(
                    record.id,
                    state="failed",
                    error="job creation failed; see the api log",
                )
                or record
            )
        else:
            with self._refresh_lock:
                updated = self.store.update(record.id, backend_ref=backend_ref)
                if updated is None:
                    self._cancel_and_clean_history(backend_ref)
                else:
                    record = updated
        return record, True

    def refresh(self, record: JobRecord) -> JobRecord:
        if record.state not in {"queued", "running"} or record.backend_ref is None:
            return record

        try:
            queue = self.backend.queue_snapshot()
        except BackendUnavailable:
            return record

        return self._refresh_from_snapshot(record, queue)

    def reconcile(self, *, mark_unsubmitted_lost: bool = True) -> None:
        records = self.store.open_jobs()
        if not records:
            return

        records_with_refs = []
        for record in records:
            if record.state not in {"queued", "running"}:
                continue
            if record.backend_ref is None:
                if mark_unsubmitted_lost:
                    self.store.update(record.id, state="lost")
                continue
            records_with_refs.append(record)

        if not records_with_refs:
            return
        try:
            queue = self.backend.queue_snapshot()
        except BackendUnavailable:
            return

        for record in records_with_refs:
            self._refresh_from_snapshot(record, queue)

    def _refresh_from_snapshot(
        self, record: JobRecord, queue: QueueSnapshot
    ) -> JobRecord:
        with self._refresh_lock:
            current = self.store.get(record.id)
            if current is None:
                return record
            return self._refresh_open_record(current, queue)

    def _refresh_open_record(
        self, record: JobRecord, queue: QueueSnapshot
    ) -> JobRecord:
        if record.state not in {"queued", "running"} or record.backend_ref is None:
            return record
        if record.backend_ref in queue.running:
            if record.state == "queued":
                return self.store.update(record.id, state="running") or record
            return record
        if record.backend_ref in queue.pending:
            # Waiting in ComfyUI's queue keeps a job queued. A running job is never moved back:
            # ComfyUI does not requeue a prompt, so only a snapshot read before a newer one,
            # whose refresh already took the lock, can still list it as pending.
            return record

        try:
            outcome = self.backend.outcome(record.backend_ref)
        except BackendUnavailable:
            return record
        return self._settle(record, outcome)

    def _settle(
        self, record: JobRecord, outcome: Outcome | None, *, strict: bool = False
    ) -> JobRecord:
        """Records the outcome of a prompt that has left ComfyUI's queue, or `lost` without one.

        An image that cannot be fetched leaves the record as it was, to be tried on a later
        refresh; with `strict` the BackendUnavailable is raised to the caller instead.
        """
        if outcome is None:
            return self._finish(record, state="lost")
        if outcome.status == "succeeded":
            image_sizes: list[ImageSize] = []
            try:
                for index, image in enumerate(outcome.images):
                    data = self.backend.fetch_image(image)
                    self.images.put(record.id, index, data)
                    size = png_size(BytesIO(data))
                    if size is not None:
                        image_sizes.append(ImageSize(index, *size))
            except BackendUnavailable:
                if strict:
                    raise
                return record
            return self._finish(
                record,
                state="succeeded",
                outputs=outcome.outputs,
                error=outcome.error,
                image_count=len(outcome.images),
                image_sizes=tuple(image_sizes),
            )
        return self._finish(
            record,
            state="failed",
            outputs=outcome.outputs,
            error=outcome.error,
            image_count=0,
        )

    def _finish(self, record: JobRecord, **fields: Any) -> JobRecord:
        updated = self.store.update(record.id, **fields)
        if updated is None:
            return self.store.get(record.id) or record
        if record.backend_ref is not None:
            self._delete_history(record.backend_ref)
        return updated

    def _delete_history(self, ref: str) -> None:
        try:
            self.backend.delete_history(ref)
        except Exception:
            logging.getLogger(__name__).warning(
                "Failed to delete backend history for %s", ref, exc_info=True
            )

    def get(self, principal: str, id: str) -> JobRecord | None:
        record = self.store.get(id)
        if record is None or record.principal != principal:
            return None
        return self.refresh(record)

    def trash(self, principal: str, id: str) -> JobRecord | None:
        with self._refresh_lock:
            record = self.store.get(id)
            if record is None or record.principal != principal:
                return None
            record = self.refresh(record)
            if record.state in {"queued", "running"}:
                raise ActiveJob
            if record.trashed_at is not None:
                return record
            return self.store.update(
                id,
                trashed_at=self.clock().astimezone(UTC).isoformat(),
                idempotency_key=None,
            )

    def restore(self, principal: str, id: str) -> JobRecord | None:
        with self._refresh_lock:
            record = self.store.get(id)
            if record is None or record.principal != principal:
                return None
            if record.trashed_at is None:
                return record
            return self.store.update(id, trashed_at=None)

    def delete(
        self,
        principal: str,
        id: str,
        *,
        only_if_trashed: bool = False,
        only_if_queued: bool = False,
    ) -> bool:
        deleted = self._delete_record(
            principal,
            id,
            only_if_trashed=only_if_trashed,
            only_if_queued=only_if_queued,
        )
        if deleted:
            self._remove_files(id)
        return deleted

    def _delete_record(
        self,
        principal: str,
        id: str,
        *,
        only_if_trashed: bool = False,
        only_if_queued: bool = False,
    ) -> bool:
        """The checks and record delete of `delete`, under the refresh lock; the caller removes
        the files once it has let the lock go."""
        with self._refresh_lock:
            if only_if_queued:
                stored = self.store.get(id)
                if stored is None or stored.principal != principal:
                    return False
                if only_if_trashed and stored.trashed_at is None:
                    raise JobNotTrashed
                return self._delete_if_queued(stored)
            record = self.get(principal, id)
            if record is None:
                return False
            if only_if_trashed and record.trashed_at is None:
                raise JobNotTrashed
            if record.state in {"queued", "running"} and record.backend_ref is not None:
                self._cancel_and_clean_history(record.backend_ref)
            return self._purge_record(record)

    def _delete_if_queued(self, record: JobRecord) -> bool:
        """Deletes a job only while its prompt waits in ComfyUI's pending queue.

        Called under the refresh lock. ComfyUI's scheduler does not wait for that lock, so the
        queue is read first, the prompt is taken out of the pending queue, which ComfyUI does
        only while it is still pending and never by interrupting, and the queue is read again to
        learn which happened. The job is purged only when its prompt was pending before and is in
        neither queue nor the history afterwards. A failed read or dequeue raises
        BackendUnavailable without purging; once the dequeue has gone through, the prompt may
        already be out of ComfyUI's queue. Only the history cleanup is best effort.
        """
        if record.state != "queued":
            raise JobNotQueued
        ref = record.backend_ref
        if ref is None:
            # Not submitted yet: create cancels the prompt it submits once it finds the record
            # gone, which belongs to this job.
            return self._purge_record(record)
        before = self.backend.queue_snapshot()
        if ref in before.running:
            self.store.update(record.id, state="running")
            raise JobNotQueued
        if ref not in before.pending:
            # It left the queue before this delete: finished, or lost to a ComfyUI restart.
            self._settle(record, self.backend.outcome(ref), strict=True)
            raise JobNotQueued
        self.backend.dequeue(ref)
        after = self.backend.queue_snapshot()
        if ref in after.running:
            self.store.update(record.id, state="running")
            raise JobNotQueued
        if ref in after.pending:
            raise BackendUnavailable(
                "the backend kept a prompt it was asked to dequeue"
            )
        outcome = self.backend.outcome(ref)
        if outcome is not None:
            self._settle(record, outcome, strict=True)
            raise JobNotQueued
        self._delete_history(ref)
        return self._purge_record(record)

    def empty_trash(
        self, principal: str, limit: int | None = None
    ) -> tuple[list[str], list[str]]:
        """Permanently deletes the principal's jobs that are trashed now, the most recently
        trashed first and at most `limit` of them; answers the ids deleted and the ids whose
        deletion failed.

        The jobs are read once, then deleted a chunk at a time, each chunk under the refresh lock
        and the lock released between chunks, so generation refresh and other requests wait for
        one chunk at most. Each job is read again under the lock and deleted only while it is still
        trashed, as `delete` with `only_if_trashed` does, so one restored meanwhile stays. A job
        whose record cannot be deleted keeps its record and files to be tried again, and the others
        go on. The files of a chunk's deleted jobs are removed once its lock is let go; a job whose
        files cannot be removed still counts as deleted, as for a single delete.
        """
        ids = self.store.trashed_ids(principal)[:limit]
        deleted: list[str] = []
        failed: list[str] = []
        for start in range(0, len(ids), self.batch_chunk_size):
            chunk_deleted: list[str] = []
            with self._refresh_lock:
                for id in ids[start : start + self.batch_chunk_size]:
                    current = self.store.get(id)
                    if (
                        current is None
                        or current.principal != principal
                        or current.trashed_at is None
                    ):
                        continue
                    try:
                        purged = self._purge_record(current)
                    except Exception:
                        logging.getLogger(__name__).warning(
                            "Failed to delete trashed job %s", id, exc_info=True
                        )
                        failed.append(id)
                        continue
                    if purged:
                        chunk_deleted.append(id)
            for id in chunk_deleted:
                self._remove_files(id)
            deleted.extend(chunk_deleted)
        return deleted, failed

    def batch(
        self, principal: str, action: BatchAction, ids: Sequence[str]
    ) -> list[tuple[str, BatchStatus, JobRecord | None]]:
        """Applies one action to each id by the rules of its single route, in order.

        Each id answers `ok` with the job (none for `delete`), or the code its single route would
        answer: `job_not_found`, `job_active` for a queued or running job moved to the trash, or
        `job_not_trashed` for a permanent delete of a live job, which is always guarded as
        `only_if_trashed` is; an unexpected failure for one id, as when its record cannot be
        deleted, answers `internal_error` for that id and the others go on. The ids are taken a
        chunk at a time under the refresh lock, as `empty_trash` takes them, and the files of the
        chunk's deleted jobs are removed once the lock is let go; a job whose files cannot be
        removed still answers `ok`, as a single delete does.
        """
        results: list[tuple[str, BatchStatus, JobRecord | None]] = []
        for start in range(0, len(ids), self.batch_chunk_size):
            with self._refresh_lock:
                chunk = [
                    self._batch_one(principal, action, id)
                    for id in ids[start : start + self.batch_chunk_size]
                ]
            if action == "delete":
                for id, status, _ in chunk:
                    if status == "ok":
                        self._remove_files(id)
            results.extend(chunk)
        return results

    def _batch_one(
        self, principal: str, action: BatchAction, id: str
    ) -> tuple[str, BatchStatus, JobRecord | None]:
        try:
            if action == "delete":
                deleted = self._delete_record(principal, id, only_if_trashed=True)
                return (id, "ok", None) if deleted else (id, "job_not_found", None)
            record = (
                self.trash(principal, id)
                if action == "trash"
                else self.restore(principal, id)
            )
        except ActiveJob:
            return id, "job_active", None
        except JobNotTrashed:
            return id, "job_not_trashed", None
        except Exception:
            logging.getLogger(__name__).warning(
                "Batch %s failed for job %s", action, id, exc_info=True
            )
            return id, "internal_error", None
        if record is None:
            return id, "job_not_found", None
        return id, "ok", record

    def purge_expired(self, cutoff: datetime, *, limit: int = 50) -> int:
        cutoff = cutoff.astimezone(UTC)
        candidates = self.store.expired_trash(cutoff.isoformat(), limit=limit)
        purged = 0
        for candidate in candidates:
            with self._refresh_lock:
                current = self.store.get(candidate.id)
                if current is None or current.trashed_at is None:
                    continue
                trashed_at = datetime.fromisoformat(current.trashed_at)
                if trashed_at.tzinfo is None:
                    trashed_at = trashed_at.replace(tzinfo=UTC)
                if trashed_at >= cutoff:
                    continue
                removed = self._purge_record(current)
            if removed:
                self._remove_files(current.id)
                purged += 1
        return purged

    def _purge_record(self, record: JobRecord) -> bool:
        """Marks the job for removal, then deletes the record, with its album items, favorites,
        cover and image sizes in one transaction. Called under the refresh lock; the caller removes
        the files with `_remove_files` once it has let the lock go.

        The marker is on disk before the record goes, so files that outlive the record, through a
        failed removal or a crash, are named for `sweep_stray_files`. A failed record delete raises
        with the record and every file kept, so nothing is lost and a retry starts over; its marker
        is cleared, or, if that fails too, dropped by the sweep, which finds the record.
        """
        self.images.mark_removal(record.id)
        try:
            return self.store.delete(record.id)
        except Exception:
            try:
                self.images.clear_removal(record.id)
            except Exception:
                logging.getLogger(__name__).warning(
                    "Could not clear the removal marker of job %s",
                    record.id,
                    exc_info=True,
                )
            raise

    def _remove_files(self, id: str) -> None:
        """Removes a deleted job's files, outside the refresh lock so a long removal holds up no
        generation refresh. No request reaches them meanwhile: every reader and writer checks the
        record first, under the lock for the writers. Once the record is gone the job is deleted
        for the user, so a failure is logged and leaves the files and their removal marker for
        `sweep_stray_files` rather than a record without its images; once the files are gone, the
        marker goes too.
        """
        try:
            self.images.delete(id)
        except Exception:
            logging.getLogger(__name__).warning(
                "Deleted job %s but could not remove its files", id, exc_info=True
            )
            return
        self.images.clear_removal(id)

    def sweep_stray_files(self, *, limit: int = STRAY_FILES_PER_SWEEP) -> int:
        """Finishes the removals that deletes marked and did not complete, at most `limit` markers
        a sweep; answers how many job directories it removed.

        Only a job a delete marked is ever looked at; the sweep never scans for directories, so an
        image root beside an empty or another database loses nothing. A marked job with no record
        loses its directory, then its marker. A marked job whose record exists, as when its record
        delete failed or a crash came before it, keeps its files and loses only the marker; the
        check and the drop run under the refresh lock, which every delete holds from marking to
        commit. A removal that fails is logged and keeps its marker for a later sweep.
        """
        marked = self.images.removal_marks(limit)
        if not marked:
            return 0
        with self._refresh_lock:
            existing = self.store.existing_ids(marked)
            for id in marked:
                if id in existing:
                    self.images.clear_removal(id)
        removed = 0
        for id in marked:
            if id in existing:
                continue
            try:
                self.images.delete(id)
            except Exception:
                logging.getLogger(__name__).warning(
                    "Could not remove the files of deleted job %s", id, exc_info=True
                )
                continue
            self.images.clear_removal(id)
            logging.getLogger(__name__).warning(
                "Removed the files of deleted job %s, which a delete left behind", id
            )
            removed += 1
        return removed

    def _cancel_and_clean_history(self, ref: str) -> None:
        cancelled = self.backend.cancel(ref)
        # A dequeued prompt disappears immediately; an interrupted prompt remains open
        # until its history exists. Use the backend's current status to tell them apart.
        if cancelled:
            for attempt in range(self.history_poll_attempts):
                if self.backend.job_status(ref) not in {"pending", "in_progress"}:
                    break
                if attempt + 1 < self.history_poll_attempts:
                    self.history_sleep(self.history_poll_interval)
            else:
                logging.getLogger(__name__).warning(
                    "Cancelled backend job still pending or in_progress after polling bound: %s",
                    ref,
                )
        self._delete_history(ref)

    def list(
        self,
        principal: str,
        limit: int = 100,
        before: str | None = None,
        *,
        trashed: bool = False,
        filters: JobFilter | None = None,
        unfiled: bool = False,
        active: bool = False,
    ) -> list[JobRecord]:
        try:
            records = self.store.list(
                principal,
                limit=limit,
                before=before,
                trashed=trashed,
                filters=filters,
                unfiled=unfiled,
                active=active,
            )
        except CursorNotFound as error:
            raise UnknownJobCursor(before) from error
        records_to_refresh = [
            record
            for record in records
            if record.state in {"queued", "running"} and record.backend_ref is not None
        ]
        if not records_to_refresh:
            return records

        try:
            queue = self.backend.queue_snapshot()
        except BackendUnavailable:
            return records
        return [self._refresh_from_snapshot(record, queue) for record in records]

    @classmethod
    def _resolve_inputs(
        cls,
        workflow: Workflow,
        inputs: dict[str, Any],
        *,
        source_present: bool = False,
        mask_present: bool = False,
    ) -> dict[str, Any]:
        errors: list[str] = []
        if not isinstance(inputs, dict):
            raise InvalidInputs(["inputs must be an object"])

        unknown = sorted(inputs.keys() - workflow.contract.inputs.keys())
        errors.extend(f"unknown input: {name}" for name in unknown)

        resolved: dict[str, Any] = {}
        for name, definition in workflow.contract.inputs.items():
            if definition.type == "image":
                if name in inputs:
                    errors.append(f"{name} image comes from source")
                elif not source_present:
                    errors.append("workflow requires a source image")
                continue
            if definition.type == "mask":
                if name in inputs:
                    errors.append(f"{name} mask comes from mask")
                elif not mask_present:
                    errors.append("mask is required for this workflow")
                continue
            value = inputs.get(name, definition.default)
            if definition.type == "detector":
                if not isinstance(value, str) or DETECTOR_NAME.fullmatch(value) is None:
                    errors.append(f"{name} must name a detector, as bbox/<file>.pt")
                else:
                    resolved[name] = value
                continue
            if not cls._matches_type(value, definition.type):
                errors.append(f"{name} must be {definition.type}")
                continue
            if definition.min is not None and value < definition.min:
                errors.append(f"{name} must be at least {definition.min}")
                continue
            if definition.max is not None and value > definition.max:
                errors.append(f"{name} must be at most {definition.max}")
                continue
            resolved[name] = value

        if errors:
            raise InvalidInputs(errors)
        return resolved

    @staticmethod
    def _check_detail_steps(workflow: Workflow, steps: list[dict[str, Any]]) -> None:
        """Refuse detail steps that a detail workflow cannot run: none, too many, or a step
        that sets anything but a step setting."""
        inputs = workflow.contract.inputs
        if inputs.get(DETECTOR_INPUT) is None or inputs.get(SOURCE_INPUT) is None:
            raise InvalidInputs(
                ["detail needs a workflow with a source and a detector"]
            )
        if not 1 <= len(steps) <= MAX_DETAIL_STEPS:
            raise InvalidInputs(
                [f"detail takes from 1 to {MAX_DETAIL_STEPS} steps, not {len(steps)}"]
            )
        errors = [
            f"detail step {index}: {name} is not a detail step setting"
            for index, step in enumerate(steps, start=1)
            for name in sorted(step.keys() - set(STEP_INPUTS))
        ]
        if errors:
            raise InvalidInputs(errors)

    def _resolve_detail_steps(
        self,
        workflow: Workflow,
        shared: dict[str, Any],
        steps: list[dict[str, Any]],
        *,
        source_present: bool = False,
        mask_present: bool = False,
    ) -> list[dict[str, Any]]:
        """Each detail step's inputs: the shared ones with the step's own settings over them,
        resolved and checked as one job's inputs are. A problem every step has is given once; a
        problem of some steps only names each of them."""
        resolved_steps: list[dict[str, Any]] = []
        step_errors: list[list[str]] = []
        for step in steps:
            try:
                resolved = self._resolve_inputs(
                    workflow,
                    {**shared, **step},
                    source_present=source_present,
                    mask_present=mask_present,
                )
                self._check_detectors(workflow, resolved)
            except InvalidInputs as exc:
                step_errors.append(exc.errors)
                continue
            step_errors.append([])
            resolved_steps.append(resolved)
        common = [
            error
            for error in step_errors[0]
            if all(error in errors for errors in step_errors[1:])
        ]
        errors = common + [
            f"detail step {index}: {error}"
            for index, errors in enumerate(step_errors, start=1)
            for error in errors
            if error not in common
        ]
        if errors:
            raise InvalidInputs(errors)
        return resolved_steps

    def _verify_detector_file(self, name: str, step: int | None) -> None:
        """Refuse a detector whose file is missing or is not the file its lock row pins, naming
        its detail step when it has one; with no check configured, refuse rather than skip it."""
        if self.detector_files is None:
            raise DetectorUnavailable(
                name,
                "cannot be checked: no models folder is configured for the api",
                step,
            )
        self.detector_files.verify(name, step)

    @staticmethod
    def _detector_names(workflow: Workflow, resolved: dict[str, Any]) -> list[str]:
        """The detector each detector-typed input of `workflow` names in `resolved`."""
        return [
            resolved[name]
            for name, item in workflow.contract.inputs.items()
            if item.type == "detector" and name in resolved
        ]

    def _check_detectors(self, workflow: Workflow, resolved: dict[str, Any]) -> None:
        """Refuse a detector name that is not a `detector` row of the merged lock with a sha256;
        `_verify_detector_file` then checks the file itself."""
        names = self._detector_names(workflow, resolved)
        if not names:
            return
        registered = set(self.detectors()) if self.detectors is not None else set()
        unknown = [name for name in names if name not in registered]
        if unknown:
            raise InvalidInputs(
                [f"detector {name!r} is not a registered detector" for name in unknown]
            )

    @staticmethod
    def _matches_type(value: Any, expected: str) -> bool:
        if expected == "integer":
            return type(value) is int
        if expected == "number":
            # NaN and the infinities are JSON numbers to Python but not to ComfyUI's sampler, which
            # then fails the job. An int is always finite; math.isfinite would overflow converting a
            # very large one to a float.
            return type(value) is int or (type(value) is float and math.isfinite(value))
        if expected == "string":
            return isinstance(value, str)
        if expected == "boolean":
            return isinstance(value, bool)
        return False

    def _resolve_source_reference(
        self, principal: str, reference: dict[str, Any]
    ) -> tuple[ParsedSourceImage, dict[str, Any]]:
        kind = reference.get("kind")
        origin_id = reference.get("job_id")
        origin = self.store.get(origin_id) if isinstance(origin_id, str) else None
        if origin is None or origin.principal != principal:
            raise InvalidInputs(["source image not found"])

        metadata: dict[str, Any] = {"kind": kind, "job_id": origin_id}
        if kind == "image":
            index = reference.get("index")
            if index < 0 or index >= origin.image_count:
                raise InvalidInputs(["source image not found"])
            data = self.images.get(origin_id, index)
            metadata["index"] = index
        elif kind == "source":
            definition = self.registry.get(origin.workflow)
            image_input_name = (
                next(
                    (
                        name
                        for name, item in definition.contract.inputs.items()
                        if item.type == "image"
                    ),
                    None,
                )
                if definition is not None
                else None
            )
            source = origin.inputs.get(image_input_name) if image_input_name else None
            if not isinstance(source, dict):
                raise InvalidInputs(["source image not found"])
            sha256 = source.get("sha256")
            media_type = source.get("media_type")
            extension = {
                "image/png": "png",
                "image/jpeg": "jpg",
                "image/webp": "webp",
            }.get(media_type)
            if extension is None:
                raise InvalidInputs(["source image not found"])
            data = self.images.get_source(origin_id, sha256, extension)
        else:
            raise InvalidInputs(["source image not found"])

        if data is None:
            raise InvalidInputs(["source image not found"])
        parsed = parse_source_image(data)
        metadata.update(
            {
                "sha256": parsed.sha256,
                "size": len(parsed.data),
                "media_type": parsed.media_type,
            }
        )
        return parsed, metadata

    def _resolve_mask_reference(
        self, principal: str, reference: dict[str, Any], source_data: bytes
    ) -> ParsedMaskImage:
        origin_id = reference.get("job_id")
        origin = self.store.get(origin_id) if isinstance(origin_id, str) else None
        if origin is None or origin.principal != principal:
            raise InvalidInputs(["mask not found"])
        definition = self.registry.get(origin.workflow)
        mask_input_name = (
            next(
                (
                    name
                    for name, item in definition.contract.inputs.items()
                    if item.type == "mask"
                ),
                None,
            )
            if definition is not None
            else None
        )
        mask_record = origin.inputs.get(mask_input_name) if mask_input_name else None
        if not isinstance(mask_record, dict):
            raise InvalidInputs(["mask not found"])
        mask_sha256 = mask_record.get("sha256")
        data = self.images.get_mask(origin_id, mask_sha256)
        if data is None:
            raise InvalidInputs(["mask not found"])
        try:
            return parse_mask_image(data, source_data)
        except ValueError as exc:
            raise InvalidInputs([str(exc)]) from exc

    def _own_albums(self, principal: str, album_ids: Sequence[str]) -> tuple[str, ...]:
        """The ids among `album_ids` that are albums of `principal`, in order."""
        if not album_ids:
            return ()
        with self.store.albums.connection() as db:
            found = {
                row["id"]
                for row in db.execute(
                    "SELECT id FROM albums WHERE principal = ? AND id IN "
                    f"({', '.join('?' for _ in album_ids)})",
                    [principal, *album_ids],
                )
            }
        return tuple(album_id for album_id in album_ids if album_id in found)

    @staticmethod
    def _request_hash(
        workflow: str,
        inputs: dict[str, Any],
        preset: str | None,
        *,
        album_ids: Sequence[str] = (),
        settings: dict[str, Any] | None = None,
        source_sha256: str | None = None,
        source_reference: dict[str, Any] | None = None,
        mask_sha256: str | None = None,
        regions: dict[str, Any] | None = None,
        detail: dict[str, Any] | None = None,
    ) -> str:
        payload_data = {"workflow": workflow, "inputs": inputs}
        if preset is not None:
            payload_data["preset"] = preset
        if settings is not None:
            payload_data["settings"] = settings
        if source_sha256 is not None:
            payload_data["source"] = {"kind": "upload", "sha256": source_sha256}
        elif source_reference is not None:
            payload_data["source"] = source_reference
        if mask_sha256 is not None:
            payload_data["mask"] = {"sha256": mask_sha256}
        if regions is not None:
            payload_data["regions"] = regions
        if detail is not None:
            payload_data["detail"] = detail
        if album_ids:
            payload_data["album_ids"] = list(album_ids)
        payload = json.dumps(
            payload_data,
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=False,
        )
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()
