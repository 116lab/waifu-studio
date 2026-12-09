import { useEffect, useId, useRef } from "react";
import { ActionIcon, Button, Group, NativeSelect, Paper, Slider, Stack, Text } from "@mantine/core";
import { IconArrowDown, IconArrowUp, IconPlus, IconTrash } from "@tabler/icons-react";
import type { CreateJobRequest, Job, JobSettings, Preset } from "../../api/client";
import { useI18n, type Notice } from "../../i18n";
import { detailStepRecords } from "../jobs/jobRecipe";

/** What a preset offers for detail, as `GET /presets` gives it. */
export type DetailOptions = NonNullable<Preset["detail"]>;

/** The settings of one detail step: a detector, or none yet, and the denoise and threshold. */
export type DetailValue = { detector: string | null; denoise: number; threshold: number };

/** One detail step of a request. */
type DetailStepRequest = Extract<NonNullable<CreateJobRequest["detail"]>, unknown[]>[number];

/** The most detail steps one request runs, as the api's `detail` list allows. */
export const MAX_DETAIL_STEPS = 4;

/** The preset's own settings: its default detector when it is registered, else the only one there is. */
export function defaultDetailValue(detail: DetailOptions): DetailValue {
  const detector = detail.detector !== null && detail.detectors.includes(detail.detector)
    ? detail.detector
    : detail.detectors.length === 1 ? detail.detectors[0]! : null;
  return { detector, denoise: detail.denoise.default, threshold: detail.threshold.default };
}

/** Why detail cannot be sent with these steps, or null when it can. */
export function detailBlockedReason(detail: DetailOptions, steps: readonly DetailValue[]): Notice | null {
  if (detail.detectors.length === 0) return { key: "detail.noDetectors" };
  const missing = steps.findIndex(step => step.detector === null || !detail.detectors.includes(step.detector));
  if (missing === -1) return null;
  return steps.length === 1 ? { key: "detail.chooseDetector" } : { key: "detail.chooseStepDetector", params: { step: missing + 1 } };
}

/** The `detail` steps of a request, in order; call it only when `detailBlockedReason` gives null. */
export function generateDetail(steps: readonly DetailValue[]): DetailStepRequest[] {
  return steps.map(step => ({ detector: step.detector!, denoise: step.denoise, threshold: step.threshold }));
}

/** The steps a recorded detail ran with, for a preset that still offers detail, or null when it recorded none. */
export function restoredDetailSteps(job: Job, detail: DetailOptions): DetailValue[] | null {
  const recorded = detailStepRecords(job.inputs["detail"]);
  if (recorded === null) return null;
  const defaults = defaultDetailValue(detail);
  const number = (value: unknown, bounds: DetailOptions["denoise"], fallback: number) =>
    typeof value === "number" && (bounds.min === null || value >= bounds.min) && (bounds.max === null || value <= bounds.max)
      ? value : fallback;
  return recorded.slice(0, MAX_DETAIL_STEPS).map(step => ({
    detector: typeof step["detector"] === "string" ? step["detector"] : defaults.detector,
    denoise: number(step["denoise"], detail.denoise, defaults.denoise),
    threshold: number(step["threshold"], detail.threshold, defaults.threshold),
  }));
}

/**
 * The request of a detail job for an image of `job`: the preset's detail workflow on that image, with the
 * prompts and seed the job recorded, the preset's detail params and the chosen steps, recorded as a
 * detail job with the job's settings when it has them.
 */
export function detailJobRequest(job: Job, index: number, detail: DetailOptions, steps: readonly DetailValue[]): CreateJobRequest {
  const text = (key: string) => typeof job.inputs[key] === "string" ? job.inputs[key] as string : "";
  const seed = job.inputs["seed"];
  // The job's own steps and cfg when it recorded them, so the redraw samples as the image was made;
  // the preset's detail params otherwise.
  const recorded = Object.fromEntries(["steps", "cfg"]
    .filter((key) => typeof job.inputs[key] === "number" && Number.isFinite(job.inputs[key]))
    .map((key) => [key, job.inputs[key]]));
  const recordedSettings = job.settings ?? null;
  let settings: JobSettings;
  if (recordedSettings === null) {
    settings = {
      version: 2, prompt: text("prompt"), negative_prompt: text("negative_prompt"), style_tags: [], negative_tags: [],
      tag_groups: [], rating: null, characters: [], mode: "detail",
    };
  } else {
    // Only a retouch records where its source came from.
    const { source_origin: _origin, ...rest } = recordedSettings as JobSettings & { source_origin?: unknown };
    settings = { ...rest, mode: "detail" } as JobSettings;
  }
  return {
    workflow: detail.workflow,
    ...(job.preset === null ? {} : { preset: job.preset }),
    source: { kind: "image", job_id: job.id, index },
    inputs: {
      ...detail.params,
      ...recorded,
      prompt: text("prompt"),
      negative_prompt: text("negative_prompt"),
      ...(typeof seed === "number" && Number.isSafeInteger(seed) && seed >= 0 ? { seed } : {}),
    },
    detail: generateDetail(steps),
    settings,
  };
}

