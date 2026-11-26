import { useI18n } from "../i18n";

/**
 * Test helper: Latin words left in a region's text and in its aria-label, title, alt and
 * placeholder attributes once the allowed strings are removed. In Traditional Chinese a built-in
 * English label shows up here.
 */
export function englishWords(scope: Element, allowed: string[]): string[] {
  const parts: string[] = [];
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const parent = walker.currentNode.parentElement;
    if (parent?.closest("style, script") == null) parts.push(walker.currentNode.textContent ?? "");
  }
  for (const element of [scope, ...Array.from(scope.querySelectorAll("*"))]) {
    for (const name of ["aria-label", "title", "alt", "placeholder"]) {
      const value = element.getAttribute(name);
      if (value !== null) parts.push(value);
    }
  }
  const strip = [...allowed].sort((left, right) => right.length - left.length);
  return parts.flatMap(part => {
    let rest = part;
    for (const text of strip) rest = rest.split(text).join(" ");
    return rest.match(/[A-Za-z]{2,}/g) ?? [];
  });
}

/**
 * Test helper: buttons whose accessible name does not start with their visible text. Spaces and
 * punctuation are ignored, because text in separate elements, such as a name and a badge beside it,
 * runs together in `textContent` while the name separates the parts.
 */
export function namesNotStartingWithVisibleText(scope: Element): string[] {
  const words = (text: string) => text.replace(/[\s\p{P}]/gu, "");
  return Array.from(scope.querySelectorAll<HTMLElement>("button[aria-label]")).flatMap(button => {
    const visible = button.textContent?.trim() ?? "";
    const name = button.getAttribute("aria-label") ?? "";
    return /\p{L}/u.test(visible) && !words(name).startsWith(words(visible)) ? [`${visible} → ${name}`] : [];
  });
}

/** Test helper: switches the locale from inside the providers, as the top bar's language menu does. */
export function LocaleSwitch() {
  const { locale, setLocale } = useI18n();
  return <button type="button" data-testid="locale-switch" onClick={() => setLocale(locale === "en" ? "zh-Hant" : "en")} />;
}
