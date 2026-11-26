import { useRef, useState } from "react";
import { listCharacters, type CharacterCard } from "../../api/client";
import type { Notice } from "../../i18n";
import { preloadCharacterDrawer } from "../lazySurfaces";
import {
  CHARACTER_SLOT_COUNT,
  DEFAULT_CHARACTER_WEIGHT,
  newDraftCharacter,
  normalizeCharacterWeight,
  type CharacterSlot,
} from "../character/slots";
import type { PromptEntry } from "../tags/promptPackEntries";
import { resolveSlotGroups } from "../tags/targetSelection";
import { useLatestState } from "./useLatestState";

type CharacterCastOptions = {
  /** The groups the slots' ids resolve against when the cast is read at submit. */
  tagGroups: PromptEntry[];
  setCharacterDrawerLoaded: (loaded: boolean) => void;
  setRemovedCardNote: (note: Notice | null) => void;
};

/**
 * The cast on the form: the saved characters, the unsaved ones the slots hold, the order they stand in and each one's
 * weight, extra tags and groups. It holds state and the actions on it only, so every effect that reads it stays in the panel.
 */
export function useCharacterCast({ tagGroups, setCharacterDrawerLoaded, setRemovedCardNote }: CharacterCastOptions) {
  const [characters, setCharacters] = useState<CharacterCard[]>([]);
  const [charactersLoaded, setCharactersLoaded] = useState(false);
  const charactersRef = useRef<CharacterCard[]>([]);
  const charactersLoadedRef = useRef(false);
  const charactersLoadRef = useRef<Promise<CharacterCard[]> | null>(null);
  const [selectedCharacterIds, setSelectedCharacterIds, selectedCharacterIdsRef] = useLatestState<string[]>([]);
  // Unsaved characters held by the slots; they live only in this form and are selected by id like cards.
  const [drafts, setDrafts] = useState<CharacterCard[]>([]);
  const [draftToEdit, setDraftToEdit] = useState<CharacterCard | null>(null);
  // The draft that was just added and has not yet been through Done or Save as card.
  const freshDraftId = useRef<string | null>(null);
  const [characterWeights, setCharacterWeights] = useState<Record<string, number | string>>({});
  const [characterExtras, setCharacterExtras, characterExtrasRef] = useLatestState<Record<string, string>>({});
  const [characterGroupIds, setCharacterGroupIds] = useState<Record<string, string[]>>({});

  charactersRef.current = characters;
  charactersLoadedRef.current = charactersLoaded;

  function loadCurrentCharacters(): Promise<CharacterCard[]> {
    if (charactersLoadedRef.current) return Promise.resolve(charactersRef.current);
    if (charactersLoadRef.current !== null) return charactersLoadRef.current;
    const request = listCharacters()
      .then((loaded) => {
        charactersRef.current = loaded;
        charactersLoadedRef.current = true;
        setCharacters(loaded);
        setCharactersLoaded(true);
        return loaded;
      })
      .finally(() => {
        if (charactersLoadRef.current === request) charactersLoadRef.current = null;
      });
    charactersLoadRef.current = request;
    return request;
  }
  function handleCharactersChange(updated: CharacterCard[]) {
    charactersRef.current = updated;
    charactersLoadedRef.current = true;
    setCharacters(updated);
    setCharactersLoaded(true);
  }

  function toggleCharacter(id: string) {
    if (selectedCharacterIds.includes(id)) {
      const removedDraft = drafts.find((draft) => draft.id === id);
      const removed = removedDraft ?? characters.find((card) => card.id === id);
      const hadOwnSettings = normalizeCharacterWeight(characterWeights[id]) !== DEFAULT_CHARACTER_WEIGHT
        || (characterExtras[id] ?? "").trim() !== ""
        || (characterGroupIds[id] ?? []).length > 0;
      setRemovedCardNote(removedDraft !== undefined
        ? removedDraft.prompt_tags.trim() !== "" || hadOwnSettings
          ? {
              key: "generate.characters.draftRemoved",
              params: { name: removedDraft.name.trim() === "" ? { key: "character.unsaved" } : removedDraft.name },
            }
          : null
        : removed !== undefined && hadOwnSettings
          ? { key: "generate.characters.cardRemoved", params: { name: removed.name } }
          : null);
      if (removedDraft !== undefined) setDrafts((list) => list.filter((draft) => draft.id !== id));
    }
    if (!selectedCharacterIds.includes(id) && selectedCharacterIds.length < CHARACTER_SLOT_COUNT) {
      setRemovedCardNote(null);
      setCharacterWeights((weights) => ({ ...weights, [id]: DEFAULT_CHARACTER_WEIGHT }));
      setCharacterExtras((extras) => ({ ...extras, [id]: "" }));
      setCharacterGroupIds((lists) => ({ ...lists, [id]: [] }));
    }
    setSelectedCharacterIds((selected) => {
      if (selected.includes(id)) return selected.filter((selectedId) => selectedId !== id);
      if (selected.length >= CHARACTER_SLOT_COUNT) return selected;
      return [...selected, id];
    });
  }

  function swapCharacters() {
    setSelectedCharacterIds((selected) => [...selected].reverse());
  }

  function clearCharacterSelection() {
    setSelectedCharacterIds([]);
    setDrafts([]);
  }

  /** Puts a new unsaved character in the first empty slot and opens it in the character editor. */
  function addDraft() {
    if (selectedCharacterIds.length >= CHARACTER_SLOT_COUNT) return;
    preloadCharacterDrawer();
    setCharacterDrawerLoaded(true);
    const draft = newDraftCharacter(`draft-${crypto.randomUUID()}`);
    setDrafts((list) => [...list, draft]);
    toggleCharacter(draft.id);
    freshDraftId.current = draft.id;
    setDraftToEdit(draft);
  }

  function editDraft(draft: CharacterCard) {
    preloadCharacterDrawer();
    setCharacterDrawerLoaded(true);
    setDraftToEdit(draft);
  }

  /** Cancelling a just-added draft that holds nothing takes it out of its slot again. */
  function cancelDraftEdit(draftId: string) {
    const fresh = freshDraftId.current === draftId;
    freshDraftId.current = null;
    const draft = drafts.find((candidate) => candidate.id === draftId);
    const holdsNothing = draft !== undefined
      && draft.name.trim() === ""
      && draft.prompt_tags.trim() === ""
      && normalizeCharacterWeight(characterWeights[draftId]) === DEFAULT_CHARACTER_WEIGHT
      && (characterExtras[draftId] ?? "").trim() === ""
      && (characterGroupIds[draftId] ?? []).length === 0;
    if (fresh && holdsNothing && selectedCharacterIds.includes(draftId)) toggleCharacter(draftId);
  }

  function changeDraft(updated: CharacterCard) {
    setDrafts((list) => list.map((draft) => (draft.id === updated.id ? updated : draft)));
  }

  /** A draft saved as a card: the slot now holds the card and keeps the draft's weight, extra tags and groups. */
  function replaceDraftWithCard(draftId: string, card: CharacterCard) {
    const moveKey = <T,>(record: Record<string, T>): Record<string, T> => {
      if (!Object.hasOwn(record, draftId)) return record;
      const { [draftId]: value, ...rest } = record;
      return { ...rest, [card.id]: value as T };
    };
    setCharacterWeights(moveKey);
    setCharacterExtras(moveKey);
    setCharacterGroupIds(moveKey);
    setSelectedCharacterIds((selected) => selected.map((id) => (id === draftId ? card.id : id)));
    setDrafts((list) => list.filter((draft) => draft.id !== draftId));
  }

  function characterSlots(cards: CharacterCard[]): CharacterSlot[] {
    return cards.map((card) => ({
      card,
      weight: normalizeCharacterWeight(characterWeights[card.id]),
      extra: characterExtras[card.id] ?? "",
      groups: resolveSlotGroups(characterGroupIds[card.id] ?? [], tagGroups),
      ...(drafts.some((draft) => draft.id === card.id) ? { draft: true } : {}),
    }));
  }

  /** The slots on the form at submit time, and the albums their cards are bound to; a draft has no album. */
  function castAtSubmit(): { slotsAtSubmit: CharacterSlot[]; targetAlbumIds: string[] } {
    const cards = selectedCharacterIds
      .map((id) => charactersRef.current.find((card) => card.id === id) ?? drafts.find((draft) => draft.id === id))
      .filter((card): card is CharacterCard => card !== undefined);
    const targetAlbumIds = [...new Set(
      cards
        .map((card) => card.album_id)
        .filter((albumId): albumId is string => albumId !== null && albumId !== ""),
    )];
    return { slotsAtSubmit: characterSlots(cards), targetAlbumIds };
  }

  return {
    characters,
    setCharacters,
    charactersLoaded,
    charactersRef,
    selectedCharacterIds,
    setSelectedCharacterIds,
    selectedCharacterIdsRef,
    drafts,
    setDrafts,
    draftToEdit,
    setDraftToEdit,
    freshDraftId,
    characterWeights,
    setCharacterWeights,
    characterExtras,
    setCharacterExtras,
    characterExtrasRef,
    characterGroupIds,
    setCharacterGroupIds,
    loadCurrentCharacters,
    handleCharactersChange,
    toggleCharacter,
    swapCharacters,
    clearCharacterSelection,
    addDraft,
    editDraft,
    cancelDraftEdit,
    changeDraft,
    replaceDraftWithCard,
    castAtSubmit,
  };
}
