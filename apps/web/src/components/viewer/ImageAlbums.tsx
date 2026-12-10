import { useEffect, useRef, useState } from "react";
import { Chip, Group, Stack, Text } from "@mantine/core";
import { ApiError, getJobAlbums, addAlbumItem, removeAlbumItem, type Album, type Job } from "../../api/client";
import { requestError } from "../requestError";
import { formatNotice, useI18n, type Notice } from "../../i18n/index";
import "./image-albums.css";

export default function ImageAlbums({ job, albums, imageIndex, onChanged, focusFirst = false, onFocused }: {
  job: Job; albums: Album[]; imageIndex?: number; onChanged: (albumId: string, change: { imageIndex: number; added: boolean; filed: boolean }) => void;
  /** Focus the first chip as soon as it can take focus, once its memberships have loaded. */
  focusFirst?: boolean;
  onFocused?: () => void;
}) {
  const { t } = useI18n();
  const [memberships, setMemberships] = useState<Awaited<ReturnType<typeof getJobAlbums>>>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Notice | null>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const chip = chipsRef.current?.querySelector<HTMLInputElement>("input");
    if (!focusFirst || !chip || loading || busy) return;
    chip.focus();
    onFocused?.();
  }, [focusFirst, loading, busy]);
  useEffect(() => {
    let active = true;
    setLoading(true); setError(null);
    void getJobAlbums(job.id).then(value => { if (active) setMemberships(value); })
      .catch(error => { if (active) setError(requestError(error, "albums.requestFailed")); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [job.id]);
  // A chip is unavailable while the memberships load and while a change is under way. It says so by
  // aria-disabled and its look, not the disabled attribute, so a chip that holds keyboard focus keeps it
  // through the request: a browser drops focus from a control that becomes disabled. A change asked
  // for meanwhile is ignored.
  async function change(albumId: string, index: number, adding: boolean) {
    if (loading || busy) return;
    const previous = memberships;
    const next = adding ? [...previous, { album_id: albumId, image_index: index }] : previous.filter(m => m.album_id !== albumId || m.image_index !== index);
    // Whether the image is still in any album once this change is made.
    const filed = next.some(m => m.image_index === index);
    setMemberships(next);
    setBusy(true); setError(null);
    try {
      if (adding) await addAlbumItem(albumId, job.id, index);
      else await removeAlbumItem(albumId, job.id, index);
      onChanged(albumId, { imageIndex: index, added: adding, filed });
    } catch (error) {
      if (!adding && error instanceof ApiError && error.status === 404) onChanged(albumId, { imageIndex: index, added: false, filed });
      else { setMemberships(previous); setError(requestError(error, "albums.requestFailed")); }
    } finally { setBusy(false); }
  }
  return <Stack ref={chipsRef} aria-label={t("albums.image.label")}>
    {error && <Text role="alert" c="red">{formatNotice(t, error)}</Text>}
    {job.images.filter(image => imageIndex === undefined || image.index === imageIndex).map(image => <Stack key={image.index} gap="xs">
      <Text>{t("albums.image.heading", { image: image.index + 1 })}</Text>
      <Group>{albums.map(album => <Chip key={album.id} aria-label={t("albums.image.chip", { album: album.name, image: image.index + 1 })} className="image-albums__chip" aria-disabled={loading || busy || undefined} checked={memberships.some(m => m.album_id === album.id && m.image_index === image.index)} onChange={checked => void change(album.id, image.index, checked)}>{album.name}</Chip>)}</Group>
    </Stack>)}
  </Stack>;
}
