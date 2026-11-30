import { Button, Group, SegmentedControl, Stack, Text } from "@mantine/core";
import type { CharacterCard } from "../../api/client";
import { formatNotice, useI18n, type Notice } from "../../i18n";
import { preloadCharacterDrawer } from "../lazySurfaces";
import { CHARACTERS_MARKER } from "../character/promptMarker";
import { CHARACTER_SLOT_COUNT, CHARACTER_SLOT_LABELS } from "../character/slots";
import type { RetouchMode } from "../retouch/useRetouchState";
import { CharacterSlot } from "./CharacterSlot";
import { FieldHint } from "./FieldHint";

type CharacterSlotsRowProps = {
  mode: RetouchMode;
  /** The characters in the slots, in order, cards and unsaved ones alike. */
  selectedCharacters: CharacterCard[];
  isDraft: (card: CharacterCard) => boolean;
  /** The id the row's hints take, so that Add can name the one that shows. */
  guidanceId: string;
  characterWeights: Record<string, number | string>;
  setCharacterWeights: (update: (weights: Record<string, number | string>) => Record<string, number | string>) => void;
  characterExtras: Record<string, string>;
  setCharacterExtras: (update: (extras: Record<string, string>) => Record<string, string>) => void;
  characterLayout: "blend" | "side_by_side";
  setCharacterLayout: (layout: "blend" | "side_by_side") => void;
  sideBySideActive: boolean;
  sideBySideBlocked: boolean;
  openCharacterDrawer: (opener: HTMLElement) => void;
  addDraft: () => void;
  editDraft: (draft: CharacterCard) => void;
  toggleCharacter: (id: string) => void;
  swapCharacters: () => void;
  removedCardNote: Notice | null;
};

/** The Characters row: Add, the two slots, and, with both filled, the layout control and Swap A and B. */
export function CharacterSlotsRow({
  mode, selectedCharacters, isDraft, guidanceId, characterWeights, setCharacterWeights, characterExtras, setCharacterExtras,
  characterLayout, setCharacterLayout, sideBySideActive, sideBySideBlocked, openCharacterDrawer, addDraft, editDraft,
  toggleCharacter, swapCharacters, removedCardNote,
}: CharacterSlotsRowProps) {
  const { t } = useI18n();
  // What the two characters' layout does. Retouch has no layout control, so there the (?) is about the characters.
  const layoutHint = (
    <FieldHint label={t(mode === "create" ? "generate.characters.layout" : "generate.characters.title")} testId="character-layout-hint">
      {sideBySideActive
        ? t("generate.characters.sideBySideHint")
        : t(mode === "create" ? "generate.characters.blendHintCreate" : "generate.characters.blendHint", { marker: CHARACTERS_MARKER })}
    </FieldHint>
  );
  return (
    <Stack gap={6} data-testid="character-selection-row" className="generate-panel__characters generate-panel__section">
      <Group justify="space-between" align="center" wrap="nowrap">
        <Group gap="xs" wrap="nowrap" align="baseline">
          <Text className="generate-panel__heading">{t("generate.characters.title")} <Text span c="dimmed" fw={400} size="xs">{t("generate.characters.optional")}</Text></Text>
          <Text size="xs" c="dimmed" data-testid="character-count">{selectedCharacters.length}/{CHARACTER_SLOT_COUNT}</Text>
        </Group>
        <Button
          type="button"
          size="compact-sm"
          variant="default"
          className="generate-panel__secondary-button"
          aria-describedby={selectedCharacters.length === 0
            ? `${guidanceId}-add`
            : selectedCharacters.length < CHARACTER_SLOT_COUNT ? `${guidanceId}-hint` : undefined}
          onMouseEnter={preloadCharacterDrawer}
          onFocus={preloadCharacterDrawer}
          onClick={(event) => openCharacterDrawer(event.currentTarget)}
          data-testid="btn-open-character-drawer"
        >
          {t("generate.characters.add")}
        </Button>
        {selectedCharacters.length === 0 && (
          // Add's description while no hint is visible; once the hint shows, Add points at it so it is read once.
          <span id={`${guidanceId}-add`} hidden data-testid="character-add-description">
            {t(mode === "create" ? "generate.characters.twoHintCreate" : "generate.characters.twoHint")}
          </span>
        )}
      </Group>
      <Stack gap={6} data-testid="character-slots">
        {CHARACTER_SLOT_LABELS.map((label, index) => {
          const card = selectedCharacters[index];
          return (
            <CharacterSlot
              key={card === undefined ? label : card.id}
              label={label}
              index={index}
              card={card}
              selectedCount={selectedCharacters.length}
              draft={card !== undefined && isDraft(card)}
              weight={card === undefined ? undefined : characterWeights[card.id]}
              extra={card === undefined ? undefined : characterExtras[card.id]}
              onAddDraft={addDraft}
              onEditDraft={editDraft}
              onRemove={toggleCharacter}
              onWeightChange={(id, value) => setCharacterWeights((weights) => ({ ...weights, [id]: value }))}
              onExtraChange={(id, value) => setCharacterExtras((extras) => ({ ...extras, [id]: value }))}
            />
          );
        })}
      </Stack>
      {selectedCharacters.length > 0 && selectedCharacters.length < CHARACTER_SLOT_COUNT && (
        <Text size="xs" c="dimmed" id={`${guidanceId}-hint`} data-testid="character-second-hint">
          {[
            ...(selectedCharacters.length === 1 ? [t("generate.characters.weightHint")] : []),
            t(mode === "create" ? "generate.characters.twoHintCreate" : "generate.characters.twoHint"),
          ].join(t("common.sentenceSeparator"))}
        </Text>
      )}
      {selectedCharacters.length >= CHARACTER_SLOT_COUNT && (
        <Stack gap={6}>
          <Group gap="xs" wrap="wrap" align="center">
            {/* The (?) stays beside what it explains: the layout control in Create, Swap A and B in Retouch, which has none,
                so the row wraps between the two groups and never leaves the (?) alone on a line. */}
            {mode === "create" && (
              <Group gap={4} wrap="nowrap" align="center" data-testid="character-layout-group">
                <SegmentedControl
                  size="xs"
                  aria-label={t("generate.characters.layout")}
                  data-testid="character-layout"
                  value={characterLayout}
                  onChange={(value) => setCharacterLayout(value as "blend" | "side_by_side")}
                  data={[
                    { value: "blend", label: t("generate.characters.blend") },
                    { value: "side_by_side", label: t("generate.characters.sideBySide"), disabled: sideBySideBlocked },
                  ]}
                />
                {layoutHint}
              </Group>
            )}
            <Group gap={4} wrap="nowrap" align="center">
              <Button
                type="button"
                size="compact-sm"
                variant="default"
                className="generate-panel__secondary-button"
                onClick={swapCharacters}
                data-testid="character-swap"
              >
                {t("generate.characters.swap")}
              </Button>
              {mode !== "create" && layoutHint}
            </Group>
          </Group>
          {/* Why Side by side cannot be used is what the viewer needs to act on, so it stays in sight. */}
          {mode === "create" && sideBySideBlocked && (
            <Text size="xs" c="dimmed" data-testid="character-layout-blocked">
              {characterLayout === "side_by_side"
                ? t("generate.characters.sideBySideBlocked")
                : t("generate.characters.blendBlocked")}
            </Text>
          )}
        </Stack>
      )}
      {removedCardNote !== null && (
        <Text size="xs" c="dimmed" role="status" data-testid="character-removed-note">{formatNotice(t, removedCardNote)}</Text>
      )}
    </Stack>
  );
}
