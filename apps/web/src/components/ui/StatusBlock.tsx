import type { ReactNode } from "react";
import { Box, Button, Center, Group, Loader, Stack, Text } from "@mantine/core";
import { useI18n } from "../../i18n";

type Common = { "data-testid"?: string; "aria-label"?: string };

/**
 * What a surface shows while it loads, when a load fails, or when it has nothing to list, said one way.
 * Loading is a polite status with a spinner; an error is an alert, in red, that offers Retry where the
 * caller can ask again (the alert holds the message only, the button stands beside it); an empty state
 * is plain text, `inline` as a dimmed line, `block` as a centred title with an optional hint, and
 * `framed` as a dashed box with a mark.
 */
export type StatusBlockProps = Common & (
  | { kind: "loading"; children: ReactNode; size?: "xs" | "sm"; minHeight?: number }
  | { kind: "error"; children: ReactNode; onRetry?: () => void; size?: "xs" | "sm" }
  | { kind: "empty"; children: ReactNode; hint?: ReactNode; layout?: "inline" | "block" | "framed"; minHeight?: number }
);

export function StatusBlock(props: StatusBlockProps) {
  const { t } = useI18n();
  const labels = { "data-testid": props["data-testid"], "aria-label": props["aria-label"] };
  if (props.kind === "loading") {
    const block = <Group role="status" gap="sm" wrap="nowrap" {...labels}>
      <Loader size={props.size ?? "sm"} aria-hidden="true" />
      <Text c="dimmed" size={props.size}>{props.children}</Text>
    </Group>;
    return props.minHeight === undefined ? block : <Center mih={props.minHeight}>{block}</Center>;
  }
  if (props.kind === "error") {
    return <Group gap="xs" wrap="wrap" {...labels}>
      <Text role="alert" c="red" size={props.size} style={{ overflowWrap: "anywhere" }}>{props.children}</Text>
      {props.onRetry && <Button size="compact-xs" variant="subtle" onClick={props.onRetry}>{t("common.retry")}</Button>}
    </Group>;
  }
  const layout = props.layout ?? "inline";
  if (layout === "inline") return <Text c="dimmed" size="sm" {...labels}>{props.children}</Text>;
  const text = <Stack align="center" gap="xs">
    {layout === "framed" && <Box aria-hidden="true" w={48} h={48} style={{ borderRadius: "var(--mantine-radius-xl)", background: "var(--mantine-color-violet-light)" }} />}
    <Text fw={600}>{props.children}</Text>
    {props.hint !== undefined && <Text c="dimmed" size="sm" ta="center">{props.hint}</Text>}
  </Stack>;
  return <Center mih={props.minHeight} {...labels}
    {...(layout === "framed" ? { p: "xl", style: { border: "1px dashed var(--mantine-color-dark-4)", borderRadius: "var(--mantine-radius-md)" } } : {})}>{text}</Center>;
}
