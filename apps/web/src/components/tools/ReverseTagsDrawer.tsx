import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import {
  ActionIcon,
  Alert,
  Button,
  Drawer,
  FileButton,
  Group,
  Image,
  Loader,
  Paper,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { IconCopy, IconPlus } from "@tabler/icons-react";
import { analyzeTags, ApiError, type TagAnalysis, type TagScore } from "../../api/client";
import { formatNotice, NoticeError, useI18n, type Locale, type Notice } from "../../i18n/index";
import { apiErrorNotice, requestError } from "../requestError";
import { useCreateRequests } from "../jobs/CreateRequestsContext";
import { copiedTag, promptTag, promptTags, RATING_ORDER, tagsPrompt } from "./reverseTags";
import { StatusBlock } from "../ui/StatusBlock";

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const ACCEPT = "image/png,image/jpeg,image/webp";
const ACCEPTED_TYPES = new Set(ACCEPT.split(","));
const wrapAnywhere = { overflowWrap: "anywhere" as const, flex: 1, minWidth: 0 };

// The api analyzes one image at a time and a cancelled analysis runs to its end, so the
// image chosen last is sent again while it is busy: every second, at most 15 times.
export const BUSY_RETRY_MS = 1000;
export const BUSY_RETRIES = 15;

type Analysis =
  | { kind: "idle" }
  | { kind: "analyzing" }
  | { kind: "retrying" }
  | { kind: "done"; result: TagAnalysis }
  | { kind: "unavailable"; folder: boolean; reason: Notice | undefined }
  // `retry` is the image whose analysis failed after it was sent, so that it can be sent again.
  | { kind: "error"; error: Notice; retry?: File };

/** Busy by its code, or by a bare 429 such as the gateway's own refusal. */
function isBusy(error: unknown): boolean {
  return error instanceof ApiError && (error.code === "tagger_busy" || error.status === 429);
}

/** Resolves true after `ms`, or false at once when the signal aborts. */
function wait(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve(true);
    }, ms);
    function stop() {
      clearTimeout(timer);
      resolve(false);
    }
    signal.addEventListener("abort", stop, { once: true });
  });
}

function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const separator = typeof reader.result === "string" ? reader.result.indexOf(",") : -1;
      if (typeof reader.result !== "string" || separator < 0) {
        reject(new NoticeError({ key: "reverseTags.readFailed" }));
        return;
      }
      resolve(reader.result.slice(separator + 1));
    };
    reader.onerror = () => reject(new NoticeError({ key: "reverseTags.readFailed" }));
    reader.readAsDataURL(file);
  });
}

function percent(score: number, locale: Locale): string {
  return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 }).format(score);
}

function TagList({
  title,
  tags,
  onCopy,
}: {
  title: string;
  tags: TagScore[];
  onCopy: (tag: string) => void;
}) {
  const { t, locale } = useI18n();
  const headingId = useId();
  return (
    <Stack component="section" gap={4} aria-labelledby={headingId}>
      <Title order={3} size="h5" id={headingId}>{title}</Title>
      {tags.length === 0 ? (
        <Text size="sm" c="dimmed">{t("reverseTags.noTags")}</Text>
      ) : (
        <Stack component="ul" gap={2} className="studio-reverse-tags__list">
          {tags.map((item) => {
            const tag = promptTag(item.tag);
            return (
              <Group component="li" key={item.tag} gap="xs" wrap="nowrap" data-tag={item.tag}>
                <Text size="sm" style={wrapAnywhere}>{tag}</Text>
                <Text size="sm" c="dimmed" className="studio-reverse-tags__score">{percent(item.score, locale)}</Text>
                <ActionIcon variant="subtle" color="gray" size={36} aria-label={t("reverseTags.copyTag", { tag })}
                  onClick={() => onCopy(item.tag)}>
                  <IconCopy size={16} aria-hidden="true" />
                </ActionIcon>
              </Group>
            );
          })}
        </Stack>
      )}
    </Stack>
  );
}

