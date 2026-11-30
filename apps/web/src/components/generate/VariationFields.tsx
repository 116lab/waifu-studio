import { NumberInput, Stack, Text } from "@mantine/core";
import { useI18n } from "../../i18n";
import { ASCII_NUMBER_INPUT } from "./asciiDigits";
import { FieldHint, HIDDEN_DESCRIPTION, HintedField } from "./FieldHint";
import { SeedField, type SeedFieldMessages, type SeedMode } from "./SeedField";

const VARIATION_SEED_MESSAGES: SeedFieldMessages = {
  mode: "generate.variation.seed.mode",
  label: "generate.variation.seed.label",
  description: "generate.variation.seed.description",
  lastUsed: "generate.variation.seed.lastUsed",
  enter: "generate.variation.seed.enter",
  randomize: "generate.variation.seed.randomize",
};

/** The strengths a preset's workflow takes, as its contract bounds them. */
export type StrengthBounds = { min: number; max: number };

/**
 * The variation strength a typed value is, or null when it is not a number within the bounds. 0 is always one,
 * since it is what turns the variation off.
 */
export function parseVariationStrength(raw: number | string, bounds: StrengthBounds = { min: 0, max: 1 }): number | null {
  const text = String(raw).trim();
  if (!/^(?:[0-9]+\.?[0-9]*|\.[0-9]+)$/.test(text)) return null;
  const strength = Number(text);
  return strength === 0 || (strength >= bounds.min && strength <= bounds.max) ? strength : null;
}

type VariationFieldsProps = {
  strength: string;
  strengthBounds: StrengthBounds;
  onStrengthChange: (value: string) => void;
  seed: string;
  seedMode: SeedMode;
  onSeedChange: (value: string) => void;
  onSeedModeChange: (mode: SeedMode) => void;
  onSeedRandomize: () => void;
  /** Whether the strength is above 0, which is what turns the variation seed on. */
  active: boolean;
};

/**
 * The Variation group of Settings: a strength within the preset's bounds, where 0 turns variation off, and a variation seed
 * with the Seed field's Random and Fixed control, which is shown only while the strength is above 0. Both are
 * text, as the seed is, so the form shows its own error for a value it cannot use and the browser stops no submit.
 */
export function VariationFields({
  strength,
  strengthBounds,
  onStrengthChange,
  seed,
  seedMode,
  onSeedChange,
  onSeedModeChange,
  onSeedRandomize,
  active,
}: VariationFieldsProps) {
  const { t } = useI18n();
  const strengthDescription = t("generate.variation.strength.description", { max: strengthBounds.max });
  return (
    <Stack gap={12} role="group" aria-labelledby="variation-heading" data-testid="variation-group">
      <Text id="variation-heading" className="generate-panel__heading">{t("generate.variation.heading")}</Text>
      <HintedField>
        <FieldHint label={t("generate.variation.strength.label")} descriptionId="variation-strength-description">
          {strengthDescription}
        </FieldHint>
        <NumberInput
          id="variation-strength"
          label={t("generate.variation.strength.label")}
          description={strengthDescription}
          descriptionProps={HIDDEN_DESCRIPTION}
          value={strength}
          min={0}
          max={strengthBounds.max}
          step={0.05}
          decimalScale={2}
          allowNegative={false}
          {...ASCII_NUMBER_INPUT}
          onChange={(value) => onStrengthChange(String(value))}
        />
      </HintedField>
      {active && (
        <SeedField
          id="variation-seed"
          messages={VARIATION_SEED_MESSAGES}
          value={seed}
          mode={seedMode}
          onChange={onSeedChange}
          onModeChange={onSeedModeChange}
          onRandomize={onSeedRandomize}
        />
      )}
    </Stack>
  );
}
