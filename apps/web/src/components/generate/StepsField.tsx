import { TextInput } from "@mantine/core";
import { useI18n } from "../../i18n";
import { FieldHint, HIDDEN_DESCRIPTION, HintedField } from "./FieldHint";

type StepsFieldProps = {
  value: string;
  onChange: (value: string) => void;
};

export function StepsField({ value, onChange }: StepsFieldProps) {
  const { t } = useI18n();
  return (
    <HintedField>
      <FieldHint label={t("generate.steps.label")} descriptionId="steps-description">{t("generate.steps.description")}</FieldHint>
      <TextInput
        id="steps"
        name="steps"
        type="number"
        label={t("generate.steps.label")}
        description={t("generate.steps.description")}
        descriptionProps={HIDDEN_DESCRIPTION}
        min="1"
        max="100"
        step="1"
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        required
      />
    </HintedField>
  );
}
