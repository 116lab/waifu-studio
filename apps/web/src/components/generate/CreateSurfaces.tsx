import type { Preset } from "../../api/client";
import { LazySurface, OpenAfterMount } from "../ui/LazySurface";
import { LazyCharacterDrawer, LazyMaskEditor } from "../lazySurfaces";
import type { useRetouchState } from "../retouch/useRetouchState";
import type { useLazyDrawer } from "../ui/useLazyDrawer";
import type { useCharacterCast } from "./useCharacterCast";

type Cast = ReturnType<typeof useCharacterCast>;

type CharacterDrawerSurfaceProps = {
  drawer: ReturnType<typeof useLazyDrawer>;
  cast: Pick<Cast,
    | "characters" | "setCharacters" | "charactersLoaded" | "charactersRef" | "selectedCharacterIds" | "setSelectedCharacterIds"
    | "draftToEdit" | "setDraftToEdit" | "freshDraftId" | "loadCurrentCharacters" | "handleCharactersChange"
    | "toggleCharacter" | "clearCharacterSelection" | "addDraft" | "cancelDraftEdit" | "changeDraft" | "replaceDraftWithCard">;
  onUseModelAndSeed: Parameters<typeof LazyCharacterDrawer>[0]["onUseModelAndSeed"];
  currentPrompt: string;
  currentSeed: string;
  currentPreset: string | null;
  presets: Preset[];
};

/** The character drawer the Create form opens, mounted on first use. */
export function CharacterDrawerSurface({ drawer, cast, onUseModelAndSeed, currentPrompt, currentSeed, currentPreset, presets }: CharacterDrawerSurfaceProps) {
  const {
    characters, setCharacters, charactersLoaded, charactersRef, selectedCharacterIds, setSelectedCharacterIds, draftToEdit,
    setDraftToEdit, freshDraftId, loadCurrentCharacters, handleCharactersChange, toggleCharacter, clearCharacterSelection,
    addDraft, cancelDraftEdit, changeDraft, replaceDraftWithCard,
  } = cast;
  return (
    <>
      {drawer.loaded && <LazySurface onFailure={drawer.fail}>
        <OpenAfterMount opened={drawer.opened} opener={drawer.opener.current}>{opened => (
          <LazyCharacterDrawer
            opened={opened}
            onClose={drawer.close}
            onUseModelAndSeed={onUseModelAndSeed}
            onToggleCharacter={toggleCharacter}
            onClearSelection={clearCharacterSelection}
            selectedCharacterIds={selectedCharacterIds}
            initialCharacters={charactersLoaded ? characters : undefined}
            loadCharacters={loadCurrentCharacters}
            onCharactersChange={handleCharactersChange}
            onCharacterUpdated={(updated) => {
              handleCharactersChange(charactersRef.current.map((card) =>
                card.id === updated.id ? updated : card,
              ));
            }}
            onCharacterDeleted={(deletedId) => {
              setSelectedCharacterIds((selected) => selected.filter((id) => id !== deletedId));
            }}
            currentPrompt={currentPrompt}
            currentSeed={currentSeed}
            currentPreset={currentPreset}
            presets={presets}
            onAddDraft={addDraft}
            draftToEdit={draftToEdit}
            onDraftEditorClose={() => { freshDraftId.current = null; setDraftToEdit(null); }}
            onDraftEditorCancel={cancelDraftEdit}
            onDraftChange={changeDraft}
            onDraftSaved={replaceDraftWithCard}
            onCharacterAdded={(card) => {
              // The list never loaded, so it stays unloaded and the next use fetches the whole list.
              charactersRef.current = [card, ...charactersRef.current];
              setCharacters(charactersRef.current);
            }}
          />
        )}</OpenAfterMount>
      </LazySurface>}
    </>
  );
}

type RetouchState = ReturnType<typeof useRetouchState>;

type MaskEditorSurfaceProps = {
  loaded: boolean;
  setLoaded: (loaded: boolean) => void;
  opened: boolean;
  setOpened: (opened: boolean) => void;
  sourceUrl: string | null;
  maskUrl: string | null;
  setMask: RetouchState["setMask"];
};

/** The full-screen mask editor of Retouch, mounted on first use; its open state is the retouch state's. */
export function MaskEditorSurface({ loaded, setLoaded, opened, setOpened, sourceUrl, maskUrl, setMask }: MaskEditorSurfaceProps) {
  return (
    <>
      {loaded && <LazySurface onFailure={() => { setOpened(false); setLoaded(false); }}>
        <OpenAfterMount opened={opened}>{open => (
          <LazyMaskEditor
            opened={open}
            sourceUrl={sourceUrl ?? ""}
            initialMaskUrl={maskUrl}
            onDone={(blob, coverage) => {
              setMask({ kind: "upload", blob, coverage });
              setOpened(false);
            }}
            onCancel={() => {
              setOpened(false);
            }}
          />
        )}</OpenAfterMount>
      </LazySurface>}
    </>
  );
}
