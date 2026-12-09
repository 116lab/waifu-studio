import { Button, Group, Modal, Text } from "@mantine/core";
import { useI18n } from "../../i18n";

type RepeatSubmitDialogProps = {
  opened: boolean;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
};

/** The confirmation to post a repeat of the newest job when the form asks for the same one again. */
export function RepeatSubmitDialog({ opened, onCancel, onConfirm }: RepeatSubmitDialogProps) {
  const { t } = useI18n();
  return (
    <Modal opened={opened} onClose={onCancel} returnFocus={false}
      title={t("generate.repeat.title")} closeButtonProps={{ "aria-label": t("common.close") }}
      transitionProps={{ duration: 0 }} centered>
      <Text size="sm">{t("generate.repeat.body")}</Text>
      <Group justify="flex-end" mt="md">
        <Button variant="default" data-autofocus onClick={onCancel}>{t("common.cancel")}</Button>
        <Button onClick={() => void onConfirm()}>{t("generate.repeat.confirm")}</Button>
      </Group>
    </Modal>
  );
}
