import "@mantine/core/styles.css";
import "./theme.css";
import { createTheme, MantineProvider, rem, type CSSVariablesResolver } from "@mantine/core";
import type { PropsWithChildren } from "react";
import { I18nProvider } from "./i18n";

// System fonts only: the studio runs locally and offline, so nothing is downloaded or fetched.
export const fontFamily = [
  "system-ui",
  "-apple-system",
  "BlinkMacSystemFont",
  '"Segoe UI"',
  "Roboto",
  '"Helvetica Neue"',
  "Arial",
  '"PingFang TC"',
  '"Microsoft JhengHei"',
  '"Noto Sans CJK TC"',
  '"Noto Sans TC"',
  "sans-serif",
].join(", ");

// Surface levels from back to front; later layout work uses these instead of raw palette colors.
export const surfaceTokens = {
  page: "--ws-surface-page",
  surface: "--ws-surface",
  raised: "--ws-surface-raised",
} as const;

export const theme = createTheme({
  primaryColor: "violet",
  defaultRadius: "md",
  fontFamily,
  headings: { fontFamily },
  spacing: { xs: rem(10), sm: rem(12), md: rem(16), lg: rem(20), xl: rem(32) },
  radius: { xs: rem(2), sm: rem(4), md: rem(8), lg: rem(16), xl: rem(32) },
  fontSizes: { xs: rem(12), sm: rem(14), md: rem(16), lg: rem(18), xl: rem(20) },
  lineHeights: { xs: "1.4", sm: "1.5", md: "1.6", lg: "1.65", xl: "1.7" },
});

export const cssVariablesResolver: CSSVariablesResolver = () => ({
  variables: {},
  light: {
    [surfaceTokens.page]: "var(--mantine-color-white)",
    [surfaceTokens.surface]: "var(--mantine-color-gray-0)",
    [surfaceTokens.raised]: "var(--mantine-color-gray-1)",
  },
  dark: {
    [surfaceTokens.page]: "var(--mantine-color-dark-7)",
    [surfaceTokens.surface]: "var(--mantine-color-dark-6)",
    [surfaceTokens.raised]: "var(--mantine-color-dark-5)",
    "--mantine-color-dimmed": "#a8a8a8",
    "--mantine-color-anchor": "#bca5ff",
    "--mantine-color-violet-outline": "#bca5ff",
    "--mantine-color-yellow-outline": "#ffe066",
    "--mantine-color-error": "#ff8080",
  },
});

export function AppProviders({ children }: PropsWithChildren) {
  return (
    <MantineProvider theme={theme} cssVariablesResolver={cssVariablesResolver} defaultColorScheme="dark">
      <I18nProvider>{children}</I18nProvider>
    </MantineProvider>
  );
}
