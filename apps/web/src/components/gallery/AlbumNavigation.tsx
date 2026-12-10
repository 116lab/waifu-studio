import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Box, Button, Group, Menu, Modal, Stack, Text, TextInput, UnstyledButton } from "@mantine/core";
import { IconDots, IconPhoto, IconPlus } from "@tabler/icons-react";
import { createAlbum, renameAlbum, deleteAlbum, thumbnailUrl, type Album } from "../../api/client";
import { formatNotice, useI18n, type Notice } from "../../i18n/index";
import { requestError } from "../requestError";
import ThumbnailImage from "./ThumbnailImage";
import { ConfirmDialog } from "../ui/ConfirmDialog";
import { StatusBlock } from "../ui/StatusBlock";

// How far, in CSS pixels, the album options button may lie from where it was when its menu opened
// before a scroll counts as having moved it.
const MENU_ANCHOR_SLOP = 2;

/** The thumbnail size a cover is asked for: a card is under 16rem wide, so this holds twice the density. */
const COVER_THUMBNAIL = 512;

/** The gallery's views, the tabs of the row at its top; Trash is reached from the row's menu. */
export type GalleryView = "favorites" | "all" | "albums" | "unfiled";
const TABS: readonly GalleryView[] = ["favorites", "all", "albums", "unfiled"];

/** The control `step` places before or after `from` among the tabbable controls of its album region. */
function tabbableNeighbour(from: HTMLElement, step: 1 | -1): HTMLElement | null {
  const region = from.closest("[data-album-scope]");
  if (region === null) return null;
  const tabbable = Array.from(region.querySelectorAll<HTMLElement>("a[href], button, input, select, textarea, [tabindex]"))
    .filter(element => element.tabIndex >= 0 && !element.matches(":disabled"));
  const index = tabbable.indexOf(from);
  return index < 0 ? null : tabbable[index + step] ?? null;
}

