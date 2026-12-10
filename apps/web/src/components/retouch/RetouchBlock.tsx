import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import { Button, Group, Image, NumberInput, Slider, Stack, Switch, Text } from "@mantine/core";
import type { Preset } from "../../api/client";
import { useI18n, type MessageKey } from "../../i18n";
import type { SourceImageValue } from "../generate/SourceImageField";
import type { ExtendResult } from "./ExtendDialog";
import { LazySurface, OpenAfterMount } from "../ui/LazySurface";
import { LazyExtendDialog, preloadExtendDialog } from "../lazySurfaces";
import type { MaskDetailOptions, MaskDetailValue } from "./request";
import { FieldHint } from "../generate/FieldHint";
import { RetouchEntryDialog } from "./RetouchEntryDialog";
import "./RetouchBlock.css";

const MAX_SOURCE_IMAGE_BYTES = 8 * 1024 * 1024;
const ACCEPTED_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
type Inpaint = NonNullable<Preset["inpaint"]>;
type Bounds = MaskDetailOptions["denoise"];

/** One mask detail setting as a slider, its value in its label as the detail settings show theirs. */
function MaskDetailSlider({ label, name, description, bounds, step, value, onChange }: {
  label: string;
  name: string;
  description: string;
  bounds: Bounds;
  step: number;
  value: number;
  onChange: (value: number) => void;
}) {
  const descriptionId = useId();
  return (
    <Stack gap={6}>
      <Text size="sm" fw={600}>{label}</Text>
      {/* The thumb is what a keyboard focuses and a screen reader reads, so it carries the name and the
          description, and is large enough for a finger. */}
      <Slider thumbLabel={name} thumbProps={{ "aria-describedby": descriptionId }} thumbSize={24}
        min={bounds.min ?? value} max={bounds.max ?? value} step={step} value={value} label={null} onChange={onChange} />
      <Text id={descriptionId} size="xs" c="dimmed">{description}</Text>
    </Stack>
  );
}

/** The settings of mask detail at the preset's bounds: denoise, context and edge blend. */
export function MaskDetailFields({ maskDetail, value, onChange }: {
  maskDetail: MaskDetailOptions;
  value: MaskDetailValue;
  onChange: (value: MaskDetailValue) => void;
}) {
  const { t } = useI18n();
  return (
    <Stack gap="sm" data-testid="mask-detail-fields">
      <MaskDetailSlider label={t("retouch.maskDetail.denoise", { value: value.denoise.toFixed(2) })}
        name={t("retouch.maskDetail.denoise.label")} description={t("retouch.maskDetail.denoise.description")}
        bounds={maskDetail.denoise} step={0.05} value={value.denoise}
        onChange={(denoise) => onChange({ ...value, denoise })} />
      <MaskDetailSlider label={t("retouch.maskDetail.context", { value: value.crop_factor.toFixed(1) })}
        name={t("retouch.maskDetail.context.label")} description={t("retouch.maskDetail.context.description")}
        bounds={maskDetail.crop_factor} step={0.1} value={value.crop_factor}
        onChange={(crop_factor) => onChange({ ...value, crop_factor })} />
      {maskDetail.feather != null && value.feather !== null && (
        <MaskDetailSlider label={t("retouch.maskDetail.feather", { value: String(value.feather) })}
          name={t("retouch.maskDetail.feather.label")} description={t("retouch.maskDetail.feather.description")}
          bounds={maskDetail.feather} step={1} value={value.feather}
          onChange={(feather) => onChange({ ...value, feather })} />
      )}
    </Stack>
  );
}

