import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { Button, Image, Slider, Stack, Text } from "@mantine/core";
import type { Preset } from "../../api/client";
import { useI18n, type MessageKey } from "../../i18n";
import type { ImageSource } from "../jobs/CreateRequestsContext";

const MAX_SOURCE_IMAGE_BYTES = 8 * 1024 * 1024;
const ACCEPTED_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

type Img2Img = NonNullable<Preset["img2img"]>;

export type ImageSourceReference = ImageSource;
export type EarlierSourceReference = { kind: "source"; job_id: string };
export type SourceImageReference = ImageSourceReference | EarlierSourceReference;
export type SourceImageValue = { kind: "upload"; file: File } | SourceImageReference;

type SourceImageFieldProps = {
  img2img: Img2Img;
  source: SourceImageValue | null;
  thumbnailUrl: string | null;
  onSourceChange: (source: SourceImageValue | null) => void;
  denoise: number;
  onDenoiseChange: (value: number) => void;
};

export function SourceImageField({
  img2img,
  source,
  thumbnailUrl,
  onSourceChange,
  denoise,
  onDenoiseChange,
}: SourceImageFieldProps) {
  const { t } = useI18n();
  const [error, setError] = useState<MessageKey | null>(null);
  const [preview, setPreview] = useState<{ file: File; url: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const file = source?.kind === "upload" ? source.file : null;

  useEffect(() => {
    if (file === null) {
      setPreview(null);
      return;
    }

    const url = URL.createObjectURL(file);
    setPreview({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const previewUrl = preview?.file === file ? preview.url : null;

  function selectFile(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.currentTarget.files?.[0] ?? null;
    if (selected === null) {
      setError(null);
      onSourceChange(null);
      return;
    }
    if (!ACCEPTED_TYPES.has(selected.type)) {
      onSourceChange(null);
      setError("generate.source.type");
      return;
    }
    if (selected.size > MAX_SOURCE_IMAGE_BYTES) {
      onSourceChange(null);
      setError("generate.source.size");
      return;
    }

    setError(null);
    onSourceChange({ kind: "upload", file: selected });
  }

  function removeFile() {
    if (inputRef.current !== null) inputRef.current.value = "";
    setError(null);
    onSourceChange(null);
  }

  return (
    <Stack gap={6} aria-label={t("viewer.sourceImage")}>
      <Text size="sm" fw={600}>{t("viewer.sourceImage")}</Text>
      <input
        ref={inputRef}
        id="source-image"
        type="file"
        accept="image/png,image/jpeg,image/webp"
        aria-label={t("generate.source.file")}
        onChange={selectFile}
      />
      {error !== null && <Text role="alert" c="red" size="sm">{t(error)}</Text>}
      {source !== null && (
        <Stack gap={6}>
          {file !== null && previewUrl !== null && (
            <Image src={previewUrl} alt={t("generate.source.chosen")} w={160} h={160} fit="cover" />
          )}
          {file === null && thumbnailUrl !== null && (
            <Image src={thumbnailUrl} alt={t("generate.source.preview")} w={160} h={160} fit="cover" />
          )}
          <Button type="button" variant="light" onClick={removeFile}>
            {t("generate.source.remove")}
          </Button>
          <Slider
            aria-label={t("generate.source.denoise")}
            min={img2img.denoise.min ?? 0}
            max={img2img.denoise.max ?? 1}
            step={0.05}
            value={denoise}
            onChange={onDenoiseChange}
          />
          <Text size="xs" c="dimmed">{t("generate.source.outputSize")}</Text>
        </Stack>
      )}
    </Stack>
  );
}