/** Brings a chosen or focused tab wholly into view: on a phone the row of tabs scrolls sideways inside itself. */
function reveal(event: { currentTarget: HTMLElement }) {
  event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** The name a view goes by in the tabs and in the way back from Trash. */
export function viewLabel(view: GalleryView, t: ReturnType<typeof useI18n>["t"]): string {
  return view === "favorites" ? t("albums.favorites") : view === "all" ? t("albums.allJobs") : view === "albums" ? t("albums.label") : t("albums.unfiled");
}

type ViewTabsProps = {
  /** The tab that is current; none while Trash shows. */
  view: GalleryView | null;
  trashSelected: boolean;
  trashCount: number;
  onSelect: (view: GalleryView) => void;
  onSelectTrash: () => void;
};

/**
 * The one row of views at the top of the gallery: Favorites, All jobs, Albums and Unfiled, with Trash in
 * the menu beside them. The tabs scroll sideways inside their own row where they do not fit; the menu
 * stays put. A view is a place, so the tabs are navigation with `aria-current`, not a tab list that
 * would need a panel for each.
 */
export function ViewTabs({ view, trashSelected, trashCount, onSelect, onSelectTrash }: ViewTabsProps) {
  const { t } = useI18n();
  const scroller = useRef<HTMLDivElement>(null);
  // Which edges of the row hide tabs, so the row fades there: its scrollbar is hidden and a tab that
  // does not fit would otherwise leave no sign that the row scrolls.
  const [hidden, setHidden] = useState({ start: false, end: false });
  const measure = () => {
    const row = scroller.current;
    if (row === null) return;
    const start = row.scrollLeft > 1;
    const end = row.scrollLeft + row.clientWidth < row.scrollWidth - 1;
    setHidden(current => current.start === start && current.end === end ? current : { start, end });
  };
  // Every render, since a language change or a tab's count changes the row's width; a resize of the row too.
  useLayoutEffect(measure);
  useEffect(() => {
    const row = scroller.current;
    if (row === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, []);
  return <nav aria-label={t("albums.views")} className="gallery-view-tabs">
    <div ref={scroller} className="gallery-view-tabs__scroller" onScroll={measure}
      data-fade-start={hidden.start || undefined} data-fade-end={hidden.end || undefined}>
      {TABS.map(tab => <Button key={tab} className={`gallery-nav-item gallery-view-tab gallery-view-tab--${tab}`} variant={view === tab ? "light" : "subtle"}
        aria-current={view === tab ? "true" : undefined} onFocus={reveal} onClick={event => { reveal(event); onSelect(tab); }}>
        <span>{viewLabel(tab, t)}</span>
      </Button>)}
    </div>
    <Menu position="bottom-end" shadow="md" withinPortal transitionProps={{ duration: 0 }}>
      <Menu.Target>
        <Button variant={trashSelected ? "light" : "subtle"} className="gallery-view-more" aria-label={t("albums.moreViews")}>
          <IconDots size={18} aria-hidden="true" />
        </Button>
      </Menu.Target>
      <Menu.Dropdown className="gallery-view-menu">
        <Menu.Item aria-current={trashSelected ? "true" : undefined} onClick={onSelectTrash}>{t("albums.trash", { count: trashCount })}</Menu.Item>
      </Menu.Dropdown>
    </Menu>
  </nav>;
}

/** What the album editor does for a card's or the header's menu. */
export type AlbumEditor = {
  dialog: ReactNode;
  create: () => void;
  rename: (album: Album) => void;
  remove: (album: Album) => void;
};

type AlbumEditorOptions = {
  onChanged: () => void;
  /** An album the dialog just created. */
  onCreated?: (album: Album) => void;
  /** A deleted album, so the gallery can leave it if it was open. */
  onDeleted?: (album: Album) => void;
  onStartCreate?: () => void;
  onCancelCreate?: () => void;
  /** Counts up each time something else, such as an Add to album picker, asks for the New album dialog. */
  createRequested?: number;
  /** The control of the album page whose option buttons' dialogs hand focus to when an album is deleted. */
  optionButton: (albumId: string) => HTMLElement | null;
};

/**
 * The dialogs of New album, Rename and Delete album. It is mounted whichever view shows, as an Add to
 * album picker can ask for New album anywhere.
 */
export function useAlbumEditor({ onChanged, onCreated, onDeleted, onStartCreate, onCancelCreate, createRequested = 0, optionButton }: AlbumEditorOptions): AlbumEditor {
  const { t } = useI18n();
  const [editing, setEditing] = useState<{ action: "create" | "rename" | "delete"; album?: Album } | null>(null);
  const [name, setName] = useState("");
  const [error, setError] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const lastCreateRequest = useRef(createRequested);
  // Rename and Delete open from a menu item that is gone by the time their dialog closes, so the
  // dialog hands focus back to the album's options button instead; after a delete the button is gone
  // too, and focus goes to New album, the first card of the page.
  const focusAfterEditing = useRef<(() => HTMLElement | null) | null>(null);
  useEffect(() => {
    if (editing !== null || focusAfterEditing.current === null) return;
    const target = focusAfterEditing.current();
    focusAfterEditing.current = null;
    if (target?.isConnected) target.focus();
  }, [editing]);
  function open(action: "create" | "rename" | "delete", album?: Album, requested = false) {
    if (action === "create" && !requested) onStartCreate?.();
    focusAfterEditing.current = album === undefined ? null : () => optionButton(album.id);
    setEditing({ action, album });
    setName(album?.name ?? "");
    setError(null);
  }
  useEffect(() => {
    if (createRequested === lastCreateRequest.current) return;
    lastCreateRequest.current = createRequested;
    open("create", undefined, true);
  }, [createRequested]);
  async function save() {
    if (!editing || busy) return;
    const trimmed = name.trim();
    if (editing.action !== "delete" && (Array.from(trimmed).length < 1 || Array.from(trimmed).length > 64)) {
      setError({ key: "albums.dialog.nameLength" });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (editing.action === "create") {
        onCreated?.(await createAlbum({ name: trimmed }));
      } else if (editing.action === "rename") {
        await renameAlbum(editing.album!.id, { name: trimmed });
      } else {
        await deleteAlbum(editing.album!.id);
        onDeleted?.(editing.album!);
        focusAfterEditing.current = () => document.querySelector<HTMLElement>("[data-album-new]");
      }
      setEditing(null);
      onChanged();
    } catch (failure) {
      setError(requestError(failure, "albums.requestFailed"));
    } finally {
      setBusy(false);
    }
  }
  const closeEditing = () => {
    if (editing?.action === "create") onCancelCreate?.();
    setEditing(null);
  };
  const failure = error && <Text role="alert" c="red">{formatNotice(t, error)}</Text>;
  const dialog = <>
    <Modal opened={editing !== null && editing.action !== "delete"} returnFocus={focusAfterEditing.current === null} closeButtonProps={{ "aria-label": t("common.close") }}
      onClose={() => { if (!busy) closeEditing(); }}
      title={editing?.action === "rename" ? t("albums.dialog.renameTitle") : t("albums.dialog.newTitle")}
      transitionProps={{ duration: 0 }} centered>
      <Stack>
        <TextInput label={t("albums.dialog.name")} value={name} onChange={event => setName(event.currentTarget.value)} disabled={busy} />
        {failure}
        <Group justify="flex-end">
          <Button variant="default" disabled={busy} onClick={closeEditing}>{t("common.cancel")}</Button>
          <Button disabled={busy} onClick={() => void save()}>{t("albums.dialog.save")}</Button>
        </Group>
      </Stack>
    </Modal>
    <ConfirmDialog opened={editing?.action === "delete"} returnFocus={focusAfterEditing.current === null} onClose={closeEditing} busy={busy}
      title={t("albums.dialog.deleteTitle")} body={t("albums.dialog.deleteBody")}
      confirmLabel={t("albums.delete")} confirmColor="red" onConfirm={save}>
      {failure}
    </ConfirmDialog>
  </>;
  return { dialog, create: () => open("create"), rename: album => open("rename", album), remove: album => open("delete", album) };
}

/**
 * An album's options menu, Rename and Delete album. It renders in a portal, so a scrolling box
 * around the button cannot clip it, and closes when a scroll or a resize moves its button away.
 */
function AlbumOptionsMenu({ album, editor, buttons }: { album: Album; editor: AlbumEditor; buttons: Map<string, HTMLButtonElement> }) {
  const { t } = useI18n();
  const [opened, setOpened] = useState(false);
  const button = useRef<HTMLButtonElement | null>(null);
  // Set when the menu closes for a reason other than a choice in it, so the menu does not move focus.
  const closingQuietly = useRef(false);
  function closeQuietly() {
    closingQuietly.current = true;
    setOpened(false);
  }
  // Where the button was when the menu opened. A tap opens the menu while the button is still pressed,
  // and Mantine's :active style then shifts it down by 0.0625rem (1 px), so a button counts as moved
  // only beyond MENU_ANCHOR_SLOP.
  const anchor = useRef<{ x: number; y: number } | null>(null);
  // The menu is drawn in a portal, so a scroll of the page that moves its button, or a resize, would
  // leave it detached from the button; it closes instead, leaving focus alone. A scroll event can arrive
  // a frame after the scroll that brought the button into view before it was pressed, so a scroll that
  // has not moved the button since the menu opened, such as one inside the menu, is not a reason.
  useEffect(() => {
    if (!opened) return;
    const close = (event: Event) => {
      if (event.type === "scroll") {
        const rect = button.current?.getBoundingClientRect();
        const origin = anchor.current;
        if (rect !== undefined && origin !== null && Math.abs(rect.x - origin.x) < MENU_ANCHOR_SLOP && Math.abs(rect.y - origin.y) < MENU_ANCHOR_SLOP) return;
      }
      closeQuietly();
    };
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [opened]);
  const label = t("albums.options", { name: album.name });
  return <Menu opened={opened} onChange={next => {
    closingQuietly.current = false;
    const rect = button.current?.getBoundingClientRect();
    anchor.current = next && rect !== undefined ? { x: rect.x, y: rect.y } : null;
    setOpened(next);
  }} returnFocus={!closingQuietly.current}
    position="bottom-end" shadow="md" withinPortal transitionProps={{ duration: 0 }}>
    <Menu.Target>
      <Button variant="subtle" aria-label={label} className="gallery-album-options" ref={element => {
        button.current = element;
        if (element === null) buttons.delete(album.id);
        else buttons.set(album.id, element);
      }}>⋯</Button>
    </Menu.Target>
    {/* Tab and Shift+Tab close the menu and move on from its button, as in the WAI-ARIA menu
        button pattern, instead of the focus trap keeping them inside it. */}
    <Menu.Dropdown aria-label={label} className="gallery-album-menu" onKeyDown={event => {
      if (event.key !== "Tab") return;
      event.preventDefault();
      event.nativeEvent.stopPropagation();
      const from = button.current;
      const next = from === null ? null : tabbableNeighbour(from, event.shiftKey ? -1 : 1);
      closeQuietly();
      (next ?? from)?.focus();
    }}>
      <Menu.Item onClick={() => editor.rename(album)}>{t("albums.rename")}</Menu.Item>
      <Menu.Item color="red" onClick={() => editor.remove(album)}>{t("albums.delete")}</Menu.Item>
    </Menu.Dropdown>
  </Menu>;
}

type AlbumCardsProps = {
  albums: Album[];
  editor: AlbumEditor;
  /** The options buttons by album id, shared with the editor, which hands focus back to one. */
  buttons: Map<string, HTMLButtonElement>;
  onOpen: (album: Album) => void;
  loadError: Notice | null;
  onRetry: () => void;
};

/**
 * The Albums page: each album as a card with its cover, name and image count, New album first so the
 * cards that follow never push it out of reach. A card opens its album; its options menu is a
 * sibling of the card's button, never inside it.
 */
export function AlbumCards({ albums, editor, buttons, onOpen, loadError, onRetry }: AlbumCardsProps) {
  const { t } = useI18n();
  return <Stack gap="md" data-album-scope className="gallery-album-page">
    {loadError && <Group>
      <Text role="alert" c="red">{formatNotice(t, { key: "albums.unavailable", params: { error: loadError } })}</Text>
      <Button onClick={onRetry}>{t("common.retry")}</Button>
    </Group>}
    <Box role="region" aria-label={t("albums.cards.label")} className="gallery-album-cards">
      <UnstyledButton data-album-new className="gallery-album-card gallery-album-card--new" onClick={editor.create}>
        <span className="gallery-album-card__cover" aria-hidden="true"><IconPlus size={28} /></span>
        <Text fw={600} size="sm" className="gallery-album-card__name">{t("albums.new")}</Text>
      </UnstyledButton>
      {albums.map(album => <Box key={album.id} className="gallery-album-card" data-album-id={album.id}>
        <UnstyledButton className="gallery-album-card__open" onClick={() => onOpen(album)}>
          <span className="gallery-album-card__cover">
            {album.cover
              ? <ThumbnailImage src={thumbnailUrl(album.cover.thumbnail_url, COVER_THUMBNAIL)} alt="" fit="cover" className="gallery-album-card__image" />
              : <IconPhoto size={32} aria-hidden="true" />}
          </span>
          <Text fw={600} size="sm" truncate title={album.name} className="gallery-album-card__name">{album.name}</Text>
          <Text size="xs" c="dimmed" className="gallery-album-card__count">{t("albums.cards.count", { count: album.item_count })}</Text>
        </UnstyledButton>
        <Box className="gallery-album-card__options"><AlbumOptionsMenu album={album} editor={editor} buttons={buttons} /></Box>
      </Box>)}
    </Box>
    {albums.length === 0 && loadError === null && <StatusBlock kind="empty">{t("albums.cards.empty")}</StatusBlock>}
  </Stack>;
}

/**
 * Above an open album's grid: "Albums › name", where Albums goes back to the cards, with the
 * album's own options menu. The name is the page's current location and ends in an ellipsis when long.
 */
export function AlbumHeader({ album, name, editor, buttons, loadError, onRetry, onBack }: {
  album: Album | undefined; name: string; editor: AlbumEditor; buttons: Map<string, HTMLButtonElement>;
  /** The album list's load failure, which the open album shows too: its name and menu come from that list. */
  loadError: Notice | null; onRetry: () => void; onBack: () => void;
}) {
  const { t } = useI18n();
  return <Stack gap="xs" data-album-scope>
    <Group className="gallery-album-header" justify="space-between" wrap="nowrap" gap="xs">
      <nav aria-label={t("albums.breadcrumb")} className="gallery-breadcrumb">
        <Button variant="subtle" size="compact-md" className="gallery-breadcrumb__root" onClick={onBack}>{t("albums.label")}</Button>
        <span aria-hidden="true" className="gallery-breadcrumb__separator">{t("albums.breadcrumb.separator")}</span>
        {/* Focusable by script, for where focus goes after the card that opened the album is gone. */}
        <Text fw={600} aria-current="page" tabIndex={-1} truncate title={name} className="gallery-breadcrumb__name">{name}</Text>
      </nav>
      {album !== undefined && <AlbumOptionsMenu album={album} editor={editor} buttons={buttons} />}
    </Group>
    {loadError && <Group>
      <Text role="alert" c="red">{formatNotice(t, { key: "albums.unavailable", params: { error: loadError } })}</Text>
      <Button onClick={onRetry}>{t("common.retry")}</Button>
    </Group>}
  </Stack>;
}
