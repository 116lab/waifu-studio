import {
  Button,
  Code,
  CopyButton,
  Group,
  Paper,
} from "@mantine/core";
import { useI18n, type Locale } from "../../i18n/index";

export const wrapAnywhere = { overflowWrap: "anywhere" as const };

/** Bytes as binary gibibytes with one decimal, in the number format of the locale. */
export function formatGibibytes(bytes: number, locale: Locale = "en"): string {
  return new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
    .format(bytes / 1024 ** 3);
}

export function copySafely(copy: () => void): void {
  try {
    copy();
  } catch {
    // Clipboard access can be unavailable in the current browser context.
  }
}

export function shellQuoteArgument(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function CopyableCommand({
  command,
  wrapCode = false,
}: {
  command: string;
  wrapCode?: boolean;
}) {
  const { t } = useI18n();
  return (
    <CopyButton value={command}>
      {({ copy }) => (
        <Paper withBorder p="xs">
          <Group justify="space-between" align="center" wrap="nowrap">
            <Code style={{ flex: 1, minWidth: 0, ...(wrapCode ? wrapAnywhere : undefined) }}>{command}</Code>
            <Button
              size="xs"
              variant="subtle"
              style={{ flexShrink: 0 }}
              aria-label={t("common.copyCommand", { command })}
              onClick={() => copySafely(copy)}
            >
              {t("common.copy")}
            </Button>
          </Group>
        </Paper>
      )}
    </CopyButton>
  );
}
