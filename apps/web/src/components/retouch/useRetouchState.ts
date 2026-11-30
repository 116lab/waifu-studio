import { useEffect, useState } from "react";
import { imageUrl, maskUrl, sourceUrl, type Job, type Preset } from "../../api/client";
import type { SourceImageValue } from "../generate/SourceImageField";
import { defaultMaskDetailValue, type MaskDetailValue } from "./request";

export type RetouchMode = "create" | "retouch";
export type SourceOrigin = "extend";
export type RetouchMask =
  | { kind: "upload"; blob: Blob; coverage: number }
  | { kind: "earlier"; job_id: string; coverage: number };

export function useObjectUrl(blob: Blob | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (blob === null) {
      setUrl(null);
      return;
    }
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [blob]);
  return url;
}

export function maskRecord(job: Job): { coverage: number } | null {
  const value = job.inputs["mask"];
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const coverage = (value as Record<string, unknown>)["coverage"];
  return typeof coverage === "number" && Number.isFinite(coverage) ? { coverage } : null;
}

export function isRetouchJob(job: Job): boolean {
  return job.settings?.mode === "retouch" && maskRecord(job) !== null;
}

export function reusableRetouchSource(job: Job, presets: Preset[]): SourceImageValue | null {
  const preset = presets.find((candidate) => candidate.name === job.preset);
  const retouchWorkflow = preset?.inpaint?.workflow === job.workflow || preset?.mask_detail?.workflow === job.workflow;
  return Object.hasOwn(job.inputs, "source_image") && retouchWorkflow
    ? { kind: "source", job_id: job.id }
    : null;
}

export function recordedSourceOrigin(job: Job): SourceOrigin | null {
  return job.settings?.version === 2 && job.settings.source_origin === "extend" ? "extend" : null;
}

function sourcePreviewUrl(source: SourceImageValue): string | null {
  if (source.kind === "upload") return null;
  if (source.kind === "source") return sourceUrl(source.job_id);
  return imageUrl({
    index: source.index,
    url: `/jobs/${encodeURIComponent(source.job_id)}/images/${source.index}`,
  });
}

export function useRetouchState(selectedPreset: Preset | undefined, presets: Preset[]) {
  const [mode, setMode] = useState<RetouchMode>("create");
  const [source, setSourceValue] = useState<SourceImageValue | null>(null);
  // Where the current source came from. Only the paths that hand over an extended
  // image set it; every other source change goes through setSource and clears it.
  const [sourceOrigin, setSourceOrigin] = useState<SourceOrigin | null>(null);
  const setSource = (next: SourceImageValue | null) => {
    setSourceValue(next);
    setSourceOrigin(null);
  };
  const setExtendedSource = (next: SourceImageValue) => {
    setSourceValue(next);
    setSourceOrigin("extend");
  };
  const [mask, setMask] = useState<RetouchMask | null>(null);
  const [denoise, setDenoise] = useState<number | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  // Whether Retouch redraws the masked area enlarged, and its settings; null takes the preset's own.
  const [maskDetailOn, setMaskDetailOn] = useState(false);
  const [maskDetail, setMaskDetail] = useState<MaskDetailValue | null>(null);
  const sourceUploadUrl = useObjectUrl(source?.kind === "upload" ? source.file : null);
  const maskUploadUrl = useObjectUrl(mask?.kind === "upload" ? mask.blob : null);
  const sourceUrl = source?.kind === "upload" ? sourceUploadUrl : source === null ? null : sourcePreviewUrl(source);
  const previewMaskUrl = mask?.kind === "earlier" ? maskUrl(mask.job_id) : maskUploadUrl;

  return {
    mode,
    setMode,
    source,
    setSource,
    setExtendedSource,
    sourceOrigin,
    mask,
    setMask,
    denoise,
    setDenoise,
    editorOpen,
    setEditorOpen,
    sourceUrl,
    maskUrl: previewMaskUrl,
    maskCoverage: mask?.coverage ?? null,
    denoiseValue: denoise ?? selectedPreset?.inpaint?.denoise.default ?? 0.7,
    maskDetailOn,
    setMaskDetailOn,
    setMaskDetail,
    /** The mask detail settings shown, or null when the selected preset has no mask detail. */
    maskDetailValue: selectedPreset?.mask_detail == null
      ? null
      : maskDetail ?? defaultMaskDetailValue(selectedPreset.mask_detail),
    isRetouchJob,
    maskRecord,
    reusableSource: (job: Job, availablePresets: Preset[] = presets) =>
      reusableRetouchSource(job, availablePresets),
    /**
     * Restores a reused retouch job's source. The reused source is that job's own
     * stored source image, so a recorded Extend origin still describes it.
     */
    restoreSource: (job: Job | null, availablePresets: Preset[] = presets) => {
      const restored = job === null ? null : reusableRetouchSource(job, availablePresets);
      if (restored !== null && job !== null && recordedSourceOrigin(job) === "extend") setExtendedSource(restored);
      else setSource(restored);
    },
  };
}
