import type { ComponentType } from "react";
import { lazySurface } from "./ui/LazySurface";

const loadMaskEditor = () => import("./retouch/MaskEditor");
const loadExtendDialog = () => import("./retouch/ExtendDialog");
const loadDetailDialog = () => import("./detail/DetailDialog");
const loadModelsPanel = () => import("./tools/ModelsPanel");
const loadSystemStatus = () => import("./tools/SystemStatus");
const loadReverseTagsDrawer = () => import("./tools/ReverseTagsDrawer");
const loadCharacterDrawer = () => import("./character/CharacterDrawer");
const loadTagGroupSelector = () => import("./tags/TagGroupSelector");
const loadGalleryImageViewer = () => import("./viewer/GalleryImageViewer");

export const LazyMaskEditor = lazySurface(() => loadMaskEditor().then(({ MaskEditor }) => ({ default: MaskEditor })));
export const LazyExtendDialog = lazySurface(() => loadExtendDialog().then(({ ExtendDialog }) => ({ default: ExtendDialog })));
export const LazyDetailDialog = lazySurface(() => loadDetailDialog().then(({ DetailDialog }) => ({ default: DetailDialog })));
export const LazyModelsPanel = lazySurface(loadModelsPanel);
export const LazySystemStatus = lazySurface(loadSystemStatus);
export const LazyReverseTagsDrawer = lazySurface(loadReverseTagsDrawer);
export const LazyCharacterDrawer = lazySurface(loadCharacterDrawer);
export const LazyTagGroupSelector = lazySurface(() => loadTagGroupSelector().then(({ TagGroupSelector }) => ({ default: TagGroupSelector })));
export const LazyGalleryImageViewer = lazySurface(loadGalleryImageViewer);

function preload<T>(load: () => Promise<T>): void {
  void load().catch(() => undefined);
}

export function preloadMaskEditor(): void { preload(loadMaskEditor); }
export function preloadExtendDialog(): void { preload(loadExtendDialog); }
export function preloadDetailDialog(): void { preload(loadDetailDialog); }
export function preloadModelsPanel(): void { preload(loadModelsPanel); }
export function preloadSystemStatus(): void { preload(loadSystemStatus); }
export function preloadReverseTagsDrawer(): void { preload(loadReverseTagsDrawer); }
export function preloadCharacterDrawer(): void { preload(loadCharacterDrawer); }
export function preloadTagGroupSelector(): void { preload(loadTagGroupSelector); }
export function preloadGalleryImageViewer(): void { preload(loadGalleryImageViewer); }

/** Once Create opens, warm the two pickers visible beside the form controls. */
export function preloadCreatePanelSurfaces(): void {
  preloadCharacterDrawer();
  preloadTagGroupSelector();
}

/** Retouch is an explicit mode, so its canvas and extension dialog can warm together. */
export function preloadRetouchSurfaces(): void {
  preloadMaskEditor();
  preloadExtendDialog();
}
