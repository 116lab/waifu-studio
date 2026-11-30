import { Textarea } from "@mantine/core";
import { useI18n } from "../../i18n";

type NegativePromptFieldProps = {
  value: string;
  onChange: (value: string) => void;
};

export function NegativePromptField({ value, onChange }: NegativePromptFieldProps) {
  const { t } = useI18n();
  return (
    <Textarea
      id="negative-prompt"
      name="negative_prompt"
      label={t("generate.negativePrompt.label")}
      placeholder={t("generate.negativePrompt.placeholder")}
      rows={3}
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
    />
  );
}
