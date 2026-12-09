import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Button, Group, Modal, Stack, Text, type ButtonProps, type ModalProps } from "@mantine/core";
import { useI18n } from "../../i18n";

type ConfirmDialogProps = {
  opened: boolean;
  title: ReactNode;
  /** What the confirmation says, under the title. */
  body?: ReactNode;
  /** More the dialog shows between the body and its buttons, such as an error or a field. */
  children?: ReactNode;
  confirmLabel: ReactNode;
  /** The safe action's words; Cancel when omitted. */
  cancelLabel?: ReactNode;
  /** Red for an action that destroys something, the theme's primary for one that does not. */
  confirmColor: "red" | "primary";
  /** While the confirmed action runs: both buttons are disabled, the confirm one shows its loader and nothing closes the dialog. */
  busy?: boolean;
  /** The confirm button is disabled while it is true, or not drawn at all when the dialog has nothing left to confirm. */
  confirmDisabled?: boolean;
  confirmHidden?: boolean;
  onConfirm: () => void | Promise<void>;
  /** The safe action: Cancel, the close button, Escape and a press outside all end in it, unless the dialog is busy. */
  onClose: () => void;
  zIndex?: number;
  returnFocus?: boolean;
  /** For a caller that handles Escape itself. */
  closeOnEscape?: boolean;
  buttonSize?: ButtonProps["size"];
  confirmTestId?: string;
  cancelTestId?: string;
  modalProps?: Pick<ModalProps, "size" | "classNames"> & { "data-testid"?: string };
};

/**
 * The app's confirm dialog (owner D2, 2026-12-08): the safe action stands on the left, in the default
 * variant, and has the focus when the dialog opens; the action that confirms stands on the right, red when
 * it destroys something. While the action runs the buttons are disabled, so focus is kept on the dialog
 * itself and returns to the safe action if the dialog stays open.
 */
export function ConfirmDialog({
  opened, title, body, children, confirmLabel, cancelLabel, confirmColor, busy = false, confirmDisabled = false, confirmHidden = false,
  onConfirm, onClose, zIndex, returnFocus, closeOnEscape = true, buttonSize, confirmTestId, cancelTestId, modalProps,
}: ConfirmDialogProps) {
  const { t } = useI18n();
  const contentRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const wasBusy = useRef(false);
  // A disabled button gives up focus, which would fall to the page behind the dialog.
  useLayoutEffect(() => {
    const content = contentRef.current;
    if (content === null) return;
    const active = document.activeElement;
    if (busy && active instanceof HTMLElement && active !== content && content.contains(active)) content.focus();
    if (!busy && wasBusy.current && (active === document.body || active === content)) cancelRef.current?.focus();
    wasBusy.current = busy;
  }, [busy, opened]);
  return (
    <Modal opened={opened} onClose={() => { if (!busy) onClose(); }} title={title} centered transitionProps={{ duration: 0 }}
      closeButtonProps={{ "aria-label": t("common.close") }} zIndex={zIndex} returnFocus={returnFocus}
      closeOnEscape={closeOnEscape && !busy} closeOnClickOutside={!busy} classNames={{ root: "ws-touch-targets" }} {...modalProps}>
      <Stack ref={contentRef} tabIndex={-1} gap="md" style={{ outline: "none" }}>
        {body !== undefined && <Text>{body}</Text>}
        {children}
        <Group justify="flex-end">
          <Button ref={cancelRef} variant="default" size={buttonSize} data-autofocus disabled={busy} onClick={onClose} data-testid={cancelTestId}>
            {cancelLabel ?? t("common.cancel")}
          </Button>
          {!confirmHidden && (
            <Button color={confirmColor === "red" ? "red" : undefined} size={buttonSize} disabled={busy || confirmDisabled} loading={busy}
              onClick={() => void onConfirm()} data-testid={confirmTestId}>
              {confirmLabel}
            </Button>
          )}
        </Group>
      </Stack>
    </Modal>
  );
}