export default function ReverseTagsDrawer({ opened, onClose }: {
  opened: boolean;
  onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const { onAddTags } = useCreateRequests();
  const [analysis, setAnalysis] = useState<Analysis>({ kind: "idle" });
  const [retrying, setRetrying] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  // What the status says: that the tags were found, then what was copied.
  const [announced, setAnnounced] = useState<Notice | null>(null);
  // A new key per Add press, so pressing the same Add again replaces the status text and is read again.
  const [announcedPress, setAnnouncedPress] = useState(0);
  const [copyError, setCopyError] = useState<Notice | null>(null);
  const [dragging, setDragging] = useState(false);
  const latest = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const resetFile = useRef<() => void>(null);
  const ratingId = useId();

  useEffect(() => {
    if (preview === null) return;
    return () => URL.revokeObjectURL(preview);
  }, [preview]);

  // An analysis still under way when the drawer goes is no longer wanted.
  useEffect(() => () => pending.current?.abort(), []);

  // The layout keeps the drawer mounted, so closing it is when the tool is put away: the
  // analysis under way is cancelled and its answer ignored, the preview is let go, and the
  // drawer opens empty again rather than with tags whose image is gone.
  useEffect(() => {
    if (opened) return;
    latest.current += 1;
    pending.current?.abort();
    pending.current = null;
    setPreview(null);
    setAnalysis({ kind: "idle" });
    setRetrying(false);
    setAnnounced(null);
    setCopyError(null);
    setDragging(false);
  }, [opened]);

  // `again` is a Retry of the image that failed: the error stays on the page, so Retry keeps focus, and the
  // status says "Analyzing…" until the answer replaces it.
  async function analyze(file: File | null, again = false) {
    resetFile.current?.();
    if (file === null) return;
    // Only the image chosen last is analyzed: an earlier request is cancelled, and its
    // answer or error, should one still arrive, is not shown.
    const request = ++latest.current;
    pending.current?.abort();
    pending.current = null;
    setAnnounced(null);
    setCopyError(null);
    setRetrying(again);
    if (!ACCEPTED_TYPES.has(file.type) || file.size > MAX_IMAGE_BYTES) {
      setPreview(null);
      setAnalysis({ kind: "error", error: { key: ACCEPTED_TYPES.has(file.type) ? "reverseTags.size" : "reverseTags.type" } });
      return;
    }
    if (!again) {
      setPreview(URL.createObjectURL(file));
      setAnalysis({ kind: "analyzing" });
    }
    const controller = new AbortController();
    pending.current = controller;
    try {
      const data = await readFileBase64(file);
      if (request !== latest.current) return;
      let result: TagAnalysis;
      for (let retries = 0; ; retries += 1) {
        try {
          result = await analyzeTags(data, controller.signal);
          break;
        } catch (error) {
          if (request !== latest.current || !isBusy(error) || retries >= BUSY_RETRIES) throw error;
        }
        if (!again) setAnalysis({ kind: "retrying" });
        // A new image or closing the drawer aborts the wait, and nothing more is sent.
        if (!(await wait(BUSY_RETRY_MS, controller.signal)) || request !== latest.current) return;
      }
      if (request !== latest.current) return;
      setAnalysis({ kind: "done", result });
      setAnnounced({ key: "reverseTags.found", params: { count: result.character.length + result.general.length } });
    } catch (error) {
      if (request !== latest.current) return;
      if (error instanceof ApiError && (error.code === "tagger_unavailable" || error.code === "tagger_folder_unavailable")) {
        setAnalysis({ kind: "unavailable", folder: error.code === "tagger_folder_unavailable", reason: apiErrorNotice(error) });
      } else if (isBusy(error)) {
        setAnalysis({ kind: "error", error: { key: "apiError.tagger_busy" }, retry: file });
      } else {
        setAnalysis({ kind: "error", error: requestError(error, "reverseTags.failed"), retry: file });
      }
    } finally {
      if (pending.current === controller) pending.current = null;
      if (request === latest.current) setRetrying(false);
    }
  }

  async function copy(text: string, done: Notice) {
    setAnnounced(null);
    setCopyError(null);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(text);
      setAnnounced(done);
    } catch {
      setCopyError({ key: "reverseTags.copyBlocked" });
    }
  }

  function drop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    void analyze(event.dataTransfer.files[0] ?? null);
  }

  const result = analysis.kind === "done" ? analysis.result : null;
  const noTags = result !== null && result.character.length + result.general.length === 0;

  // The form is neither opened nor focused: the tags wait in it, and the drawer stays open with its result.
  function addTo(field: "prompt" | "negative", analyzed: TagAnalysis) {
    setCopyError(null);
    onAddTags?.({ field, tags: promptTags(analyzed) });
    setAnnouncedPress((press) => press + 1);
    setAnnounced({ key: field === "prompt" ? "reverseTags.addedToPrompt" : "reverseTags.addedToNegative" });
  }

  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      title={t("reverseTags.title")}
      position="right"
      closeButtonProps={{ "aria-label": t("common.close") }}
      size="lg"
      classNames={{ root: "ws-touch-targets" }}
      transitionProps={{ duration: 0 }}
      data-testid="reverse-tags-drawer"
    >
      <Stack gap="md">
        <Text size="sm">{t("reverseTags.intro")}</Text>
        <Paper
          withBorder
          p="md"
          role="group"
          aria-label={t("reverseTags.dropZone")}
          data-dragging={dragging || undefined}
          className="studio-reverse-tags__drop"
          onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={drop}
        >
          <Group gap="sm" wrap="wrap">
            <FileButton onChange={(file) => void analyze(file)} accept={ACCEPT} resetRef={resetFile}>
              {(props) => <Button {...props} variant="light">{t("reverseTags.choose")}</Button>}
            </FileButton>
            <Text size="sm" c="dimmed">{t("reverseTags.drop")}</Text>
          </Group>
        </Paper>

        {preview !== null && (
          <Image src={preview} alt={t("reverseTags.preview")} maw={240} mah={240} fit="contain" radius="sm" />
        )}

        <div aria-live="polite" role="status">
          {(analysis.kind === "analyzing" || analysis.kind === "retrying" || retrying) && (
            <Group gap="xs">
              <Loader size="sm" aria-hidden="true" />
              <Text size="sm">{t(analysis.kind === "retrying" ? "reverseTags.retrying" : "reverseTags.analyzing")}</Text>
            </Group>
          )}
          {analysis.kind !== "analyzing" && analysis.kind !== "retrying" && !retrying && announced !== null && <Text key={announcedPress} size="sm">{formatNotice(t, announced)}</Text>}
        </div>
        {copyError !== null && <Text size="sm" c="red" role="alert">{formatNotice(t, copyError)}</Text>}

        {analysis.kind === "unavailable" && (
          <Alert color="yellow" data-testid="reverse-tags-unavailable"
            title={t(analysis.folder ? "reverseTags.folder.title" : "reverseTags.unavailable.title")}>
            <Text size="sm">{t(analysis.folder ? "reverseTags.folder.body" : "reverseTags.unavailable.body")}</Text>
            {analysis.reason !== undefined && <Text size="sm" c="dimmed" style={{ overflowWrap: "anywhere" }}>{formatNotice(t, analysis.reason)}</Text>}
          </Alert>
        )}
        {analysis.kind === "error" && (
          <StatusBlock kind="error" size="sm" retrying={retrying} onRetry={analysis.retry === undefined ? undefined : () => void analyze(analysis.retry!, true)}>{formatNotice(t, analysis.error)}</StatusBlock>
        )}

        {result !== null && (
          <Stack gap="md" data-testid="reverse-tags-result">
            <Group justify="space-between" gap="xs" wrap="wrap">
              <Text size="sm" c="dimmed" style={{ overflowWrap: "anywhere" }}>{t("reverseTags.model", { model: result.model })}</Text>
              <Group gap="xs" wrap="wrap">
                <Button leftSection={<IconCopy size={16} aria-hidden="true" />}
                  disabled={noTags}
                  onClick={() => void copy(tagsPrompt(result), { key: "reverseTags.copiedAll" })}>
                  {t("reverseTags.copyAll")}
                </Button>
                {onAddTags !== undefined && (
                  <>
                    <Button variant="light" leftSection={<IconPlus size={16} aria-hidden="true" />} disabled={noTags}
                      onClick={() => addTo("prompt", result)}>
                      {t("reverseTags.addToPrompt")}
                    </Button>
                    <Button variant="light" leftSection={<IconPlus size={16} aria-hidden="true" />} disabled={noTags}
                      onClick={() => addTo("negative", result)}>
                      {t("reverseTags.addToNegative")}
                    </Button>
                  </>
                )}
              </Group>
            </Group>
            <TagList title={t("reverseTags.characters")} tags={result.character}
              onCopy={(tag) => void copy(copiedTag(tag), { key: "reverseTags.copiedTag", params: { tag: promptTag(tag) } })} />
            <TagList title={t("reverseTags.general")} tags={result.general}
              onCopy={(tag) => void copy(copiedTag(tag), { key: "reverseTags.copiedTag", params: { tag: promptTag(tag) } })} />
            <Stack component="section" gap={4} aria-labelledby={ratingId}>
              <Title order={3} size="h5" id={ratingId}>{t("reverseTags.rating")}</Title>
              <Stack component="ul" gap={2} className="studio-reverse-tags__list">
                {RATING_ORDER.map((rating) => (
                  <Group component="li" key={rating} gap="xs" wrap="nowrap" data-rating={rating}>
                    <Text size="sm" style={wrapAnywhere}>{t(`reverseTags.rating.${rating}`)}</Text>
                    <Text size="sm" c="dimmed" className="studio-reverse-tags__score">{percent(result.rating[rating], locale)}</Text>
                  </Group>
                ))}
              </Stack>
            </Stack>
          </Stack>
        )}
      </Stack>
    </Drawer>
  );
}
