import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { SheetDrag } from "./viewerGestures";

// A pointer that moves less than this is a tap on the sheet's handle, not a drag.
const SHEET_TAP_SLOP = 8;
// A drag this far towards the other state switches the sheet to it on release.
export const SHEET_SNAP_DISTANCE = 48;

/** Whether a drag that moved the sheet's top edge up by `rise` pixels leaves the sheet expanded. */
export function sheetExpandedAfterDrag(expanded: boolean, rise: number): boolean {
  if (expanded) return rise > -SHEET_SNAP_DISTANCE;
  return rise >= SHEET_SNAP_DISTANCE;
}

/**
 * The details' state, shown as a side panel or, on a phone, a bottom sheet that a drag on its handle
 * resizes. It owns state and handlers only; the viewer's effects, which read it, stay in the viewer.
 */
export function useInfoSheet(isPhone: boolean) {
  const [infoOpen, setInfoOpen] = useState(!isPhone);
  const [sheetHeight, setSheetHeight] = useState<number | null>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const sheetDrag = useRef<SheetDrag | null>(null);
  const suppressSheetClick = useRef(false);
  const [sheetHandle, setSheetHandle] = useState<HTMLButtonElement | null>(null);

  function onSheetPointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    const sheet = sheetRef.current;
    const area = sheet?.parentElement;
    if (!sheet || !area || (event.pointerType === "mouse" && event.button !== 0)) return;
    const handleHeight = event.currentTarget.getBoundingClientRect().height;
    sheetDrag.current = {
      pointerId: event.pointerId, startY: event.clientY, startHeight: sheet.getBoundingClientRect().height,
      minHeight: handleHeight, maxHeight: area.getBoundingClientRect().height * 0.85, moved: false,
    };
    suppressSheetClick.current = false;
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }

  function onSheetPointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = sheetDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const rise = drag.startY - event.clientY;
    if (!drag.moved && Math.abs(rise) < SHEET_TAP_SLOP) return;
    drag.moved = true;
    setSheetHeight(Math.min(drag.maxHeight, Math.max(drag.minHeight, drag.startHeight + rise)));
  }

  function onSheetPointerEnd(event: ReactPointerEvent<HTMLButtonElement>) {
    const drag = sheetDrag.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    sheetDrag.current = null;
    setSheetHeight(null);
    if (!drag.moved) return;
    // The click that follows a drag must not toggle the sheet back.
    suppressSheetClick.current = event.type === "pointerup";
    setInfoOpen(sheetExpandedAfterDrag(infoOpen, drag.startY - event.clientY));
  }

  return {
    infoOpen, setInfoOpen, sheetHeight, sheetRef, suppressSheetClick, sheetHandle, setSheetHandle,
    onSheetPointerDown, onSheetPointerMove, onSheetPointerEnd,
  };
}
