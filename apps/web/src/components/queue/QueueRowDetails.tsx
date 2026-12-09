import { useEffect, useState } from "react";
import { Box, Button, Stack, Text } from "@mantine/core";
import { listAlbums, type Album, type Job } from "../../api/client";
import { useI18n } from "../../i18n";
import { useCreateRequests } from "../jobs/CreateRequestsContext";
import { JobParameters } from "../jobs/JobParameters";

/** The names of the albums a job files to: null while they are read, undefined when they could not be. */
function useAlbumNames(ids: readonly string[]): ReadonlyMap<string, string> | null | undefined {
  const [albums, setAlbums] = useState<Album[] | null | undefined>(null);
  const wanted = ids.length > 0;
  useEffect(() => {
    if (!wanted) return;
    let active = true;
    listAlbums().then(
      (loaded) => { if (active) setAlbums(loaded); },
      () => { if (active) setAlbums(undefined); },
    );
    return () => { active = false; };
  }, [wanted]);
  if (!wanted) return new Map();
  return albums ? new Map(albums.map((album) => [album.id, album.name])) : albums;
}

/**
 * What an expanded row of the queue popover shows of a job: its state, when it was created, the albums its
 * images will be filed to, and the settings its record holds, as the viewer shows them. The record keeps the
 * target albums by id alone, so their names are read from the album list when the job has any. Reuse settings is
 * the Create form's request from CreateRequestsContext; an `onReuse` prop wins over it.
 */
export function QueueRowDetails({ job, id, onReuse: reuseOverride }: { job: Job; id: string; onReuse?: (job: Job) => void }) {
  const { t, locale } = useI18n();
  const { onReuse } = useCreateRequests({ onReuse: reuseOverride });
  const targets = job.album_ids ?? [];
  const names = useAlbumNames(targets);
  const created = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(job.created_at));
  const albums = targets.length === 0 ? t("common.none")
    : names === null ? "…"
      : names === undefined ? t("queue.details.albumsUnavailable")
        : targets.map((albumId) => names.get(albumId) ?? t("queue.details.albumGone")).join(t("queue.details.albumSeparator"));
  return (
    <Box id={id} className="studio-queue-popover__details">
      <Stack gap={4}>
        <Text><Text span fw={600}>{t("queue.details.state")}</Text> {job.state === "running" ? t("queue.state.running") : t("queue.state.queued")}</Text>
        <Text><Text span fw={600}>{t("queue.details.created")}</Text> {created}</Text>
        <Text style={{ overflowWrap: "anywhere" }}><Text span fw={600}>{t("queue.details.albums")}</Text> {albums}</Text>
        <JobParameters job={job} />
        {onReuse !== undefined && (
          <Box>
            <Button size="xs" variant="light" onClick={() => onReuse(job)}>{t("viewer.reuse")}</Button>
          </Box>
        )}
      </Stack>
    </Box>
  );
}
