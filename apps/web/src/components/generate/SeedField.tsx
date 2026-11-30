import { Button, Group, SegmentedControl, Stack, TextInput } from "@mantine/core";
import { useI18n, type MessageKey } from "../../i18n";
import { asciiDigitHandlers } from "./asciiDigits";
import { FieldHint, HIDDEN_DESCRIPTION, HintedField } from "./FieldHint";

export type SeedMode = "random" | "fixed";

/** The field's own strings; the Seed field's when a field gives none, the Variation seed's otherwise. */
export type SeedFieldMessages = {
  mode: MessageKey;
  label: MessageKey;
  description: MessageKey;
  lastUsed: MessageKey;
  enter: MessageKey;
  randomize: MessageKey;
};

const SEED_MESSAGES: SeedFieldMessages = {
  mode: "generate.seed.mode",
  label: "generate.seed.label",
  description: "generate.seed.description",
  lastUsed: "generate.seed.lastUsed",
  enter: "generate.seed.enter",
  randomize: "generate.seed.randomize",
};

type SeedFieldProps = {
  value: string;
  mode: SeedMode;
  onChange: (value: string) => void;
  onModeChange: (mode: SeedMode) => void;
  onRandomize: () => void;
  /** The input's id and form name; "seed" as the Seed field has them. */
  id?: string;
  messages?: SeedFieldMessages;
};

export function SeedField({
  value,
  mode,
  onChange,
  onModeChange,
  onRandomize,
  id = "seed",
  messages = SEED_MESSAGES,
}: SeedFieldProps) {
  const { t } = useI18n();
  return (
    <Stack gap={6}>
      <SegmentedControl
        aria-label={t(messages.mode)}
        value={mode}
        onChange={(value) => onModeChange(value as SeedMode)}
        data={[
          { value: "random", label: t("generate.seed.random") },
          { value: "fixed", label: t("generate.seed.fixed") },
        ]}
        fullWidth
      />
      <Group align="end" gap="xs" wrap="nowrap">
        <HintedField style={{ flex: 1 }}>
          <FieldHint label={t(messages.label)} descriptionId={`${id}-description`}>{t(messages.description)}</FieldHint>
          <TextInput
            id={id}
            name={id}
            type="text"
            inputMode="numeric"
            label={t(messages.label)}
            description={t(messages.description)}
            descriptionProps={HIDDEN_DESCRIPTION}
            placeholder={mode === "random" ? t(messages.lastUsed) : t(messages.enter)}
            value={value}
            {...asciiDigitHandlers(onChange)}
          />
        </HintedField>
        <Button
          type="button"
          variant="light"
          aria-label={t(messages.randomize)}
          onClick={onRandomize}
        >
          🎲
        </Button>
      </Group>
    </Stack>
  );
}
