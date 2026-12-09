import { useEffect, useRef, useState, type PointerEvent, type WheelEvent } from "react";
import { Button, Group, Modal, SegmentedControl, Slider, Stack, Text } from "@mantine/core";
import { useI18n, type MessageKey } from "../../i18n";
import { MaskBuffer, type MaskPoint, type MaskRect } from "./maskModel";
import "./MaskEditor.css";

type Tool = "brush" | "eraser" | "pan";
type MaskEditorProps = {
  opened: boolean;
  sourceUrl: string;
  initialMaskUrl?: string | null;
  onDone: (blob: Blob, coveragePercent: number) => void;
  onCancel: () => void;
};

type Dimensions = { width: number; height: number };
type Offset = { x: number; y: number };
type PointerSample = { clientX: number; clientY: number; pointerType: string };
type EditorStatus = { coverage: number; canUndo: boolean; canRedo: boolean };

const MAX_WORKING_SIDE = 2048;
const EMPTY_STATUS: EditorStatus = { coverage: 0, canUndo: false, canRedo: false };

function imageFromUrl(url: string, onload: (image: HTMLImageElement) => void, onerror: () => void): HTMLImageElement {
  const image = new Image();
  image.onload = () => onload(image);
  image.onerror = onerror;
  image.src = url;
  return image;
}

function pixelMaskFromCanvas(image: HTMLImageElement, width: number, height: number): Uint8ClampedArray | null {
  const scratch = document.createElement("canvas");
  scratch.width = width;
  scratch.height = height;
  const context = scratch.getContext("2d", { willReadFrequently: true });
  if (context === null) return null;
  context.drawImage(image, 0, 0, width, height);
  const rgba = context.getImageData(0, 0, width, height).data;
  const pixels = new Uint8ClampedArray(width * height);
  for (let index = 0; index < pixels.length; index += 1) {
    pixels[index] = Math.round(rgba[index * 4]! * rgba[index * 4 + 3]! / 255);
  }
  return pixels;
}

