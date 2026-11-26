import { Textarea } from "@mantine/core";
import { useI18n } from "../../i18n";

type PromptFieldProps = {
  value: string;
  onChange: (value: string) => void;
  /** True while Side by side sends the characters as left and right regions, where the marker does nothing. */
  sideBySide?: boolean;
};

const MARKER = "{characters}";

export function PromptField({ value, onChange, sideBySide = false }: PromptFieldProps) {
  const { t } = useI18n();
  return (
    <Textarea
      id="prompt"
      name="prompt"
      label={t("generate.prompt.label")}
      description={sideBySide
        ? t("generate.prompt.hintSideBySide", { marker: MARKER })
        : t("generate.prompt.hint", { marker: MARKER })}
      descriptionProps={{ "data-testid": "prompt-marker-hint" }}
      placeholder={t("generate.prompt.placeholder", { marker: MARKER })}
      className="generate-panel__section generate-panel__prompt"
      autosize
      minRows={3}
      maxRows={6}
      value={value}
      onChange={(event) => onChange(event.currentTarget.value)}
      required
    />
  );
}
