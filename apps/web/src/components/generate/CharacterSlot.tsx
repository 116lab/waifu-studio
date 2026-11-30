import { Badge, Button, Group, NumberInput, Paper, Stack, Text, Textarea, UnstyledButton } from "@mantine/core";
import { IconPencil } from "@tabler/icons-react";
import type { CharacterCard } from "../../api/client";
import { useI18n } from "../../i18n";
import {
  DEFAULT_CHARACTER_WEIGHT,
  MAX_CHARACTER_WEIGHT,
  MIN_CHARACTER_WEIGHT,
} from "../character/slots";
import { ASCII_NUMBER_INPUT } from "./asciiDigits";

type CharacterSlotProps = {
  /** The slot's label, A or B. */
  label: string;
  index: number;
  /** The character in the slot, or undefined while it is empty. */
  card: CharacterCard | undefined;
  /** How many slots are filled, which decides whether an empty slot offers an unsaved character. */
  selectedCount: number;
  /** Whether the card is an unsaved character that lives only in this form. */
  draft: boolean;
  weight: number | string | undefined;
  extra: string | undefined;
  onAddDraft: () => void;
  onEditDraft: (card: CharacterCard) => void;
  onRemove: (id: string) => void;
  onWeightChange: (id: string, value: number | string) => void;
  onExtraChange: (id: string, value: string) => void;
};

/** One of the character row's slots: the empty slot that may offer an unsaved character, or the character in it. */
export function CharacterSlot({
  label, index, card, selectedCount, draft, weight, extra, onAddDraft, onEditDraft, onRemove, onWeightChange, onExtraChange,
}: CharacterSlotProps) {
  const { t } = useI18n();
  if (card === undefined) {
    return (
      <Paper withBorder radius="md" className="generate-panel__character-chip generate-panel__character-slot--empty">
        <Group gap="xs" justify="space-between" align="center" wrap="nowrap">
          <Text size="sm" c="dimmed" data-testid={`character-slot-${label}`}>
            {t("generate.characters.emptySlot", { slot: label })}
          </Text>
          {/* An unsaved character is offered in the slot after a selected one; with none selected Add is the action. */}
          {selectedCount > 0 && index === selectedCount && (
            <Button
              type="button"
              size="compact-xs"
              variant="subtle"
              color="pink"
              onClick={onAddDraft}
              data-testid={`character-add-draft-${label}`}
            >
              {t("character.unsaved")}
            </Button>
          )}
        </Group>
      </Paper>
    );
  }
  // An unsaved character without a name reads “Unsaved character” in the active language.
  const name = card.name.trim() === "" ? t("character.unsaved") : card.name;
  const named = card.name.trim() !== "";
  return (
    <Paper
      withBorder
      radius="md"
      p={4}
      className="generate-panel__character-chip"
      data-testid={`character-slot-${label}`}
    >
      <Stack gap={4}>
      <Group gap="xs" wrap="nowrap" align="center">
        <Text size="sm" fw={600} c="dimmed" pl={6}>{label}</Text>
        {draft ? (
          <UnstyledButton
            type="button"
            aria-label={named
              ? t("generate.characters.editNamedDraft", { name, badge: t("generate.characters.unsavedBadge") })
              : t("generate.characters.editDraft", { name })}
            title={name}
            onClick={() => onEditDraft(card)}
            data-testid={`character-draft-edit-${label}`}
            className="generate-panel__character-draft-edit"
          >
            <IconPencil size={14} aria-hidden="true" style={{ flex: "none" }} />
            <Text size="sm" truncate="end" style={{ minWidth: 0 }}>{name}</Text>
            {named && (
              <Badge size="xs" variant="light" color="gray" style={{ flex: "none", overflow: "visible" }}>
                {t("generate.characters.unsavedBadge")}
              </Badge>
            )}
          </UnstyledButton>
        ) : (
          <Text size="sm" className="generate-panel__character-chip-name" style={{ flex: 1 }}>
            {card.name}
          </Text>
        )}
        <Text size="xs" c="dimmed">{t("generate.characters.weight")}</Text>
        <NumberInput
          size="xs"
          w={84}
          aria-label={t("generate.characters.weightFor", { name })}
          data-testid={`character-weight-${label}`}
          min={MIN_CHARACTER_WEIGHT}
          max={MAX_CHARACTER_WEIGHT}
          step={0.05}
          decimalScale={2}
          value={weight ?? DEFAULT_CHARACTER_WEIGHT}
          {...ASCII_NUMBER_INPUT}
          onChange={(value) => onWeightChange(card.id, value)}
        />
        <Button
          type="button"
          size="compact-sm"
          variant="default"
          className="generate-panel__secondary-button"
          aria-label={t("generate.characters.remove", { name })}
          data-testid="character-chip-remove"
          onClick={() => onRemove(card.id)}
        >
          ×
        </Button>
      </Group>
      {draft && (
        <Text size="xs" c="dimmed" truncate="end" px={6} data-testid={`character-draft-tags-${label}`}>
          {card.prompt_tags || t("character.noTags")}
        </Text>
      )}
      <Textarea
        size="xs"
        autosize
        minRows={1}
        maxRows={3}
        placeholder={t("generate.characters.extraPlaceholder", { slot: label })}
        aria-label={t("generate.characters.extraLabel", { name })}
        data-testid={`character-extra-${label}`}
        value={extra ?? ""}
        onChange={(event) => onExtraChange(card.id, event.currentTarget.value)}
      />
      </Stack>
    </Paper>
  );
}
