import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ActionIcon, Popover, Text } from "@mantine/core";
import { IconHelpCircle } from "@tabler/icons-react";
import { useI18n } from "../../i18n";

type FieldHintProps = {
  /** The field's label, which names the control “About {label}”. */
  label: string;
  /** The hint, shown in the popover. */
  children: ReactNode;
  /**
   * The id of an element that already holds the hint, such as a field's own description, which the control then
   * points at. Without it the control renders the hint itself, out of sight, under its own id.
   */
  descriptionId?: string;
  /** The id of the hint the control renders itself, so a field can name it as its description too. */
  textId?: string;
  /** The test id of the hint text the control renders itself. */
  testId?: string;
};

/**
 * A small (?) control beside a field's label that shows the field's hint on hover, on keyboard focus and on a tap,
 * where there is no hover. A click or tap pins it open until the next one, Escape or leaving the control. The text
 * stays in the page out of sight and is the control's description, so a screen reader reads it with the control.
 */
export function FieldHint({ label, children, descriptionId, textId, testId }: FieldHintProps) {
  const { t } = useI18n();
  const ownId = useId();
  const hintId = descriptionId ?? textId ?? `${ownId}-hint`;
  const [opened, setOpened] = useState(false);
  const pinned = useRef(false);

  function close() {
    pinned.current = false;
    setOpened(false);
  }

  // Escape closes an open hint wherever the focus is: one shown by the pointer resting on the control while the focus
  // is in another field too. Mantine closes a popover on Escape only while the focus is inside it, and it never is.
  // While a hint is open the layout leaves that press to it, and the next press closes the panel or the drawer. The
  // press that closes a hint does nothing else: it is taken on the window before it reaches the focused element, so
  // with the focus in the gallery it does not also clear the gallery's selection.
  useEffect(() => {
    if (!opened) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // An Escape that ends a composition is the input method's; Safari reports it with keyCode 229 and isComposing false.
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
      event.stopPropagation();
      close();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [opened]);

  return (
    <>
      <Popover opened={opened} onChange={setOpened} position="top-start" withArrow withinPortal
        trapFocus={false} returnFocus={false}>
        <Popover.Target>
          <ActionIcon
            type="button"
            variant="subtle"
            color="gray"
            radius="xl"
            size="sm"
            className="generate-panel__hint"
            aria-label={t("generate.hint.about", { label })}
            aria-describedby={hintId}
            onPointerEnter={(event) => { if (event.pointerType === "mouse") setOpened(true); }}
            onPointerLeave={(event) => { if (event.pointerType === "mouse" && !pinned.current) setOpened(false); }}
            onFocus={() => setOpened(true)}
            onBlur={close}
            onClick={() => {
              // A tap focuses the control, which opens the hint, and then clicks it, which keeps it open.
              const next = !(pinned.current && opened);
              pinned.current = next;
              setOpened(next);
            }}
          >
            <IconHelpCircle size={16} aria-hidden="true" />
          </ActionIcon>
        </Popover.Target>
        <Popover.Dropdown className="generate-panel__hint-popover" maw="min(20rem, calc(100vw - 2rem))">
          <Text size="xs">{children}</Text>
        </Popover.Dropdown>
      </Popover>
      {descriptionId === undefined && (
        <span id={hintId} className="generate-panel__hint-text" data-testid={testId}>{children}</span>
      )}
    </>
  );
}

/**
 * A Mantine field whose label has a (?) beside it; the field's own description holds the hint, out of sight. The (?) comes
 * before the field in the page, so Tab reaches it after the label it stands beside and before the input under them.
 */
export function HintedField({ children, className, style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  return <div className={["generate-panel__hinted", className].filter(Boolean).join(" ")} style={style}>{children}</div>;
}

/** A field's description kept in the page, out of sight, as the field's and its (?) control's description. */
export const HIDDEN_DESCRIPTION = { className: "generate-panel__hint-text" } as const;
