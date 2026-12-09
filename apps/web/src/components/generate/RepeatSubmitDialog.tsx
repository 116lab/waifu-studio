import { useI18n } from "../../i18n";
import { ConfirmDialog } from "../ui/ConfirmDialog";

type RepeatSubmitDialogProps = {
  opened: boolean;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
};

/** The confirmation to post a repeat of the newest job when the form asks for the same one again. */
export function RepeatSubmitDialog({ opened, onCancel, onConfirm }: RepeatSubmitDialogProps) {
  const { t } = useI18n();
  return (
    <ConfirmDialog opened={opened} onClose={onCancel} returnFocus={false}
      title={t("generate.repeat.title")} body={t("generate.repeat.body")}
      confirmLabel={t("generate.repeat.confirm")} confirmColor="primary" onConfirm={onConfirm} />
  );
}
