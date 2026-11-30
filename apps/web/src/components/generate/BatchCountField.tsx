import { TextInput } from "@mantine/core";
import { useI18n } from "../../i18n";
import { asciiDigitHandlers } from "./asciiDigits";
import { FieldHint, HIDDEN_DESCRIPTION, HintedField } from "./FieldHint";

/** The most images one press of Generate queues. */
export const BATCH_COUNT_MAX = 8;

/** The images a typed count asks for, or null when it is not a whole number from 1 to the most. */
export function parseBatchCount(raw: string): number | null {
  if (!/^[0-9]+$/.test(raw.trim())) return null;
  const count = Number(raw);
  return count >= 1 && count <= BATCH_COUNT_MAX ? count : null;
}

type BatchCountFieldProps = {
  value: string;
  onChange: (value: string) => void;
};

/**
 * A text field with the numeric keypad, as the seed is, not `type="number"`: the browser would stop the submit
 * on text it cannot read as a number, with its own bubble, or with Settings shut with none, where the form shows
 * its validation notice, and it would stop a Regenerate, which ignores the count, for it.
 */
export function BatchCountField({ value, onChange }: BatchCountFieldProps) {
  const { t } = useI18n();
  const description = t("generate.images.description", { max: BATCH_COUNT_MAX });
  return (
    <HintedField>
      <FieldHint label={t("generate.images.label")} descriptionId="batch-count-description">{description}</FieldHint>
      <TextInput
        id="batch-count"
        name="batch_count"
        type="text"
        inputMode="numeric"
        label={t("generate.images.label")}
        description={description}
        descriptionProps={HIDDEN_DESCRIPTION}
        value={value}
        {...asciiDigitHandlers(onChange)}
      />
    </HintedField>
  );
}
