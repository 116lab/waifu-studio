import { useEffect, useRef, useState, type ChangeEvent } from "react";
import "./character-drawer.css";
import { appearanceTagsFromPrompt } from "./cardTags";
import { CHARACTER_SLOT_COUNT } from "./slots";
import { formatNotice, useI18n, type Notice } from "../../i18n";
import { requestError } from "../requestError";
import { MoePalette } from "../palette/MoePalette";
import {
  Badge,
  Button,
  Card,
  Drawer,
  Group,
  Loader,
  Modal,
  Paper,
  ScrollArea,
  Select,
  Stack,
  Text,
  TextInput,
  Textarea,
} from "@mantine/core";
import {
  createCharacter,
  deleteCharacter,
  listAlbums,
  listCharacters,
  updateCharacter,
  type Album,
  type CharacterCard,
  type Preset,
} from "../../api/client";

/** A failed character request: the API's own words, or a translated fallback when it has none. */
export function characterError(error: unknown): Notice {
  return requestError(error, "character.requestFailed");
}

// Prompt tags stay as they are written in every language.
const TAGS_EXAMPLE = "blue hair, short hair, maid, maid headdress, blue eyes";
const CHARACTERS_MARKER = "{characters}";

export type CharacterDrawerProps = {
  opened: boolean;
  onClose: () => void;
  onUseModelAndSeed?: (card: CharacterCard) => void;
  onToggleCharacter?: (id: string) => void;
  onClearSelection?: () => void;
  selectedCharacterIds?: string[];
  initialCharacters?: CharacterCard[];
  loadCharacters?: () => Promise<CharacterCard[]>;
  onCharactersChange?: (cards: CharacterCard[]) => void;
  onCharacterUpdated?: (card: CharacterCard) => void;
  onCharacterDeleted?: (id: string) => void;
  currentPrompt?: string;
  currentSeed?: string;
  currentPreset?: string | null;
  currentAlbumId?: string | null;
  albums?: Album[];
  presets?: Preset[];
  /** Puts an unsaved character in the first empty slot; the picker offers it only when this is given. */
  onAddDraft?: () => void;
  /** An unsaved character to open in the editor; the editor reports through the draft callbacks below. */
  draftToEdit?: CharacterCard | null;
  onDraftEditorClose?: () => void;
  /** The draft editor was left without Done or Save as card; called before onDraftEditorClose. */
  onDraftEditorCancel?: (draftId: string) => void;
  onDraftChange?: (draft: CharacterCard) => void;
  onDraftSaved?: (draftId: string, card: CharacterCard) => void;
  /** A card created before the list was loaded; onCharactersChange would pass a partial list off as the whole one. */
  onCharacterAdded?: (card: CharacterCard) => void;
};