/** The detector, denoise and threshold of one detail step. */
export function DetailFields({ detail, value, onChange, disabled = false }: {
  detail: DetailOptions;
  value: DetailValue;
  onChange: (value: DetailValue) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const noDetectors = detail.detectors.length === 0;
  return (
    <Stack gap="sm" className="detail-fields">
      {/* A native list, which a phone shows as its own picker, holds a long file name better than a dropdown. */}
      <NativeSelect
        label={t("detail.detector")}
        description={noDetectors ? undefined : t("detail.detector.description")}
        data={[
          { value: "", label: t("detail.detector.placeholder"), disabled: true },
          ...detail.detectors.map((detector) => ({ value: detector, label: detector })),
        ]}
        value={value.detector ?? ""}
        onChange={(event) => onChange({ ...value, detector: event.currentTarget.value === "" ? null : event.currentTarget.value })}
        error={noDetectors ? t("detail.noDetectors") : undefined}
        disabled={disabled || noDetectors}
      />
      <Stack gap={6}>
        <Text size="sm" fw={600}>{t("detail.denoise", { value: value.denoise.toFixed(2) })}</Text>
        <Slider
          aria-label={t("detail.denoise.label")}
          min={detail.denoise.min ?? 0}
          max={detail.denoise.max ?? 1}
          step={0.05}
          value={value.denoise}
          disabled={disabled}
          onChange={(denoise) => onChange({ ...value, denoise })}
        />
        <Text size="xs" c="dimmed">{t("detail.denoise.description")}</Text>
      </Stack>
      <Stack gap={6}>
        <Text size="sm" fw={600}>{t("detail.threshold", { value: value.threshold.toFixed(2) })}</Text>
        <Slider
          aria-label={t("detail.threshold.label")}
          min={detail.threshold.min ?? 0}
          max={detail.threshold.max ?? 1}
          step={0.05}
          value={value.threshold}
          disabled={disabled}
          onChange={(threshold) => onChange({ ...value, threshold })}
        />
        <Text size="xs" c="dimmed">{t("detail.threshold.description")}</Text>
      </Stack>
    </Stack>
  );
}

/**
 * The detail steps in the order they run, as the Generate panel and the viewer's Detail form show them: each
 * step's settings in a group named by its number, buttons to move a step up or down and to remove it while
 * there is more than one, and Add, which appends a step at the preset's settings, up to `MAX_DETAIL_STEPS`.
 * Moving is by buttons, not dragging, so it works the same by touch and by keyboard; focus follows the
 * step that moved.
 */
export function DetailStepList({ detail, steps, onChange, disabled = false }: {
  detail: DetailOptions;
  steps: readonly DetailValue[];
  onChange: (steps: DetailValue[]) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const id = useId();
  const listRef = useRef<HTMLDivElement>(null);
  // The selector of the control to focus once the change has rendered.
  const focusNext = useRef<string | null>(null);
  useEffect(() => {
    if (focusNext.current === null) return;
    listRef.current?.querySelector<HTMLElement>(focusNext.current)?.focus();
    focusNext.current = null;
  });
  const several = steps.length > 1;

  function move(position: number, offset: -1 | 1) {
    const next = [...steps];
    const [moved] = next.splice(position, 1);
    const to = position + offset;
    next.splice(to, 0, moved!);
    // The same button while the step can still move that way, else the other one.
    const action = offset < 0 ? (to > 0 ? "up" : "down") : (to < next.length - 1 ? "down" : "up");
    focusNext.current = `[data-detail-step="${to}"] [data-detail-action="${action}"]`;
    onChange(next);
  }

  function remove(position: number) {
    focusNext.current = "[data-detail-add]";
    onChange(steps.filter((_, index) => index !== position));
  }

  function add() {
    focusNext.current = `[data-detail-step="${steps.length}"] select`;
    onChange([...steps, defaultDetailValue(detail)]);
  }

  return (
    <Stack gap="sm" ref={listRef} data-testid="detail-steps">
      {steps.map((step, position) => {
        const number = position + 1;
        return (
          <Paper key={position} withBorder p="sm" radius="sm" role="group" aria-labelledby={`${id}-${position}`}
            data-detail-step={position} data-testid="detail-step">
            <Group justify="space-between" wrap="nowrap" gap="xs" mb="xs">
              <Text id={`${id}-${position}`} size="sm" fw={600}>{t("detail.step", { step: number })}</Text>
              {several && <Group gap={4} wrap="nowrap">
                <ActionIcon variant="default" size="lg" data-detail-action="up" aria-label={t("detail.step.moveUp", { step: number })}
                  disabled={disabled || position === 0} onClick={() => move(position, -1)}>
                  <IconArrowUp size={18} aria-hidden />
                </ActionIcon>
                <ActionIcon variant="default" size="lg" data-detail-action="down" aria-label={t("detail.step.moveDown", { step: number })}
                  disabled={disabled || position === steps.length - 1} onClick={() => move(position, 1)}>
                  <IconArrowDown size={18} aria-hidden />
                </ActionIcon>
                <ActionIcon variant="default" size="lg" data-detail-action="remove" aria-label={t("detail.step.remove", { step: number })}
                  disabled={disabled} onClick={() => remove(position)}>
                  <IconTrash size={18} aria-hidden />
                </ActionIcon>
              </Group>}
            </Group>
            <DetailFields detail={detail} value={step} disabled={disabled}
              onChange={(value) => onChange(steps.map((current, index) => index === position ? value : current))} />
          </Paper>
        );
      })}
      <Group gap="xs" wrap="wrap">
        <Button variant="light" leftSection={<IconPlus size={16} aria-hidden />} data-detail-add
          disabled={disabled || steps.length >= MAX_DETAIL_STEPS || detail.detectors.length === 0} onClick={add}>
          {t("detail.step.add")}
        </Button>
      </Group>
      <Text size="xs" c="dimmed">{t("detail.steps.hint", { count: MAX_DETAIL_STEPS })}</Text>
    </Stack>
  );
}
