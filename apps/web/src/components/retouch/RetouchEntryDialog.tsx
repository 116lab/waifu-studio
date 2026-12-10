import { Button, Group, Modal, Stack, Text } from "@mantine/core";
import { useI18n } from "../../i18n";

/**
 * The question a viewer Retouch asks before anything opens (owner D8, 2026-12-09): paint a mask over the
 * part to redraw, or extend the image on one side. Cancel stands on the left as in the app's confirm
 * dialogs, Paint mask on the right; Paint mask has the initial focus, so Enter is the path Retouch had
 * before the question (a coordinator call). Escape, the close button and a press outside are Cancel; the
 * caller places the focus afterwards, so the dialog does not return it.
 */
export function RetouchEntryDialog({ opened, onPaint, onExtend, onClose }: {
  opened: boolean;
  onPaint: () => void;
  onExtend: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  return (
    <Modal opened={opened} onClose={onClose} title={t("retouch.entry.title")} centered transitionProps={{ duration: 0 }}
      closeButtonProps={{ "aria-label": t("common.close") }} returnFocus={false} classNames={{ root: "ws-touch-targets" }}
      data-testid="retouch-entry">
      <Stack gap="md">
        <Text>{t("retouch.entry.body")}</Text>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose} data-testid="retouch-entry-cancel">{t("common.cancel")}</Button>
          <Button variant="light" onClick={onExtend} data-testid="retouch-entry-extend">{t("retouch.extend")}</Button>
          <Button data-autofocus onClick={onPaint} data-testid="retouch-entry-paint">{t("retouch.paintMask")}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
