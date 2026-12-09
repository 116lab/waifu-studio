import { useEffect, useRef, useState } from "react";
import { Button, Group, Modal, NumberInput, SegmentedControl, Stack, Text } from "@mantine/core";
import {
  buildExtensionMask,
  extensionGeometry,
  extensionLimitReasons,
  MAX_EXTENDED_IMAGE_BYTES,
  MAX_EXTENSION_AMOUNT,
  MIN_EXTENSION_AMOUNT,
  type ExtensionSide,
} from "./extendGeometry";
import { formatNotice, NoticeError, useI18n, type MessageKey, type Notice } from "../../i18n";
import { StatusBlock } from "../ui/StatusBlock";
import "./ExtendDialog.css";

export type ExtendResult = { file: File; mask: Blob; coverage: number };
type ExtendDialogProps = {
  opened: boolean;
  sourceUrl: string;
  maskExists: boolean;
  onApply: (result: ExtendResult) => void;
  onClose: () => void;
};

type LoadedImage = HTMLImageElement;

const PERCENTAGES = [25, 50, 100] as const;
const MAX_PREVIEW_WIDTH = 1000;
const MAX_PREVIEW_HEIGHT = 600;
const PNG_TOO_LARGE: Notice = { key: "retouch.extend.tooLarge" };
const SIDES: Array<{ value: ExtensionSide; label: MessageKey }> = [
  { value: "left", label: "retouch.extend.left" },
  { value: "right", label: "retouch.extend.right" },
  { value: "top", label: "retouch.extend.top" },
  { value: "bottom", label: "retouch.extend.bottom" },
];

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function sideLength(image: LoadedImage, side: ExtensionSide): number {
  return side === "left" || side === "right" ? image.naturalWidth : image.naturalHeight;
}

function amountForPercent(image: LoadedImage, side: ExtensionSide, percent: number): number {
  return clamp(Math.round(sideLength(image, side) * percent / 100), MIN_EXTENSION_AMOUNT, MAX_EXTENSION_AMOUNT);
}

function drawExtendedImage(
  context: CanvasRenderingContext2D,
  image: LoadedImage,
  side: ExtensionSide,
  amount: number,
  geometry: ReturnType<typeof extensionGeometry>,
  scale: number,
): void {
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  context.clearRect(0, 0, geometry.width * scale, geometry.height * scale);
  const supportsFilter = "filter" in context;
  const drawStretchedEdge = () => {
    if (side === "left" || side === "right") {
      const sourceX = side === "left" ? 0 : width - 1;
      const destinationX = side === "left" ? 0 : width;
      context.drawImage(image, sourceX, 0, 1, height, destinationX * scale, 0, amount * scale, height * scale);
    } else {
      const sourceY = side === "top" ? 0 : height - 1;
      const destinationY = side === "top" ? 0 : height;
      context.drawImage(image, 0, sourceY, width, 1, 0, destinationY * scale, width * scale, amount * scale);
    }
  };
  context.save();
  if (supportsFilter) context.filter = "none";
  drawStretchedEdge();
  if (supportsFilter) {
    context.filter = `blur(${24 * scale}px)`;
    drawStretchedEdge();
  }
  context.restore();
  context.drawImage(
    image,
    0,
    0,
    width,
    height,
    geometry.offsetX * scale,
    geometry.offsetY * scale,
    width * scale,
    height * scale,
  );
}

function drawPreviewOverlay(
  context: CanvasRenderingContext2D,
  image: LoadedImage,
  side: ExtensionSide,
  geometry: ReturnType<typeof extensionGeometry>,
  blend: number,
  scale: number,
): void {
  context.fillStyle = "rgba(58, 133, 235, 0.24)";
  if (side === "left") context.fillRect(0, 0, (geometry.width - image.naturalWidth) * scale, geometry.height * scale);
  if (side === "right") context.fillRect(image.naturalWidth * scale, 0, (geometry.width - image.naturalWidth) * scale, geometry.height * scale);
  if (side === "top") context.fillRect(0, 0, geometry.width * scale, (geometry.height - image.naturalHeight) * scale);
  if (side === "bottom") context.fillRect(0, image.naturalHeight * scale, geometry.width * scale, (geometry.height - image.naturalHeight) * scale);

  if (blend < 1) return;
  context.fillStyle = "rgba(255, 255, 255, 0.30)";
  if (side === "left") context.fillRect((geometry.width - image.naturalWidth) * scale, 0, Math.min(blend, image.naturalWidth) * scale, geometry.height * scale);
  if (side === "right") context.fillRect(Math.max(0, image.naturalWidth - blend) * scale, 0, Math.min(blend, image.naturalWidth) * scale, geometry.height * scale);
  if (side === "top") context.fillRect(0, (geometry.height - image.naturalHeight) * scale, geometry.width * scale, Math.min(blend, image.naturalHeight) * scale);
  if (side === "bottom") context.fillRect(0, Math.max(0, image.naturalHeight - blend) * scale, geometry.width * scale, Math.min(blend, image.naturalHeight) * scale);
}

