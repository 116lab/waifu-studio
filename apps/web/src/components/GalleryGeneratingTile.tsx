import { memo, type MouseEvent } from "react";
import { Badge, Box, Card, Center, Group, Text, UnstyledButton } from "@mantine/core";
import type { Job } from "../api/client";
import { useI18n } from "../i18n";
import GalleryTileMenu from "./GalleryTileMenu";
import { jobSelectionKey, jobStateLabel } from "./galleryKeys";
import { tilePromptLine } from "./jobRecipe";
import { preloadGalleryImageViewer } from "./lazySurfaces";

interface GeneratingTileProps {
  job: Job;
  /** A gallery action is under way, which disables the tile. */
  busy: boolean;
  /** Selection mode, or some tile is selected: a press then belongs to the selection, which this tile is not part of. */
  selecting: boolean;
  /** Opens the viewer on the job; one identity for the gallery's life, reading the gallery's state as it is when called. */
  onOpen: (job: Job) => void;
}

/**
 * A queued or running job's tile in the Generating row: no checkbox, no image and no actions beyond
 * Open. Memoised, so a poll that changes a few jobs renders only their tiles, not the whole row.
 */
export const GeneratingTile = memo(function GeneratingTile({ job, busy, selecting, onOpen }: GeneratingTileProps) {
  const { t } = useI18n();
  const key = jobSelectionKey(job.id);
  const state = jobStateLabel(job.state, t);
  // The name starts with what the tile shows: the job id and its state, then the preset and the typed prompt cut
  // to its first characters; the title keeps the whole.
  const { line: promptLine, whole: promptWhole } = tilePromptLine(job, t("gallery.tile.promptSeparator"));
  const name = promptLine === "" ? t("gallery.tile.viewJob", { job: job.id, state })
    : t("gallery.tile.viewJobWith", { job: job.id, state, details: promptLine });
  return <Box className="gallery-tile" data-selected={false} data-tile-key={key}>
    <UnstyledButton disabled={busy} className="gallery-tile-action" aria-label={name}
      onMouseEnter={preloadGalleryImageViewer} onFocus={preloadGalleryImageViewer}
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        if (!selecting && !event.ctrlKey && !event.metaKey && !event.shiftKey) onOpen(job);
      }} style={{ width: "100%" }}>
      <Card withBorder radius="md" padding="sm" h="100%">
        {/* The placeholder draws its label from data-label, so the button's text is the caption its name starts
            with; the caption repeats the state. A running job's placeholder moves. */}
        <Center className="gallery-tile-image" data-state={job.state} style={{ borderRadius: "var(--mantine-radius-sm)", background: "var(--mantine-color-dark-6)" }}>
          <Badge color="blue" variant="light" size="sm"><span className="gallery-tile-drawn" data-label={state} /></Badge>
        </Center>
        <Group justify="space-between" mt="sm" wrap="nowrap" className="gallery-tile-caption"><Text fw={600} truncate>{job.id}</Text><Text c="dimmed" size="xs">{state}</Text></Group>
        {promptLine !== "" && <Text c="dimmed" size="xs" truncate="end" title={promptWhole} className="gallery-tile-prompt">{promptLine}</Text>}
      </Card>
    </UnstyledButton>
    <GalleryTileMenu label={t("gallery.tile.moreJob", { job: job.id })}
      actions={[{ key: "open", label: t("gallery.tile.menu.open"), disabled: busy, onClick: () => onOpen(job) }]} />
  </Box>;
});