export function RetouchBlock({
  inpaint,
  source,
  sourcePreviewUrl,
  maskPreviewUrl,
  maskCoverage,
  denoise,
  onSourceChange,
  onOpenEditor,
  onDenoiseChange,
  onExtend,
  maskDetail = null,
  maskDetailOn = false,
  maskDetailValue = null,
  maskDetailUnavailable = null,
  onMaskDetailOnChange,
  onMaskDetailChange,
  entryAsk = false,
  onEntryDone,
  onReveal,
}: {
  inpaint: Inpaint;
  source: SourceImageValue | null;
  sourcePreviewUrl: string | null;
  maskPreviewUrl: string | null;
  maskCoverage: number | null;
  denoise: number;
  onSourceChange: (source: SourceImageValue | null) => void;
  onOpenEditor: (opener: HTMLElement) => void;
  onDenoiseChange: (value: number) => void;
  onExtend: (result: ExtendResult) => void;
  /** The preset's mask detail, which adds the option to redraw the masked area enlarged; null hides it. */
  maskDetail?: MaskDetailOptions | null;
  maskDetailOn?: boolean;
  maskDetailValue?: MaskDetailValue | null;
  /** Why the option cannot be used for the current source, or null when it can. */
  maskDetailUnavailable?: MessageKey | null;
  onMaskDetailOnChange?: (on: boolean) => void;
  onMaskDetailChange?: (value: MaskDetailValue) => void;
  /** A viewer Retouch has just sent the source: ask whether to paint a mask or extend before opening either. */
  entryAsk?: boolean;
  /** The question is answered or dismissed. */
  onEntryDone?: () => void;
  /** Opens the Create surface that holds this block, for an answer given after the window left the tier the form was in. */
  onReveal?: () => void;
}) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const extendOpener = useRef<HTMLElement | null>(null);
  const paintButton = useRef<HTMLButtonElement>(null);
  const extendButton = useRef<HTMLButtonElement>(null);
  const focusPaintAfterAsk = useRef(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [extendOpen, setExtendOpen] = useState(false);
  const [extendLoaded, setExtendLoaded] = useState(false);
  const maskDetailHintId = useId();
  const min = inpaint.denoise.min ?? 0;
  const max = inpaint.denoise.max ?? 1;
  const shownMaskDetail = maskDetail !== null && maskDetailValue !== null
    ? { options: maskDetail, value: maskDetailValue } : null;

  // Dismissing the question leaves the user on the form, at the button that answers it.
  useEffect(() => {
    if (entryAsk || !focusPaintAfterAsk.current) return;
    focusPaintAfterAsk.current = false;
    whenPaintVisible((button) => button.focus());
  }, [entryAsk]);

  /**
   * Runs `then` with the Paint mask button once it is on screen. It is, unless the window crossed 64em while the
   * question was open and the form's surface closed; then the surface is opened first, so the focus has a visible target.
   */
  function whenPaintVisible(then: (button: HTMLButtonElement) => void) {
    const visible = () => paintButton.current !== null && (paintButton.current.checkVisibility?.() ?? true);
    if (visible()) {
      then(paintButton.current!);
      return;
    }
    onReveal?.();
    let frames = 0;
    const wait = () => {
      if (paintButton.current === null) return;
      if (!visible() && frames++ < 30) requestAnimationFrame(wait);
      // The drawer puts its own focus on its Close button just after it opens; the button is focused after that.
      else setTimeout(() => { if (paintButton.current !== null) then(paintButton.current); }, 150);
    };
    requestAnimationFrame(wait);
  }

  function openExtend(opener: HTMLElement) {
    extendOpener.current = opener;
    setExtendLoaded(true);
    setExtendOpen(true);
  }

  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0] ?? null;
    if (file === null) {
      setError(null);
      onSourceChange(null);
    } else if (!ACCEPTED_TYPES.has(file.type)) {
      setError("generate.source.type");
      event.currentTarget.value = "";
      onSourceChange(null);
    } else if (file.size > MAX_SOURCE_IMAGE_BYTES) {
      setError("generate.source.size");
      event.currentTarget.value = "";
      onSourceChange(null);
    } else {
      setError(null);
      onSourceChange({ kind: "upload", file });
    }
  }

  return (
    <div data-testid="retouch-block">
      <Stack gap={12}>
        <Group align="flex-start" gap="sm" wrap="wrap">
          {sourcePreviewUrl !== null && <Image src={sourcePreviewUrl} alt={t("retouch.sourceAlt")} w={128} h={128} fit="cover" />}
          <Stack gap={6}>
            <Text size="sm" fw={600}>{t("viewer.sourceImage")}</Text>
            <input
              ref={input}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label={t("retouch.sourceFile")}
              data-testid="retouch-source-file"
              className="retouch-block__file-input"
              onChange={chooseFile}
            />
            <Group gap="xs" wrap="wrap" align="center">
              <Button type="button" size="xs" variant="light" onClick={() => input.current?.click()}>
                {t("retouch.chooseImage")}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="light"
                disabled={source === null || sourcePreviewUrl === null}
                data-testid="extend-image"
                ref={extendButton}
                onMouseEnter={preloadExtendDialog}
                onFocus={preloadExtendDialog}
                onClick={(event) => openExtend(event.currentTarget)}
              >
                {t("retouch.extend")}
              </Button>
              <Text size="sm" data-testid="retouch-source-name" aria-live="polite">
                {source?.kind === "upload" ? source.file.name : source === null ? t("retouch.noImage") : t("retouch.selectedImage")}
              </Text>
            </Group>
          </Stack>
        </Group>
        {error !== null && <Text role="alert" c="red" size="sm">{t(error)}</Text>}
        {source !== null && <Button type="button" variant="default" size="xs" onClick={() => {
          if (input.current !== null) input.current.value = "";
          setError(null);
          onSourceChange(null);
        }}>{t("retouch.removeSource")}</Button>}
        <Group gap="sm" align="center">
          <Button type="button" ref={paintButton} disabled={source === null} onClick={(event) => onOpenEditor(event.currentTarget)} data-testid="paint-mask">
            {t("retouch.paintMask")}
          </Button>
          {maskPreviewUrl !== null && <Image src={maskPreviewUrl} alt={t("retouch.maskPreview")} w={64} h={64} fit="contain" />}
          <Text size="sm" data-testid="mask-status">
            {maskCoverage === null ? t("retouch.noMask") : t("retouch.maskCoverage", { coverage: maskCoverage.toFixed(1) })}
          </Text>
        </Group>
        {maskCoverage !== null && (
          <Text size="xs" c="dimmed" data-testid="mask-clear-note">{t("retouch.maskClears")}</Text>
        )}
        {shownMaskDetail !== null && (
          <Stack gap="sm" data-testid="mask-detail-block">
            <Group gap={4} wrap="nowrap" align="flex-start">
              {/* Why the option is off for this source stays in sight; what it does is behind its (?). */}
              <Switch
                label={t("retouch.maskDetail")}
                description={maskDetailUnavailable === null ? undefined : t(maskDetailUnavailable)}
                aria-describedby={maskDetailHintId}
                checked={maskDetailOn}
                disabled={maskDetailUnavailable !== null}
                onChange={(event) => onMaskDetailOnChange?.(event.currentTarget.checked)}
              />
              <FieldHint label={t("retouch.maskDetail")} textId={maskDetailHintId}>{t("retouch.maskDetail.description")}</FieldHint>
            </Group>
            {maskDetailOn && (
              <MaskDetailFields maskDetail={shownMaskDetail.options} value={shownMaskDetail.value}
                onChange={(value) => onMaskDetailChange?.(value)} />
            )}
          </Stack>
        )}
        {/* Mask detail has its own denoise, so the inpaint strength is shown only without it. */}
        {!(shownMaskDetail !== null && maskDetailOn) && <Stack gap={6}>
          <Text size="sm" fw={600}>{t("retouch.strength")}</Text>
          <Group gap="xs" wrap="wrap">
            {([
              { value: 0.45, label: "retouch.strength.retouch", shown: "0.45" },
              { value: 0.7, label: "retouch.strength.change", shown: "0.7" },
              { value: 1, label: "retouch.strength.replace", shown: "1.0" },
            ] as const).map(({ value, label, shown }) => (
              <Button
                key={label}
                type="button"
                size="xs"
                variant={denoise === value ? "filled" : "default"}
                aria-pressed={denoise === value}
                disabled={value < min || value > max}
                onClick={() => onDenoiseChange(value)}
              >
                {t("retouch.strengthOption", { label: t(label), value: shown })}
              </Button>
            ))}
          </Group>
          <NumberInput
            label={t("retouch.strengthValue")}
            aria-label={t("retouch.strengthValue")}
            min={min}
            max={max}
            step={0.01}
            value={denoise}
            onChange={(value) => {
              if (typeof value === "number" && Number.isFinite(value)) {
                onDenoiseChange(Math.max(min, Math.min(max, value)));
              }
            }}
            data-testid="retouch-strength"
          />
          <Text size="xs" c="dimmed">{t("retouch.allowed", { min: String(min), max: String(max) })}</Text>
        </Stack>}
      </Stack>
      <RetouchEntryDialog
        opened={entryAsk}
        onPaint={() => {
          onEntryDone?.();
          // The editor, like the extend dialog, returns focus to what had it when it opened.
          whenPaintVisible((button) => {
            button.focus({ preventScroll: true });
            onOpenEditor(button);
          });
        }}
        onExtend={() => {
          onEntryDone?.();
          if (extendButton.current !== null) openExtend(extendButton.current);
        }}
        onClose={() => {
          focusPaintAfterAsk.current = true;
          onEntryDone?.();
        }}
      />
      {extendLoaded && <LazySurface onFailure={() => { setExtendOpen(false); setExtendLoaded(false); }}>
        <OpenAfterMount opened={extendOpen} opener={extendOpener.current}>{opened => (
          <LazyExtendDialog
            opened={opened}
            sourceUrl={sourcePreviewUrl ?? ""}
            maskExists={maskCoverage !== null}
            onApply={onExtend}
            onClose={() => setExtendOpen(false)}
          />
        )}</OpenAfterMount>
      </LazySurface>}
    </div>
  );
}