function encodePng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob === null) reject(new NoticeError({ key: "retouch.extend.pngFailed" }));
      else resolve(blob);
    }, "image/png");
  });
}

export function ExtendDialog({ opened, sourceUrl, maskExists, onApply, onClose }: ExtendDialogProps) {
  const { t } = useI18n();
  const previewCanvas = useRef<HTMLCanvasElement>(null);
  const [image, setImage] = useState<LoadedImage | null>(null);
  const [side, setSide] = useState<ExtensionSide>("right");
  const [amount, setAmount] = useState(MIN_EXTENSION_AMOUNT);
  const [blend, setBlend] = useState(32);
  const [loadError, setLoadError] = useState<MessageKey | null>(null);
  const [exportError, setExportError] = useState<Notice | null>(null);
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    if (!opened) return;
    let active = true;
    setImage(null);
    setLoadError(null);
    setExportError(null);
    const next = new Image();
    next.onload = () => {
      if (!active) return;
      if (next.naturalWidth < 1 || next.naturalHeight < 1) {
        setLoadError("retouch.sourceFailed");
        return;
      }
      setImage(next);
      setAmount(amountForPercent(next, "right", 25));
    };
    next.onerror = () => {
      if (active) setLoadError("retouch.sourceFailed");
    };
    next.src = sourceUrl;
    return () => {
      active = false;
      next.onload = null;
      next.onerror = null;
    };
  }, [opened, sourceUrl]);

  const geometry = image === null
    ? null
    : extensionGeometry({ width: image.naturalWidth, height: image.naturalHeight, side, amount });
  const reasons = image === null || geometry === null
    ? []
    : extensionLimitReasons({ width: image.naturalWidth, height: image.naturalHeight, side, amount });
  const megapixels = geometry === null ? null : geometry.width * geometry.height / 1_000_000;

  useEffect(() => {
    const canvas = previewCanvas.current;
    if (canvas === null || image === null || geometry === null) return;
    const scale = Math.min(1, MAX_PREVIEW_WIDTH / geometry.width, MAX_PREVIEW_HEIGHT / geometry.height);
    canvas.width = Math.max(1, Math.round(geometry.width * scale));
    canvas.height = Math.max(1, Math.round(geometry.height * scale));
    const context = canvas.getContext("2d");
    if (context === null) return;
    drawExtendedImage(context, image, side, amount, geometry, scale);
    drawPreviewOverlay(context, image, side, geometry, blend, scale);
  }, [amount, blend, geometry, image, side]);

  function changeSide(value: string): void {
    const nextSide = value as ExtensionSide;
    const activePercentage = image === null
      ? undefined
      : PERCENTAGES.find((percent) => amountForPercent(image, side, percent) === amount);
    setSide(nextSide);
    if (image !== null && activePercentage !== undefined) {
      setAmount(amountForPercent(image, nextSide, activePercentage));
    }
    setExportError(null);
  }

  function changeAmount(value: number | string): void {
    if (typeof value !== "number" || !Number.isFinite(value)) return;
    setAmount(clamp(Math.round(value), MIN_EXTENSION_AMOUNT, MAX_EXTENSION_AMOUNT));
    setExportError(null);
  }

  function changeBlend(value: number | string): void {
    if (typeof value !== "number" || !Number.isFinite(value)) return;
    setBlend(clamp(Math.round(value), 0, 128));
  }

  async function applyExtension(): Promise<void> {
    if (image === null || geometry === null || reasons.length > 0 || applying) return;
    setApplying(true);
    setExportError(null);
    try {
      const extendedCanvas = document.createElement("canvas");
      extendedCanvas.width = geometry.width;
      extendedCanvas.height = geometry.height;
      const extendedContext = extendedCanvas.getContext("2d");
      if (extendedContext === null) throw new NoticeError({ key: "retouch.canvasUnavailable" });
      drawExtendedImage(extendedContext, image, side, amount, geometry, 1);
      const imageBlob = await encodePng(extendedCanvas);
      if (imageBlob.size > MAX_EXTENDED_IMAGE_BYTES) {
        setExportError(PNG_TOO_LARGE);
        return;
      }

      const mask = buildExtensionMask(
        { width: image.naturalWidth, height: image.naturalHeight, side, amount },
        blend,
      );
      const maskCanvas = document.createElement("canvas");
      maskCanvas.width = mask.width;
      maskCanvas.height = mask.height;
      const maskContext = maskCanvas.getContext("2d");
      if (maskContext === null) throw new NoticeError({ key: "retouch.canvasUnavailable" });
      const pixels = maskContext.createImageData(mask.width, mask.height);
      for (let index = 0; index < mask.pixels.length; index += 1) {
        const offset = index * 4;
        const value = mask.pixels[index]!;
        pixels.data[offset] = value;
        pixels.data[offset + 1] = value;
        pixels.data[offset + 2] = value;
        pixels.data[offset + 3] = 255;
      }
      maskContext.putImageData(pixels, 0, 0);
      const maskBlob = await encodePng(maskCanvas);
      onApply({
        file: new File([imageBlob], "extended.png", { type: "image/png" }),
        mask: maskBlob,
        coverage: mask.coverage,
      });
      onClose();
    } catch (error) {
      setExportError(error instanceof NoticeError ? error.notice : { key: "retouch.extend.exportFailed" });
    } finally {
      setApplying(false);
    }
  }

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title={t("retouch.extend.title")}
      closeButtonProps={{ "aria-label": t("common.close") }}
      transitionProps={{ duration: 0 }}
      size="lg"
      classNames={{ root: "ws-touch-targets" }}
    >
      <Stack gap="sm" className="retouch-extend">
        <SegmentedControl
          aria-label={t("retouch.extend.side")}
          value={side}
          onChange={changeSide}
          data={SIDES.map(({ value, label }) => ({ value, label: t(label) }))}
        />
        <Group gap="xs" wrap="wrap" align="flex-end">
          <Group gap="xs" wrap="wrap" role="group" aria-label={t("retouch.extend.presets")}>
            {PERCENTAGES.map((percent) => (
              <Button
                key={percent}
                type="button"
                size="xs"
                variant={image !== null && amountForPercent(image, side, percent) === amount ? "filled" : "default"}
                aria-pressed={image !== null && amountForPercent(image, side, percent) === amount}
                onClick={() => {
                  if (image !== null) setAmount(amountForPercent(image, side, percent));
                  setExportError(null);
                }}
                disabled={image === null}
              >
                {t("retouch.extend.percent", { percent })}
              </Button>
            ))}
          </Group>
          <NumberInput
            label={t("retouch.extend.pixels")}
            aria-label={t("retouch.extend.amount")}
            min={MIN_EXTENSION_AMOUNT}
            max={MAX_EXTENSION_AMOUNT}
            step={1}
            allowDecimal={false}
            value={amount}
            onChange={changeAmount}
            disabled={image === null}
            w={112}
          />
          <NumberInput
            label={t("retouch.extend.blend")}
            aria-label={t("retouch.extend.blend")}
            min={0}
            max={128}
            step={1}
            allowDecimal={false}
            value={blend}
            onChange={changeBlend}
            disabled={image === null}
            w={112}
          />
        </Group>
        {geometry === null || megapixels === null
          ? <StatusBlock kind="loading" size="sm" data-testid="extend-size">{t("retouch.extend.loading")}</StatusBlock>
          : <Text size="sm" data-testid="extend-size">
            {t("retouch.extend.size", {
              width: String(image!.naturalWidth),
              height: String(image!.naturalHeight),
              newWidth: String(geometry.width),
              newHeight: String(geometry.height),
              megapixels: megapixels.toFixed(1),
            })}
          </Text>}
        <canvas ref={previewCanvas} aria-label={t("retouch.extend.preview")} className="retouch-extend__preview" />
        <Text size="xs" c="dimmed">
          {t("retouch.extend.note")}
        </Text>
        {maskExists && <Text size="sm" data-testid="extend-existing-mask">{t("retouch.extend.replacesMask")}</Text>}
        {loadError !== null && <Text role="alert" c="red" size="sm">{t(loadError)}</Text>}
        {reasons.map((reason) => {
          const text = formatNotice(t, reason);
          return <Text key={text} role="alert" c="red" size="sm">{text}</Text>;
        })}
        {exportError !== null && <Text role="alert" c="red" size="sm">{formatNotice(t, exportError)}</Text>}
        <Group justify="flex-end" gap="xs">
          <Button type="button" variant="default" onClick={onClose}>{t("common.cancel")}</Button>
          <Button type="button" onClick={() => void applyExtension()} disabled={
            image === null || geometry === null || reasons.length > 0 || applying || exportError === PNG_TOO_LARGE
          }>
            {t("retouch.extend.apply")}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