export default function CharacterDrawer({
  opened,
  onClose,
  onUseModelAndSeed = () => {},
  onToggleCharacter = () => {},
  onClearSelection = () => {},
  selectedCharacterIds = [],
  initialCharacters,
  loadCharacters,
  onCharactersChange,
  onCharacterUpdated,
  onCharacterDeleted,
  currentPrompt = "",
  currentSeed = "",
  currentPreset = null,
  currentAlbumId = null,
  albums: passedAlbums = [],
  presets = [],
  onAddDraft,
  draftToEdit = null,
  onDraftEditorClose,
  onDraftEditorCancel,
  onDraftChange,
  onDraftSaved,
  onCharacterAdded,
}: CharacterDrawerProps) {
  const { t } = useI18n();
  const [characters, setCharacters] = useState<CharacterCard[]>(initialCharacters ?? []);
  // Whether `characters` is the whole list, given by the caller or loaded here.
  const [listLoaded, setListLoaded] = useState(initialCharacters !== undefined);
  const [fetchedAlbums, setFetchedAlbums] = useState<Album[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<Notice | null>(null);

  // The album list read again because a card was bound to an album the loaded list lacks: "pending" while it
  // is read, "failed" when it could not be, null until a card needs it. It is read at most once per opening.
  const [recheckedAlbums, setRecheckedAlbums] = useState<Album[] | "pending" | "failed" | null>(null);

  // Counts the openings, so a read that finishes after the drawer was closed or opened again is dropped.
  const openingRef = useRef(0);

  const loadedAlbums = passedAlbums.length > 0 ? passedAlbums : fetchedAlbums;
  const effectiveAlbums = Array.isArray(recheckedAlbums) ? recheckedAlbums : loadedAlbums;

  useEffect(() => {
    if (initialCharacters !== undefined) {
      setCharacters(initialCharacters);
      setListLoaded(true);
    }
  }, [initialCharacters]);

  function publishCharacters(next: CharacterCard[]) {
    setCharacters(next);
    onCharactersChange?.(next);
  }

  // Edit/Create Modal state
  const [modalState, setModalState] = useState<{
    mode: "create" | "edit" | "delete" | "draft";
    character?: CharacterCard;
  } | null>(null);
  const [formName, setFormName] = useState("");
  const [formPromptTags, setFormPromptTags] = useState("");
  const [formSeed, setFormSeed] = useState<string>("");
  const [formPreset, setFormPreset] = useState<string>("");
  const [formAlbumId, setFormAlbumId] = useState<string>("");
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState<Notice | null>(null);

  async function loadData() {
    setLoading(true);
    setError(null);
    try {
      const [cards, albumsList] = await Promise.all([
        loadCharacters?.() ?? listCharacters(),
        passedAlbums.length === 0 ? listAlbums().catch(() => []) : Promise.resolve([]),
      ]);
      publishCharacters(cards);
      setListLoaded(true);
      if (albumsList.length > 0) setFetchedAlbums(albumsList);
    } catch (err) {
      setError(characterError(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    openingRef.current += 1;
    if (opened) {
      setRecheckedAlbums(null);
      void loadData();
    }
  }, [opened]);

  // A card bound to an album the loaded list lacks may be bound to one made after the list was read, in
  // another tab, so the list is read again once before the card is shown as unbound.
  useEffect(() => {
    if (!opened || recheckedAlbums !== null || loadedAlbums.length === 0) return;
    if (!characters.some((card) => card.album_id && !loadedAlbums.some((album) => album.id === card.album_id))) return;
    const opening = openingRef.current;
    setRecheckedAlbums("pending");
    listAlbums().then(
      (albums) => { if (openingRef.current === opening) setRecheckedAlbums(albums); },
      () => { if (openingRef.current === opening) setRecheckedAlbums("failed"); },
    );
  }, [opened, recheckedAlbums, loadedAlbums, characters]);

  function openCreate() {
    setModalState({ mode: "create" });
    setFormName("");
    setFormPromptTags(appearanceTagsFromPrompt(currentPrompt));
    setFormSeed(currentSeed);
    setFormPreset(currentPreset ?? "");
    setFormAlbumId(currentAlbumId ?? "");
    setModalError(null);
  }

  function openEdit(card: CharacterCard) {
    setModalState({ mode: "edit", character: card });
    setFormName(card.name);
    setFormPromptTags(card.prompt_tags);
    setFormSeed(card.seed !== null && card.seed !== undefined ? String(card.seed) : "");
    setFormPreset(card.preset ?? "");
    setFormAlbumId(card.album_id ?? "");
    setModalError(null);
  }

  function openDraft(draft: CharacterCard) {
    setModalState({ mode: "draft", character: draft });
    setFormName(draft.name);
    setFormPromptTags(draft.prompt_tags);
    setFormSeed("");
    setFormPreset("");
    setFormAlbumId("");
    setModalError(null);
  }

  useEffect(() => {
    if (draftToEdit !== null) openDraft(draftToEdit);
  }, [draftToEdit]);

  function closeModal() {
    if (modalState?.mode === "draft") onDraftEditorClose?.();
    setModalState(null);
  }

  function cancelModal() {
    if (modalState?.mode === "draft" && modalState.character !== undefined) onDraftEditorCancel?.(modalState.character.id);
    closeModal();
  }

  /** Keeps the draft's edits in its slot; the name may stay empty until the draft is saved as a card. */
  function applyDraft() {
    if (modalState?.mode !== "draft" || modalState.character === undefined) return;
    const cleanName = formName.trim().normalize("NFC");
    if ([...cleanName].length > 64) {
      setModalError({ key: "character.error.draftNameLength" });
      return;
    }
    onDraftChange?.({ ...modalState.character, name: cleanName, prompt_tags: formPromptTags.trim() });
    closeModal();
  }

  function openDelete(card: CharacterCard) {
    setModalState({ mode: "delete", character: card });
    setModalError(null);
  }

  async function handleSave() {
    if (!modalState) return;
    const cleanName = formName.trim().normalize("NFC");
    const nameCodepoints = [...cleanName].length;
    if (modalState.mode !== "delete" && (nameCodepoints < 1 || nameCodepoints > 64)) {
      setModalError({ key: "character.error.nameLength" });
      return;
    }

    const trimmedSeed = formSeed.trim();
    let validSeed: number | null = null;
    if (modalState.mode !== "delete" && trimmedSeed !== "") {
      if (!/^[0-9]+$/.test(trimmedSeed)) {
        setModalError({ key: "character.error.seedInteger" });
        return;
      }
      const n = Number(trimmedSeed);
      if (n > Number.MAX_SAFE_INTEGER) {
        setModalError({ key: "character.error.seedMax", params: { max: String(Number.MAX_SAFE_INTEGER) } });
        return;
      }
      validSeed = n;
    }

    setModalBusy(true);
    setModalError(null);
    try {
      const validPreset = formPreset.trim() !== "" ? formPreset.trim() : null;
      const validAlbumId = formAlbumId.trim() !== "" ? formAlbumId.trim() : null;

      if (modalState.mode === "create" || modalState.mode === "draft") {
        const created = await createCharacter({
          name: cleanName,
          prompt_tags: formPromptTags.trim(),
          seed: validSeed,
          preset: validPreset,
          album_id: validAlbumId,
        });
        if (listLoaded || onCharacterAdded === undefined) {
          publishCharacters([created, ...characters]);
        } else {
          setCharacters([created, ...characters]);
          onCharacterAdded(created);
        }
        if (modalState.mode === "draft" && modalState.character !== undefined) {
          onDraftSaved?.(modalState.character.id, created);
        }
        closeModal();
      } else if (modalState.mode === "edit" && modalState.character) {
        const updated = await updateCharacter(modalState.character.id, {
          name: cleanName,
          prompt_tags: formPromptTags.trim(),
          seed: validSeed,
          preset: validPreset,
          album_id: validAlbumId,
        });
        publishCharacters(characters.map((c) => (c.id === updated.id ? updated : c)));
        onCharacterUpdated?.(updated);
        setModalState(null);
      } else if (modalState.mode === "delete" && modalState.character) {
        const deletedId = modalState.character.id;
        await deleteCharacter(deletedId);
        publishCharacters(characters.filter((c) => c.id !== deletedId));
        onCharacterDeleted?.(deletedId);
        setModalState(null);
      }
    } catch (err) {
      setModalError(characterError(err));
    } finally {
      setModalBusy(false);
    }
  }

  function resolveAlbumName(id: string | null): string | null {
    if (!id) return null;
    const found = effectiveAlbums.find((a) => a.id === id);
    if (found) return found.name;
    // The api unbinds a card when its album is deleted, so a binding that the albums read again also lack is
    // shown as unbound rather than as an id. Until then, or with nothing loaded or the read failed, nothing
    // says it is gone, and the id stands.
    return Array.isArray(recheckedAlbums) ? null : id;
  }

  return (
    <>
      <Drawer
        opened={opened}
        onClose={onClose}
        title={
          <Group gap="xs">
            <Text fw={700} size="lg">
              ✨ {t("character.title")}
            </Text>
            <Badge variant="light" size="sm" color="pink">
              {characters.length}
            </Badge>
          </Group>
        }
        position="right"
        size="md"
        transitionProps={{ duration: 0 }}
        closeButtonProps={{ "aria-label": t("common.close") }}
        data-testid="character-drawer"
        classNames={{ root: "generate-panel__touch-targets" }}
      >
        <Stack gap="md" style={{ height: "calc(100vh - 80px)" }}>
          <Button
            variant="filled"
            color="pink"
            fullWidth
            onClick={openCreate}
            disabled={modalBusy}
            data-testid="btn-create-character"
          >
            {t("character.new")}
          </Button>
          {onAddDraft !== undefined && (
            <Stack gap={4}>
              <Button
                variant="light"
                color="pink"
                fullWidth
                onClick={onAddDraft}
                disabled={modalBusy || selectedCharacterIds.length >= CHARACTER_SLOT_COUNT}
                data-testid="btn-add-draft-character"
              >
                {t("character.unsaved")}
              </Button>
              <Text size="xs" c="dimmed">{t("character.draftHint")}</Text>
            </Stack>
          )}

          <Group justify="space-between" align="center">
            <Text size="sm" data-testid="character-selection-count">
              {t("common.selectedCount", { count: selectedCharacterIds.length })}
            </Text>
            <Button
              type="button"
              size="xs"
              variant="subtle"
              onClick={onClearSelection}
              disabled={selectedCharacterIds.length === 0 || modalBusy}
              data-testid="btn-clear-character-selection"
            >
              {t("common.clearSelection")}
            </Button>
          </Group>
          {selectedCharacterIds.length >= CHARACTER_SLOT_COUNT && (
            <Text size="xs" c="dimmed" role="status">{t("character.slotsFull", { count: CHARACTER_SLOT_COUNT })}</Text>
          )}

          {loading && (
            <Group justify="center" py="md" data-testid="character-drawer-loader">
              <Loader size="sm" color="pink" />
            </Group>
          )}

          {error && (
            <Paper p="xs" withBorder c="red" role="alert" data-testid="character-drawer-error">
              <Group justify="space-between" align="center">
                <Text size="sm">{formatNotice(t, error)}</Text>
                <Button
                  size="xs"
                  variant="subtle"
                  color="red"
                  onClick={() => void loadData()}
                  data-testid="btn-retry-characters"
                >
                  {t("common.retry")}
                </Button>
              </Group>
            </Paper>
          )}

          {characters.length === 0 && !loading && !error && (
            <Paper p="xl" withBorder radius="md" style={{ textAlign: "center" }}>
              <Text c="dimmed" size="sm">
                {t("character.empty")}
              </Text>
            </Paper>
          )}

          <ScrollArea style={{ flex: 1 }}>
            <Stack gap="sm">
              {characters.map((card) => {
                const isSelected = selectedCharacterIds.includes(card.id);
                const selectionFull = selectedCharacterIds.length >= CHARACTER_SLOT_COUNT && !isSelected;
                const boundAlbum = resolveAlbumName(card.album_id ?? null);

                return (
                  <Card
                    key={card.id}
                    withBorder
                    padding="sm"
                    radius="md"
                    style={{
                      borderColor: isSelected ? "var(--mantine-color-pink-5)" : undefined,
                      backgroundColor: isSelected
                        ? "rgba(255, 105, 180, 0.05)"
                        : undefined,
                    }}
                    data-testid={`character-card-${card.id}`}
                  >
                    <Button
                      type="button"
                      fullWidth
                      variant="subtle"
                      color="gray"
                      disabled={modalBusy || selectionFull}
                      onClick={() => onToggleCharacter(card.id)}
                      aria-pressed={isSelected}
                      data-testid={`character-toggle-${card.id}`}
                      className="character-drawer__toggle"
                      style={{ height: "auto", padding: 0 }}
                    >
                      <Stack gap={4} style={{ width: "100%", padding: "8px" }}>
                        <Group justify="space-between" wrap="nowrap">
                          {/* The button's label does not wrap, so the name asks for it, and the badge keeps its full width beside it. */}
                          <Text fw={700} size="md" style={{ minWidth: 0, whiteSpace: "normal", overflowWrap: "anywhere" }} data-testid={`character-name-${card.id}`}>{card.name}</Text>
                          {isSelected && <Badge color="pink" size="xs" style={{ flexShrink: 0 }}>{t("common.selected")}</Badge>}
                        </Group>
                        <Text size="xs" c="dimmed" lineClamp={1} data-testid={`character-tags-${card.id}`}>
                          {card.prompt_tags || t("character.noTags")}
                        </Text>
                        <Group gap="xs" wrap="wrap">
                          <Badge size="xs" variant="outline" color="violet">{t("character.badge.model", { name: card.preset ?? t("common.none") })}</Badge>
                          <Badge size="xs" variant="outline" color="blue">{t("character.badge.seed", { seed: card.seed === null || card.seed === undefined ? t("character.randomSeed") : String(card.seed) })}</Badge>
                          <Badge size="xs" variant="outline" color="cyan">{t("character.badge.album", { name: boundAlbum ?? t("common.none") })}</Badge>
                        </Group>
                      </Stack>
                    </Button>

                    <Group justify="space-between" align="center" mt="xs" wrap="wrap">
                      <Group gap={4}>
                        <Button
                          size="xs"
                          variant="subtle"
                          color="gray"
                          disabled={modalBusy}
                          onClick={() => openEdit(card)}
                          data-testid={`btn-edit-character-${card.id}`}
                        >
                          {t("common.edit")}
                        </Button>
                        <Button
                          size="xs"
                          variant="subtle"
                          color="red"
                          disabled={modalBusy}
                          onClick={() => openDelete(card)}
                          data-testid={`btn-delete-character-${card.id}`}
                        >
                          {t("common.delete")}
                        </Button>
                      </Group>
                      <Button
                        size="xs"
                        variant="light"
                        disabled={modalBusy}
                        onClick={() => onUseModelAndSeed(card)}
                        data-testid={`btn-use-model-seed-${card.id}`}
                      >
                        {t("character.useModelAndSeed")}
                      </Button>
                    </Group>
                  </Card>
                );
              })}
            </Stack>
          </ScrollArea>
        </Stack>
      </Drawer>

      {/* Create / Edit / Delete Modal */}
      <Modal
        opened={modalState !== null}
        onClose={() => !modalBusy && cancelModal()}
        withCloseButton={!modalBusy}
        closeOnClickOutside={!modalBusy}
        closeOnEscape={!modalBusy}
        title={
          modalState?.mode === "create"
            ? t("character.modal.new")
            : modalState?.mode === "edit"
              ? t("character.modal.edit")
              : modalState?.mode === "draft"
                ? t("character.unsaved")
                : t("character.modal.delete")
        }
        size={modalState?.mode === "delete" ? "md" : "lg"}
        transitionProps={{ duration: 0 }}
        data-testid="character-modal"
        classNames={{ root: "generate-panel__touch-targets" }}
      >
        {modalState?.mode === "delete" ? (
          <Stack gap="md">
            <Text size="sm">
              {t("character.deleteBody", { name: modalState.character?.name ?? "" })}
            </Text>
            {modalError && <Text c="red" size="xs" role="alert">{formatNotice(t, modalError)}</Text>}
            <Group justify="flex-end" gap="sm">
              <Button
                variant="default"
                onClick={cancelModal}
                disabled={modalBusy}
              >
                {t("common.cancel")}
              </Button>
              <Button
                color="red"
                onClick={handleSave}
                loading={modalBusy}
                data-testid="btn-confirm-delete-character"
              >
                {t("common.delete")}
              </Button>
            </Group>
          </Stack>
        ) : (
          <Stack gap="sm">
            <TextInput
              label={t("character.name")}
              placeholder={modalState?.mode === "draft" ? t("character.unsaved") : t("character.namePlaceholder")}
              description={modalState?.mode === "draft" ? t("character.nameOptional") : undefined}
              required={modalState?.mode !== "draft"}
              value={formName}
              onChange={(e: ChangeEvent<HTMLInputElement>) => setFormName(e.currentTarget.value)}
              disabled={modalBusy}
              data-testid="input-character-name"
            />
            <Textarea
              label={t("character.tags")}
              description={modalState?.mode === "create"
                ? t("character.tagsFromPrompt", { marker: CHARACTERS_MARKER })
                : modalState?.mode === "draft"
                  ? t("character.tagsDraft")
                  : undefined}
              placeholder={t("character.tagsPlaceholder", { tags: TAGS_EXAMPLE })}
              minRows={3}
              value={formPromptTags}
              onChange={(e: ChangeEvent<HTMLTextAreaElement>) => setFormPromptTags(e.currentTarget.value)}
              disabled={modalBusy}
              data-testid="input-character-prompt"
            />
            <Stack gap={4} data-testid="character-palette">
              <Text size="sm" fw={500}>{t("character.attributes")}</Text>
              <Text size="xs" c="dimmed">{t("character.attributesHint")}</Text>
              {modalState?.mode !== undefined && (
                <MoePalette prompt={formPromptTags} onChange={setFormPromptTags} embedded />
              )}
            </Stack>
            {modalState?.mode !== "draft" && (
              <>
                <TextInput
                  label={t("character.seed")}
                  placeholder={t("character.seedPlaceholder")}
                  value={formSeed}
                  onChange={(e: ChangeEvent<HTMLInputElement>) => setFormSeed(e.currentTarget.value)}
                  disabled={modalBusy}
                  data-testid="input-character-seed"
                />
                <Select
                  label={t("character.preset")}
                  placeholder={t("character.presetPlaceholder")}
                  clearable
                  searchable
                  comboboxProps={{ floatingStrategy: "fixed" }}
                  value={formPreset || null}
                  onChange={(val: string | null) => setFormPreset(val ?? "")}
                  data={presets.map((p) => ({ value: p.name, label: p.name }))}
                  disabled={modalBusy}
                  data-testid="input-character-preset"
                />
                <Select
                  label={t("character.album")}
                  placeholder={t("character.albumPlaceholder")}
                  clearable
                  searchable
                  comboboxProps={{ floatingStrategy: "fixed" }}
                  value={formAlbumId || null}
                  onChange={(val: string | null) => setFormAlbumId(val ?? "")}
                  data={effectiveAlbums.map((a) => ({ value: a.id, label: a.name }))}
                  disabled={modalBusy}
                  data-testid="input-character-album"
                />
              </>
            )}

            {modalError && (
              <Text c="red" size="xs" role="alert" data-testid="character-modal-error">
                {formatNotice(t, modalError)}
              </Text>
            )}

            <Group justify="flex-end" gap="sm" mt="md">
              <Button
                variant="default"
                onClick={cancelModal}
                disabled={modalBusy}
              >
                {t("common.cancel")}
              </Button>
              {modalState?.mode === "draft" ? (
                <>
                  <Button
                    variant="light"
                    color="pink"
                    onClick={handleSave}
                    loading={modalBusy}
                    data-testid="btn-save-draft-as-card"
                  >
                    {t("character.saveAsCard")}
                  </Button>
                  <Button
                    color="pink"
                    onClick={applyDraft}
                    disabled={modalBusy}
                    data-testid="btn-apply-draft"
                  >
                    {t("character.done")}
                  </Button>
                </>
              ) : (
                <Button
                  color="pink"
                  onClick={handleSave}
                  loading={modalBusy}
                  data-testid="btn-save-character"
                >
                  {modalState?.mode === "create" ? t("character.save") : t("common.saveChanges")}
                </Button>
              )}
            </Group>
          </Stack>
        )}
      </Modal>
    </>
  );
}