export function MaskEditor({ opened, sourceUrl, initialMaskUrl = null, onDone, onCancel }: MaskEditorProps) {
  const { t } = useI18n();
  const baseCanvas = useRef<HTMLCanvasElement>(null);
  const overlayCanvas = useRef<HTMLCanvasElement>(null);
  const exportCanvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const cursor = useRef<HTMLDivElement>(null);
  const overlayImage = useRef<ImageData | null>(null);
  const model = useRef<MaskBuffer | null>(null);
  const activePointer = useRef<number | null>(null);
  const lastPoint = useRef<MaskPoint | null>(null);
  const panStart = useRef<{ point: Offset; offset: Offset } | null>(null);
  const offsetRef = useRef<Offset>({ x: 0, y: 0 });
  const hoverPointer = useRef<PointerSample | null>(null);
  const statusFrame = useRef<number | null>(null);
  const [dimensions, setDimensions] = useState<Dimensions | null>(null);
  const [loadError, setLoadError] = useState<MessageKey | null>(null);
  const [tool, setTool] = useState<Tool>("brush");
  const [brushSize, setBrushSize] = useState(48);
  const [hardness, setHardness] = useState(80);
  const [overlayVisible, setOverlayVisible] = useState(true);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState<Offset>({ x: 0, y: 0 });
  const [spaceDown, setSpaceDown] = useState(false);
  const [status, setStatus] = useState(EMPTY_STATUS);
  const [discardOpen, setDiscardOpen] = useState(false);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const discardWasOpen = useRef(false);
  // The question's state, also read synchronously by the Escape handler, which can run twice before a render.
  const discardRef = useRef(false);

  function writeOverlay(rect: MaskRect, full: boolean): void {
    const buffer = model.current;
    const image = overlayImage.current;
    const context = overlayCanvas.current?.getContext("2d");
    if (buffer === null || image === null || context == null) return;
    for (let y = rect.y; y < rect.y + rect.height; y += 1) {
      for (let x = rect.x; x < rect.x + rect.width; x += 1) {
        const maskIndex = y * buffer.width + x;
        const imageIndex = maskIndex * 4;
        image.data[imageIndex] = 255;
        image.data[imageIndex + 1] = 40;
        image.data[imageIndex + 2] = 45;
        image.data[imageIndex + 3] = Math.round(buffer.pixels[maskIndex]! * 0.42);
      }
    }
    if (full) context.putImageData(image, 0, 0);
    else context.putImageData(image, 0, 0, rect.x, rect.y, rect.width, rect.height);
  }

  function redrawOverlay(): void {
    if (model.current === null) return;
    writeOverlay({ x: 0, y: 0, width: model.current.width, height: model.current.height }, true);
  }

  function publishStatus(): void {
    const current = model.current;
    setStatus(current === null
      ? EMPTY_STATUS
      : { coverage: current.coverage(), canUndo: current.canUndo, canRedo: current.canRedo });
  }

  function cancelStatusFrame(): void {
    if (statusFrame.current === null) return;
    cancelAnimationFrame(statusFrame.current);
    statusFrame.current = null;
  }

  function scheduleStatus(): void {
    if (statusFrame.current !== null) return;
    statusFrame.current = requestAnimationFrame(() => {
      statusFrame.current = null;
      publishStatus();
    });
  }

  function flushStatus(): void {
    cancelStatusFrame();
    publishStatus();
  }

  useEffect(() => {
    if (!opened) return;
    let active = true;
    model.current = null;
    overlayImage.current = null;
    setDimensions(null);
    setLoadError(null);
    setStatus(EMPTY_STATUS);
    setOffset({ x: 0, y: 0 });
    offsetRef.current = { x: 0, y: 0 };
    setZoom(1);
    hideCursor();
    const sourceImage = imageFromUrl(sourceUrl, (loadedImage) => {
      if (!active) return;
      const longest = Math.max(loadedImage.naturalWidth, loadedImage.naturalHeight);
      if (longest < 1) {
        setLoadError("retouch.sourceFailed");
        return;
      }
      const scale = Math.min(1, MAX_WORKING_SIDE / longest);
      const width = Math.max(1, Math.round(loadedImage.naturalWidth * scale));
      const height = Math.max(1, Math.round(loadedImage.naturalHeight * scale));
      const base = baseCanvas.current;
      const overlay = overlayCanvas.current;
      if (base === null || overlay === null) return;
      base.width = width;
      base.height = height;
      overlay.width = width;
      overlay.height = height;
      const baseContext = base.getContext("2d");
      const overlayContext = overlay.getContext("2d");
      if (baseContext === null || overlayContext === null) {
        setLoadError("retouch.canvasUnavailable");
        return;
      }
      baseContext.drawImage(loadedImage, 0, 0, width, height);
      overlayImage.current = overlayContext.createImageData(width, height);
      const finish = (pixels?: Uint8ClampedArray) => {
        if (!active) return;
        model.current = new MaskBuffer(width, height, pixels);
        setDimensions({ width, height });
        publishStatus();
        redrawOverlay();
      };
      if (initialMaskUrl === null) {
        finish();
      } else {
        imageFromUrl(initialMaskUrl, (maskImage) => {
          if (!active) return;
          try {
            finish(pixelMaskFromCanvas(maskImage, width, height) ?? undefined);
          } catch {
            setLoadError("retouch.mask.storedFailed");
          }
        }, () => {
          if (active) setLoadError("retouch.mask.storedFailed");
        });
      }
    }, () => {
      if (active) setLoadError("retouch.sourceFailed");
    });
    return () => {
      active = false;
      sourceImage.onload = null;
      sourceImage.onerror = null;
      cancelStatusFrame();
      overlayImage.current = null;
      hideCursor();
    };
  }, [opened, sourceUrl, initialMaskUrl]);

  useEffect(() => {
    if (!opened) setDiscard(false);
  }, [opened]);

  // When the question closes and the editor stays, focus goes back into the editor, to Cancel, which opened the
  // question as often as Escape did; Mantine would return it to whatever had it before, which can be the page.
  useEffect(() => {
    if (discardWasOpen.current && !discardOpen && opened) cancelButton.current?.focus();
    discardWasOpen.current = discardOpen;
  }, [discardOpen, opened]);

  // Ctrl/⌘+Z undoes, Ctrl/⌘+Shift+Z and Ctrl+Y redo; none of them while typing in a field, mid-stroke or over the confirmation.
  useEffect(() => {
    if (!opened || discardOpen) return;
    const shortcut = (event: KeyboardEvent) => {
      if (event.altKey || !(event.ctrlKey || event.metaKey) || event.defaultPrevented) return;
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement
        || (target instanceof HTMLElement && target.isContentEditable)) return;
      const key = event.key.toLowerCase();
      const redo = (key === "z" && event.shiftKey) || (key === "y" && event.ctrlKey && !event.shiftKey);
      const undo = key === "z" && !event.shiftKey;
      if (!redo && !undo) return;
      event.preventDefault();
      if (activePointer.current !== null) return;
      fullEdit((buffer) => { if (redo) buffer.redo(); else buffer.undo(); });
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [opened, discardOpen]);

  useEffect(() => {
    if (!opened) return;
    const down = (event: KeyboardEvent) => {
      if (event.code === "Space" && !(event.target instanceof HTMLInputElement)) {
        event.preventDefault();
        setSpaceDown(true);
      }
    };
    const up = (event: KeyboardEvent) => {
      if (event.code === "Space") setSpaceDown(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [opened]);

  const stageWidth = stage.current?.clientWidth ?? 0;
  const stageHeight = stage.current?.clientHeight ?? 0;
  const fitScale = dimensions === null || stageWidth < 1 || stageHeight < 1
    ? 1
    : Math.min(1, stageWidth / dimensions.width, stageHeight / dimensions.height);
  const canvasStyle = {
    position: "absolute" as const,
    left: `calc(50% + ${offset.x}px)`,
    top: `calc(50% + ${offset.y}px)`,
    width: dimensions?.width ?? 0,
    height: dimensions?.height ?? 0,
    transform: `translate(-50%, -50%) scale(${fitScale * zoom})`,
    transformOrigin: "center",
    imageRendering: "pixelated" as const,
  };

  function hideCursor(): void {
    hoverPointer.current = null;
    if (cursor.current !== null) cursor.current.style.display = "none";
  }

  function positionCursor(sample: PointerSample): void {
    const marker = cursor.current;
    const canvas = overlayCanvas.current;
    const drawingStage = stage.current;
    if (marker === null || canvas === null || drawingStage === null || dimensions === null
      || sample.pointerType === "touch" || tool === "pan" || spaceDown || panStart.current !== null) {
      hideCursor();
      return;
    }
    const canvasRect = canvas.getBoundingClientRect();
    const stageRect = drawingStage.getBoundingClientRect();
    if (sample.clientX < canvasRect.left || sample.clientX > canvasRect.right
      || sample.clientY < canvasRect.top || sample.clientY > canvasRect.bottom) {
      hideCursor();
      return;
    }
    hoverPointer.current = sample;
    const diameter = brushSize * fitScale * zoom;
    marker.style.display = "block";
    marker.style.left = `${sample.clientX - stageRect.left}px`;
    marker.style.top = `${sample.clientY - stageRect.top}px`;
    marker.style.width = `${diameter}px`;
    marker.style.height = `${diameter}px`;
  }

  useEffect(() => {
    if (hoverPointer.current !== null) positionCursor(hoverPointer.current);
  }, [brushSize, dimensions, fitScale, spaceDown, tool, zoom]);

  useEffect(() => () => cancelStatusFrame(), []);

  function pointAt(event: PointerEvent<HTMLCanvasElement>): MaskPoint | null {
    const rect = event.currentTarget.getBoundingClientRect();
    if (dimensions === null || rect.width < 1 || rect.height < 1) return null;
    return {
      x: ((event.clientX - rect.left) / rect.width) * dimensions.width,
      y: ((event.clientY - rect.top) / rect.height) * dimensions.height,
    };
  }

  function pointerDown(event: PointerEvent<HTMLCanvasElement>): void {
    if (dimensions === null) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    activePointer.current = event.pointerId;
    const point = { x: event.clientX, y: event.clientY };
    if (tool === "pan" || spaceDown || event.button === 1) {
      hideCursor();
      panStart.current = { point, offset: offsetRef.current };
      return;
    }
    const maskPoint = pointAt(event);
    if (maskPoint === null) return;
    lastPoint.current = maskPoint;
    model.current?.beginAction();
    const dirty = model.current?.stamp(maskPoint, brushSize / 2, hardness, tool === "eraser") ?? null;
    if (dirty !== null) writeOverlay(dirty, false);
    scheduleStatus();
    positionCursor({ clientX: event.clientX, clientY: event.clientY, pointerType: event.pointerType });
  }

  function pointerMove(event: PointerEvent<HTMLCanvasElement>): void {
    const ownsPointer = activePointer.current === event.pointerId;
    if (ownsPointer && panStart.current !== null) {
      const next = {
        x: panStart.current.offset.x + event.clientX - panStart.current.point.x,
        y: panStart.current.offset.y + event.clientY - panStart.current.point.y,
      };
      offsetRef.current = next;
      for (const canvas of [baseCanvas.current, overlayCanvas.current]) {
        if (canvas !== null) {
          canvas.style.left = `calc(50% + ${next.x}px)`;
          canvas.style.top = `calc(50% + ${next.y}px)`;
        }
      }
      hideCursor();
      return;
    }
    if (ownsPointer) {
      const current = pointAt(event);
      const previous = lastPoint.current;
      if (current !== null && previous !== null) {
        const dirty = model.current?.stroke(previous, current, brushSize / 2, hardness, tool === "eraser") ?? null;
        lastPoint.current = current;
        if (dirty !== null) writeOverlay(dirty, false);
        scheduleStatus();
      }
    }
    if (activePointer.current === null || ownsPointer) {
      positionCursor({ clientX: event.clientX, clientY: event.clientY, pointerType: event.pointerType });
    }
  }

  function pointerUp(event: PointerEvent<HTMLCanvasElement>): void {
    if (activePointer.current !== event.pointerId) return;
    const wasPanning = panStart.current !== null;
    activePointer.current = null;
    lastPoint.current = null;
    panStart.current = null;
    model.current?.endAction();
    if (wasPanning) setOffset(offsetRef.current);
    flushStatus();
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    if (event.pointerType === "touch") hideCursor();
    else positionCursor({ clientX: event.clientX, clientY: event.clientY, pointerType: event.pointerType });
  }

  function pointerLeave(): void {
    hideCursor();
  }

  function wheel(event: WheelEvent<HTMLDivElement>): void {
    if (!event.ctrlKey) return;
    event.preventDefault();
    setZoom((current) => Math.min(8, Math.max(0.1, current * (event.deltaY < 0 ? 1.15 : 1 / 1.15))));
  }

  function setViewOffset(next: Offset): void {
    offsetRef.current = next;
    setOffset(next);
  }

  function fullEdit(edit: (buffer: MaskBuffer) => void): void {
    const buffer = model.current;
    if (buffer === null) return;
    edit(buffer);
    redrawOverlay();
    publishStatus();
  }

  function setDiscard(next: boolean): void {
    discardRef.current = next;
    setDiscardOpen(next);
  }

  /** Closing with strokes that Done has not taken asks first; an untouched mask closes as before. */
  function requestCancel(): void {
    if (discardRef.current) return;
    const painted = (model.current?.canUndo ?? false) || (activePointer.current !== null && panStart.current === null);
    if (painted) setDiscard(true);
    else onCancel();
  }

  // Escape is handled here alone: both Mantine modals are told not to listen for it. Each listens on the window, and
  // the question, mounted inside the editor, saw the editor's Escape after the state it set and closed at once. Here
  // one key press does one thing: it closes the question, keeping the editor, or asks the question, or closes.
  useEffect(() => {
    if (!opened) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.repeat || event.defaultPrevented || event.isComposing) return;
      event.preventDefault();
      if (discardRef.current) setDiscard(false);
      else requestCancel();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  });

  function exportMask(): void {
    const buffer = model.current;
    const canvas = exportCanvas.current;
    if (buffer === null || canvas === null || buffer.coverage() === 0) return;
    canvas.width = buffer.width;
    canvas.height = buffer.height;
    const context = canvas.getContext("2d");
    if (context === null) return;
    const image = context.createImageData(buffer.width, buffer.height);
    for (let index = 0; index < buffer.pixels.length; index += 1) {
      const offset = index * 4;
      const value = buffer.pixels[index]!;
      image.data[offset] = value;
      image.data[offset + 1] = value;
      image.data[offset + 2] = value;
      image.data[offset + 3] = 255;
    }
    context.putImageData(image, 0, 0);
    canvas.toBlob((blob) => {
      if (blob !== null) onDone(blob, buffer.coverage());
    }, "image/png");
  }

  return (
    <Modal opened={opened} onClose={requestCancel} closeOnEscape={false} fullScreen title={t("retouch.paintMask")} classNames={{ root: "ws-touch-targets" }}
      closeButtonProps={{ "aria-label": t("common.close") }} data-testid="mask-editor" transitionProps={{ duration: 0 }}>
      <Stack gap="sm" className="retouch-editor">
        <Group gap="xs" wrap="wrap" align="flex-end" className="retouch-editor__toolbar">
          <SegmentedControl
            className="retouch-editor__tool-switch"
            aria-label={t("retouch.mask.tool")}
            value={tool}
            onChange={(value) => setTool(value as Tool)}
            data={[
              { value: "brush", label: t("retouch.mask.brush") },
              { value: "eraser", label: t("retouch.mask.eraser") },
              { value: "pan", label: t("retouch.mask.pan") },
            ]}
          />
          <div className="retouch-editor__slider-control">
            <Text size="xs">{t("retouch.mask.size", { size: brushSize })}</Text>
            <Slider className="retouch-editor__slider" aria-label={t("retouch.mask.brushSize")} min={4} max={256} value={brushSize} onChange={setBrushSize} />
          </div>
          <div className="retouch-editor__slider-control">
            <Text size="xs">{t("retouch.mask.hardness", { hardness })}</Text>
            <Slider className="retouch-editor__slider" aria-label={t("retouch.mask.brushHardness")} min={0} max={100} value={hardness} onChange={setHardness} />
          </div>
          <Button className="retouch-editor__toolbar-button" size="xs" variant="default" disabled={!status.canUndo} onClick={() => fullEdit((buffer) => { buffer.undo(); })}>{t("retouch.mask.undo")}</Button>
          <Button className="retouch-editor__toolbar-button" size="xs" variant="default" disabled={!status.canRedo} onClick={() => fullEdit((buffer) => { buffer.redo(); })}>{t("retouch.mask.redo")}</Button>
          <Button className="retouch-editor__toolbar-button" size="xs" variant="default" onClick={() => fullEdit((buffer) => { buffer.clear(); })}>{t("retouch.mask.clear")}</Button>
          <Button className="retouch-editor__toolbar-button" size="xs" variant="default" onClick={() => fullEdit((buffer) => { buffer.invert(); })}>{t("retouch.mask.invert")}</Button>
          <Button className="retouch-editor__toolbar-button" size="xs" variant="default" onClick={() => setZoom((current) => Math.max(0.1, current / 1.25))}>{t("retouch.mask.zoomOut")}</Button>
          <Button className="retouch-editor__toolbar-button" size="xs" variant="default" onClick={() => { setZoom(1); setViewOffset({ x: 0, y: 0 }); }}>{t("viewer.fit")}</Button>
          <Button className="retouch-editor__toolbar-button" size="xs" variant="default" onClick={() => setZoom((current) => Math.min(8, current * 1.25))}>{t("retouch.mask.zoomIn")}</Button>
          <Button className="retouch-editor__toolbar-button" size="xs" variant="default" aria-pressed={overlayVisible} onClick={() => setOverlayVisible((visible) => !visible)}>{t("retouch.mask.overlay")}</Button>
          {dimensions !== null && <Text size="xs" c="dimmed">{t("retouch.mask.status", { width: String(dimensions.width), height: String(dimensions.height), coverage: status.coverage.toFixed(1) })}</Text>}
        </Group>
        {loadError !== null ? <Text role="alert" c="red">{t(loadError)}</Text> : dimensions === null ? <Text role="status">{t("retouch.mask.loading")}</Text> : null}
        <div
          ref={stage}
          className="retouch-editor__stage"
          aria-label={t("retouch.mask.area")}
          onWheel={wheel}
        >
          <canvas ref={baseCanvas} aria-hidden="true" style={canvasStyle} />
          <canvas
            ref={overlayCanvas}
            aria-label={t("retouch.mask.canvas")}
            onPointerDown={pointerDown}
            onPointerEnter={(event) => positionCursor({ clientX: event.clientX, clientY: event.clientY, pointerType: event.pointerType })}
            onPointerMove={pointerMove}
            onPointerUp={pointerUp}
            onPointerCancel={pointerUp}
            onPointerLeave={pointerLeave}
            style={{ ...canvasStyle, opacity: overlayVisible ? 1 : 0, cursor: tool === "pan" || spaceDown ? "grab" : "crosshair", touchAction: "none" }}
          />
          <div ref={cursor} aria-hidden="true" data-testid="brush-cursor" className="retouch-editor__brush-cursor" />
        </div>
        <canvas ref={exportCanvas} hidden aria-hidden="true" />
        <Group justify="space-between" align="center" wrap="wrap">
          <Text size="sm" c={status.coverage === 0 ? "red" : "dimmed"} role={status.coverage === 0 ? "status" : undefined}>
            {status.coverage === 0 ? t("retouch.mask.empty") : t("retouch.mask.painted", { coverage: status.coverage.toFixed(1) })}
          </Text>
          <Group gap="xs" wrap="wrap">
            <Button ref={cancelButton} className="retouch-editor__toolbar-button" variant="default" onClick={requestCancel}>{t("common.cancel")}</Button>
            <Button className="retouch-editor__toolbar-button" onClick={exportMask} disabled={status.coverage === 0}>{t("character.done")}</Button>
          </Group>
        </Group>
      </Stack>
      <Modal opened={discardOpen} onClose={() => setDiscard(false)} closeOnEscape={false} returnFocus={false} centered title={t("retouch.mask.discard.title")}
        closeButtonProps={{ "aria-label": t("common.close") }} transitionProps={{ duration: 0 }}>
        <Stack gap="md">
          <Text>{t("retouch.mask.discard.body")}</Text>
          <Group justify="flex-end">
            <Button variant="default" data-autofocus onClick={() => setDiscard(false)}>{t("retouch.mask.discard.keep")}</Button>
            <Button color="red" onClick={() => { setDiscard(false); onCancel(); }}>{t("retouch.mask.discard.confirm")}</Button>
          </Group>
        </Stack>
      </Modal>
    </Modal>
  );
}
