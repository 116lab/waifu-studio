import { imageUrl, sourceUrl, type Job, type Preset } from "../../api/client";
import { NoticeError } from "../../i18n";
import type { SourceImageValue } from "./SourceImageField";

export function fallbackRequestInputs(inputs: Job["inputs"]): Job["inputs"] {
  return Object.fromEntries(Object.entries(inputs)
    .filter(([key]) => key !== "source_image" && key !== "denoise" && key !== "loras" && key !== "regions"));
}

export function sourceForPreset(
  source: SourceImageValue | null,
  preset: Preset | undefined,
): SourceImageValue | null {
  return preset?.img2img == null ? null : source;
}

export function reusableSource(settingsJob: Job, presets: Preset[]): SourceImageValue | null {
  const preset = presets.find((candidate) => candidate.name === settingsJob.preset);
  return Object.hasOwn(settingsJob.inputs, "source_image")
    && preset?.img2img?.workflow === settingsJob.workflow
    ? { kind: "source", job_id: settingsJob.id }
    : null;
}

export function sourceThumbnailUrl(source: SourceImageValue): string | null {
  if (source.kind === "upload") return null;
  if (source.kind === "source") return sourceUrl(source.job_id);
  return imageUrl({
    index: source.index,
    url: `/jobs/${encodeURIComponent(source.job_id)}/images/${source.index}`,
  });
}

export function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject(new NoticeError({ key: "generate.source.readFailed" }));
        return;
      }
      const separator = reader.result.indexOf(",");
      if (separator < 0) {
        reject(new NoticeError({ key: "generate.source.readFailed" }));
        return;
      }
      resolve(reader.result.slice(separator + 1));
    };
    reader.onerror = () => reject(new NoticeError({ key: "generate.source.readFailed" }));
    reader.readAsDataURL(file);
  });
}
